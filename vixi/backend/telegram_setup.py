"""Telegram "Create with QR" in Vixi: upstream's flow, served by Vixi's pairing service.

Upstream's automatic Telegram setup goes through a pairing service (Nous's ``setup.hermes-agent.nousresearch.com``):
it creates the bot under a manager bot and returns the new bot's token, bot name and the owner's Telegram user id
to the client. With ``nousTelegramSetup`` set to ``"vixi"`` (``vixi/backend/switches.py``) the same client talks
to Vixi's own service instead (``/v1/telegram/pairings`` on the Vixi API host, vixi/cloud/accounts
``src/lib/telegram-pairing.ts``), which hands the token only to the install that started the pairing and never
stores it. ``TELEGRAM_ONBOARDING_URL`` (upstream's override) still wins. With the switch ``False`` every surface
uses upstream's other path, a BotFather token the user pastes; ``True`` is upstream's Nous service.

Installed from module ends in ``hermes_cli/{telegram_managed_bot,gateway_setup_wizard,setup_platforms,
web_server_messaging}.py`` (vixi/UPSTREAM-EDITS.md). The desktop and web dashboard show their QR panels on the
same switch.
"""

from __future__ import annotations

import os
from functools import wraps
from typing import Any, Callable

from vixi.backend import vixi_api
from vixi.backend.switches import nous_service_on, vixi_service_on

ONBOARDING_URL_ENV = "TELEGRAM_ONBOARDING_URL"

QR_SETUP_UNAVAILABLE = (
    "Telegram QR setup is not available in this build. Create the bot with @BotFather in Telegram and paste its token."
)


def _override() -> str:
    return (os.environ.get(ONBOARDING_URL_ENV) or "").strip()


def qr_setup_available() -> bool:
    """True when the QR flow may run: a pairing service is switched on, or the user named their own."""
    return nous_service_on("nousTelegramSetup") or vixi_service_on("nousTelegramSetup") or bool(_override())


def with_vixi_service(resolve: Callable[..., str]) -> Callable[..., str]:
    """Wrap ``telegram_managed_bot._api_url``: no explicit URL and no override → Vixi's pairing service."""

    @wraps(resolve)
    def wrapper(api_url: str | None = None) -> str:
        if api_url or _override() or not vixi_service_on("nousTelegramSetup"):
            return resolve(api_url)
        return vixi_api.api_url()

    return wrapper


def dashboard_base_url(base_url: Callable[[], str]) -> Callable[[], str]:
    """Wrap the dashboard API's ``_telegram_onboarding_base_url`` the same way."""

    @wraps(base_url)
    def wrapper() -> str:
        if _override() or not vixi_service_on("nousTelegramSetup"):
            return base_url()
        return vixi_api.api_url()

    return wrapper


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
