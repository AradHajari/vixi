"""Live screens (docs/SCREEN-VIEW.md): activity titles, the view, frame pacing and the HTTP routes, against fake hands."""
from __future__ import annotations

import asyncio
import base64
import json
import sqlite3
import time

import pytest

from hermes_cloud.hands import HandsError, Node
from hermes_cloud.screen_view import ScreenViewer, ViewError, computer_title, describe, _Memo

JPEG = base64.b64encode(b"\xff\xd8\xff\xe0fakejpeg\xff\xd9").decode()
MAC, PC = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"


class FakeHands:
    def __init__(self) -> None:
        now = time.time()
        self.nodes = {
            MAC: Node(device_id=MAC, name="alexs-mac", display_name="Alex's Mac", os="macos", last_seen=now,
                      caps=["terminal", "file.read", "computer_use", "screen.view"]),
            PC: Node(device_id=PC, name="pc", os="windows", last_seen=now, caps=["terminal", "file.read"]),
            "brw": Node(device_id="brw", name="Chrome", os="chrome", last_seen=now, caps=["browser", "browser.chrome"]),
        }
        self.calls: list[tuple[str, dict]] = []
        self.inflight = 0
        self.max_inflight = 0
        self.answer: dict | Exception | None = None
        self.delay = 0.0

    def clock(self) -> float:
        return time.time()

    async def call(self, device, method, params, timeout=30.0, **_):
        assert method == "tool.invoke" and params["tool"] == "screen.frame"
        self.calls.append((device, params))
        self.inflight += 1
        self.max_inflight = max(self.max_inflight, self.inflight)
        try:
            if self.delay:
                await asyncio.sleep(self.delay)
            if isinstance(self.answer, Exception):
                raise self.answer
            return self.answer or {"call_id": params["call_id"], "ok": True, "result": {
                "w": 1280, "h": 831, "screen_w": 1512, "screen_h": 982, "data": JPEG, "cursor": {"x": 10, "y": 20},
                "agent_cursor": None, "at": 1700000000000}}
        finally:
            self.inflight -= 1


def make(tmp_path=None, **kw):
    h = FakeHands()
    return h, ScreenViewer(h, home=tmp_path, **kw)


# ------------------------------------------------------------------ titles
def test_titles_use_names_from_earlier_results_and_never_typed_text():
    memo = _Memo()
    memo.harvest({"windows": [{"pid": 42, "app_name": "Mail", "window_id": 7}],
                  "elements": [{"element_token": "s1:4", "role": "button", "label": "Send"}]})
    assert computer_title("click", {"pid": 42, "window_id": 7, "element_token": "s1:4"}, memo)[0] == 'Clicking "Send" in Mail'
    assert computer_title("type_text", {"pid": 42, "text": "my secret"}, memo) == ("Typing in Mail", "Mail")
    assert computer_title("launch_app", {"bundle_id": "com.apple.Safari"})[0] == "Opening Safari"
    assert computer_title("hotkey", {"pid": 42, "keys": ["cmd", "s"]}, memo)[0] == "Pressing cmd+s in Mail"
    t = computer_title("batch", {"steps": [{"action": "get_window_state", "args": {"pid": 42}},
                                           {"action": "click", "args": {"pid": 42, "element_token": "s1:4"}}]}, memo)[0]
    assert t == 'Clicking "Send" in Mail (+1 more)'
    assert describe("terminal", {"command": "npm test -- --watch=false\necho hi"})["title"] == "$ npm test -- --watch=false"
    long = describe("terminal", {"command": "x" * 200})["title"]
    assert long.startswith("$ x") and len(long) <= 80
    f = describe("file.read", {"path": "/Users/alex/notes/x.txt"})
    assert f == {"kind": "files", "title": "Reading ~/notes/x.txt", "detail": None, "app": None}


# ------------------------------------------------------------------ view
def test_view_lists_computers_with_activity_and_sessions(tmp_path):
    con = sqlite3.connect(tmp_path / "vixi-session-meta.sqlite")
    con.execute("CREATE TABLE session_devices(session TEXT, device_id TEXT, state TEXT, added_by TEXT, added_at REAL, "
                "last_used_at REAL, is_default INTEGER, PRIMARY KEY(session, device_id))")
    con.execute("INSERT INTO session_devices VALUES('chat-a', ?, 'connected', 'origin', 0, NULL, 1)", (MAC,))
    con.execute("INSERT INTO session_devices VALUES('chat-b', ?, 'disconnected', 'user', 0, NULL, 0)", (MAC,))
    con.commit()
    con.close()

    async def go():
        h, v = make(tmp_path)
        act = v.begin("chat-c", PC, "terminal", {"command": "ls -la"})
        view = v.snapshot("chat-c")
        assert view["version"] == 1 and [d["deviceId"] for d in view["devices"]] == [PC, MAC]   # browsers are not screens
        pc, mac = view["devices"]
        assert pc["activity"]["title"] == "$ ls -la" and pc["activity"]["state"] == "running" and pc["activity"]["kind"] == "terminal"
        assert pc["sessions"] == ["chat-c"] and pc["canView"] is False
        assert mac["name"] == "Alex's Mac" and mac["canView"] and mac["online"] and mac["sessions"] == ["chat-a"]
        assert mac["activity"] is None and mac["lastActivityAt"] is None
        seq = view["seq"]
        v.end(PC, act, False)
        after = v.snapshot()["devices"]
        pc2 = next(d for d in after if d["deviceId"] == PC)
        assert pc2["activity"]["state"] == "failed" and pc2["activity"]["endedAt"] and v.seq > seq

    asyncio.run(go())


def test_view_without_the_session_table(tmp_path):
    async def go():
        _, v = make(tmp_path)
        assert all(d["sessions"] == [] for d in v.snapshot()["devices"])

    asyncio.run(go())


# ------------------------------------------------------------------ stream + pacing
async def _collect(it, n: int, timeout: float = 5.0) -> list[tuple[str, dict]]:
    out: list[tuple[str, dict]] = []

    async def run():
        async for chunk in it:
            text = chunk.decode()
            if text.startswith(":"):
                continue
            ev = text.split("\n")[0].split(": ", 1)[1]
            data = json.loads(text.split("\n")[1].split(": ", 1)[1])
            out.append((ev, data))
            if len(out) >= n:
                return

    await asyncio.wait_for(run(), timeout)
    return out


def test_stream_sends_view_then_frames_and_stops_capturing_without_viewers():
    async def go():
        h, v = make()
        it = v.stream(None, [MAC])
        act = v.begin("chat", MAC, "computer.click", {"pid": 1})      # frames only exist while Vixi works on the computer
        got = await _collect(it, 2)
        assert got[0][0] == "view" and got[1][0] == "frame"
        f = got[1][1]
        assert f["deviceId"] == MAC and f["w"] == 1280 and f["screenW"] == 1512 and f["cursor"] == {"x": 10.0, "y": 20.0}
        assert f["agentCursor"] is None and f["data"] == JPEG and f["id"] == 1
        v.end(MAC, act, True)
        await it.aclose()
        await asyncio.sleep(0.05)
        n = len(h.calls)
        await asyncio.sleep(1.3)
        assert len(h.calls) == n                      # no viewer: no captures
        assert v.screens[MAC].pump is None or v.screens[MAC].pump.done()

    asyncio.run(go())


def test_a_computer_is_not_photographed_while_idle_and_streams_four_fps_while_a_step_runs():
    async def go():
        h, v = make()
        h.delay = 0.02
        it = v.stream(None, [MAC])
        task = asyncio.create_task(_collect(it, 1000, timeout=10))
        await asyncio.sleep(2.1)
        assert len(h.calls) == 0                       # no computer step: its desktop is not photographed at all
        act = v.begin("chat", MAC, "computer.click", {"pid": 1})
        start = len(h.calls)
        await asyncio.sleep(1.05)
        busy = len(h.calls) - start
        assert 3 <= busy <= 6                          # ≤ 4 fps while a step runs
        assert h.max_inflight == 1
        v.end(MAC, act, True)
        task.cancel()
        with pytest.raises((asyncio.CancelledError, Exception)):
            await task
        await v.aclose()

    asyncio.run(go())


def test_activity_change_pushes_a_view():
    async def go():
        _, v = make()
        it = v.stream("chat", [])                       # no devices: views only
        first = await _collect(it, 1)
        assert first[0][0] == "view"
        loop = asyncio.get_running_loop()
        loop.call_later(0.05, lambda: v.begin("chat", MAC, "computer.launch_app", {"bundle_id": "com.apple.Notes"}))
        nxt = await _collect(it, 1)
        mac = next(d for d in nxt[0][1]["devices"] if d["deviceId"] == MAC)
        assert mac["activity"]["title"] == "Opening Notes" and mac["activity"]["app"] == "Notes"
        await it.aclose()

    asyncio.run(go())


# ------------------------------------------------------------------ routes
def test_routes_and_errors():
    async def go():
        h, v = make()
        st, hd, body = await v.dispatch("GET", "/hermes-cloud/screens/view?session=x", b"")
        assert st == 200 and json.loads(body)["version"] == 1
        st, hd, body = await v.dispatch("GET", f"/hermes-cloud/screens/{MAC}/frame", b"")
        assert st == 200 and hd["content-type"] == "image/jpeg" and body == base64.b64decode(JPEG)
        st, _, body = await v.dispatch("GET", f"/hermes-cloud/screens/{PC}/frame", b"")
        assert st == 409 and json.loads(body)["error"]["code"] == "unsupported"
        st, _, body = await v.dispatch("GET", "/hermes-cloud/screens/nope/frame", b"")
        assert st == 404 and json.loads(body)["error"]["code"] == "not_found"
        h.nodes[MAC].last_seen = 0
        st, _, body = await v.dispatch("GET", f"/hermes-cloud/screens/{MAC}/frame", b"")
        assert st == 503 and json.loads(body)["error"]["code"] == "device_offline"
        h.nodes[MAC].last_seen = time.time()
        h.answer = {"ok": False, "result": {"error": {"code": "screen_view_off", "message": "off"}}}
        v.screens[MAC].frame_at = 0
        st, _, body = await v.dispatch("GET", f"/hermes-cloud/screens/{MAC}/frame", b"")
        assert st == 409 and json.loads(body)["error"]["code"] == "screen_view_off"
        h.answer = HandsError("node_offline", "gone")
        st, _, body = await v.dispatch("GET", f"/hermes-cloud/screens/{MAC}/frame", b"")
        assert st == 503 and json.loads(body)["error"]["code"] == "device_offline"
        st, hd, it = await v.dispatch("GET", f"/hermes-cloud/screens/stream?devices={MAC},bad%20id", b"")
        assert st == 200 and hd["content-type"] == "text/event-stream"
        await it.aclose()

    asyncio.run(go())


def test_node_tool_records_running_then_done_per_device():
    from types import SimpleNamespace
    from hermes_cloud.agent import Agent

    async def go():
        h, v = make()
        seen: list[str] = []

        async def resolve_fresh(ref, cap=None):
            return h.nodes[MAC]

        async def invoke(ref, tool, args, **kw):
            seen.append(v.latest[MAC]["state"])
            return {"node": "Alex's Mac", "node_id": MAC, "tool": tool, "ok": True, "result": {"exit_code": 0}}

        h.resolve_fresh, h.invoke = resolve_fresh, invoke
        async def device_used(sid, res):
            used.append((sid, res["node_id"]))

        async def pick_device(sid, ref, cap=None):
            return h.nodes[MAC]

        used: list = []
        h.calls = {}
        stub = SimpleNamespace(hands=h, screen_view=v, _device_used=device_used, pick_device=pick_device)
        stub.device_call = lambda **kw: Agent.device_call(stub, **kw)   # node_tool's only way to a computer
        st, res = await Agent.node_tool(stub, "run", {"command": "git status", "session_id": "chat-1"})
        assert st == 200 and res["ok"] and seen == ["running"] and used == [("chat-1", MAC)]
        a = v.latest[MAC]
        assert a["state"] == "done" and a["title"] == "$ git status" and a["sessionId"] == "chat-1"
        assert v.snapshot("chat-1")["devices"][0]["sessions"] == ["chat-1"]

        async def boom(ref, tool, args, **kw):
            raise HandsError("node_offline", "asleep")

        h.invoke = boom
        st, res = await Agent.node_tool(stub, "read", {"path": "/Users/a/x.txt", "session_id": "chat-1"})
        assert res["ok"] is False and v.latest[MAC]["state"] == "failed" and v.latest[MAC]["title"] == "Reading ~/x.txt"
        assert len(used) == 1            # nothing reached the computer: the chat does not record a use

        async def dropped(ref, tool, args, **kw):
            raise HandsError("node_dropped", "lost its connection while this was running")

        h.invoke = dropped
        await Agent.node_tool(stub, "read", {"path": "x", "session_id": "chat-1"})
        assert len(used) == 2            # it was running there when the connection went: that is a use

        async def refuse(sid, ref, cap=None):
            raise HandsError("device_disconnected", "The user disconnected Alex's Mac from this chat, so nothing was run.")

        stub.pick_device, h.invoke = refuse, invoke
        before = v.seq
        st, res = await Agent.node_tool(stub, "run", {"command": "ls", "session_id": "chat-1"})
        assert res["error"]["code"] == "device_disconnected" and len(used) == 2 and v.seq == before and seen == ["running"]
        st, res = await Agent.node_tool(stub, "run", {"command": "ls", "session_id": "chat-1", "job": True})
        assert res["error"]["code"] == "device_disconnected" and seen == ["running"]     # the job path refuses the same way

    asyncio.run(go())


def test_activity_maps_are_pruned_and_an_unwatched_frame_is_dropped():
    async def go():
        h, v = make()
        t = [1_000_000.0]
        v.clock = lambda: t[0]
        for i in range(5):
            v.end(MAC, v.begin(f"old-{i}", MAC, "terminal", {"command": "ls"}), True)
        v.end("gone-device", v.begin("old-0", "gone-device", "terminal", {"command": "ls"}), True)
        v.memo["gone-device"] = _Memo()
        t[0] += 7 * 3600
        v.end(MAC, v.begin("new", MAC, "terminal", {"command": "ls"}), True)
        v.prune()
        assert list(v.recent) == ["new"] and v.used == {MAC: {"new": v.used[MAC]["new"]}}
        assert "gone-device" not in v.memo and "gone-device" not in v.latest
        it = v.stream(None, [MAC])
        await it.__anext__()
        await v._capture(MAC)
        assert v.screens[MAC].frame is not None
        await it.aclose()
        v._drop_frame(MAC)                 # what the timer does FRAME_KEEP_S after the last viewer left
        assert v.screens[MAC].frame is None and v.screens[MAC].frame_id == 1

    asyncio.run(go())


# ------------------------------------------------------------------ browser screens (the tab Vixi works in, not the desktop)
SHOT = {"mime": "image/jpeg", "data": JPEG, "width": 480, "height": 300, "viewport": {"w": 960, "h": 600}}


class BrowserHands(FakeHands):
    def __init__(self) -> None:
        super().__init__()
        self.tools: list[tuple[str, dict]] = []
        self.box = {"rect": {"x": 100, "y": 50, "width": 80, "height": 20}}

    def _resolve_browser(self, ref):
        return self.nodes["brw"]

    async def call(self, device, method, params, timeout=30.0, **_):
        self.tools.append((params["tool"], params["args"]))
        if params["tool"] == "browser.screenshot":
            return {"call_id": params["call_id"], "ok": True, "result": SHOT}
        if params["tool"] == "browser.dom":
            return {"call_id": params["call_id"], "ok": True, "result": self.box}
        return {"call_id": params["call_id"], "ok": True, "result": {"clicked": True, "url": "https://x.test/", "title": "X"}}


def bmake():
    h = BrowserHands()
    return h, ScreenViewer(h)


def test_browser_titles_say_the_action_in_words_and_never_the_typed_text():
    memo = _Memo()
    memo.harvest_snapshot('- button "Sign in" [ref=e12]\n- textbox "Email" [ref=e3]\n- link [ref=e9]')
    assert describe("browser.click", {"ref": "e12"}, memo)["title"] == 'Clicking "Sign in"'
    assert describe("browser.type", {"ref": "e3", "text": "hunter2"}, memo)["title"] == 'Typing in "Email"'
    assert "hunter2" not in describe("browser.type", {"text": "hunter2"})["title"]
    assert describe("browser.navigate", {"url": "https://www.example.com/a?b=1"})["title"] == "Opening example.com"
    assert describe("browser.navigate", {"action": "back"})["title"] == "Going back"
    assert describe("browser.scroll", {"direction": "down"})["title"] == "Scrolling down"
    assert describe("browser.press", {"key": "Enter"})["title"] == "Pressing Enter"
    assert describe("browser.click", {"ref": "e9"}, memo)["kind"] == "browser"


def test_browser_titles_use_the_words_of_the_in_page_ai_cursor():
    """The preview says the same words as the page's own cursor (overlay-i18n.ts), so the two never disagree."""
    memo = _Memo()
    memo.harvest_snapshot('- button "Menu" [ref=e1]\n- combobox "Fruit" [ref=e2]')
    words = {("snapshot", ()): "Reading the page", ("text", ()): "Reading the page", ("screenshot", ()): "Viewing the page",
             ("find", ()): "Searching the page", ("evaluate", ()): "Checking the page", ("wait", ()): "Waiting for the page",
             ("upload", ()): "Uploading a file", ("pdf", ()): "Finishing a file"}
    for (act, _), want in words.items():
        assert describe(f"browser.{act}", {})["title"] == want
    assert describe("browser.hover", {"ref": "e1"}, memo)["title"] == 'Hovering over "Menu"'
    assert describe("browser.hover", {})["title"] == "Hovering"
    assert describe("browser.select", {"ref": "e2"}, memo)["title"] == 'Selecting "Fruit"'
    assert describe("browser.select", {})["title"] == "Selecting an option"
    assert describe("browser.click", {"ref": "e1", "double": True}, memo)["title"] == 'Double-clicking "Menu"'
    assert describe("browser.click", {"ref": "e1", "button": "right"}, memo)["title"] == 'Right-clicking "Menu"'


async def test_a_browser_step_makes_the_browser_a_screen_and_aims_the_cursor():
    h, v = bmake()
    step = v.browser_begin("brw", "click", {"tab": "7", "ref": "e12"}, "s1")
    assert step and not step.blocked
    dev = next(d for d in v.snapshot("s1")["devices"] if d["deviceId"] == "brw:browser:chrome:7")
    assert dev["kind"] == "browser" and dev["name"] == "Chrome" and dev["canView"] and dev["sessions"] == ["s1"]
    assert dev["activity"]["kind"] == "browser" and dev["activity"]["state"] == "running"
    await asyncio.sleep(0.05)       # the box read finishes
    assert v.browsers["brw:browser:chrome:7"].point == (140.0, 60.0)
    v.browser_end(step, True, {"ok": True, "result": {"url": "https://x.test/", "title": "X"}})
    assert v.snapshot("s1")["devices"][0]["name"] == "Chrome — X"
    # the picture is the tab, the cursor is mapped from viewport CSS px into frame px (480/960 = 0.5)
    f = await v._capture("brw:browser:chrome:7")
    assert (f["w"], f["h"]) == (480, 300) and f["viewport"] == {"w": 960, "h": 600}
    assert f["agentCursor"] == {"x": 70.0, "y": 30.0}
    shot_args = [a for t, a in h.tools if t == "browser.screenshot"][0]
    assert shot_args["tab"] == "7" and shot_args["live"] is True and shot_args["max_b64"] <= 270_000
    assert not [1 for d, p in h.calls if p["tool"] == "screen.frame"]    # never the whole display


async def test_the_cursor_is_hidden_when_no_step_runs_and_clicks_by_x_y_aim_at_once():
    h, v = bmake()
    step = v.browser_begin("brw", "click", {"tab": "7", "x": 300, "y": 150}, None)
    await asyncio.sleep(0.02)
    assert v.browsers["brw:browser:chrome:7"].point == (300.0, 150.0)
    assert not [t for t, _ in h.tools if t == "browser.dom"]
    v.browser_end(step, True, {"ok": True, "result": {}})
    v.latest["brw:browser:chrome:7"]["endedAt"] -= 60_000      # long ago
    f = await v._capture("brw:browser:chrome:7")
    assert f["agentCursor"] is None


async def test_takeover_blocks_the_agent_and_lets_the_user_steer_with_fractions():
    h, v = bmake()
    v.browser_end(v.browser_begin("brw", "open", {"tab": "7", "url": "https://x.test"}, "s1"), True, {"ok": True, "result": {"tab": "7"}})
    vid = "brw:browser:chrome:7"
    await v._capture(vid)
    with pytest.raises(Exception) as e:
        await v.browser_input(vid, {"type": "click", "fx": 0.5, "fy": 0.5})
    assert getattr(e.value, "code", "") == "not_taken_over"
    assert v.browser_takeover(vid, True)[0] == 200
    assert v.browser_begin("brw", "click", {"tab": "7", "ref": "e1"}, "s1").blocked
    st, _, _ = await v.browser_input(vid, {"type": "click", "fx": 0.5, "fy": 0.25})
    assert st == 200
    tool, args = h.tools[-1]
    assert tool == "browser.click" and (args["x"], args["y"]) == (480.0, 150.0) and args["tab"] == "7"
    await v.browser_input(vid, {"type": "scroll", "dy": 300})
    assert h.tools[-1][0] == "browser.scroll" and h.tools[-1][1]["dy"] == 300
    await v.browser_input(vid, {"type": "text", "text": "hello"})
    assert h.tools[-1][1]["clear"] is False
    for bad in ({"type": "click", "fx": 3}, {"type": "key", "key": "$$"}, {"type": "nope"}, {"type": "text", "text": ""}):
        with pytest.raises(Exception) as e:
            await v.browser_input(vid, bad)
        assert getattr(e.value, "code", "") == "invalid"
    v.browser_takeover(vid, False)
    assert not v.browser_begin("brw", "click", {"tab": "7", "ref": "e1"}, "s1").blocked


async def test_dispatch_routes_takeover_and_input():
    h, v = bmake()
    v.browser_end(v.browser_begin("brw", "open", {"tab": "7"}, "s1"), True, {"ok": True, "result": {"tab": "7"}})
    vid = "brw:browser:chrome:7"
    await v._capture(vid)
    st, _, body = await v.dispatch("POST", f"/hermes-cloud/screens/{vid}/takeover", b'{"on":true}')
    assert st == 200 and json.loads(body)["takenOver"] is True
    st, _, _ = await v.dispatch("POST", f"/hermes-cloud/screens/{vid}/input", b'{"type":"key","key":"Enter"}')
    assert st == 200
    st, _, body = await v.dispatch("POST", "/hermes-cloud/screens/nope/input", b"{}")
    assert st == 404


def test_browser_kind_picks_the_right_browser_of_a_mac():
    mac = Node(device_id="m", os="macos", caps=["terminal", "browser", "browser.safari", "browser.vixi-chrome"])
    assert ScreenViewer.browser_kind(mac, None, "vc3") == "vixi-chrome"
    assert ScreenViewer.browser_kind(mac, None, "12:2") == "safari"
    assert ScreenViewer.browser_kind(Node(device_id="b", os="chrome", caps=["browser", "browser.chrome"]), None, "5") == "chrome"


# ------------------------------------------------------------------ Safari: the tab is in the background (paused, last frame stays)
class SafariHands(BrowserHands):
    def __init__(self) -> None:
        super().__init__()
        self.shot_error: dict | None = None

    async def call(self, device, method, params, timeout=30.0, **_):
        if params["tool"] == "browser.screenshot" and self.shot_error is not None:
            self.tools.append((params["tool"], params["args"]))
            return {"call_id": params["call_id"], "ok": False, "result": {"error": self.shot_error}}
        return await super().call(device, method, params, timeout)


BG = {"code": "background_tab", "message": "That tab is behind another tab in its Safari window"}


async def _safari():
    h = SafariHands()
    v = ScreenViewer(h)
    v.browser_end(v.browser_begin("brw", "open", {"tab": "7", "url": "https://x.test"}, "s1"), True, {"ok": True, "result": {"tab": "7"}})
    return h, v, "brw:browser:chrome:7"


async def test_a_background_tab_keeps_the_last_frame_marked_paused_and_resumes_by_itself():
    h, v, vid = await _safari()
    live = await v._capture(vid)
    assert "paused" not in live and v.screens[vid].paused is None
    h.shot_error = BG
    seq = v.seq
    f = await v._capture(vid)
    assert f["paused"] == "background" and f["data"] == live["data"] and f["id"] > live["id"]     # the last good picture, marked
    assert v.seq > seq and next(d for d in v.snapshot()["devices"] if d["deviceId"] == vid)["paused"] == "background"
    assert next(d for d in v.snapshot()["devices"] if d["deviceId"] == vid)["error"] is None       # not an error
    again = await v._capture(vid)                       # still in the background: the same frame, not re-sent
    assert again["id"] == f["id"]
    h.shot_error = None                                 # the user selects the tab again
    back = await v._capture(vid)
    assert "paused" not in back and back["id"] > f["id"] and v.screens[vid].paused is None
    assert "paused" not in next(d for d in v.snapshot()["devices"] if d["deviceId"] == vid)


async def test_a_background_tab_before_any_frame_is_a_paused_device_not_an_error_and_polls_slowly():
    h, v, vid = await _safari()
    h.shot_error = BG
    with pytest.raises(ViewError) as e:
        await v._capture(vid)
    assert e.value.code == "background_tab"
    assert next(d for d in v.snapshot()["devices"] if d["deviceId"] == vid)["paused"] == "background"
    it = v.stream(None, [vid])
    await it.__anext__()
    await asyncio.sleep(0.15)                           # the pump ran once and stays quiet: no error code on the tile
    assert v.screens[vid].error is None
    await it.aclose()


async def test_paused_streams_one_frame_not_two_per_second():
    h, v, vid = await _safari()
    await v._capture(vid)
    h.shot_error = BG
    sent = []
    for _ in range(5):
        f = await v._capture(vid)
        sent.append(f["id"])
    assert len(set(sent)) == 1


async def test_missing_screen_recording_is_its_own_error_code():
    h, v, vid = await _safari()
    h.shot_error = {"code": "screen_recording_denied", "message": "Allow Screen Recording for Vixi AI in System Settings > Privacy & Security"}
    with pytest.raises(ViewError) as e:
        await v._capture(vid)
    assert e.value.code == "screen_recording_denied" and "Screen Recording" in str(e.value)
    h.shot_error = {"code": "capture_failed", "message": "x"}
    with pytest.raises(ViewError) as e:
        await v._capture(vid)
    assert e.value.code == "capture_failed"


async def test_an_idle_browser_tile_is_parked_after_the_last_picture_and_wakes_on_a_step():
    h, v = bmake()
    v.browser_end(v.browser_begin("brw", "open", {"tab": "7", "url": "https://x.test"}, "s1"), True, {"ok": True, "result": {"tab": "7"}})
    vid = "brw:browser:chrome:7"
    scr = v.screens.setdefault(vid, __import__("hermes_cloud.screen_view", fromlist=["_Screen"])._Screen())
    assert not v._settled(vid, scr)                      # no picture after the step yet
    await v._capture(vid)
    scr.captured_ms = v._ms() + 10_000                   # a picture taken well after the step ended
    assert v._settled(vid, scr)                          # nothing more to photograph: the last view stays on the tile
    step = v.browser_begin("brw", "click", {"tab": "7", "ref": "e1"}, "s1")
    assert not v._settled(vid, scr)                      # a step is running: capture again
    v.browser_end(step, True, {"ok": True, "result": {}})


async def test_activate_shows_the_tab_in_the_users_browser_without_a_takeover():
    h, v = bmake()
    v.browser_end(v.browser_begin("brw", "open", {"tab": "7", "url": "https://x.test"}, "s1"), True, {"ok": True, "result": {"tab": "7"}})
    vid = "brw:browser:chrome:7"
    await v._capture(vid)
    st, _, _ = await v.browser_input(vid, {"type": "activate"})     # a click on "Open page": no takeover needed
    assert st == 200 and h.tools[-1][0] == "browser.activate" and h.tools[-1][1]["tab"] == "7"
    with pytest.raises(Exception) as e:
        await v.browser_input(vid, {"type": "click", "fx": 0.5, "fy": 0.5})        # steering still needs one
    assert getattr(e.value, "code", "") == "not_taken_over"


# ------------------------------------------------------------------ one screen per tab, newest activity first
def _ids(v, session=None):
    return [d["deviceId"] for d in v.snapshot(session)["devices"]]


async def _step(v, tool, args, result=None, ok=True, sid="s1"):
    st = v.browser_begin("brw", tool, args, sid)
    v.browser_end(st, ok, {"ok": ok, "result": result if result is not None else {}})
    return st


async def test_two_tabs_of_one_browser_are_two_screens_sorted_by_latest_activity():
    h, v = bmake()
    await _step(v, "click", {"tab": "7", "ref": "e1"}, {"title": "Alpha", "url": "https://a.test/"})
    await asyncio.sleep(0.01)
    await _step(v, "click", {"tab": "8", "ref": "e1"}, {"title": "Beta", "url": "https://b.test/"})
    devs = v.snapshot("s1")["devices"]
    tabs = [d for d in devs if d.get("kind") == "browser"]
    assert [d["deviceId"] for d in tabs] == ["brw:browser:chrome:8", "brw:browser:chrome:7"]
    assert [d["name"] for d in tabs] == ["Chrome — Beta", "Chrome — Alpha"]
    assert [d["browser"]["tab"] for d in tabs] == ["8", "7"] and tabs[0]["browser"]["url"] == "https://b.test/"
    assert devs[-1]["lastActivityAt"] is None or devs[-1]["deviceId"] in (MAC, PC)        # no activity sorts last
    assert all(d["lastActivityAt"] is not None for d in devs[:2])
    await asyncio.sleep(0.01)
    await _step(v, "click", {"tab": "7", "ref": "e2"})
    assert [d["deviceId"] for d in v.snapshot("s1")["devices"][:2]] == ["brw:browser:chrome:7", "brw:browser:chrome:8"]
    # a call without a tab acts on the browser's most recently used tab
    st = v.browser_begin("brw", "window", {}, "s1")
    assert st.b is v.browsers["brw:browser:chrome:7"]
    v.browser_end(st, True, {"ok": True, "result": {}})
    assert v.latest["brw:browser:chrome:7"]["tool"] == "browser.window" and v.latest["brw:browser:chrome:8"]["tool"] == "browser.click"
    # frames are per tab
    f = await v._capture("brw:browser:chrome:8")
    assert f["deviceId"] == "brw:browser:chrome:8" and [a["tab"] for t, a in h.tools if t == "browser.screenshot"] == ["8"]
    # the old single id keeps working: it means the most recently used tab
    assert v.canon("brw:browser:chrome") == "brw:browser:chrome:7"
    assert v.browser_takeover("brw:browser:chrome", True)[0] == 200 and v.taken_over("brw:browser:chrome:7")
    assert not v.taken_over("brw:browser:chrome:8")


async def test_an_open_creates_its_screen_only_when_the_result_names_the_tab():
    h, v = bmake()
    st = v.browser_begin("brw", "open", {"url": "https://x.test/p"}, "s1")
    assert st and st.b is None and not v.browsers and v.latest == {}        # no ghost while the tab is unknown
    v.browser_end(st, True, {"ok": True, "result": {"tab": 41, "title": "X page", "url": "https://x.test/p"}})
    vid = "brw:browser:chrome:41"
    assert list(v.browsers) == [vid]
    d = next(d for d in v.snapshot("s1")["devices"] if d["deviceId"] == vid)
    assert d["name"] == "Chrome — X page" and d["activity"]["state"] == "done" and d["activity"]["title"] == "Opening x.test"
    st = v.browser_begin("brw", "open", {"url": "https://y.test"}, "s1")
    v.browser_end(st, False, {"ok": False, "result": {"error": {"code": "timeout", "message": "slow"}}})
    assert list(v.browsers) == [vid]                                          # a failed open leaves nothing behind
    # a click that opens a new tab: that tab is a screen of its own
    st = v.browser_begin("brw", "click", {"tab": "41", "ref": "e1"}, "s1")
    v.browser_end(st, True, {"ok": True, "result": {"new_tabs": [{"tab": "42", "title": "Popup", "url": "https://p.test"}]}})
    assert set(v.browsers) == {vid, "brw:browser:chrome:42"} and v.browsers["brw:browser:chrome:42"].title == "Popup"
    assert v._latest_tab("brw", "chrome").tab == "42"


async def test_a_closed_tab_loses_its_screen():
    h, v = bmake()
    for t in ("7", "8", "9", "10"):
        await _step(v, "click", {"tab": t, "ref": "e1"})
    await _step(v, "close", {"tab": "7"})
    assert "brw:browser:chrome:7" not in v.browsers and "brw:browser:chrome:7" not in v.latest
    await _step(v, "click", {"tab": "8", "ref": "e1"}, {"error": {"code": "no_tab", "message": "gone"}}, ok=False)
    assert "brw:browser:chrome:8" not in v.browsers
    # the tab list is the truth (tabs not in it are gone; a tab used a moment ago is spared)
    await asyncio.sleep(0.01)
    v.browsers["brw:browser:chrome:9"].used -= 60_000
    v.browser_tabs_seen("brw", {"ok": True, "result": {"tabs": [{"tab": 10, "active": True}]}})
    assert set(v.browsers) == {"brw:browser:chrome:10"}
    # a screenshot that finds the tab gone drops it too
    await _step(v, "click", {"tab": "11", "ref": "e1"})
    h.shot = None

    async def gone(device, method, params, timeout=30.0, **_):
        return {"call_id": params["call_id"], "ok": False, "result": {"error": {"code": "no_tab", "message": "gone"}}}
    h.call = gone
    with pytest.raises(ViewError) as e:
        await v._capture("brw:browser:chrome:11")
    assert e.value.status == 404 and "brw:browser:chrome:11" not in v.browsers


async def test_tabs_per_browser_are_capped_at_twelve_dropping_the_oldest_idle():
    h, v = bmake()
    for i in range(1, 15):
        await _step(v, "click", {"tab": str(i), "ref": "e1"})
    assert len(v.browsers) == 12
    assert set(v.browsers) == {f"brw:browser:chrome:{i}" for i in range(3, 15)}
    v.browser_takeover("brw:browser:chrome:3", True)
    await _step(v, "click", {"tab": "15", "ref": "e1"})
    assert "brw:browser:chrome:3" in v.browsers and "brw:browser:chrome:4" not in v.browsers
    assert len(v.snapshot()["devices"]) <= 64


# ------------------------------------------------------------------ computer tile: app in the name, take over, open
def test_a_computer_used_by_the_agent_is_a_computer_tile_named_after_its_app():
    h, v = make()
    d0 = next(d for d in v.snapshot()["devices"] if d["deviceId"] == MAC)
    assert d0["kind"] == "computer" and d0["name"] == "Alex's Mac" and d0["computer"] == {"takenOver": False, "app": None}
    a = v.begin("s1", MAC, "computer.launch_app", {"bundle_id": "com.apple.mail"})
    v.end(MAC, a, True, {"windows": [{"pid": 42, "app_name": "Mail", "window_id": 7}]})
    d = next(d for d in v.snapshot("s1")["devices"] if d["deviceId"] == MAC)
    assert d["name"] == "Alex's Mac — Mail" and d["computer"]["app"] == "Mail" and d["kind"] == "computer"
    t = v.begin("s1", MAC, "terminal", {"command": "ls"})          # a later terminal step keeps the app (sticky)
    v.end(MAC, t, True)
    assert next(d for d in v.snapshot("s1")["devices"] if d["deviceId"] == MAC)["name"] == "Alex's Mac — Mail"
    c = v.begin("s1", MAC, "computer.click", {"pid": 42, "element_token": "x"})
    v.end(MAC, c, True)
    assert v.snapshot("s1")["devices"][0]["deviceId"] == MAC


def test_computer_takeover_blocks_computer_tools_with_user_took_over_and_hands_back():
    from types import SimpleNamespace
    from hermes_cloud.agent import Agent

    async def go():
        h, v = bmake()
        calls: list[str] = []

        async def invoke(ref, tool, args, **kw):
            calls.append(tool)
            return {"node": "Alex's Mac", "node_id": MAC, "tool": tool, "ok": True, "result": {"done": True}}

        async def pick_device(sid, ref, cap=None):
            return h.nodes[MAC]

        async def used(sid, res):
            return None

        async def shot(result, sid):
            return None

        h.invoke = invoke
        stub = SimpleNamespace(hands=h, screen_view=v, _device_used=used, pick_device=pick_device, _store_computer_shot=shot)
        stub.device_call = lambda **kw: Agent.device_call(stub, **kw)
        body = {"action": "click", "args": {"pid": 1}, "session_id": "c1"}
        st, res = await Agent.node_tool(stub, "computer", body)
        assert res["ok"] and calls == ["computer.click"]
        s, _, raw = await v.dispatch("POST", f"/hermes-cloud/screens/{MAC}/takeover", b'{"on":true}')
        assert s == 200 and json.loads(raw)["takenOver"] is True
        assert next(d for d in v.snapshot()["devices"] if d["deviceId"] == MAC)["computer"]["takenOver"] is True
        seq = v.seq
        st, res = await Agent.node_tool(stub, "computer", body)
        assert res["ok"] is False and res["error"]["code"] == "user_took_over" and "took over this computer" in res["error"]["message"]
        assert calls == ["computer.click"] and v.seq == seq                       # failed fast: nothing reached the Mac, no activity
        st, res = await Agent.node_tool(stub, "run", {"command": "ls", "session_id": "c1"})
        assert res["ok"] and calls[-1] == "terminal"                              # only computer.* waits
        s, _, raw = await v.dispatch("POST", f"/hermes-cloud/screens/{MAC}/takeover", b'{"on":false}')
        assert json.loads(raw)["takenOver"] is False
        st, res = await Agent.node_tool(stub, "computer", body)
        assert res["ok"] and calls[-1] == "computer.click"
        # a takeover nobody hands back expires
        v.computer_takeover(MAC, True)
        v.cu_takeover[MAC] -= 3600
        v._expire_takeovers()
        assert not v.computer_taken_over(MAC)

    asyncio.run(go())


async def test_open_on_a_computer_launches_the_app_and_nothing_else_is_accepted():
    h, v = bmake()
    seen: list[tuple[str, dict, dict]] = []
    base = h.call

    async def call(device, method, params, timeout=30.0, **kw):
        if params["tool"] == "computer.launch_app":
            seen.append((device, params["args"], params))
            return {"call_id": params["call_id"], "ok": True, "result": {"pid": 42}}
        return await base(device, method, params, timeout)
    h.call = call
    url = f"/hermes-cloud/screens/{MAC}/input"
    st, _, raw = await v.dispatch("POST", url, b'{"type":"activate"}')
    assert st == 409 and json.loads(raw)["error"]["code"] == "no_app" and not seen            # no app known yet
    a = v.begin("s1", MAC, "computer.launch_app", {"bundle_id": "com.apple.mail", "name": "Mail"})
    v.end(MAC, a, True)
    st, _, raw = await v.dispatch("POST", url, b'{"type":"activate"}')
    assert st == 200 and json.loads(raw)["app"] == "Mail"
    assert seen[0][0] == MAC and seen[0][1]["bundle_id"] == "com.apple.mail" and seen[0][2]["session_id"] == "s1"
    for body in (b'{"type":"click","fx":0.5,"fy":0.5}', b'{"type":"text","text":"hi"}', b'{"type":"key","key":"Enter"}',
                 b'{"type":"scroll","dy":5}', b'{"type":"navigate","url":"https://x.test"}'):
        st, _, raw = await v.dispatch("POST", url, body)
        assert st == 400 and json.loads(raw)["error"]["code"] == "not_supported"
    st, _, raw = await v.dispatch("POST", url, b'{"type":"nope"}')
    assert st == 400 and json.loads(raw)["error"]["code"] == "invalid"
    assert len(seen) == 1
