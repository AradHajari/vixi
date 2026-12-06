"""`terminal`: run a shell command in a workspace, stream stdout/stderr, timeout, cancel (kills the process tree).

Shell: `/bin/sh -c` on macOS/Linux; on Windows cmd.exe (default) or PowerShell (`args.shell` / `$HERMES_NODE_SHELL`).
Process groups and tree kill are in `hermes_node.osutil`."""

from __future__ import annotations

import asyncio
import os
import re
import time
from typing import Any, Awaitable, Callable

from hermes_node import osutil
from hermes_node.tools import ToolError
from hermes_node.tools import confine
from hermes_node.tools.confine import Scope, sandbox_available  # noqa: F401  (re-exported)

StreamFn = Callable[[str, str], Awaitable[None]]  # (stream name, chunk)

CAPTURE_LIMIT = 256 * 1024  # bytes per stream kept for the final result
STREAM_LIMIT = 8 * 1024 * 1024  # bytes per call streamed live
FLUSH_BYTES = 32 * 1024
FLUSH_S = 0.1
KILL_GRACE_S = 2.0
BASE_ENV = ("PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "TZ")


# Names a terminal child may never receive or set: they would point it at, or hand it, the node's control surface.
_BLOCKED_ENV = re.compile(r"^(HERMES_|VIXI_|TAVIX|CUA_|DYLD_|LD_|BASH_ENV$|ENV$|ZDOTDIR$|SSH_AUTH_SOCK$)", re.I)


# Names the cloud's `args.env` may never set: they decide WHICH programs and libraries a command loads (so an agent could
# swap `git` or preload code into every child), or belong to the node itself. A command that needs another PATH sets it in
# its own text (`PATH=... cmd`), where the user sees it.
_NO_OVERRIDE_ENV = re.compile(r"^(PATH$|HOME$|SHELL$|NODE_OPTIONS$|LD_|DYLD_|PYTHON|VIXI_|HERMES_)", re.I)


def build_env(env_allow: list[str] | None, extra: dict[str, str] | None = None) -> dict[str, str]:
    """A scrubbed environment: a short base list, plus names the instance asked for, never the node's own variables."""
    base = BASE_ENV + osutil.WINDOWS_BASE_ENV if osutil.is_windows() else BASE_ENV
    env = {k: os.environ[k] for k in base if k in os.environ}
    for k in env_allow or []:
        if isinstance(k, str) and k in os.environ and not _BLOCKED_ENV.match(k):
            env[k] = os.environ[k]
    if not osutil.is_windows():
        env.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin")
    env["HERMES_NODE"] = "1"
    for k, v in (extra or {}).items():
        if isinstance(k, str) and isinstance(v, str) and not _BLOCKED_ENV.match(k) and not _NO_OVERRIDE_ENV.match(k):
            env[k] = v
    return env


def _kill(pid: int, force: bool) -> None:
    osutil.kill_tree(pid, force)


class _Pump:
    """Reads one pipe, keeps a capped capture, and streams coalesced chunks."""

    def __init__(self, name: str, stream: StreamFn | None):
        self.name, self.stream = name, stream
        self.captured = bytearray()
        self.truncated = False
        self.streamed = 0
        self._pending = bytearray()
        self._last = time.monotonic()

    async def _flush(self) -> None:
        if self._pending and self.stream and self.streamed < STREAM_LIMIT:
            chunk = bytes(self._pending[: STREAM_LIMIT - self.streamed])
            self.streamed += len(chunk)
            await self.stream(self.name, chunk.decode("utf-8", "replace"))
        self._pending.clear()
        self._last = time.monotonic()

    async def run(self, reader: asyncio.StreamReader) -> None:
        while True:
            try:
                data = await asyncio.wait_for(reader.read(16384), timeout=FLUSH_S)
            except asyncio.TimeoutError:
                await self._flush()
                continue
            if not data:
                break
            room = CAPTURE_LIMIT - len(self.captured)
            if room > 0:
                self.captured += data[:room]
            if len(data) > max(room, 0):
                self.truncated = True
            self._pending += data
            if len(self._pending) >= FLUSH_BYTES or time.monotonic() - self._last >= FLUSH_S:
                await self._flush()
        await self._flush()


async def run_terminal(
    args: dict[str, Any], cwd: str, *, timeout_s: float, env_allow: list[str] | None,
    stream: StreamFn | None, cancel: asyncio.Event, scope: Scope | None = None,
) -> tuple[dict[str, Any], bool]:
    command = args.get("command")
    if not isinstance(command, str) or not command.strip():
        raise ToolError("invalid_args", "terminal needs args.command (a shell command string)")
    stdin_data = args.get("stdin")
    t0 = time.monotonic()
    shell = args.get("shell") if isinstance(args.get("shell"), str) else None
    if scope is not None and scope.roots:
        wrapped = confine.wrap(command, confine.build_policy(scope.roots, scope.protected, confine.scratch_roots()), shell, scope.confinement)
        if wrapped.mode != "off":
            try:
                confine.refuse_outside(command, cwd, scope.roots, existing_only=wrapped.mode == "os")
            except ToolError:
                wrapped.cleanup()
                raise
    else:
        wrapped = confine.Wrapped(osutil.shell_argv(command, shell), "checked")
    extra: dict[str, Any] = {"preexec_fn": wrapped.preexec, "pass_fds": wrapped.pass_fds} if wrapped.preexec else {}
    try:
        proc = await osutil.spawn(
            wrapped.argv, cwd=cwd, env=build_env(env_allow, args.get("env") if isinstance(args.get("env"), dict) else None),
            stdin=asyncio.subprocess.PIPE if isinstance(stdin_data, str) else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, **extra,
        )
    finally:
        wrapped.cleanup()
    if isinstance(stdin_data, str) and proc.stdin:
        proc.stdin.write(stdin_data.encode())
        await proc.stdin.drain()
        proc.stdin.close()
    out, err = _Pump("stdout", stream), _Pump("stderr", stream)
    pumps = asyncio.gather(out.run(proc.stdout), err.run(proc.stderr))  # type: ignore[arg-type]
    waiter = asyncio.ensure_future(proc.wait())
    cancel_wait = asyncio.ensure_future(cancel.wait())
    timed_out = cancelled = False
    try:
        done, _ = await asyncio.wait({waiter, cancel_wait}, timeout=timeout_s, return_when=asyncio.FIRST_COMPLETED)
        if waiter not in done:
            if cancel_wait in done:
                cancelled = True
            else:
                timed_out = True
            _kill(proc.pid, False)
            try:
                await asyncio.wait_for(asyncio.shield(waiter), KILL_GRACE_S)
            except asyncio.TimeoutError:
                _kill(proc.pid, True)
                await waiter
        else:
            # The shell exited; make sure no background children linger holding the pipes open. (Windows: the tree is gone
            # with its root, so there is nothing to address; a straggler only delays the pumps below by their timeout.)
            if not osutil.is_windows():
                _kill(proc.pid, False)
        try:
            await asyncio.wait_for(pumps, 5)
        except asyncio.TimeoutError:
            _kill(proc.pid, True)
    except asyncio.CancelledError:
        _kill(proc.pid, True)
        pumps.cancel()
        raise
    finally:
        cancel_wait.cancel()
    result = {
        "exit_code": proc.returncode,
        "stdout": out.captured.decode("utf-8", "replace"),
        "stderr": err.captured.decode("utf-8", "replace"),
        "timed_out": timed_out,
        "cancelled": cancelled,
        "duration_ms": int((time.monotonic() - t0) * 1000),
        "cwd": cwd,
        "confinement": wrapped.mode,
    }
    if wrapped.mode == "os" and proc.returncode and any(m in result["stderr"] for m in ("Operation not permitted", "Permission denied")):
        result["note"] = confine.BLOCKED_NOTE
    return result, out.truncated or err.truncated
