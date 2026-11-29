"""Owner PDF 2026-11-19, lane p1-agent: node_run says where it ran (S4/S6), the shared folder is named (S6), output is
never re-pasted (S6), a stale or offline browser gets a Reconnect card (S9/S10), a blocked page names the browser
routes (S10), and the prompt says offline Chrome is the extension link (S10)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import NODE_TOOL_SCHEMAS, _with_where, browser, client, connectors, prompt, web_fallback

ROOT = Path(__file__).resolve().parents[3]
SOUL = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/SOUL.md"
LEAF = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/skills/browser/connect-browser/SKILL.md"


def _run(cwd):
    return {"node": "r3-web-mac", "node_id": "d1", "ok": True, "result": {"exit_code": 0, "stdout": "tick 1\n", "cwd": cwd}}


def test_node_run_result_names_device_and_folder():
    out = _with_where(_run("/Users/alex/VixiShared"))
    assert out["ran"] == "on r3-web-mac, in /Users/alex/VixiShared"
    assert "temporary" not in out["ran"]


@pytest.mark.parametrize("cwd", ["/private/tmp/r2n-ws", "/tmp/x", "/private/var/folders/4b/x/T/s6-shared",
                                 r"C:\Users\a\AppData\Local\Temp\ws"])
def test_node_run_in_a_temp_folder_says_so(cwd):
    assert "temporary folder" in _with_where(_run(cwd))["ran"]


def test_node_run_where_leaves_other_results_alone():
    for res in ({"ok": True, "status": "moved_to_background", "job": "nproc_1"}, {"ok": False, "error": {"code": "x"}}, None):
        assert _with_where(res) == res


def test_node_run_description_names_the_shared_folder_and_no_echo():
    d = NODE_TOOL_SCHEMAS["node_run"]["description"]
    assert "the shared folder" in d and "`ran`" in d and "do not paste" in d


def test_soul_says_never_repaste_shown_output():
    assert "never paste that output again" in SOUL.read_text(encoding="utf-8")


def test_leaf_has_the_real_install_path():
    """S9: the Web Store item is live (2026-11-21), so the leaf gives the listing link, never 'search the Store by name',
    and keeps the downloads zip for a computer where the Store is blocked."""
    t = LEAF.read_text(encoding="utf-8")
    assert "connect my chrome" in t and "vixi.example/downloads" in t
    assert "chromewebstore.google.com/detail/pglmjjagngiikclccijlmpebfnapdblj" in t
    assert "Don't tell them to search the Web Store by name" in t
    assert "still in Google's review" not in t and "coming soon" not in t


# ------------------------------------------------------------------ S9: stale paired browser
CHROME = {"id": "chrome", "name": "Chrome", "kind": "extension", "state": "connected", "configured": True,
          "account": "Chrome on Mac"}


@pytest.fixture
def chrome(monkeypatch, tmp_path):
    st = {"browsers": [{"name": "Chrome on Mac", "online": False, "browser": {"kind": "chrome"}}]}
    monkeypatch.setattr(client, "connections_list", lambda *a, **k: [dict(CHROME)])
    monkeypatch.setattr(client, "browsers_list", lambda *a, **k: st["browsers"])
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.delenv("HERMES_SESSION_PLATFORM", raising=False)
    return st


def test_connect_chrome_with_a_stale_paired_browser_shows_reconnect(chrome):
    out = json.loads(connectors.handle({"action": "connect", "id": "chrome"}))
    assert out["connect"]["need"] == "reconnect" and "isn't connected right now" in out["connect"]["reason"]
    assert "Reconnect button" in out["message"]


def test_connect_chrome_online_is_already_connected(chrome):
    chrome["browsers"][0]["online"] = True
    out = json.loads(connectors.handle({"action": "connect", "id": "chrome"}))
    assert out["state"] == "connected" and "connect" not in out


def test_connect_chrome_unknown_browser_list_never_nags(chrome):
    chrome["browsers"] = None
    assert "connect" not in json.loads(connectors.handle({"action": "connect", "id": "chrome"}))


def test_browser_offline_result_carries_the_reconnect_card(chrome):
    res = {"ok": False, "error": {"code": "browser_offline", "message": "Your Chrome isn't connected right now"}}
    out = browser._with_hint(res)
    assert out["connect"]["id"] == "chrome" and out["connect"]["need"] == "reconnect"
    assert "not about their internet" in out["hint"]


# ------------------------------------------------------------------ S10: prompt and blocked pages
def test_prompt_offline_browser_line_is_explicit():
    t = prompt.render([], [{"name": "Chrome on Mac", "online": False, "browser": {"kind": "chrome"}}])
    assert "never an internet problem" in t and 'id=\\"chrome\\"' not in t and 'id="chrome"' in t and "Connect my Chrome" in t
    t2 = prompt.render([], [{"name": "Chrome on Mac", "online": True, "browser": {"kind": "chrome"}}])
    assert "internet" not in t2


def test_blocked_page_gets_browser_fallback():
    r = json.dumps({"results": [{"url": "https://www.bestbuy.ca/x", "title": "", "content": "", "error": "HTTP 403"},
                                {"url": "https://ok.example", "content": "hello"}]})
    out = json.loads(web_fallback.transform_tool_result(tool_name="web_extract", result=r))
    assert "browser_exec" in out["results"][0]["fallback"] and "fallback" not in out["results"][1]


def test_policy_refusals_are_not_routed_around():
    r = json.dumps({"results": [{"url": "http://10.0.0.1", "content": "", "error": "Blocked: URL targets a private or internal network address"},
                                {"url": "https://x.example", "content": "", "error": "nope", "blocked_by_policy": "deny"}]})
    assert web_fallback.transform_tool_result(tool_name="web_extract", result=r) is None
    assert web_fallback.transform_tool_result(tool_name="web_search", result=r) is None


def test_no_browser_with_a_stale_pairing_gets_reconnect_not_connect(chrome):
    chrome["browsers"] = []   # the instance sees no browser at all; control still lists Chrome as connected
    res = {"ok": False, "error": {"code": "no_browser", "message": "None of the user's own browsers is connected."}}
    out = browser._with_hint(res)
    assert out["connect"]["need"] == "reconnect"


def test_no_browser_never_paired_still_gets_connect(chrome, monkeypatch):
    monkeypatch.setattr(client, "connections_list", lambda *a, **k: [{**CHROME, "state": "not_connected", "account": None}])
    chrome["browsers"] = []
    res = {"ok": False, "error": {"code": "no_browser", "message": "None of the user's own browsers is connected."}}
    assert browser._with_hint(res)["connect"]["need"] == "connect"


# ------------------------------------------------------------------ repair pass: the owner's real stale case
def test_prompt_stale_pairing_not_on_the_instance_still_says_offline():
    # Control lists Chrome connected (a paired "Chrome on Mac"), the instance's node list has no browser at all.
    t = prompt.render([dict(CHROME)], [])
    assert "never an internet problem" in t and 'id="chrome"' in t and '"Chrome on Mac" (offline right now)' in t
    assert "Chrome (Chrome on Mac):" not in t   # not listed as a plain connected account any more


def test_prompt_unknown_node_list_never_claims_offline():
    assert "internet" not in prompt.render([dict(CHROME)], None)


def test_prompt_cut_to_names_keeps_the_offline_sentence():
    many = [{"id": f"svc{i}", "name": f"Service number {i}", "kind": "oauth", "state": "connected", "configured": True,
             "account": f"user{i}@example.com"} for i in range(60)]
    t = prompt.render([dict(CHROME), *many], [])
    assert len(t) <= prompt.MAX_CHARS and "never an internet problem" in t


def test_empty_page_without_error_key_gets_fallback():
    r = json.dumps({"results": [{"url": "https://www.bestbuy.ca/x", "title": "", "content": ""}]})
    out = json.loads(web_fallback.transform_tool_result(tool_name="web_extract", result=r))
    assert "browser_exec" in out["results"][0]["fallback"]
