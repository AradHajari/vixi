"""Local hands link (docs/perf/on-device-offload.md §9): the device runner's sidecar calls its own computer's node over a
local socket. Real pieces on both sides: hermes_node NodeRuntime + Dispatcher + LocalHandsServer, hermes_cloud LocalHands
+ HandsRouter. The edge is a recorder that must stay silent for this computer's tool calls."""
from __future__ import annotations

import asyncio
import shutil
import sys
import tempfile
import time
from pathlib import Path

import pytest

from hermes_cloud.hands import HandsRouter
from hermes_cloud.local_hands import LocalHands

NODE_SRC = Path(__file__).resolve().parents[2] / "hermes_node" / "src"
sys.path.insert(0, str(NODE_SRC))
try:
    from hermes_node.config import Config as NodeConfig
    from hermes_node.hnp import Dispatcher
    from hermes_node.local_hands import LocalHandsServer
    from hermes_node.runtime import NodeRuntime
except Exception as exc:  # pragma: no cover
    pytest.skip(f"hermes_node not importable: {exc}", allow_module_level=True)

DEV = "dev_local1"


class _Tokens:
    device_id = DEV
    on_change = None

    def seconds_left(self) -> float:
        return 3600.0


@pytest.fixture
def short_dir():
    d = Path(tempfile.mkdtemp(prefix="lh", dir="/tmp"))
    yield d
    shutil.rmtree(d, ignore_errors=True)


async def _setup(d: Path):
    ws = d / "ws"
    ws.mkdir()
    home = d / "nh"
    home.mkdir()
    cfg = NodeConfig(api_url="https://api.invalid", edge_url="https://edge.invalid", name="Laptop", node_id="node-l1",
                     workspaces=[str(ws)], home=home)

    async def allow(*_a) -> bool:
        return True
    rt = NodeRuntime(cfg.edge_url, _Tokens(), Dispatcher(cfg, notify=None, approval=allow))  # type: ignore[arg-type]
    rt.heartbeat_s = 0.2
    server = LocalHandsServer(home, rt.on_local_frame, lambda: DEV, on_connect=rt.on_local_connect)
    await server.start()
    edge: list[dict] = []

    async def edge_send(frame: dict) -> None:
        edge.append(frame)

    link: LocalHands | None = None

    async def send(frame: dict) -> None:
        if link is not None and link.wants(frame):
            await link.send(frame)
        else:
            await edge_send(frame)
    router = HandsRouter(send, state_path=None)
    link = LocalHands(server.address, server.token, router.handle, on_state=router.set_local)
    task = asyncio.create_task(link.run_forever())
    for _ in range(100):           # the node registers over the link on connect
        if DEV in router.nodes:
            break
        await asyncio.sleep(0.02)
    return rt, server, router, link, task, edge, ws


async def _teardown(server, link, task) -> None:
    link.stop()
    task.cancel()
    await server.close()


def test_tool_call_to_own_computer_skips_the_edge(short_dir):
    async def go():
        rt, server, router, link, task, edge, ws = await _setup(short_dir)
        try:
            assert DEV in router.nodes and router.nodes[DEV].online(time.time()), "node registered over the local link"
            assert DEV in router.local_devices
            (ws / "hello.txt").write_text("hi from disk")
            t0 = time.perf_counter()
            res = await router.invoke(DEV, "file.read", {"path": str(ws / "hello.txt")}, timeout_s=10)
            dt = time.perf_counter() - t0
            assert res["ok"], res
            assert "hi from disk" in str(res["result"])
            assert dt < 1.0, dt
            assert not [f for f in edge if f.get("to") == DEV], f"nothing to this computer may go through the edge: {edge}"
            # a dropped tunnel (edge view) must not fail calls served locally
            assert router.fail_all("tunnel down") == 0
            res2 = await router.invoke(DEV, "file.read", {"path": str(ws / "hello.txt")}, timeout_s=10)
            assert res2["ok"]
        finally:
            await _teardown(server, link, task)
    asyncio.run(go())


def test_link_down_falls_back_to_edge(short_dir):
    async def go():
        rt, server, router, link, task, edge, ws = await _setup(short_dir)
        try:
            await server.close()          # node side goes away
            for _ in range(100):
                if DEV not in router.local_devices:
                    break
                await asyncio.sleep(0.02)
            assert DEV not in router.local_devices
            assert not link.wants({"to": DEV, "frame": {"jsonrpc": "2.0", "id": "x", "method": "tool.invoke", "params": {}}})
        finally:
            link.stop()
            task.cancel()
    asyncio.run(go())


def test_wrong_token_is_refused(short_dir):
    async def go():
        rt, server, router, link, task, edge, ws = await _setup(short_dir)
        link.stop()
        task.cancel()
        try:
            bad = LocalHands(server.address, "nope", router.handle)
            t = asyncio.create_task(bad.run_forever())
            await asyncio.sleep(0.3)
            assert not bad.connected.is_set()
            bad.stop()
            t.cancel()
        finally:
            await server.close()
    asyncio.run(go())
