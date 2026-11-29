"""Screen lease (hands.py, docs/SWARM.md §5): one holder per device for computer_use and acting browser calls, FIFO
waiters, renew on each call, lapse after the idle window, release when a member finishes, screen_busy after the wait;
node_run and file tools never lease."""
from __future__ import annotations

import asyncio
import time

import pytest

from hermes_cloud.hands import CAP_BROWSER, CAP_COMPUTER, HandsError, HandsRouter, Node

DEV = "dev_mac"


def router(delay: float = 0.0):
    events: list[dict] = []
    sent: list[dict] = []
    r: HandsRouter

    async def send(frame):
        sent.append(frame)
        body = frame["frame"]
        if body.get("method") == "tool.invoke":
            async def answer():
                await asyncio.sleep(delay)
                r._on_response(DEV, {"id": body["id"], "result": {"ok": True, "result": body["params"]["tool"]}})
            asyncio.get_running_loop().create_task(answer())

    r = HandsRouter(send, on_screen=events.append)
    now = time.time()
    r.nodes[DEV] = Node(device_id=DEV, node_id="n1", name="Mac", os="macos",
                        caps=["terminal", "file.read", "computer_use", "browser", "browser.safari"], last_seen=now)
    r.screen_idle_s, r.screen_wait_s = 0.3, 2.0
    return r, events, sent


async def test_fifo_and_renew():
    r, events, _ = router()
    await r.acquire_screen(DEV, "child-a", "Build on the Mac")
    order: list[str] = []

    async def take(holder):
        await r.acquire_screen(DEV, holder, holder)
        order.append(holder)
        r._end_screen_call(DEV, holder)

    tb = asyncio.create_task(take("child-b"))
    await asyncio.sleep(0.02)
    tc = asyncio.create_task(take("child-c"))
    await asyncio.sleep(0.02)
    lease = await r.acquire_screen(DEV, "child-a")          # the holder renews at once, waiters keep waiting
    assert lease.active == 2 and order == []
    assert r.screen_info(DEV)["holder"] == "child-a" and r.screen_info(DEV)["holder_goal"] == "Build on the Mac"
    r._end_screen_call(DEV, "child-a")
    r._end_screen_call(DEV, "child-a")
    await asyncio.wait_for(asyncio.gather(tb, tc), 3)
    assert order == ["child-b", "child-c"]   # FIFO; c got it once b's lease lapsed
    holders = [e["holder"] for e in events]
    assert holders[0] == "child-a" and "child-b" in holders and holders.index("child-b") < holders.index("child-c")


async def test_idle_expiry_and_public_payload():
    r, events, _ = router()
    await r.acquire_screen(DEV, "child-a", "Testing login")
    r._end_screen_call(DEV, "child-a")
    node = next(n for n in r.list() if n["id"] == DEV)
    assert node["screen"]["holder"] == "child-a" and node["screen"]["since"]
    await asyncio.sleep(0.45)
    assert next(n for n in r.list() if n["id"] == DEV)["screen"] is None
    assert events[-1] == {"node": DEV, "holder": None, "holder_goal": None}


async def test_busy_after_the_wait():
    r, _, _ = router()
    r.screen_wait_s = 0.15
    await r.acquire_screen(DEV, "child-a", "Testing login")   # active call: never lapses while it runs
    with pytest.raises(HandsError) as e:
        await r.acquire_screen(DEV, "child-b")
    d = e.value.to_dict()
    assert d["error"]["code"] == "screen_busy" and d["holder_goal"] == "Testing login" and d["since"]
    assert "Testing login" in d["error"]["message"] and DEV not in r._screen_queues


async def test_release_hands_over_at_once():
    r, _, _ = router()
    await r.acquire_screen(DEV, "child-a")
    waiter = asyncio.create_task(r.acquire_screen(DEV, "child-b"))
    await asyncio.sleep(0.02)
    assert r.release_screen("child-a") == [DEV]
    lease = await asyncio.wait_for(waiter, 0.2)
    assert lease.holder == "child-b"
    assert r.release_screen("nobody") == []


async def test_invoke_leases_screen_tools_only():
    r, _, _ = router(delay=0.3)
    first = asyncio.create_task(r.invoke(DEV, "computer.click", {}, session_id="child-a", holder_goal="Click Save",
                                         cap="computer_use"))
    await asyncio.sleep(0.05)
    assert r.screen_info(DEV)["holder"] == "child-a"
    # node_run / files for another session run in parallel: no lease, no wait
    t0 = time.monotonic()
    res = await r.invoke(DEV, "terminal", {"command": "ls"}, session_id="child-b", cap=CAP_COMPUTER)
    assert res["ok"] and time.monotonic() - t0 < 0.45
    # a browser read does not lease; a browser act queues behind child-a
    await r.invoke(DEV, "browser.snapshot", {}, session_id="child-b", cap=CAP_BROWSER)
    act = asyncio.create_task(r.invoke(DEV, "browser.click", {}, session_id="child-b", cap=CAP_BROWSER))
    await asyncio.sleep(0.05)
    assert not act.done()
    assert (await first)["ok"]
    assert (await asyncio.wait_for(act, 2))["ok"]
    assert r.screen_info(DEV)["holder"] == "child-b"
    # no session (older plugin): no lease, as before
    assert HandsRouter.screen_tool("computer.click", "computer_use") and not HandsRouter.screen_tool("terminal", CAP_COMPUTER)
    assert not HandsRouter.screen_tool("browser.tabs", CAP_BROWSER) and HandsRouter.screen_tool("browser.type", CAP_BROWSER)


async def test_node_approval_names_the_root_chat_and_helper(monkeypatch):
    from hermes_cloud import hands
    r, _, _ = router(delay=0.3)
    r.nodes[DEV].caps.append("approval.remote")
    monkeypatch.setattr(hands, "root_session", lambda sid: "root-1" if sid == "child-a" else None)
    call = asyncio.create_task(r.invoke(DEV, "computer.click", {}, session_id="child-a", holder_goal="Click Save",
                                        cap="computer_use"))
    await asyncio.sleep(0.05)
    res, err = await r._on_approval_request(r.nodes[DEV], {"request_id": "a" * 20, "summary": "Click Save in TextEdit"})
    assert err is None
    p = r.pending_approvals()[0]
    assert p["sessionId"] == "root-1" and p["label"] == "Helper: Click Save"
    await call


async def test_a_parallel_node_runs_chats_at_once_and_the_cloud_names_the_agent():
    """docs/COMPUTER-USE-V2.md §2.4: a node with computer_parallel arbitrates agents itself (background input, window leases), so two
    chats' computer calls overlap; the agent is the calling session, never what the model wrote."""
    r, events, sent = router(delay=0.2)
    r.nodes[DEV].caps.append("computer_parallel")
    t0 = time.monotonic()
    await asyncio.gather(r.invoke(DEV, "computer.list_apps", {"agent": "spoofed"}, cap=CAP_COMPUTER, session_id="chat-a"),
                         r.invoke(DEV, "computer.list_apps", {}, cap=CAP_COMPUTER, session_id="chat-b"))
    assert time.monotonic() - t0 < 0.35 and events == [] and r.screen_info(DEV) is None
    agents = sorted(f["frame"]["params"]["args"]["agent"] for f in sent if f["frame"].get("method") == "tool.invoke")
    assert agents == ["chat-a", "chat-b"]


async def test_an_older_node_still_gets_one_chat_at_a_time():
    r, _, sent = router(delay=0.2)
    t0 = time.monotonic()
    r.screen_idle_s = 0.0
    await asyncio.gather(r.invoke(DEV, "computer.list_apps", {}, cap=CAP_COMPUTER, session_id="chat-a"),
                         r.invoke(DEV, "computer.list_apps", {}, cap=CAP_COMPUTER, session_id="chat-b"))
    assert time.monotonic() - t0 >= 0.4
    assert all("agent" not in f["frame"]["params"]["args"] for f in sent if f["frame"].get("method") == "tool.invoke")
