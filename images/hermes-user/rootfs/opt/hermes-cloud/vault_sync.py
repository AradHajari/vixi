"""Mirror the Connections tab → Saved site logins into upstream's model-blind browser vault.

  vault_sync.py   # stdin: {"logins": [{"site": "uber.com", "username": "a@b.c", "password": "…"}]}

Runs as the hermes user in Hermes' own venv (called by hermes-cloud-agent's connection applier). Upstream's
``browser_vault`` tool (tools/browser_vault_tool.py) lists items as handles + username and fills the password
straight into the page over CDP after an exact-origin check: the password never reaches the model, tool
results, logs or the session DB. Items this script owns carry the label prefix ``Hermes Cloud · ``; items the
user added any other way are never touched. Idempotent: unchanged logins are left alone; an empty list removes
ours. Prints a JSON summary without secrets.

Origins: a bare site ``uber.com`` becomes ``https://uber.com`` plus ``https://www.uber.com`` (the vault matches
origins exactly, so a login page on another subdomain, e.g. auth.uber.com, needs that exact host saved).
"""
from __future__ import annotations

import json
import os
import re
import sys
from urllib.parse import urlsplit

PREFIX = "Vixi AI · "
ADDED_PREFIX = "Vixi · "  # logins the user saved through the credential dialog; the Connections sync never touches them


def origins_for(site: str) -> list[str]:
    s = (site or "").strip()
    if not s:
        return []
    if "://" not in s:
        s = "https://" + s
    try:
        u = urlsplit(s)
        host = (u.hostname or "").lower().rstrip(".")
        if not host or u.scheme not in ("https", "http"):
            return []
        port = f":{u.port}" if u.port and u.port not in (80, 443) else ""
    except ValueError:  # junk like "http://[x" or a non-numeric port: one bad entry must not kill the whole sync
        return []
    out = [f"{u.scheme}://{host}{port}"]
    if not host.startswith("www.") and host.count(".") == 1:
        out.append(f"{u.scheme}://www.{host}{port}")
    return out


def identifier_type(username: str) -> str:
    u = username.strip()
    if "@" in u:
        return "email"
    if re.fullmatch(r"\+?[\d\s().-]{6,}", u):
        return "phone"
    return "username"


def sync(store, logins: list[dict]) -> dict:
    wanted: dict[tuple[str, str], tuple[str, str]] = {}
    for lg in logins:
        user, pw = str(lg.get("username") or "").strip(), str(lg.get("password") or "")
        if not user or not pw:
            continue
        for origin in origins_for(str(lg.get("site") or "")):
            wanted[(origin, user)] = (str(lg.get("site")).strip(), pw)
    ours = [m for m in store.list_items() if m.kind == "login" and m.label.startswith(PREFIX)]
    kept, removed, added = 0, 0, 0
    for m in ours:
        key = (m.origin, m.identifier or "")
        want = wanted.get(key)
        if want and store.resolve_secret(m.id).get("password") == want[1]:
            wanted.pop(key)
            kept += 1
            continue
        store.remove_item(m.id)
        removed += 1
    for (origin, user), (site, pw) in wanted.items():
        store.add_item("login", PREFIX + site, {"identifier_type": identifier_type(user), "identifier": user,
                                                "password": pw}, origin=origin)
        added += 1
    return {"kept": kept, "added": added, "removed": removed}


def add(store, logins: list[dict]) -> dict:
    """Add (or update the password of) logins saved through the credential dialog; nothing else is removed."""
    added = kept = updated = 0
    ours = [m for m in store.list_items() if m.kind == "login" and m.label.startswith(ADDED_PREFIX)]
    for lg in logins:
        user, pw = str(lg.get("username") or "").strip(), str(lg.get("password") or "")
        if not user or not pw:
            continue
        for origin in origins_for(str(lg.get("site") or "")):
            same = [m for m in ours if (m.origin, m.identifier or "") == (origin, user)]
            if same and store.resolve_secret(same[0].id).get("password") == pw:
                kept += 1
                continue
            for m in same:
                store.remove_item(m.id)
                updated += 1
            store.add_item("login", ADDED_PREFIX + str(lg.get("site")).strip(),
                           {"identifier_type": identifier_type(user), "identifier": user, "password": pw}, origin=origin)
            added += 1
    return {"kept": kept, "added": added, "updated": updated}


def main() -> int:
    try:
        data = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        print(json.dumps({"error": "invalid JSON on stdin"}))
        return 2
    logins = data.get("logins") if isinstance(data, dict) else None
    if not isinstance(logins, list):
        print(json.dumps({"error": "logins list required"}))
        return 2
    sys.path.insert(0, os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes"))
    from agent.vault_store import get_vault_store  # noqa: PLC0415
    rows = [x for x in logins if isinstance(x, dict)]
    fn = add if data.get("mode") == "add" else sync
    print(json.dumps(fn(get_vault_store(), rows)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
