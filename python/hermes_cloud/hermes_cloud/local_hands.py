"""Local hands link, sidecar side (node side: hermes_node/local_hands.py; docs/perf/on-device-offload.md §9).

Only on a device runner: the node hands its link address + token on the secrets fd (`HERMES_LOCAL_HANDS`,
`HERMES_LOCAL_HANDS_TOKEN`). While connected, HandsRouter frames addressed to this computer's own device id go here
instead of the edge tunnel, and frames from the node come back into `HandsRouter.handle` as if the edge had relayed
them. The node also registers and heartbeats over the link, so its own tools keep working while the internet is gone.

Routing rule (`wants`): requests and notifications to the local device go local; a RESPONSE goes local only when the
request it answers came over the link (a node.register the node sent through the edge is answered through the edge).
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.local_hands")

RETRY_MIN_S = 0.5
RETRY_MAX_S = 10.0
MAX_LINE = 8 * 1024 * 1024


class LocalHands:
    def __init__(self, address: str, token: str, on_frame: Callable[[dict[str, Any]], Awaitable[None]],
                 on_state: Callable[[str, bool], Any] | None = None) -> None:
        self.address = address
        self.token = token
        self.on_frame = on_frame
        self.on_state = on_state
        self.device_id: str | None = None
        self.connected = asyncio.Event()
        self._w: asyncio.StreamWriter | None = None
        self._rids: set[Any] = set()      # ids of requests the node sent over the link (answered over it)
        self._stop = False
        self.sent = 0

    @classmethod
    def from_env(cls, on_frame: Callable[[dict[str, Any]], Awaitable[None]],
                 on_state: Callable[[str, bool], Any] | None = None) -> "LocalHands | None":
        addr, tok = os.environ.get("HERMES_LOCAL_HANDS", ""), os.environ.pop("HERMES_LOCAL_HANDS_TOKEN", "")
        return cls(addr, tok, on_frame, on_state) if addr and tok else None

    def wants(self, frame: dict[str, Any]) -> bool:
        if not self.connected.is_set() or not self.device_id or frame.get("to") != self.device_id:
            return False
        body = frame.get("frame")
        if not isinstance(body, dict):
            return False
        if "method" in body:
            return True
        return body.get("id") in self._rids

    async def send(self, frame: dict[str, Any]) -> None:
        body = frame["frame"]
        if "method" not in body:
            self._rids.discard(body.get("id"))
        w = self._w
        if w is None or w.is_closing():
            raise ConnectionError("local hands link closed")
        w.write(json.dumps({"ch": "hands", "kind": "rpc", "body": body}, separators=(",", ":"), default=str).encode() + b"\n")
        await w.drain()
        self.sent += 1

    async def _open(self) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        if self.address.startswith("unix:"):
            return await asyncio.open_unix_connection(self.address[5:], limit=MAX_LINE)
        if self.address.startswith("tcp:"):
            host, _, port = self.address[4:].rpartition(":")
            return await asyncio.open_connection(host, int(port), limit=MAX_LINE)
        raise ValueError(f"bad local hands address {self.address!r}")

    async def run_forever(self) -> None:
        delay = RETRY_MIN_S
        while not self._stop:
            try:
                r, w = await self._open()
                w.write(json.dumps({"hello": self.token}).encode() + b"\n")
                await w.drain()
                hello = json.loads(await asyncio.wait_for(r.readline(), 5))
                if not hello.get("ok") or not hello.get("device_id"):
                    raise ConnectionError(f"local hands refused: {hello.get('error')}")
                self.device_id = str(hello["device_id"])
                self._w = w
                self.connected.set()
                delay = RETRY_MIN_S
                log.info("local hands link up (device %s)", self.device_id)
                if self.on_state:
                    self.on_state(self.device_id, True)
                while True:
                    line = await r.readline()
                    if not line:
                        break
                    try:
                        f = json.loads(line)
                    except ValueError:
                        continue
                    body = f.get("body") if isinstance(f, dict) else None
                    if not isinstance(body, dict):
                        continue
                    if "method" in body and "id" in body:
                        self._rids.add(body["id"])
                    await self.on_frame({"t": "hands", "from": self.device_id, "frame": body})
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - the edge path keeps working; retry
                log.info("local hands link: %s", exc)
            finally:
                was = self.connected.is_set()
                self.connected.clear()
                self._rids.clear()
                if self._w is not None:
                    with contextlib.suppress(Exception):
                        self._w.close()
                self._w = None
                if was and self.on_state and self.device_id:
                    self.on_state(self.device_id, False)
            await asyncio.sleep(delay)
            delay = min(RETRY_MAX_S, delay * 2)

    def stop(self) -> None:
        self._stop = True
