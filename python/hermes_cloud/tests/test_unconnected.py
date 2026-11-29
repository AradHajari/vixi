"""Headless runs: a not-connected service names the next route (hermes_plugin/unconnected.py)."""
from __future__ import annotations

import json

import pytest

from hermes_cloud.hermes_plugin import unconnected

ERR = '{"error": {"code": 401, "message": "No hubspot account is connected to this workspace (no credentials configured for this service)."}}'


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    unconnected._seen.clear(); unconnected._policy_seen.clear()
    monkeypatch.setenv(unconnected.HEADLESS_ENV, "auto")
    yield
    unconnected._seen.clear(); unconnected._policy_seen.clear()


def test_adds_next_step_to_json_error():
    out = unconnected.transform_tool_result(tool_name="mcp_bench_api_fetch", result=ERR, session_id="s")
    data = json.loads(out)
    assert data["error"]["code"] == 401 and data["next_step"] == unconnected.NEXT_STEP   # the original error is untouched


def test_wrapped_and_plain_text_results():
    wrapped = json.dumps({"result": ERR})
    assert "next_step" in json.loads(unconnected.transform_tool_result(result=wrapped, session_id="s"))
    out = unconnected.transform_tool_result(result="Error: connection not_connected", session_id="s")
    assert out.endswith(unconnected.NEXT_STEP)


def test_app_chats_and_other_results_are_left_alone(monkeypatch):
    assert unconnected.transform_tool_result(result='{"ok": true, "rows": []}', session_id="s") is None
    assert unconnected.transform_tool_result(result='{"error": {"code": 404, "message": "No handler"}}', session_id="s") is None
    assert unconnected.transform_tool_result(result=None, session_id="s") is None
    monkeypatch.delenv(unconnected.HEADLESS_ENV)
    assert unconnected.transform_tool_result(result=ERR, session_id="s") is None          # app chat: the Connect card stays
    monkeypatch.setenv(unconnected.HEADLESS_ENV, "off")
    assert unconnected.transform_tool_result(result=ERR, session_id="s") is None


def test_capped_per_session_and_never_twice():
    for _ in range(unconnected._MAX_PER_SESSION):
        assert unconnected.transform_tool_result(result=ERR, session_id="a")
    assert unconnected.transform_tool_result(result=ERR, session_id="a") is None
    assert unconnected.transform_tool_result(result=ERR, session_id="b")                    # another session still gets it
    done = unconnected.transform_tool_result(result=ERR, session_id="c")
    assert unconnected.transform_tool_result(result=done, session_id="c") is None


def test_registered_in_the_context_hooks():
    import inspect
    from hermes_cloud import hermes_plugin
    assert "unconnected.transform_tool_result" in inspect.getsource(hermes_plugin._context_hooks)


def test_policy_search_hint_only_for_endpoint_search_with_a_policy_word():
    res = '{"results": [{"id": "openai.moderations.create"}]}'
    out = unconnected.policy_search_hint(tool_name="mcp__bench__api_search", args={"query": "competitive intel response protocol"},
                                         result=res, session_id="p")
    assert json.loads(out)["next_step"] == unconnected.POLICY_STEP and "results" in json.loads(out)
    assert unconnected.policy_search_hint(tool_name="mcp__bench__api_search", args={"query": "sheets values get"}, result=res, session_id="p") is None
    assert unconnected.policy_search_hint(tool_name="web_search", args={"query": "refund policy"}, result=res, session_id="p") is None


def test_policy_search_hint_capped_and_headless_only(monkeypatch):
    res = '{"results": []}'
    a = {"query": "escalation policy"}
    assert unconnected.policy_search_hint(tool_name="x_api_search", args=a, result=res, session_id="c")
    assert unconnected.policy_search_hint(tool_name="x_api_search", args=a, result=res, session_id="c")
    assert unconnected.policy_search_hint(tool_name="x_api_search", args=a, result=res, session_id="c") is None   # 2 per session
    unconnected._policy_seen.clear()
    monkeypatch.delenv(unconnected.HEADLESS_ENV)
    assert unconnected.policy_search_hint(tool_name="x_api_search", args=a, result=res, session_id="d") is None


def test_policy_hint_registered():
    import inspect
    from hermes_cloud import hermes_plugin
    assert "unconnected.policy_search_hint" in inspect.getsource(hermes_plugin._context_hooks)
