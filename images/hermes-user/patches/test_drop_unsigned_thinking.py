"""p59 on the real (patched) upstream: Gemini's unsigned thinking never becomes assistant text on replay.

    PYTHONPATH=<patched hermes-agent> <its venv python> -m pytest images/hermes-user/patches/test_drop_unsigned_thinking.py
"""
import pytest

amc = pytest.importorskip("agent.anthropic_message_convert")
if "Vixi p59" not in open(amc.__file__, encoding="utf-8").read():
    pytest.skip("agent/anthropic_message_convert.py is not patched", allow_module_level=True)


def test_unsigned_thinking_is_dropped_not_demoted():
    content = [{"type": "thinking", "thinking": "**Checking** my plan", "signature": ""},
               {"type": "tool_use", "id": "t1", "name": "x", "input": {}}]
    for dead in (True, False):
        out = amc._keep_valid_thinking(list(content), dead)
        assert [b["type"] for b in out] == ["tool_use"]
        assert "Checking" not in str(out)


def test_signed_thinking_is_kept():
    b = {"type": "thinking", "thinking": "t", "signature": "sig"}
    assert amc._keep_valid_thinking([b], False) == [b]
