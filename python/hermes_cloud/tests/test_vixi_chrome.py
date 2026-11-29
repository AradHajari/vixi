"""F11: the Vixi Chrome window (no extension) behind the user_browser_* tools.

Routing (no Chrome needed): hands.py picks the node for `browser` = omitted / "chrome" / "vixi-chrome" / "safari" when
the extension, Safari and the Vixi Chrome window are connected in different combinations.

End to end (needs a local Chrome, headless): the REAL path the model's tool takes. plugin client -> agent socket
(Agent.browser_tool: validate, default tab) -> HandsRouter -> tunnel -> fake edge -> the REAL hermes_node Dispatcher
with `browsers: ["vixi-chrome"]` -> ManagedChrome -> Chrome over CDP, on a local test page.
"""
from __future__ import annotations

import asyncio
import http.server
import threading

import pytest

from hermes_cloud.hands import CAP_BROWSER, HandsError, HandsRouter, Node
from hermes_cloud.hermes_plugin import client as plugin_client

from test_hands import DEV, EdgeRelay, short_dir, stack  # noqa: F401  (fixtures + the real node relay)

try:
    from hermes_node.tools.chrome_cdp import ManagedChrome, find_chrome
except Exception as exc:  # pragma: no cover
    pytest.skip(f"hermes_node chrome_cdp not importable: {exc}", allow_module_level=True)

needs_chrome = pytest.mark.skipif(find_chrome() is None, reason="no Chrome installed")
NOW = 1000.0


async def _nop(frame):
    return None


def router(tmp_path, *nodes: Node) -> HandsRouter:
    r = HandsRouter(_nop, state_path=tmp_path / "nodes.json", clock=lambda: NOW)
    for n in nodes:
        r.nodes[n.device_id] = n
    return r


def ext(online: bool = True) -> Node:   # the Chrome extension (pairs with os "chrome")
    return Node(device_id="d_ext", node_id="n-ext", name="Chrome", os="chrome", caps=["browser", "browser.chrome"],
                last_seen=NOW if online else 0.0)


def vixi(online: bool = True, safari: bool = False) -> Node:   # a computer whose node has the Vixi Chrome window on
    caps = ["terminal", "file.read", "browser"] + (["browser.safari"] if safari else []) + ["browser.vixi-chrome"]
    return Node(device_id="d_mac", node_id="n-mac", name="Alex's Mac", os="macos", caps=caps,
                last_seen=NOW if online else 0.0)


def test_vixi_chrome_alone_answers_to_chrome_and_to_no_name(tmp_path):
    r = router(tmp_path, vixi())
    for ref in (None, "chrome", "vixi-chrome", "browser"):
        assert r.resolve(ref, CAP_BROWSER).device_id == "d_mac", ref      # was no_browser / browser_not_found
    assert r.nodes["d_mac"].browser_kinds() == {"vixi-chrome", "chrome"}
    assert r.nodes["d_mac"].public(NOW)["browser"]["kind"] == "chrome"


def test_the_extension_wins_when_both_are_online(tmp_path):
    r = router(tmp_path, ext(), vixi())
    assert r.resolve(None, CAP_BROWSER).device_id == "d_ext"            # was browser_required
    assert r.resolve("chrome", CAP_BROWSER).device_id == "d_ext"
    assert r.resolve("vixi-chrome", CAP_BROWSER).device_id == "d_mac"   # asked for by name
    r.nodes["d_ext"].last_seen = 0.0                                    # extension offline: the Vixi window steps in
    assert r.resolve("chrome", CAP_BROWSER).device_id == "d_mac"


def test_safari_and_vixi_chrome_on_one_mac(tmp_path):
    r = router(tmp_path, ext(), vixi(safari=True))
    assert r.resolve("safari", CAP_BROWSER).device_id == "d_mac"
    assert r.resolve("chrome", CAP_BROWSER).device_id == "d_ext"
    assert r.resolve("vixi-chrome", CAP_BROWSER).device_id == "d_mac"
    with pytest.raises(HandsError) as e:                                 # the Mac is not a fallback-only node
        r.resolve(None, CAP_BROWSER)
    assert e.value.code == "browser_required"


def test_offline_vixi_chrome_says_what_to_do(tmp_path):
    r = router(tmp_path, vixi(online=False))
    n = r.resolve("chrome", CAP_BROWSER)
    err = r.browser_offline_error(n, NOW)
    assert err.code == "browser_offline" and "Vixi Chrome window" in str(err) and "extension" not in str(err)


async def test_hands_tells_a_two_browser_node_which_one(tmp_path):
    sent: list[dict] = []

    async def send(frame):
        sent.append(frame)
    r = HandsRouter(send, state_path=tmp_path / "nodes.json", clock=lambda: NOW)
    r.nodes["d_mac"] = vixi(safari=True)
    for ref, want in (("chrome", "chrome"), ("vixi-chrome", "vixi-chrome"), ("safari", "safari")):
        sent.clear()
        task = asyncio.create_task(r.invoke(ref, "browser.tabs", {}, timeout_s=1, cap=CAP_BROWSER, grace_s=0.1))
        await asyncio.sleep(0.05)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        inv = next(f["frame"] for f in sent if f.get("frame", {}).get("method") == "tool.invoke")
        assert inv["params"]["args"]["browser"] == want


class _Site(http.server.BaseHTTPRequestHandler):
    PAGES = {
        "/": b"<title>Shop</title><h1>Vixi test shop</h1><input id=q aria-label=Search><button id=go "
             b"onclick=\"document.getElementById('out').textContent='searched:'+document.getElementById('q').value\">"
             b"Search</button><p id=out></p><a href=/item>Blue mug</a>",
        "/item": b"<title>Blue mug</title><h1>Blue mug</h1><p>Price: 14.50 EUR</p>",
    }

    def do_GET(self):  # noqa: N802
        body = self.PAGES.get(self.path.split("?")[0])
        self.send_response(200 if body else 404)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body or b"not found")

    def log_message(self, *a):
        pass


@pytest.fixture
def site():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Site)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


@needs_chrome
async def test_user_browser_tools_reach_the_vixi_chrome_window_end_to_end(stack, site, short_dir):
    agent, relay, ws, home = stack
    relay.dispatcher.cfg.browsers = ["vixi-chrome"]
    chrome = relay.dispatcher._vixi_chrome = ManagedChrome(short_dir / "vc-profile", headless=True)
    try:
        await relay.register()
        n = agent.hands.nodes[DEV]
        assert "browser.vixi-chrome" in n.caps and n.browser_kinds() == {"vixi-chrome", "chrome"}

        def call(tool: str, **body):
            return asyncio.to_thread(plugin_client.browser_action, tool, body)

        r = await call("open", url=site + "/", browser="chrome")
        assert r["ok"] is True, r
        tab = r["result"]["tab"]
        assert tab.startswith("vc") and r["result"]["title"] == "Shop"
        tabs = await call("tabs")
        assert tabs["ok"] and any(t["tab"] == tab and t["active"] for t in tabs["result"]["tabs"])
        snap = await call("snapshot")                        # no tab: the agent picks the active tab itself
        assert snap["ok"] and "Blue mug" in snap["result"]["snapshot"], snap
        assert (await call("type", tab=tab, selector="#q", text="mug"))["ok"]
        clicked = await call("click", tab=tab, selector="#go")
        assert clicked["ok"], clicked
        txt = await call("text", tab=tab)
        assert "searched:mug" in txt["result"]["text"], txt
        nav = await call("click", tab=tab, selector="a")
        assert nav["ok"], nav
        txt = await call("text", tab=tab, browser="vixi-chrome")
        assert "14.50 EUR" in txt["result"]["text"]
        shot = await call("screenshot", tab=tab)
        assert shot["ok"] is True, {k: v for k, v in shot.items() if k != "result"}
        bad = await call("text", tab="vc999")
        assert bad["ok"] is False and bad["result"]["error"]["code"] == "no_tab"
        none = await call("snapshot", browser="safari")      # Safari is not on here
        assert none["ok"] is False and none["error"]["code"] == "no_browser"
    finally:
        await chrome.close()
