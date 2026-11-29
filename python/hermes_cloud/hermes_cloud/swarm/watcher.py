"""Sidecar loop for swarms (docs/SWARM.md §9, §3 session_watch): durability, chat watches, run endings.

Every ``POLL_S`` (fail-soft; each step catches its own errors):

1. **Gateway restarts.** The gateway's swarm thread stamps a heartbeat with its boot id; children of any other boot
   were threads of a dead process: ``reconcile_boot`` marks them interrupted (the gateway does the same at its own
   start, this covers a sidecar that comes up first or a gateway that died without restarting).
2. **Auto resume.** An interrupted run with ``auto_resume`` (default for background runs) gets ONE continuation turn
   in its root chat (``RESUME_PROMPT``, hidden by clients like every ``[VIXI RESUME]`` prompt) naming the interrupted
   helpers, their devices, board items and last steps, so the model re-dispatches them with ``resume_of``. Only when
   the gateway is up, the root chat is idle and has no cut-off turn of its own waiting for resume.py (that turn
   continues the work itself, and two continuations would race: 409). At most ``MAX_RESUMES`` tries per run, spaced
   ``RESUME_RETRY_S``. A helper whose computer went offline is re-placed (another computer, or here) only when the
   lead chose that computer; when the person named it in their request, it is settled as interrupted ("that computer
   went offline") and left out of the automatic resume turn: running it elsewhere is not what they asked for. With only
   such helpers left the run stays interrupted; the person's own Resume brings them back.
3. **Session watches** (``session_links`` kind ``watch``): when the watched chat's turn that was running (or the next
   one) ends, a system message lands in the watching run's root mailbox, a ``swarm.notice`` goes on the watching chat
   and a push goes out (instance event ``watch_done``: control relays it to clients as a ``reminder_done`` frame, the
   in-app toast, and pushes it titled "Vixi AI: chat finished").
4. **Run endings.** A run with no active helper whose root chat has been idle for ``FINALIZE_IDLE_S`` is ``done``;
   after ``FINALIZE_ANSWERED_S`` when the root's last turn completed after the last helper and ended on its answer.
5. Held-back ``swarm.run`` events and channel ``emit`` requests the gateway did not take in 3 s (sent to the
   journal directly) are flushed.
6. **Wake-ups** (``wake_me``, ``send_to(root, wake=true)``; swarm/wake.py): a due one starts a ``[VIXI WAKE]``
   continuation turn in its idle chat. The loop also wakes at the next due time (not only on a file change).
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
from ..activity import _ro_connect
from ..hands import name_key
from ..hermes_plugin import swarm_events
from ..hermes_plugin.fsgate import FileGate
from . import store as st
from .wake import WakeStep

log = logging.getLogger("hermes_cloud.swarm")

POLL_S = 1.0
FINALIZE_IDLE_S = 60.0
FINALIZE_ANSWERED_S = 3.0   # the root already gave its answer after the last helper finished: the run card ends now
MAX_RESUMES = 2
RESUME_RETRY_S = 60.0
EMIT_RECLAIM_S = 3.0
ACTIVE = ("running", "waiting_for_approval")
TERMINAL = ("completed", "failed", "cancelled")

RESUME_HEAD = "[VIXI RESUME] Vixi restarted while helpers were working on run {run} ({title})."
LOST_HEAD = "[VIXI RESUME] The computer running helpers on run {run} ({title}) went offline."
HOST_LOST_KEY = "host_lost:"   # + member id: kv row RemoteHelpers writes when it settles a helper's host as gone
NAMED_LOST_KEY = "named_lost:"  # + member id: its computer, named by the person, went offline; never re-dispatched
NAMED_LOST_STEP = "That computer went offline"
REQUEST_MESSAGES = 3           # the person's last messages up to the helper's start: where they would name a device


def resume_prompt(run: dict[str, Any], members: list[dict[str, Any]], board: list[dict[str, Any]]) -> str:
    """``members[i]["host_lost"]``: that helper stopped because the computer running it went offline (not a restart)."""
    lost = [m for m in members if m.get("host_lost")]
    head = LOST_HEAD if lost and len(lost) == len(members) else RESUME_HEAD
    lines = [head.format(run=run["id"], title=json.dumps(run.get("title") or "untitled")),
             "These helpers stopped mid-task:"]
    for m in members[:20]:
        bits = [f"goal: {swarm_events.clip(m.get('goal'), 300)}"]
        if m.get("node") and m.get("host_lost"):
            bits.append(f"was on device: {m['node']}, which went offline")
        elif m.get("node"):
            bits.append(f"device: {m['node']}")
        if m.get("board_item"):
            bits.append(f"board item: {m['board_item']}")
        if m.get("step"):
            bits.append(f"last step: {swarm_events.clip(m['step'], 200)}")
        item = next((it for it in board if it.get("id") == m.get("board_item")), None) if m.get("board_item") else None
        note = next((n.get("text") for n in reversed((item or {}).get("notes") or [])
                     if isinstance(n, dict) and n.get("text")), None)
        if note:
            bits.append(f"last progress note: {swarm_events.clip(' '.join(str(note).split()), 200)}")
        lines.append(f"- {m['id']} ({'; '.join(bits)})")
    if board:
        lines.append("Board now:")
        for it in board[:40]:
            lines.append(f"- {it['id']} [{it['status']}] {swarm_events.clip(it['title'], 120)}"
                         + (f" (owner {it['owner']})" if it.get("owner") else ""))
    lines.append("Re-dispatch exactly these helpers now with delegate_task: same goal and device, their board item, "
                 "and resume_of set to the member id above, so each continues from the board. Do not redo items that "
                 "are done. When they report back, give the person the merged answer.")
    if lost:
        lines.append("For a helper whose device went offline, do not use that device again: pick another connected "
                     "computer (nodes_list) or run it here (no device).")
    return "\n".join(lines)


class SwarmWatcher:
    def __init__(self, store: st.Store, home: Path, start_message: Callable[[str, bytes], Awaitable[tuple[int, Any]]],
                 *, push: Callable[[str, dict[str, Any]], Awaitable[Any]] | None = None,
                 title: Callable[[str], Awaitable[str | None]] | None = None, poll_s: float = POLL_S,
                 finalize_idle_s: float = FINALIZE_IDLE_S,
                 stop_member: Callable[[str, str], Awaitable[Any]] | None = None):
        self.store, self.home, self.start_message = store, home, start_message
        # A helper whose loop runs on another computer does not die with the gateway: stop it there before the resume
        # turn re-dispatches its goal (remote_helpers.stop; a no-op for a helper that ran here).
        self.stop_member = stop_member
        self.push, self.title, self.poll_s, self.finalize_idle_s = push, title, poll_s, finalize_idle_s
        self._reconciled_boot: str | None = None
        self._watch_seen: dict[int, str] = {}      # watch link id -> chat run id seen active
        self._idle_since: dict[str, float] = {}    # run id -> when it was first seen with nothing active
        self._busy = True                          # open runs at the last scan (finalize timing needs every tick)
        self.wakes = WakeStep(store, home, start_message)

    # ------------------------------------------------------------------ journal reads (sync, worker thread)
    def _chat_state(self, sid: str) -> tuple[str | None, str]:
        row = events_journal.run_row(self.home, sid)
        return (row[0], row[1]) if row else (None, "idle")

    def _person_named(self, sid: str, node: str, before: float | None) -> bool:
        """Did the person name ``node`` in the root chat's request (their last messages up to the helper's start)?
        Then the device is theirs to choose, not the lead's (curly/straight quotes and case do not matter)."""
        key = name_key(node)
        db = self.home / "state.db"
        if not key or not db.exists():
            return False
        try:
            c = _ro_connect(db)
            try:
                rows = c.execute("SELECT content FROM messages WHERE session_id=? AND role='user' AND content IS NOT NULL "
                                 "AND (? IS NULL OR timestamp IS NULL OR timestamp<=?) ORDER BY id DESC LIMIT ?",
                                 (sid, before, before, REQUEST_MESSAGES)).fetchall()
            finally:
                c.close()
        except Exception:  # noqa: BLE001
            return False
        # whole words only: a computer called "Pi" or "Mac" is not named by "pip install" or "machine"
        pat = re.compile(r"(?<!\w)" + re.escape(key) + r"(?!\w)")
        return any(pat.search(name_key(str(r[0]))) for r in rows)

    def _settle_named_lost(self, run: dict[str, Any], members: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
        """Split off the helpers whose person-named computer went offline: marked (kv), their step says so, and they
        stay ``interrupted`` (the person sees it; nothing runs it on another device). Returns the members left and how
        many were held back."""
        keep, held = [], 0
        for m in members:
            if (m.get("parent_id") or "root") == "root" and m.get("node") and m.get("host_lost") \
                    and self._person_named(run["root_session_id"], str(m["node"]), m.get("started_at")):
                self.store.kv_set(NAMED_LOST_KEY + str(m["id"]), {"device": m["node"], "at": time.time()})
                with self.store.tx() as c:
                    c.execute("UPDATE members SET step=?, updated_at=? WHERE run_id=? AND id=?",
                              (NAMED_LOST_STEP, time.time(), run["id"], m["id"]))
                log.info("swarm: %s stays interrupted: %s (named by the person) went offline", m["id"], m["node"])
                held += 1
                continue
            if self.store.kv_get(NAMED_LOST_KEY + str(m["id"]))[0] is not None:
                held += 1
                continue
            keep.append(m)
        return keep, held

    def _chat_active(self, sid: str) -> bool:
        return self._chat_state(sid)[1] in ACTIVE

    def _last_answer(self, sid: str) -> str:
        db = self.home / "state.db"
        if not db.exists():
            return ""
        try:
            c = _ro_connect(db)
            try:
                r = c.execute("SELECT content FROM messages WHERE session_id=? AND role='assistant' AND content IS NOT "
                              "NULL AND content<>'' ORDER BY id DESC LIMIT 1", (sid,)).fetchone()
            finally:
                c.close()
        except Exception:  # noqa: BLE001
            return ""
        return str(r[0]) if r else ""

    # ------------------------------------------------------------------ steps
    def reconcile_step(self) -> list[str]:
        hb = self.store.gateway_alive()
        if not hb or hb.get("boot") == self._reconciled_boot:
            return []
        self._reconciled_boot = str(hb.get("boot"))
        return self.store.reconcile_boot(self._reconciled_boot)

    async def reconcile_and_stop(self) -> list[str]:
        runs = await asyncio.to_thread(self.reconcile_step)
        if runs and self.stop_member is not None:
            ids = [str(m["id"]) for rid in runs for m in await asyncio.to_thread(self.store.interrupted_members, rid)]

            async def stop(mid: str) -> None:
                try:
                    await self.stop_member(mid, "Vixi restarted")
                except Exception:  # noqa: BLE001 - best effort; the host also settles it lost when we vanish
                    log.warning("swarm: stopping %s after the restart failed", mid, exc_info=True)
            # Together: each stop may wait out a silent host's timeout (15 s), and the resume step runs after this one.
            await asyncio.gather(*(stop(mid) for mid in ids))
        return runs

    def _resumable(self, now: float) -> list[dict[str, Any]]:
        if not self.store.gateway_alive():
            return []
        out = []
        for run in self.store.interrupted_runs(auto_only=True):
            r = self.store.conn().execute("SELECT resume_attempts, resumed_at FROM runs WHERE id=?", (run["id"],)).fetchone()
            if r is None or r[0] >= MAX_RESUMES or (r[1] and now - r[1] < RESUME_RETRY_S):
                continue
            root = run["root_session_id"]
            if self._chat_active(root) or events_journal.interrupted_row(self.home, root):
                continue
            out.append(run)
        return out

    async def resume(self, run: dict[str, Any], *, by_user: bool = False) -> tuple[int, Any]:
        members = await asyncio.to_thread(self.store.interrupted_members, run["id"])
        for m in members:
            try:
                m["host_lost"] = (await asyncio.to_thread(self.store.kv_get, HOST_LOST_KEY + str(m["id"])))[0] is not None
            except Exception:  # noqa: BLE001
                m["host_lost"] = False
        held = 0
        if not by_user:   # the person's own Resume is their answer: those helpers go back in the resume turn
            try:
                members, held = await asyncio.to_thread(self._settle_named_lost, run, members)
            except Exception:  # noqa: BLE001 - never blocks the resume of the other helpers
                log.warning("swarm: named-device check failed for %s", run["id"], exc_info=True)
        if not members and held:
            # Only helpers waiting for the computer the person named: the run stays interrupted (their Resume is the way
            # on); counted as a try so the automatic resume does not re-check it every poll.
            await asyncio.to_thread(self.store.note_resume, run["id"])
            return 200, {"ok": True, "started": False, "reason": "waiting for the named computer"}
        if not members:
            await asyncio.to_thread(self.store.set_run_status, run["id"], "running")
            return 200, {"ok": True, "started": False, "reason": "nothing to resume"}
        board = await asyncio.to_thread(self.store.board, run["id"])
        await asyncio.to_thread(self.store.note_resume, run["id"])
        status, payload = await self.start_message(run["root_session_id"],
                                                   json.dumps({"message": resume_prompt(run, members, board)}).encode())
        if status == 202:
            await asyncio.to_thread(self.store.set_run_status, run["id"], "running",
                                    notice="Picking the run back up." if not by_user else None)
            log.info("swarm: resumed %s (%d helpers)", run["id"], len(members))
            return 202, {"ok": True, "started": True, "chat_run_id": (payload or {}).get("runId")}
        log.warning("swarm: resume of %s answered %s", run["id"], status)
        return status, payload

    async def resume_step(self) -> None:
        for run in await asyncio.to_thread(self._resumable, time.time()):
            await self.resume(run)

    def _watch_due(self) -> list[tuple[dict[str, Any], str]]:
        """Watches whose chat run ended. ``body.chat_run_id`` = the run active when the watch was set (None if the
        chat was idle; then ``body.idle_run_id`` is its last, finished run and the NEXT run is the one watched)."""
        due = []
        for link in self.store.open_links("watch"):
            body = link["body"] or {}
            row = events_journal.run_row(self.home, link["to_session"])
            rid, state, updated = (row[0], row[1], row[2]) if row else (None, "idle", 0.0)
            seen = self._watch_seen.get(link["id"]) or body.get("chat_run_id")
            if state in ACTIVE:
                if seen and seen != rid:
                    due.append((link, seen))      # the watched run ended and another started already
                else:
                    self._watch_seen[link["id"]] = str(rid)
            elif seen:
                due.append((link, seen))
            elif rid and rid != body.get("idle_run_id") and updated >= float(link["created_at"] or 0):
                due.append((link, str(rid)))      # a run started and ended between two polls
        return due

    async def watch_step(self) -> None:
        for link, _ in await asyncio.to_thread(self._watch_due):
            if not await asyncio.to_thread(self.store.deliver_link, link["id"]):
                continue
            self._watch_seen.pop(link["id"], None)
            sid = link["to_session"]
            name = None
            if self.title:
                try:
                    name = await self.title(sid)
                except Exception:  # noqa: BLE001
                    name = None
            answer = await asyncio.to_thread(self._last_answer, sid)
            label = f"“{name}”" if name else "The chat you watched"
            text = f"{label} finished" + (f": {swarm_events.clip(' '.join(answer.split()), 500)}" if answer else ".")
            frm = link["from_session"]
            if link.get("run_id") and frm and frm != "user":
                try:
                    await asyncio.to_thread(self.store.send, link["run_id"], f"session:{sid}", "root", text,
                                            kind="system", meta={"session": sid, "watch": True}, resolve=False)
                except st.SwarmError:
                    pass
            notice_on = frm if frm and frm != "user" else sid
            self.store.emit(notice_on, "swarm.notice", {"run_id": link.get("run_id"), "level": "info", "text": text,
                                                        "session": sid})
            if self.push:
                try:
                    await self.push("watch_done", {"sessionId": sid, "summary": swarm_events.clip(text, 200)})
                except Exception:  # noqa: BLE001
                    pass

    def _coder_only(self, run_id: str) -> bool:
        """Every helper of this run is an external coding agent's delegation (code_delegate: member ids `coder:*`), all ended, and the
        root chat is idle: nothing else will spawn on this run, so its card ends now instead of after the idle minute (seen live
        2026-11-24: "Working with helpers · Working" for a minute after Claude Code reported)."""
        try:
            kids = [m for m in self.store.members(run_id) if m.get("kind") != "root"]
        except Exception:  # noqa: BLE001
            return False
        return bool(kids) and all(str(m.get("id") or "").startswith("coder:") and m.get("status") in ("done", "failed", "stopped") for m in kids)

    def _answered_after_helpers(self, run: dict[str, Any]) -> bool:
        """The root chat's last turn completed after the run's last helper finished, ending on an assistant message:
        the merged answer is in, nothing will move this run again."""
        row = events_journal.run_row(self.home, run["root_session_id"])
        if not row or row[1] != "completed":
            return False
        last_child = self.store.conn().execute("SELECT max(updated_at) FROM members WHERE run_id=? AND kind='child'",
                                               (run["id"],)).fetchone()[0]
        if last_child is None or row[2] <= float(last_child):
            return False
        db = self.home / "state.db"
        if not db.exists():
            return False
        try:
            c = _ro_connect(db)
            try:
                r = c.execute("SELECT role FROM messages WHERE session_id=? ORDER BY id DESC LIMIT 1",
                              (run["root_session_id"],)).fetchone()
            finally:
                c.close()
        except Exception:  # noqa: BLE001
            return False
        return bool(r and r[0] == "assistant")

    def finalize_step(self, now: float | None = None) -> list[str]:
        now = now or time.time()
        done = []
        runs = self.store.open_runs()
        self._busy = bool(runs)
        for run in runs:
            rid = run["id"]
            if self.store.active_children(rid) or self._chat_active(run["root_session_id"]):
                self._idle_since.pop(rid, None)
                continue
            since = self._idle_since.setdefault(rid, max(now, float(run["updated_at"] or 0)))
            wait = self.finalize_idle_s
            if wait > FINALIZE_ANSWERED_S and now - float(run["updated_at"] or 0) >= FINALIZE_ANSWERED_S \
                    and (self._coder_only(rid) or self._answered_after_helpers(run)):
                wait = FINALIZE_ANSWERED_S
            if now - since >= wait and now - float(run["updated_at"] or 0) >= wait:
                self.store.set_run_status(rid, "done")
                self._idle_since.pop(rid, None)
                done.append(rid)
        return done

    def emits_step(self) -> None:
        for req in self.store.control_reclaim("emit", EMIT_RECLAIM_S):
            b = req["body"] or {}
            swarm_events.journal_append(str(b.get("session") or ""), str(b.get("name") or ""), b.get("payload") or {},
                                        h=self.home)
        self.store.emitter.flush()

    async def scan(self) -> None:
        for name, step in (("reconcile", self.reconcile_and_stop),
                           ("resume", self.resume_step), ("watch", self.watch_step),
                           ("finalize", lambda: asyncio.to_thread(self.finalize_step)),
                           ("emits", lambda: asyncio.to_thread(self.emits_step)), ("wake", self.wakes.step)):
            try:
                await step()
            except Exception as exc:  # noqa: BLE001 - one broken step never stops the others
                log.warning("swarm: %s step failed: %s: %s", name, type(exc).__name__, exc)

    async def loop(self) -> None:
        # Idle cost (perf 2026-11-15): with no open run, every step's input is a commit to swarm.db, the events journal
        # or state.db; while those files are unchanged the five steps (four worker-thread hops) are skipped.
        # processes.json (the process registry's checkpoint): a wake-up on a background process ending.
        gate = FileGate(self.store.path, events_journal.journal_path(self.home), self.home / "state.db",
                        self.home / "processes.json", max_quiet_s=30.0)
        loop = asyncio.get_running_loop()
        while True:
            nxt = self.wakes.next_due
            if gate.due() or self._busy or (nxt is not None and time.time() >= nxt):
                await self.scan()
            # A timed wake-up (or its retry) due before the gate's quiet limit wakes the loop then, with no file change.
            timer, handle, nxt = None, None, self.wakes.next_due
            if nxt is not None:
                timer = asyncio.Event()
                handle = loop.call_later(max(0.0, nxt - time.time()), timer.set)
            try:
                await gate.sleep(self.poll_s, busy=self._busy, also=timer)
            finally:
                if handle is not None:
                    handle.cancel()
