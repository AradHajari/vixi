"""Local approval on the node's TTY (policy `require_local_approval`, HNP `approval.local`)."""

from __future__ import annotations

import asyncio
import contextvars
import os
import select
import sys
import threading
from typing import Awaitable, Callable

PREFIX = "[Vixi AI]"

ApprovalFn = Callable[[str, str, int], Awaitable[bool]]  # (command, cwd, timeout_s) -> allowed

# The tool call being served in this task: {call_id, session_id?, agent_id?} from `tool.invoke` (hnp.Dispatcher.invoke sets it).
# An approval asked while serving it carries these, so the phone and the Mac sheet can say which chat is asking.
CALL_CONTEXT: contextvars.ContextVar[dict[str, str] | None] = contextvars.ContextVar("vixi_call_context", default=None)
CALL_FIELDS = ("session_id", "agent_id", "call_id")


def call_fields(ctx: dict[str, str] | None = None) -> dict[str, str]:
    """The chat identity of the current tool call (only the fields that are known)."""
    ctx = CALL_CONTEXT.get() if ctx is None else ctx
    return {k: v[:200] for k in CALL_FIELDS if isinstance(v := (ctx or {}).get(k), str) and v}

_tty_lock = threading.Lock()


def _ask_console_windows(command: str, cwd: str, timeout_s: int) -> bool:
    """Windows: the console via msvcrt (there is no /dev/tty). No console (the windowless desktop sidecar): deny."""
    import msvcrt  # type: ignore[import-not-found]  # Windows only
    import time
    if not sys.stdin or not sys.stdin.isatty():
        return False
    with _tty_lock:
        msg = f"\n{PREFIX} Vixi wants to run in {cwd}:\n    {command}\nAllow? [y/N] ({timeout_s}s) "
        sys.stderr.write(msg)
        sys.stderr.flush()
        answer, deadline = "", time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            if msvcrt.kbhit():
                ch = msvcrt.getwch()
                if ch in ("\r", "\n"):
                    break
                answer += ch
            else:
                time.sleep(0.05)
        else:
            sys.stderr.write(f"\n{PREFIX} no answer: denied\n")
            return False
        return answer.strip().lower() in ("y", "yes")


def _ask_tty(command: str, cwd: str, timeout_s: int) -> bool:
    if sys.platform == "win32":
        return _ask_console_windows(command, cwd, timeout_s)
    try:
        fd = os.open("/dev/tty", os.O_RDWR | os.O_NOCTTY)
    except OSError:
        return False  # no TTY (daemon/systemd): deny
    with _tty_lock:
        try:
            msg = f"\n{PREFIX} Vixi wants to run in {cwd}:\n    {command}\nAllow? [y/N] ({timeout_s}s) "
            os.write(fd, msg.encode())
            r, _, _ = select.select([fd], [], [], timeout_s)
            if not r:
                os.write(fd, f"\n{PREFIX} no answer: denied\n".encode())
                return False
            answer = os.read(fd, 64).decode(errors="ignore").strip().lower()
            return answer in ("y", "yes")
        finally:
            os.close(fd)


async def tty_approval(command: str, cwd: str, timeout_s: int) -> bool:
    return await asyncio.to_thread(_ask_tty, command, cwd, timeout_s)
