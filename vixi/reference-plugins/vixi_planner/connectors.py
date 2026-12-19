"""Where calendar, task and mail credentials come from.

Every API client in this plugin talks through a :class:`Connection`, obtained from
:class:`Connectors` by *service* name (:data:`SERVICES`). A connection is resolved by walking a
chain of :class:`CredentialSource` objects, first answer wins:

1. :class:`HostedConnectors`: the user's Vixi connectors (one-click OAuth hosted by Vixi). The agent
   asks the Vixi API for a short-lived access token with its instance token
   (``GET {VIXI_API_URL}/api/internal/connectors/{service}/token``, vixi/CONTRACT.md). 404 means "not
   connected", and the next source is asked. Other code can put its own source in front with
   :func:`register_source` (an in-process connector client, a test double).
2. :class:`PluginOAuthSource`: the user's own OAuth client, signed in through Hermes
   (``vixi auth add vixi-planner:google``). Hermes keeps and refreshes the grant; requests go through
   ``credentialed_provider_request`` so this plugin never sees the token.
3. :class:`SecretSource`: credentials the user typed into the plugin settings (CalDAV user and
   password, a Todoist token), read through the active profile's secret scope.

A source returns a :class:`Credential` (what it knows) or ``None`` (nothing for that service). The
credential is turned into a :class:`Connection` that sends requests. Nothing here logs a token.
"""

from __future__ import annotations

import json as _json
import logging
import threading
import time
import urllib.parse
from dataclasses import dataclass, field
from typing import Any, Callable, Mapping, Optional, Protocol

logger = logging.getLogger(__name__)

PLUGIN_KEY = "vixi-planner"

# service -> (kind of API, the plugin oauth id used for a local sign-in, or None)
SERVICES: dict[str, Optional[str]] = {
    "google-calendar": "google",
    "google-tasks": "google",
    "gmail": "google-mail",
    "microsoft-calendar": "microsoft",
    "microsoft-todo": "microsoft",
    "outlook-mail": "microsoft-mail",
    "caldav": None,
    "todoist": None,
}

SERVICE_LABELS = {
    "google-calendar": "Google Calendar", "google-tasks": "Google Tasks", "gmail": "Gmail",
    "microsoft-calendar": "Outlook calendar", "microsoft-todo": "Microsoft To Do", "outlook-mail": "Outlook mail",
    "caldav": "CalDAV", "todoist": "Todoist",
}

# What a local sign-in looks like, for the messages a user reads.
SIGN_IN_HINT = {
    "google": "vixi auth add vixi-planner:google",
    "google-mail": "vixi auth add vixi-planner:google-mail",
    "microsoft": "vixi auth add vixi-planner:microsoft",
    "microsoft-mail": "vixi auth add vixi-planner:microsoft-mail",
}
CLIENT_ID_ENV = {"google": "VIXI_GOOGLE_CLIENT_ID", "google-mail": "VIXI_GOOGLE_CLIENT_ID",
                 "microsoft": "VIXI_MICROSOFT_CLIENT_ID", "microsoft-mail": "VIXI_MICROSOFT_CLIENT_ID"}

HOSTED_TOKEN_PATH = "/api/internal/connectors/{service}/token"
REQUEST_TIMEOUT = 20.0


class ConnectorError(RuntimeError):
    """A request could not be made or failed. ``status`` is the HTTP status when there was one."""

    def __init__(self, message: str, *, status: int = 0, service: str = "") -> None:
        super().__init__(message)
        self.status = status
        self.service = service


class NotConnected(ConnectorError):
    """No source has credentials for the service; the message says how to connect it."""


@dataclass(frozen=True)
class Response:
    status: int
    headers: Mapping[str, str]
    body: bytes

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", "replace")

    def json(self) -> Any:
        return _json.loads(self.body) if self.body else None


@dataclass(frozen=True)
class Credential:
    """What a source knows about one service.

    ``kind``: ``bearer`` (``token``), ``basic`` (``username`` / ``password``), or ``plugin-oauth``
    (``oauth_id``: Hermes attaches the token). ``base_url`` is the server for CalDAV.
    """

    service: str
    kind: str
    source: str
    token: str = field(default="", repr=False)
    username: str = ""
    password: str = field(default="", repr=False)
    oauth_id: str = ""
    base_url: str = ""
    account: str = ""
    expires_at: float = 0.0


class CredentialSource(Protocol):
    name: str

    def credential(self, service: str) -> Optional[Credential]: ...


Transport = Callable[..., Response]


def http_transport(method: str, url: str, *, headers: Mapping[str, str], body: Optional[bytes],
                   timeout: float = REQUEST_TIMEOUT) -> Response:
    """The default transport: one request, no redirects followed (a redirect never carries the token on)."""
    import httpx

    try:
        r = httpx.request(method, url, headers=dict(headers), content=body, timeout=timeout, follow_redirects=False)
    except httpx.HTTPError as exc:
        raise ConnectorError(f"{urllib.parse.urlparse(url).hostname}: {type(exc).__name__}") from None
    return Response(r.status_code, dict(r.headers), r.content)


def _secret(name: str) -> str:
    try:
        from agent.secret_scope import get_secret
        return (get_secret(name) or "").strip()
    except (ImportError, RuntimeError):  # no scope (UnscopedSecretError: tests, a bare script): the environment
        import os
        return (os.environ.get(name) or "").strip()


# ── Connections ────────────────────────────────────────────────────────────────────────────────────

class Connection:
    """Sends requests for one service with one credential."""

    def __init__(self, credential: Credential, transport: Transport) -> None:
        self.credential = credential
        self._transport = transport

    @property
    def service(self) -> str:
        return self.credential.service

    @property
    def source(self) -> str:
        return self.credential.source

    def request(self, method: str, url: str, *, json: Any = None, body: Optional[bytes] = None,
                headers: Optional[Mapping[str, str]] = None, ok: tuple[int, ...] = ()) -> Response:
        hdrs = {"Accept": "application/json", **(headers or {})}
        if json is not None:
            body = _json.dumps(json).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        cred = self.credential
        if cred.kind == "plugin-oauth":
            resp = self._plugin_oauth(method, url, json, hdrs)
        else:
            if cred.kind == "bearer":
                hdrs["Authorization"] = f"Bearer {cred.token}"
            elif cred.kind == "basic":
                import base64
                pair = f"{cred.username}:{cred.password}".encode()
                hdrs["Authorization"] = "Basic " + base64.b64encode(pair).decode("ascii")
            resp = self._transport(method, url, headers=hdrs, body=body)
        if resp.status >= 400 and resp.status not in ok:
            raise ConnectorError(_error_text(resp, cred.service), status=resp.status, service=cred.service)
        return resp

    def json(self, method: str, url: str, **kwargs: Any) -> Any:
        return self.request(method, url, **kwargs).json()

    def _plugin_oauth(self, method: str, url: str, payload: Any, headers: Mapping[str, str]) -> Response:
        from hermes_cli.plugin_provider_requests import ProviderNotSignedIn, credentialed_provider_request

        extra = {k: v for k, v in headers.items() if k.lower() not in ("content-type", "accept")}
        try:
            r = credentialed_provider_request(self.credential.oauth_id, method, url, json=payload,
                                              headers=extra or None, timeout=REQUEST_TIMEOUT)
        except ProviderNotSignedIn as exc:
            raise NotConnected(str(exc), service=self.service) from None
        except PermissionError as exc:
            raise ConnectorError(str(exc), service=self.service) from None
        except Exception as exc:  # AuthError and friends carry no token (Hermes strips them)
            code = getattr(exc, "code", "")
            raise ConnectorError(f"{code + ': ' if code else ''}{exc}", service=self.service) from exc
        return Response(r.status, r.headers, r.body)


def _error_text(resp: Response, service: str) -> str:
    detail = ""
    try:
        data = resp.json()
        if isinstance(data, dict):
            err = data.get("error")
            if isinstance(err, dict):
                detail = str(err.get("message") or err.get("code") or "")
            elif isinstance(err, str):
                detail = str(data.get("error_description") or err)
            else:
                detail = str(data.get("message") or "")
    except ValueError:  # not JSON (or not UTF-8): a short plain-text body, never an HTML page
        detail = resp.text[:200] if not resp.text.lstrip().startswith("<") else ""
    label = SERVICE_LABELS.get(service, service)
    return f"{label} answered {resp.status}" + (f": {detail}" if detail else "")


# ── Sources ────────────────────────────────────────────────────────────────────────────────────────

class HostedConnectors:
    """The user's Vixi connectors, through the Vixi API (cloud agents, or a desktop signed in to Vixi)."""

    name = "vixi"

    def __init__(self, transport: Transport = http_transport, *, clock: Callable[[], float] = time.time) -> None:
        self._transport = transport
        self._clock = clock
        self._cache: dict[str, tuple[float, Optional[Credential]]] = {}
        self._lock = threading.Lock()

    def _config(self) -> Optional[tuple[str, str]]:
        api, token = _secret("VIXI_API_URL").rstrip("/"), _secret("VIXI_INSTANCE_TOKEN")
        if not api or not token or urllib.parse.urlparse(api).scheme not in ("https", "http"):
            return None
        return api, token

    def credential(self, service: str) -> Optional[Credential]:
        cfg = self._config()
        if cfg is None:
            return None
        now = self._clock()
        with self._lock:
            hit = self._cache.get(service)
            if hit and hit[0] > now:
                return hit[1]
        api, token = cfg
        url = api + HOSTED_TOKEN_PATH.format(service=urllib.parse.quote(service, safe=""))
        try:
            resp = self._transport("GET", url, headers={"Authorization": f"Bearer {token}",
                                                        "Accept": "application/json"}, body=None)
        except ConnectorError as exc:
            logger.info("vixi connectors: %s unreachable (%s)", service, exc)
            return None
        cred: Optional[Credential] = None
        ttl = 300.0  # a "not connected" answer is cached briefly, so connecting shows up soon
        if resp.status == 200:
            data = resp.json() or {}
            expires = float(data.get("expires_at") or 0) or now + 600
            kind = "basic" if data.get("password") else "bearer"
            cred = Credential(service=service, kind=kind, source=self.name,
                              token=str(data.get("access_token") or ""),
                              username=str(data.get("username") or ""), password=str(data.get("password") or ""),
                              base_url=str(data.get("base_url") or ""), account=str(data.get("account") or ""),
                              expires_at=expires)
            if kind == "bearer" and not cred.token:
                cred = None
            ttl = max(30.0, expires - now - 60.0)
        elif resp.status not in (404, 409):
            logger.info("vixi connectors: %s answered %s", service, resp.status)
            ttl = 60.0
        with self._lock:
            self._cache[service] = (now + ttl, cred)
        return cred


class PluginOAuthSource:
    """The user's own OAuth client signed in through Hermes (``oauth:`` in plugin.yaml)."""

    name = "local"

    def credential(self, service: str) -> Optional[Credential]:
        oauth_id = SERVICES.get(service)
        if not oauth_id or not _secret(CLIENT_ID_ENV[oauth_id]):
            return None
        return Credential(service=service, kind="plugin-oauth", source=self.name, oauth_id=oauth_id)


class SecretSource:
    """Credentials typed into the plugin's settings."""

    name = "local"

    def credential(self, service: str) -> Optional[Credential]:
        if service == "caldav":
            url, user, pw = _secret("VIXI_CALDAV_URL"), _secret("VIXI_CALDAV_USERNAME"), _secret("VIXI_CALDAV_PASSWORD")
            if url and user and pw:
                return Credential(service=service, kind="basic", source=self.name, username=user, password=pw,
                                  base_url=url, account=user)
        if service == "todoist":
            token = _secret("TODOIST_API_TOKEN")
            if token:
                return Credential(service=service, kind="bearer", source=self.name, token=token)
        return None


_EXTRA_SOURCES: list[CredentialSource] = []


def register_source(source: CredentialSource) -> Callable[[], None]:
    """Put *source* ahead of the built-in chain (the hosted connectors' in-process client, tests).
    Returns a function that removes it again."""
    _EXTRA_SOURCES.insert(0, source)

    def _remove() -> None:
        if source in _EXTRA_SOURCES:
            _EXTRA_SOURCES.remove(source)
    return _remove


class Connectors:
    """Resolves a :class:`Connection` per service."""

    def __init__(self, sources: Optional[list[CredentialSource]] = None, transport: Transport = http_transport) -> None:
        self._sources = sources
        self.transport = transport
        self._hosted = HostedConnectors(transport)

    def sources(self) -> list[CredentialSource]:
        if self._sources is not None:
            return list(self._sources)
        return [*_EXTRA_SOURCES, self._hosted, PluginOAuthSource(), SecretSource()]

    def credential(self, service: str) -> Optional[Credential]:
        for source in self.sources():
            try:
                cred = source.credential(service)
            except Exception:
                logger.debug("credential source %s failed for %s", getattr(source, "name", source), service,
                             exc_info=True)
                continue
            if cred is not None:
                return cred
        return None

    def get(self, service: str) -> Optional[Connection]:
        cred = self.credential(service)
        return Connection(cred, self.transport) if cred else None

    def require(self, service: str) -> Connection:
        conn = self.get(service)
        if conn is None:
            raise NotConnected(not_connected_text(service), service=service)
        return conn

    def available(self, services: list[str]) -> list[Connection]:
        return [c for c in (self.get(s) for s in services) if c is not None]


def not_connected_text(service: str) -> str:
    label = SERVICE_LABELS.get(service, service)
    oauth_id = SERVICES.get(service)
    if oauth_id:
        return (f"{label} is not connected. Connect it in Vixi's connectors, or with your own OAuth client: set "
                f"{CLIENT_ID_ENV[oauth_id]} and run `{SIGN_IN_HINT[oauth_id]}` in a terminal.")
    if service == "caldav":
        return f"{label} is not set up: add the server URL, user name and password in the plugin settings."
    return f"{label} is not set up: add your API token in the plugin settings."
