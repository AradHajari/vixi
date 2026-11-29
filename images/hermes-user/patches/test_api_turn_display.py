"""p14 on the real (patched) upstream: inside an admitted API execution the user's message persists without a display
kind, so upstream's rewind and compaction see it as a user turn; every other internal event keeps internal_notification.

    PYTHONPATH=<patched hermes-agent> HERMES_HOME=$(mktemp -d) <its venv python> -m pytest images/hermes-user/patches/test_api_turn_display.py
"""
from __future__ import annotations

import types

import pytest

rf = pytest.importorskip("gateway.response_filters")
if "Vixi p14" not in open(rf.__file__, encoding="utf-8").read():
    pytest.skip("gateway/response_filters.py is not patched (run install.py on the tree first)", allow_module_level=True)

from agent.context_compressor import ContextCompressor, user_originated_turn_view  # noqa: E402
from gateway.session_api_turn import api_execution  # noqa: E402


def _event(**kw):
    return types.SimpleNamespace(internal=True, metadata={}, message_id="adm-1", **kw)


def _row(kind):
    return {"role": "user", "content": "Reply with exactly BETA", **({"display_kind": kind} if kind else {})}


def test_api_turn_persists_as_a_typed_user_message():
    token = api_execution.set({"content": []})
    try:
        kind = rf.display_kind_for_event(_event())
    finally:
        api_execution.reset(token)
    assert kind is None
    row = _row(kind)
    assert user_originated_turn_view(row) is not None            # rewind / branch address it
    assert ContextCompressor._is_real_user_turn(row)             # compaction counts it as human input


def test_other_internal_turns_stay_notifications():
    assert rf.display_kind_for_event(_event()) == rf.INTERNAL_NOTIFICATION_DISPLAY_KIND          # wake / injection
    token = api_execution.set({"content": []})
    try:   # a heartbeat inside an API execution is still machinery
        assert rf.display_kind_for_event(_event(_heartbeat_session_id="s1")) == rf.INTERNAL_NOTIFICATION_DISPLAY_KIND
    finally:
        api_execution.reset(token)
    assert user_originated_turn_view(_row(rf.INTERNAL_NOTIFICATION_DISPLAY_KIND)) is None        # what p14 fixes
