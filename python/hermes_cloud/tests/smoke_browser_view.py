"""Manual smoke test against a REAL Chromium (not collected by pytest: no test_ prefix).

    python tests/smoke_browser_view.py /path/to/chrome

Launches headless Chrome, plays "the agent" through a second CDP client (clicks a button) and checks that the viewer
discovers the browser through /proc, sees the tab, streams frames, reports the agent's pointer, marks the tab busy,
then lets the "user" click through the viewer once the agent is quiet."""
from __future__ import annotations

import asyncio
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import websockets

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from hermes_cloud.browser_view import BrowserViewer  # noqa: E402

PAGE = ("data:text/html,<title>Smoke</title><body style='margin:0'><button id=b style='position:fixed;left:100px;"
        "top:80px;width:200px;height:60px' onclick='window.n=(window.n||0)+1;document.title=\"n=\"+window.n'>go</button>")


async def agent_cdp(port: int):
    import httpx
    ws_url = httpx.get(f"http://127.0.0.1:{port}/json/version").json()["webSocketDebuggerUrl"]
    ws = await websockets.connect(ws_url, max_size=None)
    n = 0

    async def call(method, params=None, session=None):
        nonlocal n
        n += 1
        await ws.send(json.dumps({"id": n, "method": method, "params": params or {}, **({"sessionId": session} if session else {})}))
        while True:
            m = json.loads(await ws.recv())
            if m.get("id") == n:
                return m.get("result", m.get("error"))
    return call


async def main(chrome: str) -> None:
    prof = tempfile.mkdtemp()
    proc = subprocess.Popen([chrome, "--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0",
                             f"--user-data-dir={prof}", "--window-size=800,600", PAGE], stderr=subprocess.DEVNULL)
    try:
        for _ in range(600):
            if (Path(prof) / "DevToolsActivePort").exists():
                break
            await asyncio.sleep(0.1)
        port = int((Path(prof) / "DevToolsActivePort").read_text().splitlines()[0])
        v = BrowserViewer(discover_interval_s=0.3)
        view = await v.view()
        assert view["state"] == "ready" and view["tabs"], view
        tab = view["tabs"][0]
        print("tab:", tab["title"], tab["id"])

        gen = v.stream([tab["id"]])
        frames = 0
        pointer_seen = None

        async def watch():
            nonlocal frames, pointer_seen
            async for chunk in gen:
                text = chunk.decode()
                if text.startswith("event: frame"):
                    frames += 1
                elif text.startswith("event: view"):
                    d = json.loads(text.split("data: ", 1)[1])
                    if d["pointerEvents"]:
                        pointer_seen = d["pointerEvents"][-1]
        watcher = asyncio.ensure_future(watch())
        for _ in range(60):
            if frames:
                break
            await asyncio.sleep(0.1)
        assert frames >= 1, "no frames"
        print("frames so far:", frames)

        # The agent clicks the button through its own CDP session.
        call = await agent_cdp(port)
        sid = (await call("Target.attachToTarget", {"targetId": tab["id"], "flatten": True}))["sessionId"]
        for t in ("mouseMoved", "mousePressed", "mouseReleased"):
            await call("Input.dispatchMouseEvent", {"type": t, "x": 200, "y": 110, "button": "left", "clickCount": 1}, sid)
        await asyncio.sleep(0.6)
        assert pointer_seen and pointer_seen["source"] == "agent", pointer_seen
        print("agent pointer:", {k: pointer_seen[k] for k in ("x", "y", "w", "h", "source")})
        assert (await v.view())["tabs"][0]["busy"] is True
        try:
            await v.send_input({"tab": tab["id"], "type": "click", "x": 200, "y": 110})
            raise SystemExit("user input should be refused while the agent is busy")
        except Exception as e:  # noqa: BLE001
            assert getattr(e, "code", "") == "agent_busy", e
        print("busy lock: ok")

        await asyncio.sleep(3.3)
        view = await v.view()
        assert view["tabs"][0]["busy"] is False
        await v.send_input({"tab": tab["id"], "type": "click", "x": 100, "y": 55, "w": 400, "h": 300})  # half-scale
        await asyncio.sleep(0.5)
        t = v.tabs[tab["id"]]
        n = (await t.conn.call("Runtime.evaluate", {"expression": "window.n"}, session=t.session))["result"].get("value")
        title = f"n={n}"
        assert n == 2, (n, (await v.view())["tabs"][0]["title"])
        print("user click through the viewer: ok (", title, ")")
        watcher.cancel()
        await asyncio.gather(watcher, return_exceptions=True)
        print("final tab title seen by the viewer:", (await v.view())["tabs"][0]["title"])
        await v.aclose()
        print("SMOKE OK")
    finally:
        proc.kill()


asyncio.run(main(sys.argv[1]))
