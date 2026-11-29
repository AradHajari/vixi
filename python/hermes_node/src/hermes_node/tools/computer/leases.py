"""Window leases: which agent may put input into which window (docs/COMPUTER-USE-V2.md §2.4).

Several Vixi agents act on one desktop at the same time (each in its own windows, in the background). Input into a window needs that
window's lease; the holder keeps it while it keeps acting there and loses it `idle_s` after its last input (or at once on release). A
second agent waits up to `wait_s` for the window, then gets `window_busy` (with who holds it and since when) and should do something else.
Reads never lease: any agent can look at any allowed window.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Any, Callable

from hermes_node.tools import ToolError

LEASE_IDLE_S = 20.0
LEASE_WAIT_S = 15.0


@dataclass
class _Lease:
    agent: str
    since: float
    last: float
    active: int = 0


class WindowLeases:
    def __init__(self, clock: Callable[[], float] = time.monotonic, idle_s: float = LEASE_IDLE_S, wait_s: float = LEASE_WAIT_S):
        self.clock, self.idle_s, self.wait_s = clock, idle_s, wait_s
        self._held: dict[tuple[str, str, str], _Lease] = {}
        self._cond = asyncio.Condition()

    def _live(self, key: tuple[str, str, str]) -> _Lease | None:
        lease = self._held.get(key)
        if lease is not None and lease.active <= 0 and self.clock() - lease.last >= self.idle_s:
            del self._held[key]
            return None
        return lease

    def holder(self, desk: str, pid: Any, wid: Any) -> str | None:
        lease = self._live((desk, str(pid), str(wid)))
        return lease.agent if lease else None

    async def acquire(self, desk: str, pid: Any, wid: Any, agent: str) -> tuple[str, str, str]:
        """Take (or renew) the lease on one window for `agent`; returns the key to pass to `done`."""
        key = (desk, str(pid), str(wid))
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self.wait_s          # real time: how long THIS caller waits (the lease clock only ages leases)
        async with self._cond:
            while True:
                lease = self._live(key)
                if lease is None or lease.agent == agent:
                    now = self.clock()
                    if lease is None:
                        lease = self._held[key] = _Lease(agent, now, now)
                    lease.active += 1
                    lease.last = now
                    return key
                left = deadline - loop.time()
                if left <= 0:
                    raise ToolError("window_busy", f"another Vixi helper ({lease.agent}) is working in that window (pid {pid}, window {wid}) "
                                                   f"since {int(self.clock() - lease.since)} s ago. Nothing was sent. Work in another window, "
                                                   "or wait and try again.")
                wake = min(left, max(0.05, lease.last + self.idle_s - self.clock()) if lease.active <= 0 else left)
                try:
                    await asyncio.wait_for(self._cond.wait(), timeout=wake)
                except asyncio.TimeoutError:
                    pass

    async def done(self, key: tuple[str, str, str]) -> None:
        async with self._cond:
            lease = self._held.get(key)
            if lease is not None:
                lease.active = max(0, lease.active - 1)
                lease.last = self.clock()
            self._cond.notify_all()

    async def release_agent(self, agent: str) -> int:
        """Drop every lease `agent` holds (it finished or was stopped)."""
        async with self._cond:
            mine = [k for k, v in self._held.items() if v.agent == agent]
            for k in mine:
                del self._held[k]
            self._cond.notify_all()
            return len(mine)

    def snapshot(self) -> list[dict[str, Any]]:
        out = []
        for k in list(self._held):
            lease = self._live(k)
            if lease:
                out.append({"desktop": k[0], "pid": k[1], "window_id": k[2], "agent": lease.agent, "held_s": int(self.clock() - lease.since)})
        return out
