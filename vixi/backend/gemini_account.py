"""The "Solstice" Gemini account sign-in in Vixi: off.

Upstream's Solstice provider (``plugins/model-providers/google/account*.py``) signs a Google account in through
Nous's portal: the portal holds the Google client secret, so the authorization code goes to Nous and the user's
Google access and refresh tokens come back through it, on every refresh too. That is a Nous-hosted OAuth relay
for Google, not a docs link, so with ``nousGeminiAccount`` off (``vixi/backend/switches.py``) a new sign-in is
refused, before anything is sent, with upstream's other path named: Gemini with an AI Studio API key (the
``gemini`` provider, unchanged). Status and logout keep working, and a credential signed in before (an upstream
home brought over) keeps refreshing: the user chose that relay then.

Installed from the end of ``hermes_cli/auth_plugin_providers.py`` on ``plugin_auth_handler``, the one place every
sign-in surface (``hermes auth add``, the model picker, the dashboard) takes a plugin's handler from, so the
plugin itself is unchanged (vixi/UPSTREAM-EDITS.md).
"""

from __future__ import annotations

from functools import wraps
from typing import Any, Callable, Optional

from vixi.backend.switches import nous_service_on

PROVIDER = "solstice"

SIGN_IN_UNAVAILABLE = (
    "Solstice sign-in is not available in Vixi: it signs your Google account in through Nous's portal, which "
    "receives your Google tokens. Use Gemini with an API key from https://aistudio.google.com/apikey "
    "instead: run `vixi model` and pick Google AI Studio (or set GEMINI_API_KEY)."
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
    """Wrap ``plugin_auth_handler``: Solstice's handler (by any alias) refuses ``add`` while the switch is off."""

    @wraps(plugin_auth_handler)
    def wrapper(provider: str) -> Optional[Callable[[str, Any], Any]]:
        handler = plugin_auth_handler(provider)
        if handler is None or getattr(plugin_profile(provider), "name", None) != PROVIDER:
            return handler
        return _refusing_add(handler)

    return wrapper
