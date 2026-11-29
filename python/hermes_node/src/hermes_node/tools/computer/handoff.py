"""Desks and the hand-off gate (docs/COMPUTER-USE-V2.md §2.1, §2.3).

A Desk is where an agent acts. The host desk is the user's own Mac: background only, and the ONE way to put an app in front there is
`Desk.foreground(...)`, which runs a short burst only while the user is idle, only for a window on the user's current Space, one burst at
a time, and gives the user's own app the front back afterwards. A VM desk (Vixi's own desktop) has nobody looking at it: foreground is
free there (still one burst at a time, so two agents never fight over its single key window).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Callable

from hermes_node.tools import ToolError
from hermes_node.tools.computer import hostos

log = logging.getLogger("hermes_node.computer")

IDLE_S = 1.5          # the user must have left the keyboard and mouse alone this long before a burst starts
WAIT_S = 20.0         # how long a burst waits for the user to go idle before it is refused (user_busy)
POLL_S = 0.1
HANDOFF_MODES = ("auto", "never")

NEEDS_OWN_DESKTOP = ("this step needs the app in front, which would take the user's screen away (their keyboard focus, their Space). "
                     "Nothing was sent. Next: do the whole task on Vixi's own desktop (computer_use open_desktop, then launch the app there "
                     "with desktop=<id>), or tell the user what you need them to click.")
OTHER_SPACE = ("that window is on another Space: bringing it to the front would switch the user's screen to it. Nothing was sent. Next: "
               "keep working in the background (clicks, typing and values work on any Space), or do this step on Vixi's own desktop "
               "(open_desktop).")
USER_BUSY = ("the user is using this Mac right now, so Vixi did not take the screen for this step. Nothing was sent. Next: try again "
             "in a little while, do the task on Vixi's own desktop (open_desktop), or ask the user.")


@dataclass
class Burst:
    """What one foreground burst did (reported in the action's result as `handoff`)."""
    reason: str
    waited_s: float = 0.0
    took_s: float = 0.0
    restored: bool = True
    interrupted: bool = False        # the user touched the keyboard or mouse during the burst: the agent must re-read, not assume

    def report(self) -> dict[str, Any]:
        out: dict[str, Any] = {"reason": self.reason, "ms": int(self.took_s * 1000)}
        if self.waited_s >= 0.05:
            out["waited_ms"] = int(self.waited_s * 1000)
        if self.interrupted:
            out["user_interrupted"] = True
        if not self.restored:
            out["front_not_restored"] = True
        return out


@dataclass
class Desk:
    """One desktop. `kind` is "host" (the user's Mac) or "vm" (Vixi's own). Host bursts read the real machine through `idle`/`front`/
    `activate` (injectable for tests)."""
    id: str = "host"
    kind: str = "host"
    mode: str = "auto"               # host only: "auto" (idle-gated bursts) or "never" (refuse every foreground step)
    idle: Callable[[], float] = hostos.user_idle_s
    front: Callable[[], tuple[int | None, str | None]] = hostos.frontmost
    activate: Callable[[int], bool] = hostos.activate_pid
    windows: Callable[[], "list[dict] | None"] = hostos.onscreen_windows      # host: the real on-screen window stack, front to back
    foreground_ok: Callable[[], bool] = hostos.foreground_ok                # host: False where input in front needs a system consent dialog
    clock: Callable[[], float] = time.monotonic
    sleep: Callable[[float], Any] = asyncio.sleep
    idle_s: float = IDLE_S
    wait_s: float = WAIT_S
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    bursts: list[Burst] = field(default_factory=list)       # the last few (status / evals)

    @property
    def is_host(self) -> bool:
        return self.kind == "host"

    @contextlib.asynccontextmanager
    async def foreground(self, reason: str, *, on_current_space: bool | None = None) -> AsyncIterator[Burst]:
        """Hold the right to put an app in front for one short step. On the host: refused (`needs_own_desktop`) when the user switched
        hand-offs off; refused (`other_space`) when the window is on another Space; waits for the user to be idle (up to wait_s, then
        `user_busy`); afterwards gives the user's own app the front back and reports whether the user touched anything meanwhile."""
        b = Burst(reason)
        if not self.is_host:
            async with self.lock:
                t0 = self.clock()
                yield b
                b.took_s = self.clock() - t0
            return
        if self.mode == "never" or not self.foreground_ok():
            raise ToolError("needs_own_desktop", NEEDS_OWN_DESKTOP)
        if on_current_space is False:
            raise ToolError("other_space", OTHER_SPACE)
        async with self.lock:
            t_wait = self.clock()
            while self.idle() < self.idle_s:
                if self.clock() - t_wait >= self.wait_s:
                    raise ToolError("user_busy", USER_BUSY)
                await self.sleep(POLL_S)
            b.waited_s = self.clock() - t_wait
            user_pid, user_app = self.front()
            t0 = self.clock()
            try:
                yield b
            finally:
                b.took_s = self.clock() - t0
                # input since the burst began = the user came back mid-burst (the agent's own input is not HID input)
                b.interrupted = self.idle() < b.took_s
                now_pid, _ = self.front()
                if user_pid is not None and now_pid != user_pid:
                    b.restored = bool(self.activate(user_pid))
                self.bursts = (self.bursts + [b])[-20:]
                log.info("computer handoff reason=%s waited_ms=%d ms=%d restored=%s interrupted=%s front=%s", reason, b.waited_s * 1000,
                         b.took_s * 1000, b.restored, b.interrupted, user_app)
