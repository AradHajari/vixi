"""p60 on the real (patched) upstream: old repo_map results are stubs in the outgoing Anthropic-format messages.

    PYTHONPATH=<patched hermes-agent> <its venv python> -m pytest images/hermes-user/patches/test_age_out_repo_map.py
"""
import pytest

amc = pytest.importorskip("agent.anthropic_message_convert")
if "Vixi p60" not in open(amc.__file__, encoding="utf-8").read():
    pytest.skip("agent/anthropic_message_convert.py is not patched", allow_module_level=True)

BIG = "MAP " * 400


def hist(extra=()):
    h = [{"role": "system", "content": "s"}, {"role": "user", "content": "fix it"},
         {"role": "assistant", "content": "", "tool_calls": [{"id": "a", "type": "function", "function": {"name": "repo_map", "arguments": "{}"}}]},
         {"role": "tool", "tool_call_id": "a", "content": BIG}]
    return h + list(extra)


def test_map_stays_until_a_later_assistant_turn():
    _, out = amc.convert_messages_to_anthropic(hist())
    assert BIG in str(out)


def test_old_map_becomes_a_stub_and_history_is_not_mutated():
    h = hist([{"role": "assistant", "content": "", "tool_calls": [{"id": "b", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
              {"role": "tool", "tool_call_id": "b", "content": "FILE BODY"}])
    _, out = amc.convert_messages_to_anthropic(h)
    text = str(out)
    assert "MAP MAP" not in text and amc.REPO_MAP_STUB in text and "FILE BODY" in text
    assert h[3]["content"] == BIG
