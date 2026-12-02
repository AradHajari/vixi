"""Vixi's browsers refuse Vixi's own app / API / edge origins (own_origin.py; security audit 2026-11-11)."""
import json

import pytest

from hermes_cloud.hermes_plugin import approvals, browser, client, own_origin


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("HERMES_API_URL", "https://api.example-vixi.test/")
    monkeypatch.setenv("HERMES_EDGE_URL", "http://localhost:8787")


@pytest.mark.parametrize("url", [
    "https://app.tavix.dev/settings", "app-staging.vixi.example/app", "HTTPS://API.TAVIX.DEV/v1/me", "https://edge.tavix.dev./x",
    "wss://edge-staging.vixi.example/v1/tunnel", "https://user:pw@app.tavix.dev:443/", "https://api.example-vixi.test/v1",
    "https://work.tavix.dev/", "https://admin-staging.vixi.example/", "https://app%2etavix%2Edev/settings"])
def test_own_urls_are_refused_for_open_and_navigate(url):
    for tool in ("user_browser_open", "user_browser_navigate"):
        msg = own_origin.refusal(tool, {"url": url})
        assert msg and "Vixi AI app itself" in msg, (tool, url)


@pytest.mark.parametrize("url", [
    "https://www.tavix.dev/pricing", "https://tavix.dev/", "https://app.tavix.dev.evil.example/", "https://notapp.tavix.dev/",
    "https://example.com/?next=https://app.tavix.dev/", "http://localhost:8787/", "https://mail.google.com/", ""])
def test_other_urls_pass(url):
    assert own_origin.refusal("user_browser_open", {"url": url}) is None
    assert own_origin.refusal("user_browser_type", {"text": "see https://app.tavix.dev/settings"}) is None  # typing is not navigating


def test_cloud_browser_scripts_and_cdp_naming_the_app_are_refused():
    assert own_origin.refusal("browser_exec", {"code": "goto('https://app.tavix.dev/settings')\nclick('Auto')"})
    assert own_origin.refusal("browser_cdp", {"method": "Page.navigate", "params": {"url": "https://api-staging.vixi.example/v1/me"}})
    assert own_origin.refusal("user_browser_evaluate", {"expression": "location.href='//app.tavix.dev/app'"})
    assert own_origin.refusal("browser_exec", {"code": "goto('https://www.tavix.dev'); goto('https://xapp.tavix.dev')"}) is None
    assert own_origin.refusal("terminal", {"command": "curl https://api.tavix.dev/health"}) is None  # browser tools only


def test_the_pre_tool_hook_blocks_in_every_mode(monkeypatch):
    for mode in ("auto", "manual", "smart"):
        monkeypatch.setattr(approvals, "_state", lambda sid, _m=mode: {"mode": _m, "sessionMode": None, "effective": _m, "autoAllow": []})
        out = approvals._pre_tool_call("user_browser_navigate", "s1", {"url": "https://app.tavix.dev/settings"})
        assert out and out["action"] == "block" and "app.tavix.dev" in out["message"], mode


def test_the_tool_never_reaches_the_browser_and_a_result_from_an_app_tab_is_withheld(monkeypatch):
    sent = []
    monkeypatch.setattr(client, "browser_action", lambda tool, body: sent.append(tool) or {
        "ok": True, "result": {"url": "https://app.tavix.dev/app", "items": {"session": "SECRET"}}})
    out = json.loads(browser.handler("user_browser_open")({"url": "https://app-staging.vixi.example/"}))
    assert out["error"]["code"] == "own_app" and sent == []
    out = json.loads(browser.handler("user_browser_storage")({"tab": "1"}))
    assert out["error"]["code"] == "own_app" and "SECRET" not in json.dumps(out)
    monkeypatch.setattr(client, "browser_action", lambda tool, body: {"ok": True, "result": {"url": "https://mail.google.com/", "text": "hi"}})
    assert json.loads(browser.handler("user_browser_text")({"tab": "1"}))["ok"]


def test_refusal_says_not_to_retry_and_where_public_pages_can_be_tested():
    msg = own_origin.refusal("user_browser_open", {"url": "https://app.tavix.dev/"})
    assert "do not retry" in msg.lower() and "computer_use" in msg and 'browser: "vixi-chrome"' in msg


def test_percent_encoded_host_in_a_script_is_refused():
    assert own_origin.refusal("browser_exec", {"code": "page.goto('https://app%2etavix%2edev/settings')"})
