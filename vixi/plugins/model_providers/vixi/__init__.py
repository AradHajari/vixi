"""Vixi: the user's Vixi account as a model provider.

Sign-in is an OIDC authorization-code + PKCE flow against the Vixi accounts service (public client
``vixi-desktop``, loopback redirect on 127.0.0.1), driven by upstream's in-app PKCE engine. On completion
the account's model access (``POST /api/me/model-access``) is stored: a LiteLLM virtual key and the
public, OpenAI-compatible proxy URL. Chat then runs as an ordinary API-key provider on that key.

A key set by hand (``VIXI_API_KEY``, optionally ``VIXI_BASE_URL``) works too, without an account.

Discovered beside upstream's bundled providers (``providers/__init__.py``, listed in
``vixi/UPSTREAM-EDITS.md``). The desktop's account page and Vixi Cloud talk to ``routes.py``.
"""

from __future__ import annotations

import logging
from importlib import import_module
from typing import Any, Mapping

from providers import register_provider
from providers.base import ProviderProfile

# By full name, like account.py: ``from . import x`` would also import the top-level ``plugins``
# package, which a safe worker must not read.
account = import_module(f"{__package__}.account")
services = import_module(f"{__package__}.services")

logger = logging.getLogger(__name__)

_FALLBACK_MODELS = (services.DEFAULT_MODEL, services.FAST_MODEL)


class VixiProfile(ProviderProfile):
    """The Vixi provider: account-backed key resolution plus the sign-in and account hooks."""

    # ── Credentials ───────────────────────────────────────────────────────────────────────────────────

    def resolve_api_key_secret(self) -> tuple[str, str] | None:
        """The signed-in account's key; None hands over to the generic ladder (``VIXI_API_KEY``)."""
        state = account.load_state()
        key = str((state or {}).get("api_key") or "").strip()
        return (key, account.SOURCE) if key else None

    def runtime_base_url(self, *, api_key: str, default: str, env_url: str) -> str | None:
        """The proxy URL that came with the account key; a hand-set key uses ``VIXI_BASE_URL``/default."""
        state = account.load_state() or {}
        if api_key and api_key == state.get("api_key") and state.get("base_url"):
            return str(state["base_url"])
        return env_url or services.models_base_url()

    def seed_pool_credentials(self, *, suppressed_sources: frozenset[str],
                              explicitly_configured: bool) -> list[dict] | None:
        """Pool rows: the account key, and a hand-set ``VIXI_API_KEY`` (this override replaces generic
        env seeding, so it seeds that row itself)."""
        rows: list[dict] = []
        state = account.load_state() or {}
        if state.get("api_key") and account.SOURCE not in suppressed_sources:
            label = (state.get("user") or {}).get("email") or account.SOURCE_LABEL
            rows.append({"source": account.SOURCE, "access_token": state["api_key"],
                         "base_url": state.get("base_url") or services.models_base_url(), "label": label})
        from hermes_cli.config import get_env_value_prefer_dotenv

        env_key = (get_env_value_prefer_dotenv("VIXI_API_KEY") or "").strip()
        if env_key and "env:VIXI_API_KEY" not in suppressed_sources:
            env_url = (get_env_value_prefer_dotenv("VIXI_BASE_URL") or "").strip()
            rows.append({"source": "env:VIXI_API_KEY", "access_token": env_key,
                         "base_url": env_url or services.models_base_url(), "label": "VIXI_API_KEY"})
        return rows

    def refresh_runtime_credentials(self, *, reason: str) -> tuple[str, str | None] | None:
        """A rejected key: re-read model access, which returns the account's current key (it may have
        been rotated from another device)."""
        if account.load_state() is None:
            return None
        try:
            state = account.refresh_account()
        except account.VixiAccountError as exc:
            logger.info("vixi: model access refresh after %s failed: %s", reason, exc.code)
            return None
        return str(state["api_key"]), str(state.get("base_url") or "") or None

    def credential_refresh_notice(self, *, reason: str) -> str:
        return "Refreshed your Vixi model access."

    def missing_credentials_hint(self) -> str | None:
        return "Sign in to your Vixi account in Settings → Providers, or run `vixi auth add vixi`."

    # ── Models ────────────────────────────────────────────────────────────────────────────────────────

    def fetch_models(self, *, api_key: str | None = None, base_url: str | None = None,
                     timeout: float = 8.0) -> list[str] | None:
        """The proxy's live list for this key, else the list model access returned, else the fallbacks.

        The account's default model (the plan's, from model access) leads, so first-run setup and every
        "pick a default" surface land on it."""
        state = account.load_state() or {}
        live = super().fetch_models(api_key=api_key or state.get("api_key"),
                                    base_url=base_url or state.get("base_url"), timeout=timeout)
        stored = [m["id"] for m in state.get("models") or [] if isinstance(m, dict) and m.get("id")]
        models = live or stored or list(_FALLBACK_MODELS)
        default = str(state.get("default_model") or "")
        return [default, *(m for m in models if m != default)] if default in models else models

    # ── Desktop API ───────────────────────────────────────────────────────────────────────────────────

    def web_router(self):
        """``/api/vixi/*`` for the desktop's account page and Vixi Cloud (mounted by the web server)."""
        from .routes import build_router

        return build_router()


def _start_pkce_login() -> Mapping[str, Any]:
    """In-app sign-in: discover the issuer, bind the loopback listener, hand core the session.

    ``on_complete`` (core calls it once, inside the session's profile scope) stores model access.
    """
    from hermes_cli.auth_oauth_pkce_plugin import start_pkce_session

    config = account.pkce_config(account.discover())
    session = start_pkce_session(services.PROVIDER_ID, config)
    return {"session": session, "on_complete": account.complete_sign_in}


def _disconnect_account(mode: str = "disconnect", sub: str | None = None) -> Mapping[str, Any]:
    return account.sign_out(revoke=mode == "disconnect")


def _auth_handler(action: str, args: Any) -> bool:
    """``hermes auth add|status|logout|refresh vixi`` in a terminal."""
    if action == "add":
        from hermes_cli.auth_oauth_pkce_plugin import OAuthLoginCancelled, login

        try:
            tokens = login(services.PROVIDER_ID, account.pkce_config(account.discover()),
                           open_browser=not getattr(args, "no_browser", False))
        except OAuthLoginCancelled as exc:
            print(str(exc))
            return True
        email = account.complete_sign_in(tokens).get("account_email")
        print(f"Signed in to Vixi{f' as {email}' if email else ''}.")
        return True
    if action == "status":
        status = account.account_status()
        if status.get("logged_in"):
            print(f"vixi: logged in ({status.get('source_label')}), plan: {status.get('plan') or 'unknown'}")
        else:
            print("vixi: logged out")
        return True
    if action in ("logout", "disconnect"):
        outcome = account.sign_out(revoke=action == "disconnect")
        print("Signed out of Vixi." if outcome["removed_subs"] else "vixi: not signed in")
        return True
    if action == "refresh":
        try:
            account.refresh_account()
        except account.VixiAccountError as exc:
            print(f"vixi: {exc}")
            return True
        print("Refreshed your Vixi model access.")
        return True
    return False


vixi = VixiProfile(
    name=services.PROVIDER_ID,
    display_name=services.DISPLAY_NAME,
    # Same shape as upstream's Nous Portal row, whose slot this is: "Name (what you get)".
    description="Vixi (Sign in with your Vixi account: free plan included, paid plans for more models)",
    picker_after="^",  # first in the provider list (hermes_cli/models_catalog_static.py)
    signup_url=services.links(services.ACCOUNT_URL)["sign_up"],
    env_vars=("VIXI_API_KEY", "VIXI_BASE_URL"),
    base_url=f"{services.MODELS_URL}/v1",
    auth_type="api_key",
    fallback_models=_FALLBACK_MODELS,
    default_aux_model=services.FAST_MODEL,
    hostnames=("models.tavix.dev",),
    supports_vision=True,
    auth_handler=_auth_handler,
    account_card={
        "name": services.DISPLAY_NAME,
        "docs_url": f"{services.SITE_URL}/docs",
        "cli_command": "vixi auth add vixi",
        "subtitle": "Sign in with your Vixi account: free plan included, paid plans for more models",
        "sign_in_label": "Sign in to Vixi",
        "sign_out_label": "Sign out",
        "links": [{"label": "Manage account", "url": services.links(services.ACCOUNT_URL)["account"]}],
    },
    account_status=account.account_status,
    start_pkce_login=_start_pkce_login,
    disconnect_account=_disconnect_account,
)

register_provider(vixi)
