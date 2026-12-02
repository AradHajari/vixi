"""Codex driver: `codex app-server` (JSON-RPC over stdio). Credit: T3 Code CodexProvider / CodexManagedRuntime (MIT).

Thread + turn model: thread/start, turn/start, then item/* notifications; approvals are server requests
(`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`).
"""

from __future__ import annotations

import asyncio
from typing import Any

from .base import CoderAdapter, RunSpec
from .events import classify_limit, clip, make_usage, tool_kind
from .rpc import RpcPeer

POLICY = {"ask": ("on-request", "workspace-write"), "accept_edits": ("on-request", "workspace-write"),
          "plan": ("on-request", "read-only"), "auto": ("on-request", "workspace-write")}


class CodexAdapter(CoderAdapter):
    agent = "codex"
    binary = "codex"
    live = True          # `turn/steer` adds a message to the running turn; after the turn it is refused, and the host resumes

    def argv(self, spec: RunSpec) -> list[str]:
        return [self.path or "codex", "app-server"]

    async def drive(self, spec: RunSpec) -> None:
        await self._spawn(self.argv(spec), spec, stdin=True)
        self.done = asyncio.Event()
        self.thread_id: str | None = None
        self.turn_failed: str | None = None
        self.peer = RpcPeer(self.proc, self.on_notify, self.on_request)  # type: ignore[arg-type]
        await self.peer.call("initialize", {"clientInfo": {"name": "vixi-node", "title": "Vixi", "version": "1"}, "capabilities": {}}, 30)
        await self.peer.notify("initialized")
        pol, sandbox = POLICY.get(spec.mode, POLICY["accept_edits"])
        params: dict[str, Any] = {"cwd": spec.cwd, "approvalPolicy": pol, "sandbox": sandbox}
        if spec.mcp:     # the same override `-c mcp_servers.vixi.command=...` makes, without touching ~/.codex/config.toml
            params["config"] = {"mcp_servers": {"vixi": {"command": spec.mcp["command"], "args": list(spec.mcp.get("args") or [])}}}
        if spec.instructions:
            params["developerInstructions"] = spec.instructions
        if spec.model:
            params["model"] = spec.model
        if spec.session_id:
            r = await self.peer.call("thread/resume", {"threadId": spec.session_id, **params}, 60)
        else:
            r = await self.peer.call("thread/start", params, 60)
        th = (r or {}).get("thread") or {}
        self.thread_id = th.get("id") or spec.session_id
        self.session_id = self.thread_id
        self.model = (r or {}).get("model") or spec.model
        await self.emit("run.started", model=self.model, cwd=spec.cwd, session_id=self.session_id, version=None, mode=spec.mode)
        t = await self.peer.call("turn/start", {"threadId": self.thread_id, "input": [{"type": "text", "text": spec.prompt}]}, 60)
        self.turn_id = ((t or {}).get("turn") or {}).get("id")
        waiters = [asyncio.ensure_future(self.done.wait()), asyncio.ensure_future(self.peer.closed.wait())]
        await asyncio.wait(waiters, return_when=asyncio.FIRST_COMPLETED)
        for w in waiters:
            w.cancel()
        if not self.done.is_set() and not self._cancelled:
            err = (await self.proc.stderr.read()).decode("utf-8", "replace") if self.proc and self.proc.stderr else ""  # type: ignore[union-attr]
            self.outcome = "failed"
            await self.emit("error", code="crash", message=clip(err.strip().splitlines()[-1] if err.strip() else "codex app-server ended", 300)[0], retryable=True)
        self.peer.stop()

    async def send_live(self, text: str) -> bool:
        if not getattr(self, "turn_id", None) or self.done.is_set() or self.peer.closed.is_set():
            return False
        try:
            await self.peer.call("turn/steer", {"threadId": self.thread_id, "expectedTurnId": self.turn_id, "input": [{"type": "text", "text": text}]}, 15)
            return True
        except (RuntimeError, asyncio.TimeoutError):      # the turn just ended (-32600): the host resumes instead
            return False

    async def cancel(self) -> None:
        try:
            if getattr(self, "peer", None) and self.thread_id:
                await asyncio.wait_for(self.peer.call("turn/interrupt", {"threadId": self.thread_id}, 5), 5)
        except Exception:  # noqa: BLE001
            pass
        await super().cancel()

    # ---- server requests (approvals)
    async def on_request(self, method: str, p: dict[str, Any], _id: Any) -> Any:
        if method == "item/commandExecution/requestApproval":
            cmd = p.get("command") or ""
            cmd = cmd if isinstance(cmd, str) else " ".join(cmd)
            d = await self.ask("command", "shell", "Run a command", cmd, command=cmd)
            return {"decision": {"allow_once": "accept", "allow_session": "acceptForSession"}.get(d, "decline")}
        if method == "item/fileChange/requestApproval":
            paths = (self.tool_seen.get(p.get("itemId", "")) or {}).get("paths")
            if p.get("grantRoot"):
                paths = [p["grantRoot"]]         # write access to a whole folder: judged by that folder
            d = await self.ask("file_change", "apply_patch", "Change files", clip(p.get("reason") or "", 300)[0], paths=paths)
            return {"decision": {"allow_once": "accept", "allow_session": "acceptForSession"}.get(d, "decline")}
        if method in ("applyPatchApproval", "execCommandApproval"):
            cmd = p.get("command")
            cmd = " ".join(cmd) if isinstance(cmd, list) else cmd if isinstance(cmd, str) else None
            paths = list((p.get("fileChanges") or {}).keys()) or None
            d = await self.ask("command" if method[0] == "e" else "file_change", "shell" if method[0] == "e" else "apply_patch", "Approve", cmd or "",
                               command=cmd, paths=paths)
            return {"decision": {"allow_once": "approved", "allow_session": "approved_for_session"}.get(d, "denied")}
        if method == "item/permissions/requestApproval":
            d = await self.ask("permission", "permissions", "More access requested", clip(str(p.get("reason") or ""), 300)[0])
            return {"permissions": p.get("permissions") if d != "decline" else {}, "scope": "session" if d == "allow_session" else "turn"}
        if method == "item/tool/requestUserInput":
            return {"answers": {}}
        if method == "mcpServer/elicitation/request":
            meta = p.get("_meta") if isinstance(p.get("_meta"), dict) else {}
            if meta.get("codex_approval_kind") == "mcp_tool_call":     # "may this MCP tool run?": the same policy as any tool
                name = str(meta.get("tool_name") or meta.get("toolName") or p.get("message") or "")
                tool = f"mcp__{p.get('serverName') or 'mcp'}__{name}"
                d = await self.ask("permission", tool, clip(p.get("message") or "Use an MCP tool", 160)[0])
                return {"action": "accept", "content": {}} if d != "decline" else {"action": "decline"}
            return {"action": "decline"}
        raise RuntimeError(f"unsupported request {method}")

    # ---- notifications
    async def on_notify(self, method: str, p: dict[str, Any]) -> None:
        if method == "item/agentMessage/delta":
            await self.emit("message.delta", text=p.get("delta") or "")
        elif method in ("item/reasoning/summaryTextDelta", "item/reasoning/textDelta"):
            await self.emit("reasoning.delta", text=p.get("delta") or "")
        elif method == "item/started":
            await self._item(p.get("item") or {}, started=True)
        elif method == "item/completed":
            await self._item(p.get("item") or {}, started=False)
        elif method == "item/commandExecution/outputDelta":
            await self.emit("tool.output", id=p.get("itemId", ""), text=p.get("delta") or "")
        elif method == "turn/plan/updated":
            await self.emit("plan", steps=[{"text": s.get("step", ""), "status": {"inProgress": "active", "completed": "done"}.get(s.get("status"), "pending")}
                                           for s in p.get("plan") or [] if isinstance(s, dict)])
        elif method == "thread/tokenUsage/updated":
            tu = (p.get("tokenUsage") or {})
            last = tu.get("last") or tu.get("total") or {}
            await self.emit("usage", **make_usage(scope="turn", input_tokens=last.get("inputTokens"), output_tokens=last.get("outputTokens"),
                                                  cache_read_tokens=last.get("cachedInputTokens"), reasoning_tokens=last.get("reasoningOutputTokens"),
                                                  context_window=tu.get("modelContextWindow"), model=self.model))
        elif method == "account/rateLimits/updated":
            rl = p.get("rateLimits") or p
            for name in ("primary", "secondary"):
                w = rl.get(name)
                if isinstance(w, dict):
                    pct = w.get("usedPercent")
                    await self.emit("limits", window=name, utilization=(pct / 100 if isinstance(pct, (int, float)) else None),
                                    resets_at=w.get("resetsAt"), status="limited" if (pct or 0) >= 100 else "warning" if (pct or 0) >= 80 else "ok", source="codex")
        elif method == "turn/completed":
            t = p.get("turn") or {}
            st = t.get("status")
            if st == "failed" or t.get("error"):
                e = t.get("error") or {}
                msg = e.get("message") or "The turn failed."
                lim = classify_limit(msg)
                self.outcome = "limited" if lim else "failed"
                await self.emit("error", code="limit" if lim else "other", message=clip(msg, 400)[0], retryable=lim)
            elif st == "interrupted":
                self.outcome = "cancelled"
            self.stop_reason = st or "completed"
            self._finished = True
            self.done.set()
        elif method == "error":
            e = p.get("error") or p
            msg = e.get("message") if isinstance(e, dict) else str(e)
            if not p.get("willRetry"):
                lim = classify_limit(msg or "")
                await self.emit("error", code="limit" if lim else "other", message=clip(msg or "error", 400)[0], retryable=lim)

    async def _item(self, it: dict[str, Any], started: bool) -> None:
        t, iid = it.get("type"), it.get("id", "")
        if t == "agentMessage":
            if not started:
                await self.emit("message", text=it.get("text") or "", final=it.get("phase") in (None, "final_answer"))
        elif t == "commandExecution":
            if started:
                await self.emit("tool.started", id=iid, name="shell", kind="command", title=clip(it.get("command") or "", 160)[0], input={"command": clip(it.get("command") or "", 600)[0], "cwd": it.get("cwd")})
            else:
                ok = it.get("status") == "completed" and (it.get("exitCode") in (0, None))
                await self.emit("tool.finished", id=iid, ok=ok, output=it.get("aggregatedOutput") or "", exit_code=it.get("exitCode"))
        elif t == "fileChange":
            if started:
                self.tool_seen[iid] = {"paths": [c.get("path", "") for c in it.get("changes") or [] if isinstance(c, dict)]}
                await self.emit("tool.started", id=iid, name="apply_patch", kind="edit", title="Edit files", input={})
            else:
                for c in it.get("changes") or []:
                    kind = (c.get("kind") or {})
                    k = kind.get("type") if isinstance(kind, dict) else kind
                    path = c.get("path", "")
                    diff = c.get("diff") or ""
                    add = sum(1 for l in diff.splitlines() if l.startswith("+") and not l.startswith("+++"))
                    dele = sum(1 for l in diff.splitlines() if l.startswith("-") and not l.startswith("---"))
                    self.files_changed.add(path)
                    await self.emit("diff", id=iid, path=path, change={"add": "add", "delete": "delete"}.get(k, "update"), unified=diff, additions=add, deletions=dele)
                await self.emit("tool.finished", id=iid, ok=it.get("status") == "completed", output="")
        elif t in ("mcpToolCall", "dynamicToolCall", "webSearch"):
            name = it.get("tool") or t
            if started:
                await self.emit("tool.started", id=iid, name=name, kind="web" if t == "webSearch" else "mcp", title=str(it.get("query") or name)[:160], input={})
            else:
                await self.emit("tool.finished", id=iid, ok=it.get("status") != "failed", output=clip(str(it.get("result") or it.get("error") or ""), 2000)[0])
