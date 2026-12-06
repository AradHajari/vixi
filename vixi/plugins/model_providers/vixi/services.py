"""Vixi hosts for the Python side: the counterpart of ``vixi/desktop/services.ts``.

Production values come from ``vixi/CONTRACT.md``. ``VIXI_ACCOUNT_URL`` and ``VIXI_MODELS_URL`` point a
dev or staging install elsewhere (``VIXI_OIDC_CLIENT_ID`` too, for a staging client). Read on every call,
not at import, so a changed ``.env`` applies after ``reload.env`` without a restart.

``vixi/desktop/services.test.mjs`` checks the production hosts here equal the TypeScript module's.
"""

from __future__ import annotations

import os
from urllib.parse import urlparse

PROVIDER_ID = "vixi"
DISPLAY_NAME = "Vixi"

ACCOUNT_URL = "https://app.tavix.dev"
MODELS_URL = "https://models.tavix.dev"
SITE_URL = "https://tavix.dev"
AGENTS_DOMAIN = "agents.tavix.dev"

# Public OIDC client of the desktop app (vixi/CONTRACT.md "Vixi API", /api/me/model-access).
OIDC_CLIENT_ID = "vixi-desktop"
OIDC_SCOPES = ("openid", "profile", "email", "offline_access")

DEFAULT_MODEL = "claude-sonnet-5-5"
FAST_MODEL = "claude-haiku-5-5"

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost"})


def _env_url(name: str, default: str) -> str:
    value = (os.environ.get(name) or "").strip().rstrip("/")
    return value or default


def account_url() -> str:
    """The accounts service: OIDC issuer and Vixi API (``VIXI_ACCOUNT_URL`` overrides)."""
    return _env_url("VIXI_ACCOUNT_URL", ACCOUNT_URL)


def models_url() -> str:
    """The public model proxy origin, without ``/v1`` (``VIXI_MODELS_URL`` overrides)."""
    return _env_url("VIXI_MODELS_URL", MODELS_URL)


def models_base_url() -> str:
    """The OpenAI-compatible base URL the agent sends chat requests to."""
    base = models_url()
    return base if base.endswith("/v1") else f"{base}/v1"


def oidc_client_id() -> str:
    return (os.environ.get("VIXI_OIDC_CLIENT_ID") or "").strip() or OIDC_CLIENT_ID


def links(account: str | None = None) -> dict[str, str]:
    """The account pages the desktop opens, on the configured accounts host."""
    base = account or account_url()
    return {
        "account": f"{base}/account",
        "billing": f"{base}/billing",
        "cloud": f"{base}/agent",
        "sign_up": f"{base}/sign-up",
    }


def is_secure_url(url: str) -> bool:
    """HTTPS, or plain HTTP to this machine (a local accounts service in development)."""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    return parsed.scheme == "https" or (parsed.scheme == "http" and (host in _LOOPBACK_HOSTS or host.endswith(".localhost")))
