"""Generic Agent Client Protocol driver (JSON-RPC over stdio): any `<tool> acp` server (cursor-agent acp, opencode acp, gemini --acp ...).

Credit: T3 Code provider-acp-registry / provider-fx acpSupport (MIT)."""

from __future__ import annotations

import asyncio
import os
import shutil
import time
from typing import Any

from .base import CoderAdapter, RunSpec, with_instructions
from .events import classify_auth, classify_limit, clip, make_usage, tool_kind
from .rpc import RpcPeer

ACP_KIND = {"execute": "command", "read": "read", "edit": "edit", "delete": "edit", "move": "edit", "search": "search", "fetch": "web", "think": "other"}


def _inp(raw: Any) -> dict[str, Any]:
    return {k: clip(v, 600)[0] for k, v in (raw or {}).items() if k in ("command", "path", "pattern", "query", "url") and isinstance(v, str)} if isinstance(raw, dict) else {}


SIGN_IN_HINT = "Sign in again (opencode auth login) or add an API key for this agent in Settings."


class AcpAdapter(CoderAdapter):
    agent = "acp"
    FIRST_ACTIVITY_S = 90.0     # a healthy agent starts streaming within seconds; silence this long is a stuck login, not a slow model

    def __init__(self, argv: list[str], name: str = "acp", **kw: Any):
        self.binary = argv[0]
        super().__init__(**kw)
        self._argv, self.agent = argv, "acp:" + os.path.basename(argv[0])
        self.path = shutil.which(argv[0], path=self.base_env.get("PATH")) or self.path
        self._text: list[str] = []
        self._seen_update = False
        self._activity = time.monotonic()
        self.auth_methods: list[Any] = []

    def argv(self, spec: RunSpec) -> list[str]:
        return [self.path or self._argv[0], *self._argv[1:]]

    async def drive(self, spec: RunSpec) -> None:
        await self._spawn(self.argv(spec), spec, stdin=True)
        self.peer = RpcPeer(self.proc, self.on_notify, self.on_request)  # type: ignore[arg-type]
        init = await self.peer.call("initialize", {"protocolVersion": 1, "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False}}, 30)
        self.auth_methods = [m.get("name") for m in (init or {}).get("authMethods") or [] if isinstance(m, dict)]
        caps = (init or {}).get("agentCapabilities") or {}
        mcp = [{"name": "vixi", "command": spec.mcp["command"], "args": list(spec.mcp.get("args") or []), "env": []}] if spec.mcp else []
        r: dict[str, Any] | None = None
        if spec.session_id and (caps.get("sessionCapabilities") or {}).get("resume") is not None:
            r = await self.peer.call("session/resume", {"sessionId": spec.session_id, "cwd": spec.cwd, "mcpServers": mcp}, 60)
            self.session_id = spec.session_id
        elif spec.session_id and caps.get("loadSession"):
            self._loading = True          # session/load replays the history as updates: not this turn's events
            try:
                r = await self.peer.call("session/load", {"sessionId": spec.session_id, "cwd": spec.cwd, "mcpServers": mcp}, 120)
            finally:
                self._loading = False
            self.session_id = spec.session_id
        else:
            r = await self.peer.call("session/new", {"cwd": spec.cwd, "mcpServers": mcp}, 60)
            self.session_id = (r or {}).get("sessionId")
        await self._select_model(r or {}, spec.model)
        await self.emit("run.started", model=self.model, cwd=spec.cwd, session_id=self.session_id, version=None, mode=spec.mode)
        self._activity = time.monotonic()
        prompt = asyncio.ensure_future(self.peer.call("session/prompt", {"sessionId": self.session_id, "prompt": [{"type": "text", "text": with_instructions(spec)}]}, spec.timeout_s))
        try:
            while not prompt.done():
                await asyncio.wait({prompt}, timeout=5)
                if not prompt.done() and not self._seen_update and time.monotonic() - self._activity > self.FIRST_ACTIVITY_S:
                    await self.cancel_session()
                    prompt.cancel()
                    self.outcome = "failed"
                    who = self.agent.split(":", 1)[-1]
                    await self.emit("error", code="auth", message=f"{who} did not answer. Its sign-in may have expired. {SIGN_IN_HINT}", retryable=False)
                    self._finished = True
                    self.peer.stop()
                    return
            res = prompt.result()
        except RuntimeError as e:     # a JSON-RPC error from the agent: say what to do, not "RuntimeError"
            msg = str(e)
            lim = classify_limit(msg)
            auth = not lim and (classify_auth(msg) or "auth" in msg.lower())
            self.outcome = "limited" if lim else "failed"
            await self.emit("error", code="limit" if lim else "auth" if auth else "other", message=clip(f"{msg} {SIGN_IN_HINT}" if auth else msg, 400)[0], retryable=lim)
            self._finished = True
            self.peer.stop()
            return
        sr = (res or {}).get("stopReason", "end_turn")
        self.stop_reason = sr
        if sr == "cancelled":
            self.outcome = "cancelled"
        elif sr in ("refusal", "max_tokens", "max_turn_requests"):
            self.outcome = "failed"
            await self.emit("error", code="other", message=f"The agent stopped: {sr}.", retryable=False)
        if self._text:
            await self.emit("message", text="".join(self._text), final=True)     # the delegation card's summary: chunks alone never set it
        u = (res or {}).get("usage") if isinstance((res or {}).get("usage"), dict) else {}
        # ACP's optional PromptResponse.usage (Gemini CLI sends it); without it: explicit "not reported", never zeros
        await self.emit("usage", **make_usage(scope="turn", input_tokens=u.get("inputTokens"), output_tokens=u.get("outputTokens"),
                                              cache_read_tokens=u.get("cachedReadTokens"), cache_write_tokens=u.get("cachedWriteTokens"),
                                              reasoning_tokens=u.get("thoughtTokens"), model=self.model))
        self._finished = True
        self.peer.stop()

    async def _select_model(self, new_session: dict[str, Any], want: str | None) -> None:
        """Pick the run's model through the agent's own `model` config option (OpenCode lists provider/model values). Unknown: keep its default."""
        if not want:
            return
        for o in new_session.get("configOptions") or []:
            if isinstance(o, dict) and o.get("id") == "model":
                vals = [x.get("value") for x in o.get("options") or [] if isinstance(x, dict)]
                pick = want if want in vals else next((v for v in vals if isinstance(v, str) and v.endswith("/" + want)), None)
                if pick:
                    try:
                        await self.peer.call("session/set_config_option", {"sessionId": self.session_id, "configId": "model", "value": pick}, 15)
                        self.model = pick
                    except RuntimeError:
                        pass
                return

    async def cancel_session(self) -> None:
        try:
            if getattr(self, "peer", None) and self.session_id:
                await self.peer.notify("session/cancel", {"sessionId": self.session_id})
        except Exception:  # noqa: BLE001
            pass

    async def cancel(self) -> None:
        await self.cancel_session()
        await super().cancel()

    async def on_request(self, method: str, p: dict[str, Any], _id: Any) -> Any:
        if method == "session/request_permission":
            tc = p.get("toolCall") or {}
            opts = p.get("options") or []
            kind = ACP_KIND.get(tc.get("kind", ""), "permission")
            raw = tc.get("rawInput") if isinstance(tc.get("rawInput"), dict) else {}
            cmd = raw.get("command")
            cmd = " ".join(map(str, cmd)) if isinstance(cmd, list) else cmd if isinstance(cmd, str) else None
            paths = [str(x.get("path")) for x in tc.get("locations") or [] if isinstance(x, dict) and x.get("path")] or \
                [str(raw[k]) for k in ("file_path", "path", "filePath", "absolute_path") if isinstance(raw.get(k), str)] or None
            tool = {"command": "shell", "edit": "edit", "read": "read", "search": "search"}.get(kind, tc.get("kind") or "tool")
            d = await self.ask({"command": "command", "edit": "file_change"}.get(kind, "permission"), tool, clip(tc.get("title") or "Permission needed", 160)[0],
                               clip(cmd or (paths or [""])[0], 300)[0], command=cmd, paths=paths)
            want = {"allow_once": ("allow_once",), "allow_session": ("allow_always", "allow_once"), "decline": ("reject_once", "reject_always")}[d]
            for w in want:
                for o in opts:
                    if o.get("kind") == w:
                        return {"outcome": {"outcome": "selected", "optionId": o.get("optionId")}}
            return {"outcome": {"outcome": "cancelled"}}
        raise RuntimeError(f"unsupported request {method}")

    async def on_notify(self, method: str, p: dict[str, Any]) -> None:
        if method != "session/update" or getattr(self, "_loading", False):
            return
        u = p.get("update") or {}
        k = u.get("sessionUpdate")
        c = u.get("content") or {}
        if k not in ("available_commands_update", "current_mode_update"):    # sent at session start: not a sign the model answered
            self._seen_update = True
        if k == "agent_message_chunk" and c.get("type") == "text":
            self._text.append(c.get("text") or "")
            await self.emit("message.delta", text=c.get("text") or "")
        elif k == "agent_thought_chunk" and c.get("type") == "text":
            await self.emit("reasoning.delta", text=c.get("text") or "")
        elif k == "tool_call":
            tid = u.get("toolCallId", "")
            self.tool_seen[tid] = {"input": u.get("rawInput") or {}}
            await self.emit("tool.started", id=tid, name=u.get("kind") or "tool", kind=ACP_KIND.get(u.get("kind", ""), tool_kind(u.get("title", ""))), title=clip(u.get("title") or "", 160)[0], input=_inp(u.get("rawInput")))
        elif k == "tool_call_update":
            tid = u.get("toolCallId", "")
            if u.get("rawInput"):
                self.tool_seen.setdefault(tid, {})["input"] = u["rawInput"]
            for item in u.get("content") or []:
                if item.get("type") == "diff":
                    old, new, path = item.get("oldText") or "", item.get("newText") or "", item.get("path", "")
                    from .events import unified_diff
                    un, a, d = unified_diff(path, old, new)
                    self.files_changed.add(path)
                    await self.emit("diff", id=tid, path=path, change="add" if not old else "update", unified=un, additions=a, deletions=d)
            if u.get("status") in ("completed", "failed"):
                out = "".join((i.get("content") or {}).get("text", "") for i in u.get("content") or [] if i.get("type") == "content")
                ro = u.get("rawOutput") if isinstance(u.get("rawOutput"), dict) else {}
                out = out or str(ro.get("stdout") or ro.get("content") or "") + (("\n" + str(ro["stderr"])) if ro.get("stderr") else "")
                inp = _inp(self.tool_seen.get(tid, {}).get("input"))
                await self.emit("tool.finished", id=tid, ok=u["status"] == "completed" and ro.get("exitCode") in (None, 0), output=out, exit_code=ro.get("exitCode"), **({"input": inp} if inp else {}))
        elif k == "plan":
            await self.emit("plan", steps=[{"text": e.get("content", ""), "status": {"in_progress": "active", "completed": "done"}.get(e.get("status"), "pending")} for e in u.get("entries") or []])
