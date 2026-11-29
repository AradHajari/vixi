from __future__ import annotations

import asyncio
import base64
import json
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from websockets.asyncio.server import ServerConnection, serve

from hermes_node.config import Config
from hermes_node.control import Control, TokenManager
from hermes_node.keys import DeviceKey, refresh_signing_string, verify

DEVICE_ID = "11111111-2222-4333-8444-555555555555"


def make_jwt(exp: float, sub: str = "user-1", did: str = DEVICE_ID) -> str:
    def enc(o: dict[str, Any]) -> str:
        return base64.urlsafe_b64encode(json.dumps(o).encode()).rstrip(b"=").decode()
    return f"{enc({'alg': 'HS256', 'typ': 'JWT'})}.{enc({'sub': sub, 'did': did, 'typ': 'access', 'exp': int(exp)})}.sig"


class FakeControl:
    """Mimics services/control pairing + refresh (including signature verification and rotation)."""

    def __init__(self, approve_after_polls: int = 2):
        self.approve_after = approve_after_polls
        self.polls = 0
        self.public_key: str | None = None
        self.refresh_calls: list[dict[str, Any]] = []
        self.revoked = False
        self.refresh_token = "rt-0-xxxxxxxxxx"
        self.n = 0
        self.ttl = 900
        self.down = False        # True: control cannot be reached (httpx.ConnectError), as with no network

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)

    def handler(self, req: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("control is down", request=req)
        body = json.loads(req.content) if req.content else {}
        if req.url.path == "/v1/config":
            from email.utils import formatdate
            return httpx.Response(200, json={"apiUrl": "http://control", "edgeUrl": "http://edge", "webUrl": "http://web", "version": "t", "features": {}},
                                  headers={"date": formatdate(usegmt=True)})
        if req.url.path == "/v1/nodes/pair/start":
            assert set(body) == {"name", "os", "publicKey"}
            assert len(body["publicKey"]) == 43
            self.public_key = body["publicKey"]
            return httpx.Response(200, json={"code": "ABCD-2345", "pairingId": "9b2f7c1e-0000-4000-8000-000000000001", "expiresIn": 600})
        if req.url.path == "/v1/nodes/pair/poll":
            self.polls += 1
            if self.polls < self.approve_after:
                return httpx.Response(200, json={"state": "pending"})
            return httpx.Response(200, json={"state": "approved", "deviceId": DEVICE_ID,
                                             "accessToken": make_jwt(time.time() + self.ttl), "refreshToken": self.refresh_token})
        if req.url.path == "/v1/auth/refresh":
            self.refresh_calls.append(body)
            if self.revoked:
                return httpx.Response(401, json={"error": {"code": "unauthorized", "message": "Device revoked"}})
            if abs(time.time() - body["ts"]) > 120:
                from email.utils import formatdate
                return httpx.Response(401, json={"error": {"code": "unauthorized", "message": "Clock skew too large"}},
                                      headers={"date": formatdate(usegmt=True)})
            if not verify(self.public_key or "", refresh_signing_string(body["deviceId"], body["ts"]), body["sig"]):
                return httpx.Response(401, json={"error": {"code": "unauthorized", "message": "Bad device signature"}})
            if body["refreshToken"] != self.refresh_token:
                return httpx.Response(401, json={"error": {"code": "unauthorized", "message": "Invalid refresh token"}})
            self.n += 1
            self.refresh_token = f"rt-{self.n}-xxxxxxxxxx"
            return httpx.Response(200, json={"user": {"id": "user-1"}, "device": {"id": DEVICE_ID},
                                             "accessToken": make_jwt(time.time() + self.ttl), "refreshToken": self.refresh_token, "expiresIn": self.ttl})
        if req.url.path == "/v1/auth/logout":
            return httpx.Response(204)
        return httpx.Response(404, json={"error": {"code": "not_found", "message": req.url.path}})


class FakeEdge:
    """A local WS server speaking the edge's client protocol, standing in for edge + instance."""

    def __init__(self) -> None:
        self.tokens: list[str] = []
        self.received: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.conn: ServerConnection | None = None
        self.connected = asyncio.Event()
        self.instance_running = True
        self.reject_status: int | None = None
        self.close_code_on_connect: int | None = None
        self.heartbeat_unknown = False   # answer heartbeat requests "not registered" (an instance that restarted)
        self.register_errors = 0     # answer this many node.register requests with an error (the instance is not ready)
        self.connections = 0
        self.port = 0
        self._server: Any = None

    async def start(self) -> "FakeEdge":
        async def process_request(conn: ServerConnection, request: Any) -> Any:
            if self.reject_status:
                return conn.respond(self.reject_status, "rejected\n")
            return None

        def select(conn: ServerConnection, protocols: list[str]) -> str | None:
            if protocols and protocols[0] == "bearer" and len(protocols) > 1:
                self.tokens.append(protocols[1])
                return "bearer"
            return None

        self._server = await serve(self._handler, "127.0.0.1", 0, process_request=process_request, select_subprotocol=select)
        self.port = self._server.sockets[0].getsockname()[1]
        return self

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    async def _handler(self, conn: ServerConnection) -> None:
        if self.close_code_on_connect:
            await conn.close(self.close_code_on_connect, "revoked")
            return
        self.conn = conn
        self.connections += 1
        self.connected.set()
        await conn.send(json.dumps({"ch": "presence", "kind": "instance", "body": {"status": "running" if self.instance_running else "asleep"}}))
        try:
            async for raw in conn:
                f = json.loads(raw)
                if f.get("ch") == "hands" and not self.instance_running and isinstance(f.get("body"), dict) and "id" in f["body"] and "method" in f["body"]:
                    await conn.send(json.dumps({"ch": "hands", "kind": "rpc", "body": {"jsonrpc": "2.0", "id": f["body"]["id"], "error": {"code": -32003, "message": "instance_unavailable"}}}))
                    await self.received.put(f)
                    continue
                if f.get("ch") == "hands" and isinstance(f.get("body"), dict) and f["body"].get("method") == "node.register" and "id" in f["body"]:
                    if self.register_errors > 0:
                        self.register_errors -= 1
                        await conn.send(json.dumps({"ch": "hands", "kind": "rpc", "body": {"jsonrpc": "2.0", "id": f["body"]["id"], "error": {"code": -32000, "message": "not ready"}}}))
                        await self.received.put(f)
                        continue
                    await conn.send(json.dumps({"ch": "hands", "kind": "rpc", "body": {"jsonrpc": "2.0", "id": f["body"]["id"], "result": {"ok": True}}}))
                if f.get("ch") == "hands" and isinstance(f.get("body"), dict) and f["body"].get("method") == "node.heartbeat" and "id" in f["body"]:
                    # A registered node's beat is a request (it learns "not registered" from the answer).
                    reply = {"error": {"code": -32601, "message": "not registered: send node.register first"}} if self.heartbeat_unknown else {"result": {"ok": True}}
                    await conn.send(json.dumps({"ch": "hands", "kind": "rpc", "body": {"jsonrpc": "2.0", "id": f["body"]["id"], **reply}}))
                await self.received.put(f)
        except Exception:
            pass

    async def send_rpc(self, body: dict[str, Any]) -> None:
        assert self.conn
        await self.conn.send(json.dumps({"ch": "hands", "kind": "rpc", "body": body}))

    async def set_presence(self, status: str) -> None:
        assert self.conn
        await self.conn.send(json.dumps({"ch": "presence", "kind": "instance", "body": {"status": status}}))

    async def next_hands(self, pred: Any = None, timeout: float = 10) -> dict[str, Any]:
        async def go() -> dict[str, Any]:
            while True:
                f = await self.received.get()
                if f.get("ch") == "hands" and (pred is None or pred(f["body"])):
                    return f["body"]
        return await asyncio.wait_for(go(), timeout)

    async def next_frame(self, pred: Any, timeout: float = 10) -> dict[str, Any]:
        """Any frame (not only `hands`), e.g. the `auth` re-authentication."""
        async def go() -> dict[str, Any]:
            while True:
                f = await self.received.get()
                if pred(f):
                    return f
        return await asyncio.wait_for(go(), timeout)

    def drop(self) -> None:
        """Cut the connection without a close frame (the network went away)."""
        assert self.conn
        self.conn.transport.abort()

    async def stop(self) -> None:
        self._server.close()
        await self._server.wait_closed()


@pytest.fixture(autouse=True)
def _no_real_keychain(monkeypatch):
    """No test may touch the developer's real Keychain."""
    from hermes_node import secretstore
    monkeypatch.setenv("HERMES_NODE_KEYCHAIN", "0")
    secretstore.set_backend(None)
    yield
    secretstore.set_backend(None)


@pytest.fixture
def home(tmp_path: Path):
    """A node home short enough for its control socket (AF_UNIX: 104 bytes on macOS; pytest's tmp_path there is not): `login`
    refuses a home `run` could not use."""
    import os
    import shutil
    import tempfile
    if os.name == "nt":
        h = tmp_path / "home"
        h.mkdir()
        yield h
        return
    h = Path(tempfile.mkdtemp(prefix="hn-", dir="/tmp")) / "home"
    h.mkdir()
    try:
        yield h
    finally:
        shutil.rmtree(h.parent, ignore_errors=True)


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    w = tmp_path / "ws"
    w.mkdir()
    return w


@pytest.fixture
def cfg(home: Path, workspace: Path) -> Config:
    c = Config(api_url="http://control", edge_url="http://edge", home=home, name="test-node")
    c.add_workspace(str(workspace))
    c.save()
    return c


@pytest.fixture
async def edge():
    e = await FakeEdge().start()
    yield e
    await e.stop()


@pytest.fixture
def fake_control() -> FakeControl:
    return FakeControl()


@pytest.fixture
def paired(home: Path, fake_control: FakeControl):
    """A TokenManager already holding valid tokens issued by fake_control."""
    key = DeviceKey(bytes(range(32)))
    fake_control.public_key = key.public_key
    TokenManager.save_new(home, DEVICE_ID, make_jwt(time.time() + 900), fake_control.refresh_token)
    control = Control("http://control", transport=fake_control.transport())
    return TokenManager(home, control, key)


class FakePhone:
    """A phone with a biometric payment key; `wire(approvals)` makes the node trust it (as control's key list would)."""

    def __init__(self, device_id: str = "phone-0000-0000-0000", seed: bytes = bytes(range(100, 132))):
        self.device_id, self.key = device_id, DeviceKey(seed)

    def wire(self, approvals: Any, node_device_id: str = DEVICE_ID) -> "FakePhone":
        from hermes_node.phone_keys import PhoneKeys

        async def fetch() -> list[dict[str, Any]]:
            return [{"deviceId": self.device_id, "publicKey": self.key.public_key, "platform": "ios", "name": "iPhone"}]

        approvals.phone_keys = PhoneKeys(fetch)
        approvals.device_id = lambda: node_device_id
        return self

    def answer(self, entry: dict[str, Any], allow: bool = True, node_device_id: str = DEVICE_ID, ts: int | None = None,
               nonce: str | None = None) -> dict[str, Any]:
        from hermes_node.phone_keys import phone_message
        ts = int(time.time()) if ts is None else ts
        n = nonce if nonce is not None else entry["phone_nonce"]
        sig = self.key.sign(phone_message(entry["request_id"], node_device_id, allow, ts, n))
        return {"request_id": entry["request_id"], "allow": allow, "sig": sig, "ts": ts, "nonce": n, "signer": self.device_id}


@pytest.fixture(autouse=True)
def _listed_test_windows(monkeypatch):
    """The computer tool only acts on windows list_windows showed it; tests use pids 1 and 8 without listing first."""
    from hermes_node.tools.computer import Computer
    init = Computer.__init__

    def seeded(self, *a, **kw):
        init(self, *a, **kw)
        for pid in ("1", "8"):
            self.mem.targets[("pid", pid)] = ("com.apple.calculator", "Calculator")
    monkeypatch.setattr(Computer, "__init__", seeded)


@pytest.fixture(autouse=True)
def _launch_pid_is_the_drivers(monkeypatch):
    """Tests have no real LaunchServices: a launched app's live pid is whatever the fake driver claimed (tests of the correction patch it again)."""
    from hermes_node.tools.computer.actions import Actions

    async def live(self, bundle_id, claimed_pid, *aliases):
        return (claimed_pid, False) if claimed_pid is not None else (None, False)
    monkeypatch.setattr(Actions, "live_app", live)


@pytest.fixture(autouse=True)
def _fresh_tcc_cache(monkeypatch):
    """driver._tcc_fresh coalesces probes for a few seconds: never let one test's answer reach another."""
    from hermes_node.tools.computer import driver
    monkeypatch.setattr(driver, "_tcc_cache", None)
    monkeypatch.setattr(driver, "_tcc_inflight", None)
