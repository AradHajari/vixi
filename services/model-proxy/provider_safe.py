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


def is_claude(data: dict) -> bool:
    """Claude aliases (claude-sonnet-5-5, claude-haiku-5-5; config.yaml) go to Anthropic, which honors cache_control."""
    model = data.get("model")
    return isinstance(model, str) and model.startswith("claude-")


SAMPLING_FIELDS = ("temperature", "top_p", "top_k")


def claude_safe(data: dict) -> list[str]:
    """Rewrites request fields Claude Sonnet 5.5 / Haiku 5.5 answer 400 on (2026-12-02, owner moved chat to Claude). Returns what changed.

    - sampling (temperature/top_p/top_k): non-default values are rejected on both models; dropped.
    - thinking {type: disabled} or {type: enabled, budget_tokens}: both 400 on Sonnet 5.5 (budgets 400 on Haiku 5.5 too); the
      field is dropped, so the model runs its default adaptive thinking. {type: adaptive} and between_tools pass through.
    - tool_choice {type: any|tool}: forced tool use 400s on Sonnet 5.5; becomes {type: auto} (the prompt still names the tool).
    cache_control is kept: prompt caching works on Claude (the instance sets prompt_caching for claude-* models).
    """
    changed = []
    for f in SAMPLING_FIELDS:
        if f in data:
            del data[f]
            changed.append(f)
    t = data.get("thinking")
    effort = None
    if isinstance(t, dict) and t.get("type") in ("disabled", "enabled"):
        del data["thinking"]
        changed.append("thinking")
        b = t.get("budget_tokens")
        if t.get("type") == "disabled":
            effort = "low"
        elif isinstance(b, int) and not isinstance(b, bool):
            effort = "low" if b <= 2048 else "medium" if b <= 8192 else "high"
    # OpenAI-style reasoning_effort (LiteLLM would map it to a thinking budget, which these models reject).
    re_ = data.pop("reasoning_effort", None)
    if isinstance(re_, str):
        changed.append("reasoning_effort")
        effort = {"minimal": "low", "none": "low"}.get(re_, re_)
    if effort in ("low", "medium", "high", "xhigh", "max"):
        oc = data.get("output_config") if isinstance(data.get("output_config"), dict) else {}
        if "effort" not in oc:
            data["output_config"] = {**oc, "effort": effort}
            changed.append("effort")
    tc = data.get("tool_choice")
    if isinstance(tc, dict) and tc.get("type") in ("any", "tool"):
        data["tool_choice"] = {"type": "auto", **({"disable_parallel_tool_use": tc["disable_parallel_tool_use"]} if "disable_parallel_tool_use" in tc else {})}
        changed.append("tool_choice")
    elif tc in ("required", "any") or (isinstance(tc, dict) and tc.get("type") == "function"):  # OpenAI-shaped callers (/v1/chat/completions)
        data["tool_choice"] = "auto"
        changed.append("tool_choice")
    return changed


_caps: dict[str, int | None] = {}


def model_output_cap(model: str) -> int | None:
    """LiteLLM's max output tokens for a provider model (``anthropic/claude-haiku-4-5`` -> 64000); None when unknown."""
    if model not in _caps:
        try:
            import litellm  # noqa: PLC0415
            _caps[model] = int(litellm.get_model_info(model)["max_output_tokens"])
        except Exception:  # noqa: BLE001
            _caps[model] = None
    return _caps[model]


def alias_output_cap(alias: str) -> int | None:
    """The smallest max output of the deployments behind a chat name. A self-hosted server puts any provider's model behind
    the names the instance knows (claude-sonnet-5-5, ...), and the agent sizes max_tokens by the name: 128k fails on a model
    that allows 64k. None (no change) when the router or any deployment's model is unknown."""
    try:
        from litellm.proxy.proxy_server import llm_router  # noqa: PLC0415
    except Exception:  # noqa: BLE001
        return None
    caps = [model_output_cap(str((d.get("litellm_params") or {}).get("model") or "")) for d in (llm_router.get_model_list(model_name=alias) or [])] if llm_router else []
    return None if not caps or None in caps else min(caps)  # type: ignore[type-var]


def clamp_output(data: dict, cap: int | None) -> bool:
    changed = False
    for f in TOKEN_FIELDS:
        v = data.get(f)
        if cap and isinstance(v, int) and not isinstance(v, bool) and v > cap:
            data[f] = cap
            changed = True
    return changed


class StripCacheControl(CustomGuardrail):  # type: ignore[misc,valid-type]
    def __init__(self, **kwargs: Any) -> None:
        if CustomGuardrail is not object:
            super().__init__(**kwargs)

    async def async_pre_call_hook(self, user_api_key_dict: Any, cache: Any, data: dict, call_type: str):  # noqa: D401
        if is_claude(data):
            claude_safe(data)
        else:
            for field in ("system", "messages", "tools"):
                if field in data:
                    strip(data[field])
            pin_thinking_level(data)
        if isinstance(data.get("model"), str):
            clamp_output(data, alias_output_cap(data["model"]))
        add_headroom(data)
        return data
