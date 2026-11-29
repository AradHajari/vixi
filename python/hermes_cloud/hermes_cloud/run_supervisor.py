"""Run supervisor: every run ends with a terminal event, even when the gateway cannot write one.

The gateway journals exactly one ``run.completed | run.failed | run.cancelled`` per run while it is alive
(images/hermes-user/patches/p04). This loop covers what it cannot: the gateway process is gone or wedged, a run
vanished from it, or the user's computer dropped mid-task and never came back. It acts only on facts (health failing
three ticks in a row, a 404 run, a computer offline for ``NODE_GONE_S`` with a lost call, a model that only reasons for
``NO_PROGRESS_S``, a turn past ``MAX_RUN_S``), never on silence alone.
"""
from __future__ import annotations

import asyncio
import logging
import time
from pathlib import Path
from typing import Any, Callable, Protocol

from . import events_journal, stop_reason
from .hermes_plugin.fsgate import FileGate
from .hands import HandsRouter

log = logging.getLogger("hermes_cloud.run_supervisor")

POLL_S = 5.0
HEALTH_FAILS = 3          # consecutive failed /health ticks (about 15 s) before the gateway counts as down
NODE_GONE_S = 300.0       # a lost computer that has not come back by now ends the run
STOP_GRACE_S = 15.0       # the gateway must end a run we asked it to stop within this, else we write the verdict
TERMINAL_GRACE_S = 10.0   # the gateway says a run is over; its journal terminal event is due within this

NO_PROGRESS_S = 600.0     # QA-097: a run whose model only reasons (no tool step, no answer text) this long is stuck
MAX_RUN_S = 4 * 3600.0    # wall clock of one turn; background processes and background turns are not part of it

NO_PROGRESS = ("no_progress", "Vixi stopped this turn because it was not getting anywhere. Try again, or shorten the message.")
RUN_TOO_LONG = ("run_too_long", "Vixi stopped this turn because it ran for hours. Send a follow-up to continue.")
NODE_OFFLINE = ("node_offline", "Your computer went offline.")
RESTARTED = ("instance_restarted", "Vixi restarted while working. Press Continue to pick up where it left off.")
INTERRUPTED = ("interrupted", "Vixi was interrupted before it could finish. Press Continue to pick up where it left off.")
RUN_TERMINAL = ("completed", "failed", "cancelled", "interrupted")


class Gateway(Protocol):
    async def healthy(self) -> bool: ...

    async def run_status(self, run_id: str) -> str | None:
        """The run's status, ``"missing"`` on a 404, None when the gateway could not be asked."""

    async def stop(self, run_id: str) -> bool: ...


class RunSupervisor:
    def __init__(self, home: Path, gateway: Gateway, hands: HandsRouter, *, clock: Callable[[], float] = time.time,
                 poll_s: float = POLL_S) -> None:
        self.home, self.gateway, self.hands, self.clock, self.poll_s = home, gateway, hands, clock, poll_s
        self.health_fails = 0
        self._stopping: dict[str, tuple[float, tuple[str, str]]] = {}   # run id -> (asked at, reason)
        self._ended_seen: dict[str, float] = {}                         # run id -> when the gateway first said "over"
        self._sessions: dict[str, str] = {}                             # live run id -> its session

    def _fail(self, session: str, run_id: str, reason: tuple[str, str]) -> None:
        if events_journal.fail_run(self.home, session, run_id, *reason):
            log.warning("run_supervisor: run=%s session=%s code=%s", run_id, session, reason[0])
        self._stopping.pop(run_id, None)
        self._ended_seen.pop(run_id, None)
        self.hands.lost.pop(session, None)

    async def tick(self) -> None:
        runs = events_journal.active_runs(self.home)
        live = {r[1] for r in runs}
        for table in (self._stopping, self._ended_seen):
            for rid in [k for k in table if k not in live]:
                del table[rid]
        for rid, session in list(self._sessions.items()):   # a run that ended takes its lost-call record with it
            if rid not in live:
                del self._sessions[rid]
                self.hands.lost.pop(session, None)
        self._sessions.update({r[1]: r[0] for r in runs})
        if not runs:
            self.health_fails = 0
            return
        self.health_fails = 0 if await self.gateway.healthy() else self.health_fails + 1
        if self.health_fails >= HEALTH_FAILS:   # no gateway, so no second writer
            # The owner's own stop (sign-out, quit, update: stop_reason.py) is named as such; anything else is a crash.
            reason = stop_reason.failure(self.home, max_age_s=stop_reason.LIVE_AGE_S) or RESTARTED
            for session, run_id, _state, _upd in runs:
                self._fail(session, run_id, reason)
            return
        if self.health_fails:
            return
        now = self.clock()
        for session, run_id, state, _upd in runs:
            if run_id in self._stopping:
                asked, reason = self._stopping[run_id]
                if now - asked >= STOP_GRACE_S:  # the gateway did not end it: it is wedged
                    self._fail(session, run_id, reason)
                continue
            status = await self.gateway.run_status(run_id)
            if status == "missing":
                self._fail(session, run_id, INTERRUPTED)
            elif status in RUN_TERMINAL:
                seen = self._ended_seen.setdefault(run_id, now)
                if now - seen >= TERMINAL_GRACE_S:
                    self._fail(session, run_id, INTERRUPTED)
            elif (verdict := self._stalled(session, run_id, state, now)) is not None:
                log.warning("run_supervisor: run=%s session=%s stopping, %s", run_id, session, verdict[0])
                await self.stop_with(session, run_id, verdict)
            elif self._computer_gone(session, run_id, now):
                log.warning("run_supervisor: run=%s session=%s stopping, computer gone", run_id, session)
                await self.stop_with(session, run_id, NODE_OFFLINE)

    async def stop_with(self, session: str, run_id: str, reason: tuple[str, str]) -> None:
        """Stop a live run so it ends ``run.failed(code, message)``: flag first (the gateway's terminal event carries
        it), then ask the gateway; a gateway that does not end it within ``STOP_GRACE_S`` gets the verdict written.
        Also used at the plan's usage limit (usage_guard.py)."""
        if run_id in self._stopping:
            return
        now = self.clock()
        events_journal.set_flag(self.home, session, run_id, *reason)
        self._stopping[run_id] = (now, reason)
        if not await self.gateway.stop(run_id):
            self._stopping[run_id] = (now - STOP_GRACE_S, reason)  # could not even ask: write it now

    def _stalled(self, session: str, run_id: str, state: str, now: float) -> tuple[str, str] | None:
        """The wall-clock and no-progress watchdog (QA-097). Only a ``running`` run: one waiting for the person's
        approval is waiting on them, and a tool call still running (a long command) is not the model stalling."""
        if state != "running":
            return None
        started = events_journal.run_started_at(self.home, session, run_id)
        if started is None:
            return None
        if now - started >= MAX_RUN_S:
            return RUN_TOO_LONG
        last, tool_open = events_journal.run_progress(self.home, session, run_id)
        if not tool_open and now - max(last or 0.0, started) >= NO_PROGRESS_S:
            return NO_PROGRESS
        return None

    def _computer_gone(self, session: str, run_id: str, now: float) -> bool:
        lost = self.hands.lost.get(session)
        if not lost or now - lost[1] < NODE_GONE_S:
            return False
        started = events_journal.run_started_at(self.home, session, run_id)
        if started is None or lost[1] < started:   # lost by an earlier run: this one is not waiting on that computer
            return False
        node = self.hands.nodes.get(lost[0])
        return node is None or not node.online(now)

    async def loop(self) -> None:
        # With no live run, only a journal commit can start one: skip the (event-loop) sqlite read while it is unchanged.
        gate = FileGate(events_journal.journal_path(self.home), max_quiet_s=30.0)
        while True:
            try:
                if self._sessions or gate.due():
                    await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the supervisor must outlive any one bad tick
                log.exception("run_supervisor: tick failed")
            await gate.sleep(self.poll_s, busy=bool(self._sessions))


class HttpGateway:
    """The local Hermes API as the supervisor sees it."""

    def __init__(self, http: Any, api_base: str, api_key_fn: Callable[[], str]) -> None:
        self.http, self.base, self.key_fn = http, api_base.rstrip("/"), api_key_fn

    def _headers(self) -> dict[str, str]:
        key = self.key_fn()
        return {"Authorization": f"Bearer {key}"} if key else {}

    async def healthy(self) -> bool:
        try:
            r = await self.http.get(self.base + "/health", headers=self._headers(), timeout=3.0)
            return r.status_code < 500
        except Exception:  # noqa: BLE001 - any failure to answer counts as down
            return False

    async def run_status(self, run_id: str) -> str | None:
        try:
            r = await self.http.get(f"{self.base}/v1/runs/{run_id}", headers=self._headers(), timeout=5.0)
            if r.status_code == 404:
                return "missing"
            return str(r.json().get("status") or "") or None if r.status_code == 200 else None
        except Exception:  # noqa: BLE001
            return None

    async def stop(self, run_id: str) -> bool:
        try:
            r = await self.http.post(f"{self.base}/v1/runs/{run_id}/stop", headers=self._headers(), timeout=5.0)
            return r.status_code < 400
        except Exception:  # noqa: BLE001
            return False
