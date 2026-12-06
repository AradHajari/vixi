"""OpenCode driver: `opencode run --format json` (one JSON event per line). Credit: T3 Code provider-opencode (MIT).

Event shapes vary by version, so the parser reads `type`/`part` defensively and ignores what it does not know."""

from __future__ import annotations

import json
from typing import Any

from .base import CoderAdapter, RunSpec, with_instructions
from .events import classify_auth, classify_limit, clip, make_usage, tool_kind


# Models OpenCode's catalog may not know yet (older builds, offline catalog): added to its built-in google provider whenever a
# Google/Gemini BYOK key is injected. Limits are what the Gemini API reports (models.get inputTokenLimit/outputTokenLimit).
GOOGLE_KEY_ENVS = ("GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY")
GEMINI4_MODELS = {
    "gemini-4-neon": {"name": "Gemini 4 Neon", "limit": {"context": 1048576, "output": 65536}},
    "gemini-4-carbon": {"name": "Gemini 4 Carbon", "limit": {"context": 1048576, "output": 32768}},
    "gemini-3.8-flash": {"name": "Gemini 3.8 Flash", "limit": {"context": 1048576, "output": 65536}},
}


def _deep_merge(base: dict[str, Any], over: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in over.items():
        out[k] = _deep_merge(out[k], v) if isinstance(out.get(k), dict) and isinstance(v, dict) else v
    return out


def provider_config(env: dict[str, str]) -> str | None:
    """OPENCODE_CONFIG_CONTENT adding the gemini-4 models, merged under any content already in the env (the user's entries win;
    OpenCode itself layers this on top of the user's config files, so those are kept). Never contains the key: OpenCode reads it
    from the env. None = no Google key."""
    if not any(env.get(k) for k in GOOGLE_KEY_ENVS):
        return None
    try:
        cur = json.loads(env.get("OPENCODE_CONFIG_CONTENT") or "{}")
    except ValueError:
        cur = {}
    cur = cur if isinstance(cur, dict) else {}
    # `provider` is accepted by every OpenCode build (newer ones call it deprecated in favour of `providers` but still read it)
    mine = {"provider": {"google": {"models": GEMINI4_MODELS}}}
    return json.dumps(_deep_merge(mine, cur), separators=(",", ":"))


class OpenCodeAdapter(CoderAdapter):
    agent = "opencode"
    binary = "opencode"

    def env_for(self, spec: RunSpec) -> dict[str, str]:
        env = super().env_for(spec)
        if cfg := provider_config(env):
            env["OPENCODE_CONFIG_CONTENT"] = cfg
        if spec.mcp:     # OpenCode layers this over the user's own config files: their servers stay, nothing is written to disk
            try:
                cur = json.loads(env.get("OPENCODE_CONFIG_CONTENT") or "{}")
            except ValueError:
                cur = {}
            cur = cur if isinstance(cur, dict) else {}
            mine = {"mcp": {"vixi": {"type": "local", "command": [spec.mcp["command"], *(spec.mcp.get("args") or [])], "enabled": True}}}
            env["OPENCODE_CONFIG_CONTENT"] = json.dumps(_deep_merge(cur, mine), separators=(",", ":"))
        return env

    def argv(self, spec: RunSpec) -> list[str]:
        a = [self.path or "opencode", "run", "--format", "json"]
        if spec.env_extra or spec.mcp:
            a += ["--standalone"]     # the shared background service ignores this run's env: a BYOK key or the Vixi MCP config would be dropped
        if spec.mode in ("accept_edits", "auto"):
            a += ["--auto"]
        if spec.model:
            a += ["--model", spec.model]
        if spec.session_id:
            a += ["--session", spec.session_id]
        return a + [with_instructions(spec)]

    async def on_line(self, o: dict[str, Any]) -> None:
        t = o.get("type", "")
        part = o.get("part") or o.get("properties", {}).get("part") or {}
        sid = o.get("sessionID") or part.get("sessionID")
        if sid and not self.session_id:
            self.session_id = sid
            await self.emit("run.started", model=self.model, cwd=self.spec.cwd if self.spec else None, session_id=sid, version=None, mode=self.spec.mode if self.spec else None)
        pt = part.get("type")
        if pt == "text" and t in ("text", "message.part.updated") and (part.get("time") or {}).get("end"):
            await self.emit("message", text=part.get("text") or "", final=False)
        elif pt == "reasoning" and part.get("text"):
            await self.emit("reasoning.delta", text=part["text"])
        elif pt == "tool":
            st = part.get("state") or {}
            cid, name = part.get("callID") or part.get("id", ""), part.get("tool", "tool")
            status = st.get("status")
            inp = st.get("input") or {}
            if cid not in self.tool_seen:
                self.tool_seen[cid] = {}
                await self.emit("tool.started", id=cid, name=name, kind=tool_kind(name), title=clip(str(st.get("title") or inp.get("command") or inp.get("filePath") or inp.get("path") or name), 160)[0],
                                input={k: clip(v, 600)[0] for k, v in inp.items() if isinstance(v, str) and k in ("command", "filePath", "path", "pattern", "url")})
            if status in ("completed", "error"):
                meta = st.get("metadata") or {}
                inner = meta.get("metadata") if isinstance(meta.get("metadata"), dict) else {}
                if tool_kind(name) == "edit" and status == "completed":
                    files = [f for f in (inner.get("files") or meta.get("files") or []) if isinstance(f, dict)]
                    if not files:      # older shape: one diff string for the one path in the input
                        files = [{"file": inp.get("filePath") or inp.get("path") or inp.get("file_path") or "", "patch": meta.get("diff") or (meta.get("filediff") or {}).get("patch") or ""}]
                    for f in files:
                        p = f.get("file") or f.get("filePath") or f.get("path") or ""
                        diff = f.get("patch") or f.get("diff") or ""
                        self.files_changed.add(p)
                        await self.emit("diff", id=cid, path=p, change={"added": "add", "deleted": "delete"}.get(f.get("status"), "update"), unified=diff,
                                        additions=f.get("additions") if isinstance(f.get("additions"), int) else sum(1 for l in diff.splitlines() if l.startswith("+") and not l.startswith("+++")),
                                        deletions=f.get("deletions") if isinstance(f.get("deletions"), int) else sum(1 for l in diff.splitlines() if l.startswith("-") and not l.startswith("---")))
                await self.emit("tool.finished", id=cid, ok=status == "completed", output=st.get("output") or st.get("error") or "", exit_code=meta.get("exit", inner.get("exit")))
        elif pt == "step-finish":
            tk = part.get("tokens") or {}
            c = tk.get("cache") or {}
            await self.emit("usage", **make_usage(scope="turn", input_tokens=tk.get("input"), output_tokens=tk.get("output"), cache_read_tokens=c.get("read"),
                                                  cache_write_tokens=c.get("write"), reasoning_tokens=tk.get("reasoning"), cost_usd=part.get("cost"), model=self.model))
        elif t == "error":
            e = o.get("error") or {}
            msg = (e.get("data") or {}).get("message") or e.get("message") or "OpenCode reported an error."
            lim = classify_limit(msg)
            auth = not lim and classify_auth(msg, e.get("status") or (e.get("data") or {}).get("statusCode"))
            self.outcome = "limited" if lim else "failed"
            if auth:
                msg = f"{msg} Sign in again or add an API key for this agent in Settings."
            await self.emit("error", code="limit" if lim else "auth" if auth else "other", message=clip(msg, 400)[0], retryable=lim)
