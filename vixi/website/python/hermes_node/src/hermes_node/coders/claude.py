"""Claude Code driver: `claude -p --input-format stream-json --output-format stream-json` (the Agent SDK's wire protocol).

Approvals arrive as `control_request` (`can_use_tool`) lines on stdout and are answered with a `control_response` on stdin; most
are decided locally (coders/policy.py), and read-only tools plus Vixi's own MCP tools are pre-allowed with --allowedTools so they
never even ask. One process serves the whole run: a message written to stdin mid-turn is taken in at the next tool boundary (or
queued as the next turn when the model is only writing text; Claude Code 2.1.334, measured), so steering needs no restart.
stdin is closed once a turn ends with nothing more to send, which lets the CLI exit.
Credit: T3 Code ClaudeProvider (MIT) for the canUseTool mapping.
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from .base import CoderAdapter, RunSpec
from .events import classify_limit, clip, make_usage, tool_kind, unified_diff

# Never prompt for these: they read, plan or talk to Vixi. (`mcp__vixi` allows every tool of the vixi server.)
ALLOWED = ["Read", "Grep", "Glob", "LS", "NotebookRead", "TodoWrite", "WebSearch", "WebFetch", "Task", "mcp__vixi"]
IDLE_CLOSE_S = 1.0    # after a result: a message queued mid-text starts its turn within ~50 ms (measured); quiet this long = done

MODES = {"ask": "default", "accept_edits": "acceptEdits", "plan": "plan", "auto": "default"}   # auto = Vixi answers every prompt by policy (base.ask)


class ClaudeAdapter(CoderAdapter):
    agent = "claude_code"
    binary = "claude"

    live = True

    def __init__(self, *a: Any, **kw: Any):
        super().__init__(*a, **kw)
        self._streamed: set[str] = set()
        self._closed = False
        self._activity = time.monotonic()
        self._idle: asyncio.Task[Any] | None = None
        self._cost_total = 0.0
        self._bg: set[str] = set()     # background tasks still running: Claude resumes by itself when one ends

    def argv(self, spec: RunSpec) -> list[str]:
        # --include-partial-messages kept: measured no cost (median first output 1.03 s with, 1.09 s without; plain `claude -p` 1.06 s)
        a = [self.path or "claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
             "--include-partial-messages", "--permission-prompt-tool", "stdio", "--permission-mode", MODES.get(spec.mode, "acceptEdits"),
             "--allowedTools", ",".join(ALLOWED if spec.mcp else ALLOWED[:-1])]
        if spec.mcp:
            a += ["--mcp-config", json.dumps({"mcpServers": {"vixi": {"type": "stdio", **spec.mcp}}}, separators=(",", ":"))]
        if spec.instructions:
            a += ["--append-system-prompt", spec.instructions]
        if spec.model:
            a += ["--model", spec.model]
        if spec.session_id:
            a += ["--resume", spec.session_id]
        return a

    def _user(self, text: str) -> dict[str, Any]:
        return {"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}}

    async def drive(self, spec: RunSpec) -> None:
        await self._spawn(self.argv(spec), spec, stdin=True)
        await self.write_json(self._user(spec.prompt))
        self._finished = False
        for t in getattr(self, "_early", []):
            await self.write_json(self._user(t))
        await self._pump_lines(self.on_line)
        if self._idle:
            self._idle.cancel()
        rc = await self.proc.wait()  # type: ignore[union-attr]
        err = (await self.proc.stderr.read()).decode("utf-8", "replace") if self.proc.stderr else ""  # type: ignore[union-attr]
        await self.on_exit(rc, err)

    async def send_live(self, text: str) -> bool:
        if self.proc is None:
            if self._cancelled:
                return False
            self.__dict__.setdefault("_early", []).append(text)    # not spawned yet: sent right after the first prompt
            return True
        if self._closed or self.proc.returncode is not None or not self.proc.stdin or self.proc.stdin.is_closing():
            return False
        self._activity = time.monotonic()
        self._finished = False       # a new turn: the run is not over until its own result
        await self.write_json(self._user(text))
        return True

    async def _close_when_idle(self) -> None:
        while True:
            since = self._activity
            await asyncio.sleep(IDLE_CLOSE_S)
            if not self._finished:       # another turn started (a queued message): its own result arms this again
                return
            if self._bg:     # closing stdin now would break the turn Claude starts when the task ends ("Stream closed")
                continue
            if self._activity == since and not self._closed and self.proc and self.proc.stdin:
                self._closed = True
                self.proc.stdin.close()
                return

    async def on_line(self, o: dict[str, Any]) -> None:
        t = o.get("type")
        if t != "result":
            self._activity = time.monotonic()
            if t in ("assistant", "stream_event") or (t == "system" and o.get("subtype") == "init"):
                self._finished = False      # a turn is running
        if t == "system" and o.get("subtype") in ("task_started", "task_notification") and o.get("task_id"):
            (self._bg.add if o["subtype"] == "task_started" else self._bg.discard)(str(o["task_id"]))
        if t == "system" and o.get("subtype") == "init":
            if self.session_id:          # the next turn of this same process (a queued message): not a new run
                return
            self.session_id = o.get("session_id")
            self.model = o.get("model") or self.model
            await self.emit("run.started", model=self.model, cwd=o.get("cwd"), session_id=self.session_id,
                            version=o.get("claude_code_version"), mode=self.spec.mode if self.spec else None)
        elif t == "stream_event":
            e = o.get("event") or {}
            d = e.get("delta") or {}
            if e.get("type") == "content_block_delta":
                if d.get("type") == "text_delta" and d.get("text"):
                    self._streamed.add("text")
                    await self.emit("message.delta", text=d["text"])
                elif d.get("type") == "thinking_delta" and d.get("thinking"):
                    await self.emit("reasoning.delta", text=d["thinking"])
        elif t == "assistant":
            m = o.get("message") or {}
            for b in m.get("content") or []:
                if b.get("type") == "tool_use":
                    await self._tool_use(b)
                elif b.get("type") == "text" and "text" not in self._streamed and b.get("text"):
                    await self.emit("message", text=b["text"], final=False)
            self._streamed.discard("text")
        elif t == "user":
            for b in (o.get("message") or {}).get("content") or []:
                if isinstance(b, dict) and b.get("type") == "tool_result":
                    await self._tool_result(b)
        elif t == "control_request":
            await self._control(o)
        elif t == "rate_limit_event":
            await self._limits(o.get("rate_limit_info") or {})
        elif t == "result":
            await self._result(o)

    async def _tool_use(self, b: dict[str, Any]) -> None:
        name, inp, tid = b.get("name", ""), b.get("input") or {}, b.get("id", "")
        kind = tool_kind(name)
        small = {k: (clip(v, 600)[0] if isinstance(v, str) else v) for k, v in inp.items() if k in ("command", "file_path", "path", "pattern", "url", "query", "description", "prompt")}
        title = inp.get("description") or inp.get("command") or inp.get("file_path") or inp.get("pattern") or name
        self.tool_seen[tid] = {"name": name, "input": inp}
        await self.emit("tool.started", id=tid, name=name, kind=kind, title=clip(str(title), 160)[0], input=small)
        if name == "TodoWrite":
            await self.emit("plan", steps=[{"text": x.get("content", ""), "status": {"in_progress": "active", "completed": "done"}.get(x.get("status"), "pending")}
                                           for x in inp.get("todos", []) if isinstance(x, dict)])
        if name in ("Edit", "Write", "MultiEdit"):
            path = inp.get("file_path", "")
            if name == "Edit":
                unified, a, d = unified_diff(path, inp.get("old_string", ""), inp.get("new_string", ""))
                change = "update"
            elif name == "MultiEdit":
                olds = "".join(e.get("old_string", "") for e in inp.get("edits", []))
                news = "".join(e.get("new_string", "") for e in inp.get("edits", []))
                unified, a, d = unified_diff(path, olds, news)
                change = "update"
            else:
                unified, a, d = unified_diff(path, "", inp.get("content", ""))
                change = "add"
            self.files_changed.add(path)
            await self.emit("diff", id=tid, path=path, change=change, unified=unified, additions=a, deletions=d)

    async def _tool_result(self, b: dict[str, Any]) -> None:
        c = b.get("content")
        if isinstance(c, list):
            c = "".join(x.get("text", "") for x in c if isinstance(x, dict))
        await self.emit("tool.finished", id=b.get("tool_use_id", ""), ok=not b.get("is_error"), output=c if isinstance(c, str) else "")

    async def _control(self, o: dict[str, Any]) -> None:
        req = o.get("request") or {}
        rid = o.get("request_id")
        if req.get("subtype") != "can_use_tool":
            await self.write_json({"type": "control_response", "response": {"subtype": "error", "request_id": rid, "error": "unsupported"}})
            return
        name, inp = req.get("tool_name", ""), req.get("input") or {}
        kind = {"command": "command", "edit": "file_change"}.get(tool_kind(name), "permission")
        detail = inp.get("command") or inp.get("file_path") or json.dumps(inp)[:300]
        path = inp.get("file_path") or inp.get("notebook_path") or inp.get("path")
        decision = await self.ask(kind, name, f"{name} wants to run", str(detail), command=inp.get("command") if isinstance(inp.get("command"), str) else None,
                                  paths=[path] if isinstance(path, str) else None)
        if decision == "decline":
            resp = {"behavior": "deny", "message": ("The user declined this action: " + self.last_message) if self.last_message else "The user declined this action."}
        else:
            resp = {"behavior": "allow", "updatedInput": inp}
        await self.write_json({"type": "control_response", "response": {"subtype": "success", "request_id": rid, "response": resp}})

    async def _limits(self, info: dict[str, Any]) -> None:
        wins = info.get("unifiedWindows") or {}
        if not wins:
            wins = {info.get("rateLimitType", "window"): {"utilization": info.get("utilization"), "resetsAt": info.get("resetsAt")}}
        for name, w in wins.items():
            st = info.get("status", "")
            await self.emit("limits", window={"five_hour": "5h", "seven_day": "7d"}.get(name, name), utilization=w.get("utilization"),
                            resets_at=w.get("resetsAt"), status="limited" if st == "rejected" else "warning" if "warning" in st else "ok", source="claude_code")

    async def _result(self, o: dict[str, Any]) -> None:
        u = o.get("usage") or {}
        total = o.get("total_cost_usd")
        cost = None
        if isinstance(total, (int, float)):          # cumulative for the process; usage is per turn
            cost, self._cost_total = max(0.0, float(total) - self._cost_total), float(total)
        await self.emit("usage", **make_usage(scope="turn", input_tokens=u.get("input_tokens"), output_tokens=u.get("output_tokens"),
                                              cache_read_tokens=u.get("cache_read_input_tokens"), cache_write_tokens=u.get("cache_creation_input_tokens"),
                                              cost_usd=cost, model=self.model))
        res = o.get("result") or ""
        if o.get("is_error"):
            lim = classify_limit(res)
            self.outcome = "limited" if lim else "failed"
            await self.emit("error", code="limit" if lim else "other", message=clip(res, 400)[0] or "The agent stopped with an error.", retryable=lim)
        else:
            if res:
                await self.emit("message", text=res, final=True)
        self.stop_reason = o.get("stop_reason") or o.get("subtype") or ""
        self._finished = True
        # the turn is over: close stdin (the CLI then exits) unless a message arrives or a queued turn starts within IDLE_CLOSE_S
        if self._idle:
            self._idle.cancel()
        self._idle = asyncio.ensure_future(self._close_when_idle())
