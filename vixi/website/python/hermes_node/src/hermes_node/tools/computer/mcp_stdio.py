"""One long-lived `cua-driver mcp` stdio session (newline-delimited JSON-RPC 2.0), shared by every call of every action.

A `cua-driver call` process costs ~0.4 s of start-up (CPU-bound, much worse under load) and one click makes three of them; one open
session answers the same calls in milliseconds. Requests may be in flight together (`look_after` reads a window and lists windows at
the same time): only the writes are serialised, answers are matched by id.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import time
from typing import Any


PROTOCOL = "2025-06-18"
LINE_LIMIT = 1 << 27        # a get_window_state answer carries a multi-MB base64 picture on one line


class McpError(Exception):
    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.code, self.message = code, message or code


class McpStdio:
    def __init__(self, argv: list[str], env: dict[str, str] | None = None, *, windowless: bool = False):
        self.argv, self.env = argv, env
        self.windowless = windowless        # Windows: no console window for the driver (CREATE_NO_WINDOW)
        self.tools: list[dict[str, Any]] = []
        self.closed_at: float | None = None
        self._proc: asyncio.subprocess.Process | None = None
        self._pending: dict[int, asyncio.Future] = {}
        self._next = 0
        self._wlock = asyncio.Lock()
        self._reader: asyncio.Task | None = None

    @property
    def alive(self) -> bool:
        return self._proc is not None and self._proc.returncode is None and self.closed_at is None

    async def start(self, timeout: float = 8.0) -> None:
        self._proc = await asyncio.create_subprocess_exec(
            *self.argv, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            env=self.env, limit=LINE_LIMIT, **({"creationflags": 0x08000000} if self.windowless and os.name == "nt" else {}))
        self._reader = asyncio.ensure_future(self._read_loop())
        try:
            await self.request("initialize", {"protocolVersion": PROTOCOL, "capabilities": {},
                                              "clientInfo": {"name": "vixi-node", "version": "1"}}, timeout)
            await self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})
            lst = await self.request("tools/list", {}, timeout)
            self.tools = list(lst.get("tools") or []) if isinstance(lst, dict) else []
        except BaseException:
            await self.close()
            raise

    async def _send(self, msg: dict[str, Any]) -> None:
        if not self.alive or self._proc is None or self._proc.stdin is None:
            raise McpError("transport_closed", "the driver connection is closed")
        async with self._wlock:
            try:
                self._proc.stdin.write((json.dumps(msg, separators=(",", ":")) + "\n").encode())
                await self._proc.stdin.drain()
            except (OSError, ConnectionError, RuntimeError) as e:
                raise McpError("transport_closed", str(e)) from e

    async def _read_loop(self) -> None:
        assert self._proc is not None and self._proc.stdout is not None
        try:
            while True:
                line = await self._proc.stdout.readline()
                if not line:
                    break
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                fut = self._pending.pop(msg.get("id"), None) if isinstance(msg, dict) and "method" not in msg else None
                if fut is not None and not fut.done():
                    if isinstance(msg.get("error"), dict):
                        fut.set_exception(McpError("rpc_error", str(msg["error"].get("message") or "rpc error")))
                    else:
                        fut.set_result(msg.get("result"))
        except (ValueError, asyncio.LimitOverrunError, OSError):
            pass            # an unreadable line is a broken transport, not a hang
        finally:
            self._fail_all()

    def _fail_all(self) -> None:
        if self.closed_at is None:
            self.closed_at = time.monotonic()
        pending, self._pending = self._pending, {}
        for fut in pending.values():
            if not fut.done():
                fut.set_exception(McpError("transport_closed", "the driver connection closed"))

    async def request(self, method: str, params: dict[str, Any], timeout: float) -> Any:
        if not self.alive:
            raise McpError("transport_closed", "the driver connection is closed")
        self._next += 1
        rid = self._next
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._pending[rid] = fut
        try:
            await self._send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            self._pending.pop(rid, None)        # a late answer is ignored by the reader
            with contextlib.suppress(McpError):
                await self._send({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": rid}})
            raise McpError("timeout", f"{method} did not answer in {timeout:g}s") from None
        except BaseException:
            self._pending.pop(rid, None)
            raise

    async def call_tool(self, tool: str, args: dict[str, Any], timeout: float) -> dict[str, Any]:
        return flatten(await self.request("tools/call", {"name": tool, "arguments": args}, timeout))

    async def ping(self, timeout: float = 2.0) -> bool:
        try:
            await self.request("ping", {}, timeout)
            return True
        except McpError as e:
            return e.code == "rpc_error"      # it answered, even if it does not know `ping`

    async def close(self) -> None:
        """Close stdin (the driver exits on EOF), give it a second, then kill it. Idempotent."""
        p, self._proc = self._proc, None
        self._fail_all()
        if p is not None:
            with contextlib.suppress(Exception):
                if p.stdin:
                    p.stdin.close()
            if p.returncode is None:
                try:
                    await asyncio.wait_for(p.wait(), 1.0)
                except asyncio.TimeoutError:
                    with contextlib.suppress(ProcessLookupError):
                        p.kill()
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(p.wait(), 2.0)
        if self._reader is not None:
            self._reader.cancel()
            self._reader = None


def _refusal(text: str) -> dict[str, Any]:
    return {"refusal": {"code": "driver_error", "message": " ".join((text.strip() or "no answer").split())[:400]}}


def flatten(result: Any) -> dict[str, Any]:
    """An MCP tool result in the shape `cua-driver call` prints: structuredContent keys first, else the first text part parsed as
    JSON; picture parts under the keys `view.py` strips; a turned-down tool as a `driver_error` refusal (the CLI path's contract)."""
    if not isinstance(result, dict):
        return _refusal("")
    parts = [p for p in (result.get("content") or []) if isinstance(p, dict)]
    text = next((str(p.get("text") or "") for p in parts if p.get("type") == "text"), "")
    out: dict[str, Any] | None = None
    if result.get("isError"):       # a turned-down tool: the reason is in the text; structuredContent only carries a code
        out = _refusal(text)
        sc = result.get("structuredContent")
        if isinstance(sc, dict) and isinstance(sc.get("code"), str):
            out["refusal"]["driver_code"] = sc["code"]
    elif isinstance(result.get("structuredContent"), dict):
        out = dict(result["structuredContent"])
    elif text:
        try:
            v = json.loads(text)
            out = v if isinstance(v, dict) else None
        except ValueError:
            out = None
    if out is None:
        out = _refusal(text) if (result.get("isError") or text or not parts) else {}
    for p in parts:
        if p.get("type") == "image" and isinstance(p.get("data"), str):
            key = "screenshot_jpeg_b64" if "jpeg" in str(p.get("mimeType") or "") else "screenshot_png_b64"
            out.setdefault(key, p["data"])
            break
    return out
