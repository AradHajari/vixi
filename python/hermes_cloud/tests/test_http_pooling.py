"""Tests for PY-15: Keep-alive connection pooling across client.py, embed.py, warmup.py, and vixi-memory/vectors.py."""
from __future__ import annotations

import asyncio
import http.server
import importlib.util
import json
import socket
import socketserver
import tempfile
import threading
from pathlib import Path

import pytest

from hermes_cloud import localapi
from hermes_cloud.hermes_plugin import client, embed, http_pool, warmup

VECTORS_PATH = (
    Path(__file__).resolve().parents[3]
    / "images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory/vectors.py"
)


def _load_vectors():
    spec = importlib.util.spec_from_file_location("vixi_memory_vectors_pool_test", VECTORS_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _KeepAliveServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, handler_cls):
        self.accept_count = 0
        self.request_count = 0
        self.drop_on_request: int | None = None
        super().__init__(server_address, handler_cls)

    def get_request(self):
        conn, addr = super().get_request()
        self.accept_count += 1
        return conn, addr


def _make_handler(dim: int = 1024):
    class _Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format, *args):  # noqa: A002
            return

        def do_GET(self):
            self.server.request_count += 1  # type: ignore[attr-defined]
            body = json.dumps({"data": []}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            srv = self.server
            srv.request_count += 1  # type: ignore[attr-defined]
            n = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(n).decode("utf-8"))
            if srv.drop_on_request == srv.request_count:  # type: ignore[attr-defined]
                self.close_connection = True
                self.connection.close()
                return
            inputs = req.get("input") or []
            vec = [0.01] * dim
            body = json.dumps({"data": [{"index": i, "embedding": vec} for i in range(len(inputs))]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            self.wfile.write(body)

    return _Handler


def test_http_pool_reuses_connection_and_recovers_broken_pipe(monkeypatch):
    srv = _KeepAliveServer(("127.0.0.1", 0), _make_handler(embed.DIM))
    port = srv.server_address[1]
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    http_pool.reset_thread_pool()
    try:
        monkeypatch.setenv("HERMES_MODEL_PROXY_URL", f"http://127.0.0.1:{port}")
        monkeypatch.setenv("HERMES_MODEL_KEY", "test-key")
        embed.set_backend(None)

        # Warmup _proxy + 10 embed calls share 1 TCP connection
        warmup._proxy()
        for i in range(10):
            v = embed.raw_embed(f"query {i}")
            assert v is not None and len(v) == embed.DIM
        assert srv.request_count == 11
        assert srv.accept_count == 1, f"expected 1 TCP connect, got {srv.accept_count}"

        # Simulate stale socket / broken pipe on the next request -> automatic reconnect & retry
        srv.drop_on_request = srv.request_count + 1
        v2 = embed.raw_embed("after drop")
        assert v2 is not None and len(v2) == embed.DIM
        assert srv.accept_count == 2
    finally:
        http_pool.reset_thread_pool()
        srv.shutdown()
        srv.server_close()


def test_vectors_default_embed_many_pools_connections(monkeypatch):
    vecs = _load_vectors()
    srv = _KeepAliveServer(("127.0.0.1", 0), _make_handler(64))
    port = srv.server_address[1]
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    vecs._reset_http_pool()
    try:
        monkeypatch.setenv("HERMES_MODEL_PROXY_URL", f"http://127.0.0.1:{port}")
        monkeypatch.setenv("HERMES_MODEL_KEY", "test-key")
        assert vecs.BATCH >= 16
        for i in range(8):
            res = vecs.default_embed_many([f"fact {i}a", f"fact {i}b"])
            assert res is not None and len(res) == 2 and res[0] is not None
        assert srv.request_count == 8
        assert srv.accept_count == 1, f"expected 1 TCP connect, got {srv.accept_count}"
    finally:
        vecs._reset_http_pool()
        srv.shutdown()
        srv.server_close()


@pytest.mark.asyncio
async def test_client_unix_socket_pool_reuses_and_reconnects(monkeypatch):
    connects = 0
    orig_connect = client._UnixHTTPConnection.connect

    def counting_connect(self):
        nonlocal connects
        connects += 1
        return orig_connect(self)

    monkeypatch.setattr(client._UnixHTTPConnection, "connect", counting_connect)

    async def handler(method: str, target: str, body: bytes, *, peer: localapi.Peer):
        return 200, {"ok": True, "target": target}

    with tempfile.TemporaryDirectory(prefix="vixi-pool-", dir="/tmp") as d:
        sock_path = Path(d) / "a.sock"
        api = localapi.LocalAPI(sock_path, handler)
        await api.start()
        monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(sock_path))
        monkeypatch.delenv("HERMES_CLOUD_LOCAL_TCP", raising=False)
        monkeypatch.delenv("HERMES_CLOUD_LOCAL_TOKEN", raising=False)
        client._close_pooled()
        try:
            def run_calls():
                for i in range(20):
                    st, payload = client.call("GET", f"/ping/{i}")
                    assert st == 200 and payload["ok"] is True
                return connects

            c1 = await asyncio.to_thread(run_calls)
            assert c1 == 1, f"expected 1 Unix connect for 20 calls, got {c1}"

            # Restart server to break the pooled socket; client must transparently reconnect on retry.
            await api.stop()
            api = localapi.LocalAPI(sock_path, handler)
            await api.start()

            def run_after_restart():
                st, payload = client.call("GET", "/after-restart")
                assert st == 200 and payload["ok"] is True
                client._close_pooled()
                return connects

            c2 = await asyncio.to_thread(run_after_restart)
            assert c2 >= 2
        finally:
            await api.stop()
