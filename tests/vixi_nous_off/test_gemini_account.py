"""The Solstice Gemini sign-in in Vixi: refused before Nous's portal is asked; Gemini by API key stays.

Nous's portal brokers the Google token exchange for Solstice (it holds the client secret, so the user's Google
tokens pass through Nous): vixi/backend/gemini_account.py.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

import pytest


@pytest.mark.parametrize("name", ["solstice", "solstice-oauth"])
def test_sign_in_is_refused_before_anything_is_sent(name):
    from hermes_cli.auth_plugin_providers import dispatch_plugin_auth

    with patch("httpx.request", side_effect=AssertionError("asked Nous's portal")):
        with pytest.raises(SystemExit) as excinfo:
            dispatch_plugin_auth("add", SimpleNamespace(no_browser=True, timeout=None), name)
    message = str(excinfo.value)
    assert "not available in Vixi" in message and "GEMINI_API_KEY" in message


def test_status_still_answers(capsys):
    from hermes_cli.auth_plugin_providers import dispatch_plugin_auth

    assert dispatch_plugin_auth("status", SimpleNamespace(provider="solstice"), "solstice") is True
    assert "logged out" in capsys.readouterr().out


def test_other_plugin_sign_ins_are_untouched():
    import providers
    from hermes_cli.auth_plugin_providers import plugin_auth_handler

    others = [p for p in providers.list_providers() if p.name != "solstice" and p.auth_handler is not None]
    assert others
    for profile in others:
        assert plugin_auth_handler(profile.name) is profile.auth_handler


def test_gemini_by_api_key_is_unchanged():
    import providers

    gemini = providers.get_provider_profile("gemini")
    assert gemini.auth_type == "api_key"
    assert "GEMINI_API_KEY" in gemini.env_vars
