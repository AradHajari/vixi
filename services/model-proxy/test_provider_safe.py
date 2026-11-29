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
