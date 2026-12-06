"""Managed Chrome over CDP (tools/chrome_cdp.py, F11). Key parsing always runs; the live tests need a local Chrome and
run it headless on a throwaway profile."""
from __future__ import annotations

import base64
import shutil
import urllib.parse

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.chrome_cdp import ManagedChrome, find_chrome, parse_key

needs_chrome = pytest.mark.skipif(find_chrome() is None, reason="no Chrome installed")


def test_parse_key() -> None:
    mods, p, cmds = parse_key("Enter")
    assert (mods, p["key"], p["text"], cmds) == (0, "Enter", "\r", [])
    mods, p, cmds = parse_key("Meta+a")
    assert mods == 4 and cmds == ["selectAll"] and "text" not in p
    assert parse_key("Shift+Tab")[0] == 8
    assert parse_key("x")[1]["code"] == "KeyX"
    with pytest.raises(ToolError):
        parse_key("Hyper+q")


def data_url(html: str) -> str:
    return "data:text/html;charset=utf-8," + urllib.parse.quote(html)


@pytest.fixture
async def chrome(tmp_path):
    b = ManagedChrome(tmp_path / "profile", headless=True)
    yield b
    await b.close()


@needs_chrome
async def test_open_snapshot_click_type(chrome: ManagedChrome) -> None:
    page = data_url("<title>T</title><input id=q placeholder=Name><button onclick=\"document.title='clicked:'+"
                    "document.getElementById('q').value+':'+event.isTrusted\">Go</button>")
    t = (await chrome.invoke("open", {"url": page}))["tab"]
    snap = (await chrome.invoke("snapshot", {"tab": t}))["snapshot"]
    assert "[ref=" in snap and "Go" in snap
    await chrome.invoke("type", {"tab": t, "selector": "#q", "text": "Maya"})
    r = await chrome.invoke("click", {"tab": t, "selector": "button"})
    assert r["title"] == "clicked:Maya:true"          # trusted CDP input, not synthetic events
    shot = await chrome.invoke("screenshot", {"tab": t})
    assert base64.b64decode(shot["data"])[:2] == b"\xff\xd8"
    tabs = (await chrome.invoke("tabs", {}))["tabs"]
    assert any(x["tab"] == t and x["hermes"] for x in tabs)


@needs_chrome
async def test_ai_cursor_appears_outside_the_body_and_never_blocks_the_click(chrome: ManagedChrome) -> None:
    page = data_url("<title>T</title><button onclick=\"document.title='clicked:'+event.isTrusted\">Sign in</button>")
    t = (await chrome.invoke("open", {"url": page}))["tab"]
    r = await chrome.invoke("click", {"tab": t, "selector": "button"})
    assert r["title"] == "clicked:true"                      # the cursor layer is click-through: the real click landed
    where = await chrome.invoke("evaluate", {"tab": t, "expression":
        "[!!document.querySelector('[data-vixi-overlay]'), !!document.body.querySelector('[data-vixi-overlay]'), "
        "document.documentElement.lastElementChild === document.querySelector('[data-vixi-overlay]')]"})
    assert where["value"][0] is True and where["value"][1] is False   # on <html>, outside <body>: snapshots never see it
    snap = (await chrome.invoke("snapshot", {"tab": t}))["snapshot"]
    assert "Sign in" in snap and "Clicking" not in snap


@needs_chrome
async def test_agent_lives_in_isolated_world(chrome: ManagedChrome) -> None:
    t = (await chrome.invoke("open", {"url": data_url("<p>hi</p>")}))["tab"]
    await chrome.invoke("snapshot", {"tab": t})
    seen = await chrome.invoke("evaluate", {"tab": t, "expression": "typeof window.__hermesAgent"})
    assert seen["value"] == "undefined"               # page scripts cannot see or tamper with the agent


@needs_chrome
async def test_dialog_does_not_hang(chrome: ManagedChrome) -> None:
    t = (await chrome.invoke("open", {"url": data_url(
        "<button onclick=\"document.title=confirm('sure?')?'yes':'no'\">Del</button>")}))["tab"]
    r = await chrome.invoke("click", {"tab": t, "selector": "button"}, 10)
    assert r["dialog"]["type"] == "confirm"
    with pytest.raises(ToolError) as e:
        await chrome.invoke("snapshot", {"tab": t})
    assert e.value.code == "dialog_open"
    await chrome.invoke("dialog", {"tab": t, "action": "accept"})
    assert (await chrome.invoke("evaluate", {"tab": t, "expression": "document.title"}))["value"] == "yes"


@needs_chrome
async def test_profile_persists_cookies(tmp_path) -> None:
    prof = tmp_path / "p"
    b = ManagedChrome(prof, headless=True)
    try:
        t = (await b.invoke("open", {"url": "https://example.com"}))["tab"]
        await b.invoke("evaluate", {"tab": t, "expression": "document.cookie='vixi_f11=1; max-age=3600; path=/'"})
    finally:
        await b.close()
    b = ManagedChrome(prof, headless=True)
    try:
        t = (await b.invoke("open", {"url": "https://example.com"}))["tab"]
        v = await b.invoke("evaluate", {"tab": t, "expression": "document.cookie"})
        assert "vixi_f11=1" in v["value"]
    finally:
        await b.close()
        shutil.rmtree(prof, ignore_errors=True)


@needs_chrome
async def test_hnp_dispatcher_routes_browser_tools(tmp_path, cfg) -> None:
    """The node's real HNP Dispatcher serves `tool.invoke browser.*` from ManagedChrome through its existing browser
    slot (the one Safari uses), so the instance's user_browser_* tools reach it unchanged."""
    from hermes_node.hnp import Dispatcher
    cfg.browsers = ["safari"]
    b = ManagedChrome(tmp_path / "p", headless=True)
    d = Dispatcher(cfg, notify=None, safari=b)  # type: ignore[arg-type]
    try:
        r = await d.invoke({"call_id": "c1", "tool": "browser.open", "args": {"url": data_url("<title>HNP</title><a href=#x>x</a>")},
                            "timeout_s": 30})
        assert r["ok"] is True and r["result"]["title"] == "HNP"
        r = await d.invoke({"call_id": "c2", "tool": "browser.snapshot", "args": {"tab": r["result"]["tab"]}, "timeout_s": 30})
        assert r["ok"] is True and "[ref=" in r["result"]["snapshot"]
        r = await d.invoke({"call_id": "c3", "tool": "browser.snapshot", "args": {"tab": "999"}, "timeout_s": 30})
        assert r["ok"] is False and r["result"]["error"]["code"] == "no_tab"
    finally:
        await b.close()


@needs_chrome
async def test_vixi_chrome_cap_and_route(tmp_path, cfg) -> None:
    """After docs/benchmarks/phase2/f11-browser-hnp.patch: `browsers: ["vixi-chrome"]` advertises browser.vixi-chrome and
    routes browser.* to the managed Chrome (skipped until the patch is merged)."""
    from hermes_node.hnp import Dispatcher
    if not hasattr(Dispatcher, "vixi_chrome_on"):
        pytest.skip("hnp integration patch not applied")
    cfg.browsers = ["vixi-chrome"]
    d = Dispatcher(cfg, notify=None)  # type: ignore[arg-type]
    d._vixi_chrome = ManagedChrome(tmp_path / "p", headless=True)
    try:
        assert d.caps()[-2:] == ["browser", "browser.vixi-chrome"]
        r = await d.invoke({"call_id": "c1", "tool": "browser.open", "args": {"url": data_url("<title>V</title>")}, "timeout_s": 30})
        assert r["ok"] is True and r["result"]["title"] == "V"
    finally:
        await d._vixi_chrome.close()


@needs_chrome
async def test_downloads_window_and_tab_actions(tmp_path) -> None:
    """The tools the first prototype lacked: downloads (to the chosen folder), window state / resize / close, and
    tab_action duplicate; pin / mute / group say plainly that only the extension can do them."""
    b = ManagedChrome(tmp_path / "p", headless=True, download_dir=tmp_path / "dl")
    try:
        page = data_url("<a id=d download='note.txt' href='data:text/plain,hello%20vixi'>get</a>")
        t = (await b.invoke("open", {"url": page}))["tab"]
        assert t.startswith("vc")
        await b.invoke("click", {"tab": t, "selector": "#d"})
        dl = await b.invoke("downloads", {"tab": t, "wait_ms": 5000})
        [d] = dl["downloads"]
        assert d["state"] == "complete" and d["filename"] == "note.txt"
        assert (tmp_path / "dl" / "note.txt").read_text() == "hello vixi"
        tabs = await b.invoke("tabs", {})
        win = tabs["focused_window"]
        assert win and all(x["window"] == win for x in tabs["tabs"] if x["tab"] == t)
        r = await b.invoke("window", {"action": "resize", "window": win, "width": 900, "height": 700})
        assert (r["bounds"]["width"], r["bounds"]["height"]) == (900, 700)
        dup = await b.invoke("tab_action", {"tab": t, "action": "duplicate"})
        assert dup["tab"] != t and dup["duplicate_of"] == t
        with pytest.raises(ToolError) as e:
            await b.invoke("tab_action", {"tab": t, "action": "pin"})
        assert e.value.code == "not_allowed"
        nw = await b.invoke("window", {"action": "new", "url": "about:blank"})
        assert nw["window"] and nw["window"] != win
        assert (await b.invoke("window", {"action": "close", "window": nw["window"]}))["closed"] is True
    finally:
        await b.close()


@needs_chrome
async def test_hnp_routes_between_safari_and_vixi_chrome(tmp_path, cfg) -> None:
    """Both on: a Vixi Chrome tab id or the cloud's `browser` kind picks Chrome; everything else stays with Safari, and
    the routing key never reaches either backend."""
    from hermes_node.hnp import Dispatcher

    class FakeSafari:
        seen: list = []

        async def invoke(self, tool, args, timeout):
            self.seen.append((tool, dict(args)))
            return {"browser": "safari", "tabs": []}
    cfg.browsers = ["safari", "vixi-chrome"]
    safari = FakeSafari()
    d = Dispatcher(cfg, notify=None, safari=safari)  # type: ignore[arg-type]
    d._vixi_chrome = ManagedChrome(tmp_path / "p", headless=True)
    try:
        assert {"browser.safari", "browser.vixi-chrome"} <= set(d.caps())
        r = await d.invoke({"call_id": "c1", "tool": "browser.open", "args": {"url": data_url("<title>R</title>"), "browser": "chrome"},
                            "timeout_s": 30})
        assert r["ok"] and r["result"]["title"] == "R"
        r2 = await d.invoke({"call_id": "c2", "tool": "browser.text", "args": {"tab": r["result"]["tab"]}, "timeout_s": 30})
        assert r2["ok"] and safari.seen == []
        r3 = await d.invoke({"call_id": "c3", "tool": "browser.tabs", "args": {"browser": "safari"}, "timeout_s": 30})
        assert r3["ok"] and r3["result"]["browser"] == "safari" and safari.seen == [("tabs", {})]
    finally:
        await d._vixi_chrome.close()


@needs_chrome
async def test_upload_without_a_target_uses_the_only_file_input(chrome: ManagedChrome) -> None:
    """Haiku once called upload with no selector/ref and got CDP's bare "Invalid parameters"; now the page's only file input."""
    t = (await chrome.invoke("open", {"url": data_url("<input type=file id=f>")}))["tab"]
    data = base64.b64encode(b"cv").decode()
    r = await chrome.invoke("upload", {"tab": t, "files": [{"name": "cv.txt", "mime": "text/plain", "data_b64": data}]})
    assert r["uploaded"] == ["cv.txt"]
    v = await chrome.invoke("evaluate", {"tab": t, "expression": "document.getElementById('f').files[0].name"})
    assert v["value"] == "cv.txt"


@needs_chrome
async def test_live_screenshot_is_small_and_reports_the_viewport(chrome: ManagedChrome) -> None:
    t = (await chrome.invoke("open", {"url": data_url("<body style='background:#369'><h1>Live</h1>")}))["tab"]
    shot = await chrome.invoke("screenshot", {"tab": t, "live": True, "max_w": 400, "quality": 50, "max_b64": 270_000})
    assert len(shot["data"]) <= 270_000 and base64.b64decode(shot["data"])[:2] == b"\xff\xd8"
    assert shot["width"] <= 400 and shot["viewport"]["w"] >= shot["width"]       # picture px vs viewport CSS px
    assert abs(shot["height"] / shot["width"] - shot["viewport"]["h"] / shot["viewport"]["w"]) < 0.02


def test_error_page_texts_are_page_load_failed() -> None:
    from hermes_node.tools.chrome_cdp import _tool_error, load_failed
    e = _tool_error("Frame with ID 0 is showing error page")
    assert e.code == "page_load_failed" and "mistyped" in e.message
    assert _tool_error("chrome-error://chromewebdata/ blocked").code == "page_load_failed"
    assert _tool_error("some other failure").code == "invalid"
    assert load_failed("net::ERR_NAME_NOT_RESOLVED") and not load_failed("net::ERR_ABORTED") and not load_failed("")


# ---- docs/BROWSER-PARITY.md: the abilities against a real (headless, throwaway-profile) Chrome
LIVE_PAGE = ("<title>Live</title><button id=b>Mod</button><span id=m></span><p id=tri>Triple click selects this paragraph.</p>"
             "<textarea id=ta></textarea><div id=pane style='height:100px;overflow:auto;width:200px'><div style='height:1500px'>x</div></div>"
             "<div id=src draggable=true style='width:40px;height:40px;background:#c00'>drag</div><div id=dst style='width:80px;height:80px;background:#0c0'>drop</div>"
             "<select id=s multiple><option value=a>A<option value=b>B<option value=c>C</select><input id=q type=search aria-label=Search>"
             "<script>b.addEventListener('click',e=>{m.textContent=[e.metaKey&&'meta',e.shiftKey&&'shift',e.isTrusted&&'trusted'].filter(Boolean).join('+')});"
             "dst.addEventListener('dragover',e=>e.preventDefault());dst.addEventListener('drop',e=>{e.preventDefault();dst.textContent='dropped'});"
             "console.log('hello');console.error('boom')</script>")


@needs_chrome
async def test_live_abilities(chrome: ManagedChrome) -> None:
    t = (await chrome.invoke("open", {"url": data_url(LIVE_PAGE)}))["tab"]
    ev = lambda e: chrome.invoke("evaluate", {"tab": t, "expression": e})  # noqa: E731
    await chrome.invoke("click", {"tab": t, "selector": "#b", "modifiers": ["cmd", "shift"]})
    assert (await ev("m.textContent"))["value"] == "meta+shift+trusted"
    box = (await chrome.invoke("dom", {"tab": t, "selector": "#tri", "mode": "box"}))["rect"]
    await chrome.invoke("click", {"tab": t, "x": box["x"] + 10, "y": box["y"] + box["height"] / 2, "clicks": 3})
    assert (await ev("getSelection().toString().trim()"))["value"] == "Triple click selects this paragraph."
    await chrome.invoke("click", {"tab": t, "selector": "#ta"})
    await chrome.invoke("press", {"tab": t, "key": "a", "repeat": 4})
    assert (await ev("ta.value"))["value"] == "aaaa"
    await chrome.invoke("press", {"tab": t, "key": "Meta+a Backspace"})
    assert (await ev("ta.value"))["value"] == ""
    pane = (await chrome.invoke("dom", {"tab": t, "selector": "#pane", "mode": "box"}))["rect"]
    r = await chrome.invoke("scroll", {"tab": t, "x": pane["x"] + 20, "y": pane["y"] + 20, "direction": "down", "amount": 2})
    assert r["wheel"] is True and (await ev("pane.scrollTop"))["value"] == 200
    z = await chrome.invoke("screenshot", {"tab": t, "clip": {"x": 0, "y": 0, "width": 300, "height": 100}})
    assert z["scale"] == 3.0 and z["width"] == 900
    assert (await ev("const r = await Promise.resolve(41); r + 1"))["value"] == 42           # top-level await
    assert (await ev("const r = await Promise.resolve(2);\nreturn r * 3"))["value"] == 6
    src = (await chrome.invoke("dom", {"tab": t, "selector": "#src", "mode": "box"}))["rect"]
    dst = (await chrome.invoke("dom", {"tab": t, "selector": "#dst", "mode": "box"}))["rect"]
    d = await chrome.invoke("drag", {"tab": t, "from": {"selector": "#src"}, "to": {"selector": "#dst"}})
    assert d["dragged"] is True and (await ev("dst.textContent"))["value"] == "dropped" and d["mode"] == "html5"
    f = await chrome.invoke("form_input", {"tab": t, "selector": "#s", "value": ["a", "C"]})
    assert f["value"] == ["a", "c"] and (await ev("[...s.selectedOptions].map(o=>o.value).join()"))["value"] == "a,c"
    found = await chrome.invoke("find", {"tab": t, "query": "search box"})
    assert found["matches"][0]["role"] == "searchbox"
    c = await chrome.invoke("console", {"tab": t, "pattern": "^boo", "level": "error"})
    assert [e["text"] for e in c["entries"]] == ["boom"] or c["entries"] == []   # replayed only if attached before the load
    await chrome.invoke("record", {"tab": t, "action": "start", "width": 480})
    await chrome.invoke("click", {"tab": t, "selector": "#b"})
    fr = await chrome.invoke("record", {"tab": t, "action": "frame", "index": 1})
    assert fr["tool"] == "click" and fr["click"]["x"] > 0 and base64.b64decode(fr["data"])[:2] == b"\xff\xd8" and fr["width"] <= 480
    assert src and dst
