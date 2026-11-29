"""``connectors`` tool: what the user connected, which tool uses each, setup guides, and requests for missing services
(REBUILD-PLAN §2.2, D2 §6.5). Replaces the per-connection guides that used to live in the session prompt section:
the section now only names what is connected; the recipes are capability-tree leaves (``accounts-<family>`` etc.) named
by each connection's ``setupGuide`` (packages/protocol/connections.json ``setup_guide``; old names mapped by LEGACY_GUIDES).

Actions:
- ``connect`` (id, reason, access?): a Connect / Reconnect card for that connection right in the chat (same sign-in as
  the Connections tab); with ``access`` (accounts start read-only, UX-CONN-6) an Allow card for that one capability on a
  connected account; when the user finishes, the card sends ``[connection <id>] connected …`` and ``pre_llm_call`` tells
  the model to continue the task (docs/qa/2026-10-29/fixes/connect-card-in-chat.md);
- ``list``: every configured connection ``{id, name, kind, state, account, tool, capabilities, setup_guide}`` + the
  user's own browsers; ``status`` (id): one connection, and for ``custom_api`` a live probe (one GET on the base URL);
- ``request`` (id = service name, reason, url?): a service already in the catalog gets the Connect card; anything else
  is filed with control as a connector request, with what to do meanwhile;
- ``setup_guide`` (id): the leaf to open with ``skill_find(path=...)`` plus its "Setup guide" section for the user.
``pre_llm_call`` (registered through the plugin's single hook in __init__.py): the continuation line becomes "continue the
task with the now-live connection", and a "Connections changed since earlier in this chat" note is added whenever the
live list differs from what this session was last told (the prompt section is frozen per session).
Stdlib only (runs inside the gateway)."""
from __future__ import annotations

import json
import os
import re
import tempfile
import time
from pathlib import Path
from typing import Any

from . import client, connected, oauth_access

try:
    from . import skills
except ImportError:  # pragma: no cover - the plugin package always has it; keeps the module importable standalone
    skills = None  # type: ignore

SCHEMA = {
    "name": "connectors",
    "description": (
        "The user's connected accounts, APIs, site logins and devices (the Connections tab in the Vixi app is the source "
        "of truth; never manage_connections). action=\"connect\" with id (+ reason): shows the user a Connect button "
        "(Reconnect when the sign-in broke or a permission is missing) right here in the chat, using the same sign-in as "
        "the Connections tab; accounts start read-only, so with access=<capability> (from needs_access or ask_first) it "
        "shows an Allow button for that one capability. Telegram gets a guided setup with no token or code. Use it whenever a task needs an account that is not connected, needs_attention, or a call "
        "says a permission is missing. After it, write one short line (no steps, no menu paths, never ask for a token in "
        "chat) and end your turn: when they finish, a `[connection <id>] …` message arrives and you continue the task. "
        "action=\"list\": each connection with its state, account, the TOOL that uses it "
        "(connected_api, shopify_*, user_browser_*, whatsapp_*, nodes/computer_use...), capabilities and setup_guide (a leaf: "
        "skill_find(path=<it>) for the exact calls). action=\"status\" with id: one connection. "
        "action=\"request\" with id=<service name> and reason: the user wants a service Vixi has no connector for; files a "
        "request and returns what to offer meanwhile (custom_api, a site login, the user's Mac). action=\"setup_guide\" with "
        "id: the setup steps for that connection. Call list before using an account you were not told is connected."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["list", "status", "connect", "request", "setup_guide"]},
            "id": {"type": "string", "description": "Connection id (google, slack, custom_api...) or, for request, the service name."},
            "access": {"type": "string", "description": "connect: one capability to allow on a connected account (e.g. "
                                                   "gmail_send), from a needs_access result or ask_first; the card says Allow."},
            "reason": {"type": "string", "description": "connect: one short sentence the user sees on the card (their "
                                                   "language); request: why they need it."},
            "url": {"type": "string", "description": "request: the service's website, if known."},
        },
        "required": ["action"],
    },
}

ACTIVE = ("connected", "needs_attention")
# Which tool reaches a connection; everything else is connected_api with that connection id.
TOOLS = {
    "shopify": "shop_context, then the shopify_* tools (never connected_api); read the shopify skill first",
    "whatsapp": "whatsapp_chats / whatsapp_read / whatsapp_find_contact / whatsapp_send",
    "telegram_account": "telegram_chats / telegram_read / telegram_find_contact / telegram_send",
    "telegram": ("the user chats with Vixi through their own private bot; to set it up call connectors(action=\"connect\", "
                 "id=\"telegram\"); telegram_bot_pair(code) only for an older bot that shows paired: false"),
    "signal": "signal_* tools",
    "computers": "nodes_list, then node_run / node_read_file / node_write_file / node_put_file / node_list_files; apps: computer_use",
    "chrome": "user_browser_* tools (the user's real browser and logins)",
    "safari": "user_browser_* tools (the user's real browser and logins)",
    "claude_code": "node_run `claude -p \"…\"` on the user's computer (nodes_list first)",
    "codex": "node_run `codex exec \"…\"` on the user's computer (nodes_list first)",
    "site_logins": "browser_vault(action=\"list\" / \"fill\") on the site's login page in the cloud browser",
    "payment_methods": "request_payment (the user approves in the Vixi app)",
    "duffel": "connected_api connection=\"duffel\" for search; booking only through request_payment",
}
GUIDES = {
    "google": "accounts-google",
    "google_classroom": "accounts-google",
    "microsoft": "accounts-microsoft",
    "slack": "accounts-slack",
    "spotify": "accounts-music",
    "github": "accounts-code-hosting",
    "youtube": "accounts-google",
    "notion": "accounts-notion",
    "discord": "accounts-slack",
    "dropbox": "accounts-storage",
    "linear": "accounts-trackers",
    "todoist": "accounts-trackers",
    "zoom": "accounts-more-apps",
    "atlassian": "accounts-trackers",
    "gitlab": "accounts-code-hosting",
    "figma": "accounts-more-apps",
    "strava": "accounts-more-apps",
    "reddit": "accounts-more-apps",
    "box": "accounts-storage",
    "asana": "accounts-trackers",
    "x": "accounts-more-apps",
    "airtable": "accounts-crm",
    "calendly": "accounts-crm",
    "hubspot": "accounts-crm",
    "oura": "accounts-more-apps",
    "miro": "accounts-more-apps",
    "canva": "accounts-more-apps",
    "home_assistant": "accounts-more-apps",
    "trello": "accounts-trackers",
    "readwise": "accounts-more-apps",
    "salesforce": "accounts-crm",
    "quickbooks": "accounts-business",
    "xero": "accounts-business",
    "pipedrive": "accounts-crm",
    "mailchimp": "accounts-business",
    "intercom": "accounts-business",
    "monday": "accounts-trackers",
    "clickup": "accounts-trackers",
    "docusign": "accounts-crm",
    "typeform": "accounts-crm",
    "sendgrid": "accounts-business",
    "stripe": "accounts-business",
    "shopify": "store-ops",
    "zendesk": "accounts-business",
    "twilio": "accounts-business",
    "telegram": "messaging-chats",
    "whatsapp": "messaging-chats",
    "telegram_account": "messaging-chats",
    "signal": "messaging-chats",
    "canvas": "grade-from-lms",
    "duffel": "payments-flights",
    "claude_code": "computer-files-shell",
    "codex": "computer-files-shell",
    "site_logins": "browser-sign-in",
    "custom_api": "accounts-custom-api",
    "computers": "computer-apps",
    "chrome": "browser-my-browser",
    "safari": "browser-my-browser",
}
# Control's connection list (packages/protocol/connections.json setup_guide) still names the old leaves.
LEGACY_GUIDES = {"connectors-google": "accounts-google", "connectors-microsoft": "accounts-microsoft",
                 "connectors-slack": "accounts-slack", "connectors-spotify": "accounts-music",
                 "connectors-github": "accounts-code-hosting", "connectors-notion": "accounts-notion",
                 "connectors-dropbox": "accounts-storage", "connectors-linear": "accounts-trackers",
                 "connectors-more-apps": "accounts-more-apps", "connectors-crm": "accounts-crm",
                 "connectors-business": "accounts-business", "connectors-messaging": "messaging-chats",
                 "connectors-duffel": "payments-flights", "connectors-devices": "computer-files-shell",
                 "connectors-site-login": "browser-sign-in", "connectors-custom-api": "accounts-custom-api",
                 "connectors": "accounts-overview", "shopify": "store-ops"}
MEANWHILE = ("Meanwhile: an API the user holds a key for works through the Custom API connection (skill_find(path=\"accounts/custom-api\")); "
             "a website login works through Saved site logins and the browser (skill_find(path=\"browser/sign-in\")); a Mac "
             "app's data (Bear, Things, Apple Notes) can be reached with computer_use on the user's paired Mac "
             "(skill_find(path=\"computer/apps\")).")
# Names people use for a service that is one of the catalog's connections ("Google Calendar" is google).
ALIASES = {"gmail": "google", "google calendar": "google", "gcal": "google", "google drive": "google", "gdrive": "google",
           "google mail": "google", "outlook": "microsoft", "office 365": "microsoft", "microsoft 365": "microsoft",
           "onedrive": "microsoft", "teams": "microsoft", "microsoft teams": "microsoft", "jira": "atlassian",
           "confluence": "atlassian", "twitter": "x", "zoom meetings": "zoom", "google classroom": "google_classroom"}
REASON_MAX = 140


def _tool(cid: str) -> str:
    return TOOLS.get(cid) or f'connected_api connection="{cid}"'


def _row(c: dict[str, Any]) -> dict[str, Any]:
    cid = str(c.get("id") or "")
    out = {"id": cid, "name": c.get("name") or cid, "kind": c.get("connectorKind") or c.get("kind"), "state": c.get("state"),
           "account": c.get("account"), "tool": SITE_ACCOUNT_TOOL if _is_site_account(c) else _tool(cid),
           "capabilities": c.get("capabilities") or [],
           "setup_guide": guide_for(c)}
    if c.get("state") == "needs_attention":
        out["note"] = f"sign-in broken: connectors(action=\"connect\", id=\"{cid}\") shows a Reconnect button"
    elif c.get("needsReconnect"):
        out["note"] = f"missing permissions: connectors(action=\"connect\", id=\"{cid}\") if a call is refused"
    # Least privilege (UX-CONN-6): what the grant allows now, and what to ask for (one Allow tap) when a task needs it.
    access = [a for a in c.get("access") or [] if isinstance(a, dict)]
    if access:
        out["access"] = [a["id"] for a in access if a.get("on")]
        off = [a["id"] for a in access if not a.get("on")]
        if off:
            out["ask_first"] = off
    return out


def _browsers(rows: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    out = []
    for b in rows or []:
        kind = str((b.get("browser") or {}).get("kind") or "browser")
        out.append({"id": f"browser:{kind}", "name": b.get("name") or kind.title(), "kind": "device",
                    "state": "connected" if b.get("online") else "offline", "account": None,
                    "tool": "user_browser_* tools (their real logins; not the cloud browser_* tools)",
                    "capabilities": ["browser"], "setup_guide": _guide("browser-my-browser")})
    return out


def listing(fetch=None, fetch_browsers=None) -> dict[str, Any]:
    conns = (fetch or client.connections_list)()
    if conns is None:
        return {"ok": False, "error": {"code": "unavailable", "message": (
            "The connection list is unavailable right now. For an account the user connected, try connected_api; a "
            "not_connected result already shows the user a Connect button (or call connectors(action=\"connect\", id)).")}}
    try:
        browsers = (fetch_browsers or client.browsers_list)()
    except Exception:  # noqa: BLE001
        browsers = None
    rows = [_row(c) for c in conns if isinstance(c, dict) and c.get("configured") is not False and c.get("kind") != "device_only"]
    rows = _browsers(browsers) + rows
    connected = [r for r in rows if r["state"] in ACTIVE]
    off = [r["id"] for r in rows if r["state"] not in ACTIVE and not r["id"].startswith("browser:")]
    return {"ok": True, "connected": connected, "not_connected": off,
            "next": ("skill_find(path=<setup_guide>) for a connection's recipes; connectors(action=\"connect\", id) for one "
                     "in not_connected; connectors(action=\"request\", id, reason) for a service not listed.")}


def _guide(name: str | None) -> str | None:
    """A guide leaf (control's legacy name, a leaf name or a path) -> its path in the capability tree (``accounts/google``),
    the form skill_find, the branch listings and the system prompt's index all use. Unknown names pass through."""
    if not name:
        return None
    name = LEGACY_GUIDES.get(name, name)
    return (skills.path_of(name) if skills else None) or name


SITE_ACCOUNT_TOOL = ("a store/service account (docs/SHOPPING.md): use the user's own browser where they are signed in "
                     "(user_browser_*), else the cloud browser with browser_vault(action=\"fill\") on its sign-in page; "
                     "no API (never connected_api); pay through request_payment with merchant_account")
SITE_ACCOUNT_GUIDES = {"ubereats": "shopping-delivery", "uber": "shopping-delivery", "lyft": "shopping-delivery",
                       "doordash": "shopping-delivery", "skipthedishes": "shopping-delivery", "grubhub": "shopping-delivery",
                       "instacart": "shopping-delivery", "facebook_marketplace": "shopping-marketplace-buy",
                       "kijiji": "shopping-marketplace-buy", "craigslist": "shopping-marketplace-buy",
                       "offerup": "shopping-marketplace-buy", "autotrader": "shopping-cars", "zillow": "shopping-real-estate",
                       "realtor_ca": "shopping-real-estate",
                       "linkedin": "messaging-linkedin", "instagram": "messaging-outreach"}


SITE_ACCOUNT_TOOL_SHORT = "site account: their own browser (signed in) or browser_vault in the cloud browser, no API"


def _is_site_account(c: dict[str, Any]) -> bool:
    return (c.get("connectorKind") or c.get("kind")) == "site_account"


def tool_for(c: dict[str, Any], short: bool = False) -> str:
    """Which tool reaches one connection row (store accounts have no API: the browser)."""
    if _is_site_account(c):
        return SITE_ACCOUNT_TOOL_SHORT if short else SITE_ACCOUNT_TOOL
    return _tool(str(c.get("id") or ""))


def guide_for(c: dict[str, Any]) -> str | None:
    """The guide path for one connection row from control (its own setupGuide, else ours by id)."""
    cid = str(c.get("id") or "")
    if _is_site_account(c) and not (c.get("setupGuide") or c.get("setup_guide")):
        return _guide(SITE_ACCOUNT_GUIDES.get(cid, "shopping-find-best"))
    return _guide(c.get("setupGuide") or c.get("setup_guide") or GUIDES.get(cid))


def guide_text(skill_id: str) -> str | None:
    """The "Setup ..." section of a leaf in the live tree (empty when the leaf has none)."""
    if not skills or not re.fullmatch(r"[a-z0-9-]+(/[a-z0-9-]+)*", skill_id or ""):
        return None
    tree = skills.live().tree()
    path = tree.resolve(_guide(skill_id) or "")
    if path is None or tree.nodes[path]["kind"] != "leaf":
        return None
    m = re.search(r"^## Setup[^\n]*\n(.*?)(?=^## |\Z)", tree.nodes[path]["text"] + "\n", re.M | re.S)
    return m.group(1).strip() if m else ""


def handle(params, **kwargs) -> str:
    del kwargs
    p = params or {}
    action = str(p.get("action") or "list").lower()
    cid = str(p.get("id") or "").strip()
    try:
        if action == "list":
            return json.dumps(listing())
        if action == "status":
            if not cid:
                return json.dumps({"ok": False, "error": {"code": "invalid", "message": "id is required"}})
            lst = listing()
            if not lst.get("ok"):
                return json.dumps(lst)
            row = next((r for r in lst["connected"] if r["id"] == cid), None)
            if row is None:
                state = "not_connected" if cid in lst["not_connected"] else "unknown"
                return json.dumps({"ok": True, "id": cid, "state": state, "hint": (
                    f"connectors(action=\"connect\", id=\"{cid}\") shows the user a Connect button." if state == "not_connected"
                    else "No such connection; connectors(action=\"request\") if the user needs it.")})
            if cid == "custom_api":   # a wrong header template or key shows up now, not on the first real call
                row = {**row, "probe": connected.probe_custom_api(str(p.get("account")) if p.get("account") else None)}
            return json.dumps({"ok": True, **row})
        if action == "connect":
            if not cid:
                return json.dumps({"ok": False, "error": {"code": "invalid", "message": "id is required"}})
            access = str(p.get("access") or "").strip() or None
            return json.dumps(connect_ask(cid, str(p.get("reason") or ""), access=access, conns=client.connections_list(fresh=True)))
        if action == "request":
            reason = str(p.get("reason") or "").strip()
            if not cid or not reason:
                return json.dumps({"ok": False, "error": {"code": "invalid", "message": "id (the service name) and reason are required"}})
            conns = client.connections_list()
            match = catalog_match(cid, conns)
            if match:
                return json.dumps(connect_ask(match, reason, conns=conns))
            res = client.connector_request(cid, reason, str(p.get("url") or "") or None)
            if not res.get("ok"):
                return json.dumps(res)
            return json.dumps({"ok": True, "request": res.get("request"), "created": res.get("created"),
                               "message": request_message(cid, res.get("notify"))})
        if action == "setup_guide":
            if not cid:
                return json.dumps({"ok": False, "error": {"code": "invalid", "message": "id is required"}})
            lst = listing()
            skill = None
            if lst.get("ok"):
                rows = lst["connected"] + [{"id": i} for i in lst["not_connected"]]
                conns = client.connections_list() or []
                skill = guide_for(next((c for c in conns if c.get("id") == cid), {"id": cid}))
                del rows
            if not skill:
                return json.dumps({"ok": False, "error": {"code": "no_guide", "message": f"no setup guide for {cid!r}; skill_find(query=\"{cid}\")"}})
            return json.dumps({"ok": True, "id": cid, "skill": skill, "setup_guide": guide_text(skill) or "",
                               "next": f"skill_find(path=\"{skill}\") for the tool recipes."})
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": "action must be list, status, connect, request or setup_guide"}})
    except client.AgentUnavailable as exc:
        return json.dumps({"ok": False, "error": {"code": "agent_unavailable", "message": str(exc)}})


# --------------------------------------------------------------------------- Connect card
def _norm(s: Any) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[_\-.]+", " ", str(s or "").strip().lower()))


# Catalog names that Title Case gets wrong (packages/protocol/connections.json), for the fallback row only.
FALLBACK_NAMES = {"whatsapp": "WhatsApp", "telegram_account": "Telegram account", "github": "GitHub", "gitlab": "GitLab",
                  "hubspot": "HubSpot", "youtube": "YouTube", "linkedin": "LinkedIn", "custom_api": "Custom API",
                  "quickbooks": "QuickBooks"}


def _fallback_row(cid: str) -> dict[str, Any] | None:
    """The list is unavailable: still name a known connection so a failing call can show its card."""
    if cid in GUIDES or cid in getattr(connected, "PROVIDERS", {}):
        return {"id": cid, "name": FALLBACK_NAMES.get(cid) or cid.replace("_", " ").title(), "state": "not_connected"}
    return None


def _access_on(row: dict[str, Any], access: str) -> bool:
    return any(isinstance(a, dict) and a.get("id") == access and a.get("on") for a in row.get("access") or [])


def connect_ask(cid: str, reason: str | None = None, *, need: str | None = None, access: str | None = None,
                conns: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """The ``connect`` action: a card ask (``result["connect"]``) for a connection that is not live, or why there is none.

    ``need`` set by the caller (connected_api: a 401 or a refused permission) always yields a card for a configured
    connection, even when the (cached) list still says connected."""
    cid = str(cid or "").strip().lower()
    if conns is None:
        try:
            conns = client.connections_list()
        except Exception:  # noqa: BLE001 - fail soft to the fallback row
            conns = None
    row = next((c for c in conns or [] if isinstance(c, dict) and c.get("id") == cid), None)
    if row is None and conns is None:
        row = _fallback_row(cid)
    if row is None:
        return {"ok": False, "error": {"code": "unknown_connection", "message": (
            f"No connector named {cid!r}; connectors(action=\"request\", id, reason) files one.")}}
    name = str(row.get("name") or cid)
    state = str(row.get("state") or "not_connected")
    if row.get("configured") is False or row.get("kind") == "device_only":
        return {"ok": True, "state": "unavailable", "message": (
            f"{name} can't be connected on this Vixi yet; offer another way (Custom API, a site login).")}
    if access is not None:
        caps = [str(a["id"]) for a in (oauth_access.definition(cid) or {}).get("access", [])]
        if access not in caps:
            return {"ok": False, "error": {"code": "invalid", "message": (
                f"{name} has no access called {access!r}" + (f"; one of: {', '.join(caps)}." if caps else "."))}}
        if state != "connected":
            access = None  # connect first: a first connect asks for read access, the write is asked for on the retry
        elif need is None and _access_on(row, access):
            return {"ok": True, "state": "connected", "account": row.get("account"), "access": access,
                    "message": "Already allowed; use it now."}
        elif need is None:
            need = "permission"
    if need is None and state == "connected" and cid in BROWSER_IDS and not _browser_online(cid):
        # S9 (owner PDF p3): control lists a browser as connected while any paired one exists, so a stale "Chrome on Mac"
        # made this say "Already connected" and the user never got a button. No browser of that kind online: Reconnect.
        need = "reconnect"
        reason = reason or f"Your {name} extension isn't connected right now. Reconnect it to let Vixi use your {name}."
    if need is None and state == "connected" and not row.get("needsReconnect"):
        return {"ok": True, "state": "connected", "account": row.get("account"), "message": "Already connected; use it now."}
    if need not in ("connect", "reconnect", "permission"):
        need = "reconnect" if state == "needs_attention" else "permission" if row.get("needsReconnect") else "connect"
    ask: dict[str, Any] = {"id": cid, "name": name, "need": need}
    if access and need == "permission":
        ask["access"] = access
    why = re.sub(r"\s+", " ", str(reason or "")).strip()[:REASON_MAX]
    if why:
        ask["reason"] = why
    out: dict[str, Any] = {"ok": True, "state": state, "connect": ask}
    button = "Connect" if need == "connect" else "Allow" if ask.get("access") else "Reconnect"
    link = row.get("connectUrl")
    if link and ask.get("access"):  # the web page opens that connection's Permissions sheet
        link = f"{link}{'&' if '?' in link else '?'}access={ask['access']}"
    if link and _messaging_platform():
        out["link"] = link
        out["message"] = (f"This chat can't show buttons: send the user this link to {button.lower()} {name}: {link} . "
                          "Ask them to tell you when they're done, then continue the task.")
    else:
        out["message"] = (f"The user sees a {button} button for {name} in the chat. Say one short line and end your turn; "
                          f"continue when the [connection {cid}] message arrives.")
    return out


BROWSER_IDS = ("chrome", "safari")


def _browser_online(cid: str) -> bool:
    """A browser of that kind (chrome = any Chromium) is online now. Unknown (the list is unavailable): True, so a
    working browser never gets a needless Reconnect card."""
    try:
        rows = client.browsers_list()
    except Exception:  # noqa: BLE001
        return True
    if rows is None:
        return True
    for b in rows:
        kind = str((b.get("browser") or {}).get("kind") or "chrome").lower()
        if (kind == "safari") == (cid == "safari") and b.get("online"):
            return True
    return False


def with_card(res: dict[str, Any], cid: str, need: str, says: str) -> dict[str, Any]:
    """A failed tool result plus the Connect card for ``cid``: what every tool that hits a missing, broken or
    under-permitted connection returns (connected_api, whatsapp_*, telegram_*, user_browser_*), so the user gets a
    button and the model never invents a menu path. ``says`` tells the model (``{name}`` = the connection's name): it
    becomes the error message for need "connect" (the tool's own text adds nothing) and the hint otherwise. On Telegram /
    WhatsApp, where no card renders, the hint is the "send the user this link" message instead. When no card can be
    shown (the connection is not configured on this Vixi, or device-only) the hint says so and what to offer instead,
    so the model still never invents a menu path."""
    try:
        full = connect_ask(cid, need=need)
    except Exception:  # noqa: BLE001 - the error still reaches the model, just without a card
        return res
    ask = full.get("connect")
    if not ask:
        if full.get("state") == "unavailable" and full.get("message"):
            return {**res, "hint": full["message"]}
        return res
    out = {**res, "connect": ask}
    text = says.replace("{name}", str(ask.get("name") or cid))
    if full.get("link"):
        out["link"], out["hint"] = full["link"], full.get("message")
    elif need == "connect" and isinstance(res.get("error"), dict):
        out["error"] = {**res["error"], "message": text}
    else:
        out["hint"] = text
    return out


def _messaging_platform() -> bool:
    try:
        from . import messaging
        return messaging._session_platform() in ("telegram", "whatsapp")
    except Exception:  # noqa: BLE001
        return False


def catalog_match(service: str, conns: list[dict[str, Any]] | None) -> str | None:
    """The configured catalog connection a requested service names ("Calendly", "Google Calendar"), or None."""
    want = _norm(service)
    if not want or not conns:
        return None
    rows = [c for c in conns if isinstance(c, dict) and c.get("id") and c.get("configured") is not False
            and c.get("kind") != "device_only"]
    ids = {str(c["id"]): c for c in rows}
    alias = ALIASES.get(want)
    if alias in ids:
        return alias
    for c in rows:
        cid, name = str(c["id"]), _norm(c.get("name"))
        if want in (_norm(cid), name):
            return cid
        # "<name> <one of its unlocks>": "google calendar", "microsoft outlook"
        if name and want.startswith(name + " ") and want[len(name) + 1:] in {_norm(u) for u in c.get("unlocks") or []}:
            return cid
    return None


def request_message(service: str, notify: Any) -> str:
    then = ("Vixi emails them if it is added. " if notify == "email"
            else "Do not promise to tell them when it ships. ")
    return f"Filed a request for {service} with the Vixi team. Tell the user exactly that. " + then + MEANWHILE


# --------------------------------------------------------------------------- per-turn hook
CONNECT_LINE_RE = re.compile(r"^\[connection ([a-z0-9_]{1,40})\] connected (.{1,60}?)(?: as (.{1,120}))?\s*$")
SEEN_MAX = 300
_turn_of: dict[str, str] = {}
_seen: dict[str, dict[str, Any]] | None = None


def parse_connect_line(text: Any) -> dict[str, Any] | None:
    m = CONNECT_LINE_RE.match(str(text or "").strip()) if isinstance(text, str) else None
    return {"id": m.group(1), "name": m.group(2), "account": m.group(3)} if m else None


def _seen_file() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data")) / ".hermes-cloud" / "connections-seen.json"


def _seen_load() -> dict[str, dict[str, Any]]:
    global _seen
    if _seen is None:
        try:
            d = json.loads(_seen_file().read_text(encoding="utf-8"))
            _seen = {k: v for k, v in d.items() if isinstance(v, dict)} if isinstance(d, dict) else {}
        except (OSError, ValueError):
            _seen = {}
    return _seen


def _seen_save() -> None:
    d = _seen_load()
    if len(d) > SEEN_MAX:
        for k in sorted(d, key=lambda k: d[k].get("at") or 0)[: len(d) - SEEN_MAX]:
            del d[k]
    f = _seen_file()
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=f.parent, prefix=".connections-seen.")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(d, fh)
        os.chmod(tmp, 0o600)
        os.replace(tmp, f)
    except OSError:
        pass


def fingerprint(conns: list[dict[str, Any]]) -> dict[str, list[Any]]:
    return {str(c["id"]): [c.get("state") in ACTIVE, c.get("account"), bool(c.get("needsReconnect"))]
            for c in conns if isinstance(c, dict) and c.get("id") and c.get("configured") is not False
            and c.get("kind") != "device_only"}


def _diff_note(old: dict[str, Any], new: dict[str, Any], names: dict[str, str], skip: str | None) -> str | None:
    on, off, perm = [], [], []
    for cid, (live, account, needs) in new.items():
        if cid == skip:
            continue
        was = old.get(cid) or [False, None, False]
        label = names.get(cid, cid) + (f" ({account})" if live and account else "")
        if live and (not was[0] or was[1] != account):
            on.append(label)
        elif not live and was[0]:
            off.append(label)
        elif live and needs and not was[2]:
            perm.append(label)
    for cid, was in old.items():
        if cid not in new and cid != skip and was and was[0]:
            off.append(names.get(cid, cid))
    if not (on or off or perm):
        return None
    bits = ([f"now connected: {', '.join(on)}"] if on else []) + ([f"no longer connected: {', '.join(off)}"] if off else []) \
        + ([f"missing permissions: {', '.join(perm)}"] if perm else [])
    return ("Connections changed since earlier in this chat: " + "; ".join(bits) + ". This overrides the connection list "
            "in the system prompt, earlier tool results and memory. Use the tools again for anything that depends on them.")


RETRY_RE = re.compile(r"\b(again|retry|re-?try|one more time)\b", re.I)


def pre_llm_call(session_id: Any = None, turn_id: Any = None, user_message: Any = None, **_: Any) -> dict[str, str] | None:
    """Turn start: a ``[connection <id>]`` line -> continue the task; a changed connection list -> the diff note."""
    try:
        sid, tid = str(session_id or ""), str(turn_id or "")
        if tid and _turn_of.get(sid) == tid:
            return None  # same turn (a second LLM call): nothing new
        _turn_of[sid] = tid
        line = parse_connect_line(user_message)
        # Fresh (one control round trip) for a continuation line and for "try again": the cached list can be 30 s old,
        # and a disconnect just before "try my Drive again" must still produce the "Connections changed" note.
        conns = client.connections_list(timeout=3.0, fresh=bool(line) or bool(RETRY_RE.search(str(user_message or ""))))
        if conns is None:
            return None
        parts: list[str] = []
        if line:
            row = next((c for c in conns if isinstance(c, dict) and c.get("id") == line["id"]), None)
            name = str((row or {}).get("name") or line["name"])
            if row and row.get("state") == "connected" and not row.get("needsReconnect"):
                acct = row.get("account") or line["account"]
                parts.append(f"The user just connected {name}" + (f" ({acct})" if acct else "") + " from the Connect card. "
                             "It is live now. Continue the task you were doing before the card from where you stopped "
                             "(call the tool again; do not answer from earlier results), without re-asking anything they "
                             "already told you.")
            else:
                state = "missing a permission" if row and row.get("needsReconnect") else str((row or {}).get("state") or "not connected")
                parts.append(f"{name} still shows {state}; show connectors(action=\"connect\", id=\"{line['id']}\") once "
                             "more and stop.")
        fp = fingerprint(conns)
        seen = _seen_load()
        prev = seen.get(sid)
        if prev is not None and isinstance(prev.get("fp"), dict) and prev["fp"] != fp:
            names = {str(c.get("id")): str(c.get("name") or c.get("id")) for c in conns if isinstance(c, dict)}
            note = _diff_note(prev["fp"], fp, names, line["id"] if line else None)
            if note:
                parts.append(note)
        if sid and (prev is None or prev.get("fp") != fp):
            seen[sid] = {"fp": fp, "at": time.time()}
            _seen_save()
        return {"context": "\n\n".join(parts)} if parts else None
    except Exception:  # noqa: BLE001 - never break the gateway
        return None


def register(ctx) -> None:
    ctx.register_tool(name="connectors", toolset="hermes_cloud", schema=SCHEMA, handler=handle)
