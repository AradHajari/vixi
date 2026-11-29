"""The plan's daily AI allowance on the instance (docs/BILLING.md "Plan usage limits", QA-014).

Owner policy: one allowance per plan covers the WHOLE chat (the reply, its research team helpers, automations). Teams
have no budget of their own. When the allowance is used up, the whole chat stops and Vixi says why in plain words.

The person's model key carries the allowance as its LiteLLM budget, so the proxy refuses every model call past it. This
guard makes that stop clean and explained instead of a raw provider error:

* **gate**: a new turn (``POST /api/sessions/<id>/chat[/stream]``, ``POST /v1/runs``) is refused with 429
  ``plan_limit`` and control's message (why, when it resets, the upgrade) before it reaches the gateway. The send path
  never waits on control for this: below the limit (or before the first read) the turn goes straight through on the
  cached answer and a stale cache is refreshed in the background; only a cached "reached" is re-read before refusing.
  A turn that slips past an unknown or stale state is still stopped by the proxy and the tick below;
* **tick**: while anything runs (a chat turn or a swarm run), every few seconds it reads where the person stands; at the
  limit every running turn is stopped with the ``plan_limit`` flag (it ends ``run.failed(plan_limit, message)``) and
  every open swarm run is stopped with the same message as its notice;
* **current**: the cached ``PlanUsage`` for the gateway plugin (socket ``GET /usage``): the assistant's plan section
  and its low-allowance note.

Control's ``GET /internal/instance/usage`` is the source (LiteLLM's key window). Reads are cached: 60 s normally,
10 s near or at the limit. A failed read keeps the last answer and never blocks anything (the proxy's wall still holds).
:meth:`loop` reads once at start so the first chat's prompt section has the plan without waiting.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.usage_guard")

PLAN_LIMIT = "plan_limit"
WARN_FRACTION = 0.75          # mirrors PLAN_USAGE_WARN_FRACTION (@hermes/protocol plan-usage.ts)
FRESH_S = 60.0                # cache age while well under the allowance
NEAR_S = 10.0                 # cache age near or at the limit (a reset or an upgrade lifts the stop quickly)
CONFIRM_S = 2.0               # a refusal re-reads control first unless the answer is this fresh
POLL_S = 5.0
FALLBACK_MESSAGE = ("You've used today's AI allowance on your plan, so Vixi stopped this chat and its helpers. "
                    "It resets at 00:00 UTC; upgrading gives a bigger daily allowance.")
TURN_PATH = re.compile(r"/api/sessions/[^/]+/chat(?:/stream)?")

Fetch = Callable[[], Awaitable[tuple[int, Any]]]
Resp = tuple[int, dict[str, str], bytes]


def is_turn(method: str, path: str) -> bool:
    if method.upper() != "POST":
        return False
    p = path.split("?", 1)[0].rstrip("/")
    return p == "/v1/runs" or bool(TURN_PATH.fullmatch(p))


class UsageGuard:
    def __init__(self, fetch: Fetch, *, clock: Callable[[], float] = time.monotonic,
                 active_runs: Callable[[], list[tuple[str, str]]] = lambda: [],
                 stop_run: Callable[[str, str, tuple[str, str]], Awaitable[Any]] | None = None,
                 open_swarm_runs: Callable[[], list[str]] = lambda: [],
                 stop_swarm: Callable[[str, str], Awaitable[Any]] | None = None, poll_s: float = POLL_S,
                 files_gate: Any = None) -> None:
        self.fetch, self.clock, self.poll_s = fetch, clock, poll_s
        # FileGate over the files runs come from (journal, swarm.db): with nothing live, tick only when it opens.
        self.files_gate, self._live = files_gate, True
        self.active_runs, self.stop_run = active_runs, stop_run
        self.open_swarm_runs, self.stop_swarm = open_swarm_runs, stop_swarm
        self.state: dict[str, Any] | None = None
        self.at = float("-inf")
        self._lock = asyncio.Lock()
        self._stopped: set[str] = set()   # run ids (chat and swarm) already stopped for the limit
        self._refresh: asyncio.Task | None = None

    # ------------------------------------------------------------------ reads
    def _ttl(self) -> float:
        s = self.state
        if s and (s.get("reached") or (s.get("fraction") or 0) >= WARN_FRACTION):
            return NEAR_S
        return FRESH_S

    def _fresh(self, max_age: float) -> bool:
        return self.state is not None and self.clock() - self.at < max_age

    async def current(self, *, max_age: float | None = None) -> dict[str, Any] | None:
        """Control's PlanUsage, cached; None when it was never readable."""
        age = self._ttl() if max_age is None else max_age
        if self._fresh(age):
            return self.state
        async with self._lock:
            if self._fresh(age):
                return self.state
            try:
                status, payload = await self.fetch()
            except Exception as exc:  # noqa: BLE001 - control unreachable: keep the last answer, block nothing new
                status, payload = 0, None
                log.debug("usage read failed: %s", type(exc).__name__)
            self.at = self.clock()   # a failure also waits a full TTL: never hammer control
            if status == 200 and isinstance(payload, dict) and isinstance(payload.get("reached"), bool):
                if payload.get("reached") and not (self.state or {}).get("reached"):
                    log.warning("usage: plan %s allowance reached (%.4f of %s USD)", payload.get("plan"),
                                payload.get("usedUsd") or 0, payload.get("limitUsd"))
                self.state = payload
            return self.state

    def refresh_soon(self) -> None:
        """A stale (or never read) answer is re-read in the background; nothing waits for it."""
        if self._fresh(self._ttl()) or (self._refresh is not None and not self._refresh.done()):
            return
        self._refresh = asyncio.ensure_future(self.current())

    async def peek(self) -> dict[str, Any] | None:
        """The last answer at once (refreshed in the background when stale); waits for control only when there is none
        yet. For the plugin's socket read, which has its own short timeout."""
        if self.state is None:
            return await self.current()
        self.refresh_soon()
        return self.state

    def invalidate(self) -> None:
        """The plan or the window may have changed (control's refresh): the next read asks control."""
        self.at = float("-inf")

    async def stop_reason(self) -> tuple[str, str] | None:
        s = await self.current()
        if s and s.get("reached"):
            return PLAN_LIMIT, str(s.get("message") or FALLBACK_MESSAGE)
        return None

    # ------------------------------------------------------------------ gate (tunnel rewrite_body)
    async def gate(self, method: str, path: str) -> Resp | None:
        """429 ``plan_limit`` for a new turn while the allowance is used up; None lets it through."""
        if not is_turn(method, path):
            return None
        s = self.state
        if not (s and s.get("reached")):
            self.refresh_soon()   # never on the send path: a turn under the limit must not wait on control
            return None
        s = await self.current(max_age=CONFIRM_S)   # it may have reset, or the person just upgraded
        if not (s and s.get("reached")):
            return None
        body = {"error": {"code": PLAN_LIMIT, "message": str(s.get("message") or FALLBACK_MESSAGE),
                          "details": {"resetsAt": s.get("resetsAt"), "upgradeTo": s.get("upgradeTo"), "plan": s.get("plan")}}}
        return 429, {"content-type": "application/json", "cache-control": "no-store"}, json.dumps(body).encode()

    # ------------------------------------------------------------------ stop everything at the limit
    async def tick(self) -> None:
        runs = self.active_runs()
        swarms = self.open_swarm_runs()
        live = {rid for _s, rid in runs} | set(swarms)
        self._live = bool(live)
        self._stopped &= live
        if not live:
            return
        reason = await self.stop_reason()
        if reason is None:
            return
        for session, rid in runs:
            if rid in self._stopped or self.stop_run is None:
                continue
            self._stopped.add(rid)
            log.warning("usage: stopping run=%s session=%s at the plan limit", rid, session)
            try:
                await self.stop_run(session, rid, reason)
            except Exception:  # noqa: BLE001 - the proxy refuses its model calls anyway
                log.exception("usage: stopping run %s failed", rid)
        for rid in swarms:
            if rid in self._stopped or self.stop_swarm is None:
                continue
            self._stopped.add(rid)
            log.warning("usage: stopping swarm run=%s at the plan limit", rid)
            try:
                await self.stop_swarm(rid, reason[1])
            except Exception:  # noqa: BLE001
                log.exception("usage: stopping swarm run %s failed", rid)

    async def loop(self) -> None:
        try:
            await self.current()   # warm: the first chat's plan section and the gate have an answer at once
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("usage: first read failed")
        while True:
            try:
                if self._live or self.files_gate is None or self.files_gate.due():
                    await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the guard must outlive any one bad tick
                log.exception("usage: tick failed")
            if self.files_gate is None:
                await asyncio.sleep(self.poll_s)
            else:
                await self.files_gate.sleep(self.poll_s, busy=self._live)
