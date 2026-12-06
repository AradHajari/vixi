"""Gemini CLI driver: `gemini --acp` (Agent Client Protocol over stdio).

ACP rather than `-p --output-format stream-json`: headless stream-json has no approval channel (a tool that needs confirmation is
refused), while ACP sends `session/request_permission` (answered by coders/policy.py, else the parent), takes the Vixi MCP server in
`session/new` (no settings file, the user's ~/.gemini and its login stay untouched), resumes with `session/load`, and reports token
usage in the prompt response (inputTokens, outputTokens, cachedReadTokens, thoughtTokens).
Sign-in is Gemini CLI's own (settings `security.auth.selectedType`, oauth file) or GEMINI_API_KEY in the environment (BYOK).
"""

from __future__ import annotations

import json
import os
import re
from typing import Any

from .acp import AcpAdapter
from .base import RunSpec

VIXI_TOOL = re.compile(r"\b(ask_parent|tell_parent|vixi_browser|vixi_computer)\b")
MODES = {"plan": "plan"}     # every other mode stays "default": each permission comes to Vixi's local policy, which decides in microseconds


class GeminiAdapter(AcpAdapter):
    binary = "gemini"

    def __init__(self, path: str | None = None, env: dict[str, str] | None = None, **kw: Any):
        super().__init__(["gemini", "--acp"], env=env, **kw)
        self.agent = "gemini"
        if path:
            self.path = path

    def argv(self, spec: RunSpec) -> list[str]:
        a = [self.path or "gemini", "--acp", "--skip-trust"]    # the person picked this folder for the task: trust it for this session
        if spec.model:
            a += ["--model", spec.model]
        return a

    async def _select_model(self, new_session: dict[str, Any], want: str | None) -> None:
        self.model = want or ((new_session.get("models") or {}).get("currentModelId") if isinstance(new_session.get("models"), dict) else None)
        if (m := MODES.get(self.spec.mode if self.spec else "")) and self.session_id:
            try:
                await self.peer.call("session/set_mode", {"sessionId": self.session_id, "modeId": m}, 15)
            except RuntimeError:
                pass

    async def on_request(self, method: str, p: dict[str, Any], _id: Any) -> Any:
        tc = p.get("toolCall") or {}
        # MCP tools from session/new are not "trusted" by Gemini, so even Vixi's own ask_parent asks: recognise them by name
        if method == "session/request_permission" and VIXI_TOOL.search(f"{tc.get('toolCallId', '')} {tc.get('title', '')}"):
            name = VIXI_TOOL.search(f"{tc.get('toolCallId', '')} {tc.get('title', '')}").group(1)  # type: ignore[union-attr]
            await self.ask("permission", f"mcp__vixi__{name}", str(tc.get("title") or name))
            for o in p.get("options") or []:
                if o.get("kind") in ("allow_always", "allow_once"):
                    return {"outcome": {"outcome": "selected", "optionId": o.get("optionId")}}
        return await super().on_request(method, p, _id)


def signed_in(env: dict[str, str] | None = None) -> bool:
    """Gemini CLI's own login, without reading any secret: an auth type in ~/.gemini/settings.json, the oauth file, or a key env."""
    e = env if env is not None else os.environ
    if any(e.get(k) for k in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GENAI_USE_GCA")):
        return True
    home = os.path.expanduser("~/.gemini")
    try:
        s = json.load(open(os.path.join(home, "settings.json")))
        auth = ((s.get("security") or {}).get("auth") or {}).get("selectedType") or s.get("selectedAuthType")
        if auth:
            return True
    except (OSError, ValueError, AttributeError):
        pass
    return os.path.isfile(os.path.join(home, "oauth_creds.json"))
