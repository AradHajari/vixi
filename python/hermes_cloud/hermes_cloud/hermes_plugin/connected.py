"""``connected_api`` tool: call the API of an account the user connected in Vixi (Connections).

A ``not_connected`` result, a rejected sign-in (401) and a refused permission (Google/Microsoft 403, Slack missing_scope)
carry ``"connect": {id, name, need}``: the chat shows a Connect / Reconnect card for that account and the task continues
when it lands (connectors.connect_ask; docs/qa/2026-10-29/fixes/connect-card-in-chat.md).

The OAuth access token (or API key, e.g. Duffel) stays inside this process: it is read with ``vault_get("connection:<id>")``
(control refreshes it when it is about to expire), sent only to that provider's own API hosts, and
never returned to the model. Stdlib only (runs inside the Vixi gateway).

A 400/404/405/422 from the provider comes back with ``guide``: that connection's section of its accounts/* leaf (the
recipe the model would have looked up first), so the fix is the next call and needs no skill_find (round 3, R3-C3).

Ids the model cannot know are filled in here (round 5, R5-C2): ``{cloudid}`` in an Atlassian path, a Slack channel
name, a Spotify player call with no active device. See resolve_ids."""
from __future__ import annotations

import base64
import hashlib
import http.client
import itertools
import json
import os
import posixpath
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from . import client, oauth_access

# connection id -> (allowed https hosts, base URL used for relative paths)
PROVIDERS: dict[str, tuple[frozenset[str], str]] = {
    "github": (frozenset({"api.github.com"}), "https://api.github.com"),
    "spotify": (frozenset({"api.spotify.com"}), "https://api.spotify.com/v1"),
    "google": (frozenset({"gmail.googleapis.com", "www.googleapis.com", "people.googleapis.com", "classroom.googleapis.com",
                          "tasks.googleapis.com"}),
               "https://www.googleapis.com"),
    # Same Google OAuth app, Classroom scopes (+ drive.readonly for student work), granted separately.
    "google_classroom": (frozenset({"classroom.googleapis.com", "www.googleapis.com"}), "https://classroom.googleapis.com/v1"),
    "microsoft": (frozenset({"graph.microsoft.com"}), "https://graph.microsoft.com/v1.0"),
    "slack": (frozenset({"slack.com"}), "https://slack.com/api"),
    "duffel": (frozenset({"api.duffel.com"}), "https://api.duffel.com"),
    "youtube": (frozenset({"www.googleapis.com", "youtube.googleapis.com"}), "https://www.googleapis.com/youtube/v3"),
    "notion": (frozenset({"api.notion.com"}), "https://api.notion.com/v1"),
    "discord": (frozenset({"discord.com"}), "https://discord.com/api/v10"),
    "dropbox": (frozenset({"api.dropboxapi.com", "content.dropboxapi.com"}), "https://api.dropboxapi.com/2"),
    "linear": (frozenset({"api.linear.app"}), "https://api.linear.app/graphql"),
    "todoist": (frozenset({"api.todoist.com"}), "https://api.todoist.com/api/v1"),
    "zoom": (frozenset({"api.zoom.us"}), "https://api.zoom.us/v2"),
    "atlassian": (frozenset({"api.atlassian.com"}), "https://api.atlassian.com"),
    "gitlab": (frozenset({"gitlab.com"}), "https://gitlab.com/api/v4"),
    "figma": (frozenset({"api.figma.com"}), "https://api.figma.com/v1"),
    "strava": (frozenset({"www.strava.com"}), "https://www.strava.com/api/v3"),
    "reddit": (frozenset({"oauth.reddit.com"}), "https://oauth.reddit.com"),
    "box": (frozenset({"api.box.com", "upload.box.com"}), "https://api.box.com/2.0"),
    "asana": (frozenset({"app.asana.com"}), "https://app.asana.com/api/1.0"),
    "x": (frozenset({"api.x.com"}), "https://api.x.com/2"),
    "airtable": (frozenset({"api.airtable.com"}), "https://api.airtable.com/v0"),
    "calendly": (frozenset({"api.calendly.com"}), "https://api.calendly.com"),
    "hubspot": (frozenset({"api.hubapi.com"}), "https://api.hubapi.com"),
    "oura": (frozenset({"api.ouraring.com"}), "https://api.ouraring.com/v2"),
    "miro": (frozenset({"api.miro.com"}), "https://api.miro.com/v2"),
    "canva": (frozenset({"api.canva.com"}), "https://api.canva.com/rest/v1"),
    "trello": (frozenset({"api.trello.com"}), "https://api.trello.com/1"),
    "readwise": (frozenset({"readwise.io"}), "https://readwise.io/api/v2"),
    # The user's own instance: the only allowed host is the one in their saved URL (see _hosts).
    "home_assistant": (frozenset(), "/api"),
    # Business apps. Per-account hosts (Salesforce instance, Pipedrive company domain, Zendesk
    # subdomain) come from the saved connection values, see _hosts; a leading "." allows any subdomain of it.
    "salesforce": (frozenset(), "/services/data/v62.0"),
    "quickbooks": (frozenset({"quickbooks.api.intuit.com", "sandbox-quickbooks.api.intuit.com"}), "https://quickbooks.api.intuit.com/v3"),
    "xero": (frozenset({"api.xero.com"}), "https://api.xero.com/api.xro/2.0"),
    "pipedrive": (frozenset(), "/api/v1"),
    "mailchimp": (frozenset({"login.mailchimp.com", ".api.mailchimp.com"}), "https://login.mailchimp.com/oauth2"),
    "intercom": (frozenset({"api.intercom.io"}), "https://api.intercom.io"),
    "monday": (frozenset({"api.monday.com"}), "https://api.monday.com/v2"),
    "clickup": (frozenset({"api.clickup.com"}), "https://api.clickup.com/api/v2"),
    "docusign": (frozenset({"account-d.docusign.com", "account.docusign.com", ".docusign.net"}), "https://account-d.docusign.com/oauth"),
    "typeform": (frozenset({"api.typeform.com"}), "https://api.typeform.com"),
    "sendgrid": (frozenset({"api.sendgrid.com"}), "https://api.sendgrid.com/v3"),
    "stripe": (frozenset({"api.stripe.com"}), "https://api.stripe.com/v1"),
    "zendesk": (frozenset(), "/api/v2"),
    "twilio": (frozenset({"api.twilio.com"}), "https://api.twilio.com/2010-04-01"),
    # The school's own Canvas host comes from the saved connection (see _hosts).
    "canvas": (frozenset(), "/api/v1"),
    # Custom API (REBUILD-PLAN §2.2): the user's own base URL + header template + key, saved in the vault; the only allowed
    # host is the base URL's, the header is the template with {secret} filled in (see _hosts, _custom_values, _send).
    "custom_api": (frozenset(), ""),
}
# Saved value holding the account's own host, and the domain that host must belong to.
ACCOUNT_HOSTS: dict[str, tuple[str, str]] = {
    "salesforce": ("instance_url", ".salesforce.com"),
    "pipedrive": ("api_domain", ".pipedrive.com"),
    "zendesk": ("subdomain", ".zendesk.com"),
    # A bare school name is completed with .instructure.com, but schools often run Canvas on their own domain.
    "canvas": ("domain", ".instructure.com"),
}
# ACCOUNT_HOSTS whose saved host may be any domain (the token only ever goes to that saved host).
ANY_DOMAIN_ACCOUNTS = {"canvas"}
# Providers that take form-encoded bodies instead of JSON (Reddit's /api/* writes read form fields only).
FORM_BODIES = {"stripe", "twilio", "reddit"}
# Request headers the model may set (Xero picks the organisation with xero-tenant-id from GET /connections).
ALLOWED_HEADERS = {"xero-tenant-id"}


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    """Redirects keep the credential only on the connection's own https hosts. urllib copies every header (Authorization
    included) to wherever a 3xx points, so a provider (or anything it redirects through) could otherwise collect the
    token. A redirect elsewhere (a CDN download link) is followed without the credential headers; a non-https one is
    refused."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: PLR0913 - urllib's signature
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is None:
            return None
        u = urllib.parse.urlsplit(newurl)
        if u.scheme != "https":
            raise urllib.error.HTTPError(newurl, code, "refused a redirect away from https", headers, fp)
        hosts = getattr(req, "vixi_hosts", None)
        secret = {h.lower() for h in getattr(req, "vixi_secret_headers", ())}
        if hosts is not None and not _host_ok(u.hostname, hosts):
            for k in [k for k in list(new.headers) if k.lower() in secret]:
                del new.headers[k]
            secret = set()
        new.vixi_hosts, new.vixi_secret_headers = hosts, tuple(secret)
        return new


_OPENER = urllib.request.build_opener(_SafeRedirect)


def _urlopen(req, timeout: float = 30):
    """urlopen with _SafeRedirect (the default opener of every connected_api call)."""
    return _OPENER.open(req, timeout=timeout)


def _form(body: Any, prefix: str = "") -> list[tuple[str, str]]:
    """Stripe-style form encoding: nested objects and lists become key[sub] / key[0] pairs."""
    if isinstance(body, dict):
        return [p for k, v in body.items() for p in _form(v, f"{prefix}[{k}]" if prefix else str(k))]
    if isinstance(body, list):
        return [p for i, v in enumerate(body) for p in _form(v, f"{prefix}[{i}]")]
    return [(prefix, "true" if body is True else "false" if body is False else str(body))]
# Extra headers per provider (Duffel and Notion require an API version header on every call).
EXTRA_HEADERS: dict[str, dict[str, str]] = {"duffel": {"Duffel-Version": "v2"}, "notion": {"Notion-Version": "2022-06-28"},
                                             "reddit": {"User-Agent": "web:hermes-cloud:0.1 (by Vixi AI)"}}
# Vault fields that may hold the bearer credential, in order (OAuth apps: access_token; API-key apps: api_key).
TOKEN_FIELDS = ("access_token", "api_key", "token")
MAX_BODY = 2_000_000   # bytes read from the provider; the model sees at most INLINE_BODY chars of it (TC-5, handle)
WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

SCHEMA = {
    "name": "connected_api",
    # Compact eager schema: runtime validates connection against PROVIDERS (no 49-item JSON enum per turn).
    "description": (
        "Call a connected account's REST API (you never see the token). `connection` = id from z-connections; "
        "endpoints in its leaf (`skill_find(path=\"accounts/...\")`). `path`: relative or full https URL. Duffel is "
        "read-only except POST /air/offer_requests (book via request_payment + duffel_offer_id). Get a clear yes "
        "before sending/deleting/mutating unless Auto allows it (reversible requested edits ok). Shopify: shopify_*. "
        "On not_connected/connect/needs_access, the user sees a Connect/Allow button: say 1 short line and stop "
        "(never point to Settings)."),
    "parameters": {
        "type": "object",
        "properties": {
            "connection": {"type": "string", "description": "Connected provider id (e.g. google, slack, github, notion, stripe, duffel)."},
            "method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE"], "default": "GET"},
            "path": {"type": "string", "description": "Relative path or https URL, e.g. '/user/repos'."},
            "query": {"type": "object"},
            "body": {"description": "JSON body (object/array; stripe/twilio object auto form-encoded)."},
            "account": {"type": "string", "description": "custom_api name or atlassian site."},
            "headers": {"type": "object", "description": "Xero only: xero-tenant-id."},
        },
        "required": ["connection", "path"],
    },
}


SHOPIFY_REFUSAL = {"ok": False, "error": {"code": "use_shopify_tools", "message": (
    "Shopify is not reachable through connected_api. Call shop_context to see the connected store(s), then use the "
    "shopify_* tools (shopify_graphql_query, shopify_graphql_mutation, shopify_store_overview, ...); read the "
    "store-ops skill first.")}}


def _custom_values(values: dict[str, str], account: str | None) -> dict[str, str]:
    """The custom API to use: the newest (plain fields) or, by ``account`` name, one of the saved ``apis``."""
    apis: list[dict[str, str]] = []
    try:
        apis = [a for a in json.loads(values.get("apis") or "[]") if isinstance(a, dict)]
    except ValueError:
        apis = []
    if account:
        want = account.strip().lower()
        for a in apis:
            if str(a.get("name", "")).strip().lower() == want:
                return a
        raise ValueError(f"no custom API named {account!r}; saved: " + (", ".join(str(a.get("name")) for a in apis) or "none"))
    return values


def _custom_header(values: dict[str, str], token: str) -> tuple[str, str]:
    name, sep, tmpl = str(values.get("header") or "").partition(":")
    name, tmpl = name.strip(), tmpl.strip()
    if not sep or not re.fullmatch(r"[A-Za-z0-9-]{1,64}", name) or tmpl.count("{secret}") != 1:
        raise ValueError("custom_api has no valid header template saved; ask the user to reconnect it (Authorization: Bearer {secret})")
    return name, tmpl.replace("{secret}", token)


def _hosts(connection: str, values: dict[str, str] | None) -> tuple[frozenset[str], str]:
    hosts, base = PROVIDERS[connection]
    if connection == "custom_api":
        u = urllib.parse.urlsplit((values or {}).get("base_url", "").strip())
        if u.scheme != "https" or not u.hostname or u.username or u.password:
            raise ValueError("custom_api needs an https base URL; ask the user to reconnect it with the API's address")
        port = f":{u.port}" if u.port else ""
        return frozenset({u.hostname}), f"https://{u.hostname}{port}{u.path.rstrip('/')}"
    if connection == "home_assistant":
        u = urllib.parse.urlsplit((values or {}).get("url", "").strip())
        if u.scheme != "https" or not u.hostname:
            raise ValueError("home_assistant needs an https URL; ask the user to reconnect it with their https address")
        port = f":{u.port}" if u.port else ""
        return frozenset({u.hostname}), f"https://{u.hostname}{port}{base}"
    if connection in ACCOUNT_HOSTS:
        field, domain = ACCOUNT_HOSTS[connection]
        raw = (values or {}).get(field, "").strip().lower()
        host = urllib.parse.urlsplit(raw).hostname if "://" in raw else raw.split("/")[0].split(":")[0]
        if host and "." not in host:  # a bare store name, subdomain or school name
            host += domain
        if not host or "." not in host or not (host.endswith(domain) or connection in ANY_DOMAIN_ACCOUNTS) \
                or not re.fullmatch(r"[a-z0-9.-]+", host):
            raise ValueError(f"{connection} has no valid {domain[1:]} address saved; ask the user to reconnect it")
        return frozenset({host}), f"https://{host}{base}"
    if connection == "docusign":
        # Demo (account-d) until the app goes live; control stores which one signed this token in (oauth_host).
        oh = str((values or {}).get("oauth_host") or "").strip().lower()
        if oh not in ("account.docusign.com", "account-d.docusign.com"):
            oh = "account.docusign.com" if os.environ.get("DOCUSIGN_ENV") == "production" else "account-d.docusign.com"
        return hosts, f"https://{oh}/oauth"
    return hosts, base


def _host_ok(host: str | None, hosts: frozenset[str]) -> bool:
    return bool(host) and any(host == h or (h.startswith(".") and host.endswith(h)) for h in hosts)


def _auth_header(connection: str, values: dict[str, str], token: str, url: str = "") -> str:
    if connection == "mailchimp" and urllib.parse.urlsplit(url).hostname == "login.mailchimp.com":
        return f"OAuth {token}"  # the metadata endpoint (finds the datacenter) wants the OAuth scheme, not Bearer
    if connection == "trello":
        return f'OAuth oauth_consumer_key="{values.get("api_key", "")}", oauth_token="{token}"'
    if connection == "readwise":
        return f"Token {token}"
    if connection == "clickup":
        return token
    if connection == "zendesk":
        return "Basic " + base64.b64encode(f"{values.get('email', '')}/token:{token}".encode()).decode()
    if connection == "twilio":
        return "Basic " + base64.b64encode(f"{values.get('account_sid', '')}:{token}".encode()).decode()
    return f"Bearer {token}"


def resolve_url(connection: str, path: str, query: dict[str, Any] | None = None,
                values: dict[str, str] | None = None) -> str:
    if connection not in PROVIDERS:
        raise ValueError(f"unknown connection {connection!r}")
    hosts, base = _hosts(connection, values)
    if "://" in path and not path.startswith("https://"):
        raise ValueError(f"{connection} requests must use https")
    url = path if path.startswith("https://") else base.rstrip("/") + "/" + path.lstrip("/")
    # Spaces and other raw characters (the model copies guide examples like "/query?q=SELECT Id FROM Account") would
    # make http.client raise InvalidURL; percent-encode them, leaving existing escapes alone.
    url = urllib.parse.quote(url, safe=":/?#[]@!$&'()*+,;=%-._~")
    u = urllib.parse.urlsplit(url)
    port_ok = u.port in (None, 443) or (connection in ("home_assistant", "custom_api") and u.port == urllib.parse.urlsplit(base).port)
    if u.scheme != "https" or not _host_ok(u.hostname, hosts) or u.username or u.password or not port_ok:
        raise ValueError(f"{connection} requests may only go to {', '.join(sorted(hosts))} over https")
    if query:
        extra = urllib.parse.urlencode({k: v if isinstance(v, str) else json.dumps(v) for k, v in query.items()})
        url = url + ("&" if u.query else "?") + extra
    return url


def _normalized_path(url: str) -> str:
    p = urllib.parse.unquote(urllib.parse.urlsplit(url).path)
    p = posixpath.normpath(re.sub(r"/+", "/", "/" + p.replace("\\", "/"))).lower()
    p = re.sub(r"^/+", "/", p)  # (normpath keeps a leading "//")
    return p.rstrip("/") or "/"


# Duffel is read-only for the model: GET anywhere, plus the read-only searches below (exact, canonical paths only).
# Everything else (orders, payments, services, cancellations, order changes, stays bookings, any PUT/PATCH/DELETE) is
# refused: bookings go through request_payment, where the user approves the exact offer, passengers and price.
DUFFEL_READ_METHODS = frozenset({"GET"})
DUFFEL_SEARCH_POSTS = frozenset({"/air/offer_requests"})
# Writes that book or pay (refused with use_request_payment, so the model is pointed at the approval flow).
PAYMENT_PATHS = (re.compile(r"^/air/orders$"), re.compile(r"^/air/payments(?:/.*)?$"),
                 re.compile(r"^/air/order_changes/[^/]+/actions/confirm$"), re.compile(r"^/stays/bookings(?:/.*)?$"))


def is_payment_endpoint(connection: str, url: str, method: str) -> bool:
    """Requests that book or move money at the provider (subset of what duffel_allowed refuses)."""
    if connection != "duffel" or method in DUFFEL_READ_METHODS:
        return False
    return any(r.match(_normalized_path(url)) for r in PAYMENT_PATHS)


def duffel_allowed(url: str, method: str) -> bool:
    """Allowlist for the model's Duffel calls. A search POST must name its path exactly (no encoding, dot segments,
    doubled or trailing slashes, case changes), so what we check is what Duffel routes."""
    method = method.upper()
    if method in DUFFEL_READ_METHODS:
        return True
    if method != "POST":
        return False
    raw = urllib.parse.urlsplit(url).path
    return raw in DUFFEL_SEARCH_POSTS and _normalized_path(url) == raw


def request(connection: str, path: str, method: str = "GET", query: dict[str, Any] | None = None,
            body: Any = None, opener=_urlopen, extra_headers: dict[str, Any] | None = None,
            account: str | None = None) -> dict[str, Any]:
    """The model's connected_api call. Duffel: allowlist only (reads + offer search); booking/paying endpoints answer
    ``use_request_payment``, every other write ``duffel_read_only``. ``account`` picks one of several custom APIs."""
    method = (method or "GET").upper()
    if connection == "shopify":
        return dict(SHOPIFY_REFUSAL)
    pinned = _take_pin(connection, method, path)
    if pinned:  # org policy let this call through only because it stops here (would_need_access)
        return needs_access(connection, pinned)
    if connection not in ("home_assistant", "custom_api") and connection not in ACCOUNT_HOSTS:  # host from saved values: checked in _send
        try:
            url = resolve_url(connection, path, query)
        except ValueError as exc:
            return {"ok": False, "error": {"code": "invalid", "message": str(exc)}}
        if is_payment_endpoint(connection, url, method):
            return {"ok": False, "error": {"code": "use_request_payment", "message": (
                "Booking or paying through Duffel is not allowed with connected_api. Call request_payment with "
                "duffel_offer_id (the off_… offer) and duffel_passengers so the user approves this exact offer and price "
                "in the Vixi app; Vixi then places the order with their Duffel balance.")}}
        if connection == "duffel" and not duffel_allowed(url, method):
            return {"ok": False, "error": {"code": "duffel_read_only", "message": (
                "connected_api can only read from Duffel (GET) and search for flights (POST /air/offer_requests). "
                "Booking, paying, adding services, cancelling or changing an order is not allowed here. For a booking, "
                "call request_payment with duffel_offer_id and duffel_passengers so the user approves it in the Vixi "
                "app; for a cancellation or change, tell the user to do it in their Duffel dashboard.")}}
    return _with_card(connection, _send_resolved(connection, path, query, method, body, opener, extra_headers, account))


def _ask(connection: str, need: str, reason: str | None = None, access: str | None = None) -> dict[str, Any]:
    """connectors.connect_ask for ``connection``: ``connect`` (the card) unless it has none (e.g. not configured on this
    Vixi), plus ``link`` / ``message`` on Telegram and WhatsApp where no card can render."""
    try:
        from . import connectors  # noqa: PLC0415 - connectors imports this module
        return connectors.connect_ask(connection, reason, need=need, access=access)
    except Exception:  # noqa: BLE001 - the error still reaches the model without a card
        return {}


def _with_card(connection: str, res: dict[str, Any]) -> dict[str, Any]:
    """Attach the Connect card to a not_connected / 401 / missing-permission result and say so in the hint."""
    if res.get("ok"):
        return res
    code = (res.get("error") or {}).get("code") if isinstance(res.get("error"), dict) else None
    if code == "needs_access":  # already carries its Allow card (a Dropbox missing_scope 401 is not a broken sign-in)
        return res
    need = ("connect" if code == "not_connected" else "permission" if code == "missing_scope"
            else "reconnect" if res.get("status") == 401 else None)
    if need is None or (connection == "custom_api" and need != "connect"):  # a refused custom key: probe hint instead
        return res
    if connection == "custom_api":   # QA r5 #41: a stray probe must not put a Connect sheet in a chat that never asked for it
        return {**res, "hint": ("No custom API is saved; only set one up with connectors(action=\"connect\", id=\"custom_api\") "
                                "when the user asks to use an API.")}
    if need == "connect":
        says = "{name} is not connected; the user now sees a Connect button."
    elif need == "reconnect":
        says = "The sign-in was rejected; the user now sees a Reconnect button."
    elif connection == "slack":
        says = (res.get("hint") or "") + " Otherwise the user now sees a Reconnect button that asks for it."
    else:
        says = "{name} is connected without the permission this needs; the user now sees a Reconnect button that asks for it."
    from . import connectors  # noqa: PLC0415 - connectors imports this module
    return connectors.with_card(res, connection, need, says.strip())


_SCOPE_RE = re.compile(r"insufficient (authentication )?scopes?|missing.?scope", re.I)


def missing_permission(status: int, payload: Any, text: str) -> bool:
    """A 403 that means the sign-in lacks a permission (not "you may not see this file")."""
    if status != 403:
        return False
    if isinstance(payload, dict):
        err = payload.get("error")
        if isinstance(err, dict):
            reasons = [str(e.get("reason")) for e in err.get("errors") or [] if isinstance(e, dict)]
            details = json.dumps(err.get("details") or [])
            if err.get("status") == "PERMISSION_DENIED" and "ACCESS_TOKEN_SCOPE_INSUFFICIENT" in (details + str(err.get("message"))):
                return True
            if "insufficientPermissions" in reasons or err.get("code") == "Authorization_RequestDenied":
                return True
    return bool(_SCOPE_RE.search(text) or re.search(r"Authorization_RequestDenied|insufficient privileges", text, re.I))


def probe_custom_api(account: str | None = None, opener=_urlopen) -> dict[str, Any]:
    """One GET on the saved base URL with the saved header (the ``connectors`` tool's status action): reports the HTTP
    status so a wrong template or key shows up before real use. Never returns the key."""
    res = _send("custom_api", "", None, "GET", None, opener, None, account)
    out = {"ok": res.get("ok", False), "status": res.get("status"), "error": res.get("error")}
    if out["status"] in (401, 403):
        out["hint"] = ("The API refused the key or the header template; re-save both with "
                       "connectors(action=\"connect\", id=\"custom_api\").")
    elif out["status"] == 404:
        out["hint"] = "The base URL answers 404: it may need (or not need) a version segment like /v1; reads on real paths may still work."
    return {k: v for k, v in out.items() if v is not None}


GUIDE_STATUSES = frozenset((400, 404, 405, 422))
GUIDE_MAX_CHARS = 1200
_GUIDE_SKIP = ("setup",)                      # "## Setup (for the user)": nothing the next call can use
_GUIDE_ALWAYS = ("pitfalls", "errors")        # added after the matching section when they fit
_GUIDE_STOP = frozenset(("api", "www", "com", "the", "and", "users", "rest", "https", "googleapis", "microsoft"))


def _leaf_sections(text: str) -> list[tuple[str, str]]:
    return [(part.split("\n", 1)[0].strip(), "## " + part.strip()) for part in re.split(r"(?m)^## ", text)[1:]]


def guide(connection: str, url: str, tree: Any = None) -> str:
    """The section(s) of ``connection``'s leaf that fit the failed call, at most GUIDE_MAX_CHARS: the section whose
    heading names the connection or the call's host/path words (Gmail vs Calendar in accounts/google), then Pitfalls /
    Errors; the whole leaf (minus setup) when no section matches. "" when the connection has no leaf."""
    try:
        from . import connectors, skills
        t = tree or skills.live().tree()
        p = t.resolve(connectors.GUIDES.get(connection, ""))
        node = t.nodes.get(p) if p else None
        if not node or node.get("kind") != "leaf":
            return ""
        secs = [(h, b) for h, b in _leaf_sections(node.get("text") or "") if not h.lower().startswith(_GUIDE_SKIP)]
        if not secs:
            return ""
        parts = urllib.parse.urlsplit(url)
        words = {w for w in re.findall(r"[a-z]{3,}", f"{connection} {parts.netloc} {parts.path}".lower())
                 if w not in _GUIDE_STOP}

        def score(sec: tuple[str, str]) -> int:
            head, body = sec[0].lower(), sec[1].lower()
            named = f'"{connection}"' in head or head.split(" ", 1)[0] == connection
            return 4 * named + sum(2 for w in words if w in head) + sum(1 for w in words if w in body)

        best = max(secs, key=score)
        chosen = [best] if score(best) > 0 else secs
        chosen += [s for s in secs if s[0].lower().startswith(_GUIDE_ALWAYS) and s not in chosen]
        out = ""
        for _, block in chosen:
            if len(out) + len(block) + 2 > GUIDE_MAX_CHARS:
                out = out or block[: GUIDE_MAX_CHARS - 1] + "…"
                break
            out += ("\n\n" if out else "") + block
        return out
    except Exception:  # noqa: BLE001 - the error result stands on its own
        return ""


def place_duffel_order(body: dict[str, Any], opener=_urlopen) -> dict[str, Any]:
    """Internal (request_payment only, after the user approved the offer): ``POST /air/orders`` with the user's
    Duffel connection. Not reachable from the connected_api tool's parameters."""
    return _send("duffel", "/air/orders", None, "POST", body, opener)


# --------------------------------------------------------------------------- least-privilege access (UX-CONN-6)
# Org policy (policy.py) skips its approval for a write that stops at needs_access (one prompt for one action, not two).
# That skip is only safe if the call then really stops: the hook pins its verdict here and request() honours it, even
# when the user allowed the access in between. The retry is checked again from scratch, org policy included.
_PINNED: dict[tuple[str, str, str], tuple[float, str]] = {}
PIN_TTL_S = 60.0


def _pin_key(connection: str, method: str, path: str) -> tuple[str, str, str]:
    return (connection, (method or "GET").upper(), str(path or ""))


def _take_pin(connection: str, method: str, path: str) -> str | None:
    hit = _PINNED.pop(_pin_key(connection, method, path), None)
    return hit[1] if hit and time.monotonic() - hit[0] < PIN_TTL_S else None


def needs_access(connection: str, cap: str) -> dict[str, Any]:
    """The result for a write the grant can't do: an Allow card (``connect`` with ``access``) the user taps once; when
    they allow it the card sends ``[connection <id>] …`` and the task continues (BUG-CONN-1's continuation)."""
    name = oauth_access.name(connection)
    res: dict[str, Any] = {"ok": False, "error": {
        "code": "needs_access", "connection": connection, "access": cap,
        "message": f"{name} is connected without permission to {oauth_access.label(cap)}."}}
    full = _ask(connection, "permission", access=cap)
    ask = full.get("connect")
    if ask and full.get("link"):  # Telegram / WhatsApp: no card here, the user gets the link
        res["connect"], res["link"], res["hint"] = ask, full["link"], full.get("message")
    elif ask:
        res["connect"] = ask
        res["hint"] = (f"The user now sees {'an Allow' if ask.get('access') else 'a Connect'} button for this in the chat. Say one short line and end your turn; "
                       f"when the [connection {connection}] message arrives, retry this same call.")
    else:
        res["hint"] = f"connectors(action=\"connect\", id=\"{connection}\", access=\"{cap}\") shows the user an Allow button."
    return res


def _precheck(connection: str, method: str, url: str, granted: list[str] | None) -> str | None:
    """The write capability this request needs and the grant lacks (catalog rules only), else None."""
    if oauth_access.definition(connection) is None or method not in WRITE_METHODS:
        return None
    u = urllib.parse.urlsplit(url)
    need = oauth_access.for_request(connection, method, u.hostname or "", u.path)
    return need if need and not oauth_access.capability_on(connection, granted, need) else None


def would_need_access(params: dict[str, Any] | None) -> bool:
    """For the org-policy hook: True when this connected_api call stops at ``needs_access`` without reaching the
    provider. Reads the grant fresh (only when a catalog write rule matches) and pins the verdict, so request() refuses
    this exact call even if the access is allowed before it runs (org policy was skipped for it)."""
    p = params or {}
    connection = str(p.get("connection") or "")
    method = str(p.get("method") or "GET").upper()
    if oauth_access.definition(connection) is None or method not in WRITE_METHODS:
        return False
    try:
        url = resolve_url(connection, str(p.get("path") or ""), None)
    except ValueError:
        return False
    u = urllib.parse.urlsplit(url)
    if not oauth_access.for_request(connection, method, u.hostname or "", u.path):
        return False
    try:
        granted = oauth_access.granted_from(client.vault_get(f"connection:{connection}"))
    except Exception:  # noqa: BLE001 - unknown: let org policy run as usual
        return False
    need = _precheck(connection, method, url, granted)
    if need is None:
        return False
    now = time.monotonic()
    for k in [k for k, (t, _) in _PINNED.items() if now - t >= PIN_TTL_S]:
        del _PINNED[k]
    _PINNED[_pin_key(connection, method, str(p.get("path") or ""))] = (now, need)
    return True


def _errors_text(payload: Any) -> str:
    return json.dumps(payload).lower() if not isinstance(payload, str) else payload.lower()


def _scope_refusal(connection: str, status: int, payload: Any, headers: dict[str, str], method: str, url: str,
                   granted: list[str] | None) -> str | None:
    """The capability a provider refusal is about, when it is a missing-permission refusal; else None."""
    if oauth_access.definition(connection) is None:
        return None
    u = urllib.parse.urlsplit(url)
    host, path = u.hostname or "", u.path
    off = [a["id"] for a in oauth_access.state(connection, granted) if not a["on"]]
    err = payload.get("error") if isinstance(payload, dict) else None

    def by_request() -> str | None:
        cap = oauth_access.for_request(connection, method, host, path, reactive=True)
        if cap:
            return cap
        return off[0] if len(off) == 1 else None

    if connection == "google" and status == 403 and isinstance(err, dict):
        reasons = {str(e.get("reason")) for e in err.get("errors") or [] if isinstance(e, dict)}
        reasons |= {str(d.get("reason")) for d in err.get("details") or [] if isinstance(d, dict)}
        if "insufficientPermissions" in reasons or "ACCESS_TOKEN_SCOPE_INSUFFICIENT" in reasons:
            return by_request()
    if connection == "microsoft" and status == 403 and isinstance(err, dict) \
            and err.get("code") in ("ErrorAccessDenied", "Authorization_RequestDenied", "AccessDenied"):
        return by_request()
    if connection == "slack" and isinstance(payload, dict) and payload.get("error") == "missing_scope":
        return oauth_access.for_scope(connection, str(payload.get("needed") or "")) or by_request()
    if connection == "github" and status in (403, 404) and method in WRITE_METHODS:
        have = {s.strip() for s in (headers.get("x-oauth-scopes") or "").split(",") if s.strip()}
        if "x-oauth-scopes" in headers and "repo" not in have:
            return "github_repos"
    if connection == "dropbox" and status in (400, 401, 403) and isinstance(err, dict) and err.get(".tag") == "missing_scope":
        return oauth_access.for_scope(connection, str(err.get("required_scope") or "")) or by_request()
    if connection == "atlassian" and status in (401, 403) and "scope does not match" in _errors_text(payload):
        return by_request()
    if connection == "linear" and isinstance(payload, dict):
        for e in payload.get("errors") or []:
            if isinstance(e, dict) and (e.get("extensions") or {}).get("code") == "FORBIDDEN" and "scope" in str(e.get("message", "")).lower():
                return by_request()
    # Safety net for other providers: a 403 that talks about scope/permission on a write the catalog can place.
    if status == 403 and method in WRITE_METHODS and ("scope" in (text := _errors_text(payload)) or "permission" in text):
        writes_off = [c for c in off if c in oauth_access.write_ids(connection)]
        return oauth_access.for_request(connection, method, host, path) or (writes_off[0] if len(writes_off) == 1 else None)
    return None


def _github_note(connection: str, method: str, url: str, status: int, granted: list[str] | None) -> str | None:
    """GitHub OAuth apps have no read-only private scope: without `repo` private repos are invisible (404, not 403)."""
    if connection != "github" or method != "GET" or oauth_access.capability_on(connection, granted, "github_repos"):
        return None
    path = urllib.parse.urlsplit(url).path
    if path == "/user/repos" or (status == 404 and path.startswith("/repos/")):
        return ("Only public repositories are visible; private ones need github_repos (call "
                "connectors(action=\"connect\", id=\"github\", access=\"github_repos\") if the user wants them).")
    return None


GOOGLE_CONNECTIONS = frozenset({"google", "google_classroom", "youtube"})
_GOOGLE_SERVICES = {
    "gmail.googleapis.com": "Gmail", "calendar-json.googleapis.com": "Google Calendar", "drive.googleapis.com": "Google Drive",
    "people.googleapis.com": "Google Contacts", "classroom.googleapis.com": "Google Classroom", "youtube.googleapis.com": "YouTube",
}


def _google_disabled(payload: Any) -> str | None:
    """The friendly service name when Google answered 403 "API not enabled on the project" (SERVICE_DISABLED /
    accessNotConfigured). That is Vixi's setup gap, not the user's sign-in."""
    err = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(err, dict):
        return None
    details = [d for d in (err.get("details") or []) if isinstance(d, dict) and d.get("reason") == "SERVICE_DISABLED"]
    legacy = any(isinstance(e, dict) and e.get("reason") == "accessNotConfigured" for e in (err.get("errors") or []))
    if not details and not legacy:
        return None
    meta = details[0].get("metadata") if details else None
    host = meta.get("service") if isinstance(meta, dict) else None
    return _GOOGLE_SERVICES.get(host, "That Google service")


def _send(connection: str, path: str, query: dict[str, Any] | None, method: str, body: Any, opener,
          extra_headers: dict[str, Any] | None = None, account: str | None = None) -> dict[str, Any]:
    try:
        values = client.vault_get(f"connection:{connection}")
    except PermissionError as exc:
        if "404" in str(exc) or "not_found" in str(exc):
            return {"ok": False, "error": {"code": "not_connected", "message": f"{connection} is not connected."}}
        return {"ok": False, "error": {"code": "credential_unavailable", "message": str(exc)[:300]}}
    if connection == "custom_api":
        try:
            values = _custom_values(values, account)
        except ValueError as exc:
            return {"ok": False, "error": {"code": "invalid", "message": str(exc)}}
    # Trello stores a (semi-public) api_key next to the user's token; the token is the credential.
    token = values.get("token", "") if connection == "trello" else next((values[f] for f in TOKEN_FIELDS if values.get(f)), "")
    if not token:
        return {"ok": False, "error": {"code": "not_connected", "message": f"{connection} has no access token."}}
    if connection == "quickbooks" and values.get("realmId"):
        path = path.replace("{realmId}", values["realmId"])
    if connection == "twilio" and values.get("account_sid"):   # the leaf's paths say /Accounts/{AccountSid}/...
        path = re.sub(r"\{(AccountSid|account_sid|accountSid)\}", values["account_sid"], path)
    try:
        url = resolve_url(connection, path, query, values)
    except ValueError as exc:
        return {"ok": False, "error": {"code": "invalid", "message": str(exc)}}
    granted = oauth_access.granted_from(values) if oauth_access.definition(connection) else None
    need = _precheck(connection, method, url, granted)
    if need:
        return needs_access(connection, need)
    headers = {"Accept": "application/json", "User-Agent": "HermesCloud/0.1", **EXTRA_HEADERS.get(connection, {})}
    if connection == "custom_api":
        try:
            name, value = _custom_header(values, token)
        except ValueError as exc:
            return {"ok": False, "error": {"code": "invalid", "message": str(exc)}}
        headers[name] = value
    else:
        headers["Authorization"] = _auth_header(connection, values, token, url)
    if connection == "github":
        headers["Accept"] = "application/vnd.github+json"
    for k, v in (extra_headers or {}).items():
        if k.lower() in ALLOWED_HEADERS and isinstance(v, str) and "\n" not in v and "\r" not in v:
            headers[k] = v
    data = None
    if body is not None and method in WRITE_METHODS:
        if connection in FORM_BODIES and isinstance(body, dict):
            data = urllib.parse.urlencode(_form(body)).encode()
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        else:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    req.vixi_hosts = _hosts(connection, values)[0]      # _SafeRedirect: the credential stays on these hosts
    req.vixi_secret_headers = ("Authorization", name) if connection == "custom_api" else ("Authorization",)
    resp_headers: dict[str, str] = {}
    try:
        with opener(req, timeout=30) as resp:
            status, raw = resp.status, resp.read(MAX_BODY + 1)
            resp_headers = {k.lower(): v for k, v in (getattr(resp, "headers", None) or {}).items()}
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read(MAX_BODY + 1)
        resp_headers = {k.lower(): v for k, v in (exc.headers or {}).items()}
    except (urllib.error.URLError, OSError, http.client.HTTPException, ValueError) as exc:  # (InvalidURL is an HTTPException)
        return {"ok": False, "error": {"code": "network", "message": str(exc)}}
    text = raw[:MAX_BODY].decode(errors="replace").replace(token, "[token]")
    if values.get("api_key"):
        text = text.replace(values["api_key"], "[key]")
    try:
        payload: Any = json.loads(text) if text else None
    except ValueError:
        payload = text
    if status == 403 and connection in GOOGLE_CONNECTIONS:
        service = _google_disabled(payload)
        if service:
            # Drop Google's raw body (project number, ops-only console link); this is not a sign-in problem.
            return {"ok": False, "status": 403, "error": {"code": "service_not_enabled",
                    "message": f"{service} is not switched on for Vixi yet. This is on our side, not the user's account."},
                    "hint": f"{service} is not switched on for Vixi yet. Tell the user that in plain words. Do not ask them to "
                            "reconnect, and do not mention projects or links."}
    out: dict[str, Any] = {"ok": 200 <= status < 300, "status": status, "body": payload}
    # Slack answers HTTP 200 with {"ok": false, "error": ...}; surface that as a failure with a plain reason.
    if connection == "slack" and isinstance(payload, dict) and payload.get("ok") is False:
        out["ok"] = False
        err = str(payload.get("error") or "error")
        if err == "missing_scope":
            out["error"] = {"code": "missing_scope", "message": f"Slack lacks the '{payload.get('needed')}' permission."}
            out["hint"] = (f"The Slack connection lacks the '{payload.get('needed')}' permission for this method. Use "
                           "another method if one gives the same data (auth.test returns the user and workspace "
                           "name).")
        else:
            out["hint"] = f"Slack refused the request ({err})."
    refused = not out["ok"] or (connection == "linear" and isinstance(payload, dict) and payload.get("errors"))
    cap = _scope_refusal(connection, status, payload, resp_headers, method, url, granted) if refused else None
    if cap:
        # A missing permission is not a broken sign-in (Dropbox answers 401 missing_scope): never "needs attention".
        res = needs_access(connection, cap)
        res["status"] = status
        return res
    note = _github_note(connection, method, url, status, granted)
    if note:
        out["note"] = note
    if len(raw) > MAX_BODY:
        out["truncated"] = True
    if connection != "custom_api" and missing_permission(status, payload, text):
        out["error"] = {"code": "missing_scope", "message": f"{connection} refused: the sign-in lacks a permission."}
    if (out.get("error") or {}).get("code") == "missing_scope" and oauth_access.definition(connection) \
            and granted and "?" not in granted and not any(not a["on"] and not a["write"] for a in oauth_access.state(connection, granted)):
        # No capability Vixi can ask for covers this refusal (e.g. a Drive upload) and the known grant has all its read
        # access: a Reconnect or Allow card would re-ask for the same scopes and the retry would loop on the same refusal.
        # (An unknown grant keeps the card: that reconnect records the scopes and may well fix it.)
        nm = oauth_access.name(connection)
        out["error"] = {"code": "not_supported", "message": f"The {nm} connection can't do this: it needs a permission Vixi AI doesn't ask {nm} for."}
        out["hint"] = ((out.get("hint") or "") + f" Tell the user this isn't possible through the {nm} connection and "
                       "don't ask them to reconnect; use another way if there is one.").strip()
    if status in GUIDE_STATUSES:
        g = guide(connection, url)
        if g:
            out["guide"] = g
    if status == 401:
        out["hint"] = "The sign-in was rejected."
        client.report_auth_failure(connection)  # the card turns into "needs attention" (Reconnect)
    return out


# --------------------------------------------------------------------------- R5-C2: ids the model cannot know
# A Jira cloud id, a Slack channel id or a Spotify device used to cost a lookup call first (one more model call that
# re-reads the whole prompt). connected_api fills them in: `{cloudid}` (or no id) in an Atlassian /ex/ path, `#name` as
# a Slack channel, a /me/player/* call when no device is active. Looked-up ids are cached per instance in
# $HERMES_HOME/.hermes-cloud/conn-ids.json, per connection. An entry is dropped when the connection is gone, and a
# 403/404 on a call that used a cached id retries once with a fresh lookup (the user reconnected another site or
# workspace, or the channel was renamed).
IDS_FILE = "conn-ids.json"
IDS_TTL_S = {"atlassian": 24 * 3600, "slack": 600}
CLOUDID_RE = re.compile(r"\{cloud_?id\}", re.I)
# no site segment at all (/ex/jira/rest/..., /ex/confluence/wiki/...); any other segment is the caller's site id
EX_NO_ID_RE = re.compile(r"^((?:https://api\.atlassian\.com)?/?ex/(?:jira|confluence))/(?=(?:rest|wiki)(?:/|$))", re.I)
SLACK_NAME_RE = re.compile(r"#?([a-z0-9][a-z0-9._-]{0,79})")   # channel names are lower case; ids (C0123ABC) are not
SLACK_PAGES = 3
PLAYER_RE = re.compile(r"^(?:https://api\.spotify\.com/v1)?/?me/player/(?!devices)", re.I)


def _ids_path() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data")) / ".hermes-cloud" / IDS_FILE


def _ids_load() -> dict[str, Any]:
    try:
        data = json.loads(_ids_path().read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _ids_save(data: dict[str, Any]) -> None:
    p = _ids_path()
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        tmp.replace(p)
    except OSError:
        pass                        # no cache: the next call looks the id up again


def ids_get(connection: str) -> Any:
    entry = _ids_load().get(connection)
    if not isinstance(entry, dict) or time.time() - float(entry.get("at") or 0) > IDS_TTL_S.get(connection, 600):
        return None
    return entry.get("value")


def ids_put(connection: str, value: Any) -> None:
    data = _ids_load()
    data[connection] = {"at": time.time(), "value": value}
    _ids_save(data)


def ids_forget(connection: str) -> None:
    data = _ids_load()
    if data.pop(connection, None) is not None:
        _ids_save(data)


def _atlassian_sites(get, fresh: bool) -> tuple[list[dict[str, str]] | dict[str, Any], bool]:
    """(sites or a failed lookup result, came from the cache)."""
    sites = None if fresh else ids_get("atlassian")
    if isinstance(sites, list):
        return sites, True
    res = get("/oauth/token/accessible-resources", None)
    if not res.get("ok") or not isinstance(res.get("body"), list):
        return res, False
    sites = [{"id": str(s.get("id")), "name": str(s.get("name") or ""), "url": str(s.get("url") or "")}
             for s in res["body"] if isinstance(s, dict) and s.get("id")]
    ids_put("atlassian", sites)
    return sites, False


def _pick_site(sites: list[dict[str, str]], want: str | None) -> dict[str, Any]:
    if want:
        w = want.strip().lower()
        hit = [s for s in sites if w in (s["name"].lower(), s["id"].lower())
               or (w and w in s["url"].lower().split("//")[-1].split("/")[0])]
        if len(hit) == 1:
            return hit[0]
    if len(sites) == 1:
        return sites[0]
    if not sites:
        return {"ok": False, "error": {"code": "no_site", "message": (
            "This Atlassian sign-in has no Jira or Confluence site; ask the user to reconnect Atlassian and pick one.")}}
    return {"ok": False, "error": {"code": "choose_site", "message": (
        "Several Atlassian sites: call again with account set to one of these names, or ask the user which.")},
        "sites": [{"name": s["name"], "url": s["url"]} for s in sites]}


def _slack_channels(get, fresh: bool) -> tuple[dict[str, str] | None, bool]:
    """({name: id} or None when the lookup failed, came from the cache)."""
    names = None if fresh else ids_get("slack")
    if isinstance(names, dict):
        return names, True
    names, cursor = {}, ""
    for _ in range(SLACK_PAGES):
        q = {"types": "public_channel,private_channel", "exclude_archived": "true", "limit": "1000"}
        if cursor:
            q["cursor"] = cursor
        res = get("conversations.list", q)
        body = res.get("body") if isinstance(res.get("body"), dict) else {}
        if not res.get("ok"):
            return None, False
        for ch in body.get("channels") or []:
            if isinstance(ch, dict) and ch.get("name") and ch.get("id"):
                names[str(ch["name"]).lower()] = str(ch["id"])
        cursor = str((body.get("response_metadata") or {}).get("next_cursor") or "")
        if not cursor:
            break
    ids_put("slack", names)
    return names, False


def _slack_name(v: Any) -> str | None:
    m = SLACK_NAME_RE.fullmatch(v.strip()) if isinstance(v, str) else None
    return m.group(1) if m else None


def resolve_ids(connection: str, path: str, query: dict[str, Any] | None, body: Any, account: str | None,
                get, fresh: bool = False) -> tuple[str, Any, Any, dict[str, Any] | None, bool]:
    """(path, query, body, a result to return instead of calling, an id came from the cache).
    ``get(path, query)`` is a GET on the same connection (the lookup)."""
    if connection == "atlassian" and (CLOUDID_RE.search(path) or EX_NO_ID_RE.match(path)):
        sites, cached = _atlassian_sites(get, fresh)
        if isinstance(sites, dict):
            return path, query, body, sites, False
        site = _pick_site(sites, account)
        if "error" in site:
            return path, query, body, site, cached
        sid = site["id"]
        path = CLOUDID_RE.sub(sid, path) if CLOUDID_RE.search(path) else \
            EX_NO_ID_RE.sub(lambda m: f"{m.group(1)}/{sid}/", path, count=1)
        return path, query, body, None, cached
    if connection == "slack":
        spots = [d for d in (query, body) if isinstance(d, dict) and _slack_name(d.get("channel"))]
        if spots:
            names, cached = _slack_channels(get, fresh)
            if names is None:
                return path, query, body, None, False       # Slack's own error explains the bad channel
            query = dict(query) if isinstance(query, dict) else query
            body = dict(body) if isinstance(body, dict) else body
            hit = False
            for d in (query, body):
                name = _slack_name(d.get("channel")) if isinstance(d, dict) else None
                if name and name in names:
                    d["channel"], hit = names[name], True
            return path, query, body, None, cached and hit
    return path, query, body, None, False


def _spotify_device(connection: str, path: str, method: str, query: dict[str, Any] | None, out: dict[str, Any],
                    get, send) -> dict[str, Any]:
    """A /me/player/* control with no device_id plays on the active device. With none active (404), one device is
    used as is; otherwise the result carries the device list, so the next call is the play itself."""
    if connection != "spotify" or out.get("status") != 404 or method == "GET" or not PLAYER_RE.match(path) \
            or "device_id" in (query or {}) or "device_id=" in path:
        return out
    dev = get("/me/player/devices", None)
    devices = [d for d in ((dev.get("body") or {}).get("devices") or []) if isinstance(d, dict) and d.get("id")] \
        if isinstance(dev.get("body"), dict) else []
    if len(devices) == 1:
        return send({**(query or {}), "device_id": devices[0]["id"]})
    out = dict(out)
    out["devices"] = [{"id": d["id"], "name": d.get("name"), "type": d.get("type")} for d in devices]
    out["hint"] = ("No active Spotify device. Call again with query device_id set to one of these devices."
                   if devices else "No Spotify device is open: ask the user to open Spotify on their phone or "
                   "computer, then try again.")
    return out


def _send_resolved(connection: str, path: str, query: dict[str, Any] | None, method: str, body: Any, opener,
                   extra_headers: dict[str, Any] | None = None, account: str | None = None) -> dict[str, Any]:
    def get(p: str, q: dict[str, Any] | None) -> dict[str, Any]:
        return _send(connection, p, q, "GET", None, opener, None, account)

    out: dict[str, Any] = {}
    for fresh in (False, True):
        p, q, b, early, cached = resolve_ids(connection, path, query, body, account, get, fresh)
        if early is not None:
            if (early.get("error") or {}).get("code") == "not_connected":
                ids_forget(connection)
            return early
        out = _send(connection, p, q, method, b, opener, extra_headers, account)
        if (out.get("error") or {}).get("code") == "not_connected":
            ids_forget(connection)
            return out
        if not (cached and out.get("status") in (403, 404)):
            break
        ids_forget(connection)                       # a stale cached id: look it up again, once
    return _spotify_device(connection, path, method, query, out, get,
                           lambda q2: _send(connection, path, q2, method, body, opener, extra_headers, account))

# --------------------------------------------------------------------------- TC-5: big bodies spill to a file
# A provider can answer with megabytes (a repo list, a mailbox page). The model gets at most INLINE_BODY chars: for a JSON
# body a projection that is still valid JSON (every top-level key, the first items of each list with counts, long strings
# clipped), for any other body its head; the full body is written to $HERMES_HOME/cache/spillover and the result names
# it (read_file / search_files page it). Only the model-facing handle() does this: the id lookups and Duffel orders that
# call request() / _send() keep the full body. The body is the provider's response only, already scrubbed of the
# credential in _send; request headers are never written.
INLINE_BODY = 10_000
TEXT_HEAD = 8_000
SPILL_KEEP = 50
# (items per list, chars per string, nesting levels shown, keys per nested object), loosest first
_LADDER = ((50, 300, 6, 40), (30, 300, 6, 40), (20, 300, 6, 40), (20, 200, 5, 30), (10, 200, 5, 30), (10, 100, 4, 20),
           (8, 100, 4, 15), (5, 100, 4, 15), (5, 60, 3, 12), (3, 60, 3, 10), (2, 40, 3, 8), (1, 40, 2, 8), (1, 30, 2, 5))


class _Over(Exception):
    """The projection step went over its budget."""


def _clip(s: str, cap: int) -> str:
    return s if len(s) <= cap else f"{s[:cap]}... (+{len(s) - cap} chars)"


def _shape(v: Any, n: int, cap: int, depth: int, keys: int, room: list[int], top: bool = False) -> Any:
    """``v`` cut to one ladder step. ``room`` holds the chars left (a rough json.dumps count); raises _Over when spent,
    so a step never walks more of a huge body than fits."""
    if isinstance(v, dict) and depth > 0:
        room[0] -= 2
        shown = list(v.items()) if top else list(itertools.islice(v.items(), keys))
        out: dict[str, Any] = {}
        for k, x in shown:
            room[0] -= len(json.dumps(k)) + 4
            if room[0] < 0:
                raise _Over
            out[k] = _shape(x, n, cap, depth - 1, keys, room)
        if len(v) > len(shown):
            out["..."] = f"{len(v) - len(shown)} more keys"
            room[0] -= 30
        return out
    if isinstance(v, list) and depth > 0:
        room[0] -= 2
        items = [_shape(x, n, cap, depth - 1, keys, room) for x in v[:n]]
        room[0] -= 2 * len(items)
        if len(v) > n:
            items.append(f"... {len(v) - n} more items ({len(v)} in all)")
            room[0] -= 40
        if room[0] < 0:
            raise _Over
        return items
    if isinstance(v, dict):
        leaf: Any = f"{{... {len(v)} keys}}"
    elif isinstance(v, list):
        leaf = f"[... {len(v)} items]"
    else:
        leaf = _clip(v, cap) if isinstance(v, str) else v
    room[0] -= len(json.dumps(leaf)) + 2
    if room[0] < 0:
        raise _Over
    return leaf


def project(v: Any, limit: int = INLINE_BODY) -> Any:
    """A JSON value whose json.dumps is at most ``limit`` chars: the loosest _LADDER step that fits, else a skeleton
    (the top-level keys with each value summarised, fewer keys until it fits)."""
    for n, cap, depth, keys in _LADDER:
        try:
            out = _shape(v, n, cap, depth, keys, [limit], top=True)
        except _Over:
            continue
        if len(json.dumps(out)) <= limit:
            return out
    total = len(v) if isinstance(v, (dict, list)) else 0
    for keys in sorted({total, 64, 32, 16, 8, 4, 2, 1, 0}, reverse=True):
        try:
            out = _shape(v, 1, 30, 1, keys, [limit])
        except _Over:
            continue
        if len(json.dumps(out)) <= limit:
            return out
    return f"(a {type(v).__name__} too large to preview)"


def _spill_path(connection: str, data: str, ext: str) -> str | None:
    """Write ``data`` under $HERMES_HOME/cache/spillover (owner-only; the oldest beyond SPILL_KEEP are removed)."""
    d = Path(os.environ.get("HERMES_HOME", "/opt/data")) / "cache" / "spillover"
    name = re.sub(r"[^a-z0-9_-]", "_", connection.lower())[:40] or "api"
    digest = hashlib.sha256(data.encode("utf-8", "replace")).hexdigest()[:8]
    try:
        d.mkdir(parents=True, exist_ok=True)
        path = d / f"connected-{name}-{int(time.time() * 1000)}-{digest}.{ext}"
        path.write_text(data, encoding="utf-8")
        os.chmod(path, 0o600)
    except OSError:
        return None
    try:
        for old in sorted(d.glob("connected-*"), key=lambda q: q.stat().st_mtime)[:-SPILL_KEEP]:
            old.unlink(missing_ok=True)
    except OSError:
        pass
    return str(path)


def spill_large_body(connection: str, res: dict[str, Any]) -> dict[str, Any]:
    """The model-facing result: a ``body`` over INLINE_BODY chars goes to a file and is replaced by a compact projection
    (project() for JSON, the head for text) plus ``full_body``, a one-line pointer to the file."""
    body = res.get("body") if isinstance(res, dict) else None
    if body is None:
        return res
    text = body if isinstance(body, str) else None
    full = json.dumps(body)
    if len(full) <= INLINE_BODY:
        return res
    if text is not None:
        path = _spill_path(connection, text, "txt")
        head = text[:TEXT_HEAD]
        while len(json.dumps(head)) > INLINE_BODY - 100:   # non-ASCII and escapes grow in JSON
            head = head[:int(len(head) * 0.8)]
        preview: Any = f"{head}... (+{len(text) - len(head)} chars)"
    else:
        path = _spill_path(connection, json.dumps(body, ensure_ascii=False, indent=1), "json")
        preview = project(body)
    where = (f"is at {path}: read it with read_file (offset/limit) or search it with search_files" if path
             else "could not be saved: ask for less (a filter, fields or a smaller page size)")
    out = dict(res)
    out["body"] = preview
    out["full_body"] = f"`body` is a shortened preview; the full body ({len(full):,} chars) {where}."
    return out


def handle(params, **kwargs) -> str:
    del kwargs
    p = params or {}
    try:
        res = request(str(p.get("connection", "")), str(p.get("path", "")), str(p.get("method") or "GET"),
                      p.get("query") if isinstance(p.get("query"), dict) else None, p.get("body"),
                      extra_headers=p.get("headers") if isinstance(p.get("headers"), dict) else None,
                      account=str(p.get("account")) if p.get("account") else None)
    except client.AgentUnavailable as exc:
        res = {"ok": False, "error": {"code": "agent_unavailable", "message": str(exc)}}
    return json.dumps(spill_large_body(str(p.get("connection", "")), res))
