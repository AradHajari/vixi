"""The Google AI Ultra (formerly "Solstice") Gemini account sign-in in Vixi: off.

Upstream moved Gemini out of core into the official ``google`` catalog plugin, which new homes install by
default. Its ``google-ai-ultra`` provider (silent aliases ``google-account``, ``solstice``, ``solstice-oauth``)
signs in as Nous Research's registered Google Desktop client: the client secret is fetched from Nous's portal, and
Google's consent screen names Nous. With ``nousGeminiAccount`` off (``vixi/backend/switches.py``) a new sign-in is
refused, before anything is sent, with the other path named: Gemini with an AI Studio API key (the plugin's
``gemini`` provider, unchanged). Status and logout keep working, and a credential signed in before (an upstream
home brought over) keeps refreshing: the user chose that client then.

Installed from the end of ``hermes_cli/auth_plugin_providers.py`` on ``plugin_auth_handler``, the one place every
sign-in surface (``hermes auth add``, the model picker, the dashboard) takes a plugin's handler from, so the
plugin itself is unchanged (vixi/UPSTREAM-EDITS.md).
"""

from __future__ import annotations

from functools import wraps
from typing import Any, Callable, Optional

from vixi.backend.switches import nous_service_on

# The profile names the account sign-in has been registered under: today's plugin, and the bundled one before it.
PROVIDERS = frozenset({"google-ai-ultra", "solstice"})

SIGN_IN_UNAVAILABLE = (
    "Google AI Ultra sign-in is not available in Vixi: it signs in as Nous Research's Google app, with settings "
    "fetched from Nous's portal. Use Gemini with an API key from https://aistudio.google.com/apikey "
    "instead: run `vixi model` and pick Gemini API key (or set GEMINI_API_KEY)."
)


def sign_in_on() -> bool:
    return nous_service_on("nousGeminiAccount")


def _refusing_add(handler: Callable[[str, Any], Any]) -> Callable[[str, Any], Any]:
    @wraps(handler)
    def guarded(action: str, args: Any) -> Any:
        if action == "add" and not sign_in_on():
            raise SystemExit(SIGN_IN_UNAVAILABLE)
        return handler(action, args)

    return guarded


def without_brokered_sign_in(
    plugin_auth_handler: Callable[[str], Optional[Callable[[str, Any], Any]]],
    plugin_profile: Callable[[str], Any],
) -> Callable[[str], Optional[Callable[[str, Any], Any]]]:
    """Wrap ``plugin_auth_handler``: the account sign-in's handler (by any alias) refuses ``add`` while the switch is off."""

    @wraps(plugin_auth_handler)
    def wrapper(provider: str) -> Optional[Callable[[str, Any], Any]]:
        handler = plugin_auth_handler(provider)
        if handler is None or getattr(plugin_profile(provider), "name", None) not in PROVIDERS:
            return handler
        return _refusing_add(handler)

    return wrapper
