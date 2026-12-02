"""CoderAdapter: one interface for every coding agent. A driver turns its tool's native stream into events.

Design credit: T3 Code's provider drivers (MIT): one process per run, native protocol in, normalized events out.
Vixi never reads or stores the tool's subscription token: the tool's own login lives in its own store.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import signal
import subprocess
import sys
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from .events import SCHEMA_VERSION, clip, now

Emit = Callable[[dict[str, Any]], Awaitable[None] | None]


@dataclass
class RunSpec:
    prompt: str
    cwd: str
    model: str | None = None
    mode: str = "accept_edits"          # ask | accept_edits | plan | auto
    session_id: str | None = None       # resume
    env_extra: dict[str, str] = field(default_factory=dict)   # BYOK key etc., injected into the child only
    timeout_s: float = 1800.0
    policy: dict[str, Any] = field(default_factory=dict)     # {auto: bool, allow: [str]}: coders/policy.py
    mcp: dict[str, Any] | None = None   # the Vixi MCP server for this run: {"command": exe, "args": [...]} (coders/mcp_server.py)
    instructions: str | None = None     # Vixi's helper instructions (system prompt where the agent takes one, else before the prompt)

    def __post_init__(self) -> None:
        # both go into argv after a flag (`--model X`): a value like "--yolo" would be parsed as a flag of its own
        for k in ("model", "session_id"):
            v = getattr(self, k)
            if v is not None and (not isinstance(v, str) or v.startswith("-")):
                raise ValueError(f"invalid {k}")


HELPER = ("You are working for Vixi, the user's assistant, on the task below. Work autonomously to completion. If you are blocked on a "
          "decision only the user can make, call the vixi ask_parent tool (don't stop to ask in text); use tell_parent only for milestones. "
          "For web pages or desktop apps, use your own browser or computer tools if you have them, else vixi_browser or vixi_computer. "
          "Finish with a short report: what you changed (files), how you verified it, anything left open.")


def with_instructions(spec: RunSpec) -> str:
    """The prompt with Vixi's instructions in front, for agents without a system-prompt flag."""
    return f"{spec.instructions}\n\n---\n\n{spec.prompt}" if spec.instructions else spec.prompt


class KeepAwake:
    """Hold a `caffeinate -i` while turns run (Mac) so the computer does not sleep mid-turn. Reference counted."""
    _n = 0
    _proc: subprocess.Popen | None = None

    @classmethod
    def acquire(cls) -> None:
        cls._n += 1
        if cls._n == 1 and sys.platform == "darwin" and shutil.which("caffeinate"):
            try:
                cls._proc = subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())], stdin=subprocess.DEVNULL,
                                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            except OSError:
                cls._proc = None

    @classmethod
    def release(cls) -> None:
        cls._n = max(0, cls._n - 1)
        if cls._n == 0 and cls._proc is not None:
            with contextlib.suppress(Exception):
                cls._proc.terminate()
            cls._proc = None

    @classmethod
    def active(cls) -> bool:
        return cls._n > 0


class CoderAdapter:
    """Subclass and implement `_argv` + `_handle`(line) or override `_drive`."""
    agent = "base"
    binary = ""

    def __init__(self, path: str | None = None, env: dict[str, str] | None = None):
        self.path = path or shutil.which(self.binary, path=(env or os.environ).get("PATH"))
        self.base_env = dict(env if env is not None else os.environ)
        self.run_id = uuid.uuid4().hex[:12]
        self.seq = 0
        self._emit: Emit | None = None
        self.proc: asyncio.subprocess.Process | None = None
        self.pending: dict[str, asyncio.Future[str]] = {}
        self.last_message = ""
        self.decline_message: dict[str, str] = {}   # the user's words with a decline: the agent is told why
        self.session_id: str | None = None
        self.files_changed: set[str] = set()
        self.outcome = "completed"
        self.stop_reason = ""
        self._finished = False
        self._cancelled = False
        self.spec: RunSpec | None = None
        self.model: str | None = None
        self.tool_seen: dict[str, dict[str, Any]] = {}
        self.cost_usd: float | None = None   # sum of reported `usage` costs; None = the tool reports none
        self.summary = ""                    # the last whole assistant message (what the delegation card shows)
        self.session_allow: set[tuple[str, str]] = set()   # (tool, first word) the user allowed for the rest of this run

    # ---- events
    async def emit(self, type_: str, **kw: Any) -> None:
        self.seq += 1
        ev = {"v": SCHEMA_VERSION, "seq": self.seq, "ts": now(), "run_id": self.run_id, "agent": self.agent, "type": type_, **kw}
        for k in ("text", "output", "unified", "detail"):
            if isinstance(ev.get(k), str):
                ev[k], cut = clip(ev[k])
                if cut:
                    ev["truncated"] = True
        if type_ == "usage" and isinstance(kw.get("cost_usd"), (int, float)):
            self.cost_usd = (self.cost_usd or 0.0) + float(kw["cost_usd"])
        elif type_ == "message" and isinstance(kw.get("text"), str) and kw["text"].strip():
            self.summary = kw["text"].strip()[:4000]
        if self._emit is not None:
            r = self._emit(ev)
            if asyncio.iscoroutine(r):
                await r

    mcp_ok = True      # takes the Vixi MCP server for a run (RunSpec.mcp)
    live = False       # True: send_live() puts a message into the running process (Claude Code stream-json)

    async def send_live(self, text: str) -> bool:
        """Deliver a user message into the running turn. False: this agent cannot (the caller cancels and resumes instead)."""
        return False

    def _local(self, kind: str, tool: str, command: str | None, paths: list[str] | None) -> tuple[str, str]:
        from .policy import decide
        spec = self.spec or RunSpec(prompt="", cwd=".")
        key = (tool, (command or "").split(None, 1)[0] if command else "")
        d, rule = decide(tool, kind=kind, command=command, paths=paths, cwd=spec.cwd, mode=spec.mode, policy=spec.policy)
        if d == "ask" and key in self.session_allow and not rule.startswith("danger"):
            return "allow", "allowed for this run"
        return d, rule

    async def ask(self, kind: str, tool: str, title: str, detail: str = "", options: tuple[str, ...] = ("allow_once", "allow_session", "decline"),
                  policy: str | None = None, command: str | None = None, paths: list[str] | None = None) -> str:
        """Decide locally when the policy can (coders/policy.py; recorded as `approval.auto`), else emit an approval.request and
        wait for `resolve()`. The danger list always asks, in every mode."""
        d, rule = self._local(kind, tool, command, paths)
        if d == "allow":
            await self.emit("approval.auto", tool=tool, title=clip(title, 160)[0], decision="allow", rule=rule,
                            **({"detail": clip(detail, 300)[0]} if detail else {}))
            return "allow_once"
        aid = uuid.uuid4().hex[:10]
        fut: asyncio.Future[str] = asyncio.get_running_loop().create_future()
        self.pending[aid] = fut
        await self.emit("status", state="waiting_approval")
        await self.emit("approval.request", id=aid, kind=kind, tool=tool, title=title, detail=detail, options=list(options), rule=rule)
        try:
            decision = await fut
        finally:
            self.pending.pop(aid, None)
            self.last_message = self.decline_message.pop(aid, "")
        if decision == "allow_session":
            self.session_allow.add((tool, (command or "").split(None, 1)[0] if command else ""))
        await self.emit("approval.resolved", id=aid, decision=decision, by="user")
        await self.emit("status", state="running")
        return decision

    def resolve(self, approval_id: str, decision: str, message: str = "") -> bool:
        f = self.pending.get(approval_id)
        if f and not f.done():
            if message:
                self.decline_message[approval_id] = message
            f.set_result(decision if decision in ("allow_once", "allow_session", "decline") else "decline")
            return True
        return False

    # ---- run
    def env_for(self, spec: RunSpec) -> dict[str, str]:
        env = dict(self.base_env)
        env.update(spec.env_extra)
        env["PWD"] = spec.cwd      # some CLIs (OpenCode's shared service) trust $PWD over the process cwd
        return env

    def argv(self, spec: RunSpec) -> list[str]:
        raise NotImplementedError

    async def drive(self, spec: RunSpec) -> None:
        """Default: spawn argv, stream stdout lines into `on_line`."""
        await self._spawn(self.argv(spec), spec)
        assert self.proc and self.proc.stdout
        await self._pump_lines(self.on_line)
        rc = await self.proc.wait()
        err = (await self.proc.stderr.read()).decode("utf-8", "replace") if self.proc.stderr else ""
        await self.on_exit(rc, err)

    async def _spawn(self, argv: list[str], spec: RunSpec, stdin: bool = False) -> None:
        self.proc = await asyncio.create_subprocess_exec(
            *argv, cwd=spec.cwd, env=self.env_for(spec), stdin=asyncio.subprocess.PIPE if stdin else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, start_new_session=True, limit=16 * 1024 * 1024)

    async def _pump_lines(self, handler: Callable[[dict[str, Any]], Awaitable[None]]) -> None:
        assert self.proc and self.proc.stdout
        async for raw in self.proc.stdout:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("{"):
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if isinstance(obj, dict):
                await handler(obj)

    async def on_line(self, obj: dict[str, Any]) -> None:
        raise NotImplementedError

    async def on_exit(self, rc: int | None, stderr: str) -> None:
        if rc not in (0, None) and not self._cancelled and not self._finished and self.outcome == "completed":
            from .events import classify_limit
            msg, _ = clip(stderr.strip().splitlines()[-1] if stderr.strip() else f"exit code {rc}", 400)
            lim = classify_limit(stderr)
            self.outcome = "limited" if lim else "failed"
            await self.emit("error", code="limit" if lim else "crash", message=msg, retryable=lim)

    async def run(self, spec: RunSpec, emit: Emit) -> dict[str, Any]:
        self._emit, self.spec, self.model = emit, spec, spec.model
        t0 = now()
        if not self.path:
            await self.emit("error", code="not_installed", message=f"{self.agent} is not installed on this computer.", retryable=False)
            await self.emit("run.finished", outcome="failed", stop_reason="not_installed", duration_ms=0, session_id=None, files_changed=0)
            return {"run_id": self.run_id, "outcome": "failed", "session_id": None}
        KeepAwake.acquire()
        try:
            await self.emit("status", state="running")
            await asyncio.wait_for(self.drive(spec), spec.timeout_s)
        except asyncio.TimeoutError:
            self.outcome = "failed"
            await self.emit("error", code="timeout", message="The agent took too long and was stopped.", retryable=True)
        except asyncio.CancelledError:
            self._cancelled = True
            self.outcome = "cancelled"
        except Exception as e:  # noqa: BLE001
            self.outcome = "failed"
            await self.emit("error", code="protocol", message=f"{type(e).__name__}: {str(e)[:200]}", retryable=False)
        finally:
            await self.kill()
            KeepAwake.release()
        if self._cancelled and self.outcome == "completed":
            self.outcome = "cancelled"
        await self.emit("status", state="idle")
        await self.emit("run.finished", outcome=self.outcome, stop_reason=self.stop_reason or self.outcome,
                        duration_ms=int((now() - t0) * 1000), session_id=self.session_id, files_changed=len(self.files_changed))
        return {"run_id": self.run_id, "outcome": self.outcome, "session_id": self.session_id, "cost_usd": self.cost_usd,
                "summary": self.summary, "files_changed": len(self.files_changed)}

    async def cancel(self) -> None:
        self._cancelled = True
        for f in list(self.pending.values()):
            if not f.done():
                f.set_result("decline")
        await self.kill()

    async def kill(self) -> None:
        p = self.proc
        if p and p.returncode is None:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(p.pid, signal.SIGTERM)
            try:
                await asyncio.wait_for(p.wait(), 3)
            except asyncio.TimeoutError:
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(p.pid, signal.SIGKILL)

    async def write_json(self, obj: dict[str, Any]) -> None:
        if self.proc and self.proc.stdin and not self.proc.stdin.is_closing():
            self.proc.stdin.write((json.dumps(obj, separators=(",", ":")) + "\n").encode())
            await self.proc.stdin.drain()
