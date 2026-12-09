"""The Google AI Ultra (formerly Solstice) Gemini sign-in in Vixi: refused before anything is sent; Gemini by API key
stays.

The sign-in uses Nous Research's registered Google client, fetched from Nous's portal:
vixi/backend/gemini_account.py. Upstream ships it in the official ``google`` catalog plugin, so a stand-in profile
with the plugin's names takes its place here (the test network fence blocks the install).
"""

from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def ultra():
    import providers
    from providers.base import ProviderProfile

    calls = []

    def handler(action, args):
        calls.append(action)
        if action == "status":
            print("google-ai-ultra: logged out")
        return True

    profile = ProviderProfile(name="google-ai-ultra", aliases=("google-account", "solstice", "solstice-oauth"),
                              auth_type="oauth_external")
    profile.auth_handler = handler
    saved = dict(providers._REGISTRY), dict(providers._ALIASES)
    providers.register_provider(profile)
    yield calls
    providers._REGISTRY.clear(), providers._REGISTRY.update(saved[0])
    providers._ALIASES.clear(), providers._ALIASES.update(saved[1])
    providers._PROVIDER_LIST_CACHE = None


@pytest.mark.parametrize("name", ["google-ai-ultra", "google-account", "solstice", "solstice-oauth"])
def test_sign_in_is_refused_before_anything_is_sent(ultra, name):
    from hermes_cli.auth_plugin_providers import dispatch_plugin_auth

    with pytest.raises(SystemExit) as excinfo:
        dispatch_plugin_auth("add", SimpleNamespace(no_browser=True, timeout=None), name)
    message = str(excinfo.value)
    assert "not available in Vixi" in message and "GEMINI_API_KEY" in message
    assert ultra == []


def test_status_still_answers(ultra, capsys):
    from hermes_cli.auth_plugin_providers import dispatch_plugin_auth

    assert dispatch_plugin_auth("status", SimpleNamespace(provider="google-ai-ultra"), "google-ai-ultra") is True
    assert "logged out" in capsys.readouterr().out and ultra == ["status"]


def test_other_plugin_sign_ins_are_untouched():
    import providers
    from hermes_cli.auth_plugin_providers import plugin_auth_handler
    from vixi.backend.gemini_account import PROVIDERS

    others = [p for p in providers.list_providers() if p.name not in PROVIDERS and p.auth_handler is not None]
    assert others
    for profile in others:
        assert plugin_auth_handler(profile.name) is profile.auth_handler


def test_gemini_by_api_key_reaches_new_homes():
    """Gemini by key now comes from the official ``google`` plugin, which new homes install by default."""
    entry = (REPO / "plugin-catalog/google.yaml").read_text(encoding="utf-8")
    assert re.search(r"^default: \"?>=", entry, re.MULTILINE), "the google plugin is no longer installed by default"
    assert "`gemini`" in entry and "GEMINI_API_KEY" in entry
