"""Org browser domain policy (E2.7): browser navigation outside the org's allow/deny lists is blocked in the gateway
before policy evaluate; the lists come from the org context's ``browserDomains`` (control: org ∪ teammate)."""
from __future__ import annotations

import pytest

from hermes_cloud.hermes_plugin import client, org, policy

CTX = {
    "org": {"id": "o1", "name": "Acme", "slug": "acme", "domains": ["acme.com"], "allowedDomains": []},
    "membership": {"role": "member"}, "user": {"id": "u1", "name": "Ann", "kind": "person"}, "spaces": [], "agent": None,
    "browserDomains": {"allow": ["acme.com", "*.vendorportal.io", "docs.google.com"], "deny": ["evil.acme.com", "pastebin.com"]},
}


@pytest.fixture
def calls(monkeypatch):
    seen: list[tuple[str, str, object]] = []

    def fake_call(method, path, body=None, timeout=10.0):
        seen.append((method, path, body))
        if path == "/work/policy/evaluate":
            return 200, {"decision": "allow", "reason": "ok", "risk": {}}
        return 200, {}

    org.reset()
    monkeypatch.setattr(org, "context", lambda *a, **k: CTX)
    monkeypatch.setattr(client, "call", fake_call)
    policy._allow_cache.clear()
    yield seen
    org.reset()


def evaluated(seen):
    return [c for c in seen if c[1] == "/work/policy/evaluate"]


@pytest.mark.parametrize("url", ["https://acme.com/handbook", "https://wiki.acme.com/x", "https://app.vendorportal.io/q/1",
                                 "docs.google.com/document/d/1", "about:blank"])
def test_allowed_domains_proceed_to_policy(calls, url):
    assert policy.pre_tool_call("web_extract", {"urls": [url]}, session_id="s1") is None
    assert len(evaluated(calls)) == 1


@pytest.mark.parametrize("url,why", [
    ("https://pastebin.com/raw/abc", "blocked list"),
    ("https://evil.acme.com/login", "blocked list"),           # deny wins over an allowed parent domain
    ("https://random-site.example/", "not on your organization's allowed list"),
    ("https://vendorportal.io.attacker.net/", "not on your organization's allowed list"),
    ("file:///etc/passwd", "file: addresses are not allowed"),
    ("javascript:alert(1)", "not allowed"),
])
def test_blocked_navigation_never_reaches_the_tool(calls, url, why):
    r = policy.pre_tool_call("web_extract", {"urls": [url]}, session_id="s1")
    assert r and r["action"] == "block"
    assert why in r["message"]
    assert evaluated(calls) == []


def test_web_extract_checks_every_url(calls):
    r = policy.pre_tool_call("web_extract", {"urls": ["https://acme.com/a", "https://pastebin.com/b"]}, session_id="s1")
    assert r and r["action"] == "block" and "pastebin.com" in r["message"]


def exec_code(url):
    return {"code": f'# Opening the page\nnew_tab("{url}")\nwait_for_load()\nprint(page_info())'}


def test_browser_exec_code_is_checked_for_every_address_it_opens(calls):
    """Upstream v0.23.0: browser_exec is the cloud browser; it opens pages from code, not a url argument."""
    assert policy.pre_tool_call("browser_exec", exec_code("https://wiki.acme.com/x"), session_id="s1") is None
    for url, why in (("https://pastebin.com/raw/abc", "blocked list"),
                     ("https://random-site.example/", "not on your organization's allowed list"),
                     ("file:///etc/passwd", "file: addresses are not allowed")):
        r = policy.pre_tool_call("browser_exec", exec_code(url), session_id="s1")
        assert r and r["action"] == "block" and why in r["message"], url
    two = {"code": "goto_url('https://acme.com/a')\njs(\"fetch('https://pastebin.com/x')\")"}
    assert policy.pre_tool_call("browser_exec", two, session_id="s1")["action"] == "block"
    assert policy.pre_tool_call("browser_exec", {"code": "print(page_info())"}, session_id="s1") is None


def test_browser_cdp_navigation_is_checked(calls):
    nav = {"method": "Page.navigate", "params": {"url": "https://random-site.example/"}}
    assert policy.pre_tool_call("browser_cdp", nav, session_id="s1")["action"] == "block"
    ev = {"method": "Runtime.evaluate", "params": {"expression": "location.href = 'https://pastebin.com/'"}}
    assert policy.pre_tool_call("browser_cdp", ev, session_id="s1")["action"] == "block"
    ok = {"method": "Page.navigate", "params": {"url": "https://acme.com/"}}
    assert policy.pre_tool_call("browser_cdp", ok, session_id="s1") is None


def test_empty_allow_list_allows_anything_not_denied(calls, monkeypatch):
    ctx = {**CTX, "browserDomains": {"allow": [], "deny": ["pastebin.com"]}}
    monkeypatch.setattr(org, "context", lambda *a, **k: ctx)
    assert policy.pre_tool_call("browser_exec", exec_code("https://news.example/"), session_id="s1") is None
    assert policy.pre_tool_call("browser_exec", exec_code("https://pastebin.com/"), session_id="s1")["action"] == "block"


def test_no_policy_in_context_is_a_no_op(calls, monkeypatch):
    ctx = {k: v for k, v in CTX.items() if k != "browserDomains"}
    monkeypatch.setattr(org, "context", lambda *a, **k: ctx)
    assert policy.pre_tool_call("browser_exec", exec_code("https://anything.example/"), session_id="s1") is None


def test_people_outside_an_org_are_not_affected(calls, monkeypatch):
    monkeypatch.setattr(org, "context", lambda *a, **k: {"org": None})
    assert policy.pre_tool_call("browser_exec", exec_code("https://pastebin.com/"), session_id="s1") is None
    assert calls == []


def test_teammate_policy_from_control_is_enforced(calls, monkeypatch):
    # control merges the teammate's own lists into browserDomains (it can only tighten)
    ctx = {**CTX, "user": {"id": "a1", "name": "Sentry", "kind": "agent"},
           "agent": {"stage": "supervised", "browserDomains": {"allow": ["app.vendorportal.io"], "deny": []}},
           "browserDomains": {"allow": ["app.vendorportal.io"], "deny": ["pastebin.com"]}}
    monkeypatch.setattr(org, "context", lambda *a, **k: ctx)
    assert policy.pre_tool_call("browser_exec", exec_code("https://app.vendorportal.io/q"), session_id="s1") is None
    assert policy.pre_tool_call("browser_exec", exec_code("https://acme.com/"), session_id="s1")["action"] == "block"
