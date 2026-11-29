"""Phase 1 round 2, lane r2-agent (S13 bugs B2-B5, S9): the agent reports what really happened."""
from __future__ import annotations

import json

import pytest


# ---------------------------------------------------------------- B2: never claim the Mac app opened a page
def _mac(app):
    return {"name": "Alex's MacBook Pro", "os": "macos", "missing": ["Accessibility", "Screen & System Audio Recording"],
            "app_running": app}


def test_b2_app_not_running_says_nothing_opened():
    from hermes_cloud.hands import no_computer_use_message
    msg = no_computer_use_message([_mac(False)])
    assert "NOT running" in msg and "nothing opened" in msg and "open the Vixi AI app" in msg
    assert "is opening" not in msg and "was asked to open" not in msg


def test_b2_app_running_may_say_the_page_is_opening():
    from hermes_cloud.hands import no_computer_use_message
    msg = no_computer_use_message([_mac(True)])
    assert "is running on that Mac and is opening" in msg


def test_b2_unknown_never_claims():
    from hermes_cloud.hands import no_computer_use_message
    msg = no_computer_use_message([_mac(None)])
    assert "unknown" in msg and "do not say you opened" in msg


async def test_b2_request_setup_records_what_the_node_said():
    from hermes_cloud.hands import HandsRouter, Node
    h = HandsRouter.__new__(HandsRouter)
    h.clock = lambda: 1000.0
    a = Node(device_id="a", caps=[], last_seen=1000.0, os="macos")
    b = Node(device_id="b", caps=[], last_seen=1000.0, os="macos")
    c = Node(device_id="c", caps=[], last_seen=1000.0, os="macos")
    h.nodes = {"a": a, "b": b, "c": c}
    answers = {"a": {"ok": True, "opens": False, "app_running": False}, "b": {"ok": True, "app_running": True}, "c": {"ok": True}}

    async def call(dev, method, params, timeout=0):
        return answers[dev]
    h.call = call
    orig = Node.online
    Node.online = lambda self, t: True
    try:
        assert await h.request_setup() == 3
    finally:
        Node.online = orig
    assert (a._attention_app, b._attention_app, c._attention_app) == (False, True, None)   # c: an older node can't say


def test_b2_an_app_that_does_not_open_the_page_is_never_claimed():
    from hermes_cloud.hands import attention_outcome, no_computer_use_message
    assert attention_outcome({"ok": True, "opens": False, "app_running": True}) == "no_opener"   # the Tauri app
    assert attention_outcome({"ok": True, "opens": True, "app_running": True}) is True
    assert attention_outcome({"ok": True, "opens": None, "app_running": True}) is None            # node just started
    assert attention_outcome({"ok": True, "opens": False, "app_running": False}) is False
    msg = no_computer_use_message([_mac("no_opener")])
    assert "cannot open System Settings by itself" in msg and "nothing opened" in msg and "is opening" not in msg


def test_b2_soul_and_setup_leaf_forbid_unverified_claims():
    from pathlib import Path
    root = Path(__file__).resolve().parents[3] / "images/hermes-user/rootfs/opt/hermes-cloud"
    soul = (root / "SOUL.md").read_text()
    assert "claim an action only if one confirms it" in soul
    leaf = (root / "skills/computer/setup/SKILL.md").read_text()
    assert "Never claim you opened one" in leaf


# ---------------------------------------------------------------- B3: a site that refuses the cloud browser
_AKAMAI = {"blocked": "akamai", "host": "www.bestbuy.ca", "url": "https://www.bestbuy.ca/en-ca/category/laptops/20352"}


def test_b3_blocked_site_with_chrome_online_goes_to_the_users_browser():
    from hermes_cloud.hermes_plugin.browser import site_blocked_note
    note, need = site_blocked_note(_AKAMAI, [{"name": "Chrome on Mac", "online": True}])
    assert need is None and "Akamai" in note and 'user_browser_open(url="https://www.bestbuy.ca/' in note
    assert "never guess" in note


def test_b3_blocked_site_with_chrome_offline_shows_reconnect():
    from hermes_cloud.hermes_plugin.browser import site_blocked_note
    note, need = site_blocked_note(_AKAMAI, [{"name": "Chrome on Mac", "online": False}], need="reconnect")
    assert need == "reconnect" and "not connected right now" in note and "not their internet" in note
    assert "button" not in note                        # the button is claimed only once the card is really attached


def test_b3_blocked_site_without_browser_shows_connect_and_normal_pages_get_nothing():
    from hermes_cloud.hermes_plugin.browser import site_blocked_note
    note, need = site_blocked_note(_AKAMAI, [], need="connect")
    assert need == "connect" and "none is connected" in note and "button" not in note
    assert site_blocked_note({"blocked": "", "host": "example.com"}, []) is None


def test_b3_transform_adds_note_and_card_to_browser_exec(monkeypatch):
    from hermes_cloud.hermes_plugin import browser, client, connectors, site_logins
    monkeypatch.setattr(site_logins, "chat_cdp_port", lambda sid: 9222)
    monkeypatch.setattr(client, "browser_page_state", lambda port=None, timeout=2.5: dict(_AKAMAI, login=False))
    monkeypatch.setattr(client, "browsers_list", lambda timeout=4.0: [{"name": "Chrome on Mac", "online": False}])
    monkeypatch.setattr(client, "browser_scrub", lambda text: None)
    monkeypatch.setattr(connectors, "connect_ask", lambda cid, reason=None, **kw: {"connect": {"id": "chrome", "name": "Chrome", "need": "reconnect"}})
    raw = json.dumps({"success": True, "exit_code": 0, "output": "Access Denied\n[]\n"})
    out = json.loads(browser.transform_tool_result("browser_exec", {}, raw, task_id="s1"))
    assert "refused the cloud browser" in out[browser.SITE_BLOCKED_KEY]
    assert out["connect"]["need"] == "reconnect"
    # upstream's multimodal envelope (a screenshot came back): changed in place
    mm = {"_multimodal": True, "content": [{"type": "text", "text": "{}"}], "text_summary": "{}"}
    assert browser.transform_tool_result("browser_exec", {}, mm, task_id="s1") is None
    assert browser.SITE_BLOCKED_KEY in mm and mm["content"][-1]["text"].startswith("[vixi_site_blocked]")
    # no card renders from the multimodal envelope: the model must not be told one shows; it is told how to show one
    assert "now sees" not in mm[browser.SITE_BLOCKED_KEY] and 'connectors(action="connect", id="chrome")' in mm[browser.SITE_BLOCKED_KEY]


def _transform_with(monkeypatch, ask):
    from hermes_cloud.hermes_plugin import browser, client, connectors, site_logins
    monkeypatch.setattr(site_logins, "chat_cdp_port", lambda sid: 9222)
    monkeypatch.setattr(client, "browser_page_state", lambda port=None, timeout=2.5: dict(_AKAMAI, login=False))
    monkeypatch.setattr(client, "browsers_list", lambda timeout=4.0: [{"name": "Chrome on Mac", "online": False}])
    monkeypatch.setattr(client, "browser_scrub", lambda text: None)
    monkeypatch.setattr(connectors, "connect_ask", ask)
    raw = json.dumps({"success": True, "exit_code": 0, "output": "Access Denied\n[]\n"})
    return json.loads(browser.transform_tool_result("browser_exec", {}, raw, task_id="s1"))


def test_b3_the_note_claims_a_button_only_when_the_card_is_attached(monkeypatch):
    from hermes_cloud.hermes_plugin import browser
    card = {"connect": {"id": "chrome", "name": "Chrome", "need": "reconnect"}}
    out = _transform_with(monkeypatch, lambda cid, reason=None, **kw: card)
    assert out["connect"] and "now sees a Reconnect button" in out[browser.SITE_BLOCKED_KEY]
    # connect_ask says Chrome cannot be connected on this Vixi: no card, so no claim
    out = _transform_with(monkeypatch, lambda cid, reason=None, **kw: {"ok": True, "state": "unavailable", "message": "x"})
    assert "connect" not in out and "now sees" not in out[browser.SITE_BLOCKED_KEY]
    assert "Never say a button is showing" in out[browser.SITE_BLOCKED_KEY]

    def boom(cid, reason=None, **kw):
        raise RuntimeError("control down")
    out = _transform_with(monkeypatch, boom)
    assert "connect" not in out and "now sees" not in out[browser.SITE_BLOCKED_KEY]
    # Telegram / WhatsApp: a link, no card renders
    out = _transform_with(monkeypatch, lambda cid, reason=None, **kw: dict(card, link="https://app/x", message="send it"))
    assert out["link"] and "now sees" not in out[browser.SITE_BLOCKED_KEY] and "send the user the link" in out[browser.SITE_BLOCKED_KEY]


def test_b3_page_probe_reports_the_vendor():
    from hermes_cloud import browser_view as bv
    assert "blocked:" in bv.PAGE_STATE_JS and "akamai" in bv.PAGE_STATE_JS
    assert bv.page_facts({"url": "https://www.bestbuy.ca/x", "blocked": "akamai"}, "A", False)["blocked"] == "akamai"
    assert bv.page_facts({"url": "https://example.com/"}, "A", False)["blocked"] == ""


def test_b3_cloud_browser_drops_the_headless_token(tmp_path):
    import ast
    import os
    from pathlib import Path
    src = (Path(__file__).resolve().parents[3] / "images/hermes-user/rootfs/opt/hermes-cloud/config_init.py").read_text()
    fn = next(n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name == "chrome_identity_args")
    assert "chrome_identity_args()" in src            # the cloud browser's chromium_args use it
    ns = {"os": os}
    exec(compile(ast.Module([fn], []), "config_init", "exec"), ns)  # noqa: S102 - our own source
    mod = type("M", (), {"chrome_identity_args": staticmethod(ns["chrome_identity_args"])})
    v = tmp_path / "VERSION"
    v.write_text("chrome=156.0.8078.47\nnode=24.22.1\n")
    args = mod.chrome_identity_args(str(v))
    assert args[0] == ("--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 "
                       "Safari/537.36") and "Headless" not in args[0]
    assert mod.chrome_identity_args(str(tmp_path / "missing")) == []


# ---------------------------------------------------------------- B4: reading a file the user's Chrome downloaded
_DL = {"ok": True, "result": {"downloads": [{"name": "report.csv", "url": "http://127.0.0.1:52012/report.csv",
                                             "state": "completed", "bytes": 26}]}}


def test_b4_downloads_name_the_one_call_that_reads_the_file():
    from hermes_cloud.hermes_plugin.browser import downloads_read_hint
    nodes = [{"name": "Alex's MacBook Pro", "online": True, "caps": ["file.read", "file.read_downloads"]},
             {"name": "Chrome on Mac", "online": True, "browser": {"kind": "chrome"}, "caps": []}]
    out = downloads_read_hint(_DL, nodes)
    assert 'node_read_file(node="Alex\'s MacBook Pro", path="~/Downloads/report.csv")' in out["read"] and "26 bytes" in out["read"]
    assert "fetch(\\\"http://127.0.0.1:52012/report.csv\\\"" in out["read"] or 'fetch(\\"http' in out["read"]
    assert "Do not download it again" in out["read"]


def test_b4_without_a_computer_the_page_fetch_is_the_way():
    from hermes_cloud.hermes_plugin.browser import downloads_read_hint
    out = downloads_read_hint(_DL, [{"name": "old Mac", "online": True, "caps": ["file.read"]}])   # no downloads cap
    assert "node_read_file" not in out["read"] and "user_browser_evaluate" in out["read"]
    pending = {"ok": True, "result": {"downloads": [{"name": "a.csv", "state": "in_progress"}]}}
    assert "read" not in downloads_read_hint(pending, [])


def test_b4_the_newest_of_repeat_downloads_is_named():
    """Verifier: the extension's list is oldest first and three downloads of report.csv all say "report.csv"."""
    from hermes_cloud.hermes_plugin.browser import downloads_read_hint
    dl = {"ok": True, "result": {"downloads": [
        {"name": "old.pdf", "url": "https://x/old.pdf", "state": "completed", "bytes": 9, "seconds_ago": 300},
        {"name": "report.csv", "url": "https://x/report.csv", "state": "completed", "bytes": 26, "seconds_ago": 5}]}}
    out = downloads_read_hint(dl, [{"name": "Mac", "online": True, "caps": ["file.read_downloads"]}])
    assert 'path="~/Downloads/report.csv"' in out["read"] and "newest saved copy" in out["read"]


def test_b4_several_computers_pick_the_browsers_platform_or_ask():
    from hermes_cloud.hermes_plugin.browser import downloads_read_hint
    pcs = [{"name": "Work PC", "online": True, "platform": "windows", "caps": ["file.read_downloads"]},
           {"name": "MacBook", "online": True, "platform": "macos", "caps": ["file.read_downloads"]}]
    chrome_mac = {"name": "Chrome on Mac", "online": True, "browser": {"kind": "chrome"}}
    out = downloads_read_hint(_DL, pcs + [chrome_mac])
    assert 'node_read_file(node="MacBook"' in out["read"] and "Work PC" not in out["read"]
    pcs[0]["platform"] = "macos"                       # two Macs: it cannot know which one
    out = downloads_read_hint(_DL, pcs + [chrome_mac])
    assert "ask the user" in out["read"] and '"Work PC"' in out["read"] and '"MacBook"' in out["read"]


def test_b4_signed_or_redacted_links_get_no_page_fetch():
    from hermes_cloud.hermes_plugin.browser import downloads_read_hint
    for url in ("https://cdn.example/r.csv?X-Amz-Signature=[redacted]", "https://cdn.example/r.csv?token=abc"):
        dl = {"ok": True, "result": {"downloads": [{"name": "r.csv", "url": url, "state": "completed"}]}}
        out = downloads_read_hint(dl, [])
        assert "user_browser_evaluate" not in out["read"] and "Do not download it again" in out["read"]


def test_b4_only_downloads_the_browser_reported_in_this_chat_are_granted(monkeypatch):
    """Verifier (scope): the node reads a Downloads file only with the `download` flag, which only the plugin sets, and
    only for a name user_browser_downloads reported in this chat; the model cannot set it."""
    from hermes_cloud import hermes_plugin
    from hermes_cloud.hermes_plugin import browser, client, session_devices
    sent = []
    monkeypatch.setattr(client, "node_action", lambda action, body: sent.append(dict(body)) or {"ok": True})
    monkeypatch.setattr(session_devices, "pick", lambda *a, **k: None)
    h = hermes_plugin._node_handler("node_read_file")
    h({"path": "~/Downloads/statement.pdf", "download": True}, session_id="chat1")
    assert "download" not in sent[-1]                  # the model's flag is dropped
    browser.downloads_read_hint(_DL, [], session_id="chat1")   # the browser reports report.csv in chat1
    h({"path": "~/Downloads/report (2).csv"}, session_id="chat1")
    assert sent[-1].get("download") is True
    h({"path": "~/Downloads/report.csv"}, session_id="chat2")  # another chat
    assert "download" not in sent[-1]
    h({"path": "~/Documents/report.csv"}, session_id="chat1")  # not Downloads
    assert "download" not in sent[-1]
    assert browser.downloads_name("C:\\Users\\a\\Downloads\\r.csv") == "r.csv"
    assert browser.downloads_name("~/Downloads/sub/r.csv") is None
