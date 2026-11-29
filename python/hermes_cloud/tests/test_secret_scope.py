"""The model key must be readable by the gateway whatever profile layout the volume has.

Upstream's default gateway multiplexes profiles when a volume holds more than one, and a multiplexing gateway reads secrets
only from each profile's .env, never from os.environ. Without HERMES_MODEL_KEY on upstream's global list, those accounts
(and only those) answered every message with "LiteLLM Virtual Key expected, received no-key-required".
"""
import sys
import types

from hermes_cloud import hermes_plugin


def _stub(monkeypatch, exact):
    agent = types.ModuleType("agent")
    ss = types.ModuleType("agent.secret_scope")
    ss._GLOBAL_ENV_EXACT = exact
    agent.secret_scope = ss
    monkeypatch.setitem(sys.modules, "agent", agent)
    monkeypatch.setitem(sys.modules, "agent.secret_scope", ss)
    return ss


def test_model_key_joins_upstreams_global_env_list(monkeypatch):
    ss = _stub(monkeypatch, frozenset({"PATH", "HOME"}))
    assert hermes_plugin._trust_instance_secrets() is True
    assert "HERMES_MODEL_KEY" in ss._GLOBAL_ENV_EXACT and {"PATH", "HOME"} <= ss._GLOBAL_ENV_EXACT   # nothing else changes
    assert isinstance(ss._GLOBAL_ENV_EXACT, frozenset)


def test_other_credentials_stay_profile_scoped(monkeypatch):
    ss = _stub(monkeypatch, frozenset({"PATH"}))
    hermes_plugin._trust_instance_secrets()
    for name in ("API_SERVER_KEY", "ANTHROPIC_API_KEY", "TELEGRAM_BOT_TOKEN"):
        assert name not in ss._GLOBAL_ENV_EXACT


def test_missing_or_changed_upstream_is_not_fatal(monkeypatch):
    monkeypatch.setitem(sys.modules, "agent", None)          # upstream not importable
    assert hermes_plugin._trust_instance_secrets() is False
    ss = _stub(monkeypatch, "not a set")                     # upstream renamed or reshaped it
    assert hermes_plugin._trust_instance_secrets() is False and ss._GLOBAL_ENV_EXACT == "not a set"
