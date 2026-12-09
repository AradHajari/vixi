"""vixi-dlp through upstream's real plugin manager: discovered in Vixi's bundled root, off until
enabled, settings read from config.yaml, and its three extension points reached through the same
functions the agent loop calls."""

from __future__ import annotations

import json

import pytest

from hermes_cli import plugins

CARD = "4242 4242 4242 4242"
IBAN = "GB82 WEST 1234 5698 7654 32"


def _manager(config: str):
    from hermes_constants import get_hermes_home

    (get_hermes_home() / "config.yaml").write_text(config, encoding="utf-8")
    manager = plugins.PluginManager()
    manager.discover_and_load()
    return manager


@pytest.fixture
def enabled(monkeypatch):
    manager = _manager(
        "plugins:\n"
        "  enabled: [vixi-dlp]\n"
        "  entries:\n"
        "    vixi-dlp:\n"
        "      settings:\n"
        "        terms: [Project Falcon]\n"
        "        actions: {email: redact}\n")
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: manager)
    return manager


def test_off_by_default(monkeypatch):
    manager = _manager("{}\n")
    entry = manager._plugins.get("vixi-dlp")
    assert entry is not None and not entry.enabled
    assert not manager._middleware.get("llm_request")


def test_model_request_is_redacted(enabled):
    from hermes_cli.middleware import apply_llm_request_middleware

    req = {"model": "m", "messages": [{"role": "user", "content": f"card {CARD}, mail ana@example.com, iban {IBAN}"}]}
    result = apply_llm_request_middleware(req, session_id="s1", task_id="t", turn_id="u")
    sent = result.payload["messages"][0]["content"]
    assert sent == f"card [REDACTED:card], mail [REDACTED:email], iban {IBAN}"
    assert result.changed and result.trace[0]["source"] == "vixi-dlp"
    assert result.original_payload["messages"][0]["content"].startswith(f"card {CARD}")


def test_typed_message_block(enabled):
    from hermes_cli.lifecycle import invoke_hook

    results = invoke_hook("pre_llm_call", session_id="s1", task_id="t", turn_id="u",
                          user_message="what's new on project falcon?", conversation_history=[],
                          is_first_turn=True, model="m", platform="cli", parent_session_id="", sender_id="")
    blocks = [r for r in results if isinstance(r, dict) and r.get("action") == "block"]
    assert blocks and "restricted word" in blocks[0]["message"]


def test_tool_call_directives(enabled):
    action, message = plugins.get_pre_tool_call_directive("send_message", {"text": f"card {CARD}"})
    assert action == "block" and "payment card number" in message
    action, message = plugins.get_pre_tool_call_directive("send_message", {"text": f"iban {IBAN}"})
    assert action == "approve" and "IBAN" in message
    assert plugins.get_pre_tool_call_directive("send_message", {"text": "hello"}) == (None, None)


def test_dlp_command_and_log(enabled):
    from hermes_cli.middleware import apply_llm_request_middleware

    apply_llm_request_middleware({"messages": [{"role": "user", "content": f"card {CARD}"}]}, session_id="s9")
    handler = enabled._plugin_commands["dlp"]["handler"]
    text = handler("")
    assert "term    block" in text and "sent to the model" in text
    from plugins.plugin_storage import plugin_data_dir
    assert (plugin_data_dir("vixi-dlp") / "dlp.db").is_file()
    assert CARD.replace(" ", "") not in json.dumps(text)
