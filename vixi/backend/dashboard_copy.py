"""Brand the prose in the dashboard API's data: what the web dashboard and the desktop app show from the backend.

The web dashboard's pages (Config, Keys, Channels, Plugins, Skills) and the desktop's settings read descriptions,
summaries and disclosures from these GET routes. They are assembled from many upstream sources (config schema,
``OPTIONAL_ENV_VARS``, platform and plugin manifests, the bundled plugin catalog, skill front matter), so they are
branded once, where they leave the server: one ASGI middleware, mounted by ``hermes_cli/web_server.py``.

Data only. Only the values of prose keys (``PROSE_KEYS``) and copyable command lines (``COMMAND_KEYS``) change, through the shared copy rules (groups ``all``,
``python`` and ``dashboard``, vixi/brand/copy-rules.json); keys, ids, names, titles, maintainers, env var names,
URLs and every other value are left alone. Unlike the rest of the Python layer this also reaches plugin-written
prose (catalog and manifest descriptions): it describes the product the user runs, which is Vixi.

The sign-in pages upstream renders as HTML (``/login`` and the ``/auth/*`` notices) go through the same middleware:
their copy and upstream's "Nous Research" wordmark (``auth_page``), so a cloud agent's sign-in page says Vixi.

Two Nous-only surfaces are dropped instead of reworded, as the desktop's switches drop them
(vixi/desktop/services.ts ``VIXI_SWITCHES.nousFreeTier``): the Nous free tier's sign-up secret on the Keys page and
its ``nous.guest`` config field.
"""

from __future__ import annotations

import json
import re
from typing import Any, Callable

from vixi.backend.brand import catalog_official, rebrand_text

_SCOPES = ("all", "python", "dashboard")

# Keys whose string values are prose people read (a list of strings under one counts too).
PROSE_KEYS = frozenset({
    "description", "summary", "disclosure", "known_issues", "capability_summary", "disconnect_hint", "label",
    "blocked_reason", "reason", "hint", "note", "warning", "help",
})

# Nous free tier (VIXI_SWITCHES.nousFreeTier off): its gated sign-up secret and the guest-mode switch.
HIDDEN_ENV_VARS = frozenset({"HERMES_ANON_API_SECRET"})
HIDDEN_CONFIG_FIELDS = frozenset({"nous.guest"})
# The Nous Portal provider (``nousPortal`` off, vixi/backend/nous_portal.py): its env settings, unless one is set.
NOUS_PORTAL_ENV_VARS = frozenset({"NOUS_BASE_URL"})


# Keys whose values are a command line the user copies into a terminal (the provider sign-in cards' "Run this
# command": ``hermes auth add anthropic``). ``vixi`` runs the same entry point as ``hermes`` wherever it is
# installed, so the command names the CLI the user knows; any other program (``claude setup-token``) is kept.
COMMAND_KEYS = frozenset({"cli_command"})


# Keys whose values name the record they sit in (a plugin's title, its maintainer). In a third-party record a
# name that holds a brand word is a proper name: the record's own prose keeps it as published, so "The Hermes
# Gazette" stays under a "Hermes Gazette" title while "your Hermes agent" in the same text still becomes "your
# Vixi agent". The product's own entries (copy-rules.json ``catalog_official``) are branded whole, titles too.
NAME_KEYS = ("title", "display_name", "name", "maintainer")
TITLE_KEYS = frozenset({"title", "display_name"})
_BRAND_WORD = re.compile(r"Hermes|Nous")


def is_official(record: dict) -> bool:
    """Whether a catalog record is the product's own: an official or bundled plugin, a built-in or optional
    skill, or one the upstream project maintains."""
    sources, maintainers = catalog_official()
    return (any(record.get(k) in sources for k in ("tier", "source"))
            or any(record.get(k) in maintainers for k in ("maintainer", "author")))


def record_names(record: dict) -> tuple[str, ...]:
    """The proper names a third-party record gives itself that carry a brand word, longest first; none for the
    product's own entries."""
    if is_official(record):
        return ()
    names = {v.strip() for k in NAME_KEYS if isinstance(v := record.get(k), str) and _BRAND_WORD.search(v)}
    return tuple(sorted((n for n in names if n), key=len, reverse=True))


def dashboard_text(text: str, keep: tuple[str, ...] = ()) -> str:
    """Brand one piece of dashboard prose; each name in ``keep`` is left exactly as written."""
    if not keep or not any(name in text for name in keep):
        return rebrand_text(text, scopes=_SCOPES)
    names = sorted(keep, key=len, reverse=True)  # "Hermes Gazette Pro" before "Hermes Gazette"
    parts = re.split("(" + "|".join(map(re.escape, names)) + ")", text)
    return "".join(part if i % 2 else rebrand_text(part, scopes=_SCOPES) for i, part in enumerate(parts))


def vixi_command(command: str) -> str:
    return "vixi" + command[len("hermes"):] if command == "hermes" or command.startswith("hermes ") else command


def brand_prose(value: Any, key: str = "", *, skip: tuple[str, ...] = (), keep: tuple[str, ...] = ()) -> Any:
    """``value`` with every prose field branded (except keys in ``skip``), in place for containers; keys are
    never touched, and a record's own proper names (``record_names``) are kept in its prose and below it. An
    official record's title is branded as well."""
    if isinstance(value, dict):
        keep = tuple(dict.fromkeys(record_names(value) + keep))
        prose = PROSE_KEYS | TITLE_KEYS if is_official(value) else PROSE_KEYS
        for k, item in value.items():
            if k in skip:
                continue
            if isinstance(item, str):
                if k in prose:
                    value[k] = dashboard_text(item, keep)
                elif k in COMMAND_KEYS:
                    value[k] = vixi_command(item)
            else:
                brand_prose(item, k, skip=skip, keep=keep)
    elif isinstance(value, list):
        for i, item in enumerate(value):
            if isinstance(item, str):
                if key in PROSE_KEYS:
                    value[i] = dashboard_text(item, keep)
            else:
                brand_prose(item, key, skip=skip, keep=keep)
    return value


def _env(data: Any) -> Any:
    if isinstance(data, dict):
        for name in HIDDEN_ENV_VARS:
            data.pop(name, None)
        from vixi.backend.nous_portal import hidden as nous_portal_hidden

        if nous_portal_hidden():
            for name in NOUS_PORTAL_ENV_VARS:
                row = data.get(name)
                if not (isinstance(row, dict) and row.get("is_set")):
                    data.pop(name, None)
    return brand_prose(data)


def _config_schema(data: Any) -> Any:
    fields = data.get("fields") if isinstance(data, dict) else None
    if isinstance(fields, dict):
        for name in HIDDEN_CONFIG_FIELDS:
            fields.pop(name, None)
    return brand_prose(data)


def _plugin_catalog(data: Any) -> Any:
    """Catalog entries: their prose, and the install prompt's summary (``entry_capability_summary``) after its
    leading ``name (tier, maintained by X)``, so the summary names the plugin and its maintainer as the row does."""
    entries = data.get("entries") if isinstance(data, dict) else None
    for entry in entries if isinstance(entries, list) else ():
        summary = entry.get("capability_summary") if isinstance(entry, dict) else None
        if not isinstance(summary, str):
            continue
        head = f"{entry.get('name')} ({entry.get('tier')}, maintained by {entry.get('maintainer')})"
        keep = record_names(entry)
        entry["capability_summary"] = (head + dashboard_text(summary[len(head):], keep) if summary.startswith(head)
                                       else dashboard_text(summary, keep))
    return brand_prose(data, skip=("capability_summary",))


# GET routes whose JSON carries backend prose, and how each is branded.
ROUTES: dict[str, Callable[[Any], Any]] = {
    "/api/config/schema": _config_schema,
    "/api/env": _env,
    "/api/messaging/platforms": brand_prose,
    "/api/dashboard/plugins": brand_prose,
    "/api/dashboard/plugins/hub": brand_prose,
    "/api/dashboard/plugins/catalog": _plugin_catalog,
    "/api/skills": brand_prose,
    "/api/skills/hub/sources": brand_prose,
    "/api/tools/toolsets": brand_prose,
    "/api/providers/oauth": brand_prose,
    "/api/portal": brand_prose,
}


# The sign-in pages upstream renders as HTML (hermes_cli/dashboard_auth/login_page.py): ``/login`` (a cloud agent's
# visitor lands there when a session expires or a sign-in round trip fails) and the notice pages ``/auth/*`` answers
# with. Upstream's wordmark is the words "Nous" and "Research" around a dot; the rest is the shared copy rules.
_WORDMARK = re.compile(r'Nous\s*<span class="dot"></span>\s*Research')


def auth_page(html: str) -> str:
    """Brand one sign-in page: the wordmark, then its copy (title, subtitle, notices)."""
    return rebrand_text(_WORDMARK.sub("Vixi", html), scopes=_SCOPES)


def _path(scope: dict) -> str:
    path = scope.get("path", "")
    root = scope.get("root_path", "")
    if root and path.startswith(root):
        path = path[len(root):]
    return path.rstrip("/") or "/"


def _route(scope: dict) -> Callable[[Any], Any] | None:
    if scope.get("type") != "http" or scope.get("method") != "GET":
        return None
    return ROUTES.get(_path(scope))


def _html_route(scope: dict) -> bool:
    if scope.get("type") != "http" or scope.get("method") != "GET":
        return False
    path = _path(scope)
    return path == "/login" or path.startswith("/auth/")


class DashboardCopyMiddleware:
    """Pure ASGI: buffers only the routes in ``ROUTES`` (small JSON bodies) and the sign-in pages (small HTML),
    passes everything else through."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        transform = _route(scope)
        html_page = transform is None and _html_route(scope)
        if transform is None and not html_page:
            await self.app(scope, receive, send)
            return

        start: dict | None = None
        chunks: list[bytes] = []

        async def capture(message: dict) -> None:
            nonlocal start
            if message["type"] == "http.response.start":
                start = message
                return
            if message["type"] != "http.response.body" or start is None:
                await send(message)
                return
            chunks.append(message.get("body", b""))
            if message.get("more_body"):
                return
            body = b"".join(chunks)
            headers = list(start.get("headers", []))
            content_type = next((v for k, v in headers if k.lower() == b"content-type"), b"")
            encoded = any(k.lower() == b"content-encoding" for k, _ in headers)
            if html_page and content_type.startswith(b"text/html") and not encoded:
                body = auth_page(body.decode("utf-8")).encode("utf-8")
                headers = [(k, v) for k, v in headers if k.lower() != b"content-length"]
                headers.append((b"content-length", str(len(body)).encode("ascii")))
            elif (transform is not None and start.get("status") == 200
                  and content_type.startswith(b"application/json") and not encoded):
                try:
                    body = json.dumps(transform(json.loads(body)), ensure_ascii=False,
                                      separators=(",", ":")).encode("utf-8")
                except ValueError:
                    pass
                headers = [(k, v) for k, v in headers if k.lower() != b"content-length"]
                headers.append((b"content-length", str(len(body)).encode("ascii")))
            await send({**start, "headers": headers})
            await send({"type": "http.response.body", "body": body})

        await self.app(scope, receive, capture)
