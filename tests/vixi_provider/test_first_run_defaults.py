"""First-run model defaults: a Vixi sign-in lands on the account's model, and a fresh home never on Bedrock."""

from __future__ import annotations

import pytest

from tests.vixi_provider.test_vixi_provider import account, fake, profile, sign_in, vixi_home


def test_sign_in_lands_on_the_accounts_default_model(fake, monkeypatch):
    from hermes_cli.models import pick_silent_default_model

    fake.default_model = "claude-haiku-5-5"  # the plan's default, second in the plan's list
    sign_in(fake)
    assert account().load_state()["default_model"] == "claude-haiku-5-5"
    prof = profile()
    monkeypatch.setattr(type(prof).__mro__[1], "fetch_models", lambda self, **kw: ["claude-sonnet-5-5", "claude-haiku-5-5"])
    models = prof.fetch_models()
    assert models == ["claude-haiku-5-5", "claude-sonnet-5-5"]
    # The rule /api/model/recommended-default applies for every non-Nous provider.
    assert pick_silent_default_model(models, provider="vixi") == "claude-haiku-5-5"


def test_an_account_without_a_default_keeps_the_proxys_order(fake, monkeypatch):
    sign_in(fake)
    prof = profile()
    monkeypatch.setattr(type(prof).__mro__[1], "fetch_models", lambda self, **kw: ["a", "b"])
    assert prof.fetch_models() == ["a", "b"]


@pytest.fixture
def aws_on_host(monkeypatch, tmp_path):
    """A fresh home on a machine whose owner uses Bedrock elsewhere: AWS credentials, nothing configured."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    for name in ("OPENROUTER_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "VIXI_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    from agent import bedrock_adapter

    monkeypatch.setattr(bedrock_adapter, "has_aws_credentials", lambda **kw: True)


def test_a_fresh_home_never_resolves_to_bedrock(aws_on_host):
    from hermes_cli.auth import AuthError, resolve_provider

    with pytest.raises(AuthError) as err:
        resolve_provider("auto")
    assert err.value.code == "no_provider_configured"


def test_bedrock_chosen_explicitly_still_works(aws_on_host):
    from hermes_cli.auth import resolve_provider

    assert resolve_provider("bedrock") == "bedrock"
