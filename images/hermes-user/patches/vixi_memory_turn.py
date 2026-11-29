"""Memory sync for a turn that was stopped or ended by Send now (QA-102; seam in patch p21).

Upstream's ``AIAgent._sync_external_memory_for_turn`` returns at once for an interrupted turn (a partial answer is not
durable truth). What the user SAID in that turn is: "I live in Montreal" typed while Vixi searched, then Stop or Send
now, was never saved. ``sync_interrupted`` hands the user's text (never the partial answer as a fact) to the providers
that ask for it (``sync_interrupted_turn``: the vixi-memory writer) on the memory manager's serialized worker, through
the same redaction as ``sync_all``.
"""
from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger(__name__)


def _flat(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(p.get("text") or "") for p in content
                         if isinstance(p, dict) and p.get("type") in ("text", "input_text"))
    return ""


def sync_interrupted(agent: Any, original_user_message: Any, messages: Any) -> None:
    mm = getattr(agent, "_memory_manager", None)
    user_text = _flat(original_user_message).strip()
    if mm is None or not user_text:
        return
    providers = [p for p in list(getattr(mm, "_providers", []) or []) if callable(getattr(p, "sync_interrupted_turn", None))]
    if not providers:
        return
    try:
        from agent.memory_manager import _redact_for_provider
        user_text, _, redacted = _redact_for_provider(user_text, "", messages)
    except Exception:  # noqa: BLE001 - egress redaction unavailable: send nothing rather than raw text
        return
    kwargs: dict[str, Any] = {"session_id": getattr(agent, "session_id", "") or ""}
    if redacted is not None:
        kwargs["messages"] = redacted
    author = getattr(agent, "_turn_author", None)
    if author is not None:
        kwargs["turn_author"] = author

    def _run() -> None:
        mm._each_provider("sync_interrupted_turn failed", lambda p: p.sync_interrupted_turn(user_text, "", **kwargs),
                          providers=providers)

    try:
        mm._submit_background(_run)
    except Exception as exc:  # noqa: BLE001 - best effort, never blocks the turn's end
        logger.debug("interrupted-turn memory sync not queued: %s", exc)
