import asyncio

import provider_safe as ps


def test_strip_removes_cache_control_everywhere():
    data = {"system": [{"type": "text", "text": "s", "cache_control": {"type": "ephemeral"}}],
            "messages": [{"role": "user", "content": [{"type": "text", "text": "x", "cache_control": {"type": "ephemeral", "ttl": "1h"}},
                                                      {"type": "tool_result", "content": [{"type": "text", "text": "y", "cache_control": {}}]}]}],
            "tools": [{"name": "t", "input_schema": {}, "cache_control": {"type": "ephemeral"}}]}
    assert sum(ps.strip(data[k]) for k in data) == 4
    assert "cache_control" not in str(data)
    assert data["system"][0]["text"] == "s"


def test_headroom_for_thinking_models():
    d = {"max_tokens": 200}
    ps.add_headroom(d)
    assert d["max_tokens"] == 200 + ps.THINKING_HEADROOM
    big = {"max_completion_tokens": 64_000}
    ps.add_headroom(big)
    assert big["max_completion_tokens"] == 64_000
    none = {}
    ps.add_headroom(none)
    assert none == {}


def test_level_alias_drops_client_thinking():
    d = {"model": "gemini-4-neon-high", "thinking": {"type": "enabled", "budget_tokens": 1024}, "output_config": {"effort": "low"}, "max_tokens": 5}
    assert ps.pin_thinking_level(d) is True
    assert "thinking" not in d and "output_config" not in d and d["max_tokens"] == 5


def test_other_models_keep_client_thinking():
    for m in ("gemini-4-neon", "gemini-3.8-flash", "gemini-4-carbon"):
        d = {"model": m, "thinking": {"type": "enabled", "budget_tokens": 1024}}
        assert ps.pin_thinking_level(d) is False and "thinking" in d


def test_medium_alias_is_pinned_too():
    d = {"model": "gemini-4-neon-medium", "thinking": {"type": "enabled", "budget_tokens": 9}}
    assert ps.pin_thinking_level(d) is True and "thinking" not in d


def test_claude_keeps_cache_control_and_fixes_rejected_fields():
    import asyncio
    d = {"model": "claude-sonnet-5-5", "max_tokens": 200, "temperature": 0.2, "top_p": 0.9,
         "thinking": {"type": "disabled"}, "tool_choice": {"type": "tool", "name": "t"},
         "system": [{"type": "text", "text": "s", "cache_control": {"type": "ephemeral", "ttl": "1h"}}],
         "messages": [{"role": "user", "content": [{"type": "text", "text": "x", "cache_control": {"type": "ephemeral"}}]}]}
    out = asyncio.run(ps.StripCacheControl().async_pre_call_hook(None, None, d, "anthropic_messages"))
    assert out["system"][0]["cache_control"] == {"type": "ephemeral", "ttl": "1h"}
    assert out["messages"][0]["content"][0]["cache_control"] == {"type": "ephemeral"}
    assert "temperature" not in out and "top_p" not in out and "thinking" not in out
    assert out["tool_choice"] == {"type": "auto"}
    assert out["max_tokens"] == 200 + ps.THINKING_HEADROOM


def test_claude_keeps_adaptive_thinking_and_auto_tool_choice():
    d = {"model": "claude-haiku-5-5", "thinking": {"type": "adaptive"}, "tool_choice": {"type": "auto"}}
    assert ps.claude_safe(d) == []
    assert d["thinking"] == {"type": "adaptive"}


def test_gemini_still_strips_cache_control():
    import asyncio
    d = {"model": "gemini-3.8-flash", "system": [{"type": "text", "text": "s", "cache_control": {"type": "ephemeral"}}], "temperature": 0.3}
    out = asyncio.run(ps.StripCacheControl().async_pre_call_hook(None, None, d, "anthropic_messages"))
    assert "cache_control" not in str(out) and out["temperature"] == 0.3


def test_claude_budget_and_reasoning_effort_become_effort():
    d = {"model": "claude-sonnet-5-5", "thinking": {"type": "enabled", "budget_tokens": 16000}}
    ps.claude_safe(d)
    assert "thinking" not in d and d["output_config"] == {"effort": "high"}
    d = {"model": "claude-sonnet-5-5", "reasoning_effort": "low", "output_config": {"format": {"type": "json_schema"}}}
    ps.claude_safe(d)
    assert d["output_config"] == {"format": {"type": "json_schema"}, "effort": "low"} and "reasoning_effort" not in d
    d = {"model": "claude-haiku-5-5", "thinking": {"type": "enabled", "budget_tokens": 1024}, "output_config": {"effort": "medium"}}
    ps.claude_safe(d)
    assert d["output_config"] == {"effort": "medium"}


def test_max_output_is_clamped_to_the_model_behind_the_name(monkeypatch):
    data = {"model": "claude-sonnet-5-5", "max_tokens": 128000}
    assert ps.clamp_output(data, 64000) and data["max_tokens"] == 64000
    small = {"model": "x", "max_tokens": 4000, "max_completion_tokens": 100000}
    assert ps.clamp_output(small, 64000) and small == {"model": "x", "max_tokens": 4000, "max_completion_tokens": 64000}
    assert not ps.clamp_output({"max_tokens": 128000}, None)
    monkeypatch.setattr(ps, "alias_output_cap", lambda alias: 64000)
    out = asyncio.run(ps.StripCacheControl().async_pre_call_hook(None, None, {"model": "claude-sonnet-5-5", "max_tokens": 128000}, "completion"))
    assert out["max_tokens"] == 64000
