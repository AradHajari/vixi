"""p20 (QA-OTHER-1): a chat locked to a model (the picker's "Best") settles its turns on the session-runner path.

    python -m pytest images/hermes-user/patches/test_runtime_lock.py                      # record/adopt only
    PYTHONPATH=<patched hermes-agent> HERMES_HOME=$(mktemp -d) <its venv python> -m pytest images/hermes-user/patches/test_runtime_lock.py

The upstream tests drive the real ``_settle_api_runtime_lock`` (gateway/run_turn_runner.py) and the real
``APIServerAdapter._turn_runtime_metadata`` with the lock the sidecar sends (``custom:hermes-cloud``) and an agent that
ran as upstream runs a named custom provider (``provider == "custom"``).
"""
from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import vixi_runtime_lock as vrl  # noqa: E402

LOCK_PROVIDER = "custom:hermes-cloud"   # python/hermes_cloud/hermes_cloud/model_choice.py PROVIDER
MODEL = "gemini-4-neon"


def _execution(adapter=None):
    route = {"model": MODEL, "provider": LOCK_PROVIDER}
    return {"adapter": adapter, "settings": {
        "route": route, "requested_runtime": {"provider": LOCK_PROVIDER, "model": MODEL, "raw_model": MODEL},
        "route_source": "session_model_lock", "confirmed_runtime_lock": True,
        "requested_provider": LOCK_PROVIDER, "requested_model": MODEL}}


def _agent(provider="custom", model=MODEL):
    return types.SimpleNamespace(provider=provider, model=model)


# ---------------------------------------------------------------- record / adopt (no upstream needed)
def test_record_keeps_the_resolved_provider_and_adopt_hands_it_to_the_agent():
    current = _execution()
    vrl.record(current, MODEL, {"provider": "custom", "base_url": "http://proxy", "api_key": "k"})
    assert current[vrl.KEY] == {"provider": "custom", "model": MODEL, "route_source": "session_model_lock"}
    agent = _agent()
    vrl.adopt(agent, current)
    assert agent._hermes_api_runtime["provider"] == "custom"
    assert "api_key" not in agent._hermes_api_runtime


def test_adopt_replaces_a_cached_agents_previous_turn():
    agent = _agent()
    agent._hermes_api_runtime = {"provider": "openrouter", "model": "old"}
    current = _execution()
    vrl.record(current, MODEL, {"provider": "custom"})
    vrl.adopt(agent, current)
    assert agent._hermes_api_runtime["provider"] == "custom" and agent._hermes_api_runtime["model"] == MODEL


def test_nothing_recorded_or_no_execution_is_a_no_op():
    agent = _agent()
    vrl.record(None, MODEL, {"provider": "custom"})
    vrl.adopt(agent, None)
    vrl.adopt(agent, _execution())
    assert not hasattr(agent, "_hermes_api_runtime")


# ---------------------------------------------------------------- the real upstream settle check
def _upstream():
    runner = pytest.importorskip("gateway.run_turn_runner")
    if "Vixi p20" not in Path(runner.__file__).read_text(encoding="utf-8"):
        pytest.skip("gateway/run_turn_runner.py is not patched with p20")
    from gateway.platforms.api_server import APIServerAdapter
    from gateway.session_api_turn import api_execution
    # the settle check only uses the adapter's class-level id helpers: an instance without the server's __init__
    return runner, object.__new__(APIServerAdapter), api_execution


def _settle(runner, api_execution, current, agent):
    result = {"final_response": "The answer.", "completed": True}
    captured = {"usage": {}}
    token = api_execution.set(current)
    try:
        runner._settle_api_runtime_lock(agent, result, captured)
    finally:
        api_execution.reset(token)
    return result, captured


def test_locked_turn_on_the_named_custom_provider_settles():
    runner, adapter, api_execution = _upstream()
    current = _execution(adapter)
    vrl.record(current, MODEL, {"provider": "custom"})   # what prepare_api_runtime resolves custom:hermes-cloud to
    result, captured = _settle(runner, api_execution, current, _agent())
    assert result.get("failed") is not True, result.get("error")
    assert result["final_response"] == "The answer."
    assert captured["usage"]["runtime"]["model_lock"] == "confirmed"
    assert captured["usage"]["runtime"]["provider"] == "custom"


def test_without_the_recorded_runtime_p18_still_settles_the_named_custom_provider():
    """Nothing recorded: p18 (QA-016, the family check in ``_turn_runtime_metadata``) still accepts ``custom`` for
    ``custom:<name>``, so the answer is kept either way; p20 only gives the check the resolved provider itself."""
    runner, adapter, api_execution = _upstream()
    result, captured = _settle(runner, api_execution, _execution(adapter), _agent())
    assert result.get("failed") is not True and result["final_response"] == "The answer."
    assert captured["usage"]["runtime"]["model_lock"] == "confirmed"


def test_a_real_mismatch_still_fails_closed():
    runner, adapter, api_execution = _upstream()
    current = _execution(adapter)
    vrl.record(current, MODEL, {"provider": "custom"})
    result, _ = _settle(runner, api_execution, current, _agent(model="gemini-3.8-flash"))
    assert result["failed"] is True and "model=gemini-4-neon" in result["error"]
    current = _execution(adapter)
    vrl.record(current, MODEL, {"provider": "custom"})
    result, _ = _settle(runner, api_execution, current, _agent(provider="openrouter"))
    assert result["failed"] is True
