"""Vixi data-loss prevention: keep credentials, card numbers, bank and national id numbers, and the
words you list from reaching the model or leaving in a tool call.

Upstream extension points (``aux_llm_request`` is a small Vixi addition, vixi/UPSTREAM-EDITS.md):

* ``llm_request`` and ``aux_llm_request`` middleware: every provider request (each turn's calls,
  side questions, and auxiliary calls such as titles, context compression and vision) is scanned;
  matches of a ``redact`` or ``block`` kind become ``[REDACTED:<kind>]`` in what is sent. The
  transcript you see keeps your text.
* ``pre_llm_call``: a typed message with a ``block`` kind is stopped before the turn starts (upstream
  stores the withheld placeholder in its place).
* ``pre_tool_call``: a tool call whose arguments carry a ``block`` kind is refused; an ``approve``
  kind sends it to the human approval prompt.

What was found is logged in ``plugin-data/vixi-dlp/dlp.db`` (kind, action, where; never the text);
``/dlp`` shows the rules and the last week's counts. Off by default; an organization pins it on with
its settings through the managed config scope.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Callable, Optional

from .audit import AuditLog
from .policy import KINDS, LABELS, Policy, describe, scan
from .request import redact_request, withhold_request

logger = logging.getLogger(__name__)
PLUGIN_ID = "vixi-dlp"

_logs: dict[str, AuditLog] = {}


def _audit() -> AuditLog:
    from plugins.plugin_storage import plugin_data_dir, plugin_db

    key = str(plugin_data_dir(PLUGIN_ID))
    if key not in _logs:
        _logs[key] = AuditLog(lambda: plugin_db(PLUGIN_ID, "dlp.db"))
    return _logs[key]


def _text_of(message: Any) -> str:
    """The typed text of a user message (a string, or a list of content parts)."""
    if isinstance(message, str):
        return message
    if isinstance(message, list):
        parts = []
        for part in message:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict) and isinstance(part.get("text"), str):
                parts.append(part["text"])
        return "\n".join(parts)
    return ""


class Plugin:
    def __init__(self, ctx: Any, *, audit: Callable[[], AuditLog] = _audit):
        self._ctx = ctx
        self._audit = audit

    def policy(self) -> Policy:
        return Policy.from_settings(lambda key, default=None: self._ctx.get_config(key, default))

    # ── typed message ────────────────────────────────────────────────────────
    def on_pre_llm_call(self, user_message: Any = None, session_id: str = "", **_: Any) -> Optional[dict]:
        policy = self.policy()
        found = scan(_text_of(user_message), policy)
        if not found.hits:
            return None
        self._log("message", found.hits, policy, session_id=session_id)
        blocked = found.kinds_with(policy, "block")
        if not blocked:
            return None
        return {"action": "block", "message": (
            f"Not sent: your message contains {describe(blocked)}, which your data rules don't allow "
            "to be sent to the model. Remove it and send the message again.")}

    # ── every model request ──────────────────────────────────────────────────
    def on_llm_request(self, request: Any = None, session_id: str = "", **_: Any) -> Optional[dict]:
        if not isinstance(request, dict):
            return None
        try:
            policy = self.policy()
            out, found = redact_request(request, policy)
        except Exception:
            logger.warning("vixi-dlp: request scan failed; withholding the request text", exc_info=True)
            return {"request": withhold_request(request), "source": PLUGIN_ID, "reason": "scan failed"}
        if not found.hits:
            return None
        try:
            self._audit().record_new("model", found.fingerprints, dict(policy.actions), session_id=session_id)
        except Exception:
            logger.warning("vixi-dlp: could not write the log", exc_info=True)
        if out == request:
            return None
        return {"request": out, "source": PLUGIN_ID, "reason": "redacted " + ", ".join(sorted(found.hits))}

    # ── tool calls ───────────────────────────────────────────────────────────
    def on_pre_tool_call(self, tool_name: str = "", args: Any = None, session_id: str = "",
                         **_: Any) -> Optional[dict]:
        try:
            policy = self.policy()
            text = args if isinstance(args, str) else json.dumps(args or {}, ensure_ascii=False, default=str)
            found = scan(text, policy)
        except Exception:
            logger.warning("vixi-dlp: tool-call check failed; blocking to be safe", exc_info=True)
            return {"action": "block", "message": "BLOCKED: the data-loss check could not inspect this call."}
        if not found.hits:
            return None
        self._log("tool_call", found.hits, policy, session_id=session_id, tool=tool_name)
        blocked = found.kinds_with(policy, "block")
        if blocked:
            return {"action": "block", "message": (
                f"BLOCKED by data rules: the arguments of {tool_name} contain {describe(blocked)}. "
                "Do not retry with the same data; tell the user what was stopped.")}
        needs = found.kinds_with(policy, "approve")
        if needs:
            return {"action": "approve", "message": f"{tool_name} would send {describe(needs)}"}
        return None

    # ── /dlp ─────────────────────────────────────────────────────────────────
    def status(self, raw_args: str = "") -> str:
        policy = self.policy()
        lines = ["Data rules (vixi-dlp):"]
        for kind in KINDS:
            action = policy.actions[kind]
            note = f" ({len(policy.terms)} listed)" if kind == "term" else ""
            if kind == "term" and not policy.terms:
                action, note = "off", " (no words listed)"
            lines.append(f"  {kind:<7} {action:<8} {LABELS[kind]}{note}")
        try:
            rows = self._audit().summary(days=7)
        except Exception:
            rows = []
        lines.append("")
        if not rows:
            lines.append("Nothing found in the last 7 days.")
        else:
            lines.append("Last 7 days:")
            where = {"message": "typed messages", "model": "sent to the model", "tool_call": "tool calls"}
            for surface, kind, action, total in rows:
                lines.append(f"  {total:>5}  {kind:<7} {action:<8} {where.get(surface, surface)}")
        return "\n".join(lines)

    def _log(self, surface: str, hits: Any, policy: Policy, **kw: Any) -> None:
        try:
            self._audit().record(surface, hits, dict(policy.actions), **kw)
        except Exception:
            logger.warning("vixi-dlp: could not write the log", exc_info=True)


def register(ctx: Any) -> None:
    plugin = Plugin(ctx)
    ctx.register_middleware("llm_request", plugin.on_llm_request)
    ctx.register_middleware("aux_llm_request", plugin.on_llm_request)
    ctx.register_hook("pre_llm_call", plugin.on_pre_llm_call)
    ctx.register_hook("pre_tool_call", plugin.on_pre_tool_call)
    ctx.register_command("dlp", plugin.status, description="Show the data-loss rules and what they caught")
