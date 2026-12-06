"""App connections ("hosted connectors") against Vixi's broker instead of Nous's.

Upstream's connector client (``tools/connectors``) talks to two Nous services: the connector gateway
(``/v1/connectors/*``: list, connect, search, schemas, execute, account status) and the portal
(``/api/v1/connectors/*``: catalog, tools, accounts, rules). Vixi's accounts service serves both
route families on one origin (``vixi/cloud/accounts/src/lib/connectors``), with the same wire
shapes, so the client, the ``manage_connections`` tool and the desktop Connectors page run
unchanged. This module only says where to send them and with which credential:

- **origin**: ``VIXI_API_URL`` on a cloud agent (it has ``VIXI_INSTANCE_TOKEN``), else the Vixi
  account host (``services.account_url()``, ``VIXI_ACCOUNT_URL`` overrides).
- **bearer**: the cloud agent's instance token, else the desktop's Vixi sign-in (the ``vixi``
  provider's OIDC grant, refreshed when due). Never a Nous token, and the Vixi credential is never
  sent to a Nous origin.
- **availability**: the tool and page are on when ``tools.connectors`` is enabled and a Vixi
  credential is present (no network: it feeds the tool's ``check_fn``). There is no guest identity.

Vixi mode is the ``nousConnectors`` switch off (``vixi/backend/switches.py``): Nous's hosted
connectors are off, and Vixi's broker serves the same surface. Upstream's tests turn every switch
on (``tests/conftest.py`` ``_upstream_nous_defaults``), so they see upstream's behaviour untouched.

Installed from the end of ``tools/managed_gateway_auth.py``, ``tools/connectors/gateway/config.py``
and ``tools/connectors/portal/client.py``; ``tui_gateway`` asks ``connector_token`` instead of
``read_nous_access_token`` (``vixi/UPSTREAM-EDITS.md``).
"""

from __future__ import annotations

import logging
import os
from functools import wraps
from importlib import import_module
from types import ModuleType
from typing import Any, Callable, Optional
from urllib.parse import urlsplit

from vixi.backend.switches import nous_service_on

logger = logging.getLogger(__name__)

ENV_API_URL = "VIXI_API_URL"
ENV_INSTANCE_TOKEN = "VIXI_INSTANCE_TOKEN"


def vixi_mode() -> bool:
    """True when connectors run against Vixi's broker (Nous's hosted connectors are switched off)."""
    return not nous_service_on("nousConnectors")


# ── where and as whom ─────────────────────────────────────────────────────────────────────────────


def _provider_module(name: str) -> ModuleType:
    """A module of the vixi model provider plugin (``account`` or ``services``), by its real package."""
    import providers

    package = type(providers.get_provider_profile("vixi")).__module__
    return import_module(f"{package}.{name}")


def _cloud() -> Optional[tuple[str, str]]:
    """``(api_url, instance_token)`` on a cloud agent, else None."""
    url = (os.environ.get(ENV_API_URL) or "").strip().rstrip("/")
    token = (os.environ.get(ENV_INSTANCE_TOKEN) or "").strip()
    return (url, token) if url and token else None


def _secure(url: str) -> bool:
    """HTTPS, or plain HTTP to this machine (a local accounts service in development)."""
    parts = urlsplit(url)
    if parts.scheme == "https" and parts.hostname:
        return True
    return parts.scheme == "http" and (parts.hostname or "") in {"127.0.0.1", "::1", "localhost"}


def origin() -> str:
    """The broker origin, or "" when none is usable (never an insecure remote URL: a bearer goes there)."""
    try:
        cloud = _cloud()
        url = cloud[0] if cloud else str(_provider_module("services").account_url())
    except Exception:
        logger.debug("vixi connectors: no broker origin", exc_info=True)
        return ""
    if not _secure(url):
        logger.warning("vixi connectors: refusing insecure broker URL %s", url)
        return ""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def has_credential() -> bool:
    """A Vixi credential is present. Reads the environment and auth.json only: no network, no refresh."""
    if _cloud():
        return True
    try:
        return _provider_module("account").load_state() is not None
    except Exception:
        logger.debug("vixi connectors: account state unreadable", exc_info=True)
        return False


def bearer() -> Optional[str]:
    """The credential for the broker, or None when signed out. May refresh the desktop's sign-in."""
    cloud = _cloud()
    if cloud:
        return cloud[1]
    try:
        account = _provider_module("account")
    except Exception:
        logger.debug("vixi connectors: provider plugin unavailable", exc_info=True)
        return None
    try:
        token = account.access_token()
    except account.VixiAccountError as exc:
        logger.debug("vixi connectors: no Vixi sign-in (%s)", exc)
        return None
    except Exception:
        logger.debug("vixi connectors: Vixi token read failed", exc_info=True)
        return None
    return token if isinstance(token, str) and token.strip() else None


def _same_origin(url: object, expected: str) -> bool:
    if not isinstance(url, str) or not url.strip() or not expected:
        return False
    try:
        a, b = urlsplit(url.strip()), urlsplit(expected)
    except ValueError:
        return False
    return (a.scheme, a.netloc) == (b.scheme, b.netloc)


def connector_token() -> Optional[str]:
    """What ``tui_gateway`` asks before reading connector state: "is there a credential to read with?".

    Nous mode reads the Nous token as upstream does (looked up at call time, so tests that patch
    ``tools.managed_tool_gateway.read_nous_access_token`` keep working)."""
    if vixi_mode():
        return bearer()
    from tools import managed_tool_gateway

    return managed_tool_gateway.read_nous_access_token()


# ── hooks into upstream modules ───────────────────────────────────────────────────────────────────


def gateway_auth_hooks(
    connector_gateway_origin: Callable[[], str],
    is_managed_nous_gateway_url: Callable[..., bool],
    managed_gateway_auth_headers: Callable[..., dict],
) -> tuple[Callable[[], str], Callable[..., bool], Callable[..., dict]]:
    """Wrap ``tools/managed_gateway_auth.py``: in Vixi mode the connector origin is the broker, the
    broker counts as first-party (file uploads and bearer gating), and only it gets the Vixi bearer."""

    @wraps(connector_gateway_origin)
    def vixi_connector_gateway_origin() -> str:
        return origin() if vixi_mode() else connector_gateway_origin()

    @wraps(is_managed_nous_gateway_url)
    def vixi_is_managed(url: object, gateway_builder: Any = None) -> bool:
        if gateway_builder is None and vixi_mode() and _same_origin(url, origin()):
            return True
        return is_managed_nous_gateway_url(url, gateway_builder)

    @wraps(managed_gateway_auth_headers)
    def vixi_auth_headers(url: object, gateway_builder: Any = None, token_reader: Any = None) -> dict:
        if gateway_builder is None and token_reader is None and vixi_mode() and _same_origin(url, origin()):
            token = bearer()
            if not token:
                return {}
            from tools.managed_gateway_identity import user_agent

            return {"Authorization": f"Bearer {token}", "User-Agent": user_agent()}
        return managed_gateway_auth_headers(url, gateway_builder, token_reader)

    return vixi_connector_gateway_origin, vixi_is_managed, vixi_auth_headers


def gateway_config_hooks(
    connectors_available: Callable[..., bool],
    guest_identity_pending: Callable[[], bool],
    ensure_guest_identity: Callable[[], Optional[str]],
    load_config: Callable[[], Any],
) -> tuple[Callable[..., bool], Callable[[], bool], Callable[[], Optional[str]]]:
    """Wrap ``tools/connectors/gateway/config.py``: in Vixi mode connectors are available with a Vixi
    credential (the broker decides the rest), and there is no guest identity to create."""

    @wraps(connectors_available)
    def vixi_connectors_available(config_loader: Any = None, entitlement_check: Any = None) -> bool:
        if entitlement_check is not None or not vixi_mode():
            return connectors_available(config_loader, entitlement_check)
        try:
            return bool((config_loader or load_config)().enabled) and has_credential()
        except Exception as exc:  # health: allow BLE001 -- the tool's check_fn, as upstream's connectors_available: it fails closed so no availability error reaches the model
            logger.debug("Connector availability check failed: %s", exc)
            return False

    @wraps(guest_identity_pending)
    def vixi_guest_identity_pending() -> bool:
        return False if vixi_mode() else guest_identity_pending()

    @wraps(ensure_guest_identity)
    def vixi_ensure_guest_identity() -> Optional[str]:
        return None if vixi_mode() else ensure_guest_identity()

    return vixi_connectors_available, vixi_guest_identity_pending, vixi_ensure_guest_identity


def portal_hooks(
    resolve_nous_portal_base_url: Callable[[], str],
    read_nous_access_token: Callable[[], Optional[str]],
) -> tuple[Callable[[], str], Callable[[], Optional[str]]]:
    """Wrap the two names ``tools/connectors/portal/client.py`` resolves its origin and bearer with."""

    @wraps(resolve_nous_portal_base_url)
    def vixi_portal_base_url() -> str:
        return origin() if vixi_mode() else resolve_nous_portal_base_url()

    @wraps(read_nous_access_token)
    def vixi_portal_token() -> Optional[str]:
        return bearer() if vixi_mode() else read_nous_access_token()

    return vixi_portal_base_url, vixi_portal_token
