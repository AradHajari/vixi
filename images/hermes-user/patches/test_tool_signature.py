"""p64: Gemini thought_signature on tool_use is preserved on proxy routes and stripped on native Anthropic."""
from __future__ import annotations

import copy
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

PATCHES = Path(__file__).resolve().parent
if str(PATCHES) not in sys.path:
    sys.path.insert(0, str(PATCHES))

try:
    from agent import anthropic_message_convert as amc
    from agent.transports.anthropic import AnthropicTransport
except ImportError:
    pytest.skip("requires hermes-agent checkout on PYTHONPATH", allow_module_level=True)

if "Vixi p64" not in Path(amc.__file__).read_text(encoding="utf-8"):
    pytest.skip("requires patched hermes-agent (p64)", allow_module_level=True)


class _FakeBlock:
    def __init__(self, data: dict):
        self._data = data
        for k, v in data.items():
            setattr(self, k, v)

    def model_dump(self):
        return copy.deepcopy(self._data)


def test_normalize_response_captures_tool_signature_and_replays_on_proxy():
    sig = {"signature": "CqAB_real_gemini_sig"}
    resp = SimpleNamespace(
        content=[
            _FakeBlock({"type": "text", "text": "Checking files."}),
            _FakeBlock({
                "type": "tool_use", "id": "toolu_1", "name": "terminal",
                "input": {"command": "ls"}, "provider_specific_fields": sig,
            }),
        ],
        stop_reason="tool_use",
    )
    norm = AnthropicTransport().normalize_response(resp)
    assert norm.tool_calls and len(norm.tool_calls) == 1
    assert norm.tool_calls[0].provider_data == {"extra_content": {"provider_specific_fields": sig}}

    # Replay via normal OpenAI-style history message
    history = [
        {"role": "user", "content": "check"},
        {
            "role": "assistant", "content": "Checking files.",
            "tool_calls": [{
                "id": "toolu_1", "type": "function",
                "function": {"name": "terminal", "arguments": '{"command": "ls"}'},
                "extra_content": {"provider_specific_fields": sig},
            }],
        },
        {"role": "tool", "tool_call_id": "toolu_1", "content": "a.py"},
        {"role": "user", "content": "next turn"},
    ]
    _, proxy_msgs = amc.convert_messages_to_anthropic(history, base_url="http://model-proxy:4000/v1", model="gemini-4-neon-high")
    proxy_tu = [b for b in proxy_msgs[1]["content"] if b.get("type") == "tool_use"][0]
    assert proxy_tu["provider_specific_fields"] == sig

    # Native Anthropic route MUST NOT receive provider_specific_fields
    _, native_msgs = amc.convert_messages_to_anthropic(history, base_url="https://api.anthropic.com", model="claude-opus-4-6")
    native_tu = [b for b in native_msgs[1]["content"] if b.get("type") == "tool_use"][0]
    assert "provider_specific_fields" not in native_tu


def test_ordered_blocks_path_preserves_tool_signature_on_proxy_and_strips_on_native():
    sig = {"signature": "CqAB_interleaved_sig"}
    resp = SimpleNamespace(
        content=[
            _FakeBlock({"type": "thinking", "thinking": "plan", "signature": "sig_think"}),
            _FakeBlock({
                "type": "tool_use", "id": "toolu_2", "name": "read_file",
                "input": {"path": "a.py"}, "provider_specific_fields": sig,
            }),
        ],
        stop_reason="tool_use",
    )
    norm = AnthropicTransport().normalize_response(resp)
    ordered = norm.provider_data["anthropic_content_blocks"]
    tu_saved = [b for b in ordered if b.get("type") == "tool_use"][0]
    assert tu_saved["provider_specific_fields"] == sig

    history = [
        {"role": "user", "content": "read"},
        {
            "role": "assistant", "content": "",
            "anthropic_content_blocks": ordered,
            "tool_calls": [{
                "id": "toolu_2", "type": "function",
                "function": {"name": "read_file", "arguments": '{"path": "a.py"}'},
                "extra_content": {"provider_specific_fields": sig},
            }],
        },
        {"role": "tool", "tool_call_id": "toolu_2", "content": "ok"},
    ]
    _, proxy_msgs = amc.convert_messages_to_anthropic(history, base_url="http://model-proxy:4000/v1", model="gemini-4-neon-high")
    proxy_tu = [b for b in proxy_msgs[1]["content"] if b.get("type") == "tool_use"][0]
    assert proxy_tu["provider_specific_fields"] == sig

    _, native_msgs = amc.convert_messages_to_anthropic(history, base_url="https://api.anthropic.com", model="claude-opus-4-6")
    native_tu = [b for b in native_msgs[1]["content"] if b.get("type") == "tool_use"][0]
    assert "provider_specific_fields" not in native_tu
