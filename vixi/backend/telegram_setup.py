"""Telegram "Create with QR" in Vixi: off unless the user runs their own pairing service.

Upstream's automatic Telegram setup goes through Nous's pairing service (``setup.hermes-agent.nousresearch.com``):
it creates the bot under Nous's manager bot and returns the new bot's token, bot name and the owner's Telegram user
id to the client, so the user's bot credentials pass through Nous. It is not a data-free redirect. With
``nousTelegramSetup`` off (``vixi/backend/switches.py``) every surface uses upstream's other path, a BotFather token
the user pastes. A pairing service the user names in ``TELEGRAM_ONBOARDING_URL`` (upstream's override) brings the
QR flow back in the CLI and the dashboard API, since nothing then goes to Nous.

Installed from module ends in ``hermes_cli/{telegram_managed_bot,gateway_setup_wizard,setup_platforms,
web_server_messaging}.py`` (vixi/UPSTREAM-EDITS.md). The desktop and web dashboard hide their QR panels on the
same switch.
"""

from __future__ import annotations

import os
from functools import wraps
from typing import Any, Callable

from vixi.backend.switches import nous_service_on

ONBOARDING_URL_ENV = "TELEGRAM_ONBOARDING_URL"

QR_SETUP_UNAVAILABLE = (
    "Telegram QR setup is not available in Vixi: it runs through Nous's setup service, which creates the bot "
    "and passes its token back through Nous. Create the bot with @BotFather in Telegram and paste its token."
)


def qr_setup_available() -> bool:
    """True when the QR flow may run: the switch is on, or the user named their own pairing service."""
    return nous_service_on("nousTelegramSetup") or bool((os.environ.get(ONBOARDING_URL_ENV) or "").strip())


def auto_setup_guarded(auto_setup: Callable[..., Any]) -> Callable[..., Any]:
    """Wrap ``auto_setup_telegram_bot_result``: without a usable service, say so and return None (manual setup)."""

    @wraps(auto_setup)
    def wrapper(api_url: str | None = None, *args: Any, **kwargs: Any) -> Any:
        if not api_url and not qr_setup_available():
            print(f"\n  {QR_SETUP_UNAVAILABLE}")
            return None
        return auto_setup(api_url, *args, **kwargs)

    return wrapper


def wizard_offer_guarded(telegram_auto_setup: Callable[[str], tuple[bool, object]]) -> Callable[[str], tuple[bool, object]]:
    """Wrap the gateway wizard's ``_telegram_auto_setup``: no "[1] Automatic / [2] Manual" menu, straight to manual."""

    @wraps(telegram_auto_setup)
    def wrapper(token_var: str) -> tuple[bool, object]:
        if not qr_setup_available():
            return False, None
        return telegram_auto_setup(token_var)

    return wrapper


def token_prompt_guarded(obtain_token: Callable[[], Any], prompt_token: Callable[[], Any]) -> Callable[[], Any]:
    """Wrap ``hermes setup``'s ``_obtain_telegram_token``: without the QR flow, prompt for the BotFather token."""

    @wraps(obtain_token)
    def wrapper() -> Any:
        if not qr_setup_available():
            return prompt_token(), None
        return obtain_token()

    return wrapper


def onboarding_request_guarded(request_sync: Callable[..., dict]) -> Callable[..., dict]:
    """Wrap the dashboard API's ``_telegram_onboarding_request_sync``: refuse (404) before anything is sent."""

    @wraps(request_sync)
    def wrapper(*args: Any, **kwargs: Any) -> dict:
        if not qr_setup_available():
            from fastapi import HTTPException

            raise HTTPException(status_code=404, detail=QR_SETUP_UNAVAILABLE)
        return request_sync(*args, **kwargs)

    return wrapper
