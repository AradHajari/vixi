"""Tiny JSON-RPC 2.0 (newline-delimited) client over a child's stdio. Shared by Codex app-server and ACP agents."""

from __future__ import annotations

import asyncio
import json
from typing import Any, Awaitable, Callable

Handler = Callable[[str, dict[str, Any], Any], Awaitable[Any]]


class RpcPeer:
    def __init__(self, proc: asyncio.subprocess.Process, on_notify: Callable[[str, dict[str, Any]], Awaitable[None]],
                 on_request: Handler):
        self.proc, self.on_notify, self.on_request = proc, on_notify, on_request
        self._id = 0
        self._futs: dict[Any, asyncio.Future[Any]] = {}
        self._task = asyncio.ensure_future(self._read())
        self._tasks: set[asyncio.Task[Any]] = set()
        self.closed = asyncio.Event()

    async def _send(self, obj: dict[str, Any]) -> None:
        if self.proc.stdin and not self.proc.stdin.is_closing():
            self.proc.stdin.write((json.dumps(obj, separators=(",", ":")) + "\n").encode())
            await self.proc.stdin.drain()

    async def call(self, method: str, params: dict[str, Any] | None = None, timeout: float = 60.0) -> Any:
        self._id += 1
        i = self._id
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._futs[i] = fut
        await self._send({"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}})
        try:
            return await asyncio.wait_for(fut, timeout)
        finally:
            self._futs.pop(i, None)

    async def notify(self, method: str, params: dict[str, Any] | None = None) -> None:
        await self._send({"jsonrpc": "2.0", "method": method, "params": params or {}})

    async def _read(self) -> None:
        assert self.proc.stdout
        try:
            async for raw in self.proc.stdout:
                try:
                    m = json.loads(raw)
                except ValueError:
                    continue
                if not isinstance(m, dict):
                    continue
                if "method" in m and "id" in m:
                    t = asyncio.ensure_future(self._serve(m))
                    self._tasks.add(t)
                    t.add_done_callback(self._tasks.discard)
                elif "method" in m:
                    await self.on_notify(m["method"], m.get("params") or {})
                elif "id" in m:
                    f = self._futs.get(m["id"])
                    if f and not f.done():
                        if "error" in m:
                            f.set_exception(RuntimeError(str((m["error"] or {}).get("message", "rpc error"))[:300]))
                        else:
                            f.set_result(m.get("result"))
        finally:
            self.closed.set()
            for f in self._futs.values():
                if not f.done():
                    f.set_exception(RuntimeError("the agent process ended"))

    async def _serve(self, m: dict[str, Any]) -> None:
        try:
            res = await self.on_request(m["method"], m.get("params") or {}, m["id"])
            await self._send({"jsonrpc": "2.0", "id": m["id"], "result": res})
        except Exception as e:  # noqa: BLE001
            await self._send({"jsonrpc": "2.0", "id": m["id"], "error": {"code": -32603, "message": str(e)[:200]}})

    def stop(self) -> None:
        self._task.cancel()
        for t in self._tasks:
            t.cancel()
