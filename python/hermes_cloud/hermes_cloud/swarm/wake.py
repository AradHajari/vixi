"""Fires ``wake_me`` wake-ups and ``send_to(root, wake=true)`` messages (docs/SWARM.md §14.5; the table and the tool are
``hermes_plugin/swarm_wake.py``).

One step of ``SwarmWatcher.scan`` (its FileGate-gated loop: swarm.db, the events journal and state.db; no loop of its
own). Each step reads the pending rows (one indexed query), checks each condition against swarm.db, the journal
(another chat's turn) or the process checkpoint, and for every idle chat with something due starts ONE continuation turn
through the sidecar's normal send path (every device's live view, push) whose message opens with ``[VIXI WAKE]``.
A chat mid-turn is skipped (its turn ending changes state.db and the journal, which wakes the loop); a 409 is retried
after ``BUSY_RETRY_S``. A refusal that will never change (``TERMINAL_STATUSES``: the chat was deleted, 404) settles the
wake ``failed`` at once; the plan's daily AI allowance used up (429 ``plan_limit``) parks it until the allowance resets;
other failures back off and give up after ``GIVE_UP_S`` (a park does not count toward it). ``next_due`` (epoch s) tells
the loop when to look again without a file change (the next timed wake or retry).
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

from .. import events_journal
from ..hermes_plugin import swarm_events, swarm_wake
from . import store as st

log = logging.getLogger("hermes_cloud.swarm")

ACTIVE = ("running", "waiting_for_approval")
BUSY_RETRY_S = 2.0
ERROR_BACKOFF_S = (3.0, 10.0, 30.0, 60.0)
GIVE_UP_S = 6 * 3600.0
GATEWAY_FRESH_S = 90.0      # the gateway's swarm thread heartbeats every 60 s while idle, at once when it starts
# The turn can never start: a bad request, refused, the chat is gone (upstream 404 session_not_found after a delete).
TERMINAL_STATUSES = (400, 403, 404, 410)
PLAN_LIMIT = "plan_limit"   # usage_guard's 429: the plan's daily AI allowance is used up until resetsAt (00:00 UTC)
PLAN_LIMIT_PARK_MAX_S = 24 * 3600.0
# A plan_limit whose resetsAt already passed: control's window has not rolled yet (its budget reset lags resetsAt), so
# look again shortly; that counts toward GIVE_UP_S like any failure (a real park does not).
PLAN_LIMIT_RECHECK_S = 300.0
# The automatic notice swarm_a2.record_child_finish sends root when a top-level helper ends: not mail the helper wrote.
FINISHED_NOTICE = "Finished ("
FOOTER = ("This is the wake-up you set earlier in this chat; it is automatic, not a message from the person. Carry on "
          "with the task: take the next step, or tell the person the outcome in a few lines.")
STOPPED_FOOTER = ("This is the wake-up you set earlier in this chat; it is automatic, not a message from the person. The "
                  "person stopped {ids}: do not start {them} again or redo {their} work. Take the next step with what "
                  "the others did, or tell the person the outcome in a few lines.")
MAIL_FOOTER = ("This turn is automatic, not a message from the person: a helper asked you to act now (its message is in "
               "your run mail). Decide, steer or answer it, then end your turn with one status line.")


def _clip(text: Any, n: int) -> str:
    return swarm_events.clip(" ".join(str(text or "").split()), n)


_SUMMARY_RE = re.compile(r'^\s*\{.*?"summary":\s*"((?:[^"\\]|\\.)*)', re.S)


def _result_line(m: dict[str, Any]) -> str:
    """A finished helper's result for a member_done wake (its batch did not report it): the summary of its compact view
    (HLP-1) up to 600 characters, and where the whole result is."""
    text = m.get("summary")
    try:
        data = json.loads(text) if isinstance(text, str) and text.lstrip().startswith("{") else None
    except ValueError:
        data = None
    if isinstance(data, dict) and isinstance(data.get("summary"), str):
        text = data["summary"]
    elif data is None and isinstance(text, str) and (hit := _SUMMARY_RE.search(text)):   # a row clipped mid-JSON
        text = hit.group(1).replace('\\"', '"')
    return f"{_clip(text, 600)} (whole result: board_read(member=\"{m['id']}\"))"


def _ago(secs: float) -> str:
    return swarm_wake._in(secs)


def _error_code(payload: Any) -> str:
    err = payload.get("error") if isinstance(payload, dict) else None
    return str(err.get("code") or "") if isinstance(err, dict) else ""


def _resets_at(payload: Any) -> float | None:
    err = payload.get("error") if isinstance(payload, dict) else None
    details = err.get("details") if isinstance(err, dict) else None
    if not isinstance(details, dict):
        return None
    from ..activity import parse_ts
    return parse_ts(details.get("resetsAt"))


def allowance_back_at(payload: Any, now: float) -> float:
    """When a ``plan_limit`` refusal lifts: its ``details.resetsAt``, else the next 00:00 UTC (the plan's daily
    window); never later than a day ahead."""
    at = _resets_at(payload)
    if at is None or at <= now:
        at = (int(now // 86400) + 1) * 86400.0
    return min(at, now + PLAN_LIMIT_PARK_MAX_S)


class _Drop(Exception):
    """This wake must never fire (the person stopped what it waits for): settled ``cancelled`` with the reason."""


class WakeStep:
    def __init__(self, store: st.Store, home: Path, start_message: Callable[[str, bytes], Awaitable[tuple[int, Any]]],
                 *, clock: Callable[[], float] = time.time):
        self.store, self.home, self.start_message, self.clock = store, Path(home), start_message, clock
        self._busy_until: dict[str, float] = {}     # "w<id>" / "m<id>" -> no new try before (409: the chat is mid-turn)
        self.next_due: float | None = None

    # ------------------------------------------------------------------ reads (worker thread)
    def _chat(self, sid: str) -> tuple[str | None, str, float]:
        row = events_journal.run_row(self.home, sid)
        return (row[0], row[1], row[2]) if row else (None, "idle", 0.0)

    def _live_processes(self) -> set[str]:
        from ..activity import _live_processes
        return {str(e.get("session_id") or e.get("pid")) for e in _live_processes(self.home)}

    def _exit_of(self, proc: str) -> str:
        from ..activity import background_finished_list
        for r in background_finished_list(self.home, now=self.clock()):
            if r.get("id") == proc:
                if r.get("stoppedBy"):
                    return f" (stopped by {'the person' if r['stoppedBy'] == 'user' else 'you'})"
                return f" (exit code {r['exitCode']})" if r.get("exitCode") is not None else ""
        return ""

    def _latest(self, c: Any, run: str, mid: str) -> dict[str, Any] | None:
        """The member doing ``mid``'s work now: ``mid`` itself, or the newest re-dispatch of it (``resume_of``, after a
        restart; followed down the chain)."""
        row = c.execute("SELECT * FROM members WHERE run_id=? AND id=?", (run, mid)).fetchone()
        seen = {mid}
        while row is not None:
            nxt = c.execute("SELECT * FROM members WHERE run_id=? AND resume_of=? ORDER BY started_at DESC, rowid DESC "
                            "LIMIT 1", (run, row["id"])).fetchone()
            if nxt is None or nxt["id"] in seen:
                break
            seen.add(nxt["id"])
            row = nxt
        return dict(row) if row is not None else None

    def _resume_pending(self, run: dict[str, Any] | None, m: dict[str, Any]) -> bool:
        """An ``interrupted`` helper (a restart) that the automatic resume will still re-dispatch (review #23): not
        finished yet. Finished when the run does not auto-resume, the resume gave up, its computer (named by the
        person) went offline, or the resume turn that followed it ended without re-dispatching it."""
        from .watcher import MAX_RESUMES, NAMED_LOST_KEY   # (watcher imports this module)
        if run is None or run["status"] in st.RUN_TERMINAL or not run.get("auto_resume"):
            return False
        if self.store.kv_get(NAMED_LOST_KEY + str(m["id"]))[0] is not None:
            return False
        tries, resumed = int(run.get("resume_attempts") or 0), float(run.get("resumed_at") or 0)
        if run["status"] == "interrupted" or resumed < float(m.get("finished_at") or 0):
            return tries < MAX_RESUMES          # the watcher resumes it (now, or once the run's other helpers end)
        _rid, state, updated = self._chat(run["root_session_id"])
        return state in ACTIVE or updated < resumed   # the resume turn started after it has not ended yet

    def _batch_ended(self, c: Any, run: dict[str, Any] | None, run_id: str, batch: list[str]) -> bool:
        for i in batch:
            m = self._latest(c, run_id, str(i))
            if m is not None and (m["status"] not in swarm_wake.MEMBER_DONE
                                  or (m["status"] == "interrupted" and self._resume_pending(run, m))):
                return False
        return True

    def _members_done(self, w: dict[str, Any], run_id: str, ids: list[str]) -> str | None:
        c = self.store.conn()
        r = c.execute("SELECT status, auto_resume, resume_attempts, resumed_at, root_session_id FROM runs WHERE id=?",
                      (run_id,)).fetchone() if run_id else None
        run = dict(r) if r is not None else None
        bits, stopped = [], []
        for i in ids:
            m = self._latest(c, run_id, i)
            if m is None:
                bits.append(f"{i} (gone)")
                continue
            status = m["status"]
            if status not in swarm_wake.MEMBER_DONE or (status == "interrupted" and self._resume_pending(run, m)):
                return None
            again = f", resumed as {m['id']}" if m["id"] != i else ""
            if status == "stopped" and m.get("stop_requested"):   # the person's Stop (or the plan limit's)
                stopped.append(i)
                bits.append(f"{i} (stopped by the person{again})")
                continue
            bits.append(f"{i} ({status}{again})" + (f": {_result_line(m)}" if m.get("summary") else ""))
        if stopped and len(stopped) == len(ids):
            raise _Drop("the person stopped " + ", ".join(stopped))
        batches = (w.get("cond") or {}).get("batches") or []
        if batches and all(self._batch_ended(c, run, run_id, b) for b in batches):
            # They ended together with the rest of their batch: its own result turn follows (review #35).
            raise _Drop("their batch reported back by itself")
        w["stopped_by_person"] = stopped
        return ("helper " if len(ids) == 1 else "helpers ") + "; ".join(bits) + " finished"

    def _event(self, w: dict[str, Any], now: float) -> str | None:
        """What happened, when ``w``'s event condition holds; else None. Raises ``_Drop`` for a wake that must never
        fire."""
        cond, run = w["cond"] or {}, w.get("run_id")
        c = self.store.conn()
        if run and any(cond.get(k) for k in ("member_done", "board_item")) or (run and "mail" in cond):
            r = self.store.get_run(run)
            if r and r["status"] == "stopped":   # review #20 safety net: a stopped run is not work to carry on
                raise _Drop("the run was stopped")
        if cond.get("member_done"):
            return self._members_done(w, run, list(cond["member_done"]))
        if cond.get("board_item"):
            want = cond["board_item"]
            it = self.store.get_item(run, str(want.get("id"))) if run else None
            if it is None:
                return f"board item {want.get('id')} is gone"
            status = it.get("status")
            if status != (want.get("status") or "done") and not (status == "failed" and want.get("status") != "failed"):
                return None
            out = it.get("output")
            return f"board item {it['id']} is now {status}" + (f": {_clip(json.dumps(out, default=str) if not isinstance(out, str) else out, 200)}" if out else "")
        if "mail" in cond:
            frm = (cond.get("mail") or {}).get("from")
            runs = [run] if run else []
            act = self.store.active_run(w["session_id"])
            if act and act["id"] not in runs:
                runs.append(act["id"])
            # The automatic "Finished (…)" notice is not mail: a helper's end reports back by itself (its batch's
            # result turn), and a helper the person stopped is not work to carry on (review #5 of the third review).
            for rid in runs:
                r = c.execute("SELECT from_id, body FROM messages WHERE run_id=? AND to_id='root' AND read_at IS NULL "
                              "AND (? IS NULL OR from_id=?) AND NOT (kind='system' AND substr(body, 1, ?)=?) "
                              "ORDER BY id LIMIT 1",
                              (rid, frm, frm, len(FINISHED_NOTICE), FINISHED_NOTICE)).fetchone()
                if r:
                    return f"a message from {r[0]} arrived: {_clip(r[1], 200)}"
            if frm and run and c.execute("SELECT 1 FROM messages WHERE run_id=? AND from_id=? AND to_id='root' AND "
                                         "kind='system' AND substr(body, 1, ?)=? LIMIT 1",
                                         (run, frm, len(FINISHED_NOTICE), FINISHED_NOTICE)).fetchone():
                # That helper ended without the message: it never comes now.
                m = c.execute("SELECT status, stop_requested FROM members WHERE run_id=? AND id=?", (run, frm)).fetchone()
                if m is not None and m["status"] == "stopped" and m["stop_requested"]:
                    raise _Drop(f"the person stopped {frm}")
                raise _Drop(f"{frm} finished: its result reports back by itself")
            return None
        if cond.get("session_done"):
            _rid, state, updated = self._chat(str(cond["session_done"]))
            if state in ACTIVE or updated < float(w["created_at"] or 0):
                return None
            return f"chat {cond['session_done']} finished its turn ({state})"
        if cond.get("process"):
            proc = str(cond["process"])
            if proc in self._live_processes():
                return None
            return f"process {proc} ended{self._exit_of(proc)}"
        return None

    def _mail_wakes(self) -> list[dict[str, Any]]:
        """Unread ``send_to(root, wake=true)`` messages of open runs not woken for yet."""
        rows = self.store.conn().execute(
            "SELECT m.id, m.run_id, m.from_id, m.body, r.root_session_id FROM messages m JOIN runs r ON r.id=m.run_id "
            "WHERE m.to_id='root' AND m.read_at IS NULL AND r.status IN ('running','waiting','interrupted') "
            "AND json_extract(m.meta, '$.wake') IN (1, 'true') AND json_extract(m.meta, '$.woke') IS NULL "
            "ORDER BY m.id LIMIT 20").fetchall()
        return [{"id": int(r[0]), "run_id": r[1], "from": r[2], "body": r[3], "session_id": r[4]} for r in rows]

    def collect(self, now: float | None = None) -> dict[str, list[tuple[str, dict[str, Any], str]]]:
        """``{chat: [(kind "wake"|"mail", row, what happened)]}`` due now, in idle chats. Settles expired rows and
        sets ``next_due``."""
        now = self.clock() if now is None else now
        nxt: list[float] = []
        due: dict[str, list[tuple[str, dict[str, Any], str]]] = {}
        expired: list[dict[str, Any]] = []
        dropped: dict[str, list[dict[str, Any]]] = {}
        lapsed: list[int] = []
        for w in swarm_wake.pending(self.store):
            past = not w["due_at"] and w["expires_at"] and now >= w["expires_at"]
            if past and w["next_try"] is None:
                expired.append(w)
                continue
            what, checked = None, False
            if w["cond"]:
                try:
                    what, checked = self._event(w, now), True
                except _Drop as why:
                    dropped.setdefault(str(why), []).append(w)
                    continue
                except Exception as exc:  # noqa: BLE001 - one broken row never blocks the others
                    log.warning("swarm: wake w%s check failed: %s: %s", w["id"], type(exc).__name__, exc)
            if past and what is None:
                # Only one whose event still holds and that waits for its retry is kept past 24 h (GIVE_UP_S, or the
                # plan's reset, bounds it); one whose event lapsed meanwhile is done (review #3 of the third review).
                expired.append(w)
                continue
            if what is None and w["due_at"]:
                if now >= w["due_at"]:
                    what = (f"time's up and it has not happened yet ({swarm_wake.describe_cond(w['cond'])})" if w["cond"]
                            else f"it is time ({_ago(now - float(w['created_at']))} after you set it)")
                else:
                    nxt.append(float(w["due_at"]))
            if what is None:
                if checked and (w["next_try"] is not None or w["first_hit"] is not None):
                    # It failed to fire, then its event stopped holding (a later turn read the mail): back to plain
                    # waiting, so its old retry time never reads as due (the instance would never sleep).
                    lapsed.append(int(w["id"]))
                    self._busy_until.pop(f"w{w['id']}", None)
                continue
            hold = max(float(w["next_try"] or 0), self._busy_until.get(f"w{w['id']}", 0.0))
            if hold > now:
                nxt.append(hold)
                continue
            due.setdefault(w["session_id"], []).append(("wake", w, what))
        for m in self._mail_wakes():
            hold = self._busy_until.get(f"m{m['id']}", 0.0)
            if hold > now:
                nxt.append(hold)
                continue
            due.setdefault(m["session_id"], []).append(("mail", m, f"{m['from']} sent you: {_clip(m['body'], 300)}"))
        if lapsed:
            swarm_wake.clear_retry(self.store, lapsed)
        if expired:   # the root member stops showing what they waited for (review #25)
            swarm_wake.settle_rows(self.store, expired, "expired", reason="nothing happened in 24 h")
        for why, rows in dropped.items():
            log.info("swarm: dropped wake-up(s) %s: %s", ", ".join(f"w{w['id']}" for w in rows), why)
            swarm_wake.settle_rows(self.store, rows, "cancelled", reason=why)
        for sid in [sid for sid in due if self._chat(sid)[1] in ACTIVE]:
            due.pop(sid)   # mid-turn: its end writes state.db and the journal, which wakes the loop again
        self.next_due = min(nxt) if nxt else None
        return due

    # ------------------------------------------------------------------ firing
    @staticmethod
    def message(items: list[tuple[str, dict[str, Any], str]]) -> str:
        wakes = [(row, what) for kind, row, what in items if kind == "wake"]
        mails = [(row, what) for kind, row, what in items if kind == "mail"]
        lines = []
        for row, what in wakes:
            lines.append(f"{row['note']} — {what}.")
        for row, what in mails:
            lines.append(f"A helper needs you now — {what}")
        head = f"{swarm_wake.PREFIX} {lines[0]}"
        rest = [f"Also: {ln}" for ln in lines[1:]]
        stopped = [i for row, _ in wakes for i in row.get("stopped_by_person") or []]
        footer = (STOPPED_FOOTER.format(ids=", ".join(stopped), them="it" if len(stopped) == 1 else "them",
                                        their="its" if len(stopped) == 1 else "their")
                  if stopped else FOOTER if wakes else MAIL_FOOTER)
        return "\n".join([head, *rest, "", footer])

    def _gateway_up(self) -> bool:
        try:
            return self.store.gateway_alive(stale_s=GATEWAY_FRESH_S) is not None
        except Exception:  # noqa: BLE001
            return True    # cannot tell: try, start_message answers for it

    async def step(self) -> int:
        """One pass; returns how many continuation turns were started."""
        now = self.clock()
        due = await asyncio.to_thread(self.collect, now)
        if not due:
            return 0
        if not await asyncio.to_thread(self._gateway_up):
            return 0       # booting: its first heartbeat commits swarm.db, which wakes the loop
        started = 0
        for sid, items in due.items():
            text = self.message(items)
            try:
                status, payload = await self.start_message(sid, json.dumps({"message": text}).encode())
            except Exception as exc:  # noqa: BLE001
                status, payload = 0, repr(exc)
            wakes = [row for kind, row, _ in items if kind == "wake"]
            mails = [row for kind, row, _ in items if kind == "mail"]
            if status == 202:
                started += 1
                rid = (payload or {}).get("runId") if isinstance(payload, dict) else None
                what = "; ".join(w for _, _, w in items)
                await asyncio.to_thread(self._fired, sid, wakes, mails, _clip(what, 500), rid)
                log.info("swarm: woke chat %s (%s)", sid, ", ".join(
                    [f"w{w['id']}" for w in wakes] + [f"mail {m['id']}" for m in mails]))
                continue
            if status == 409:
                for key in [f"w{w['id']}" for w in wakes] + [f"m{m['id']}" for m in mails]:
                    self._busy_until[key] = now + BUSY_RETRY_S
                self.next_due = min(x for x in (self.next_due, now + BUSY_RETRY_S) if x is not None)
                continue
            code = _error_code(payload)
            if status in TERMINAL_STATUSES:
                # It will never start (the chat was deleted: 404): final now, not 6 h of retries that keep the
                # instance awake with a past due time (review #8).
                log.warning("swarm: wake turn for chat %s can never start (%s %s): dropped", sid, status, code)
                await asyncio.to_thread(self._dead, wakes, mails, f"the chat cannot take a turn ({status} {code})".strip())
                continue
            if status == 429 and code == PLAN_LIMIT:
                # The plan's daily allowance is used up: wait for it to come back instead of asking every minute; the
                # snapshot reports that time, so a sleeping instance is woken for it (review #22). The park does not
                # count toward GIVE_UP_S; a resetsAt already past (control's window has not rolled yet) is a short
                # re-check that does.
                reset = _resets_at(payload)
                stale = reset is not None and reset <= now
                back = now + PLAN_LIMIT_RECHECK_S if stale else allowance_back_at(payload, now)
                log.info("swarm: wake turn for chat %s waits for the plan's allowance (%s)", sid, _ago(back - now))
                await asyncio.to_thread(self._failed, wakes, now, retry_at=back, park=not stale,
                                        reason="the plan's daily AI allowance was used up")
                for m in mails:
                    self._busy_until[f"m{m['id']}"] = back
                self.next_due = min(x for x in (self.next_due, back) if x is not None)
                continue
            log.warning("swarm: wake turn for chat %s not started (%s %s)", sid, status, str(payload)[:200])
            await asyncio.to_thread(self._failed, wakes, now)
            for m in mails:
                self._busy_until[f"m{m['id']}"] = now + ERROR_BACKOFF_S[0]
            self.next_due = min(x for x in (self.next_due, now + ERROR_BACKOFF_S[0]) if x is not None)
        return started

    def _fired(self, sid: str, wakes: list[dict[str, Any]], mails: list[dict[str, Any]], what: str,
               chat_run_id: str | None) -> None:
        swarm_wake.settle(self.store, [w["id"] for w in wakes], "fired", reason=what, chat_run_id=chat_run_id)
        for w in wakes:
            self._busy_until.pop(f"w{w['id']}", None)
        for run in {w.get("run_id") for w in wakes if w.get("run_id")}:
            swarm_wake.refresh_waiting(self.store, run, sid)
        if mails:
            now = self.clock()
            with self.store.tx() as c:
                c.executemany("UPDATE messages SET meta=json_set(COALESCE(meta, '{}'), '$.woke', ?) WHERE id=?",
                              [(now, m["id"]) for m in mails])
            for m in mails:
                self._busy_until.pop(f"m{m['id']}", None)

    def _failed(self, wakes: list[dict[str, Any]], now: float, *, retry_at: float | None = None, park: bool = False,
                reason: str = "could not start the turn") -> None:
        """Back off (``retry_at``: try again then instead), or give up after ``GIVE_UP_S`` since the first failure.
        ``park`` (the plan's allowance is used up until ``retry_at``): never given up; the give-up clock starts at the
        first failure after it (review #6 of the third review)."""
        gave_up = []
        for w in wakes:
            if park and retry_at is not None:
                swarm_wake.note_failure(self.store, w["id"], retry_at, None, park=True)
                self._busy_until.pop(f"w{w['id']}", None)
                continue
            first = float(w.get("first_hit") or now)
            if now - first > GIVE_UP_S:
                gave_up.append(w)
                continue
            delay = ERROR_BACKOFF_S[min(int(w.get("tries") or 0), len(ERROR_BACKOFF_S) - 1)]
            swarm_wake.note_failure(self.store, w["id"], retry_at if retry_at is not None else now + delay, first)
            self._busy_until.pop(f"w{w['id']}", None)
        if gave_up:
            log.warning("swarm: gave up waking for %s", ", ".join(f"w{w['id']}" for w in gave_up))
            swarm_wake.settle_rows(self.store, gave_up, "failed", reason=reason)
            for w in gave_up:
                self._busy_until.pop(f"w{w['id']}", None)

    def _dead(self, wakes: list[dict[str, Any]], mails: list[dict[str, Any]], reason: str) -> None:
        """The turn can never start: the wakes fail now and the helpers' wake requests are not retried (their mail
        still reaches the root's next turn)."""
        swarm_wake.settle_rows(self.store, wakes, "failed", reason=reason)
        for w in wakes:
            self._busy_until.pop(f"w{w['id']}", None)
        if mails:
            now = self.clock()
            with self.store.tx() as c:
                c.executemany("UPDATE messages SET meta=json_set(COALESCE(meta, '{}'), '$.woke', ?, '$.wake_failed', ?) "
                              "WHERE id=?", [(now, reason, m["id"]) for m in mails])
            for m in mails:
                self._busy_until.pop(f"m{m['id']}", None)
