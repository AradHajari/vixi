"""Tests for PY-23: LocalAPI Unix socket 0o600 permissions & body size cap (413)."""
from __future__ import annotations

import asyncio
import json
import socket
import stat
import tempfile
from pathlib import Path

import pytest

from hermes_cloud import localapi


async def _ok_handler(method: str, target: str, body: bytes, *, peer: localapi.Peer):
    return 200, {"ok": True, "method": method, "target": target, "len": len(body), "peer": peer.kind}


def _short_sock_dir():
    # macOS AF_UNIX sun_path is capped at 104 bytes; pytest tmp_path exceeds that.
    return tempfile.TemporaryDirectory(prefix="vixi-la-", dir="/tmp")


def _raw_unix_request(sock_path: Path, req: bytes) -> tuple[int, dict]:
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(5.0)
        s.connect(str(sock_path))
        s.sendall(req)
        chunks: list[bytes] = []
        while True:
            data = s.recv(4096)
            if not data:
                break
            chunks.append(data)
    raw = b"".join(chunks)
    head, _, body = raw.partition(b"\r\n\r\n")
    status = int(head.splitlines()[0].split()[1])
    return status, json.loads(body.decode("utf-8"))


@pytest.mark.asyncio
async def test_socket_mode_is_0o600():
    with _short_sock_dir() as d:
        sock_path = Path(d) / "a.sock"
        api = localapi.LocalAPI(sock_path, _ok_handler)
        await api.start()
        try:
            mode = stat.S_IMODE(sock_path.stat().st_mode)
            assert mode == 0o600, f"expected 0o600, got {oct(mode)}"
        finally:
            await api.stop()


@pytest.mark.asyncio
async def test_body_too_large_rejected_before_buffering():
    with _short_sock_dir() as d:
        sock_path = Path(d) / "a.sock"
        api = localapi.LocalAPI(sock_path, _ok_handler, max_body_bytes=2048)
        await api.start()
        try:
            req = (
                b"POST /nodes HTTP/1.1\r\n"
                b"Host: localhost\r\n"
                b"Content-Type: application/json\r\n"
                b"Content-Length: 4096\r\n"
                b"Connection: close\r\n\r\n"
            )
            status, body = await asyncio.to_thread(_raw_unix_request, sock_path, req)
            assert status == 413
            assert body["error"]["code"] == "payload_too_large"

            ok_payload = b'{"x":1}'
            ok_req = (
                b"POST /nodes HTTP/1.1\r\n"
                b"Host: localhost\r\n"
                b"Content-Type: application/json\r\n"
                + f"Content-Length: {len(ok_payload)}\r\n".encode()
                + b"Connection: close\r\n\r\n"
                + ok_payload
            )
            status2, body2 = await asyncio.to_thread(_raw_unix_request, sock_path, ok_req)
            assert status2 == 200
            assert body2["len"] == len(ok_payload)
        finally:
            await api.stop()
