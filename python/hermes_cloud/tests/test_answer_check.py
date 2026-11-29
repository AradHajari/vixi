"""Research answer check (hermes_plugin/answer_check.py): one check turn when a turn searched but never opened a page."""
from __future__ import annotations

import inspect

import pytest

from hermes_cloud.hermes_plugin import answer_check as ac


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    ac._state.clear()
    monkeypatch.setenv("VIXI_ANSWER_CHECK", "1")
    yield
    ac._state.clear()


def _turn(sid="s"):
    ac.pre_llm_call(session_id=sid)


def test_nudges_once_after_search_without_open():
    _turn()
    ac.post_tool_call(tool_name="web_search", session_id="s", args={"query": "q"}, result='{"success": true}')
    out = ac.pre_verify(session_id="s", attempt=0, final_response="42")
    assert out and out["action"] == "continue" and "web_extract" in out["message"]
    assert ac.pre_verify(session_id="s", attempt=1, final_response="42") is None   # once per turn


@pytest.mark.parametrize("tool,args", [("web_extract", {"urls": ["https://x"]}), ("browser_exec", {"code": "x"}),
                                       ("terminal", {"command": "curl -s https://x"})])
def test_opening_a_page_clears_the_check(tool, args):
    _turn()
    ac.post_tool_call(tool_name="web_search", session_id="s", args={}, result="{}")
    ac.post_tool_call(tool_name=tool, session_id="s", args=args, result='{"success": true, "content": "..."}')
    assert ac.pre_verify(session_id="s", attempt=0) is None


def test_failed_open_does_not_count():
    _turn()
    ac.post_tool_call(tool_name="web_search", session_id="s", args={}, result="{}")
    ac.post_tool_call(tool_name="web_extract", session_id="s", args={}, result='{"success": false, "error": "blocked"}')
    assert ac.pre_verify(session_id="s", attempt=0)


def test_no_search_no_nudge_and_new_turn_resets():
    _turn()
    assert ac.pre_verify(session_id="s", attempt=0) is None                        # a turn without web research
    ac.post_tool_call(tool_name="web_search", session_id="s", args={}, result="{}")
    assert ac.pre_verify(session_id="s", attempt=0)
    _turn()
    assert ac.pre_verify(session_id="s", attempt=0) is None                        # the next turn starts clean


def test_off_by_default_and_via_flag(monkeypatch):
    monkeypatch.delenv("VIXI_ANSWER_CHECK")
    monkeypatch.setattr(ac, "enabled", lambda: False)
    _turn()
    ac.post_tool_call(tool_name="web_search", session_id="s", args={}, result="{}")
    assert ac.pre_verify(session_id="s", attempt=0) is None and not ac._state
    monkeypatch.undo()
    monkeypatch.setenv("VIXI_ANSWER_CHECK", "off")
    assert ac.enabled() is False


def test_registered_in_the_plugin():
    from hermes_cloud import hermes_plugin
    assert "answer_check.register(ctx)" in inspect.getsource(hermes_plugin._register)
