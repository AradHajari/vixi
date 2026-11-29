"""Claude Code driver: `claude -p --input-format stream-json --output-format stream-json` (the Agent SDK's wire protocol).

Approvals arrive as `control_request` (`can_use_tool`) lines on stdout and are answered with a `control_response` on stdin.
Credit: T3 Code ClaudeProvider (MIT) for the canUseTool mapping.
"""

from __future__ import annotations

import json
from typing import Any

from .base import CoderAdapter, RunSpec
from .events import classify_limit, clip, make_usage, tool_kind, unified_diff

MODES = {"ask": "default", "accept_edits": "acceptEdits", "plan": "plan", "auto": "default"}   # auto = Vixi answers every prompt by policy (base.ask)


class ClaudeAdapter(CoderAdapter):
    agent = "claude_code"
    binary = "claude"

    def argv(self, spec: RunSpec) -> list[str]:
        a = [self.path or "claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
             "--include-partial-messages", "--permission-prompt-tool", "stdio", "--permission-mode", MODES.get(spec.mode, "acceptEdits")]
        if spec.model:
            a += ["--model", spec.model]
        if spec.session_id:
            a += ["--resume", spec.session_id]
        return a

    async def drive(self, spec: RunSpec) -> None:
        await self._spawn(self.argv(spec), spec, stdin=True)
        await self.write_json({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": spec.prompt}]}})
        self._streamed: set[str] = set()
        self._tasks: set[Any] = set()
        await self._pump_lines(self.on_line)
        rc = await self.proc.wait()  # type: ignore[union-attr]
        err = (await self.proc.stderr.read()).decode("utf-8", "replace") if self.proc.stderr else ""  # type: ignore[union-attr]
        await self.on_exit(rc, err)

    async def on_line(self, o: dict[str, Any]) -> None:
        t = o.get("type")
        if t == "system" and o.get("subtype") == "init":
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
        decision = await self.ask(kind, name, f"{name} wants to run", str(detail))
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
        await self.emit("usage", **make_usage(scope="turn", input_tokens=u.get("input_tokens"), output_tokens=u.get("output_tokens"),
                                              cache_read_tokens=u.get("cache_read_input_tokens"), cache_write_tokens=u.get("cache_creation_input_tokens"),
                                              cost_usd=o.get("total_cost_usd"), model=self.model))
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
        # one turn per run: closing stdin lets the CLI exit
        if self.proc and self.proc.stdin:
            self.proc.stdin.close()
