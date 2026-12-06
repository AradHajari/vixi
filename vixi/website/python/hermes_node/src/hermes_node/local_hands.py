"""Local hands link: the device runner's sidecar talks HNP to this computer's node directly (docs/perf/on-device-offload.md §9).

Without it, a tool call from the agent running on this computer to this same computer went sidecar -> edge tunnel (cloud)
-> edge -> this node's socket and back: two internet round trips and edge CPU per call. With it the sidecar's HandsRouter
sends frames for this node's device id over a local socket instead; everything else (other devices, approvals to the
phone, presence) keeps using the edge.

Transport: JSON lines. Unix socket `<home>/hands.sock` (0600; the node home is 0700) on macOS/Linux; loopback TCP on
Windows, published in `<home>/hands.endpoint`. Either way the first line must be `{"hello": <token>}`; the token is
random per node start, handed to the runner's sidecar on an inherited fd (never env/argv), and compared in constant time.
The model's sandboxed terminal cannot read the node home or reach the socket (tools/confine.py), so it cannot speak HNP.

Frames are the edge's client form `{"ch":"hands","kind":"rpc","body":<JSON-RPC>}` both ways, so NodeRuntime serves them
with the same code. Replies to requests that arrived here (and `tool.stream` / `tool.result` of those calls) go back here;
if the link is gone they fall back to the edge (the sidecar matches a late `tool.result` on call_id).
"""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import json
import logging
import os
import secrets
from pathlib import Path
from typing import Any, Callable

from hermes_node.osutil import is_windows
from hermes_node.store import write_private

log = logging.getLogger("hermes_node.local_hands")

SOCK_FILE = "hands.sock"
ENDPOINT_FILE = "hands.endpoint"
MAX_LINE = 8 * 1024 * 1024
HELLO_TIMEOUT_S = 5.0


class Peer:
    """One connected sidecar."""

    def __init__(self, writer: asyncio.StreamWriter) -> None:
        self.writer = writer
        self.closed = False

    def send(self, frame: dict[str, Any]) -> bool:
        if self.closed or self.writer.is_closing():
            return False
        try:
            self.writer.write(json.dumps(frame, separators=(",", ":"), default=str).encode() + b"\n")
        except (OSError, RuntimeError):
            self.closed = True
            return False
        return True


class LocalHandsServer:
    """Serves the local link. `on_frame(frame, peer)` gets every hands frame a sidecar sends; `device_id()` names this
    node in the hello answer so the sidecar knows which frames to route here."""

    def __init__(self, home: Path, on_frame: Callable[[dict[str, Any], Peer], Any], device_id: Callable[[], str | None],
                 on_connect: Callable[[Peer], Any] | None = None) -> None:
        self.home = home
        self.on_frame = on_frame
        self.device_id = device_id
        self.on_connect = on_connect
        self.token = secrets.token_urlsafe(32)
        self.peers: set[Peer] = set()
        self._server: asyncio.base_events.Server | None = None
        self.address: str = ""

    async def start(self) -> str:
        if is_windows():
            self._server = await asyncio.start_server(self._client, "127.0.0.1", 0, limit=MAX_LINE)
            port = self._server.sockets[0].getsockname()[1]
            self.address = f"tcp:127.0.0.1:{port}"
            write_private(self.home / ENDPOINT_FILE, json.dumps({"host": "127.0.0.1", "port": port}))
        else:
            path = self.home / SOCK_FILE
            if len(str(path).encode()) > 100:   # AF_UNIX cap (104 macOS): a short private dir, like runner.sock_path
                import hashlib
                d = Path("/tmp") / f"vixi-{os.getuid()}"
                d.mkdir(mode=0o700, exist_ok=True)
                if d.is_symlink() or d.stat().st_uid != os.getuid():
                    raise RuntimeError(f"{d} is not ours")
                os.chmod(d, 0o700)
                path = d / f"h-{hashlib.sha256(str(self.home).encode()).hexdigest()[:12]}.sock"
            with contextlib.suppress(FileNotFoundError):
                path.unlink()
            old = os.umask(0o177)
            try:
                self._server = await asyncio.start_unix_server(self._client, str(path), limit=MAX_LINE)
            finally:
                os.umask(old)
            os.chmod(path, 0o600)
            self.address = f"unix:{path}"
        log.info("local hands link on %s", self.address)
        return self.address

    async def close(self) -> None:
        for p in list(self.peers):
            p.closed = True
            with contextlib.suppress(Exception):
                p.writer.close()
        self.peers.clear()
        if self._server:
            self._server.close()
            with contextlib.suppress(Exception):
                await self._server.wait_closed()
        if self.address.startswith("unix:"):
            with contextlib.suppress(OSError):
                Path(self.address[5:]).unlink()
        with contextlib.suppress(OSError):
            (self.home / ENDPOINT_FILE).unlink()

    async def _client(self, r: asyncio.StreamReader, w: asyncio.StreamWriter) -> None:
        peer = Peer(w)
        try:
            line = await asyncio.wait_for(r.readline(), HELLO_TIMEOUT_S)
            try:
                hello = json.loads(line)
            except ValueError:
                hello = None
            tok = hello.get("hello") if isinstance(hello, dict) else None
            if not isinstance(tok, str) or not hmac.compare_digest(tok.encode(), self.token.encode()):
                peer.send({"ok": False, "error": "unauthorized"})
                return
            peer.send({"ok": True, "device_id": self.device_id()})
            self.peers.add(peer)
            if self.on_connect:
                res = self.on_connect(peer)
                if asyncio.iscoroutine(res):
                    await res
            while True:
                line = await r.readline()
                if not line:
                    break
                try:
                    f = json.loads(line)
                except ValueError:
                    continue
                if isinstance(f, dict) and f.get("ch") == "hands" and isinstance(f.get("body"), dict):
                    res = self.on_frame(f, peer)
                    if asyncio.iscoroutine(res):
                        await res
        except (asyncio.TimeoutError, asyncio.IncompleteReadError, ConnectionError, OSError, ValueError):
            pass
        finally:
            peer.closed = True
            self.peers.discard(peer)
            with contextlib.suppress(Exception):
                w.close()
