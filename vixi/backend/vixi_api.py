"""Where this install reaches the Vixi API, and as whom: for the Vixi-served surfaces in ``switches.py``.

A Vixi Cloud agent has ``VIXI_API_URL`` and its ``VIXI_INSTANCE_TOKEN`` in its environment (set by the
provisioner, vixi/CONTRACT.md). Any other install (desktop, CLI) uses the accounts host of the ``vixi``
model provider (``VIXI_ACCOUNT_URL`` overrides it for dev and staging) and the person's Vixi sign-in.
Read on every call: a profile switch or a sign-in applies at once.
"""

from __future__ import annotations

import os
import sys
from importlib import import_module
from types import ModuleType

DEFAULT_ACCOUNT_URL = "https://app.tavix.dev"


class NotSignedIn(Exception):
    """No credential for the Vixi API: not a cloud agent and not signed in to a Vixi account."""


def _plugin(name: str) -> ModuleType:
    # The provider plugin is loaded as ``plugins.model_providers.vixi``; use that copy when it is there.
    loaded = sys.modules.get(f"plugins.model_providers.vixi.{name}")
    return loaded or import_module(f"vixi.plugins.model_providers.vixi.{name}")


def _cloud_agent() -> tuple[str, str] | None:
    url = (os.environ.get("VIXI_API_URL") or "").strip().rstrip("/")
    token = (os.environ.get("VIXI_INSTANCE_TOKEN") or "").strip()
    return (url, token) if url and token else None


def api_url() -> str:
    """The Vixi API origin for this install."""
    agent = _cloud_agent()
    if agent:
        return agent[0]
    try:
        return _plugin("services").account_url()
    except ImportError:
        return (os.environ.get("VIXI_ACCOUNT_URL") or "").strip().rstrip("/") or DEFAULT_ACCOUNT_URL


def bearer() -> str:
    """A bearer credential for the Vixi API: the instance token, else the Vixi sign-in's access token."""
    agent = _cloud_agent()
    if agent:
        return agent[1]
    account = _plugin("account")
    try:
        return account.access_token()
    except account.VixiAccountError as exc:
        raise NotSignedIn("Sign in to your Vixi account first: Settings → Providers, or run `vixi auth add vixi`.") from exc
