"""connectors: the Connect card ask, catalog matching for requests, and the per-turn hook (continuation + diff note)."""
from __future__ import annotations

import json

import pytest

from hermes_cloud.hermes_plugin import client, connectors

LIST = [
    {"id": "google", "name": "Google", "kind": "oauth", "state": "not_connected", "configured": True,
     "unlocks": ["Gmail", "Calendar", "Drive"], "connectUrl": "https://vixi.test/app/connections?connect=google"},
    {"id": "slack", "name": "Slack", "kind": "oauth", "state": "needs_attention", "account": "HQ", "configured": True},
    {"id": "github", "name": "GitHub", "kind": "oauth", "state": "connected", "account": "alex", "configured": True,
     "needsReconnect": True, "missingScopes": ["repo"]},
    {"id": "spotify", "name": "Spotify", "kind": "oauth", "state": "connected", "account": "a@b.c", "configured": True},
    {"id": "calendly", "name": "Calendly", "kind": "oauth", "state": "not_connected", "configured": True},
    {"id": "zoom", "name": "Zoom", "kind": "oauth", "state": "not_connected", "configured": False},
]


@pytest.fixture
def conns(monkeypatch, tmp_path):
    state = {"list": [dict(c) for c in LIST], "fresh": []}

    def fake(timeout=4.0, fresh=False):
        state["fresh"].append(fresh)
        return [dict(c) for c in state["list"]]
    monkeypatch.setattr(client, "connections_list", fake)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.delenv("HERMES_SESSION_PLATFORM", raising=False)
    monkeypatch.setattr(connectors, "_seen", None)
    monkeypatch.setattr(connectors, "_turn_of", {})
    return state


def call(**p):
    return json.loads(connectors.handle(p))


def set_state(st, cid, **kw):
    for c in st["list"]:
        if c["id"] == cid:
            c.update(kw)


# --------------------------------------------------------------------------- connect
def test_connect_unknown_unconfigured_and_already_connected(conns):
    assert call(action="connect", id="bear")["error"]["code"] == "unknown_connection"
    out = call(action="connect", id="zoom")
    assert out["state"] == "unavailable" and "connect" not in out
    out = call(action="connect", id="spotify")
    assert out["state"] == "connected" and "connect" not in out and out["account"] == "a@b.c"
    assert conns["fresh"] == [True, True, True]  # the connect action reads the live list


def test_connect_needs(conns):
    out = call(action="connect", id="google", reason="  To read your\ncalendar  ")
    assert out["connect"] == {"id": "google", "name": "Google", "need": "connect", "reason": "To read your calendar"}
    assert "Connect button" in out["message"] and "link" not in out
    assert call(action="connect", id="slack")["connect"]["need"] == "reconnect"
    assert call(action="connect", id="github")["connect"]["need"] == "permission"
    assert len(call(action="connect", id="google", reason="x" * 300)["connect"]["reason"]) == connectors.REASON_MAX


def test_connect_on_telegram_sends_the_link(conns, monkeypatch):
    monkeypatch.setenv("HERMES_SESSION_PLATFORM", "telegram")
    out = call(action="connect", id="google")
    assert out["link"] == "https://vixi.test/app/connections?connect=google" and out["link"] in out["message"]


def test_allow_link_on_telegram_opens_the_permissions_sheet(conns, monkeypatch):
    monkeypatch.setenv("HERMES_SESSION_PLATFORM", "telegram")
    conns["list"][0].update(state="connected", account="a@b.c", access=[])
    out = call(action="connect", id="google", access="gmail_send")
    assert out["connect"]["access"] == "gmail_send"
    assert out["link"] == "https://vixi.test/app/connections?connect=google&access=gmail_send" and out["link"] in out["message"]


def test_explicit_need_always_gives_a_card(conns):
    # connected_api got a 401 although the cached list still says connected
    assert connectors.connect_ask("spotify", need="reconnect", conns=conns["list"])["connect"]["need"] == "reconnect"
    # the list is unavailable: a known connection still gets a card
    assert connectors.connect_ask("google", need="connect", conns=None)["connect"]["id"] == "google"


# --------------------------------------------------------------------------- request
def test_request_for_a_catalog_service_shows_the_card(conns, monkeypatch):
    filed = []
    monkeypatch.setattr(client, "connector_request", lambda *a: filed.append(a) or {"ok": True})
    assert call(action="request", id="Calendly", reason="book meetings")["connect"]["id"] == "calendly"
    assert call(action="request", id="Google Calendar", reason="events")["connect"]["id"] == "google"
    assert call(action="request", id="gmail", reason="mail")["connect"]["id"] == "google"
    assert not filed


@pytest.mark.parametrize("notify", [None, "email"])
def test_request_files_and_never_over_promises(conns, monkeypatch, notify):
    monkeypatch.setattr(client, "connector_request",
                        lambda *a: {"ok": True, "created": True, "request": {"id": "r1"}, "notify": notify})
    out = call(action="request", id="Bear", reason="my notes")
    msg = out["message"]
    assert "Filed a request for Bear" in msg and "let you know" not in msg and "computer_use" in msg
    assert ("Vixi emails them" in msg) == (notify == "email")
    assert ("Do not promise" in msg) == (notify is None)
    # an unconfigured catalog app is filed too (the sweep tells them when it is set up)
    assert "Filed a request" in call(action="request", id="Zoom", reason="meetings")["message"]


def test_no_settings_path_anywhere(conns):
    blob = json.dumps(connectors.SCHEMA) + connectors.MEANWHILE + json.dumps(connectors.listing(fetch_browsers=lambda: []))
    blob += json.dumps(call(action="status", id="google"))
    assert "Settings" not in blob and "in the Vixi app under" not in blob


# --------------------------------------------------------------------------- pre_llm_call
def hook(sid, tid, msg):
    return connectors.pre_llm_call(session_id=sid, turn_id=tid, user_message=msg)


def test_connection_line_continues_with_the_fresh_list(conns):
    assert hook("s1", "t1", "check my calendar") is None
    set_state(conns, "google", state="connected", account="a@b.c")
    conns["fresh"].clear()
    out = hook("s1", "t2", "[connection google] connected Google as a@b.c")
    assert conns["fresh"] == [True]
    assert "just connected Google (a@b.c)" in out["context"] and "call the tool again" in out["context"]
    assert "Connections changed" not in out["context"]  # the line already says it


def test_connection_line_for_a_connection_still_off(conns):
    hook("s1", "t1", "hi")
    out = hook("s1", "t2", "[connection google] connected Google")
    assert "still shows not_connected" in out["context"] and 'connectors(action="connect", id="google")' in out["context"]


def test_diff_note_after_disconnect_and_once_per_turn(conns):
    assert hook("s1", "t1", "list my repos") is None
    assert hook("s1", "t2", "thanks") is None  # nothing changed
    set_state(conns, "spotify", state="not_connected", account=None)
    set_state(conns, "google", state="connected", account="a@b.c")
    out = hook("s1", "t3", "try again")
    ctx = out["context"]
    assert "now connected: Google (a@b.c)" in ctx and "no longer connected: Spotify" in ctx and "overrides" in ctx
    assert hook("s1", "t3", "try again") is None  # second LLM call of the same turn
    assert hook("s1", "t4", "ok") is None  # already told


def test_try_again_reads_the_fresh_list(conns):
    hook("s1", "t1", "list 3 files in my Drive")
    conns["fresh"].clear()
    hook("s1", "t2", "thanks")
    hook("s1", "t3", "try my Drive again")
    hook("s1", "t4", "Retry please")
    assert conns["fresh"] == [False, True, True]  # a disconnect seconds ago still yields the note


def test_seen_survives_a_restart(conns, monkeypatch, tmp_path):
    hook("s1", "t1", "hi")
    f = tmp_path / ".hermes-cloud" / "connections-seen.json"
    assert "s1" in json.loads(f.read_text()) and (f.stat().st_mode & 0o777) == 0o600
    monkeypatch.setattr(connectors, "_seen", None)
    monkeypatch.setattr(connectors, "_turn_of", {})
    set_state(conns, "spotify", state="not_connected", account=None)
    assert "no longer connected: Spotify" in hook("s1", "t2", "play music")["context"]


def test_hook_fails_soft(monkeypatch):
    monkeypatch.setattr(client, "connections_list", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("down")))
    assert connectors.pre_llm_call(session_id="s", turn_id="t", user_message="[connection google] connected Google") is None


def test_plugin_joins_ui_and_connectors_contexts(monkeypatch):
    import hermes_cloud.hermes_plugin as plugin
    monkeypatch.setattr(plugin.ui, "pre_llm_call", lambda **k: {"context": "A"})
    monkeypatch.setattr(plugin.connectors, "pre_llm_call", lambda **k: {"context": "B"})
    assert plugin._pre_llm_call(session_id="s", turn_id="t", user_message="x") == {"context": "A\n\nB"}
    monkeypatch.setattr(plugin.ui, "pre_llm_call", lambda **k: None)
    assert plugin._pre_llm_call(session_id="s", turn_id="t", user_message="x") == {"context": "B"}


# --------------------------------------------------------------------------- other tools attach the card too
MORE = [
    {"id": "whatsapp", "name": "WhatsApp", "kind": "qr_link", "state": "not_connected", "configured": True},
    {"id": "telegram_account", "name": "Telegram account", "kind": "qr_link", "state": "connected", "configured": True},
    {"id": "chrome", "name": "Chrome", "kind": "extension", "state": "not_connected", "configured": True},
    {"id": "safari", "name": "Safari", "kind": "extension", "state": "not_connected", "configured": True},
]
MENU = ("Settings", "under Connections", "in Connections", "Connections →")


def no_menu(out):
    blob = json.dumps(out, ensure_ascii=False)
    assert not any(m in blob for m in MENU), blob


def test_whatsapp_not_linked_shows_the_card(conns):
    from hermes_cloud.hermes_plugin import messaging
    conns["list"] += [dict(c) for c in MORE]
    out = json.loads(messaging._handler("whatsapp_chats")({}))
    assert out["error"]["code"] == "not_connected" and out["connect"] == {"id": "whatsapp", "name": "WhatsApp", "need": "connect"}
    assert "Connect button" in out["error"]["message"]
    no_menu(out)


@pytest.mark.parametrize("code,need", [("not_connected", "connect"), ("signed_out", "reconnect")])
def test_telegram_account_errors_show_the_card(conns, monkeypatch, code, need):
    from hermes_cloud.hermes_plugin import messaging
    conns["list"] += [dict(c) for c in MORE]
    monkeypatch.setattr(client, "agent_json", lambda *a, **k: {"ok": False, "error": {"code": code, "message": "x"}})
    out = json.loads(messaging._handler("telegram_read")({"chat": "@a"}))
    assert out["connect"]["id"] == "telegram_account" and out["connect"]["need"] == need
    no_menu(out)


def test_telegram_account_on_a_telegram_chat_gets_the_link(conns, monkeypatch):
    from hermes_cloud.hermes_plugin import messaging
    conns["list"] += [dict(c, connectUrl=f"https://vixi.test/app/connections?connect={c['id']}") for c in MORE]
    monkeypatch.setenv("HERMES_SESSION_PLATFORM", "telegram")
    monkeypatch.setattr(client, "agent_json", lambda *a, **k: {"ok": False, "error": {"code": "not_connected", "message": "x"}})
    out = json.loads(messaging._handler("telegram_chats")({}))
    assert out["link"].endswith("connect=telegram_account") and out["link"] in out["hint"]


@pytest.mark.parametrize("want,cid", [(None, "chrome"), ("safari", "safari"), ("Chrome", "chrome")])
def test_no_browser_shows_the_card(conns, monkeypatch, want, cid):
    from hermes_cloud import hands
    from hermes_cloud.hermes_plugin import browser
    conns["list"] += [dict(c) for c in MORE]
    err = hands.HandsRouter.no_browser_error("safari" if want == "safari" else None).to_dict()
    monkeypatch.setattr(client, "browser_action", lambda tool, body: dict(err))
    for tool in ("user_browser_tabs", "user_browser_screenshot"):
        out = json.loads(browser.handler(tool)({"browser": want} if want else {}))
        assert out["error"]["code"] == "no_browser" and out["connect"]["id"] == cid and "Connect button" in out["error"]["message"]
        no_menu(out)


def test_unsupported_browser_gets_no_card(conns, monkeypatch):
    from hermes_cloud import hands
    from hermes_cloud.hermes_plugin import browser
    conns["list"] += [dict(c) for c in MORE]
    err = hands.HandsRouter.no_browser_error("firefox").to_dict()
    monkeypatch.setattr(client, "browser_action", lambda tool, body: dict(err))
    out = json.loads(browser.handler("user_browser_tabs")({"browser": "firefox"}))
    assert "connect" not in out


def test_custom_api_status_runs_the_live_probe(monkeypatch):
    from hermes_cloud.hermes_plugin import connected, connectors
    monkeypatch.setattr(connectors, "listing", lambda: {"ok": True, "connected": [{"id": "custom_api", "state": "connected"}], "not_connected": []})
    calls = []
    monkeypatch.setattr(connected, "probe_custom_api", lambda account=None: calls.append(account) or {"ok": False, "status": 401})
    out = json.loads(connectors.handle({"action": "status", "id": "custom_api", "account": "crm"}))
    assert out["probe"] == {"ok": False, "status": 401} and calls == ["crm"]
