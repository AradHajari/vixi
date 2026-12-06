"""Safari control (docs/BROWSER.md) with osascript / screencapture / sips mocked: no real Safari in tests.

The page-side scripts (agent, hooks, indicator) are exercised for real in WebKit by scripts/qa/user-browser-safari.py
(`--engine sim`, or the real Safari); here the Python side is checked against a fake osascript."""

import asyncio
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from hermes_node import cli
from hermes_node.config import Config
from hermes_node.hnp import Dispatcher
from hermes_node.tools import ToolError
from hermes_node.tools import safari as sf
from hermes_node.tools import safari_session as ss

REPO = Path(__file__).resolve().parents[3]
EXT_AGENT = REPO / "apps" / "browser-extension" / "src" / "page" / "agent.js"
EXT_I18N = REPO / "apps" / "browser-extension" / "src" / "page" / "overlay-i18n.ts"
JS_OFF = ("execution error: Error: You must enable 'Allow JavaScript from Apple Events' in the Developer section of "
          "Safari Settings to use 'do JavaScript'. (8)")


class FakeMac:
    """Plays osascript (by recognising which JXA script is run). The page answers from `page_results`."""

    def __init__(self):
        self.calls: list[list[str]] = []
        self.js_allowed = True
        self.automation = True
        self.running = True
        self.screen_allowed = True
        self.windows = {111: {"tabs": [["https://mail.google.com/", "Inbox"], ["https://amazon.com/", "Amazon"]], "cur": 1}}
        self.page_results: dict[str, object] = {}
        self.tokens: dict[tuple[int, int], str] = {}   # window.__vixiTok per tab
        self.ctl: dict[tuple[int, int], str] = {}      # window.__vixiCtl.state per tab
        self.js_log: list[str] = []

    async def __call__(self, argv, timeout):
        self.calls.append(argv)
        if argv[0] == "osascript":
            return self.osa(argv)
        raise AssertionError(argv)

    def osa(self, argv):
        script = argv[4]
        a = json.loads(argv[5]) if len(argv) > 5 else None
        if not self.automation and "Application('Safari')" in script:
            return 1, "", "execution error: Error: Not authorized to send Apple events to Safari. (-1743)"
        if script == sf.JXA_RUNNING:
            return 0, json.dumps({"running": self.running}), ""
        if script == sf.JXA_SCREEN_PREFLIGHT:
            return 0, json.dumps({"allowed": self.screen_allowed}), ""
        if script == sf.JXA_TABS:
            tabs = []
            for wid, w in self.windows.items():
                for i, (u, t) in enumerate(w["tabs"]):
                    row = {"tab": f"{wid}:{i + 1}", "window": str(wid), "index": i + 1, "url": u, "title": t, "active": i + 1 == w["cur"]}
                    if self.js_allowed and (wid, i + 1) in self.tokens and any(u.startswith(o) for o in (a or {}).get("origins", [])):
                        row["tok"] = self.tokens[(wid, i + 1)]
                    tabs.append(row)
            wins = [{"window": str(wid), "index": 1, "miniaturized": False, "zoomed": False, "tabs": len(w["tabs"]),
                     "left": 0, "top": 0, "width": 1200, "height": 800} for wid, w in self.windows.items()]
            return 0, json.dumps({"running": self.running, "tabs": tabs if self.running else [], "windows": wins,
                                  "focused_window": "111" if self.running else None}), ""
        if script == sf.JXA_OPEN:
            w = self.windows[int(a["window"]) if a["window"] else 111]
            w["tabs"].append([a["url"], "Loading"])
            if a["active"]:
                w["cur"] = len(w["tabs"])
            return 0, json.dumps({"tab": f"111:{len(w['tabs'])}", "window": "111"}), ""
        w = self.windows.get(a.get("w")) if a else None
        loc = (a["w"], a["i"]) if a and "i" in a else None
        if loc and (w is None or not 1 <= a["i"] <= len(w["tabs"])):
            return 1, "", f"execution error: Error: Error: HERMES:no_tab:Safari tab {a['w']}:{a['i']} is gone; call browser.tabs (-2700)"
        t = w["tabs"][a["i"] - 1] if loc else None
        if script == sf.JXA_INFO:
            return 0, json.dumps({"url": t[0], "title": self.title(loc, t), "current": w["cur"] == a["i"]}), ""
        if script == sf.JXA_CLOSE:
            w["tabs"].pop(a["i"] - 1)
            for k in sorted(k for k in self.tokens if k[0] == a["w"] and k[1] >= a["i"]):
                tok = self.tokens.pop(k)
                if k[1] > a["i"]:
                    self.tokens[(k[0], k[1] - 1)] = tok
            return 0, json.dumps({"closed": True}), ""
        if script == sf.JXA_ACTIVATE:
            w["cur"] = a["i"]
            return 0, json.dumps({"ok": True}), ""
        if script == sf.JXA_SHOT_PREP:
            if w["cur"] != a["i"]:
                return 1, "", "execution error: Error: Error: HERMES:background_tab:That tab is behind another tab in its Safari window (-2700)"
            return 0, json.dumps({"cg": a["w"], "prev": w["cur"]}), ""
        if script == sf.JXA_WINDOW_SET:
            return 0, json.dumps({"window": str(a["w"]), "miniaturized": False, "zoomed": False, "left": a.get("left", 0), "top": a.get("top", 0),
                                  "width": a.get("width", 1200), "height": a.get("height", 800), "tabs": len(self.windows[a["w"]]["tabs"])}), ""
        if script == sf.JXA_SET_URL:
            if a["url"]:
                t[0], t[1] = a["url"], "New page"
            return 0, json.dumps({"ok": True}), ""
        if script == sf.JXA_DOJS:
            if not self.js_allowed:
                return 1, "", JS_OFF
            return 0, json.dumps({"r": self.js(loc, a["code"])}), ""
        raise AssertionError(script[:200])

    def title(self, loc, t):
        return ss.MARK + t[1] if loc in self.tokens else t[1]

    def js(self, loc, code):
        self.js_log.append(code)
        if code.startswith("JSON.stringify({rs:document.readyState"):
            return json.dumps({"rs": "complete", "u": "x", "o": 1})
        status = lambda: json.dumps({"tok": self.tokens[loc], "ctl": self.ctl.get(loc, ""), "u": "u", "t": "t", "rs": "complete"})  # noqa: E731
        tok = re.search(r"__vixiTok',\{value:\"(v[0-9a-f]+)\"", code)
        if code.startswith("(function(){var w=window,E={};"):          # boot: hooks + indicator + agent
            self.tokens.setdefault(loc, tok.group(1))
            return status()
        if "return JSON.stringify({need:1" in code:                     # probe
            if loc not in self.tokens:
                return json.dumps({"need": 1, "tok": ""})
            return status()
        if "w.__hermesAgent[" in code:
            fn = json.loads(code.split("w.__hermesAgent[", 1)[1].split("]", 1)[0])
            res = self.page_results.get(fn, {"ok_" + fn: True})
            meta = {"u": "https://mail.google.com/", "t": "Inbox"}
            return json.dumps({"r": res if isinstance(res, str) else json.dumps(res), "m": meta})
        if "__vixiHooks.q(" in code:
            kind = json.loads(code.split("__vixiHooks.q(", 1)[1].split(",", 1)[0])
            res = self.page_results.get("hook:" + kind, {})
            return json.dumps({"r": json.dumps(res), "m": {}})
        return "1"


@pytest.fixture
def mac():
    return FakeMac()


@pytest.fixture
def clock():
    t = [1000.0]

    class C:
        def __call__(self):
            return t[0]

        def advance(self, s):
            t[0] += s
    return C()


async def _nosleep(_s):
    return None


@pytest.fixture
def safari(mac, clock):
    return sf.SafariBrowser(runner=mac, page_js="window.__hermesAgent={};", hooks_js_src="window.__vixiHooks={};",
                            overlay_js_src="window.__vixiOverlay={};", sleep=_nosleep, clock=clock, keeper=False)


# ------------------------------------------------------------------ tabs, open, close
async def test_tabs_lists_windows_and_marks_vixi_tabs(safari, mac):
    res = await safari.invoke("tabs", {})
    assert res["browser"] == "safari" and res["focused_window"] == "111"
    assert res["tabs"][0]["tab"] == "111:1" and res["tabs"][0]["hermes"] is False and res["tabs"][0]["vixi"] is None
    assert res["tabs"][0]["pinned"] is None and res["tabs"][0]["group"] is None  # Safari does not tell
    opened = await safari.invoke("open", {"url": "https://example.com/", "active": False})
    assert opened["tab"] == "111:3" and opened["opened"] is True
    res = await safari.invoke("tabs", {})
    assert [t["hermes"] for t in res["tabs"]] == [False, False, True]
    assert res["tabs"][2]["vixi"] == "active" and res["tabs"][0]["title"] == "Inbox"
    assert not res["tabs"][2]["title"].startswith(ss.MARK)  # the title marker never reaches the model
    assert mac.windows[111]["cur"] == 1  # opened in the background
    open_call = next(c for c in mac.calls if c[0] == "osascript" and c[4] == sf.JXA_OPEN)
    assert open_call[:4] == ["osascript", "-l", "JavaScript", "-e"] and json.loads(open_call[5])["url"] == "https://example.com/"
    mac.running = False
    assert (await safari.invoke("tabs", {}))["tabs"] == []


async def test_open_is_always_a_background_tab_and_installs_the_indicator(safari, mac):
    await safari.invoke("open", {"url": "https://example.com/", "background": False})   # the user's screen never changes
    assert json.loads(next(c for c in mac.calls if c[4] == sf.JXA_OPEN)[5])["active"] is False
    assert not [c for c in mac.calls if c[4] == sf.JXA_ACTIVATE]
    boot = next(c for c in mac.js_log if c.startswith("(function(){var w=window,E={};"))
    assert "window.__hermesAgent={}" in boot and "window.__vixiOverlay={}" in boot and "window.__vixiHooks={}" in boot
    assert mac.tokens[(111, 3)]


async def test_tokens_keep_the_vixi_flag_on_the_right_tab_when_tabs_move(safari, mac):
    await safari.invoke("open", {"url": "https://example.com/"})            # 111:3, Vixi's
    assert (await safari.invoke("close", {"tab": "111:1"})) == {"closed": True, "tab_closed": True}
    rows = (await safari.invoke("tabs", {}))["tabs"]
    assert [(t["tab"], t["hermes"]) for t in rows] == [("111:1", False), ("111:2", True)]
    # the page says the tab is where the token is, whatever the node believed
    rec = safari.session.at((111, 2))
    assert rec is not None and rec.opened


async def test_open_rejects_non_http_and_activate_close_navigate(safari, mac):
    for bad in ("javascript:alert(1)", "file:///etc/passwd", "ftp://x"):
        with pytest.raises(ToolError) as e:
            await safari.invoke("open", {"url": bad})
        assert e.value.code == "invalid"
    assert await safari.invoke("activate", {"tab": "111:2"}) == {"tab": "111:2", "window": "111"}
    assert mac.windows[111]["cur"] == 2
    nav = await safari.invoke("navigate", {"tab": "111:2", "url": "https://amazon.com/orders"})
    assert nav["tab"] == "111:2" and nav["url"].startswith("https://amazon.com/")
    with pytest.raises(ToolError) as e:
        await safari.invoke("close", {"tab": "111:9"})
    assert e.value.code == "no_tab" and "111:9" in e.value.message
    with pytest.raises(ToolError) as e:
        await safari.invoke("close", {"tab": "12"})
    assert e.value.code == "invalid"
    with pytest.raises(ToolError) as e:
        await safari.invoke("history", {})
    assert e.value.code == "unknown_tool"


async def test_page_tools_go_through_the_page_agent(safari, mac):
    mac.page_results["snapshot"] = {"snapshot": '- link "Inbox" [ref=e1]', "truncated": False}
    snap = await safari.invoke("snapshot", {"tab": "111:1"})
    assert snap["snapshot"] == '- link "Inbox" [ref=e1]' and snap["tab"] == "111:1" and snap["title"] == "Inbox"
    code = next(c for c in mac.js_log if 'w.__hermesAgent["snapshot"]' in c)
    assert '"{\\"max_chars\\": 20000}"' in code  # args travel as one JSON string
    mac.page_results["type"] = {"error": {"code": "no_element", "message": "element not found"}}
    with pytest.raises(ToolError) as e:
        await safari.invoke("type", {"tab": "111:1", "ref": "e9", "text": "hi"})
    assert e.value.code == "no_element"


async def test_the_ai_cursor_is_shown_before_the_action_with_a_plain_label(safari, mac):
    mac.page_results["resolve"] = {"x": 410.5, "y": 220, "name": "Sign in", "secret": ""}
    await safari.invoke("click", {"tab": "111:1", "ref": "e5"})
    log = mac.js_log
    cursor_i = next(i for i, c in enumerate(log) if "__vixiOverlay;if(!o)return 0" in c)
    click_i = next(i for i, c in enumerate(log) if 'w.__hermesAgent["click"]' in c)
    assert cursor_i < click_i  # the cursor arrives first
    msg = json.loads(log[cursor_i].split("o.apply(", 1)[1].split(");return r", 1)[0])
    assert msg == {"op": "cursor", "action": "click", "labelKey": "click", "labelArg": "Sign in", "x": 410.5, "y": 220}
    # a password field is never named by its value, and what is typed never reaches the label
    mac.page_results["resolve"] = {"x": 5, "y": 6, "name": "Password", "secret": "password"}
    mac.js_log.clear()
    await safari.invoke("type", {"tab": "111:1", "ref": "e7", "text": "hunter2"})
    typed = next(c for c in mac.js_log if "__vixiOverlay;if(!o)return 0" in c)
    assert '"labelKey": "typePw"' in typed and "hunter2" not in typed and "Password" not in typed.split("o.apply(", 1)[1].split(");", 1)[0]
    # a failing cursor never fails the tool
    mac.page_results["resolve"] = {"error": {"code": "no_element", "message": "gone"}}
    assert "ok_click" in await safari.invoke("click", {"tab": "111:1", "ref": "e9"})


async def test_frame_refs_are_routed_to_their_frame(safari, mac):
    await safari.invoke("click", {"tab": "111:1", "ref": "f3:e12"})
    code = next(c for c in mac.js_log if 'hermesAgent["click"]' in c)
    assert "__vixiHooks.f.win(3)" in code and '\\"ref\\": \\"e12\\"' in code
    args, frame = sf.SafariBrowser._split_frame({"ref": "e1", "text": "x"})
    assert frame is None and args["ref"] == "e1"
    with pytest.raises(ToolError):
        sf.SafariBrowser._split_frame({"frame": "abc"})


async def test_hook_tools_read_from_the_page_hooks(safari, mac):
    mac.page_results["hook:console"] = {"entries": [{"id": 1, "level": "error", "text": "boom"}], "total": 1, "last_id": 1}
    res = await safari.invoke("console", {"tab": "111:1", "level": "error"})
    assert res["entries"][0]["text"] == "boom"
    with pytest.raises(ToolError) as e:
        await safari.invoke("console", {"tab": "111:1", "reload": True})
    assert e.value.code in ("not_allowed", "invalid") and "reload" in e.value.message.lower()


async def test_unsupported_operations_say_why(safari, mac):
    for tool, args in (("pdf", {"tab": "111:1"}), ("downloads", {"tab": "111:1"}), ("tab_action", {"tab": "111:1", "action": "pin"})):
        with pytest.raises(ToolError) as e:
            await safari.invoke(tool, args)
        assert e.value.code == "not_allowed" and "Safari" in e.value.message


async def test_javascript_off_is_not_allowed_with_exact_instructions(safari, mac):
    mac.js_allowed = False
    with pytest.raises(ToolError) as e:
        await safari.invoke("snapshot", {"tab": "111:1"})
    assert e.value.code == "not_allowed"
    assert "Allow JavaScript from Apple Events" in e.value.message and "Show features for web developers" in e.value.message
    assert (await safari.invoke("tabs", {}))["tabs"][0]["tab"] == "111:1"   # listing needs no JavaScript
    opened = await safari.invoke("open", {"url": "https://example.com/"})    # neither does opening
    assert opened["opened"] is True
    mac.js_allowed, mac.automation = True, False
    with pytest.raises(ToolError) as e:
        await safari.invoke("tabs", {})
    assert e.value.code == "not_allowed" and "Automation" in e.value.message


# ------------------------------------------------------------------ the indicator state machine
async def test_stop_and_take_over_reach_the_node_and_end_the_call(safari, mac, clock):
    await safari.invoke("open", {"url": "https://example.com/"})
    loc = (111, 3)
    rec = safari.session.at(loc)
    mac.ctl[loc] = "stopped"                                    # the user pressed Stop on the pill
    with pytest.raises(ToolError) as e:
        await safari.invoke("snapshot", {"tab": "111:3"})
    assert e.value.code == "user_stopped"
    mac.ctl[loc] = "active"                                     # "Let Vixi continue"
    assert (await safari.invoke("snapshot", {"tab": "111:3"}))["tab"] == "111:3"
    mac.ctl[loc] = "takeover"
    with pytest.raises(ToolError) as e:
        await safari.invoke("click", {"tab": "111:3", "selector": "#x"})
    assert e.value.code == "user_took_over" and rec.state == "takeover"
    mac.ctl[loc] = "active"                                     # "Hand back to Vixi"
    await safari.invoke("click", {"tab": "111:3", "selector": "#x"})
    assert rec.state == "active"


def test_session_timers_and_bookkeeping():
    now = [0.0]
    s = ss.Session(lambda: now[0])
    a = s.adopt((1, 1), "va", opened=True)
    b = s.adopt((1, 2), "vb")
    assert s.due(now[0]) == []
    now[0] = ss.IDLE_S + 1
    assert [(r.token, k) for r, k in s.due(now[0])] == [("va", "idle"), ("vb", "idle")]
    a.state = "idle"
    now[0] = ss.RELEASE_S + 1
    assert {(r.token, k) for r, k in s.due(now[0])} == {("va", "release"), ("vb", "release")}
    s.release(b)
    assert s.by_token("vb") is None                              # a tab the user opened is forgotten
    s.release(a)
    assert s.by_token("va").state == "released" and s.live() == []  # one Vixi opened stays flagged
    c = s.adopt((1, 3), "vc")
    s.closed((1, 1))                                             # closing a tab slides the ones after it
    assert c.loc == (1, 2) and s.by_token("va") is None
    s.shift_for_new((1, 2))
    assert c.loc == (1, 3)
    s.reconcile([{"tab": "1:1", "url": "u1", "tok": "vc"}, {"tab": "1:2", "url": "u2"}])
    assert c.loc == (1, 1)
    s.reconcile([{"tab": "1:2", "url": "u2"}])
    assert s.by_token("vc") is None


def test_session_observe_maps_the_pill_to_states():
    now = [0.0]
    s = ss.Session(lambda: now[0])
    r = s.adopt((1, 1), "va")
    assert s.observe(r, "stopped").code == "user_stopped" and r.state == "stopped"
    with pytest.raises(ToolError):
        s.check(r)
    now[0] = ss.STOP_S + 1
    s.check(r)
    assert r.state == "active"                                   # Stop lapses after STOP_S
    assert r.ack and ss.active_state_message(r)["ack"] == "active"  # the indicator is told to settle the user's Stop
    assert s.observe(r, "takeover").code == "user_took_over"
    with pytest.raises(ToolError) as e:
        s.check(r)
    assert e.value.code == "user_took_over"
    assert s.observe(r, "active") is None and r.state == "active"
    s.observe(r, "dismissed")
    assert r.state == "released"


# ------------------------------------------------------------------ errors, diagnose, dispatcher, CLI
def test_osa_error_mapping():
    assert sf.map_osa_error(JS_OFF).code == "not_allowed"
    e = sf.map_osa_error("execution error: Error: Error: HERMES:no_tab:Safari tab 1:9 is gone; call browser.tabs (-2700)")
    assert (e.code, e.message) == ("no_tab", "Safari tab 1:9 is gone; call browser.tabs")
    assert sf.map_osa_error("execution error: Safari got an error: Can’t get window 1. Invalid index. (-1719)").code == "no_tab"
    assert sf.map_osa_error("Not authorized to send Apple events to Safari. (-1743)").code == "not_allowed"
    assert sf.map_osa_error("weird").code == "browser_error"


async def test_timeout_of_a_page_call_is_reported_as_a_dialog(safari, mac):
    async def hang(argv, timeout):
        if argv[0] == "osascript" and argv[4] == sf.JXA_DOJS:
            raise ToolError("timeout", "osascript did not answer within 20 s")
        return await mac(argv, timeout)
    safari.run = hang
    with pytest.raises(ToolError) as e:
        await safari.dojs((111, 1), "1")
    assert e.value.code == "dialog_suspected"


async def test_diagnose_reports_what_to_fix(safari, mac, monkeypatch):
    monkeypatch.setattr(sf.sys, "platform", "darwin")
    d = await safari.diagnose()
    assert d["running"] and d["automation"] and d["javascript"] and d["screen_recording"] and d["fixes"] == []
    mac.js_allowed = False
    d = await safari.diagnose()
    assert d["javascript"] is False and any("Allow JavaScript from Apple Events" in f for f in d["fixes"])
    mac.running = False
    d = await safari.diagnose()
    assert d["javascript"] is None and any("not running" in f for f in d["fixes"])


async def test_dispatcher_caps_and_routing(cfg, mac, clock):
    d = Dispatcher(cfg, notify=None)  # type: ignore[arg-type]
    assert "browser" not in d.caps()
    off = await d.invoke({"call_id": "c0", "tool": "browser.tabs", "args": {}})
    assert off["ok"] is False and off["result"]["error"]["code"] == "unknown_tool"
    cfg.browsers = ["safari"]
    fake = sf.SafariBrowser(runner=mac, page_js="", sleep=_nosleep, clock=clock, keeper=False)
    d = Dispatcher(cfg, notify=None, safari=fake)  # type: ignore[arg-type]
    caps = d.caps()
    assert caps[:2] == ["terminal", "file.read"] and caps[-2:] == ["browser", "browser.safari"]
    res = await d.invoke({"call_id": "c1", "tool": "browser.tabs", "args": {}, "timeout_s": 30})
    assert res["ok"] is True and res["result"]["tabs"][1]["title"] == "Amazon"
    mac.js_allowed = False
    res = await d.invoke({"call_id": "c2", "tool": "browser.snapshot", "args": {"tab": "111:1"}})
    assert res["ok"] is False and res["result"]["error"]["code"] == "not_allowed"
    assert d.register_params()["caps"][-2:] == ["browser", "browser.safari"]


async def test_dispatcher_browser_call_can_be_cancelled(cfg):
    started = asyncio.Event()

    class Slow:
        async def invoke(self, tool, args, timeout):
            started.set()
            await asyncio.sleep(30)

    cfg.browsers = ["safari"]
    d = Dispatcher(cfg, notify=None, safari=Slow())  # type: ignore[arg-type]
    task = asyncio.create_task(d.invoke({"call_id": "c9", "tool": "browser.wait", "args": {}, "timeout_s": 60}))
    await started.wait()
    await d.handle({"jsonrpc": "2.0", "id": 1, "method": "tool.cancel", "params": {"call_id": "c9"}})
    res = await asyncio.wait_for(task, 5)
    assert res["ok"] is False and res["result"]["error"]["code"] == "cancelled"


async def test_cli_enable_disable_status(cfg, mac, monkeypatch, capsys):
    monkeypatch.setattr(cli.sys, "platform", "darwin")
    monkeypatch.setattr(sf.sys, "platform", "darwin")
    fake = sf.SafariBrowser(runner=mac, page_js="", sleep=_nosleep, keeper=False)
    mac.js_allowed = False
    assert await cli._browser(cfg, "enable", "safari", safari=fake) == 0
    assert Config.load(cfg.home).browsers == ["safari"]
    out = capsys.readouterr().out
    assert "Safari control on" in out and "Allow JavaScript from Apple Events: no" in out
    assert "Show features for web developers" in out
    assert await cli._browser(cfg, "enable", "safari", safari=fake) == 0
    assert Config.load(cfg.home).browsers == ["safari"]  # not duplicated
    capsys.readouterr()
    await cli._browser(cfg, "status", None, as_json=True, safari=fake)
    js = json.loads(capsys.readouterr().out)
    assert js["safari"]["enabled"] is True and js["safari"]["javascript"] is False
    assert await cli._browser(cfg, "disable", "safari", safari=fake) == 0
    assert Config.load(cfg.home).browsers == []
    monkeypatch.setattr(cli.sys, "platform", "linux")
    assert await cli._browser(cfg, "enable", "safari", safari=fake) == 1


def test_cli_parser_has_browser_commands():
    p = cli.build_parser()
    assert p.parse_args(["browser", "enable", "safari"]).browser == "safari"
    assert p.parse_args(["browser", "status", "--json"]).json is True
    with pytest.raises(SystemExit):
        p.parse_args(["browser", "enable", "firefox"])


# ------------------------------------------------------------------ the page scripts
def test_page_agent_sync():
    """The Safari copy of the page script must be byte-identical to the extension's (docs/BROWSER.md)."""
    if not EXT_AGENT.exists():
        pytest.skip("apps/browser-extension/src/page/agent.js not in this checkout yet")
    assert sf.PAGE_JS_PATH.read_bytes() == EXT_AGENT.read_bytes(), (
        "copy apps/browser-extension/src/page/agent.js to python/hermes_node/src/hermes_node/tools/page_agent.js")


def test_page_agent_api_surface():
    src = sf.PAGE_JS_PATH.read_text(encoding="utf-8")
    assert "window.__hermesAgent" in src
    for fn in ("snapshot", "text", "click", "type", "press", "select", "scroll", "wait", "resolve", "frames", "hover", "drag"):
        assert fn in src
    assert "import " not in src.split("*/", 1)[-1] and "export " not in src  # plain JS, injectable with do JavaScript


def test_overlay_strings_equal_the_chrome_extensions():
    """vixi_overlay.js carries the same 23-locale table as overlay-i18n.ts (python/hermes_node/scripts/sync_overlay_strings.py)."""
    if not EXT_I18N.exists():
        pytest.skip("overlay-i18n.ts not in this checkout")
    r = subprocess.run(["python3", str(REPO / "python/hermes_node/scripts/sync_overlay_strings.py"), "--check"], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_injected_scripts_parse():
    for f in (sf.HOOKS_JS_PATH, sf.OVERLAY_JS_PATH, sf.PAGE_JS_PATH):
        r = subprocess.run(["node", "--check", str(f)], capture_output=True, text=True)
        assert r.returncode == 0, f"{f.name}: {r.stderr}"


# ------------------------------------------------------------------ screenshots: one window, never the display
class ShotMac(FakeMac):
    """FakeMac that also plays screencapture / sips and answers the page-geometry script."""

    def __init__(self):
        super().__init__()
        self.shots: list[list[str]] = []
        self.sips_z: list[int] = []
        self.capture_error = ""
        self.switch_during_capture = False

    async def __call__(self, argv, timeout):
        if argv[0] == "screencapture":
            self.calls.append(argv)
            self.shots.append(argv)
            if self.capture_error:
                return 1, "", self.capture_error
            Path(argv[-1]).write_bytes(b"PNG")
            if self.switch_during_capture:
                self.windows[111]["cur"] = 2
            return 0, "", ""
        if argv[0] == "sips":
            self.calls.append(argv)
            if "-g" in argv:
                return 0, "  pixelWidth: 2400\n  pixelHeight: 1600\n", ""
            Path(argv[argv.index("--out") + 1]).write_bytes(b"JPEG" * 10)
            if "-Z" in argv:
                self.sips_z.append(int(argv[argv.index("-Z") + 1]))
            return 0, "", ""
        return await super().__call__(argv, timeout)

    def js(self, loc, code):
        if code.startswith("JSON.stringify({ow:outerWidth"):
            return json.dumps({"ow": 1200, "oh": 800, "iw": 1200, "ih": 740, "dpr": 2})
        return super().js(loc, code)


@pytest.fixture
def shot_mac():
    return ShotMac()


@pytest.fixture
def shot_safari(shot_mac, clock):
    return sf.SafariBrowser(runner=shot_mac, page_js="window.__hermesAgent={};", hooks_js_src="window.__vixiHooks={};",
                            overlay_js_src="window.__vixiOverlay={};", sleep=_nosleep, clock=clock, keeper=False)


LIVE = {"live": True, "max_w": 960, "quality": 55, "max_b64": 270_000}


async def test_live_screenshot_captures_only_the_tabs_window_and_crops_the_toolbar(shot_safari, shot_mac):
    res = await shot_safari.invoke("screenshot", {"tab": "111:1", **LIVE})
    assert res["mime"] == "image/jpeg" and res["data"] and res["viewport"] == {"w": 1200, "h": 740}
    assert len(shot_mac.shots) == 1 and shot_mac.shots[0][:7] == ["screencapture", "-x", "-o", "-t", "png", "-l", "111"]  # by window id
    assert "-R" not in shot_mac.shots[0] and "-m" not in shot_mac.shots[0]                                           # never a display / region capture
    crop = next(c for c in shot_mac.calls if c[0] == "sips" and "-c" in c)
    assert crop[crop.index("--cropOffset") + 1] == "120"    # the 60 pt toolbar at 2x is cut off the top
    assert shot_mac.windows[111]["cur"] == 1                # the user's tab selection was never touched


async def test_a_background_tab_is_refused_without_switching_or_capturing(shot_safari, shot_mac):
    with pytest.raises(ToolError) as e:
        await shot_safari.invoke("screenshot", {"tab": "111:2", **LIVE})
    assert e.value.code == "background_tab"
    assert shot_mac.shots == [] and shot_mac.windows[111]["cur"] == 1
    assert not [c for c in shot_mac.calls if c[0] == "osascript" and c[4] in (sf.JXA_ACTIVATE,)]


async def test_a_tab_switch_during_the_capture_throws_the_picture_away(shot_safari, shot_mac):
    shot_mac.switch_during_capture = True       # the user selects another tab while the window is photographed
    with pytest.raises(ToolError) as e:
        await shot_safari.invoke("screenshot", {"tab": "111:1", **LIVE})
    assert e.value.code == "background_tab"


async def test_missing_screen_recording_has_its_own_code_and_never_falls_back_to_the_display(shot_safari, shot_mac):
    shot_mac.screen_allowed = False
    with pytest.raises(ToolError) as e:
        await shot_safari.invoke("screenshot", {"tab": "111:1", **LIVE})
    assert e.value.code == "screen_recording_denied" and "Allow Screen Recording for Vixi AI" in e.value.message
    shot_mac.screen_allowed = True
    shot_mac.capture_error = "screencapture: capture not permitted"
    with pytest.raises(ToolError) as e:
        await shot_safari.invoke("screenshot", {"tab": "111:1", **LIVE})
    assert e.value.code == "screen_recording_denied"
    assert all("-l" in c and c[c.index("-l") + 1] == "111" for c in shot_mac.shots)


async def test_a_window_that_cannot_be_captured_is_capture_failed_not_a_permission_error(shot_safari, shot_mac):
    shot_mac.capture_error = "could not create image from window"
    with pytest.raises(ToolError) as e:
        await shot_safari.invoke("screenshot", {"tab": "111:1", **LIVE})
    assert e.value.code == "capture_failed"


# ------------------------------------------------------------------ abilities of docs/BROWSER-PARITY.md (v4 page agent)
async def test_form_input_find_snapshot_click_and_press_args_reach_the_page_agent(safari, mac):
    mac.page_results["form_input"] = {"set": True, "kind": "multiselect", "value": ["a", "c"]}
    res = await safari.invoke("form_input", {"tab": "111:1", "ref": "e4", "value": ["a", "c"]})
    assert res["set"] is True and res["value"] == ["a", "c"]
    code = next(c for c in mac.js_log if 'w.__hermesAgent["form_input"]' in c)
    assert '\\"value\\": [\\"a\\", \\"c\\"]' in code
    with pytest.raises(ToolError):
        await safari.invoke("form_input", {"tab": "111:1", "ref": "e4"})
    with pytest.raises(ToolError):
        await safari.invoke("form_input", {"tab": "111:1", "value": "x"})
    await safari.invoke("find", {"tab": "111:1", "query": "search box"})
    assert '\\"query\\": \\"search box\\"' in next(c for c in mac.js_log if 'w.__hermesAgent["find"]' in c)
    await safari.invoke("click", {"tab": "111:1", "ref": "e1", "clicks": 3, "modifiers": ["cmd"]})
    cl = next(c for c in mac.js_log if 'w.__hermesAgent["click"]' in c)
    assert '\\"clicks\\": 3' in cl and '\\"modifiers\\": [\\"cmd\\"]' in cl
    await safari.invoke("press", {"tab": "111:1", "key": "Meta+a Backspace", "repeat": 2})
    assert '\\"repeat\\": 2' in next(c for c in mac.js_log if 'w.__hermesAgent["press"]' in c)
    await safari.invoke("scroll", {"tab": "111:1", "x": 5, "y": 6, "direction": "down", "amount": 3})
    assert '\\"amount\\": 3' in next(c for c in mac.js_log if 'w.__hermesAgent["scroll"]' in c)
    await safari.invoke("snapshot", {"tab": "111:1", "filter": "interactive", "depth": 2})
    assert '\\"filter\\": \\"interactive\\"' in next(c for c in mac.js_log if 'w.__hermesAgent["snapshot"]' in c)
    await safari.invoke("text", {"tab": "111:1", "main": True})
    assert '\\"main\\": true' in next(c for c in mac.js_log if 'w.__hermesAgent["text"]' in c)


def test_script_body_top_level_await_and_return():
    assert sf.script_body("document.title") == "document.title"
    assert sf.script_body("await fetch('/x').then(r => r.status)") == "(async function(){return (await fetch('/x').then(r => r.status)\n);})()"
    # statements with await and no return: the last statement is the value
    body = sf.script_body("const r = await fetch('/x'); r.status")
    assert body.startswith("(async function(){const r = await fetch('/x');") and body.rstrip().endswith("return (r.status);})()")
    assert sf.script_body("a = 1;\nreturn a") == "(async function(){a = 1;\nreturn a\n})()"
    assert "return (" not in sf.script_body("const r = await f(); const q = 2;")     # a trailing declaration has no value
    js = sf.eval_js("await Promise.resolve(5)")
    assert "(async function(){return (await Promise.resolve(5)" in js


async def test_evaluate_runs_the_async_wrapper(safari, mac):
    await safari.invoke("evaluate", {"tab": "111:1", "expression": "const r = await fetch('/x');\nreturn r.status"})
    assert any("(async function(){const r = await fetch('/x');\nreturn r.status" in c for c in mac.js_log)


async def test_console_pattern_and_network_url_pattern_go_to_the_hooks(safari, mac):
    mac.page_results["hook:console"] = {"entries": [], "total": 0, "last_id": 0}
    await safari.invoke("console", {"tab": "111:1", "pattern": "fail|boom"})
    assert '\\"pattern\\": \\"fail|boom\\"' in next(c for c in mac.js_log if '__vixiHooks.q("console"' in c)
    mac.page_results["hook:network"] = {"requests": [], "total": 0}
    await safari.invoke("network", {"tab": "111:1", "url_pattern": "/api/"})
    assert '\\"url_pattern\\": \\"/api/\\"' in next(c for c in mac.js_log if '__vixiHooks.q("network"' in c)


async def test_upload_by_coordinates(safari, mac):
    f = {"name": "a.png", "mime": "image/png", "data_b64": "cG5n"}
    mac.page_results["upload"] = {"uploaded": [{"name": "a.png"}], "via": "drop"}
    res = await safari.invoke("upload", {"tab": "111:1", "x": 40, "y": 50, "files": [f]})
    assert res["via"] == "drop"
    up = next(c for c in mac.js_log if 'w.__hermesAgent["upload"]' in c)
    assert '\\"x\\": 40' in up and '\\"y\\": 50' in up
    with pytest.raises(ToolError):
        await safari.invoke("upload", {"tab": "111:1", "files": [f]})


async def test_window_resize_by_tab(safari, mac):
    res = await safari.invoke("window", {"action": "resize", "tab": "111:2", "width": 900, "height": 650})
    assert res["window"] == "111" and res["width"] == 900 and res["height"] == 650
    with pytest.raises(ToolError):
        await safari.invoke("window", {"action": "resize", "width": 900})


async def test_screenshot_scale_and_zoom(shot_safari, shot_mac):
    # a clip is a zoom: enlarged to about 900 px wide, at most 3x (a 300 css px wide clip -> 900 px)
    r = await shot_safari.invoke("screenshot", {"tab": "111:1", "clip": {"x": 0, "y": 0, "width": 300, "height": 150}})
    assert r["scale"] == 3.0 and shot_mac.sips_z[0] == 900
    # scale is picture pixels per CSS pixel: the 1200 css px wide viewport at 0.5 -> 600 px on the long edge
    r = await shot_safari.invoke("screenshot", {"tab": "111:1", "scale": 0.5})
    assert r["scale"] == 0.5 and shot_mac.sips_z[-1] == 600
    r = await shot_safari.invoke("screenshot", {"tab": "111:1"})
    assert "scale" not in r and shot_mac.sips_z[-1] == 1600          # unchanged default ladder


async def test_record_status_and_clear_without_a_recording(safari, mac):
    assert (await safari.invoke("record", {"tab": "111:1", "action": "status"})) == {"recording": False, "frames": 0}
    assert (await safari.invoke("record", {"tab": "111:1", "action": "clear"})) == {"cleared": True}
    with pytest.raises(ToolError):
        await safari.invoke("record", {"tab": "111:1", "action": "frame", "index": 0})
