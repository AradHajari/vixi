"""Resume a turn that a restart cut off (QA 2026-10-29 UX-PERM-6, fixes/agent-internal-text-leaks.md §3.3 B).

Upstream settles an API-server session turn that a restart or shutdown interrupted as ``interrupted`` and never runs it
again; the gateway patch (p05 + vixi_events) records such turns in the journal's ``interrupted`` table, and a run still
going when the process was killed is recorded at the next start (``reason='killed'``). This module, in the sidecar:

* ``Resumer.loop``: once the gateway is up, resumes every fresh record of an earlier gateway process automatically,
  through ``Agent.start_message`` (the same path a client send takes: approvals, Auto mode, the journal, every device's
  live view and the done/needs-input push behave as for a normal turn). The clients hide ``RESUME_PROMPT`` (activity.ts
  ``isInternalPrompt``) and show "Vixi restarted and picked this up again".
* ``Resumer.resume_now``: the Continue button (``POST /hermes-cloud/sessions/:id/resume``), same checks except freshness,
  attempts and the account switch, because the user asked.

Never resumed: a user Stop (no record), an automation turn (not recorded), a session where the user already sent
something newer (the runs row moved on or is active; a new message drops the record). Not resumed automatically, but
kept ("held") so the chat shows the restart notice with Continue (``state``'s ``interrupted``): a record older than
``FRESH_S``, one tried ``MAX_ATTEMPTS`` times, and one written before this container started when control set
``HERMES_RESUME_INTERRUPTED=0`` (the sleep that ended the previous wake was a user-forced sleep or an org kill switch), and
one the person's own sign-out cut off (``reason='signed_out'``, stop_reason.py): they left on purpose, Continue does it.
The switch covers only that boundary: a gateway restart, OOM or crash later in the same wake is resumed as usual.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import sqlite3
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from . import events_journal
from .hermes_plugin.fsgate import FileGate

log = logging.getLogger("hermes_cloud.resume")

# Model-facing English; the only copy (clients hide it by its "[VIXI RESUME]" tag, a prefix: what follows may vary).
RESUME_PROMPT = (
    "[VIXI RESUME] Vixi restarted while you were working on the user's last request, so that turn stopped early. "
    "Continue it now from the first step that has no recorded result above. Do not repeat steps whose results are "
    "already shown. A command whose approval was withdrawn because of the restart never ran: ask for approval again "
    "if it is still needed. A payment that was open when the turn stopped has been cancelled and is never completed by "
    "this resume: if the purchase is still wanted, propose it again and ask the person to approve it again. "
    "Mention the restart only if it changed the result.")
# Context DESIGN (continuity): the resume turn names where the turn stopped and what is still going, so the agent picks
# up instead of redoing work or waiting forever. Both parts are optional (nothing to say: the plain prompt).
STEP_OPEN = ("Your last step, {call}, has no recorded result: the restart cut it off, so it may or may not have taken "
             "effect. Check its effect before running it again.")
STEP_DONE = "Your last recorded step was {call}; its result is above."
LIVE_NOTE = ("Those are still running or scheduled from before the restart: do not start them again. Their results "
             "reach you on their own (or check them); continue with the rest of the task meanwhile.")
ARGS_MAX = 160


def _call_text(call: dict[str, Any]) -> str:
    fn = call.get("function") if isinstance(call.get("function"), dict) else {}
    name = str(fn.get("name") or call.get("name") or "a tool")
    args = fn.get("arguments") if fn else call.get("arguments")
    if not isinstance(args, str):
        args = json.dumps(args, ensure_ascii=False) if args else ""
    args = " ".join(args.split())
    if len(args) > ARGS_MAX:
        args = args[: ARGS_MAX - 1] + "…"
    return f"{name}({args})" if args and args != "{}" else name


def last_step(messages: list[dict[str, Any]] | None) -> str:
    """One sentence on the cut-off turn's last tool step, from the chat's last rows (``GET .../messages``): one with no
    result (it may have run: check before redoing it) or the last one that has one. "" when the turn made no step."""
    rows = [m for m in messages or [] if isinstance(m, dict) and m.get("role") in ("user", "assistant", "tool")
            and m.get("display_kind") != FAILED_TURN]
    answered = {str(m.get("tool_call_id")) for m in rows if m.get("role") == "tool" and m.get("tool_call_id")}
    for m in reversed(rows):
        if m.get("role") == "user":
            return ""   # the turn's own request: it made no step yet
        calls = [c for c in (m.get("tool_calls") or []) if isinstance(c, dict)] if m.get("role") == "assistant" else []
        if not calls:
            continue
        open_ = [c for c in calls if str(c.get("id") or "") not in answered]
        if open_:
            return STEP_OPEN.format(call=", ".join(_call_text(c) for c in open_))
        return STEP_DONE.format(call=_call_text(calls[-1]))
    return ""


def live_state(sid: str) -> str:
    """``hermes_plugin.context_state.live_state`` (the turn-context lane's contract): running helpers, pending wakes,
    background processes and turns of this chat; "" when nothing is in flight or it cannot be read."""
    try:
        from .hermes_plugin import context_state
        return str(context_state.live_state(sid) or "").strip()
    except Exception:  # noqa: BLE001 - the resume must start even without it
        log.debug("resume: live state of %s unreadable", sid, exc_info=True)
        return ""


def resume_prompt(sid: str, messages: list[dict[str, Any]] | None = None, *, live: str | None = None) -> str:
    """``RESUME_PROMPT`` plus the cut-off turn's last step and what is still in flight for the chat."""
    parts = [RESUME_PROMPT]
    step = last_step(messages)
    if step:
        parts.append(step)
    state = live_state(sid) if live is None else live.strip()
    if state:
        parts.append(f"{state}\n{LIVE_NOTE}")
    return "\n\n".join(parts)
FRESH_S = 15 * 60
MAX_ATTEMPTS = 2
POLL_S = 5.0
START_CHECK_S = 1.0
# QA-095: the store refuses (409) to resolve an execution it still believes is live (the fence of a killed process lands
# lazily, and the dead container's turn lease may still be held); ask again a few times before giving up.
RELEASE_RETRIES = 5
RELEASE_RETRY_S = 2.0
ACTIVE_STATES = ("running", "waiting_for_approval")
TERMINAL_STATES = ("completed", "failed", "cancelled")
FAILED_TURN = "failed_turn"


def enabled() -> bool:
    """False when control says the previous wake ended on purpose (``HERMES_RESUME_INTERRUPTED=0``)."""
    return os.environ.get("HERMES_RESUME_INTERRUPTED", "1").strip() != "0"


_SIDECAR_STARTED = time.time()


def container_started(proc: Path = Path("/proc")) -> float:
    """When this container started (its PID 1, the s6 init), epoch seconds; the sidecar's own start when /proc can't say.
    Records with an earlier ``at`` belong to the previous wake (a killed run's ``at`` is its last journaled event)."""
    try:
        btime = next(float(line.split()[1]) for line in (proc / "stat").read_text().splitlines() if line.startswith("btime "))
        fields = (proc / "1" / "stat").read_text().rsplit(")", 1)[1].split()
        return btime + int(fields[19]) / os.sysconf("SC_CLK_TCK")   # field 22: starttime, in clock ticks since boot
    except (OSError, ValueError, IndexError, StopIteration):
        return _SIDECAR_STARTED


def tail_open(messages: list[dict[str, Any]]) -> bool:
    """True when the session's last visible row is not a finished answer: a failed-turn boundary (the restart notice),
    the user's own message, or a tool step that never got its answer. A plain assistant reply means the turn finished."""
    rows = [m for m in messages if isinstance(m, dict) and m.get("role") not in ("session_meta", "system")]
    if not rows:
        return False
    last = rows[-1]
    if last.get("role") == "assistant":
        return last.get("display_kind") == FAILED_TURN or bool(last.get("tool_calls"))
    return last.get("role") in ("user", "tool")


def moved_on(row: dict[str, Any], run: tuple[str, str, float] | None) -> bool:
    """Something runs in the session now, or a newer run happened since the record (the user already moved on)."""
    if run is None:
        return False
    run_id, state, _ = run
    return state in ACTIVE_STATES or bool(row.get("run_id") and run_id and run_id != row["run_id"])


def decide(row: dict[str, Any], run: tuple[str, str, float] | None, messages: list[dict[str, Any]], *,
           now: float, booted: float, auto: bool = True) -> str:
    """``resume``, ``hold`` (cut off and still open, but not resumed automatically: Continue does it) or ``drop`` (the
    module docstring's rules). ``run``: the session's ``(run_id, state, updated)``; ``booted``: container start."""
    if moved_on(row, run) or not tail_open(messages):
        return "drop"
    if auto:
        at = float(row.get("at") or 0)
        if (now - at > FRESH_S or int(row.get("attempts") or 0) >= MAX_ATTEMPTS
                or row.get("reason") == "signed_out"   # the person left on purpose: nothing runs until they press Continue
                or (not enabled() and at < booted)):
            return "hold"
    return "resume"


def should_resume(row: dict[str, Any], run: tuple[str, str, float] | None, messages: list[dict[str, Any]], *,
                  now: float, booted: float = float("inf"), auto: bool = True) -> bool:
    return decide(row, run, messages, now=now, booted=booted, auto=auto) == "resume"


class Resumer:
    def __init__(self, agent: Any):
        self.agent = agent
        self.home = agent.s.hermes_home
        self.booted = container_started()
        self._inflight: set[str] = set()
        self._continuing: set[str] = set()   # sessions whose Continue is starting a run
        self._held: set[tuple[str, float]] = set()   # (session, at): kept for Continue, not resumed automatically
        self._tasks: set[asyncio.Task] = set()

    def _headers(self) -> dict[str, str]:
        key = self.agent.s.local_api_key()
        return {"Authorization": f"Bearer {key}"} if key else {}

    async def _read(self, sid: str) -> tuple[int, list[dict[str, Any]] | None]:
        """The chat's last rows with the gateway's HTTP status (0: could not ask), so a missing chat (404) is told apart
        from a gateway that cannot answer."""
        try:
            r = await self.agent.http.get(
                self.agent.s.api_base + f"/api/sessions/{quote(sid, safe='')}/messages",
                params={"order": "latest", "limit": "8"}, timeout=10.0, headers=self._headers())
        except httpx.HTTPError:
            return 0, None
        if r.status_code != 200:
            return r.status_code, None
        try:
            data = (r.json() or {}).get("data")
        except ValueError:
            return 200, None
        return 200, data if isinstance(data, list) else None

    async def _tail(self, sid: str) -> list[dict[str, Any]] | None:
        return (await self._read(sid))[1]

    def _stuck_admissions(self, sid: str | None, statuses: tuple[str, ...] = ("unknown", "started")) -> list[tuple[str, str | None, Any]]:
        """``(run_id, admission_id, generation)`` of the session's lost executions read from the gateway's own ledger
        (``state.db`` ``session_admissions``, read-only). The ``runs`` journal row holds only the session's LATEST run
        (the failed resume attempt replaces the killed one) and the gateway's run id aliases die with the process, so
        the ids alone can miss the fenced admission (QA-095 on staging: GET said nothing, no release was ever logged)."""
        if not sid:
            return []
        path = self.home / "state.db"
        if not path.exists():
            return []
        try:
            db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=3)
            try:
                marks = ",".join("?" * len(statuses))
                rows = db.execute("SELECT request_id, admission_id, generation FROM session_admissions "
                                  f"WHERE target_session_id=? AND status IN ({marks}) AND principal_id='api'",
                                  (sid, *statuses)).fetchall()
            finally:
                db.close()
        except sqlite3.Error:
            return []
        return [(str(r[0]), r[1], r[2]) for r in rows if r[0]]

    async def release_unknown(self, *run_ids: str | None, sid: str | None = None,
                              statuses: tuple[str, ...] = ("unknown", "started")) -> int:
        """QA-095: a run the killed gateway process had claimed is fenced ``unknown`` by the next process, and the
        session's every later turn fails ``unknown_execution`` until that is acknowledged. The lost execution will not
        finish, so acknowledge it (``POST /v1/runs/:id/resolve-unknown``; nothing is replayed: the cut-off turn is what
        Continue / the automatic resume restarts). Handles every post-crash state: the run reads ``unknown`` (generation
        from the run), ``running`` with no process behind it (the fence lands lazily; try, the store refuses a live
        one), or is unknown to the API (404: the admission is read from the ledger by session). Returns how many."""
        released = 0
        base = self.agent.s.api_base
        # run id -> (admission_id, generation) known from the ledger; None for ids only the journal remembers
        cands: dict[str, tuple[Any, Any] | None] = {r: None for r in dict.fromkeys(r for r in run_ids if r)}
        for rid, adm, gen in self._stuck_admissions(sid, statuses):
            cands[rid] = (adm, gen)
        for run_id, ledger in cands.items():
            r = None
            for attempt in range(RELEASE_RETRIES):
                if attempt:
                    await asyncio.sleep(RELEASE_RETRY_S)
                try:
                    admission, generation = ledger if ledger else (None, None)
                    r = await self.agent.http.get(f"{base}/v1/runs/{quote(run_id, safe='')}", timeout=5.0, headers=self._headers())
                    body = r.json() if r.status_code == 200 else None
                    if isinstance(body, dict):
                        if body.get("status") not in ("unknown", "running") or (body["status"] == "running" and ledger is None):
                            r = None   # nothing to release (finished, or a live run the ledger does not vouch for)
                            break
                        admission, generation = body.get("admission_id") or admission, body.get("execution_generation", generation)
                    elif ledger is None:
                        r = None
                        break
                    if admission is None or generation is None:
                        r = None
                        break
                    r = await self.agent.http.post(
                        f"{base}/v1/runs/{quote(run_id, safe='')}/resolve-unknown", timeout=10.0, headers=self._headers(),
                        json={"admission_id": admission, "execution_generation": generation})
                except (httpx.HTTPError, ValueError):
                    log.warning("resume: could not release the lost execution of run %s", run_id)
                    r = None
                    break
                if r.status_code != 409:
                    break
            if r is None:
                continue
            if r.status_code == 200:
                released += 1
                log.info("resume: released the lost execution of run %s", run_id)
            else:
                log.warning("resume: release of run %s refused (%s)", run_id, r.status_code)
        return released

    async def release_before_send(self, sid: str) -> int:
        """A user's new message in a chat whose killed run is fenced ``unknown`` would fail ``unknown_execution`` for
        good (QA-095): acknowledge the lost execution first. Only the ledger's ``unknown`` rows (a live run is never
        touched); a cheap read-only query when there is nothing to release."""
        return await self.release_unknown(sid=sid, statuses=("unknown",))

    async def _start(self, sid: str, *, by_user: bool = False, messages: list[dict[str, Any]] | None = None) -> tuple[int, Any]:
        """The resume turn. Only the person's Continue counts as their activity; the automatic resume is Vixi's own
        turn and must not hold the instance for the idle window (review #7). ``messages``: the chat's last rows (the
        prompt names the cut-off step)."""
        prompt = await asyncio.to_thread(resume_prompt, sid, messages)
        return await self.agent.start_message(sid, json.dumps({"message": prompt}).encode(), user_activity=by_user)

    # ---------------------------------------------------------------- automatic
    async def loop(self) -> None:
        # Interrupted records are journal rows: with none at the last pass, skip the read while the journal is unchanged.
        gate = FileGate(events_journal.journal_path(self.home), max_quiet_s=60.0)
        self._had_rows = True
        while True:
            try:
                if self._had_rows or gate.due():
                    await self.scan()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - never take the sidecar down
                log.exception("resume: scan failed")
            await gate.sleep(POLL_S, busy=self._had_rows)

    async def scan(self, now: float | None = None) -> list[str]:
        """One pass: resumes the eligible records, drops the ones that will never be. Returns the resumed session ids."""
        rows = await asyncio.to_thread(events_journal.interrupted_rows, self.home)
        self._had_rows = bool(rows)
        if not rows:
            return []
        started = await asyncio.to_thread(events_journal.gateway_started, self.home)
        # Only records of an earlier gateway process (never one written while this one is still draining).
        rows = [r for r in rows if r["session"] not in self._inflight and (r["session"], r["at"]) not in self._held
                and started and r["at"] <= started]
        if not rows or not (await self.agent.api_health())[0]:
            return []
        resumed = []
        for row in rows:
            sid = row["session"]
            await self.release_unknown(row.get("run_id"), sid=sid)   # a killed run's execution blocks every later turn
            messages = await self._tail(sid)
            if messages is None:
                continue  # the gateway could not answer now: try again next pass
            run = await asyncio.to_thread(events_journal.run_row, self.home, sid)
            verdict = decide(row, run, messages, now=time.time() if now is None else now, booted=self.booted)
            if verdict == "hold":
                self._held.add((sid, row["at"]))
                log.info("resume: %s held for Continue (%s, %d tries)", sid, row["reason"], row["attempts"])
                continue
            if verdict == "drop":
                await asyncio.to_thread(events_journal.drop_interrupted, self.home, sid, row["at"])
                continue
            status, payload = await self._start(sid, messages=messages)
            if status == 202 and isinstance(payload, dict) and payload.get("runId"):
                await asyncio.to_thread(events_journal.bump_interrupted, self.home, sid)
                log.info("resume: %s resumed after %s (run %s)", sid, row["reason"], payload["runId"])
                resumed.append(sid)
                self._watch(sid, str(payload["runId"]), row["at"])
            elif status == 409:
                await asyncio.to_thread(events_journal.drop_interrupted, self.home, sid, row["at"])  # the user is talking
            else:
                log.warning("resume: %s not resumed (%s %s)", sid, status, payload)
        return resumed

    def _watch(self, sid: str, run_id: str, at: float) -> None:
        self._inflight.add(sid)
        task = asyncio.create_task(self._until_done(sid, run_id, at))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _until_done(self, sid: str, run_id: str, at: float, *, every: float = 3.0, limit_s: float = 6 * 3600) -> None:
        """Deletes the record once the resumed run ended (unless the resume itself was recorded as cut off since)."""
        deadline = time.monotonic() + limit_s
        try:
            while time.monotonic() < deadline:
                run = await asyncio.to_thread(events_journal.run_row, self.home, sid)
                if run is None or run[0] != run_id or run[1] in TERMINAL_STATES:
                    break
                await asyncio.sleep(every)
            await asyncio.to_thread(events_journal.drop_interrupted, self.home, sid, at)
        finally:
            self._inflight.discard(sid)

    # ---------------------------------------------------------------- Continue
    async def _failed_fast(self, sid: str, run_id: str) -> bool:
        """True when the run we just started was already over as ``failed`` within ``START_CHECK_S`` (a run that cannot
        start ends in milliseconds, journal ``run.failed``): the 202 alone does not mean the turn is running."""
        deadline = time.monotonic() + START_CHECK_S
        while True:
            run = await asyncio.to_thread(events_journal.run_row, self.home, sid)
            if run is not None and run[0] == run_id:
                if run[1] == "failed":
                    return True
                if run[1] in ("completed", "cancelled"):
                    return False
            if time.monotonic() >= deadline:
                return False
            await asyncio.sleep(0.05)

    async def resume_now(self, sid: str) -> tuple[int, Any]:
        """``POST /hermes-cloud/sessions/:id/resume``: 202 ``{runId}``; 409 ``run_active`` (also a second Continue while
        the first is starting) / ``nothing_to_resume``; 404 ``not_found`` for a chat that does not exist; 502 when the
        gateway cannot be read or the run did not start."""
        if sid in self._continuing:
            return 409, {"error": {"code": "run_active", "message": "This chat is already running."}}
        self._continuing.add(sid)
        try:
            return await self._resume_now(sid)
        finally:
            self._continuing.discard(sid)

    async def _resume_now(self, sid: str) -> tuple[int, Any]:
        run = await asyncio.to_thread(events_journal.run_row, self.home, sid)
        if run is not None and run[1] in ACTIVE_STATES:
            return 409, {"error": {"code": "run_active", "run_id": run[0], "message": "This chat is already running."}}
        code, messages = await self._read(sid)
        if code == 404:
            return 404, {"error": {"code": "not_found", "message": "This chat does not exist."}}
        if messages is None:
            return 502, {"error": {"code": "instance_unavailable", "message": "could not read the chat"}}
        if decide({}, run, messages, now=time.time(), booted=self.booted, auto=False) != "resume":
            return 409, {"error": {"code": "nothing_to_resume", "message": "This chat has nothing left to continue."}}
        record = await asyncio.to_thread(events_journal.interrupted_row, self.home, sid)
        for attempt in (1, 2):
            await self.release_unknown(run[0] if run else None, (record or {}).get("run_id"), sid=sid)
            status, payload = await self._start(sid, by_user=True, messages=messages)
            if status != 202 or not isinstance(payload, dict) or not payload.get("runId"):
                return status, payload
            if not await self._failed_fast(sid, str(payload["runId"])):
                await asyncio.to_thread(events_journal.drop_interrupted, self.home, sid)
                return status, payload
            run = await asyncio.to_thread(events_journal.run_row, self.home, sid)   # the failed run may hold the fence
            log.warning("resume: %s run %s failed at once (try %d)", sid, payload["runId"], attempt)
        return 502, {"error": {"code": "resume_failed", "message": "Vixi could not pick this chat up again. Try sending your message."}}
