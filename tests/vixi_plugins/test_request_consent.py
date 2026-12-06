"""``PluginContext.request_consent``: a plugin asks the session's user to approve one action through
upstream's per-call consent prompt (approve-once or deny, never auto-approved)."""
from __future__ import annotations

import pytest

import approval.prompt as prompt_mod
from hermes_cli.plugins import PluginManager
from hermes_cli.plugins_context import PluginContext
from hermes_cli.plugins_manifest import PluginManifest


@pytest.fixture
def ctx():
    return PluginContext(PluginManifest(name="vixi-payments", source="user", path="/x"), PluginManager())


@pytest.mark.parametrize("answer, expected", [("accept", True), ("decline", False), ("cancel", False)])
def test_only_accept_is_consent(ctx, monkeypatch, answer, expected):
    calls = []

    def fake(message, description, **kwargs):
        calls.append((message, description, kwargs))
        return answer

    monkeypatch.setattr(prompt_mod, "request_elicitation_consent", fake)
    assert ctx.request_consent("Pay $5 at shop.test", "A test purchase", title="Approve this purchase?") is expected
    message, description, kwargs = calls[0]
    assert (message, description) == ("Pay $5 at shop.test", "A test purchase")
    assert kwargs == {"title": "Approve this purchase?", "surface": f"plugin-consent/{ctx.plugin_id}"}
    assert "remember_key" not in kwargs  # never offers session / always


def test_unattended_declines(ctx, monkeypatch):
    """No one can answer (a ``-q`` / cron-style turn): the real prompt declines without asking."""
    from approval import context as approval_ctx

    monkeypatch.setattr(approval_ctx, "_is_single_query_approval_context", lambda: True)
    assert ctx.request_consent("Pay $5", "") is False


def test_high_risk_is_passed_to_the_prompt(ctx, monkeypatch):
    """Payments and store changes mark their prompt high-risk; ordinary consents leave it out."""
    seen = []
    monkeypatch.setattr(prompt_mod, "request_elicitation_consent",
                        lambda message, description, **kwargs: seen.append(kwargs) or "accept")
    assert ctx.request_consent("Pay $5", "", high_risk=True) is True
    assert seen[0]["high_risk"] is True
