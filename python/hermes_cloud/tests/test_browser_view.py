"""Live browser view (docs/BROWSER-VIEW.md) against a fake Chromium speaking just enough CDP."""
from __future__ import annotations

import asyncio
import base64
import json
import os

import pytest
import websockets

from hermes_cloud import browser_view as bv
from hermes_cloud.browser_view import BrowserViewer, ViewError, find_cdp_ports
from test_agent import short_dir, stack  # noqa: F401  (fixtures)

JPEG = base64.b64encode(b"\xff\xd8\xff\xe0fakejpeg\xff\xd9").decode()


class FakeChrome:
    """Browser-level CDP endpoint with page targets A (and later B)."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict, str | None]] = []
        self.clients: list = []
        self.server = None
        self.url = ""
        self.targets: dict[str, dict] = {}
        self.cookies: list[dict] = []

    async def start(self) -> None:
        self.server = await websockets.serve(self._handle, "127.0.0.1", 0)
        self.url = f"ws://127.0.0.1:{self.server.sockets[0].getsockname()[1]}"

    async def stop(self) -> None:
        self.server.close()
        await self.server.wait_closed()

    def info(self, tid: str) -> dict:
        t = self.targets[tid]
        return {"targetId": tid, "type": "page", "title": t["title"], "url": t["url"]}

    async def add_tab(self, tid: str, url: str = "https://example.com/", title: str = "Example") -> None:
        self.targets[tid] = {"url": url, "title": title}
        await self.emit("Target.targetCreated", {"targetInfo": self.info(tid)})

    async def emit(self, method: str, params: dict, session: str | None = None) -> None:
        msg = {"method": method, "params": params, **({"sessionId": session} if session else {})}
        for ws in list(self.clients):
            await ws.send(json.dumps(msg))

    async def _handle(self, ws) -> None:
        self.clients.append(ws)
        try:
            async for raw in ws:
                m = json.loads(raw)
                method, params, session = m["method"], m.get("params") or {}, m.get("sessionId")
                self.calls.append((method, params, session))
                result: dict = {}
                follow = None
                if method == "Target.setDiscoverTargets":
                    follow = [("Target.targetCreated", {"targetInfo": self.info(t)}, None) for t in self.targets]
                elif method == "Target.getTargets":
                    result = {"targetInfos": [self.info(t) for t in self.targets]}
                elif method == "Target.attachToTarget":
                    result = {"sessionId": "S-" + params["targetId"]}
                elif method == "Page.startScreencast":
                    follow = [("Page.screencastFrame", {"data": JPEG, "sessionId": 7,
                                                        "metadata": {"deviceWidth": 800, "deviceHeight": 600}}, session)]
                elif method == "Page.captureScreenshot":
                    result = {"data": JPEG}
                elif method == "Page.getLayoutMetrics":
                    result = {"cssVisualViewport": {"clientWidth": 800, "clientHeight": 600}}
                elif method == "Page.getFrameTree":
                    result = {"frameTree": {"frame": {"id": "F-" + str(session)}}}
                elif method == "Page.createIsolatedWorld":
                    result = {"executionContextId": 42}
                elif method == "Runtime.evaluate" and params.get("contextId") == 42:
                    t = self.targets[str(session)[2:]]
                    result = {"result": {"type": "object", "value": {"url": t["url"], **t.get("probe", {})}}}
                elif method == "Storage.getCookies":
                    result = {"cookies": list(self.cookies)}
                elif method == "Storage.setCookies":
                    self.cookies.extend(params["cookies"])
                elif method == "Target.closeTarget":
                    self.targets.pop(params["targetId"], None)
                    follow = [("Target.targetDestroyed", {"targetId": params["targetId"]}, None)]
                await ws.send(json.dumps({"id": m["id"], "result": result}))
                for ev in follow or []:
                    await self.emit(*ev)
        finally:
            self.clients.remove(ws)

    def sent(self, method: str) -> list[dict]:
        return [p for (mm, p, _s) in self.calls if mm == method]


@pytest.fixture
async def chrome():
    c = FakeChrome()
    await c.start()
    await c.add_tab("A")
    yield c
    await c.stop()


@pytest.fixture
async def viewer(chrome):
    v = BrowserViewer(cdp_url=chrome.url, discover_interval_s=0.05, idle_detach_s=0.3)
    yield v
    await v.aclose()


async def until(cond, timeout: float = 3.0):
    end = asyncio.get_running_loop().time() + timeout
    while not cond():
        if asyncio.get_running_loop().time() > end:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(0.02)


async def first_events(gen, n: int, timeout: float = 3.0, until_kind: str | None = None) -> list[tuple[str, dict]]:
    out: list[tuple[str, dict]] = []
    async def collect():
        async for chunk in gen:
            text = chunk.decode()
            if text.startswith(":"):
                continue
            ev, data = text.split("\n")[:2]
            out.append((ev[len("event: "):], json.loads(data[len("data: "):])))
            if len(out) >= n and (until_kind is None or out[-1][0] == until_kind):
                return
    await asyncio.wait_for(collect(), timeout)
    return out


async def test_view_lists_tabs_and_pointer_listener_installed(viewer, chrome):
    view = await viewer.view()
    assert view["version"] == 1 and view["state"] == "ready"
    assert [t["id"] for t in view["tabs"]] == ["A"]
    assert view["tabs"][0]["title"] == "Example" and view["tabs"][0]["handoff"] is None
    await until(lambda: chrome.sent("Runtime.evaluate"))
    assert chrome.sent("Runtime.enable") == [{}]
    assert chrome.sent("Runtime.addBinding") == [{"name": bv.BINDING}]
    assert chrome.sent("Page.addScriptToEvaluateOnNewDocument")[0]["source"] == bv.POINTER_JS


async def test_no_browser_is_state_none(tmp_path):
    v = BrowserViewer(proc_root=str(tmp_path))
    view = await v.view()
    assert view["state"] == "none" and view["tabs"] == []
    await v.aclose()


async def test_stream_sends_view_then_frames_only_for_requested_tabs(viewer, chrome):
    await chrome.add_tab("B", "https://b.example/", "B")
    gen = viewer.stream(["A"])
    events = await first_events(gen, 2, until_kind="frame")
    kinds = [e for e, _ in events]
    assert kinds[0] == "view" and "frame" in kinds
    frame = next(d for e, d in events if e == "frame")
    assert frame["tab"] == "A" and frame["w"] == 800 and frame["h"] == 600
    assert base64.b64decode(frame["data"]).startswith(b"\xff\xd8")
    started = [c for c in chrome.calls if c[0] == "Page.startScreencast"]
    assert {c[2] for c in started} == {"S-A"}          # B is not watched: no screencast
    await gen.aclose()
    await until(lambda: chrome.sent("Page.stopScreencast"))


async def test_a_tab_that_lost_its_session_is_reattached_and_streams_again(viewer, chrome):
    """QA-158: a detach (renderer crash, failed attach) used to leave the tab listed forever without frames."""
    await viewer.view()
    gen = viewer.stream(["A"])
    await first_events(gen, 2, until_kind="frame")

    async def drain():
        async for _ in gen:
            pass
    task = asyncio.ensure_future(drain())
    n = len(chrome.sent("Target.attachToTarget"))
    before = viewer.tabs["A"].frame_id
    await chrome.emit("Target.detachedFromTarget", {"sessionId": "S-A", "targetId": "A"})
    await until(lambda: len(chrome.sent("Target.attachToTarget")) > n, timeout=5)
    await until(lambda: viewer.tabs["A"].session == "S-A" and viewer.tabs["A"].frame_id > before, timeout=5)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_pointer_events_become_cursor_and_click_edges(viewer, chrome):
    await viewer.view()
    await until(lambda: chrome.sent("Runtime.evaluate"))
    gen = viewer.stream([])
    (_, first), = await first_events(gen, 1)
    assert first["pointer"] is None
    for k, x in (("move", 10), ("down", 20), ("up", 20)):
        await chrome.emit("Runtime.bindingCalled", {"name": bv.BINDING, "payload": json.dumps(
            {"k": k, "x": x, "y": 30, "w": 800, "h": 600})}, "S-A")
    # The viewer handles the three bindings one by one and the stream coalesces views, so a view may show only the
    # move or the down. Wait until all three are processed, then read views until the one that shows the final "up";
    # the click edge ("down") is reported once per subscriber, in whichever view carried it.
    await until(lambda: [p["kind"] for p in viewer.pointers] == ["move", "down", "up"])
    views: list[dict] = []

    async def collect() -> None:
        async for chunk in gen:
            text = chunk.decode()
            if text.startswith(":"):
                continue
            ev, data = text.split("\n")[:2]
            if ev != "event: view":
                continue
            views.append(json.loads(data[len("data: "):]))
            if views[-1]["pointer"] and views[-1]["pointer"]["kind"] == "up":
                return
    await asyncio.wait_for(collect(), 5)
    view = views[-1]
    assert view["pointer"]["kind"] == "up" and view["pointer"]["source"] == "agent"
    assert [p["kind"] for v in views for p in v["pointerEvents"]] == ["down"]
    await gen.aclose()


async def test_bad_pointer_payload_ignored(viewer, chrome):
    await viewer.view()
    await until(lambda: chrome.sent("Runtime.evaluate"))
    for payload in ("nope", json.dumps({"k": "move", "x": 1, "y": 1, "w": 0, "h": 0}),
                    json.dumps({"k": "wheel", "x": 1, "y": 1, "w": 5, "h": 5})):
        await chrome.emit("Runtime.bindingCalled", {"name": bv.BINDING, "payload": payload}, "S-A")
    await asyncio.sleep(0.1)
    assert (await viewer.view())["pointer"] is None


async def test_handoff_gates_input_and_scales_coordinates(viewer, chrome):
    await viewer.view()
    await until(lambda: chrome.sent("Runtime.evaluate"))
    # The agent just acted here: the tab is locked against the user until it goes quiet.
    assert (await viewer.view())["tabs"][0]["busy"] is True
    with pytest.raises(ViewError) as e:
        await viewer.send_input({"tab": "A", "type": "click", "x": 1, "y": 1})
    assert e.value.code == "agent_busy"
    viewer.tabs["A"].agent_at = 0.0
    assert (await viewer.view())["tabs"][0]["busy"] is False
    res = viewer.handoff("Sign in to Air Iran")
    assert res["tab"] == "A"
    tab = (await viewer.view())["tabs"][0]
    assert tab["handoff"]["message"] == "Sign in to Air Iran"
    # frame is 800x600 CSS px, shown at 400x300: a click at (200,150) lands at (400,300).
    await viewer.latest_frame("A")
    await viewer.send_input({"tab": "A", "type": "click", "x": 200, "y": 150, "w": 400, "h": 300})
    mouse = chrome.sent("Input.dispatchMouseEvent")
    assert [m["type"] for m in mouse] == ["mouseMoved", "mousePressed", "mouseReleased"]
    assert (mouse[1]["x"], mouse[1]["y"]) == (400, 300)
    await viewer.send_input({"tab": "A", "type": "text", "text": "hello"})
    assert chrome.sent("Input.insertText") == [{"text": "hello"}]
    await viewer.send_input({"tab": "A", "type": "key", "key": "Enter"})
    keys = chrome.sent("Input.dispatchKeyEvent")
    assert [k["type"] for k in keys] == ["keyDown", "keyUp"] and keys[0]["windowsVirtualKeyCode"] == 13
    await viewer.send_input({"tab": "A", "type": "scroll", "x": 10, "y": 10, "w": 800, "h": 600, "dy": 120})
    assert chrome.sent("Input.dispatchMouseEvent")[-1]["deltaY"] == 120


@pytest.mark.parametrize("bad", [
    {"tab": "A", "type": "nope"}, {"tab": "A", "type": "text", "text": ""}, {"tab": "A", "type": "key", "key": "Hyper"},
    {"tab": "A", "type": "click", "x": "1", "y": 2}, {"tab": "ZZ", "type": "click", "x": 1, "y": 1},
])
async def test_input_validation(viewer, chrome, bad):
    await viewer.view()
    await until(lambda: chrome.sent("Runtime.evaluate"))
    viewer.handoff("go")
    with pytest.raises(ViewError) as e:
        await viewer.send_input(bad)
    assert e.value.status in (400, 404)


async def test_release_clears_handoff_and_close_removes_tab(viewer, chrome):
    await viewer.view()
    viewer.handoff("do it", "A")
    assert (await viewer.release("A")) == {"ok": True}
    assert (await viewer.view())["tabs"][0]["handoff"] is None
    await viewer.close_tab("A")
    assert (await viewer.view())["tabs"] == []
    assert chrome.sent("Target.closeTarget") == [{"targetId": "A"}]


async def test_handoff_defaults_to_most_recently_active_tab_and_survives_without_tabs(viewer, chrome):
    await viewer.view()
    await chrome.add_tab("B", "https://b.example/", "B")
    await until(lambda: len(viewer.tabs) == 2)
    await until(lambda: chrome.sent("Runtime.evaluate") and len(chrome.sent("Runtime.evaluate")) == 2)
    await chrome.emit("Runtime.bindingCalled", {"name": bv.BINDING, "payload": json.dumps(
        {"k": "down", "x": 1, "y": 1, "w": 800, "h": 600})}, "S-A")
    await asyncio.sleep(0.05)
    assert viewer.handoff("here")["tab"] == "A"
    with pytest.raises(ViewError):
        BrowserViewer(cdp_url=chrome.url).handoff("nothing attached")


async def test_dispatch_routes(viewer, chrome):
    st, h, body = await viewer.dispatch("GET", "/hermes-cloud/browser/view", b"")
    assert st == 200 and json.loads(body)["tabs"][0]["id"] == "A"
    await until(lambda: chrome.sent("Runtime.evaluate"))
    st, h, body = await viewer.dispatch("GET", "/hermes-cloud/browser/tabs/A/frame", b"")
    assert st == 200 and h["content-type"] == "image/jpeg" and body.startswith(b"\xff\xd8") and h["x-frame-w"] == "800"
    st, _, body = await viewer.dispatch("POST", "/hermes-cloud/browser/input", b"[]")
    assert st == 400
    st, _, body = await viewer.dispatch("POST", "/hermes-cloud/browser/input",
                                        json.dumps({"tab": "A", "type": "move", "x": 1, "y": 1}).encode())
    assert st == 409 and json.loads(body)["error"]["code"] == "agent_busy"
    st, _, _ = await viewer.dispatch("GET", "/hermes-cloud/browser/tabs/nope/frame", b"")
    assert st == 404
    st, h, gen = await viewer.dispatch("GET", "/hermes-cloud/browser/stream?tabs=A%2CB", b"")
    assert st == 200 and h["content-type"] == "text/event-stream"
    await gen.aclose()
    st, _, _ = await viewer.dispatch("GET", "/hermes-cloud/browser/zzz", b"")
    assert st == 404


async def test_idle_viewer_detaches_but_keeps_handoffs(chrome):
    v = BrowserViewer(cdp_url=chrome.url, discover_interval_s=0.05, idle_detach_s=0.15)
    await v.view()
    v.handoff("keep me", "A")
    await asyncio.sleep(0.5)
    assert v._conns, "a handoff keeps the connection"
    await v.release("A")
    await until(lambda: not v._conns, timeout=2)
    assert v.tabs == {}
    await v.aclose()


def test_find_cdp_ports(tmp_path):
    def proc(pid: str, argv: list[str]) -> None:
        d = tmp_path / pid
        d.mkdir()
        (d / "cmdline").write_bytes(b"\0".join(a.encode() for a in argv) + b"\0")

    data = tmp_path / "profile"
    data.mkdir()
    (data / "DevToolsActivePort").write_text("43123\n/devtools/browser/abc\n")
    proc("101", ["/usr/bin/chromium", "--remote-debugging-port=9333"])
    proc("102", ["/opt/chrome/chrome", "--remote-debugging-port=0", f"--user-data-dir={data}"])
    proc("103", ["/opt/chrome/chrome", "--type=renderer", "--remote-debugging-port=9444"])
    proc("104", ["/usr/bin/python3", "--remote-debugging-port=9555"])
    proc("105", ["/opt/chrome/chrome", "--remote-debugging-pipe"])
    (tmp_path / "self").mkdir()
    assert sorted(find_cdp_ports(str(tmp_path))) == [9333, 43123]
    assert find_cdp_ports(str(tmp_path / "missing")) == []


def test_user_typed_values_are_scrubbed_from_what_the_agent_reads():
    """TST-hand5-w-001: what the user types into the live pane (a password, a code) never reaches the model."""
    v = BrowserViewer(cdp_url="ws://unused")
    v.note_text("A", "tomsmith")
    for ch in "Cnry-PagePw-5521":
        v.note_key("A", ch)
    out = v.scrub("username: 'tomsmith'\npassword: 'Cnry-PagePw-5521'\nCnry-PagePw-55 partial")
    assert "tomsmith" not in out and "Cnry-PagePw-5521" not in out
    assert out.count(bv.TYPED_MASK) == 2 and "Cnry-PagePw-55 partial" in out
    v.note_key("A", "Enter")
    v.note_key("A", "x")  # a lone character is not a secret
    assert v.scrub("x marks the spot") == "x marks the spot"
    assert v.scrub("nothing here") == "nothing here"


def test_tool_result_hook_scrubs_typed_values_and_quoted_secret_fields(monkeypatch):
    from hermes_cloud.hermes_plugin import browser as plugin_browser, client
    v = BrowserViewer(cdp_url="ws://unused")
    v.note_text("A", "Cnry-PagePw-5521")
    monkeypatch.setattr(client, "call", lambda m, p, body=None, timeout=0: (
        (200, {"text": v.scrub(body["text"])}) if p == "/browser/scrub" else (200, {})))
    hook = plugin_browser.transform_tool_result
    out = hook(tool_name="browser_exec", args={}, result='{"u": "tomsmith", "pw": "Cnry-PagePw-5521"}')
    assert "Cnry-PagePw-5521" not in out and bv.TYPED_MASK in out
    out = hook(tool_name="browser_exec", args={}, result="password: 'hunter2hunter2'\notp = \"123456\"\ncvv: '737'")
    assert "hunter2" not in out and "123456" not in out and "737" not in out
    assert hook(tool_name="browser_exec", args={}, result="password: required") is None  # unquoted prose is left alone
    assert hook(tool_name="terminal", args={}, result="password: 'abc'") is None
    monkeypatch.setattr(client, "call", lambda *a, **k: (_ for _ in ()).throw(client.AgentUnavailable("down")))
    assert "hunter2" not in hook(tool_name="browser_exec", args={}, result="password: 'hunter2hunter2'")


async def test_socket_scrub_route(stack):
    import json as _json
    agent = stack[0]
    agent.browser_view.note_text("A", "s3cretvalue")
    st, payload = await agent.handle_socket("POST", "/browser/scrub", _json.dumps({"text": "x s3cretvalue y"}).encode())
    assert st == 200 and payload == {"text": f"x {bv.TYPED_MASK} y"}


async def test_page_state_reads_a_login_wall_without_touching_the_page(viewer, chrome):
    """BUG-BFM-1: a password field or a sign-in URL marks a login wall; the probe runs in an isolated world."""
    chrome.targets["A"]["url"] = "https://github.com/login?return_to=%2Fsettings"
    chrome.targets["A"]["probe"] = {"password": True, "otp": False, "captcha": False}
    # the first browser_exec of a fresh browser (F4): nothing attached, nobody watching the pane, no session yet
    assert not viewer._conns and not viewer.tabs
    st = await viewer.page_state()
    assert st == {"tab": "A", "url": "https://github.com/login?return_to=%2Fsettings", "origin": "https://github.com",
                  "host": "github.com", "login": True, "password": True, "otp": False, "captcha": False,
                  "handoff": False, "blocked": ""}
    assert chrome.sent("Page.createIsolatedWorld") == [{"frameId": "F-S-A", "worldName": "vixi-page-state"}]
    viewer.handoff("Sign in to github.com here, then tap Done", "A")
    assert (await viewer.page_state())["handoff"] is True
    assert len(chrome.sent("Page.createIsolatedWorld")) == 1   # cached per tab
    # an ordinary page: no password field, no sign-in path
    assert bv.page_facts({"url": "https://example.com/products", "password": False}, "A", False)["login"] is False
    assert bv.page_facts({"url": "https://accounts.example.com/", "password": False}, "A", False)["login"] is True
    assert bv.page_facts({"url": "https://x.com/u/login", "password": False}, "A", False)["login"] is True
    assert bv.page_facts({"url": "https://x.com/authors", "password": False}, "A", False)["login"] is False
    assert await BrowserViewer(cdp_url="ws://unused").page_state() == {}   # nothing attached: fail-soft


async def test_page_state_reads_the_calling_chats_browser_only(monkeypatch):
    """Chat A's browser lingers on a login page; chat B's new Chromium starts after the viewer attached. B's probe
    (its port) must read B's page, and with no port and two browsers nobody gets a note."""
    a, b = FakeChrome(), FakeChrome()
    await a.start()
    await b.start()
    try:
        await a.add_tab("A", "https://github.com/login")
        a.targets["A"]["probe"] = {"password": True}
        v = BrowserViewer(discover_interval_s=60, idle_detach_s=60)
        endpoints = [a.url]
        monkeypatch.setattr(v, "_endpoints", lambda: asyncio.sleep(0, list(endpoints)))
        port = lambda c: int(c.url.rsplit(":", 1)[1])  # noqa: E731
        await v.ensure()
        assert (await v.page_state(port(a)))["login"] is True
        b.targets["B"] = {"url": "https://shop.example/laptops", "title": "Laptops", "probe": {"password": False}}
        endpoints.append(b.url)   # chat B's browser: not attached yet
        st = await v.page_state(port(b))
        assert st["tab"] == "B" and st["login"] is False
        assert await v.page_state() == {}   # two browsers, none named
        await v.aclose()
    finally:
        await a.stop()
        await b.stop()


async def test_linger_state_tracks_handoff_and_user_input(viewer, chrome):
    await viewer.view()
    await until(lambda: chrome.sent("Runtime.evaluate"))
    assert viewer.linger_state() == {"tabs": 1, "handoff": False, "userInputAt": 0}
    viewer.handoff("Click around here", "A")
    await viewer.send_input({"tab": "A", "type": "scroll", "x": 1, "y": 1, "dy": 10})
    st = viewer.linger_state()
    assert st["handoff"] is True and st["userInputAt"] > 0


async def test_linger_state_per_chat_browser(monkeypatch):
    """Chat A handed its tab to the user; chat B's browser lingers untouched. Asked by port, B is not held by A's
    handoff (browser_linger may reap B) and A is held; A's input never counts for B."""
    a, b = FakeChrome(), FakeChrome()
    await a.start()
    await b.start()
    try:
        await a.add_tab("A", "https://github.com/login")
        await b.add_tab("B", "https://shop.example/laptops")
        v = BrowserViewer(discover_interval_s=60, idle_detach_s=60)
        monkeypatch.setattr(v, "_endpoints", lambda: asyncio.sleep(0, [a.url, b.url]))
        port = lambda c: int(c.url.rsplit(":", 1)[1])  # noqa: E731
        await v.ensure()
        await until(lambda: {"A", "B"} <= set(v.tabs))
        v.handoff("Sign in to github.com here, then tap Done", "A")
        await until(lambda: v.tabs["A"].session)
        await v.send_input({"tab": "A", "type": "scroll", "x": 1, "y": 1, "dy": 10})
        sa, sb = v.linger_state(port(a)), v.linger_state(port(b))
        assert sa["handoff"] is True and sa["userInputAt"] > 0 and sa["tabs"] == 1
        assert sb == {"tabs": 1, "handoff": False, "userInputAt": 0}
        assert v.linger_state()["handoff"] is True        # no port: every browser on the instance
        await v.aclose()
    finally:
        await a.stop()
        await b.stop()


async def test_socket_page_and_linger_state_routes(stack):
    agent = stack[0]
    st, payload = await agent.handle_socket("GET", "/browser/linger-state", b"")
    assert st == 200 and payload == {"tabs": 0, "handoff": False, "userInputAt": 0}
    asked: list = []
    real = agent.browser_view.linger_state
    agent.browser_view.linger_state = lambda port=None: asked.append(port) or real(port)
    assert (await agent.handle_socket("GET", "/browser/linger-state?port=40123", b""))[0] == 200
    assert asked == [40123]
    seen: list = []

    async def page_state(port=None):
        seen.append(port)
        return {}
    agent.browser_view.page_state = page_state
    agent.browser_view.ensure = lambda: asyncio.sleep(0)
    assert await agent.handle_socket("GET", "/browser/page-state?port=40123", b"") == (200, {})
    assert await agent.handle_socket("GET", "/browser/page-state", b"") == (200, {})
    assert seen == [40123, None]


# ---- the CAPTCHA probe counts only a check the user could act on (BUG-BFM-1 regression: invisible reCAPTCHA v3) ----
def _probe(iframes):
    """Runs PAGE_STATE_JS under node against a stub DOM of `iframes` (src, rect, style); returns the probe's captcha flag."""
    import json as _json, shutil, subprocess
    node = shutil.which("node") or next(iter(sorted(__import__("pathlib").Path.home().glob(".nvm/versions/node/*/bin/node"))), None)
    if not node:
        pytest.skip("node not available")
    script = """
const frames = %s.map((f) => ({src: f.src, getBoundingClientRect: () => f.rect, nodeType: 1, parentElement: null, style: f.style || {}}));
global.innerWidth = 1280; global.innerHeight = 800;
global.getComputedStyle = (e) => Object.assign({display: 'block', visibility: 'visible', opacity: '1'}, e.style);
global.location = {href: 'https://shop.example/cart'};
global.document = {querySelector: () => null, querySelectorAll: () => frames};
console.log(JSON.stringify(%s));
""" % (_json.dumps(iframes), bv.PAGE_STATE_JS)
    out = subprocess.run([node, "-e", script], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return _json.loads(out.stdout)["captcha"]


def _rect(w, h, left=10, top=10):
    return {"width": w, "height": h, "left": left, "top": top, "right": left + w, "bottom": top + h}


def test_captcha_probe_ignores_invisible_and_hidden_frames_and_sees_a_real_check():
    base = "https://www.google.com/recaptcha/api2/anchor?k=x"
    assert _probe([{"src": base + "&size=invisible", "rect": _rect(256, 60)}]) is False       # the v3 / invisible badge
    assert _probe([{"src": base, "rect": _rect(0, 0)}]) is False                               # not rendered
    assert _probe([{"src": base, "rect": _rect(10, 10)}]) is False                             # a tracking pixel
    assert _probe([{"src": base, "rect": _rect(400, 580, left=-10000)}]) is False              # parked off-screen (v3 bframe)
    assert _probe([{"src": base, "rect": _rect(400, 580), "style": {"visibility": "hidden"}}]) is False
    assert _probe([{"src": "https://challenges.cloudflare.com/cdn-cgi/x", "rect": _rect(300, 65), "style": {"opacity": "0"}}]) is False
    assert _probe([]) is False
    assert _probe([{"src": base, "rect": _rect(304, 78)}]) is True                             # the checkbox the user must tick
    assert _probe([{"src": "https://newassets.hcaptcha.com/captcha/v1/x", "rect": _rect(303, 78)}]) is True


async def test_blank_targets_are_not_tabs(viewer, chrome):
    """QA vault-fill-page-origin: the launch-time about:blank is not a tab in the pane."""
    await chrome.add_tab("Z", "about:blank", "")
    await chrome.add_tab("E", "", "")
    await viewer.view()
    await until(lambda: "A" in viewer.tabs)
    assert sorted(viewer.tabs) == ["A"]
    assert [t["id"] for t in viewer.snapshot()["tabs"]] == ["A"]
    chrome.targets["Z"]["url"] = "https://login.example/"        # the page navigates: now it is a tab
    await chrome.emit("Target.targetInfoChanged", {"targetInfo": chrome.info("Z")})
    await until(lambda: "Z" in viewer.tabs)
    chrome.targets["Z"]["url"] = "about:blank"                   # a tab that goes blank stays
    await chrome.emit("Target.targetInfoChanged", {"targetInfo": chrome.info("Z")})
    await until(lambda: viewer.tabs["Z"].url == "about:blank")
    assert "Z" in viewer.tabs


async def test_page_state_prefers_the_login_tab_over_a_newer_blank_tab(viewer, chrome):
    chrome.targets["A"]["url"] = "https://the-internet.herokuapp.com/login"
    chrome.targets["A"]["probe"] = {"password": True, "otp": False, "captcha": False}
    await chrome.add_tab("Z", "about:blank", "")
    st = await viewer.page_state()
    assert st["tab"] == "A" and st["host"] == "the-internet.herokuapp.com" and st["login"] is True


async def test_linger_state_counts_zero_for_a_blank_only_browser(chrome):
    chrome.targets.clear()
    await chrome.add_tab("Z", "about:blank", "")
    v = BrowserViewer(cdp_url=chrome.url, discover_interval_s=0.05, idle_detach_s=0.3)
    try:
        await v.view()
        await asyncio.sleep(0.2)
        assert v.linger_state()["tabs"] == 0
    finally:
        await v.aclose()


async def test_controls_reads_the_current_tab_read_only(viewer, chrome):
    """BUG-RC-24: the Auto floor asks the agent what the chat's current tab would do (isolated world, no clicks)."""
    chrome.targets["A"]["probe"] = {"controls": [{"label": "Buy now", "id": "buy", "submit": False}],
                                    "sel": {"#buy": {"label": "Buy now"}}, "pts": [None], "active": None}
    out = await viewer.controls(None, {"sel": ["#buy", 7], "pts": [[300, 200], ["x", 1], [1]]})
    assert out["url"] == "https://example.com/" and out["controls"][0]["label"] == "Buy now" and out["sel"]["#buy"]["label"] == "Buy now"
    expr = [p["expression"] for p in chrome.sent("Runtime.evaluate")][-1]
    assert '"sel": ["#buy"]' in expr and '"pts": [[300.0, 200.0]]' in expr and "elementFromPoint" in expr
    assert not chrome.sent("Input.dispatchMouseEvent") and not chrome.sent("Input.dispatchKeyEvent")
    assert await BrowserViewer(cdp_url="ws://unused").controls(None, {"sel": ["#x"]}) == {}   # nothing attached: the plugin fails closed


async def test_socket_controls_route(stack):
    import json as _json
    agent = stack[0]

    async def controls(port, probe):
        return {"seen": [port, probe.get("sel")]}
    agent.browser_view.controls = controls
    st, payload = await agent.handle_socket("POST", "/browser/controls", _json.dumps({"port": 9222, "sel": ["#a"]}).encode())
    assert st == 200 and payload == {"seen": [9222, ["#a"]]}
    st, payload = await agent.handle_socket("POST", "/browser/controls", _json.dumps({"sel": ["#a"]}).encode())
    assert payload == {"seen": [None, ["#a"]]}


# ------------------------------------------------------------------ per-site sessions (QA-160)
class FakeControl:
    """Control's browser-sessions routes: what survives the browser closing and the instance restarting."""

    def __init__(self) -> None:
        self.store: dict[str, dict] = {}
        self.posts: list[dict] = []

    async def __call__(self, method, path, body=None, **_):
        if method == "POST" and path == "/internal/instance/browser-sessions":
            self.posts.append(body)
            self.store[body["site"]] = body
            return 200, {"ok": True}
        site = path.rsplit("/", 1)[1]
        if method == "GET" and site in self.store:
            return 200, {"site": site, "cookies": self.store[site]["cookies"]}
        return 404, {"error": {"code": "not_found"}}


def ck(domain, name="sid", value="v", **kw):
    return {"name": name, "value": value, "domain": domain, "path": "/", "secure": True, "httpOnly": True, "expires": -1, **kw}


async def test_sign_in_handoff_keeps_only_that_sites_cookies_on_done(chrome):
    ctl = FakeControl()
    v = BrowserViewer(cdp_url=chrome.url, discover_interval_s=0.05, idle_detach_s=0.3, control=ctl)
    try:
        await v.view()
        chrome.cookies = [ck(".instacart.com", "sid", "S1"), ck("www.instacart.com", "csrf"), ck(".google.com", "SID", "G"), ck(".evil.com", "x")]
        v.handoff("Sign in to instacart.com here, then tap Done", "A", site="instacart.com", provider="google")
        assert ctl.posts == []                                  # nothing is kept before Done
        assert (await v.release("A")) == {"ok": True}
        assert len(ctl.posts) == 1 and ctl.posts[0]["site"] == "instacart.com" and ctl.posts[0]["provider"] == "google"
        assert {c["domain"] for c in ctl.posts[0]["cookies"]} == {".instacart.com", "www.instacart.com"}   # never google.com or others
    finally:
        await v.aclose()


async def test_session_survives_browser_close_and_instance_restart(chrome):
    ctl = FakeControl()
    v1 = BrowserViewer(cdp_url=chrome.url, discover_interval_s=0.05, idle_detach_s=0.3, control=ctl)
    await v1.view()
    chrome.cookies = [ck(".uber.com", "sid", "S1", expires=4102444800)]
    v1.handoff("Sign in", "A", site="uber.com", provider="apple")
    await v1.release("A")
    await v1.close_tab("A")                                      # the chat's browser closes ...
    await v1.aclose()                                            # ... and the instance restarts: a new viewer, a new Chromium
    fresh = FakeChrome()
    await fresh.start()
    await fresh.add_tab("N")
    v2 = BrowserViewer(cdp_url=fresh.url, discover_interval_s=0.05, idle_detach_s=0.3, control=ctl)
    try:
        await v2.view()
        assert fresh.cookies == []
        assert await v2.restore_session("auth.uber.com") == {"restored": 1}   # any host of the site finds it
        assert fresh.cookies == [ck(".uber.com", "sid", "S1", expires=4102444800)]
        assert await v2.restore_session("uber.com") == {"restored": 0, "already": True}   # not restored in a loop
    finally:
        await v2.aclose()
        await fresh.stop()


async def test_restore_is_scoped_to_the_site_and_ignores_planted_cookies(chrome):
    ctl = FakeControl()
    ctl.store["uber.com"] = {"site": "uber.com", "cookies": [ck(".uber.com", "ok"), ck(".bank.com", "planted"), ck(".uber.com", "old", expires=1)]}
    v = BrowserViewer(cdp_url=chrome.url, discover_interval_s=0.05, idle_detach_s=0.3, control=ctl)
    try:
        await v.view()
        assert await v.restore_session("doordash.com") == {"restored": 0}     # another site has nothing
        assert chrome.cookies == []
        assert await v.restore_session("uber.com") == {"restored": 1}
        assert [c["name"] for c in chrome.cookies] == ["ok"]                   # the other site's and the expired cookie are dropped
        assert "expires" not in chrome.cookies[0]                              # a session cookie stays a session cookie
    finally:
        await v.aclose()


async def test_only_sign_in_handoffs_keep_a_session(chrome):
    ctl = FakeControl()
    v = BrowserViewer(cdp_url=chrome.url, discover_interval_s=0.05, idle_detach_s=0.3, control=ctl)
    try:
        await v.view()
        chrome.cookies = [ck(".example.com")]
        v.handoff("leave it open", "A")                          # https://example.com/ is not a sign-in page
        await v.release("A")
        assert ctl.posts == []
        chrome.targets["A"]["url"] = "https://example.com/login"
        await chrome.emit("Target.targetInfoChanged", {"targetInfo": chrome.info("A")})
        await until(lambda: v.tabs["A"].url.endswith("/login"))
        v.handoff("Sign in", "A")                                # a sign-in page: no site needed
        await v.release("A")
        assert [p["site"] for p in ctl.posts] == ["example.com"] and ctl.posts[0]["provider"] == ""
    finally:
        await v.aclose()


async def test_a_control_failure_never_breaks_done(chrome):
    async def down(*a, **k):
        raise RuntimeError("control down")
    v = BrowserViewer(cdp_url=chrome.url, discover_interval_s=0.05, idle_detach_s=0.3, control=down)
    try:
        await v.view()
        chrome.cookies = [ck(".uber.com")]
        v.handoff("Sign in", "A", site="uber.com")
        assert (await v.release("A")) == {"ok": True}
        assert (await v.restore_session("uber.com")) == {"restored": 0}
    finally:
        await v.aclose()
