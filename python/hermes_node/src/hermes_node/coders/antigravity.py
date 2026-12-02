"""Antigravity driver: `agy -p --output-format stream-json` (steps: user_input, agent_response, tool steps)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from .base import CoderAdapter, RunSpec
from .events import classify_limit, clip, make_usage, tool_kind, unified_diff


class AntigravityAdapter(CoderAdapter):
    agent = "antigravity"
    binary = "agy"
    mcp_ok = False      # MCP servers only from its own config files (~/.cursor, ~/.gemini): Vixi does not edit those

    def argv(self, spec: RunSpec) -> list[str]:
        mode = {"accept_edits": "accept-edits", "plan": "plan", "auto": "auto"}.get(spec.mode)
        a = [self.path or "agy", "-p", spec.prompt, "--output-format", "stream-json"]
        if mode:
            a += ["--mode", mode]
        if spec.model:
            a += ["--model", spec.model]
        if spec.session_id:
            a += ["--conversation", spec.session_id]
        return a

    def _read(self, path: str) -> str | None:
        try:
            p = Path(path) if os.path.isabs(path) else Path(self.spec.cwd if self.spec else ".") / path
            return p.read_text(errors="replace") if p.is_file() and p.stat().st_size < 2_000_000 else None
        except OSError:
            return None

    async def on_line(self, o: dict[str, Any]) -> None:
        ev = o.get("event")
        if ev == "init":
            self.session_id = (o.get("init") or {}).get("conversation_id") or o.get("conversation_id")
            await self.emit("run.started", model=self.model, cwd=(o.get("init") or {}).get("cwd"), session_id=self.session_id, version=None, mode=self.spec.mode if self.spec else None)
        elif ev == "step_update":
            s = o.get("step_update") or {}
            st, typ, idx = s.get("state"), s.get("step_type", ""), f"step{s.get('step_index')}"
            if typ == "agent_response" and s.get("text_delta"):
                await self.emit("message.delta", text=s["text_delta"])
            elif typ not in ("user_input", "agent_response", "") and typ is not None:
                name = s.get("tool_name") or typ
                ti = s.get("tool_info") or {}
                prm = ti.get("parameters") or {}
                path = prm.get("Path") or prm.get("AbsolutePath") or prm.get("TargetFile") or ""
                kind = tool_kind(name)
                tinput = {k: clip(v, 600)[0] for k, v in (("command", prm.get("CommandLine")), ("path", path)) if isinstance(v, str) and v}
                if st == "ACTIVE" and idx not in self.tool_seen:
                    self.tool_seen[idx] = {"before": self._read(path) if kind == "edit" and path else None}
                    await self.emit("tool.started", id=idx, name=name, kind=kind, title=clip(str(s.get("title") or prm.get("CommandLine") or path or name), 160)[0],
                                    input=tinput)
                elif st in ("DONE", "ERROR", "FAILED"):
                    if idx not in self.tool_seen:
                        self.tool_seen[idx] = {"before": None}
                        await self.emit("tool.started", id=idx, name=name, kind=kind, title=clip(str(prm.get("CommandLine") or path or name), 160)[0], input=tinput)
                    if kind == "edit" and path and st == "DONE":
                        old, new = self.tool_seen[idx].get("before"), self._read(path)
                        if new is not None and old != new:
                            u, a, d = unified_diff(path, old or "", new)
                            self.files_changed.add(path)
                            await self.emit("diff", id=idx, path=path, change="add" if old is None else "update", unified=u, additions=a, deletions=d)
                    err = (ti.get("error") or {}).get("message") if isinstance(ti.get("error"), dict) else ti.get("error")
                    out = str(s.get("output") or ti.get("output") or err or s.get("text_delta") or "")
                    await self.emit("tool.finished", id=idx, ok=st == "DONE", output=clip(out, 2000)[0])
        elif ev == "result":
            r = o.get("result") or {}
            u = r.get("usage") or {}
            await self.emit("usage", **make_usage(scope="turn", input_tokens=u.get("input_tokens"), output_tokens=u.get("output_tokens"),
                                                  cache_read_tokens=u.get("cache_read_tokens"), reasoning_tokens=u.get("thinking_tokens"), model=self.model))
            if r.get("status") not in ("SUCCESS", None):
                msg = str(r.get("error") or r.get("response") or r.get("status"))
                lim = classify_limit(msg)
                self.outcome = "limited" if lim else "failed"
                await self.emit("error", code="limit" if lim else "other", message=clip(msg, 400)[0], retryable=lim)
            else:
                for da in r.get("denied_actions") or []:
                    # print mode has no approval channel: the tool was refused. Show it as a request the policy declined, so the UI can say why and offer Auto mode.
                    aid = f"denied{self.seq}"
                    what = da.get("display_name") or da.get("action") or "action"
                    await self.emit("approval.request", id=aid, kind="command" if da.get("action") == "command" else "permission", tool=str(what),
                                    title=f"{what} needs permission", detail="Antigravity cannot ask in headless mode.", options=["allow_once", "decline"])
                    await self.emit("approval.resolved", id=aid, decision="decline", by="policy")
                if r.get("denied_actions") and not (r.get("response") or "").strip():
                    self.outcome = "failed"
                    await self.emit("error", code="other", message="Antigravity was blocked: a command needed permission and headless mode cannot ask. Run it in Auto mode.", retryable=False)
                await self.emit("message", text=r.get("response") or "", final=True)
            self.stop_reason, self._finished = str(r.get("status") or ""), True
