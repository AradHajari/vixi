"""Provider-safe request cleanup for the Gemini route (2026-11-23 migration off Bedrock/Anthropic).

Anthropic-only request fields make Gemini fail: ``cache_control`` blocks answer 400 "Explicit caching is not supported for
models/gemini-4-*" (measured through LiteLLM /v1/messages). Clients (the Hermes agent, plugins, control) no longer send them,
but one stray marker would fail a whole turn, so every request is cleaned here: ``cache_control`` is removed from system
blocks, message content blocks, tools and tool_results. Gemini's implicit caching needs no markers.
Loaded like tavix_dlp.py (mounted at /app/provider_safe.py, guardrail provider_safe.StripCacheControl, default_on).
"""
from __future__ import annotations

from typing import Any

try:  # LiteLLM is only importable inside the proxy; the tests import this module without it
    from litellm.integrations.custom_guardrail import CustomGuardrail  # type: ignore
except Exception:  # noqa: BLE001
    CustomGuardrail = object  # type: ignore[assignment,misc]

KEYS = ("cache_control",)
# Gemini 4 models always think (neon cannot disable thinking; gemini-3.x flash can, 0 thought tokens with thinkingBudget 0) and the thought
# tokens count against max_tokens: a title or JSON helper asking for 200 got an EMPTY reply with stop_reason max_tokens
# (measured 2026-11-23). Every request gets this much extra room, so thoughts cannot starve the answer.
THINKING_HEADROOM = 1024
TOKEN_FIELDS = ("max_tokens", "max_completion_tokens")


def add_headroom(data: dict) -> None:
    for f in TOKEN_FIELDS:
        v = data.get(f)
        if isinstance(v, int) and not isinstance(v, bool) and 0 < v <= 16_000:
            data[f] = v + THINKING_HEADROOM


# Thinking level encoded in the alias (docs/proposals/FACTORY-DECISIONS.md, 2026-11-25): gemini-4-neon-low / -medium / -high pin the level
# through the alias's litellm_params.reasoning_effort. A client-sent `thinking` budget (Anthropic format) would override that
# (measured on LiteLLM 1.104.3: gemini-4-neon-high + budget 1024 thought like low), so for these aliases the client's own thinking
# controls are dropped and the alias decides. Plain gemini-4-neon and every other model keep honoring the client.
LEVEL_ALIAS_SUFFIXES = ("-low", "-medium", "-high")
CLIENT_THINKING_FIELDS = ("thinking", "reasoning_effort", "reasoning", "output_config")


def pin_thinking_level(data: dict) -> bool:
    """Drops the client's thinking controls when the model is a level alias. Returns True when it did."""
    model = data.get("model")
    if not (isinstance(model, str) and model.startswith("gemini-4-") and model.endswith(LEVEL_ALIAS_SUFFIXES)):
        return False
    for f in CLIENT_THINKING_FIELDS:
        data.pop(f, None)
    return True


def strip(node: Any) -> int:
    """Remove the Anthropic-only keys in place, at any depth. Returns how many were removed."""
    n = 0
    if isinstance(node, dict):
        for k in KEYS:
            if k in node:
                del node[k]
                n += 1
        for v in node.values():
            n += strip(v)
    elif isinstance(node, list):
        for v in node:
            n += strip(v)
    return n


class StripCacheControl(CustomGuardrail):  # type: ignore[misc,valid-type]
    def __init__(self, **kwargs: Any) -> None:
        if CustomGuardrail is not object:
            super().__init__(**kwargs)

    async def async_pre_call_hook(self, user_api_key_dict: Any, cache: Any, data: dict, call_type: str):  # noqa: D401
        for field in ("system", "messages", "tools"):
            if field in data:
                strip(data[field])
        pin_thinking_level(data)
        add_headroom(data)
        return data
