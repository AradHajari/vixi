"""Least-privilege OAuth access (UX-CONN-6), the python side of packages/protocol/src/access.ts.

Connections start read-only; write capabilities are allowed one at a time, the first time Vixi needs them (the user
taps Allow on a card in the chat, ``connectors(action="connect", id, access)``). ``connected_api`` uses this module to
refuse a write the grant can't do before calling the provider (``needs_access``), instead of a raw 403.

The catalog part of ``packages/protocol/connections.json`` is embedded in ``oauth_access_table.py`` because the
instance image copies only this package (regenerate: ``python -m hermes_cloud.hermes_plugin.oauth_access sync
packages/protocol/connections.json``; a pytest checks they match). ``packages/protocol/oauth-access.vectors.json`` is
the parity suite both languages run. Stdlib only."""
from __future__ import annotations

import json
import re
import sys
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable

from .oauth_access_table import TABLE

SCOPE_PREFIXES = ("https://www.googleapis.com/auth/", "https://graph.microsoft.com/")
WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def norm_scope(s: str) -> str:
    v = s.strip()
    for p in SCOPE_PREFIXES:
        if v.lower().startswith(p.lower()):
            v = v[len(p):]
    return v.lower()


# English labels for the agent's messages; the same wording as the app's `app.connections.access.*` strings, so they
# read inside "Vixi needs permission to …".
LABELS = {
    "gmail_read": "read your email", "calendar_read": "see your calendar", "drive_read": "find and read your files",
    "gmail_send": "write and send email", "gmail_organize": "archive and label email", "calendar_edit": "add and change events",
    "mail_read": "read your email", "mail_send": "write and send email", "mail_organize": "archive and label email",
    "slack_read": "read your channels and messages", "slack_send": "send messages as you",
    "github_profile": "see your profile", "github_repos": "work in your private repos",
    "dropbox_read": "find and read your files", "dropbox_save": "save files",
    "linear_read": "see your issues", "linear_write": "change your issues", "todoist_read": "see your tasks", "todoist_write": "change your tasks",
    "atlassian_read": "read Jira and Confluence", "jira_write": "change Jira issues", "confluence_write": "edit Confluence pages",
    "figma_read": "see your files", "figma_comment": "comment on files", "reddit_read": "read Reddit", "reddit_post": "post and message as you",
    "x_read": "read your timeline", "x_post": "post as you", "airtable_read": "see your bases", "airtable_write": "change your records",
    "miro_read": "see your boards",
    "miro_write": "change your boards", "monday_read": "see your boards", "monday_write": "change your boards",
    "xero_read": "see your invoices and contacts", "xero_write": "create and change invoices and contacts",
    "tasks_edit": "see and change your tasks",
}


def definition(conn: str) -> dict[str, Any] | None:
    return TABLE.get(conn)


def label(cap: str) -> str:
    return LABELS.get(cap, cap.replace("_", " "))


def name(conn: str) -> str:
    return str((TABLE.get(conn) or {}).get("name") or conn)


def _unknown(granted: Iterable[str] | None) -> bool:
    return granted is None or "?" in granted


def expand(conn: str, granted: Iterable[str]) -> set[str]:
    d = TABLE.get(conn) or {}
    have = {norm_scope(s) for s in granted}
    implies = [(norm_scope(k), [norm_scope(x) for x in v]) for k, v in (d.get("implies") or {}).items()]
    changed = True
    while changed:
        changed = False
        for k, v in implies:
            if k in have:
                for s in v:
                    if s not in have:
                        have.add(s)
                        changed = True
    return have


def state(conn: str, granted: list[str] | None) -> list[dict[str, Any]]:
    d = TABLE.get(conn) or {}
    if _unknown(granted):
        return [{"id": a["id"], "on": True, "write": bool(a.get("write"))} for a in d.get("access", [])]
    have = expand(conn, granted or [])
    return [{"id": a["id"], "on": all(norm_scope(s) in have for s in a["scopes"]), "write": bool(a.get("write"))}
            for a in d.get("access", [])]


def capability_on(conn: str, granted: list[str] | None, cap: str) -> bool:
    return next((a["on"] for a in state(conn, granted) if a["id"] == cap), True)


@lru_cache(maxsize=256)
def _rx(p: str) -> re.Pattern[str]:
    return re.compile(p)


def for_request(conn: str, method: str, host: str, path: str, reactive: bool = False) -> str | None:
    """The write capability a request needs (catalog rules); ``reactive`` also maps any write to a connection's only
    write capability (only after the provider refused for a scope reason: Dropbox/Linear use POST for reads)."""
    m = method.upper()
    writes = [a for a in (TABLE.get(conn) or {}).get("access", []) if a.get("write")]
    for a in writes:
        for r in a.get("rules") or []:
            if m not in r["m"] or (r.get("h") and r["h"].lower() != host.lower()):
                continue
            if _rx(r["p"]).search(path):
                return a["id"]
    if reactive and len(writes) == 1 and m in WRITE_METHODS:
        return writes[0]["id"]
    return None


def for_scope(conn: str, scope: str) -> str | None:
    want = {norm_scope(s) for s in re.split(r"[\s,]+", scope or "") if s}
    for a in (TABLE.get(conn) or {}).get("access", []):
        if any(norm_scope(s) in want for s in a["scopes"]):
            return a["id"]
    return None


def write_ids(conn: str) -> list[str]:
    return [a["id"] for a in (TABLE.get(conn) or {}).get("access", []) if a.get("write")]


def granted_from(values: dict[str, str]) -> list[str] | None:
    """Scopes from a stored token response, exactly like control's ``grantedScopes`` (Slack: authed_user.scope)."""
    raw: Any = values.get("scope")
    if values.get("authed_user") is not None:
        au: Any = values.get("authed_user")
        if isinstance(au, str):
            try:
                au = json.loads(au)
            except ValueError:
                au = None
        nested = au.get("scope") if isinstance(au, dict) else None
        if isinstance(nested, str):
            raw = nested
    if not isinstance(raw, str) or not raw.strip():
        return None
    return sorted({norm_scope(s) for s in re.split(r"[\s,]+", raw) if s})


# --------------------------------------------------------------------------- table sync
def table_from_catalog(json_text: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for c in json.loads(json_text):
        if c.get("access"):
            out[c["id"]] = {"name": c["name"], "access": c["access"], **({"implies": c["implies"]} if c.get("implies") else {})}
    return out


def render_table_module(json_text: str) -> str:
    data = table_from_catalog(json_text)
    return ('"""GENERATED from packages/protocol/connections.json by `python -m hermes_cloud.hermes_plugin.oauth_access sync`. '
            'Do not edit."""\n'
            "import json\n\nTABLE = json.loads(r'''" + json.dumps(data, indent=1, ensure_ascii=False) + "''')\n")


def _main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[0] != "sync":
        print("usage: python -m hermes_cloud.hermes_plugin.oauth_access sync <packages/protocol/connections.json>", file=sys.stderr)
        return 2
    src = Path(argv[1]).read_text(encoding="utf-8")
    (Path(__file__).parent / "oauth_access_table.py").write_text(render_table_module(src), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
