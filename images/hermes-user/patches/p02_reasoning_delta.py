"""Live provider thinking on the session-chat stream (K1 §2, C2 §2).

The agent calls ``reasoning_callback`` with every thinking delta as it streams, and ``_run_agent`` accepts one, but
``_handle_session_chat_stream`` never registered it (the only thinking signal was the post-step assistant preview,
dropped in p01). This registers ``reasoning.delta {message_id, delta}`` through the same ordered queue: a port of
the page-builder's runtime/patches/thinking-events.py to the session path. Replaces the plugin's ``_run_agent``
monkeypatch (hermes_plugin/reasoning.py, deleted). Upstream PR: "session chat: reasoning_callback".
"""
from pathlib import Path

from install import edit, must_contain

ANCHOR = "        def _tool_progress(event_type: str, tool_name: str | None = None, preview: str | None = None, args=None, **kwargs) -> None:\n"
REASONING = '''        def _reasoning(delta: str) -> None:
            # Vixi (p02_reasoning_delta.py): provider thinking at its stream position.
            if isinstance(delta, str) and delta:
                events.enqueue("reasoning.delta", {"message_id": message_id, "delta": delta})

'''
CALL_OLD = "                    tool_progress_callback=_tool_progress, interim_assistant_callback=_commentary,\n"
CALL_NEW = "                    tool_progress_callback=_tool_progress, interim_assistant_callback=_commentary,\n                    reasoning_callback=_reasoning,\n"


def apply(root: Path) -> list[Path]:
    return [edit(root / "gateway/platforms/api_server.py", (ANCHOR, REASONING + ANCHOR), (CALL_OLD, CALL_NEW))]


def verify(root: Path) -> None:
    must_contain(root / "gateway/platforms/api_server.py", 'events.enqueue("reasoning.delta"', "reasoning_callback=_reasoning,")
