"""Answer finished background subagents (TST-AGNT-004).

``delegate_task`` in background mode returns at once; when the children finish, upstream appends their results to the
session as a bare ``role=user`` message starting with the ``[ASYNC DELEGATION BATCH COMPLETE`` banner, and nothing runs
the turn that merges them, so the user never gets the promised answer. This watcher reads that from state.db (read-only)
and, if the session has had no reply after a short grace period, starts a normal chat turn in it through the local
API; the model then writes the merged answer into the same transcript. Fail-soft and at most once per completion.
Only the user's chats are continued: a banner inside a helper's own session (a lead that delegated in the background)
is skipped (QA-OTHER-2).

Store-driven (docs/SWARM.md §9): with a swarm store, the loop no longer reads state.db every 5 s. It reads one kv row
of swarm.db (``child_finished``, bumped by ``record_child_finish`` in the gateway) every ``TICK_S``; a change makes
it scan state.db every ``POLL_S`` for the grace period plus ``HOT_S`` (the banner lands right after the children
finish), and while a completion is pending. A slow ``IDLE_POLL_S`` scan stays as the net for background delegations
the store never saw (an image without lane A2's lineage writes).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import sqlite3
import time
from pathlib import Path
from typing import Any, Callable

import httpx

from .activity import _ro_connect
from .hermes_plugin.fsgate import FileGate

log = logging.getLogger("hermes_cloud.delegation")

BANNER = "[ASYNC DELEGATION BATCH COMPLETE"
PROMPT = ("The background subagents you started have finished; their results are in the message above. "
          "Now give the user the final, merged answer to what they asked.")
# Sent after PROMPT (which stays the row's machine-text prefix, also for older chats): the parent copied helper values
# that the helpers themselves had flagged as judgement calls (delegate eval, long-task round 1). Only those: told to
# check every value, it re-scanned all 30 transcripts (28-94K chars of tool output in the merge turn, long-task-2 c1).
CHECK = ("A value a helper gave without a quote from its source, or marked as unsure: check that one value with a single "
         "targeted search in that file (a few lines). Take the rest as the helpers quoted them; do not re-read or re-scan "
         "the sources.")
POLL_S = 5.0          # DelegationWatcher (without a swarm store; with one, only while hot)
TICK_S = 0.5          # swarm.db child_finished check
HOT_S = 30.0
IDLE_POLL_S = 60.0
CRON_POLL_S = 1.0     # CronWatcher: a reminder should land within seconds of its due time
GRACE_S = 8.0
# The app's chats (source api_server): upstream only persists the banner as a delivery row there and never runs a wake
# turn of its own, so waiting the full grace was ~8 s of dead time after "helpers finished".
API_GRACE_S = 2.0
API_SOURCE = "api_server"
IDLE_GATE_S = 30.0    # longest a watcher skips its query while its database files look unchanged (fsgate)
# Upstream's source for a delegate_task child session. Such a session is no chat: the API refuses a turn in it
# (permission_denied), and a continuation posted there only journaled a failed run that listed the helper as a chat.
HELPER_SOURCE = "subagent"


class DelegationWatcher:
    def __init__(self, state_db: Path, api_base: str, key_fn: Callable[[], str], http: httpx.AsyncClient,
                 *, grace_s: float = GRACE_S, api_grace_s: float = API_GRACE_S, swarm: Any = None) -> None:
        self.state_db = state_db
        self.swarm = swarm
        self._seen_tick: Any = object()   # store-driven scheduling (due)
        self._hot_until = 0.0
        self._last_scan = 0.0
        self.api_base = api_base
        self.key_fn = key_fn
        self.http = http
        self.grace_s = grace_s
        self.api_grace_s = min(api_grace_s, grace_s)
        self._last_id: int | None = None                 # highest completion message already seen
        self._pending: dict[int, tuple[str, float, float]] = {}  # message id -> (session, first seen, grace)

    def _query(self) -> dict[int, bool]:
        """Remember new completion messages; for every pending one, whether its session has moved on since."""
        if not self.state_db.exists():
            return {}
        conn = _ro_connect(self.state_db)
        try:
            if self._last_id is None:
                row = conn.execute("SELECT MAX(id) FROM messages WHERE role='user' AND content LIKE ?", (BANNER + "%",)).fetchone()
                self._last_id = int(row[0] or 0)
                return {}
            now = time.monotonic()
            for i, s, source in conn.execute(
                    "SELECT m.id, m.session_id, (SELECT s.source FROM sessions s WHERE s.id = m.session_id) "
                    "FROM messages m WHERE m.role='user' AND m.id > ? AND m.content LIKE ? ORDER BY m.id",
                    (self._last_id, BANNER + "%")).fetchall():
                self._last_id = max(self._last_id, int(i))
                if source != HELPER_SOURCE:   # a helper's session takes no chat turn (HELPER_SOURCE)
                    self._pending[int(i)] = (str(s), now, self.api_grace_s if source == API_SOURCE else self.grace_s)
            return {mid: conn.execute("SELECT 1 FROM messages WHERE session_id=? AND id > ? LIMIT 1", (sid, mid)).fetchone() is not None
                    for mid, (sid, _, _) in self._pending.items()}
        finally:
            conn.close()

    async def scan(self) -> None:
        try:
            moved = await asyncio.to_thread(self._query)
        except sqlite3.Error:
            return
        now = time.monotonic()
        for mid, (sid, since, grace) in list(self._pending.items()):
            if moved.get(mid):  # a reply (or the user's next message) is already there
                del self._pending[mid]
            elif now - since >= grace:
                del self._pending[mid]
                await self._continue(sid)

    async def _continue(self, session: str) -> None:
        key = self.key_fn()
        if not key:
            return
        try:
            async with self.http.stream("POST", f"{self.api_base}/api/sessions/{session}/chat/stream",
                                        json={"message": f"{PROMPT} {CHECK}"}, headers={"Authorization": f"Bearer {key}"},
                                        timeout=httpx.Timeout(30.0, read=900.0)) as r:
                if r.status_code != 200:
                    log.warning("delegation: continuation in %s answered %s", session, r.status_code)
                    return
                async for _ in r.aiter_bytes():
                    pass
            log.info("delegation: answered finished subagents in %s", session)
        except httpx.HTTPError as exc:
            log.warning("delegation: continuation in %s failed: %s", session, type(exc).__name__)

    def _tick(self) -> Any:
        try:
            return self.swarm.kv_get("child_finished")[0]
        except Exception:  # noqa: BLE001 - store trouble: behave as without one (the idle scan still runs)
            return None

    def due(self, tick: Any, now: float) -> bool:
        """Store-driven scheduling: scan when the child-finished tick moved (then stay hot for a while), while a
        completion waits out its grace, or on the slow idle poll."""
        if tick != self._seen_tick:
            self._seen_tick = tick
            self._hot_until = now + self.grace_s + HOT_S
            self._last_scan = now
            return True
        hot = now < self._hot_until
        # A completion waiting out its grace is checked every tick: it is answered as soon as the grace ends.
        if (self._pending or (hot and now - self._last_scan >= POLL_S) or now - self._last_scan >= IDLE_POLL_S
                or self._last_scan == 0.0):
            self._last_scan = now
            return True
        return False

    async def loop(self) -> None:
        # The child-finished tick lives in swarm.db, completions in state.db: no commit to either, nothing to read
        # (the gate still opens every IDLE_GATE_S, and every tick while a completion waits out its grace).
        gate = FileGate(self.state_db, *([self.swarm.path] if getattr(self.swarm, "path", None) else []), max_quiet_s=IDLE_GATE_S)
        while True:
            try:
                if self.swarm is None:
                    await self.scan()
                elif gate.due() or self._pending or time.monotonic() < self._hot_until:
                    tick = await asyncio.to_thread(self._tick)
                    if self.due(tick, time.monotonic()):
                        await self.scan()
            except Exception:  # noqa: BLE001
                log.exception("delegation: scan failed")
            if self.swarm is None:
                await asyncio.sleep(TICK_S if self._pending else POLL_S)
            else:
                await gate.sleep(TICK_S, busy=bool(self._pending) or time.monotonic() < self._hot_until)


class CronWatcher:
    """Tells the user when a scheduled job (reminder, recurring task) has run (TST-AGNT-010, BUG-CONN-5, UX-CONN-11).

    Upstream runs each job in its own ``source='cron'`` session and never writes a p04 ``runs`` row, so neither the
    session reporter nor any client learns about it. This watcher polls state.db every second (cheap: only sessions
    started after a watermark are read, plus the replies of the few still waiting):

    - a new cron session -> ``on_session(id)`` at fire time, so the chat shows in every device's sidebar at once;
    - its first assistant reply -> ``on_session(id)`` again (the title is set by then) and a ``reminder_done``
      ``{sessionId, summary}`` event through control (in-app toast with Open, mobile push). Once per session.

    Sessions that started before this process (minus a boot grace, so a reminder that fired while the sidecar was
    restarting is still announced) are only learned, never announced. Announced ids are kept in ``state_file`` for
    the boot grace window, so a reminder that fired just before a restart or deploy is not toasted and pushed twice.
    """

    LOOKBACK_S = 86400.0     # first scan: how far back cron sessions are read at all
    BOOT_GRACE_S = 120.0     # sessions started this long before boot still count as new
    SLACK_S = 5.0            # started_at is stamped before the row commits; re-read a few seconds behind the mark
    PENDING_TTL_S = 6 * 3600.0  # a job that never answers stops being checked for a reply

    def __init__(self, state_db: Path, emit: Callable[[str, dict], "asyncio.Future | object"],
                 on_session: Callable[[str], None] | None = None, *, poll_s: float = CRON_POLL_S,
                 state_file: Path | None = None) -> None:
        self.state_db = state_db
        self.emit = emit
        self.on_session = on_session
        self.poll_s = poll_s
        self.boot = time.time()
        self._since = self.boot - self.LOOKBACK_S     # watermark: newest cron started_at read so far
        self._first = True
        self._known: dict[str, float] = {}             # cron sessions already read (id -> started_at), near the mark
        self._pending: dict[str, float] = {}           # announced at fire time, waiting for the first reply
        self.state_file = state_file
        self._announced: dict[str, float] = self._load_announced()  # reminder_done sent (id -> started_at)

    def _load_announced(self) -> dict[str, float]:
        if self.state_file is None:
            return {}
        try:
            raw = json.loads(self.state_file.read_text())
            return {str(k): float(v) for k, v in raw.get("announced", {}).items()}
        except (OSError, ValueError, TypeError, AttributeError):
            return {}

    def _save_announced(self) -> None:
        """Only what a restart's boot grace could re-read is kept (bounded file)."""
        floor = time.time() - self.BOOT_GRACE_S - self.SLACK_S - 60.0
        self._announced = {k: v for k, v in self._announced.items() if v > floor}
        if self.state_file is None:
            return
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_file.with_suffix(".tmp")
            tmp.write_text(json.dumps({"announced": self._announced}))
            os.replace(tmp, self.state_file)
        except OSError:
            log.warning("cron: could not save announced reminders", exc_info=True)

    def _query(self) -> tuple[list[str], list[tuple[str, str]]]:
        """``(sessions that just fired, (session, first reply) for those that just answered)``."""
        if not self.state_db.exists():
            return [], []
        conn = _ro_connect(self.state_db)
        try:
            rows = conn.execute("SELECT id, started_at FROM sessions WHERE source = 'cron' AND started_at > ? "
                                "ORDER BY started_at", (self._since - self.SLACK_S,)).fetchall()
            learn_before = self.boot - self.BOOT_GRACE_S if self._first else None
            fired: list[str] = []
            for sid, started in rows:
                sid, started = str(sid), float(started or 0)
                self._since = max(self._since, started)
                if sid in self._known:
                    continue
                self._known[sid] = started
                if learn_before is not None and started < learn_before:
                    continue                            # predates this process: learn only
                fired.append(sid)
                self._pending[sid] = started
            self._first = False
            replied: list[tuple[str, str]] = []
            if self._pending:
                ids = list(self._pending)
                first: dict[str, str] = {}
                for sid, content in conn.execute(
                        f"SELECT session_id, content FROM messages WHERE session_id IN ({','.join('?' * len(ids))}) "
                        "AND role = 'assistant' AND content IS NOT NULL AND content <> '' ORDER BY id", ids):
                    first.setdefault(str(sid), str(content))
                for sid, content in first.items():
                    started = self._pending.pop(sid)
                    if sid in self._announced:
                        continue                        # announced before a restart
                    self._announced[sid] = started
                    replied.append((sid, content))
        finally:
            conn.close()
        floor = self._since - self.SLACK_S            # bounded memory: only ids the next query can still return
        self._known = {k: v for k, v in self._known.items() if v > floor}
        stale = time.time() - self.PENDING_TTL_S
        self._pending = {k: v for k, v in self._pending.items() if v > stale}
        return fired, replied

    def _report(self, sid: str) -> None:
        if self.on_session is None:
            return
        try:
            self.on_session(sid)
        except Exception:  # noqa: BLE001 - the sidebar row is best effort; the toast still goes out
            log.exception("cron: session report failed")

    async def scan(self) -> None:
        try:
            fired, replied = await asyncio.to_thread(self._query)
        except sqlite3.Error:
            return
        for sid in fired:
            self._report(sid)
        for sid, text in [(s, t) for s, t in replied if not t.strip().upper().startswith("[SILENT]")]:  # [SILENT] runs: no toast/push (docs/TIME.md)
            self._report(sid)
            summary = " ".join(text.split())[:140]
            res = self.emit("reminder_done", {"sessionId": sid, "summary": summary})
            if asyncio.iscoroutine(res):
                await res
        if replied:
            await asyncio.to_thread(self._save_announced)

    async def loop(self) -> None:
        # Only a state.db commit can bring a new cron session or reply: skip the query while the file is unchanged.
        gate = FileGate(self.state_db, max_quiet_s=IDLE_GATE_S)
        while True:
            try:
                if gate.due():
                    await self.scan()
            except Exception:  # noqa: BLE001
                log.exception("cron: scan failed")
            await gate.sleep(self.poll_s, busy=bool(self._pending))
