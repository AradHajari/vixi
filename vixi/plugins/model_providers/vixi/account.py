"""The Vixi account behind the ``vixi`` provider: OIDC sign-in, the Vixi API client and model access.

What is stored, in the profile's auth store under ``providers.vixi`` (the store upstream's own OAuth
providers use, so ``hermes auth``, profiles and the store's lock and atomic writes all apply):

- the OIDC grant (``access_token``, ``refresh_token``, ``expires_at_ms``) that calls the Vixi API;
- the model access ``POST /api/me/model-access`` returned (``api_key``, ``base_url``, ``models``,
  ``plan``, ``allowance``): the LiteLLM virtual key the agent sends chat requests with;
- ``GET /api/me`` (``user``) for the account card.

No token or key is ever logged. Every network call has a timeout, and only HTTPS (or plain HTTP to this
machine, for a local accounts service) is accepted.
"""

from __future__ import annotations

import json
import logging
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from importlib import import_module
from typing import Any, Mapping, Optional
from urllib.parse import urlparse

# By full name: ``from . import x`` would also import the top-level ``plugins`` package, which a safe
# worker must not read (tests/tools/test_safe_worker_tools.py).
services = import_module(f"{__package__}.services")

logger = logging.getLogger(__name__)

SOURCE = "vixi_account"
SOURCE_LABEL = "Vixi account"
_TIMEOUT_S = 15.0
_DISCOVERY_TTL_S = 600.0
_REFRESH_SKEW_MS = 60_000
_AGENT_STATUSES = frozenset({"running", "sleeping", "provisioning", "none"})
_MODEL_TIERS = frozenset({"default", "fast", "pro", "premium"})


class VixiAccountError(Exception):
    """A Vixi API or sign-in failure with a stable ``code`` the desktop maps to copy."""

    def __init__(self, message: str, *, code: str, status: Optional[int] = None,
                 retry_after: Optional[int] = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.retry_after = retry_after


class SignedOut(VixiAccountError):
    """No usable Vixi sign-in: never signed in, signed out, or the grant was revoked."""

    def __init__(self, message: str = "Sign in to your Vixi account.") -> None:
        super().__init__(message, code="signed_out", status=401)


# ── HTTP ──────────────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Response:
    status: int
    body: Any
    headers: Mapping[str, str]


def _require_secure(url: str) -> None:
    if not services.is_secure_url(url):
        raise VixiAccountError(f"Refusing a non-HTTPS Vixi endpoint: {urlparse(url).netloc}", code="insecure_endpoint")


def _request(method: str, url: str, *, token: Optional[str] = None, form: Optional[Mapping[str, str]] = None,
             json_body: Any = None, timeout: float = _TIMEOUT_S) -> Response:
    """One JSON request. HTTP errors come back as a ``Response`` (the caller decides); a network failure
    raises ``VixiAccountError(code="unreachable")``. Redirects never carry the bearer to another origin."""
    from urllib.parse import urlencode

    from hermes_cli.urllib_security import open_credentialed_url

    _require_secure(url)
    data = None
    headers = {"Accept": "application/json", "User-Agent": "vixi-desktop"}
    if form is not None:
        data = urlencode(dict(form)).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif json_body is not None:
        data = json.dumps(json_body, ensure_ascii=False, separators=(",", ":")).encode()
        headers["Content-Type"] = "application/json"
    elif method in ("POST", "PUT", "PATCH"):
        data = b"{}"
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with open_credentialed_url(req, timeout=timeout) as resp:
            raw = resp.read()
            return Response(resp.status, _json(raw), dict(resp.headers.items()))
    except urllib.error.HTTPError as exc:
        raw = exc.read() if exc.fp is not None else b""
        return Response(exc.code, _json(raw), dict(exc.headers.items()) if exc.headers else {})
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise VixiAccountError(f"Could not reach Vixi ({urlparse(url).netloc}).", code="unreachable") from exc


def _json(raw: bytes) -> Any:
    if not raw:
        return None
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None


def _retry_after(headers: Mapping[str, str]) -> Optional[int]:
    for key, value in headers.items():
        if key.lower() == "retry-after":
            try:
                return max(1, int(str(value).strip()))
            except ValueError:
                return None
    return None


def _api_error(resp: Response, what: str) -> VixiAccountError:
    body = resp.body if isinstance(resp.body, dict) else {}
    message = str(body.get("message") or body.get("error_description") or body.get("error") or "").strip()
    code = str(body.get("code") or body.get("error") or f"http_{resp.status}")
    if resp.status in (401, 403) and code in ("http_401", "invalid_token"):
        return SignedOut()
    return VixiAccountError(message or f"{what} failed (HTTP {resp.status}).", code=code, status=resp.status,
                            retry_after=_retry_after(resp.headers))


# ── OIDC ──────────────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class OidcEndpoints:
    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    revocation_endpoint: Optional[str] = None


_discovery_lock = threading.Lock()
_discovery_cache: dict[str, tuple[float, OidcEndpoints]] = {}


def _same_site(url: str, account: str) -> bool:
    """An endpoint on the accounts host or one of its subdomains."""
    host, base = (urlparse(url).hostname or "").lower(), (urlparse(account).hostname or "").lower()
    return bool(host) and (host == base or host.endswith(f".{base}"))


def discover(account: Optional[str] = None) -> OidcEndpoints:
    """The issuer's endpoints from ``/.well-known/openid-configuration`` (cached ten minutes)."""
    account = account or services.account_url()
    now = time.monotonic()
    with _discovery_lock:
        cached = _discovery_cache.get(account)
        if cached and now - cached[0] < _DISCOVERY_TTL_S:
            return cached[1]
    resp = _request("GET", f"{account}/.well-known/openid-configuration")
    doc = resp.body if resp.status == 200 and isinstance(resp.body, dict) else None
    if doc is None:
        raise VixiAccountError("Vixi sign-in is unavailable right now. Try again in a moment.",
                               code="oidc_discovery_failed", status=resp.status)
    endpoints = OidcEndpoints(
        issuer=str(doc.get("issuer") or account),
        authorization_endpoint=str(doc.get("authorization_endpoint") or ""),
        token_endpoint=str(doc.get("token_endpoint") or ""),
        revocation_endpoint=str(doc.get("revocation_endpoint") or "") or None,
    )
    for url in (endpoints.authorization_endpoint, endpoints.token_endpoint, endpoints.revocation_endpoint):
        if url is not None and not (_same_site(url, account) and services.is_secure_url(url)):
            raise VixiAccountError("Vixi sign-in returned an endpoint outside the accounts service.",
                                   code="oidc_endpoint_rejected")
    with _discovery_lock:
        _discovery_cache[account] = (now, endpoints)
    return endpoints


def pkce_config(endpoints: OidcEndpoints):
    """The public-client PKCE config for upstream's loopback engine (``auth_oauth_pkce_plugin``)."""
    from hermes_cli.auth_oauth_pkce_plugin import OAuthPKCEConfig

    host = (urlparse(services.account_url()).hostname or "").lower()
    return OAuthPKCEConfig(
        client_id=services.oidc_client_id(),
        authorize_url=endpoints.authorization_endpoint,
        token_url=endpoints.token_endpoint,
        scopes=services.OIDC_SCOPES,
        redirect_path="/callback",
        allowed_hosts=(host,),
        label=services.DISPLAY_NAME,
    )


def _token_grant(fields: Mapping[str, str]) -> dict[str, Any]:
    endpoints = discover()
    resp = _request("POST", endpoints.token_endpoint, form={**fields, "client_id": services.oidc_client_id()})
    body = resp.body if isinstance(resp.body, dict) else {}
    if resp.status >= 400:
        if str(body.get("error") or "") in ("invalid_grant", "invalid_client", "unauthorized_client"):
            raise SignedOut("Your Vixi sign-in expired. Sign in again.")
        raise _api_error(resp, "Vixi token refresh")
    access = str(body.get("access_token") or "").strip()
    if not access:
        raise VixiAccountError("Vixi sign-in returned no access token.", code="oidc_token_invalid")
    try:
        ttl = max(0, int(body.get("expires_in") or 0))
    except (TypeError, ValueError):
        ttl = 0
    return {
        "access_token": access,
        "refresh_token": str(body.get("refresh_token") or fields.get("refresh_token") or "").strip() or None,
        "expires_at_ms": int(time.time() * 1000) + ttl * 1000 if ttl else None,
    }


# ── Stored state ──────────────────────────────────────────────────────────────────────────────────────


def load_state() -> Optional[dict[str, Any]]:
    """This profile's Vixi state, or None. Never touches the network (status reads call it)."""
    from hermes_cli.auth import get_provider_auth_state

    try:
        state = get_provider_auth_state(services.PROVIDER_ID)
    except Exception:  # an unreadable store reads as signed out, never as a crash of the Accounts list
        logger.debug("vixi: auth store unreadable", exc_info=True)
        return None
    return state if isinstance(state, dict) and state.get("access_token") else None


def _write_state(state: Optional[dict[str, Any]]) -> None:
    """Replace (or with None remove) ``providers.vixi`` without changing the active provider."""
    from hermes_cli.auth import _auth_store_lock, _load_auth_store, _save_auth_store, _store_provider_state

    with _auth_store_lock():
        store = _load_auth_store()
        if state is None:
            providers = store.get("providers")
            if isinstance(providers, dict):
                providers.pop(services.PROVIDER_ID, None)
            if store.get("active_provider") == services.PROVIDER_ID:
                store["active_provider"] = None
        else:
            _store_provider_state(store, services.PROVIDER_ID, state, set_active=False)
        _save_auth_store(store)


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _access_valid(state: Mapping[str, Any]) -> bool:
    expires = state.get("expires_at_ms")
    return bool(state.get("access_token")) and (
        not isinstance(expires, (int, float)) or expires - _REFRESH_SKEW_MS > time.time() * 1000)


def access_token() -> str:
    """A valid access token for the Vixi API, refreshing (and persisting) the grant when it is due.

    Refresh tokens may be single-use: the refresh runs under the auth store lock after re-reading the
    store, so a peer that already rotated the grant is adopted instead of spending a revoked token.
    """
    from hermes_cli.auth import _auth_store_lock

    state = load_state()
    if state is None:
        raise SignedOut()
    if _access_valid(state):
        return str(state["access_token"])
    with _auth_store_lock():
        state = load_state()
        if state is None:
            raise SignedOut()
        if _access_valid(state):
            return str(state["access_token"])
        refresh = str(state.get("refresh_token") or "").strip()
        if not refresh:
            raise SignedOut("Your Vixi sign-in expired. Sign in again.")
        grant = _token_grant({"grant_type": "refresh_token", "refresh_token": refresh})
        state = {**state, **grant, "last_refresh": _now_iso()}
        _write_state(state)  # the store lock is re-entrant for this thread
        return str(state["access_token"])


def _authorized(method: str, path: str, what: str, *, json_body: Any = None,
                timeout: float = _TIMEOUT_S) -> Response:
    """Call the Vixi API with the stored grant; one retry after a refresh when the token was rejected."""
    url = f"{services.account_url()}{path}"
    resp = _request(method, url, token=access_token(), json_body=json_body, timeout=timeout)
    if resp.status == 401:
        state = load_state()
        if state is not None and state.get("refresh_token"):
            _write_state({**state, "expires_at_ms": 0})  # force the refresh path
            resp = _request(method, url, token=access_token(), json_body=json_body, timeout=timeout)
    if resp.status == 401:
        raise SignedOut("Your Vixi sign-in expired. Sign in again.")
    return resp


# ── Normalisation ─────────────────────────────────────────────────────────────────────────────────────


def _scalar_dict(value: Any) -> Optional[dict[str, Any]]:
    """A flat dict of JSON scalars (plan allowance and similar display-only data), else None."""
    if not isinstance(value, dict):
        return None
    out = {str(k): v for k, v in value.items() if isinstance(v, (str, int, float, bool)) or v is None}
    return out or None


def normalize_models(raw: Any) -> list[dict[str, str]]:
    models: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in raw if isinstance(raw, list) else []:
        model_id = str(item.get("id") or "").strip() if isinstance(item, dict) else str(item or "").strip()
        if not model_id or model_id in seen:
            continue
        seen.add(model_id)
        label = str(item.get("label") or model_id).strip() if isinstance(item, dict) else model_id
        tier = str(item.get("tier") or "").strip().lower() if isinstance(item, dict) else ""
        models.append({"id": model_id, "label": label or model_id, "tier": tier if tier in _MODEL_TIERS else ""})
    return models


def _plan(value: Any) -> Optional[str]:
    if isinstance(value, dict):
        value = value.get("name") or value.get("id")
    text = str(value or "").strip()
    return text or None


def _model_access(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise VixiAccountError("Vixi returned an unreadable model access response.", code="model_access_invalid")
    api_key = str(body.get("apiKey") or "").strip()
    base_url = str(body.get("baseUrl") or "").strip().rstrip("/") or services.models_base_url()
    if not api_key:
        raise VixiAccountError("Your Vixi plan does not include model access.", code="no_model_access")
    _require_secure(base_url)
    return {
        "api_key": api_key,
        "base_url": base_url,
        "models": normalize_models(body.get("models")),
        "default_model": str(body.get("defaultModel") or "").strip() or None,
        "plan": _plan(body.get("plan")),
        "allowance": _scalar_dict(body.get("allowance")),
    }


def _user(body: Any) -> Optional[dict[str, Any]]:
    if not isinstance(body, dict):
        return None
    user = {key: str(body.get(key) or "").strip() or None for key in ("id", "email", "name", "createdAt")}
    user["plan"] = _plan(body.get("plan"))
    return user if user.get("id") or user.get("email") else None


# ── Account operations ────────────────────────────────────────────────────────────────────────────────


def complete_sign_in(tokens: Mapping[str, Any]) -> dict[str, Any]:
    """``PKCEStartResult.on_complete``: fetch model access and the profile with the new grant, save both.

    Model access is required (it is what the provider is for); ``/api/me`` is best effort.
    """
    access = str(tokens.get("access_token") or "").strip()
    if not access:
        raise VixiAccountError("Vixi sign-in returned no access token.", code="oidc_token_invalid")
    account = services.account_url()
    resp = _request("POST", f"{account}/api/me/model-access", token=access)
    if resp.status >= 400:
        raise _api_error(resp, "Vixi model access")
    model_access = _model_access(resp.body)
    user = None
    try:
        me = _request("GET", f"{account}/api/me", token=access)
        user = _user(me.body) if me.status == 200 else None
    except VixiAccountError:
        logger.debug("vixi: /api/me unavailable at sign-in")
    state = {
        "auth_type": "oauth_pkce",
        "client_id": services.oidc_client_id(),
        "account_url": account,
        "access_token": access,
        "refresh_token": str(tokens.get("refresh_token") or "").strip() or None,
        "expires_at_ms": tokens.get("expires_at_ms"),
        "last_refresh": _now_iso(),
        **model_access,
        "user": user,
        "updated_at": _now_iso(),
    }
    _write_state(state)
    try:  # phone approvals are on by default for a signed-in account that never chose
        import_module(f"{__package__}.phone_approvals").apply_default()
    except Exception:
        logger.debug("vixi: phone approvals default not applied", exc_info=True)
    email = (user or {}).get("email")
    return {"account_email": email} if email else {}


def refresh_account() -> dict[str, Any]:
    """Re-read model access (plan, allowance, models; the key is unchanged until rotated) and the profile."""
    resp = _authorized("POST", "/api/me/model-access", "Vixi model access")
    if resp.status >= 400:
        raise _api_error(resp, "Vixi model access")
    model_access = _model_access(resp.body)
    me = _authorized("GET", "/api/me", "Vixi account")
    state = load_state() or {}
    user = _user(me.body) if me.status == 200 else state.get("user")
    state = {**state, **model_access, "user": user, "updated_at": _now_iso()}
    _write_state(state)
    return state


def rotate_key() -> dict[str, Any]:
    """Revoke the model key and store the new one (``POST /api/me/model-access/rotate``)."""
    resp = _authorized("POST", "/api/me/model-access/rotate", "Vixi key rotation")
    if resp.status >= 400:
        raise _api_error(resp, "Vixi key rotation")
    state = {**(load_state() or {}), **_model_access(resp.body), "updated_at": _now_iso()}
    _write_state(state)
    return state


def get_agent() -> dict[str, Any]:
    """The user's cloud agent: ``{url, status, plan}`` (``GET /api/me/agent``)."""
    resp = _authorized("GET", "/api/me/agent", "Vixi Cloud")
    if resp.status >= 400:
        raise _api_error(resp, "Vixi Cloud")
    return _agent(resp.body)


def wake_agent() -> dict[str, Any]:
    """Wake a sleeping agent. Ready → the agent; still waking (202) → ``status: provisioning`` + retry."""
    resp = _authorized("POST", "/api/me/agent/wake", "Waking your Vixi agent")
    if resp.status == 202:
        return {"url": None, "status": "provisioning", "plan": None, "retry_after": _retry_after(resp.headers) or 5}
    if resp.status >= 400:
        raise _api_error(resp, "Waking your Vixi agent")
    if isinstance(resp.body, dict) and resp.body.get("url"):
        return _agent(resp.body)
    return get_agent()


def _agent(body: Any) -> dict[str, Any]:
    body = body if isinstance(body, dict) else {}
    status = str(body.get("status") or "none").strip().lower()
    if status not in _AGENT_STATUSES:
        status = "none"
    url = str(body.get("url") or "").strip().rstrip("/") or None
    if url is not None:
        host = (urlparse(url).hostname or "").lower()
        local_dev = host.endswith(".localhost")
        if not (services.is_secure_url(url) and (host.endswith(f".{services.AGENTS_DOMAIN}") or local_dev)):
            raise VixiAccountError("Vixi returned an agent address outside Vixi Cloud.", code="agent_url_rejected")
    if status == "none":
        url = None
    return {"url": url, "status": status, "plan": _plan(body.get("plan"))}


def sign_out(*, revoke: bool) -> dict[str, Any]:
    """Remove this profile's Vixi sign-in and model key; with ``revoke`` also revoke the OIDC grant.

    The model key itself stays valid: it is the account's, shared by the user's other devices.
    """
    state = load_state()
    if state is None:
        return {"removed_subs": [], "removed_pool_entries": 0, "revoked": False}
    revoked, revoke_error = False, None
    token = str(state.get("refresh_token") or state.get("access_token") or "")
    if revoke and token:
        try:
            endpoint = discover().revocation_endpoint
            if endpoint:
                resp = _request("POST", endpoint, form={"token": token, "client_id": services.oidc_client_id()})
                revoked = resp.status < 400
                revoke_error = None if revoked else f"HTTP {resp.status}"
        except VixiAccountError as exc:
            revoke_error = str(exc)
    _write_state(None)
    removed_pool = _clear_pool()
    sub = ((state.get("user") or {}).get("id")) or SOURCE
    return {"removed_subs": [sub], "removed_pool_entries": removed_pool, "revoked": revoked,
            "revoke_error": revoke_error, "mode": "disconnect" if revoke else "sign_out"}


def _clear_pool() -> int:
    """Drop pool rows seeded from the account (an ``env:`` key the user set themselves stays)."""
    try:
        from hermes_cli.auth import read_credential_pool, write_credential_pool
    except ImportError:
        return 0
    rows = [row for row in read_credential_pool(services.PROVIDER_ID) or [] if isinstance(row, dict)]
    ours = {str(row.get("id")) for row in rows if row.get("source") == SOURCE and row.get("id")}
    if ours:
        write_credential_pool(services.PROVIDER_ID, [r for r in rows if str(r.get("id")) not in ours],
                              removed_ids=ours)
    return len(ours)


# ── Read-only views ───────────────────────────────────────────────────────────────────────────────────


def _key_preview(api_key: Any) -> Optional[str]:
    key = str(api_key or "")
    return f"…{key[-4:]}" if len(key) >= 8 else None


def account_status() -> dict[str, Any]:
    """``ProviderProfile.account_status``: the Accounts card status. Network-free."""
    state = load_state()
    if state is None or not state.get("api_key"):
        return {"logged_in": False}
    user = state.get("user") or {}
    return {
        "logged_in": True,
        "source": SOURCE,
        "source_label": user.get("email") or SOURCE_LABEL,
        "account_email": user.get("email"),
        "account_name": user.get("name"),
        "plan": state.get("plan") or user.get("plan"),
        "token_preview": _key_preview(state.get("api_key")),
        "has_refresh_token": bool(state.get("refresh_token")),
    }


def summary() -> dict[str, Any]:
    """What the desktop's Vixi Account page shows. No secret leaves: the key is a four-character preview."""
    state = load_state()
    account = services.account_url()
    base = {"provider": services.PROVIDER_ID, "account_url": account, "links": services.links(account)}
    if state is None or not state.get("api_key"):
        return {**base, "signed_in": False}
    user = state.get("user") or {}
    return {
        **base,
        "signed_in": True,
        "user": {"id": user.get("id"), "email": user.get("email"), "name": user.get("name")},
        "plan": state.get("plan") or user.get("plan"),
        "allowance": state.get("allowance"),
        "models": state.get("models") or [],
        "base_url": state.get("base_url"),
        "key_preview": _key_preview(state.get("api_key")),
        "updated_at": state.get("updated_at"),
    }
