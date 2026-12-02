"""Cursor driver: `cursor-agent -p --output-format stream-json --stream-partial-output`. Credit: T3 Code provider-cursor (MIT)."""

from __future__ import annotations

from typing import Any

from .base import CoderAdapter, RunSpec
from .events import classify_limit, clip, make_usage, unified_diff

KIND = {"shellToolCall": ("shell", "command"), "readToolCall": ("read", "read"), "editToolCall": ("edit", "edit"), "writeToolCall": ("write", "edit"),
        "grepToolCall": ("grep", "search"), "globToolCall": ("glob", "search"), "lsToolCall": ("ls", "read"), "deleteToolCall": ("delete", "edit"),
        "webSearchToolCall": ("web_search", "web"), "webFetchToolCall": ("web_fetch", "web"), "todoToolCall": ("todo", "other")}


class CursorAdapter(CoderAdapter):
    agent = "cursor"
    binary = "cursor-agent"
    mcp_ok = False      # MCP servers only from its own config files (~/.cursor, ~/.gemini): Vixi does not edit those

    def argv(self, spec: RunSpec) -> list[str]:
        a = [self.path or "cursor-agent", "-p", "--output-format", "stream-json", "--stream-partial-output"]
        if spec.mode == "plan":
            a += ["--mode", "plan"]
        elif spec.mode in ("accept_edits", "auto"):
            a += ["--force"]      # the CLI has no per-call approval channel in print mode; `ask` therefore runs read-only plan mode
        else:
            a += ["--mode", "plan"]
        if spec.model:
            a += ["--model", spec.model]
        if spec.session_id:
            a += ["--resume", spec.session_id]
        return a + [spec.prompt]

    async def on_line(self, o: dict[str, Any]) -> None:
        t = o.get("type")
        if t == "system" and o.get("subtype") == "init":
            self.session_id, self.model = o.get("session_id"), o.get("model") or self.model
            await self.emit("run.started", model=self.model, cwd=o.get("cwd"), session_id=self.session_id, version=None, mode=self.spec.mode if self.spec else None)
        elif t == "thinking" and o.get("subtype") == "delta":
            await self.emit("reasoning.delta", text=o.get("text") or "")
        elif t == "assistant":
            txt = "".join(c.get("text", "") for c in (o.get("message") or {}).get("content") or [] if isinstance(c, dict))
            if "timestamp_ms" in o and txt:          # partial delta
                await self.emit("message.delta", text=txt)
            elif txt:
                self._last_full = txt
        elif t == "tool_call":
            tc = o.get("tool_call") or {}
            key = next((k for k in tc if k.endswith("ToolCall")), "")
            name, kind = KIND.get(key, (key.replace("ToolCall", "") or "tool", "other"))
            body = tc.get(key) or {}
            args, cid = body.get("args") or {}, o.get("call_id", "")
            if o.get("subtype") == "started":
                title = args.get("description") or args.get("command") or args.get("path") or args.get("pattern") or name
                await self.emit("tool.started", id=cid, name=name, kind=kind, title=clip(str(title), 160)[0],
                                input={k: clip(v, 600)[0] for k, v in args.items() if k in ("command", "path", "pattern", "query", "url") and isinstance(v, str)})
            else:
                res = body.get("result") or {}
                ok = "error" not in res and "rejected" not in res and "failure" not in res
                succ = res.get("success") or {}
                out = succ.get("stdout") or succ.get("content") or succ.get("output") or ""
                if kind == "edit":
                    path = args.get("path", "")
                    new = succ.get("afterFullFileContent") or args.get("fileText") or args.get("streamContent") or ""
                    old = succ.get("beforeFullFileContent") or ""
                    u, a, d = unified_diff(path, old, new)
                    if succ.get("diffString") and not (succ.get("afterFullFileContent") or args.get("fileText")):
                        u = succ["diffString"]           # a partial edit with no whole-file content: trust the tool's own diff
                        a, d = succ.get("linesAdded") or 0, succ.get("linesRemoved") or 0
                    self.files_changed.add(path)
                    await self.emit("diff", id=cid, path=path, change="add" if not old else "update", unified=u, additions=a, deletions=d)
                await self.emit("tool.finished", id=cid, ok=ok, output=out if isinstance(out, str) else "", exit_code=succ.get("exitCode"))
        elif t == "result":
            u = o.get("usage") or {}
            await self.emit("usage", **make_usage(scope="turn", input_tokens=u.get("inputTokens"), output_tokens=u.get("outputTokens"), cache_read_tokens=u.get("cacheReadTokens"),
                                                  cache_write_tokens=u.get("cacheWriteTokens"), reasoning_tokens=u.get("reasoningTokens"), model=self.model))
            if o.get("is_error"):
                msg = o.get("result") or "The agent stopped with an error."
                lim = classify_limit(msg)
                self.outcome = "limited" if lim else "failed"
                await self.emit("error", code="limit" if lim else "other", message=clip(msg, 400)[0], retryable=lim)
            else:
                await self.emit("message", text=getattr(self, "_last_full", "") or o.get("result") or "", final=True)
            self.stop_reason, self._finished = o.get("subtype") or "", True
