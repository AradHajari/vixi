"""Vixi Chrome window (tools/chrome_cdp.py) abilities of docs/BROWSER-PARITY.md against a FAKE CDP (no Chrome needed): click
modifiers and triple click, key sequences with repeat, a real wheel at a point, zoomed / scaled screenshots, top-level await,
console / network patterns, drop by coordinates, window by tab, form_input / find and the recording."""
from __future__ import annotations

import asyncio
import base64
from typing import Any

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools import chrome_cdp as cc
from hermes_node.tools.chrome_cdp import ManagedChrome, Tab

JPEG = base64.b64encode(b"\xff\xd8\xff\xe0fake").decode()


class FakeCdp:
    def __init__(self) -> None:
        self.closed = asyncio.Event()
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.eval_value: Any = 1

    async def send(self, method: str, params: dict[str, Any] | None = None, session: str | None = None, timeout: float | None = None) -> Any:
        self.calls.append((method, dict(params or {})))
        if method == "Page.getLayoutMetrics":
            vp = {"pageX": 0, "pageY": 0, "clientWidth": 1200, "clientHeight": 800}
            return {"cssVisualViewport": vp, "layoutViewport": vp, "cssContentSize": {"width": 1200, "height": 3000}, "contentSize": {"width": 1200, "height": 3000}}
        if method == "Page.captureScreenshot":
            return {"data": JPEG}
        if method == "Runtime.evaluate":
            return {"result": {"value": self.eval_value}}
        if method == "Browser.getWindowForTarget":
            return {"windowId": 7, "bounds": {"windowState": "normal"}}
        if method == "Browser.getWindowBounds":
            return {"bounds": {"width": 900, "height": 650}}
        return {}

    def of(self, method: str) -> list[dict[str, Any]]:
        return [p for m, p in self.calls if m == method]


class Agent:
    """Stands in for the page agent: records every call, answers from `answers`."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.answers: dict[str, Any] = {}

    async def __call__(self, tab: Tab, s: str, fn: str, args: dict[str, Any], timeout: float = 30.0) -> dict[str, Any]:
        self.calls.append((fn, dict(args)))
        return self.answers.get(fn, {"ok": True, "x": 100, "y": 50, "name": "Go", "secret": ""})


@pytest.fixture
def chrome(tmp_path, monkeypatch):
    b = ManagedChrome(tmp_path / "p", headless=True)
    b.cdp = FakeCdp()  # type: ignore[assignment]
    t = Tab("vc1", "T1")
    t.session = "S1"
    t.main_frame = "F1"
    b.tabs["vc1"] = t
    b.by_target["T1"] = t
    b.by_session["S1"] = t
    b._active = "vc1"
    b.agent_calls = Agent()  # type: ignore[attr-defined]
    monkeypatch.setattr(b, "agent", b.agent_calls)

    async def nop(*a, **k):
        return None

    async def settle(*a, **k):
        return {"url": "u", "title": "t"}
    monkeypatch.setattr(b, "_cursor", nop)
    monkeypatch.setattr(b, "_aim", nop)
    monkeypatch.setattr(b, "_settle", settle)
    return b


def mouse(b: ManagedChrome) -> list[dict[str, Any]]:
    return b.cdp.of("Input.dispatchMouseEvent")  # type: ignore[union-attr]


async def test_click_modifiers_and_triple_click(chrome: ManagedChrome) -> None:
    await chrome.invoke("click", {"tab": "vc1", "x": 10, "y": 20, "clicks": 3, "modifiers": ["shift", "cmd"]})
    pressed = [p for p in mouse(chrome) if p["type"] == "mousePressed"]
    assert [p["clickCount"] for p in pressed] == [1, 2, 3]
    assert all(p["modifiers"] == 8 | 4 for p in mouse(chrome))
    chrome.cdp.calls.clear()  # type: ignore[union-attr]
    await chrome.invoke("click", {"tab": "vc1", "x": 1, "y": 2, "double": True})
    assert len([p for p in mouse(chrome) if p["type"] == "mousePressed"]) == 2 and mouse(chrome)[0]["modifiers"] == 0
    with pytest.raises(ToolError) as e:        # a bad modifier must not click
        await chrome.invoke("click", {"tab": "vc1", "x": 1, "y": 2, "modifiers": ["hyper"]})
    assert "unknown modifier" in e.value.message
    assert not [p for p in mouse(chrome) if p["type"] == "mousePressed"][2:]


async def test_press_sequences_and_repeat(chrome: ManagedChrome) -> None:
    r = await chrome.invoke("press", {"tab": "vc1", "key": "Meta+a Backspace", "repeat": 2})
    assert r["pressed"] is True and r["repeat"] == 2
    keys = [p for p in chrome.cdp.of("Input.dispatchKeyEvent") if p["type"] != "keyUp"]  # type: ignore[union-attr]
    assert [k["key"] for k in keys] == ["a", "Backspace", "a", "Backspace"]
    assert keys[0]["commands"] == ["selectAll"]
    with pytest.raises(ToolError):
        await chrome.invoke("press", {"tab": "vc1", "key": "Enter Hyper+q"})
    assert len(chrome.cdp.of("Input.dispatchKeyEvent")) == 8  # type: ignore[union-attr]  # nothing more was pressed


async def test_scroll_at_a_point_is_a_real_wheel(chrome: ManagedChrome) -> None:
    chrome.agent_calls.answers["scroll"] = {"scroll_y": 200}  # type: ignore[attr-defined]
    r = await chrome.invoke("scroll", {"tab": "vc1", "x": 300, "y": 200, "direction": "down", "amount": 2})
    assert r["wheel"] is True and r["scroll_y"] == 200
    wheel = [p for p in mouse(chrome) if p["type"] == "mouseWheel"]
    assert wheel == [{"type": "mouseWheel", "x": 300, "y": 200, "deltaX": 0.0, "deltaY": 200.0}]
    await chrome.invoke("scroll", {"tab": "vc1", "x": 5, "y": 5, "direction": "left"})   # default 3 ticks
    assert [p for p in mouse(chrome) if p["type"] == "mouseWheel"][1]["deltaX"] == -300.0
    # no point: the page agent scrolls (amount is passed along)
    await chrome.invoke("scroll", {"tab": "vc1", "direction": "down", "amount": 4})
    assert chrome.agent_calls.calls[-1] == ("scroll", {"direction": "down", "amount": 4})  # type: ignore[attr-defined]


async def test_screenshot_zoom_and_scale(chrome: ManagedChrome) -> None:
    r = await chrome.invoke("screenshot", {"tab": "vc1", "clip": {"x": 0, "y": 0, "width": 300, "height": 150}})
    p = chrome.cdp.of("Page.captureScreenshot")[-1]  # type: ignore[union-attr]
    assert p["clip"]["scale"] == 3.0 and r["scale"] == 3.0 and r["width"] == 900          # zoom: enlarged, at most 3x
    r = await chrome.invoke("screenshot", {"tab": "vc1", "scale": 0.5})
    p = chrome.cdp.of("Page.captureScreenshot")[-1]  # type: ignore[union-attr]
    assert p["clip"] == {"x": 0, "y": 0, "width": 1200, "height": 800, "scale": 0.5} and r["width"] == 600 and r["scale"] == 0.5
    r = await chrome.invoke("screenshot", {"tab": "vc1"})
    assert "scale" not in r and r["width"] == 1200                                          # unchanged default


async def test_evaluate_top_level_await_and_return_bodies(chrome: ManagedChrome) -> None:
    ev = lambda: chrome.cdp.of("Runtime.evaluate")[-1]  # type: ignore[union-attr]  # noqa: E731
    await chrome.invoke("evaluate", {"tab": "vc1", "expression": "const r = await fetch('/x'); r.status"})
    assert ev()["replMode"] is True and ev()["expression"].startswith("const r")
    await chrome.invoke("evaluate", {"tab": "vc1", "expression": "const r = await fetch('/x');\nreturn r.status"})
    assert "replMode" not in ev() and ev()["expression"].startswith("(async()=>{")
    await chrome.invoke("evaluate", {"tab": "vc1", "expression": "document.title"})
    assert "replMode" not in ev() and ev()["expression"] == "document.title"


async def test_console_and_network_patterns(chrome: ManagedChrome) -> None:
    t = chrome.tabs["vc1"]
    t.console += [{"id": 1, "level": "log", "text": "loaded ok"}, {"id": 2, "level": "error", "text": "request failed 500"}, {"id": 3, "level": "warn", "text": "deprecated API"}]
    t.cseq = 3
    r = await chrome.invoke("console", {"tab": "vc1", "pattern": "FAIL|deprec"})
    assert [e["text"] for e in r["entries"]] == ["request failed 500", "deprecated API"]
    t.net = {"1": {"url": "https://x.test/api/items?id=3", "status": 200, "method": "GET", "type": "Fetch", "seq": 1},
             "2": {"url": "https://x.test/img.png", "status": 200, "method": "GET", "type": "Image", "seq": 2}}
    t.nseq = 2
    r = await chrome.invoke("network", {"tab": "vc1", "url_pattern": r"/api/\w+\?id=\d"})
    assert [x["url"] for x in r["requests"]] == ["https://x.test/api/items?id=3"]
    with pytest.raises(ToolError) as e:
        await chrome.invoke("console", {"tab": "vc1", "pattern": "("})
    assert "regular expression" in e.value.message


async def test_form_input_find_and_snapshot_args_reach_the_page_agent(chrome: ManagedChrome) -> None:
    ag = chrome.agent_calls  # type: ignore[attr-defined]
    await chrome.invoke("form_input", {"tab": "vc1", "ref": "e3", "value": ["a", "b"]})
    assert ag.calls[-1] == ("form_input", {"ref": "e3", "value": ["a", "b"]})
    with pytest.raises(ToolError):
        await chrome.invoke("form_input", {"tab": "vc1", "ref": "e3"})
    with pytest.raises(ToolError):
        await chrome.invoke("form_input", {"tab": "vc1", "value": "x"})
    await chrome.invoke("find", {"tab": "vc1", "query": "search box", "limit": 3})
    assert ag.calls[-1] == ("find", {"query": "search box", "limit": 3})
    await chrome.invoke("snapshot", {"tab": "vc1", "filter": "interactive", "depth": 2})
    assert ag.calls[-1][1] == {"max_chars": 20000, "filter": "interactive", "depth": 2}
    await chrome.invoke("text", {"tab": "vc1", "main": True})
    assert ag.calls[-1][1] == {"max_chars": 40000, "main": True}


async def test_upload_by_coordinates_goes_through_the_page_agent(chrome: ManagedChrome) -> None:
    f = {"name": "a.png", "mime": "image/png", "data_b64": base64.b64encode(b"png").decode()}
    await chrome.invoke("upload", {"tab": "vc1", "x": 40, "y": 50, "files": [f]})
    fns = [c[0] for c in chrome.agent_calls.calls]  # type: ignore[attr-defined]
    assert fns == ["put_file", "upload"]
    up = chrome.agent_calls.calls[-1][1]  # type: ignore[attr-defined]
    assert up["x"] == 40 and up["y"] == 50 and up["files"][0]["name"] == "a.png"


async def test_window_resize_by_tab(chrome: ManagedChrome) -> None:
    async def tabs_of(win: str) -> list[Tab]:
        return list(chrome.tabs.values())
    chrome._window_tabs = tabs_of  # type: ignore[method-assign]
    r = await chrome.invoke("window", {"action": "resize", "tab": "vc1", "width": 900, "height": 650})
    assert r["window"] == "7" and r["bounds"]["width"] == 900
    setb = chrome.cdp.of("Browser.setWindowBounds")[-1]  # type: ignore[union-attr]
    assert setb == {"windowId": 7, "bounds": {"width": 900, "height": 650}}


async def test_record_frames_mark_clicks_and_keep_first_and_last(chrome: ManagedChrome) -> None:
    r = await chrome.invoke("record", {"tab": "vc1", "action": "start", "max_frames": 3, "width": 480})
    assert r["recording"] is True and r["frames"] == 1
    await chrome.invoke("click", {"tab": "vc1", "x": 110, "y": 220})
    await chrome.invoke("scroll", {"tab": "vc1", "direction": "down"})
    await chrome.invoke("scroll", {"tab": "vc1", "direction": "down"})
    assert (await chrome.invoke("record", {"tab": "vc1", "action": "status"}))["frames"] == 3     # full: the middle ones dropped
    f0 = await chrome.invoke("record", {"tab": "vc1", "action": "frame", "index": 0})
    f2 = await chrome.invoke("record", {"tab": "vc1", "action": "frame", "index": 2})
    assert f0["tool"] == "start" and f2["tool"] == "scroll" and f0["vw"] == 1200 and f0["width"] == 480
    assert f0["data"] == JPEG
    cap = chrome.cdp.of("Page.captureScreenshot")[0]  # type: ignore[union-attr]
    assert cap["clip"]["scale"] == 0.4 and cap["quality"] == 50
    assert (await chrome.invoke("record", {"tab": "vc1", "action": "stop"})) == {"recording": False, "frames": 3}
    await chrome.invoke("scroll", {"tab": "vc1", "direction": "up"})          # stopped: no more frames
    assert (await chrome.invoke("record", {"tab": "vc1", "action": "status"}))["frames"] == 3
    with pytest.raises(ToolError):
        await chrome.invoke("record", {"tab": "vc1", "action": "frame", "index": 9})
    assert await chrome.invoke("record", {"tab": "vc1", "action": "clear"}) == {"cleared": True}


async def test_a_click_is_marked_in_its_frame(chrome: ManagedChrome) -> None:
    await chrome.invoke("record", {"tab": "vc1", "action": "start"})
    await chrome.invoke("click", {"tab": "vc1", "x": 110.4, "y": 220.6})
    f = await chrome.invoke("record", {"tab": "vc1", "action": "frame", "index": 1})
    assert f["tool"] == "click" and f["click"] == {"x": 110, "y": 221}


def test_helpers() -> None:
    assert cc.mod_mask("ctrl+alt") == 2 | 1 and cc.mod_mask(None) == 0
    assert cc.key_sequence("Meta+a Backspace") == ["Meta+a", "Backspace"] and cc.key_sequence(" ") == [" "]
    assert cc.script_plan("document.title") == ("document.title", False)
    assert cc.script_plan("await x") == ("await x", True)
    assert cc.script_plan("a;\nreturn 1")[1] is False


async def test_console_and_network_filters_match_the_extension(chrome: ManagedChrome) -> None:
    t = chrome.tabs["vc1"]
    t.console += [{"id": i, "level": lv, "text": tx} for i, (lv, tx) in enumerate(
        [("log", "a"), ("error", "b"), ("warn", "c"), ("exception", "d")], 1)]
    t.cseq = 4
    assert [e["id"] for e in (await chrome.invoke("console", {"tab": "vc1", "level": "error"}))["entries"]] == [2, 4]   # error includes exceptions
    assert [e["id"] for e in (await chrome.invoke("console", {"tab": "vc1", "level": "warn,log"}))["entries"]] == [1, 3]
    r = await chrome.invoke("console", {"tab": "vc1", "since": 2, "limit": 1})
    assert [e["id"] for e in r["entries"]] == [4] and r["total"] == 2 and r["last_id"] == 4 and r["truncated"] is True
    t.net = {"1": {"url": "https://x/a", "status": 404, "method": "GET", "type": "Fetch", "seq": 1},
             "2": {"url": "https://x/b", "status": 201, "method": "POST", "type": "XHR", "seq": 2},
             "3": {"url": "https://x/c", "status": 500, "method": "GET", "type": "Fetch", "seq": 3}}
    t.nseq = 3
    assert [x["url"] for x in (await chrome.invoke("network", {"tab": "vc1", "status": "4xx"}))["requests"]] == ["https://x/a"]
    assert [x["url"] for x in (await chrome.invoke("network", {"tab": "vc1", "method": "post"}))["requests"]] == ["https://x/b"]
    assert [x["url"] for x in (await chrome.invoke("network", {"tab": "vc1", "type": "fetch", "since": 1}))["requests"]] == ["https://x/c"]
    assert (await chrome.invoke("network", {"tab": "vc1", "limit": 1}))["truncated"] is True
    assert await chrome.invoke("network", {"tab": "vc1", "clear": True}) == {"cleared": True} and not t.net


async def test_wait_network_idle(chrome: ManagedChrome, monkeypatch) -> None:
    import time as _t
    t = chrome.tabs["vc1"]
    t.net = {"1": {"url": "https://x/slow", "seq": 1, "done": False}}
    t.net_at = _t.monotonic()
    r = await chrome.invoke("wait", {"tab": "vc1", "network_idle": True, "timeout_ms": 300})
    assert r["found"] is False and r["inflight"] == 1                     # a request is still in flight
    t.net["1"]["done"] = True
    t.net_at = _t.monotonic() - 1
    r = await chrome.invoke("wait", {"tab": "vc1", "network_idle": True, "timeout_ms": 2000})
    assert r["found"] is True and r["inflight"] == 0


async def test_drag_is_trusted_and_html5_when_the_page_starts_one(chrome: ManagedChrome) -> None:
    ag = chrome.agent_calls  # type: ignore[attr-defined]
    ag.answers["resolve"] = {"x": 10, "y": 20, "name": "Card", "secret": ""}
    r = await chrome.invoke("drag", {"tab": "vc1", "from": {"ref": "e1"}, "to": {"x": 110, "y": 20}, "steps": 4})
    assert r == {"dragged": True, "mode": "pointer", "from": {"x": 10, "y": 20}, "to": {"x": 110, "y": 20}}
    moves = [p for p in mouse(chrome) if p["type"] == "mouseMoved"]
    assert [p["x"] for p in moves] == [10, 35, 60, 85, 110] and all(p["buttons"] == 1 for p in moves[1:])
    assert [p["type"] for p in mouse(chrome)][1] == "mousePressed" and mouse(chrome)[-1]["type"] == "mouseReleased"
    sent = [m for m, _ in chrome.cdp.calls]  # type: ignore[union-attr]
    assert "Input.dispatchDragEvent" not in sent and chrome.cdp.of("Input.setInterceptDrags") == [{"enabled": True}, {"enabled": False}]  # type: ignore[union-attr]
    # the page started an HTML5 drag: the real drag events follow
    orig = chrome.cdp.send  # type: ignore[union-attr]

    async def send(method, params=None, session=None, timeout=None):
        if method == "Input.dispatchMouseEvent" and params and params.get("type") == "mouseMoved" and params.get("buttons") == 1:
            chrome.tabs["vc1"].drag_data = {"items": [{"mimeType": "text/plain", "data": "x"}]}
        return await orig(method, params, session, timeout)
    chrome.cdp.send = send  # type: ignore[union-attr,method-assign]
    r = await chrome.invoke("drag", {"tab": "vc1", "from": {"x": 1, "y": 2}, "dx": 50})
    assert r["mode"] == "html5" and r["to"] == {"x": 51, "y": 2}
    assert [p["type"] for p in chrome.cdp.of("Input.dispatchDragEvent")] == ["dragEnter", "dragOver", "drop"]  # type: ignore[union-attr]
    with pytest.raises(ToolError):
        await chrome.invoke("drag", {"tab": "vc1", "from": {"x": 1, "y": 2}})


# ------------------------------------------------------------------ tab groups (metadata: the DevTools protocol has no tab strip)
@pytest.fixture
def grouped(chrome):
    """Three tabs: vc1 (the window's own), vc2 and vc3 (opened by Vixi); Target.getTargets lists them."""
    for n in (2, 3):
        t = Tab(f"vc{n}", f"T{n}")
        t.session = f"S{n}"
        t.opened = True
        chrome.tabs[t.id] = t
        chrome.by_target[t.target_id] = t
    orig = chrome.cdp.send

    async def send(method, params=None, session=None, timeout=None):
        if method == "Target.getTargets":
            return {"targetInfos": [{"targetId": f"T{n}", "type": "page", "url": f"https://x/{n}", "title": f"t{n}"} for n in (1, 2, 3)]}
        return await orig(method, params, session, timeout)
    chrome.cdp.send = send
    return chrome


async def test_tabs_report_the_vixi_group_for_tabs_vixi_opened(grouped):
    r = await grouped.invoke("tabs", {})
    rows = {t["tab"]: t["group"] for t in r["tabs"]}
    assert rows == {"vc1": None, "vc2": "Vixi", "vc3": "Vixi"}
    assert r["groups"] == [{"name": "Vixi", "color": "red", "tabs": ["vc2", "vc3"]}]


async def test_group_and_ungroup_use_the_extensions_parameters_and_answer_shape(grouped):
    r = await grouped.invoke("tab_action", {"tab": "vc2", "action": "group", "title": "Research", "color": "blue", "tabs": ["vc1"]})
    assert r["group"] == "Research" and r["tabs"] == ["vc2", "vc1"] and r["color"] == "blue" and r["emulated"] is True
    t = await grouped.invoke("tabs", {})
    g = {x["name"]: x for x in t["groups"]}
    assert g["Research"] == {"name": "Research", "color": "blue", "tabs": ["vc1", "vc2"]} and g["Vixi"]["tabs"] == ["vc3"]
    assert {x["tab"]: x["group"] for x in t["tabs"]}["vc1"] == "Research"
    u = await grouped.invoke("tab_action", {"tab": "vc3", "action": "ungroup"})
    assert u["group"] is None and {x["tab"]: x["group"] for x in (await grouped.invoke("tabs", {}))["tabs"]}["vc3"] is None
    with pytest.raises(ToolError) as e:
        await grouped.invoke("tab_action", {"tab": "vc2", "action": "group", "tabs": ["vc99"]})
    assert e.value.code == "no_tab"
    with pytest.raises(ToolError) as e:
        await grouped.invoke("tab_action", {"tab": "vc2", "action": "pin"})
    assert e.value.code == "not_allowed" and "group" not in e.value.message


async def test_open_with_group_assigns_the_group(grouped, monkeypatch):
    async def send(method, params=None, session=None, timeout=None):
        if method == "Target.createTarget":
            return {"targetId": "T9"}
        return {}
    grouped.cdp.send = send

    async def attach(tab):
        return "S9"

    async def info(tab, s):
        return {"url": "about:blank", "title": ""}
    monkeypatch.setattr(grouped, "_attach", attach)
    monkeypatch.setattr(grouped, "_page_info", info)
    await grouped.invoke("open", {"group": "Shopping"})
    t = next(t for t in grouped.tabs.values() if t.target_id == "T9")
    assert t.opened and grouped._group_of(t) == "Shopping"
