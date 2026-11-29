"""The user's own browser (docs/BROWSER.md): capability-aware node resolution, the agent socket route
POST /browser/<tool>, the user_browser_* plugin tools (incl. the native-image screenshot) and approval classes.

Integration tests run the real Agent + TunnelClient against a fake edge that relays to two devices: a computer
(the real hermes_node Dispatcher) and a browser (a fake Hermes for Chrome answering browser.* tools)."""
from __future__ import annotations

import asyncio
import base64
import json
import sys
import types
from pathlib import Path

import pytest

from hermes_cloud import browser as browser_route
from hermes_cloud.agent import Agent
from hermes_cloud.config import Settings
from hermes_cloud.hands import HandsError, HandsRouter, Node
from hermes_cloud.hermes_plugin import approvals, browser as plugin_browser, client as plugin_client, prompt
from hermes_cloud.hermes_plugin import _computers_only
from fakes import API_KEY, TOKEN, FakeEdge, make_fake_api

NODE_SRC = Path(__file__).resolve().parents[2] / "hermes_node" / "src"
sys.path.insert(0, str(NODE_SRC))
try:
    from hermes_node.config import Config as NodeConfig
    from hermes_node.hnp import Dispatcher
except Exception as exc:  # pragma: no cover
    pytest.skip(f"hermes_node not importable: {exc}", allow_module_level=True)

COMPUTER, CHROME = "dev_mac", "dev_chrome"
COMPUTER_CAPS = ["terminal", "file.read", "file.write", "file.list", "tool.cancel", "tool.stream"]
# A tiny valid JPEG (1x1).
JPEG_B64 = ("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwS"
            "ExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=")


# ---------------------------------------------------------------------------------------------- resolution (unit)
def _router(nodes: list[Node], now: float = 1000.0) -> HandsRouter:
    async def nop(frame):
        return None
    r = HandsRouter(nop, clock=lambda: now)
    for n in nodes:
        r.nodes[n.device_id] = n
    return r


def _nodes(now: float = 1000.0) -> list[Node]:
    return [
        Node(device_id="d-mac", node_id="n-mac", name="Alex's MacBook", os="macos", last_seen=now,
             caps=COMPUTER_CAPS + ["browser", "browser.safari"]),
        Node(device_id="d-chrome", node_id="d-chrome", name="Alex's Chrome", os="chrome", last_seen=now,
             caps=["browser", "browser.chrome"]),
        Node(device_id="d-pc", node_id="n-pc", name="Build PC", os="linux", last_seen=now, caps=COMPUTER_CAPS),
    ]


def test_resolve_filters_by_capability():
    r = _router(_nodes())
    # computers: the Chrome extension is never a computer
    with pytest.raises(HandsError) as e:
        r.resolve("alex's chrome", "computer")
    assert e.value.code == "node_not_found"
    assert r.resolve("build", "computer").device_id == "d-pc"
    assert r.resolve("alex", "computer").device_id == "d-mac"  # prefix now unique among computers
    with pytest.raises(HandsError) as e:
        r.resolve("alex")  # no cap: old behaviour, ambiguous
    assert e.value.code == "node_ambiguous"
    # browsers by kind, name or id
    assert r.resolve("chrome", "browser").device_id == "d-chrome"
    assert r.resolve("Safari", "browser").device_id == "d-mac"
    assert r.resolve("edge", "browser").device_id == "d-chrome"  # any Chromium runs the extension
    assert r.resolve("alex's chrome", "browser").device_id == "d-chrome"
    with pytest.raises(HandsError) as e:
        r.resolve("build pc", "browser")
    assert e.value.code == "browser_not_found" and "Alex's Chrome" in e.value.message
    with pytest.raises(HandsError) as e:
        r.resolve(None, "browser")  # two online browsers
    assert e.value.code == "browser_required" and set(e.value.extra["browsers"]) == {"Alex's MacBook", "Alex's Chrome"}
    r.nodes["d-mac"].offline = True
    assert r.resolve(None, "browser").device_id == "d-chrome"
    # public(): browser field for the clients and the plugin
    pub = {n["id"]: n for n in r.list()}
    assert pub["d-chrome"]["browser"] == {"kind": "chrome", "kinds": ["chrome"]} and pub["d-chrome"]["computer"] is False
    assert pub["d-mac"]["browser"]["kind"] == "safari" and pub["d-mac"]["computer"] is True
    assert pub["d-pc"]["browser"] is None


async def test_register_keeps_the_desktop_app_version_for_devices():
    # QA-006: Devices flags apps from before in-app updates; a self-updating app reports its version on register.
    r = _router([])
    await r._on_request("d-new", {"jsonrpc": "2.0", "id": "1", "method": "node.register",
                                  "params": {"node_id": "n1", "name": "Mac", "os": "macos", "version": "0.3.0", "app_version": "26.1109.1430"}})
    await r._on_request("d-old", {"jsonrpc": "2.0", "id": "2", "method": "node.register",
                                  "params": {"node_id": "n2", "name": "Old Mac", "os": "macos", "version": "0.2.2"}})
    pub = {n["id"]: n for n in r.list()}
    assert pub["d-new"]["app_version"] == "26.1109.1430" and pub["d-new"]["version"] == "0.3.0"
    assert pub["d-old"]["app_version"] is None and pub["d-old"]["version"] == "0.2.2"
    for t in list(r._tasks):
        t.cancel()


def test_resolve_keeps_existing_computers_working():
    # a node registered without caps (older/partial registration) is still a computer, unless its os is a browser
    r = _router([Node(device_id="d1", name="Old box", os="macos", last_seen=1000.0)])
    assert r.resolve(None, "computer").device_id == "d1"
    r = _router([Node(device_id="d2", name="Old chrome", os="chrome", last_seen=1000.0)])
    with pytest.raises(HandsError) as e:
        r.resolve(None, "computer")
    assert e.value.code == "no_nodes"
    assert "`vixi-node login`" in e.value.message and "hermes" not in e.value.message.lower()
    assert r.resolve(None, "browser").device_id == "d2"


def test_no_browser_errors_explain_how_to_connect():
    r = _router([_nodes()[2]])
    with pytest.raises(HandsError) as e:
        r.resolve(None, "browser")
    assert e.value.code == "no_browser"
    assert 'id="chrome"' in e.value.message and 'id="safari"' in e.value.message and "Connections" not in e.value.message
    assert "browser_handoff" in e.value.message and e.value.extra["options"][0] == "cloud_browser_handoff"
    assert "Nothing was done" in e.value.message
    assert "Let Vixi open its own Chrome window" in e.value.message and "computer_use" in e.value.message  # not the whole-screen tool
    r = _router([_nodes()[1]])
    with pytest.raises(HandsError) as e:
        r.resolve("safari", "browser")
    assert e.value.code == "no_browser" and 'connectors(action="connect", id="safari")' in e.value.message
    with pytest.raises(HandsError) as e:
        r.resolve("firefox", "browser")
    assert e.value.code == "no_browser" and "can't be connected" in e.value.message


async def test_browser_offline_error_is_friendly():
    nodes = _nodes()
    nodes[1].last_seen = 0.0  # stale chrome
    r = _router([nodes[1]], now=1000.0)
    with pytest.raises(HandsError) as e:
        await r.invoke(None, "browser.tabs", {}, cap="browser")
    assert e.value.code == "browser_offline"
    # S10 (owner PDF p1): offline is the extension link, never "no internet"; the Reconnect button shows the steps
    assert e.value.message.startswith("Your Chrome isn't connected right now: its Vixi extension is not connected (not an "
                                      "internet problem")
    assert "Opening Chrome reconnects it by itself" not in e.value.message
    assert "press Reconnect" in e.value.message and "Do not retry in a loop" in e.value.message
    assert 'connectors(action="connect", id="chrome")' in e.value.message and "Nothing was done." in e.value.message
    assert e.value.extra["options"] == ["ask_user", "retry_later", "cloud_browser"]
    d = e.value.to_dict()
    assert d["ok"] is False and d["error"]["code"] == "browser_offline"
    safari = _nodes()[0]
    safari.offline = True
    safari.caps = ["browser", "browser.safari"]
    r = _router([safari])
    with pytest.raises(HandsError) as e:
        await r.invoke("safari", "browser.tabs", {}, cap="browser")
    assert e.value.code == "browser_offline" and "Your Safari isn't connected" in e.value.message
    assert "`vixi-node run`" in e.value.message and "hermes" not in e.value.message.lower()
    off = HandsRouter.offline_error(_nodes()[0], 1000.0)
    assert off.code == "node_offline" and "open Vixi AI on it" in off.message and "hermes" not in off.message.lower()


def _chromes(now: float, seen: list[float], registered: list[float] | None = None) -> list[Node]:
    return [Node(device_id=f"d-c{i}", node_id=f"d-c{i}", name=f"Chrome on Mac {i + 1}", os="chrome", caps=["browser", "browser.chrome"],
                 last_seen=ls, registered_at=(registered or [0.0] * len(seen))[i]) for i, ls in enumerate(seen)]


def test_all_offline_picks_the_newest_install_not_just_the_last_seen_tie():
    r = _router(_chromes(1000.0, [100.0, 100.0, 100.0], [10.0, 30.0, 20.0]))
    assert r.resolve(None, "browser").device_id == "d-c1"          # same last seen: the newest registration
    r = _router(_chromes(1000.0, [100.0, 500.0, 100.0], [90.0, 10.0, 95.0]))
    assert r.resolve(None, "browser").device_id == "d-c1"          # the most recently seen still wins
    r = _router(_chromes(1000.0, [100.0, 1000.0, 100.0]))
    assert r.resolve(None, "browser").device_id == "d-c1"          # any online one before the offline replaced installs


def test_stale_offline_says_it_may_have_been_replaced_and_what_to_do():
    n = _chromes(5000.0, [100.0])[0]
    e = HandsRouter.browser_offline_error(n, 5000.0)
    assert e.code == "browser_offline" and "replaced by a re-install" in e.message
    assert "Reconnect" in e.message and "Do not retry in a loop" in e.message and "computer_use" in e.message
    assert "reconnects it by itself" not in e.message


@pytest.mark.asyncio
async def test_a_browser_that_is_registering_right_now_is_waited_for_once(monkeypatch):
    clock = [1000.0]
    nodes = _chromes(1000.0, [1000.0 - 10.0])                      # its socket just dropped (seen 10 s ago)
    nodes[0].offline = True
    r = HandsRouter(lambda f: asyncio.sleep(0), clock=lambda: clock[0])
    r.nodes[nodes[0].device_id] = nodes[0]
    sent = {}

    async def fake_invoke(n, tool, args, **kw):
        sent["device"] = n.device_id
        return {"ok": True}
    monkeypatch.setattr(r, "_invoke", fake_invoke)
    real_sleep = asyncio.sleep

    async def sleep(s):
        clock[0] += s
        if clock[0] >= 1001.0 and "d-new" not in r.nodes:          # the new install registers during the wait
            r.nodes["d-new"] = Node(device_id="d-new", node_id="d-new", name="Chrome on Mac 2", os="chrome",
                                    caps=["browser", "browser.chrome"], last_seen=clock[0], registered_at=clock[0])
        await real_sleep(0)
    monkeypatch.setattr("hermes_cloud.hands.asyncio.sleep", sleep)
    await r.invoke(None, "browser.tabs", {}, cap="browser")
    assert sent["device"] == "d-new"


@pytest.mark.asyncio
async def test_a_long_dead_browser_is_reported_at_once_without_waiting(monkeypatch):
    nodes = _chromes(5000.0, [100.0])
    r = _router(nodes, now=5000.0)
    waited = []

    async def sleep(s):
        waited.append(s)
    monkeypatch.setattr("hermes_cloud.hands.asyncio.sleep", sleep)
    with pytest.raises(HandsError) as e:
        await r.invoke(None, "browser.tabs", {}, cap="browser")
    assert e.value.code == "browser_offline" and waited == []


# ---------------------------------------------------------------------------------------------- validation (unit)
@pytest.mark.parametrize("tool,args,expect", [
    ("open", {"url": "gmail.com"}, {"url": "https://gmail.com"}),
    ("open", {"url": "https://a.b/c?d", "active": True, "window": 3}, {"url": "https://a.b/c?d", "active": True, "window": "3"}),
    ("navigate", {"tab": 12, "action": "back"}, {"tab": "12", "action": "back"}),
    ("click", {"tab": "1:2", "ref": "e12", "double": True}, {"tab": "1:2", "ref": "e12", "double": True}),
    ("click", {"x": 10, "y": 20.5}, {"x": 10, "y": 20.5}),
    ("type", {"text": "hello", "submit": True}, {"text": "hello", "submit": True}),
    ("press", {"key": "Meta+a"}, {"key": "Meta+a"}),
    ("select", {"selector": "#size", "label": "M"}, {"selector": "#size", "label": "M"}),
    ("scroll", {}, {"direction": "down"}),
    ("snapshot", {"max_chars": 5}, {"max_chars": 1000}),
    ("text", {"max_chars": 800}, {"max_chars": 1000}),
    ("wait", {"text": "Inbox", "timeout_ms": 999999}, {"text": "Inbox", "timeout_ms": 90000}),
    ("wait", {"gone": "#spinner", "network_idle": True}, {"gone": "#spinner", "network_idle": True}),
    ("open", {"url": "x.io", "background": True}, {"url": "https://x.io", "background": True}),
    ("snapshot", {"ref": "f3:e12", "frames": False}, {"ref": "f3:e12", "frames": False}),
    ("text", {"selector": "#t", "offset": 600, "frame": "f3"}, {"selector": "#t", "offset": 600, "frame": "f3"}),
    ("scroll", {"selector": "#list", "dy": 200, "dx": -5}, {"selector": "#list", "dy": 200, "dx": -5}),
    ("scroll", {"direction": "right"}, {"direction": "right"}),
    ("screenshot", {"ref": "e4"}, {"ref": "e4"}),
    ("hover", {"tab": 3, "selector": "#menu", "duration_ms": 9999}, {"tab": "3", "selector": "#menu", "duration_ms": 5000}),
    ("dom", {"selector": "#pricing", "mode": "outer_html"}, {"selector": "#pricing", "mode": "outer_html"}),
    ("dom", {"mode": "source"}, {"mode": "source"}),
    ("find", {"text": "invoice", "select": True}, {"text": "invoice", "select": True}),
    ("storage", {"kind": "cookies"}, {"kind": "cookies"}),
    ("console", {"level": "error,warn", "reload": True}, {"level": "error,warn", "reload": True}),
    ("network", {"status": "4XX", "failed_only": True, "limit": 9999}, {"status": "4xx", "failed_only": True, "limit": 300}),
    ("network", {"request_id": "12.3", "body": True}, {"request_id": "12.3", "body": True}),
    ("dialog", {"action": "accept", "text": "Bob"}, {"action": "accept", "text": "Bob"}),
    ("drag", {"from": {"selector": "#a"}, "to": {"ref": "e2"}, "steps": 5}, {"from": {"selector": "#a"}, "to": {"ref": "e2"}, "steps": 5}),
    ("drag", {"from": {"x": 1, "y": 2}, "dx": 40}, {"from": {"x": 1.0, "y": 2.0}, "dx": 40.0}),
    ("emulate", {"device": "iPhone-15", "color_scheme": "dark"}, {"device": "iphone-15", "color_scheme": "dark"}),
    ("emulate", {"reset": True}, {"reset": True}),
    ("pdf", {"landscape": True}, {"landscape": True}),
    ("window", {"action": "new", "url": "gmail.com", "incognito": True}, {"action": "new", "url": "https://gmail.com", "incognito": True}),
    ("window", {"action": "resize", "window": 4, "width": 800}, {"action": "resize", "window": "4", "width": 800}),
    ("tab_action", {"tab": 9, "action": "group", "title": "Mine", "color": "blue"}, {"tab": "9", "action": "group", "title": "Mine", "color": "blue"}),
    ("evaluate", {"expression": "document.title"}, {"expression": "document.title"}),
    ("tabs", {"tab": "ignored"}, {}),
])
def test_validate_maps_args(tool, args, expect):
    assert browser_route.validate(tool, args) == expect


@pytest.mark.parametrize("tool,args", [
    ("open", {}), ("open", {"url": "javascript:alert(1)"}), ("open", {"url": "chrome://settings"}),
    ("open", {"url": "file:///etc/passwd"}), ("navigate", {"tab": "1"}),
    ("navigate", {"tab": "1", "url": "https://x.y", "action": "back"}), ("navigate", {"action": "sideways"}),
    ("click", {"tab": "1"}), ("click", {"ref": "e1; drop"}), ("click", {"x": 1}), ("click", {"ref": "e1", "button": "x"}),
    ("hover", {"tab": "1"}), ("dom", {"mode": "outer_html"}), ("dom", {"selector": "a", "mode": "eval"}), ("find", {}),
    ("storage", {"kind": "cookiejar"}), ("console", {"level": "loud"}), ("network", {"status": "999"}), ("dialog", {"action": "explode"}),
    ("drag", {"from": {"selector": "#a"}}), ("drag", {"to": {"selector": "#a"}}), ("upload", {"selector": "#f"}),
    ("upload", {"selector": "#f", "files": [{"path": "/etc/passwd"}]}), ("emulate", {}), ("emulate", {"device": "toaster"}),
    ("window", {"action": "close"}), ("window", {"action": "state", "window": 1}), ("tab_action", {"tab": "1", "action": "explode"}),
    ("tab_action", {"action": "pin"}), ("click", {"ref": "e1", "frame": "x;drop"}),
    ("type", {"ref": "e1"}), ("type", {"text": 5}), ("press", {"key": "Hyper+a"}), ("select", {"ref": "e1"}),
    ("scroll", {"direction": "sideways"}), ("wait", {}), ("evaluate", {}), ("close", {"tab": True}), ("nope", {}),
])
def test_validate_rejects(tool, args):
    with pytest.raises(browser_route.Invalid):
        browser_route.validate(tool, args)


def test_timeouts_and_active_tab():
    assert browser_route.timeout_for("open") == browser_route.timeout_for("navigate") == 45
    assert browser_route.timeout_for("wait") == 100
    assert browser_route.timeout_for("click") == browser_route.timeout_for("screenshot") == 30
    res = {"tabs": [{"tab": "1", "window": 1, "active": True}, {"tab": "7", "window": 2, "active": True},
                    {"tab": "8", "window": 2, "active": False}], "focused_window": 2}
    assert browser_route.active_tab(res) == "7"
    assert browser_route.active_tab({"tabs": [{"tab": 3, "active": True}]}) == "3"
    assert browser_route.active_tab({"tabs": []}) is None


# ---------------------------------------------------------------------------------------------- approvals (unit)
def test_approval_classification():
    acting = {"user_browser_click", "user_browser_type", "user_browser_evaluate", "user_browser_press",
              "user_browser_select", "user_browser_navigate", "user_browser_open", "user_browser_close"}
    assert acting <= approvals.RISKY_TOOLS
    for name in ("user_browser_tabs", "user_browser_snapshot", "user_browser_text", "user_browser_screenshot",
                 "user_browser_wait", "user_browser_scroll", "user_browser_activate"):
        assert name not in approvals.RISKY_TOOLS
    assert plugin_browser.READ_ONLY | plugin_browser.ACTING == set(plugin_browser.SCHEMAS)
    assert not plugin_browser.READ_ONLY & plugin_browser.ACTING
    # the v0.7 tools: DevTools reads and hover never ask; dialogs, drag, upload, windows and tab arrangement do
    for name in ("hover", "dom", "find", "storage", "console", "errors", "network", "pdf", "downloads", "emulate"):
        assert f"user_browser_{name}" not in approvals.RISKY_TOOLS, name
    for name in ("dialog", "drag", "upload", "window", "tab_action"):
        assert f"user_browser_{name}" in approvals.RISKY_TOOLS, name
    # batch is run by the plugin itself (every step goes through the approval hook), so the route has no browser.batch
    assert {f"user_browser_{t}" for t in browser_route.TOOLS} | {"user_browser_batch"} == set(plugin_browser.SCHEMAS)
    for name in ("form_input",):
        assert f"user_browser_{name}" in approvals.RISKY_TOOLS, name
    for name in ("record", "batch"):
        assert f"user_browser_{name}" not in approvals.RISKY_TOOLS, name


def test_upload_files_come_from_the_workspace_only(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    ws = tmp_path / "workspaces" / "w"
    ws.mkdir(parents=True)
    (ws / "cv.pdf").write_bytes(b"%PDF-1.4 hello")
    (tmp_path / ".env").write_text("SECRET=1")
    out = browser_route.validate("upload", {"selector": "#f", "files": [{"path": "w/cv.pdf"}, {"name": "n.txt", "text": "hi"}]})
    assert [f["name"] for f in out["files"]] == ["cv.pdf", "n.txt"] and out["files"][0]["mime"] == "application/pdf"
    for bad in (str(tmp_path / ".env"), "../.env", "/etc/hosts", "w/missing.pdf"):
        with pytest.raises(browser_route.Invalid):
            browser_route.validate("upload", {"selector": "#f", "files": [{"path": bad}]})
    (ws / "big.bin").write_bytes(b"0" * (browser_route.UPLOAD_MAX_BYTES + 1))
    with pytest.raises(browser_route.Invalid):
        browser_route.validate("upload", {"selector": "#f", "files": [{"path": "w/big.bin"}]})


def test_pdf_result_is_saved_not_shown(tmp_path, monkeypatch):
    import base64
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    raw = b"%PDF-1.7 body"
    out = plugin_browser.pdf_result({"ok": True, "node": "Alex's Chrome", "result": {"mime": "application/pdf", "data": base64.b64encode(raw).decode(), "bytes": len(raw)}})
    assert out["ok"] is True and "data" not in out["result"]
    saved = Path(out["result"]["path"])
    assert saved.read_bytes() == raw and saved.parent == tmp_path / "workspaces" / "browser-pdfs"
    bad = plugin_browser.pdf_result({"ok": True, "result": {"data": base64.b64encode(b"nope").decode()}})
    assert bad["ok"] is False and bad["error"]["code"] == "bad_pdf"


def test_pre_tool_call_browser_actions_follow_the_seam_and_ask_only_without_it(monkeypatch):
    calls: list = []
    fake_tools = types.ModuleType("tools")
    fake_approval = types.ModuleType("tools.approval")
    fake_approval.enable_session_yolo = lambda k: calls.append(("yolo", k))
    fake_approval.disable_session_yolo = lambda k: calls.append(("noyolo", k))
    fake_ctx = types.ModuleType("tools.approval_context")
    fake_ctx.get_current_session_key = lambda: "key1"
    fake_tools.approval, fake_tools.approval_context = fake_approval, fake_ctx
    monkeypatch.setitem(sys.modules, "tools", fake_tools)
    monkeypatch.setitem(sys.modules, "tools.approval", fake_approval)
    monkeypatch.setitem(sys.modules, "tools.approval_context", fake_ctx)
    # Production path: the force-ask seam is installed (test_permissions covers it against fake upstream internals);
    # set explicitly so the result never depends on another test caching approvals._seam.
    # Seam present: upstream's gate knows nothing of user_browser_*, so the plugin asks for every action that changes
    # something (ub_risk.manual_needs) and never for a read.
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    for st in ({"sessionMode": "manual", "mode": "auto"}, {"sessionMode": None, "mode": "manual", "effective": "manual"}):
        monkeypatch.setattr(approvals, "_state", lambda sid, st=st: st)
        for tool in ("user_browser_click", "user_browser_type", "user_browser_evaluate"):
            assert approvals.pre_tool_call(tool_name=tool, session_id="s1", args={})["action"] == "approve"
        assert approvals.pre_tool_call(tool_name="user_browser_snapshot", session_id="s1", args={}) is None
    # Seam missing (upstream drift): an Ask chat under global Auto fails closed with a real card naming the target.
    monkeypatch.setattr(approvals, "install_force_ask", lambda: False)
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "manual", "mode": "smart"})
    assert approvals.pre_tool_call(tool_name="user_browser_snapshot", session_id="s1", args={}) is None
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "manual", "mode": "auto"})
    out = approvals.pre_tool_call(tool_name="user_browser_click", session_id="s1",
                                  args={"browser": "chrome", "tab": "12", "ref": "e7"})
    assert out["action"] == "block" and "Click e7 in your chrome (tab 12)." in out["message"]
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    # auto chat: bypass (same as every other tool), never an extra prompt
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "auto", "mode": "manual"})
    assert approvals.pre_tool_call(tool_name="user_browser_snapshot", session_id="s1", args={}) is None
    assert ("yolo", "key1") in calls


# ---------------------------------------------------------------------------------------------- prompt (unit)
def test_prompt_mentions_connected_browsers():
    chrome = {"name": "Alex's Chrome", "online": True, "browser": {"kind": "chrome"}}
    safari = {"name": "Alex's MacBook", "online": False, "browser": {"kind": "safari"}}
    t = prompt.render([{"id": "github", "name": "GitHub", "state": "connected"}], [chrome, safari])
    assert "user_browser_* tools, Chrome \"Alex's Chrome\" (online), Safari \"Alex's MacBook\" (offline right now)" in t
    assert "user_browser_* tools" in t and "leaf browser/my-browser" in t
    assert len(t) <= prompt.MAX_CHARS
    # control's chrome connection without a live node still points at the tools; with one it is not repeated
    t2 = prompt.render([{"id": "chrome", "name": "Chrome", "state": "connected", "account": "Alex's Chrome"}])
    assert "- Chrome (Alex's Chrome): user_browser_*" in t2
    t3 = prompt.render([{"id": "chrome", "name": "Chrome", "state": "connected"}], [chrome])
    assert t3.count("user_browser_") == 1
    assert "user_browser_*" in prompt.render(None, [chrome])  # fallback text keeps the browser line
    assert "user_browser" not in prompt.render([], [])
    # over budget: the browser line keeps its tool name in the short form
    huge = [{"id": f"x{i}", "name": "X" * 60, "state": "connected", "account": "y" * 80} for i in range(60)]
    t4 = prompt.render(huge, [chrome])
    assert "user_browser_*" in t4 and len(t4) <= prompt.MAX_CHARS
    sec = prompt.section(fetch=lambda: [], fetch_browsers=lambda: [chrome])
    assert "Alex's Chrome" in sec({})
    sec = prompt.section(fetch=lambda: [], fetch_browsers=lambda: (_ for _ in ()).throw(OSError("down")))
    assert "user_browser" not in sec({})


def test_nodes_list_tool_hides_browser_only_nodes():
    res = {"ok": True, "nodes": [{"name": "Mac", "computer": True, "browser": {"kind": "safari"}, "online": True},
                                 {"name": "Chrome", "computer": False, "browser": {"kind": "chrome"}, "online": True},
                                 {"name": "Legacy"}]}
    out = _computers_only(res)
    assert [n["name"] for n in out["nodes"]] == ["Mac", "Legacy"]
    assert {b["name"] for b in out["browsers"]} == {"Mac", "Chrome"} and "user_browser_*" in out["note"]


# ---------------------------------------------------------------------------------------------- screenshot (unit)
def test_screenshot_returns_native_multimodal_envelope(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    res = {"ok": True, "node": "Alex's Chrome", "result": {"mime": "image/jpeg", "data": JPEG_B64, "width": 1, "height": 1}}
    out = plugin_browser.screenshot_result(res, "12")
    assert isinstance(out, dict) and out["_multimodal"] is True and isinstance(out["content"], list)
    text, image = out["content"]
    assert text["type"] == "text" and "tab 12 in Alex's Chrome" in text["text"]
    assert image == {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + JPEG_B64}}
    saved = Path(out["meta"]["path"])
    assert saved.parent == tmp_path / "cache" / "screenshots" and saved.read_bytes() == base64.b64decode(JPEG_B64)
    assert str(saved) in out["text_summary"]
    # errors stay JSON strings with a hint
    err = plugin_browser.screenshot_result({"ok": False, "result": {"error": {"code": "restricted_url", "message": "x"}}})
    assert json.loads(err)["hint"].startswith("Browsers do not let extensions")
    assert json.loads(plugin_browser.screenshot_result({"ok": True, "result": {"mime": "text/html", "data": "eA=="}}))["ok"] is False
    assert json.loads(plugin_browser.screenshot_result({"ok": True, "result": {"data": "%%%"}}))["error"]["code"] == "bad_screenshot"


def test_screenshot_envelope_passes_upstream_registry_contract():
    """Upstream tools/registry.py `_normalize_handler_result` keeps a handler's dict result only when it is
    {"_multimodal": True, "content": [...]} (anything else becomes a tool_error). Mirror that check here."""
    out = plugin_browser.screenshot_result({"ok": True, "result": {"mime": "image/jpeg", "data": JPEG_B64}})
    assert isinstance(out, dict) and out.get("_multimodal") is True and isinstance(out.get("content"), list)
    assert isinstance(out["text_summary"], str)
    json.dumps(out)  # persisted/logged by upstream: must be JSON-serialisable


# ---------------------------------------------------------------------------------------------- integration
class Relay:
    """The edge's hands routing for two devices: a computer (real hermes_node Dispatcher) and a Chrome extension."""

    def __init__(self, conn, workspace: Path) -> None:
        self.conn = conn
        self.up = {COMPUTER: True, CHROME: True}
        self.sent: dict[str, list[dict]] = {COMPUTER: [], CHROME: []}
        self.browser_calls: list[dict] = []
        cfg = NodeConfig(api_url="https://api.invalid", edge_url="https://edge.invalid", name="Alex's Mac",
                         node_id="node-mac", workspaces=[str(workspace)], home=workspace.parent / "nodehome")

        async def allow(*_a) -> bool:
            return True
        self.dispatcher = Dispatcher(cfg, notify=lambda m, p: self.send(COMPUTER, {"jsonrpc": "2.0", "method": m,
                                                                                    "params": p}), approval=allow)
        self.answers: dict[str, dict] = {
            "browser.tabs": {"ok": True, "result": {"browser": "chrome", "focused_window": 2, "tabs": [
                {"tab": "11", "window": 1, "url": "https://a", "title": "A", "active": True},
                {"tab": "22", "window": 2, "url": "https://mail.google.com", "title": "Inbox", "active": True}]}},
            "browser.screenshot": {"ok": True, "result": {"mime": "image/jpeg", "data": JPEG_B64, "width": 1, "height": 1}},
        }
        self._pending: dict[str, asyncio.Future] = {}
        self._pump = asyncio.create_task(self._run())

    async def send(self, dev: str, body: dict) -> None:
        await self.conn.ws.send(json.dumps({"t": "hands", "from": dev, "frame": body}))

    async def request(self, dev: str, method: str, params: dict, rid: str) -> dict:
        fut = asyncio.get_running_loop().create_future()
        self._pending[rid] = fut
        await self.send(dev, {"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        return await asyncio.wait_for(fut, 5)

    async def register_all(self) -> None:
        await self.request(COMPUTER, "node.register", self.dispatcher.register_params(), "r1")
        await self.request(CHROME, "node.register", {"node_id": CHROME, "name": "Alex's Chrome", "os": "chrome",
                                                     "caps": ["browser", "browser.chrome"], "workspaces": [],
                                                     "version": "0.1.0", "coders": {}, "policy": {}}, "r2")

    async def _run(self) -> None:
        while True:
            f = await self.conn.inbox.get()
            if f.get("t") != "hands":
                continue
            dev, body = f["to"], f["frame"]
            self.sent[dev].append(body)
            if not self.up[dev]:
                if "id" in body and "method" in body:
                    await self.send(dev, {"jsonrpc": "2.0", "id": body["id"],
                                          "error": {"code": -32004, "message": "device_offline"}})
                continue
            if "method" not in body:
                if body.get("id") in self._pending:
                    self._pending.pop(body["id"]).set_result(body)
                continue
            if dev == COMPUTER:
                asyncio.create_task(self._serve_computer(body))
            elif body["method"] == "tool.invoke":
                p = body["params"]
                if not str(p["call_id"]).startswith("sv-"):    # the live view's own box read (where the cursor goes) is not a tool call
                    self.browser_calls.append(p)
                ans = self.answers.get(p["tool"], {"ok": True, "result": {"echo": p["args"]}})
                await self.send(dev, {"jsonrpc": "2.0", "id": body["id"], "result": {"call_id": p["call_id"], **ans}})

    async def _serve_computer(self, body: dict) -> None:
        resp = await self.dispatcher.handle(body)
        if resp is not None:
            await self.send(COMPUTER, resp)

    def stop(self) -> None:
        self._pump.cancel()


@pytest.fixture
async def two(tmp_path_factory, monkeypatch):
    import shutil
    import tempfile
    d = Path(tempfile.mkdtemp(prefix="hb", dir="/tmp"))
    api = await make_fake_api().start()
    edge = await FakeEdge().start()
    home = d / "data"
    home.mkdir()
    (home / ".env").write_text(f"API_SERVER_KEY={API_KEY}\n")
    ws = (d / "ws").resolve()
    ws.mkdir()
    sock = d / "a.sock"
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(sock))
    monkeypatch.setenv("HERMES_HOME", str(home))
    s = Settings(edge_url=edge.url, instance_token=TOKEN, instance_id="inst_b", hermes_home=home,
                 api_port=api.port, socket_path=sock, ping_interval=5)
    agent = Agent(s, proc=d / "noproc")
    await agent.local.start()
    task = asyncio.create_task(agent.tunnel.run_forever())
    conn = await edge.next_conn()
    await asyncio.wait_for(agent.tunnel.connected.wait(), 5)
    relay = Relay(conn, ws)
    await relay.register_all()
    yield agent, relay, ws, home
    relay.stop()
    await agent.tunnel.stop()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await agent.local.stop()
    await agent.http.aclose()
    await edge.stop()
    await api.stop()
    shutil.rmtree(d, ignore_errors=True)


async def test_nodes_listing_and_node_tools_skip_the_browser(two):
    agent, relay, ws, home = two
    out = await asyncio.to_thread(plugin_client.nodes_list)
    by = {n["id"]: n for n in out["nodes"]}
    assert by[CHROME]["browser"] == {"kind": "chrome", "kinds": ["chrome"]} and by[CHROME]["computer"] is False
    assert by[COMPUTER]["browser"] is None and by[COMPUTER]["computer"] is True
    # both are online, yet node_run without a node goes to the only computer
    res = await asyncio.to_thread(plugin_client.node_action, "run", {"command": "echo hi", "timeout_s": 30})
    assert res["ok"] is True and res["node"] == "Alex's Mac" and "hi" in res["result"]["stdout"]
    assert not any(b.get("method") == "tool.invoke" for b in relay.sent[CHROME])
    bad = await asyncio.to_thread(plugin_client.node_action, "run", {"node": "Alex's Chrome", "command": "true"})
    assert bad["ok"] is False and bad["error"]["code"] == "node_not_found"
    assert [b["name"] for b in await asyncio.to_thread(plugin_client.browsers_list)] == ["Alex's Chrome"]


async def test_browser_route_maps_tools_and_timeouts(two):
    agent, relay, ws, home = two
    res = await asyncio.to_thread(plugin_client.browser_action, "open", {"url": "gmail.com", "browser": "chrome"})
    assert res["ok"] is True and res["node"] == "Alex's Chrome"
    call = relay.browser_calls[-1]
    assert call["tool"] == "browser.open" and call["args"] == {"url": "https://gmail.com"} and call["timeout_s"] == 45
    await asyncio.to_thread(plugin_client.browser_action, "click", {"tab": 22, "ref": "e3"})
    call = relay.browser_calls[-1]
    assert call["tool"] == "browser.click" and call["args"] == {"tab": "22", "ref": "e3"} and call["timeout_s"] == 30
    # no tab: the active tab of the focused window, looked up with browser.tabs first
    n = len(relay.browser_calls)
    res = await asyncio.to_thread(plugin_client.browser_action, "snapshot", {})
    assert [c["tool"] for c in relay.browser_calls[n:]] == ["browser.tabs", "browser.snapshot"]
    assert relay.browser_calls[-1]["args"] == {"tab": "22"} and res["ok"] is True
    # validation errors never reach the browser
    n = len(relay.browser_calls)
    for tool, body in (("click", {"tab": "1"}), ("open", {"url": "javascript:alert(1)"}), ("close", {})):
        out = await asyncio.to_thread(plugin_client.browser_action, tool, body)
        assert out["ok"] is False and out["error"]["code"] == "invalid", out
    st, out = await agent.handle_socket("POST", "/browser/teleport", b"{}")
    assert st == 404
    assert len(relay.browser_calls) == n
    # node-side failures come back as the hands result (ok:false + result.error), with a hint from the plugin
    relay.answers["browser.click"] = {"ok": False, "result": {"error": {"code": "no_element", "message": "stale ref"}}}
    out = json.loads(await asyncio.to_thread(plugin_browser.handler("user_browser_click"), {"tab": "22", "ref": "e9"}))
    assert out["ok"] is False and out["result"]["error"]["code"] == "no_element" and "new user_browser_snapshot" in out["hint"]


async def test_browser_offline_and_untrusted_peer(two):
    agent, relay, ws, home = two
    relay.up[CHROME] = False
    out = await asyncio.to_thread(plugin_client.browser_action, "tabs", {})
    assert out["ok"] is False and out["error"]["code"] == "browser_offline"
    assert "Your Chrome isn't connected right now" in out["error"]["message"] and "Nothing was done" in out["error"]["message"]
    sent = len(relay.sent[CHROME])
    out = await asyncio.to_thread(plugin_client.browser_action, "tabs", {})
    assert out["error"]["code"] == "browser_offline" and len(relay.sent[CHROME]) == sent  # nothing sent anywhere
    assert not any(b.get("method") == "tool.invoke" for b in relay.sent[COMPUTER])


async def test_browser_route_is_gateway_only(two):
    from hermes_cloud import localapi
    agent, relay, ws, home = two
    st, out = await agent.handle_socket("POST", "/browser/tabs", b"{}", peer=localapi.Peer(5, 10000, "untrusted"))
    assert st == 403 and out["error"]["code"] == "forbidden" and relay.browser_calls == []


async def test_plugin_tools_end_to_end_including_screenshot(two):
    agent, relay, ws, home = two
    tabs = json.loads(await asyncio.to_thread(plugin_browser.handler("user_browser_tabs"), {}))
    assert tabs["ok"] is True and tabs["result"]["tabs"][1]["title"] == "Inbox"
    shot = await asyncio.to_thread(plugin_browser.handler("user_browser_screenshot"), {"tab": "22"})
    assert shot["_multimodal"] is True
    assert shot["content"][1]["image_url"]["url"] == "data:image/jpeg;base64," + JPEG_B64
    assert Path(shot["meta"]["path"]).is_relative_to(home / "cache" / "screenshots")
    assert relay.browser_calls[-1]["tool"] == "browser.screenshot" and relay.browser_calls[-1]["args"] == {"tab": "22"}


def test_login_wall_note_in_browser_exec_result(monkeypatch):
    """BUG-BFM-1 / IDEA-BFM-1: a browser_exec that lands on a sign-in page says what to do next, in the same transform
    as the secret scrub (upstream applies only the first string a transform_tool_result hook returns)."""
    import json as _json
    from hermes_cloud.hermes_plugin import approvals, browser as pb, client, site_logins
    state = {"tab": "A", "host": "github.com", "origin": "https://github.com", "login": True, "handoff": False}
    items: list = []
    ports: list = []
    monkeypatch.setattr(client, "browser_page_state", lambda port=None, timeout=2.5: ports.append(port) or dict(state))
    monkeypatch.setattr(site_logins, "chat_cdp_port", lambda task_id: {"s1": 9222}.get(task_id))
    monkeypatch.setattr(approvals, "is_auto", lambda sid: False)
    monkeypatch.setattr(approvals, "auto_allowed", lambda sid, key: False)
    monkeypatch.setattr(client, "browser_scrub", lambda text: text)
    monkeypatch.setattr(site_logins, "saved_for", lambda host, list_fn=None: [
        i for i in items if site_logins.fits(i["origin"], host)])
    hook = pb.transform_tool_result
    # no saved login: hand it to the user; the field rule still masks a quoted password in the same result
    out = hook(tool_name="browser_exec", args={}, result="Opened github.com/login\npassword: 'hunter2hunter2'")
    assert "[vixi_login_wall] Sign-in page for github.com and no saved login" in out
    assert "browser_handoff" in out and "hunter2" not in out
    # the probe reads the calling chat's browser (its Chromium port), never another chat's lingering one
    hook(tool_name="browser_exec", args={}, result="x", task_id="s1", session_id="s1")
    assert ports[-1] == 9222
    # Auto chats get the step the Auto prompt allows, without stopping to hand the tab over (BUG-PERM-3, D3)
    monkeypatch.setattr(approvals, "is_auto", lambda sid: sid == "s1")
    note = hook(tool_name="browser_exec", args={}, result="x", task_id="s1", session_id="s1")
    assert 'browser_vault {action:"save_login"}' in note and "continues without asking" in note
    assert "never type a password" in note and "Hand it to the user now" not in note
    monkeypatch.setattr(approvals, "auto_allowed", lambda sid, key: sid == "s1" and key == "passwords")
    note = hook(tool_name="browser_exec", args={}, result="x", task_id="s1", session_id="s1")
    assert "type it into the form yourself (browser_exec fill_input)" in note and "save_login" in note
    assert "Hand it to the user now" not in note
    monkeypatch.setattr(approvals, "is_auto", lambda sid: False)
    monkeypatch.setattr(approvals, "auto_allowed", lambda sid, key: False)
    # a JSON result keeps parsing: the note is a key
    out = _json.loads(hook(tool_name="browser_exec", args={}, result='{"ok": true, "stdout": "x"}'))
    assert out["ok"] is True and "browser_handoff" in out["vixi_login_wall"]
    # a saved login for the site (or a parent domain) fits: fill it
    items.append({"handle": "h1", "origin": "https://github.com", "identifier": "tom", "kind": "login"})
    out = hook(tool_name="browser_exec", args={}, result="on the login page")
    assert 'browser_vault {action:"fill", handle:"h1"}' in out and '"tom"' in out
    # a CAPTCHA goes to the user; a one-time code goes to the secure sheet (browser_vault enter_code), handoff is the fallback
    state.update(login=False, captcha=True)
    assert "Solve the check here" in hook(tool_name="browser_exec", args={}, result="x")
    state.update(captcha=False, otp=True)
    note = hook(tool_name="browser_exec", args={}, result="x")
    assert 'browser_vault {action:"enter_code"}' in note and "secure sheet" in note and "never reaches this chat" in note
    assert "Enter the code here, then tap Done" in note and "only if they decline" in note
    state.pop("otp")
    # handed off already, an ordinary page, another tool, or a note already there: nothing added
    state.update(captcha=False, login=True, handoff=True)
    assert hook(tool_name="browser_exec", args={}, result="x") is None
    state.update(handoff=False, login=False)
    assert hook(tool_name="browser_exec", args={}, result="x") is None
    state.update(login=True)
    assert hook(tool_name="terminal", args={}, result="x") is None
    assert hook(tool_name="browser_exec", args={}, result="x [vixi_login_wall] y") is None
    # the agent down: no note, no failure
    monkeypatch.setattr(client, "browser_page_state", lambda port=None, timeout=2.5: None)
    assert hook(tool_name="browser_exec", args={}, result="x") is None


def test_login_wall_with_a_restored_sign_in_says_reload_not_password(monkeypatch):
    """QA-160: a kept sign-in was put back into the browser; the model reloads instead of asking for a password."""
    from hermes_cloud.hermes_plugin import approvals, browser as pb, client, site_logins
    state = {"tab": "A", "host": "uber.com", "origin": "https://uber.com", "login": True, "handoff": False}
    restores: list = []
    monkeypatch.setattr(client, "browser_page_state", lambda port=None, timeout=2.5: dict(state))
    monkeypatch.setattr(client, "browser_restore_session", lambda site, port=None, timeout=8.0: restores.append((site, port)) or 3)
    monkeypatch.setattr(client, "browser_scrub", lambda text: text)
    monkeypatch.setattr(site_logins, "chat_cdp_port", lambda task_id: 9222)
    monkeypatch.setattr(site_logins, "saved_for", lambda host, list_fn=None: [])
    monkeypatch.setattr(approvals, "is_auto", lambda sid: False)
    out = pb.transform_tool_result(tool_name="browser_exec", args={}, result="{}", task_id="s1", session_id="s1")
    note = json.loads(out)[pb.LOGIN_WALL_KEY]
    assert restores == [("uber.com", 9222)]
    assert "restored" in note and "Reload the page" in note and "do not ask for a password" in note
    assert "restored" not in pb.login_wall_note(state, list_fn=lambda: json.dumps({"items": []}))


def test_small_max_chars_is_clamped_not_a_schema_error():
    for t in ("snapshot", "text"):
        assert "minimum" in plugin_browser.SCHEMAS["user_browser_" + t]["parameters"]["properties"]["max_chars"]
        assert plugin_browser.SCHEMAS["user_browser_" + t]["parameters"]["properties"]["max_chars"]["minimum"] == 1
    assert plugin_browser.with_read_cap("text", {"max_chars": 800})["max_chars"] == 1000
    assert plugin_browser.with_read_cap("text", {"max_chars": 10**9})["max_chars"] == plugin_browser.READ_MAX_CHARS


def test_navigate_without_url_or_action_shows_an_example():
    with pytest.raises(browser_route.Invalid) as e:
        browser_route.validate("navigate", {"tab": 1})
    assert "neither url nor action" in str(e.value) and '"url": "https://example.com"' in str(e.value)
    with pytest.raises(browser_route.Invalid) as e:
        browser_route.validate("navigate", {"url": "a.com", "action": "back"})
    assert "both url and action" in str(e.value)


def test_page_load_failed_and_blocked_url_have_hints():
    assert "mistyped" in plugin_browser.HINTS["page_load_failed"]
    h = plugin_browser.HINTS["blocked_url"]
    assert "vixi-chrome" in h and "computer_use" in h
