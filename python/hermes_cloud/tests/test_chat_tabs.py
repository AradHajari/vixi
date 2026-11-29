"""One tab per chat in the user's browser, closed when the turn ends (owner 2026-11-27: five identical "Chrome — Freightcom"
Idle screens stacked in the Live pane). Unit: browser.ChatTabs. End to end (local headless Chrome): plugin client -> agent
socket -> the real hermes_node Vixi Chrome window: a second open reuses the tab, turn end closes it, keep_open keeps it."""
from __future__ import annotations

import asyncio
import types

import pytest

from hermes_cloud.browser import ChatTabs
from hermes_cloud.hermes_plugin import browser as plugin_browser
from hermes_cloud.hermes_plugin import client as plugin_client

from test_hands import DEV, EdgeRelay, short_dir, stack  # noqa: F401
from test_vixi_chrome import ManagedChrome, needs_chrome, site  # noqa: F401


def test_chat_tabs_track_reuse_keep_and_take():
    t = ChatTabs()
    t.opened("s1", "n1", "5")
    t.opened("s1", "n1", "6")
    t.opened("s2", "n1", "7", keep=True)
    assert t.reusable("s1", "n1") == ("n1", "6") and t.reusable("s1", "n2") is None and t.reusable("s3") is None
    t.keep("s1", "5")
    assert t.take("s1") == [("n1", "6")]                 # the kept tab stays tracked (the next turn reuses it)
    assert t.reusable("s1") == ("n1", "5")
    t.opened("s1", "n1", "9")
    assert t.take("s1") == [("n1", "5"), ("n1", "9")]   # a keep lasts one turn end
    t.opened("s1", "n1", "5")
    t.closed("5")
    assert t.reusable("s1") is None and t.take("s1") == []
    assert t.take("s2") == [] and t.reusable("s2") == ("n1", "7") and t.take("s2") == [("n1", "7")]
    t.opened(None, "n1", "8")                            # no chat: nothing to track
    t.opened("s4", "n1", None)
    assert t.reusable("s4") is None


def test_plugin_turn_end_only_calls_for_chats_that_opened_tabs(monkeypatch):
    calls = []
    monkeypatch.setattr(plugin_browser, "_close_turn_tabs", lambda sid, reason: calls.append((sid, reason)))
    monkeypatch.setattr("threading.Thread", lambda target, args, **kw: types.SimpleNamespace(start=lambda: target(*args)))
    plugin_browser._opened_in.clear()
    ev = lambda sid, reason: types.SimpleNamespace(kind="turn_ended", session_id=sid, reason=reason)  # noqa: E731
    plugin_browser._on_turn_event(ev("a", "completed"))
    assert calls == []
    plugin_browser._opened_in.add("a")
    plugin_browser._on_turn_event(ev("a", "interrupted"))   # stays tracked: the next turn's end closes them
    plugin_browser._on_turn_event(ev("a", "completed"))
    plugin_browser._on_turn_event(ev("a", "completed"))
    assert calls == [("a", "interrupted"), ("a", "completed")]


def test_open_schema_has_keep_open_and_new_tab():
    props = plugin_browser.SCHEMAS["user_browser_open"]["parameters"]["properties"]
    assert props["keep_open"]["type"] == "boolean" and props["new_tab"]["type"] == "boolean"
    assert "keep_open" in plugin_browser.SCHEMAS["user_browser_navigate"]["parameters"]["properties"]


@needs_chrome
async def test_one_tab_per_chat_closed_at_turn_end(stack, site, short_dir):
    agent, relay, ws, home = stack
    relay.dispatcher.cfg.browsers = ["vixi-chrome"]
    chrome = relay.dispatcher._vixi_chrome = ManagedChrome(short_dir / "vc-profile", headless=True)
    try:
        await relay.register()

        def call(tool: str, **body):
            return asyncio.to_thread(plugin_client.browser_action, tool, body)

        async def tab_ids() -> set[str]:
            r = await call("tabs")
            return {t["tab"] for t in r["result"]["tabs"]}

        first = await call("open", url=site + "/", session_id="chat-1")
        assert first["ok"], first
        tab = first["result"]["tab"]
        second = await call("open", url=site + "/item", session_id="chat-1")
        assert second["ok"] and second["result"]["tab"] == tab and second["result"]["reused"] is True, second
        assert (await call("text", tab=tab))["result"]["text"].find("14.50 EUR") >= 0
        extra = await call("open", url=site + "/", session_id="chat-1", new_tab=True)      # asked for a second tab
        assert extra["ok"] and extra["result"]["tab"] != tab, extra
        extra_tab = extra["result"]["tab"]
        assert {tab, extra_tab} <= {b.tab for b in agent.screen_view.browsers.values()}

        status, out = await asyncio.to_thread(plugin_client.call, "POST", "/browser/turn-end", {"session_id": "chat-1", "reason": "interrupted"})
        assert status == 200 and out["closed"] == []          # the user stepped in: nothing closes
        kept = await call("navigate", tab=tab, url=site + "/", session_id="chat-1", keep_open=True)   # e.g. a sign-in the person finishes
        assert kept["ok"], kept
        status, out = await asyncio.to_thread(plugin_client.call, "POST", "/browser/turn-end", {"session_id": "chat-1", "reason": "completed"})
        assert status == 200 and out["closed"] == [extra_tab], out
        left = await tab_ids()
        assert extra_tab not in left and tab in left
        screens = {b.tab for b in agent.screen_view.browsers.values()}
        assert extra_tab not in screens and tab in screens     # the Live pane drops the closed tab's screen
        again = await call("open", url=site + "/item", session_id="chat-1")   # the next turn reuses the kept tab
        assert again["ok"] and again["result"]["tab"] == tab
    finally:
        await chrome.close()
