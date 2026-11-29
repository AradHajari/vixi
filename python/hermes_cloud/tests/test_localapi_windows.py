"""Windows desktop runner: the local API on loopback behind the node's pipe link (hermes_node.winlink).

CPython has no AF_UNIX on Windows, so there the sidecar listens on 127.0.0.1 and every connection must start with the
node's `VIXI-PEER <token> <kind>` line. Runs on any OS (only TCP is involved).
"""
from __future__ import annotations

import asyncio
import socket

from hermes_cloud.hermes_plugin import client
from hermes_cloud.localapi import LocalAPI

TOKEN = "t" * 48


def _port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


async def _ask(port: int, first: bytes) -> bytes:
    r, w = await asyncio.open_connection("127.0.0.1", port)
    w.write(first + b"GET /v1/ping HTTP/1.1\r\nHost: x\r\n\r\n")
    await w.drain()
    data = await r.read()
    w.close()
    return data


def test_tcp_mode_needs_the_node_preamble(tmp_path, monkeypatch):
    port = _port()
    monkeypatch.setenv("HERMES_CLOUD_LOCAL_TCP", f"127.0.0.1:{port}")
    monkeypatch.setenv("HERMES_CLOUD_LOCAL_TOKEN", TOKEN)
    peers = []

    async def handler(method, target, body, *, peer):
        peers.append(peer)
        return 200, {"ok": True}

    async def run():
        api = LocalAPI(tmp_path / "agent.sock", handler)
        await api.start()
        try:
            good = await _ask(port, f"VIXI-PEER {TOKEN} gateway\r\n".encode())
            bad = await _ask(port, b"VIXI-PEER wrong-token gateway\r\n")
            bare = await _ask(port, b"")
            odd = await _ask(port, f"VIXI-PEER {TOKEN} root\r\n".encode())
            return good, bad, bare, odd
        finally:
            await api.stop()

    good, bad, bare, odd = asyncio.run(run())
    assert good.startswith(b"HTTP/1.1 200") and bad == b"" and bare == b""
    assert odd.startswith(b"HTTP/1.1 200")
    assert [p.kind for p in peers] == ["gateway", "untrusted"]   # an unknown kind is never trusted
    assert peers[0].trusted and not peers[1].trusted
    assert not (tmp_path / "agent.sock").exists()


def test_client_speaks_tcp_with_token_as_self(tmp_path, monkeypatch):
    port = _port()
    monkeypatch.setenv("HERMES_CLOUD_LOCAL_TCP", f"127.0.0.1:{port}")
    monkeypatch.setenv("HERMES_CLOUD_LOCAL_TOKEN", TOKEN)
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(tmp_path / "agent.sock"))
    kinds = []

    async def handler(method, target, body, *, peer):
        kinds.append(peer.kind)
        return 200, {"pong": target}

    async def run():
        api = LocalAPI(tmp_path / "agent.sock", handler)
        await api.start()
        try:
            return await asyncio.to_thread(client.call, "GET", "/v1/ping")
        finally:
            await api.stop()

    assert asyncio.run(run()) == (200, {"pong": "/v1/ping"})
    assert kinds == ["self"]


def test_tcp_mode_refuses_without_token(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_CLOUD_LOCAL_TCP", f"127.0.0.1:{_port()}")
    monkeypatch.delenv("HERMES_CLOUD_LOCAL_TOKEN", raising=False)

    async def run():
        await LocalAPI(tmp_path / "agent.sock", lambda *a, **k: None).start()

    try:
        asyncio.run(run())
    except RuntimeError as exc:
        assert "TOKEN" in str(exc)
    else:
        raise AssertionError("started without a token")


def test_load_fd_secrets_windows_handle(monkeypatch):
    """On Windows the number is a handle; msvcrt.open_osfhandle turns it into a descriptor."""
    import os
    import sys
    import types

    from hermes_cloud import config
    r, w = os.pipe()
    os.write(w, b"HERMES_INSTANCE_TOKEN aGVsbG8=\n")
    os.close(w)
    monkeypatch.setattr(os, "name", "nt")
    monkeypatch.setitem(sys.modules, "msvcrt", types.SimpleNamespace(open_osfhandle=lambda h, flags: h - 1000))
    env = {"HERMES_CLOUD_SECRETS_FD": str(r + 1000)}
    assert config.load_fd_secrets(env) == 1 and env["HERMES_INSTANCE_TOKEN"] == "hello"
