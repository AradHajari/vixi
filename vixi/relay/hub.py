"""Agent side of the relay: one owner connection, the loopback CDP endpoint, forwarded computer calls.

``HUB.serve(websocket)`` is the body of the ``/api/plugins/vixi-cloud/relay`` route. It admits the
owner's desktop (token checked against the Vixi API, owner check), then:

* with ``browser`` shared, starts a CDP endpoint on 127.0.0.1 inside the container and publishes it
  as upstream's live ``/browser connect`` override (``browser.session_cdp``) for this profile, so the
  browser tools drive the owner's Chrome. Each DevTools socket and discovery request on that endpoint
  is carried over the relay to the desktop, which opens the same path on its Chrome.
* with ``computer`` shared, answers ``computer_ready()`` and runs ``call_computer`` for the
  ``vixi_computer`` provider (:mod:`vixi.relay.computer`).

When the socket ends, for whatever reason, the override is withdrawn (upstream then closes the
browser sessions that used it), the endpoint stops and pending calls fail. The hub lives in the
gateway process, where the webapp, the desktop's chats, messaging, cron and the API server run their
turns; a separate ``hermes chat`` process in the container does not see it.
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import json
import logging
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

from . import protocol
from .audit import AuditLog
from .computer import RelayUnavailable, summarize
from .owner import OwnerCheck, Verdict, relay_enabled

logger = logging.getLogger("vixi.relay")

HELLO_TIMEOUT = 15.0
HTTP_TIMEOUT = 20.0
OPEN_TIMEOUT = 15.0
REVERIFY_GRACE = 3  # consecutive "accounts unreachable" re-checks tolerated before closing

_NAVIGATE_METHODS = ("Page.navigate", "Target.createTarget")


class _Bye(Exception):
    """The owner stopped sharing (a ``bye`` frame)."""


@dataclass
class _Stream:
    ws: Any  # aiohttp WebSocketResponse
    opened: asyncio.Event = field(default_factory=asyncio.Event)
    failed: str = ""


class RelayConnection:
    """One admitted owner socket (agent side)."""

    def __init__(self, ws: Any, *, loop: asyncio.AbstractEventLoop, hub: RelayHub, device: str,
                 capabilities: dict[str, bool], computer_mode: str, token: str, ip: str) -> None:
        self.ws = ws
        self.loop = loop
        self.hub = hub
        self.id = uuid.uuid4().hex[:12]
        self.device = device
        self.capabilities = capabilities
        self.computer_mode = computer_mode
        self.token = token
        self.ip = ip
        self.started = time.time()
        self.alive = True
        self.cdp_url = ""
        self._send_lock = asyncio.Lock()
        self._ids = itertools.count(1)
        self._pending: dict[int, asyncio.Future] = {}
        self._streams: dict[int, _Stream] = {}
        self._runner: Any = None
        self._closed = asyncio.Event()

    # ---- sending ---------------------------------------------------------------------------
    async def send(self, kind: str, **fields: Any) -> None:
        if not self.alive:
            raise RelayUnavailable("The owner's computer disconnected.")
        async with self._send_lock:
            await self.ws.send_text(protocol.encode(kind, **fields))

    async def _request(self, kind: str, timeout: float, **fields: Any) -> dict[str, Any]:
        rid = next(self._ids)
        fut: asyncio.Future = self.loop.create_future()
        self._pending[rid] = fut
        try:
            await self.send(kind, rid=rid, **fields)
            return await asyncio.wait_for(fut, timeout)
        finally:
            self._pending.pop(rid, None)

    async def http(self, method: str, path: str) -> dict[str, Any]:
        return await self._request("http", HTTP_TIMEOUT, method=method, path=path)

    async def computer(self, op: str, args: dict[str, Any], timeout: float) -> dict[str, Any]:
        self.hub.audit.record("computer.action", connection=self.id, op=op, summary=summarize(op, args),
                              mode=self.computer_mode)
        res = await self._request("computer", timeout, op=op, args=args)
        if not res.get("ok"):
            raise RuntimeError(str(res.get("error") or "the owner's computer refused the call"))
        return res.get("value") or {}

    # ---- receiving -------------------------------------------------------------------------
    async def handle(self, frame: dict[str, Any]) -> None:
        kind = frame["t"]
        handler = self._HANDLERS.get(kind)
        if handler is None:
            raise protocol.ProtocolError(f"unexpected frame {kind!r}")
        await handler(self, frame)

    async def _on_ws_msg(self, frame: dict[str, Any]) -> None:
        stream = self._streams.get(int(frame.get("sid") or 0))
        if stream is not None and not stream.ws.closed:
            with contextlib.suppress(Exception):
                await stream.ws.send_str(str(frame.get("data") or ""))

    async def _on_result(self, frame: dict[str, Any]) -> None:
        fut = self._pending.get(int(frame.get("rid") or 0))
        if fut is not None and not fut.done():
            fut.set_result(frame)

    async def _on_ws_opened(self, frame: dict[str, Any]) -> None:
        stream = self._streams.get(int(frame.get("sid") or 0))
        if stream is not None:
            stream.opened.set()

    async def _on_ws_closed(self, frame: dict[str, Any]) -> None:
        stream = self._streams.get(int(frame.get("sid") or 0))
        if stream is not None:
            stream.failed = str(frame.get("reason") or "closed")
            stream.opened.set()
            with contextlib.suppress(Exception):
                await stream.ws.close()

    async def _on_auth(self, frame: dict[str, Any]) -> None:
        token = str(frame.get("token") or "")
        if token:
            self.token = token

    async def _on_bye(self, frame: dict[str, Any]) -> None:
        self.hub.audit.record("relay.stopped", connection=self.id, device=self.device,
                              reason=str(frame.get("reason") or "stopped"))
        raise _Bye()

    _HANDLERS: dict[str, Callable[[RelayConnection, dict[str, Any]], Awaitable[None]]] = {
        "ws_msg": _on_ws_msg, "http_res": _on_result, "computer_res": _on_result, "ws_opened": _on_ws_opened,
        "ws_closed": _on_ws_closed, "auth": _on_auth, "bye": _on_bye,
    }

    # ---- CDP endpoint ----------------------------------------------------------------------
    async def start_cdp_endpoint(self) -> str:
        from aiohttp import WSMsgType, web

        conn = self

        async def discovery(request: web.Request) -> web.Response:
            path = request.path_qs
            if not protocol.allowed_http_path(path):
                return web.Response(status=404)
            try:
                res = await conn.http(request.method, path)
            except (TimeoutError, RelayUnavailable) as exc:
                return web.Response(status=502, text=str(exc) or "the owner's Chrome did not answer")
            port = request.url.port
            body = str(res.get("body") or "")
            body = re.sub(r'wss?://[^/"\s]+/devtools/', f"ws://127.0.0.1:{port}/devtools/", body)
            body = re.sub(r'ws=[^/&"\s]+/devtools/', f"ws=127.0.0.1:{port}/devtools/", body)
            return web.Response(status=int(res.get("status") or 502), text=body, content_type="application/json")

        async def devtools(request: web.Request) -> web.StreamResponse:
            path = request.path
            if not protocol.allowed_ws_path(path):
                return web.Response(status=404)
            local = web.WebSocketResponse(max_msg_size=protocol.MAX_FRAME_BYTES, autoping=True)
            await local.prepare(request)
            sid = next(conn._ids)
            stream = _Stream(local)
            conn._streams[sid] = stream
            try:
                await conn.send("ws_open", sid=sid, path=path)
                await asyncio.wait_for(stream.opened.wait(), OPEN_TIMEOUT)
                if stream.failed:
                    await local.close(message=stream.failed.encode()[:120])
                    return local
                conn.hub.audit.record("browser.stream", connection=conn.id, path=path.rsplit("/", 1)[0])
                async for msg in local:
                    if msg.type == WSMsgType.TEXT:
                        conn._note_cdp(msg.data)
                        await conn.send("ws_msg", sid=sid, data=msg.data)
                    elif msg.type in (WSMsgType.CLOSE, WSMsgType.ERROR):
                        break
            except (TimeoutError, RelayUnavailable, ConnectionError):
                pass
            finally:
                conn._streams.pop(sid, None)
                if conn.alive:
                    with contextlib.suppress(Exception):
                        await conn.send("ws_close", sid=sid)
                with contextlib.suppress(Exception):
                    await local.close()
            return local

        app = web.Application()
        app.router.add_route("*", "/json", discovery)
        app.router.add_route("*", "/json/{tail:.*}", discovery)
        app.router.add_get("/devtools/{tail:.*}", devtools)
        runner = web.AppRunner(app, access_log=None, handle_signals=False)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        self._runner = runner
        port = runner.addresses[0][1]
        self.cdp_url = f"http://127.0.0.1:{port}"
        return self.cdp_url

    def _note_cdp(self, data: str) -> None:
        """Audit pages the agent opens in the owner's Chrome."""
        if not any(m in data for m in _NAVIGATE_METHODS):
            return
        with contextlib.suppress(Exception):
            msg = json.loads(data)
            if msg.get("method") in _NAVIGATE_METHODS:
                url = str((msg.get("params") or {}).get("url") or "")
                if url:
                    self.hub.audit.record("browser.navigate", connection=self.id, url=url[:500])

    # ---- teardown --------------------------------------------------------------------------
    async def shutdown(self, reason: str) -> None:
        if not self.alive:
            return
        self.alive = False
        for fut in list(self._pending.values()):
            if not fut.done():
                fut.set_exception(RelayUnavailable(f"The owner's computer disconnected ({reason})."))
        for stream in list(self._streams.values()):
            stream.failed = stream.failed or "relay closed"
            stream.opened.set()
            with contextlib.suppress(Exception):
                await stream.ws.close()
        self._streams.clear()
        if self._runner is not None:
            with contextlib.suppress(Exception):
                await self._runner.cleanup()
            self._runner = None
        self._closed.set()


class RelayHub:
    """The agent's single owner connection (a newer one from the owner replaces it)."""

    def __init__(self, *, owner: Optional[OwnerCheck] = None, audit: Optional[AuditLog] = None) -> None:
        self.owner = owner or OwnerCheck()
        self.audit = audit or AuditLog(side="agent")
        self._conn: Optional[RelayConnection] = None
        self._lock = threading.Lock()

    # ---- read by tools (any thread) --------------------------------------------------------
    @property
    def connection(self) -> Optional[RelayConnection]:
        conn = self._conn
        return conn if conn is not None and conn.alive else None

    def computer_ready(self) -> bool:
        conn = self.connection
        return bool(conn and conn.capabilities.get("computer"))

    def browser_ready(self) -> bool:
        conn = self.connection
        return bool(conn and conn.capabilities.get("browser") and conn.cdp_url)

    def status(self) -> dict[str, Any]:
        conn = self.connection
        if conn is None:
            return {"connected": False}
        return {"connected": True, "connection": conn.id, "device": conn.device, "since": conn.started,
                "browser": bool(conn.capabilities.get("browser")), "computer": bool(conn.capabilities.get("computer")),
                "computer_mode": conn.computer_mode}

    def call_computer(self, op: str, args: dict[str, Any], *, timeout: float = 120.0) -> dict[str, Any]:
        if op not in protocol.COMPUTER_OPS:
            raise ValueError(f"unknown computer call {op!r}")
        conn = self.connection
        if conn is None or not conn.capabilities.get("computer"):
            raise RelayUnavailable("The owner is not sharing their computer right now.")
        with contextlib.suppress(RuntimeError):
            if asyncio.get_running_loop() is conn.loop:
                raise RuntimeError("call_computer must not run on the relay's event loop")
        fut = asyncio.run_coroutine_threadsafe(conn.computer(op, args, timeout), conn.loop)
        try:
            return fut.result(timeout + 5)
        except TimeoutError as exc:  # concurrent.futures.TimeoutError is the same class on 3.11+
            fut.cancel()
            raise RelayUnavailable(f"The owner's computer did not answer within {int(timeout)} s.") from exc

    # ---- the route -------------------------------------------------------------------------
    async def serve(self, ws: Any) -> None:
        """Body of the relay WebSocket route (a Starlette ``WebSocket``, not yet accepted)."""
        ip = _client_ip(ws)
        await ws.accept()
        if not relay_enabled():
            self.audit.record("relay.refused", reason="relay_off", ip=ip)
            await ws.close(code=protocol.CLOSE_DISABLED, reason="Computer sharing is turned off on this agent.")
            return
        token = _bearer(ws)
        verdict: Verdict = await asyncio.to_thread(self.owner.verify, token)
        if not verdict.ok:
            self.audit.record("relay.refused", reason=verdict.reason, ip=ip, user=verdict.user_id or None)
            code = protocol.CLOSE_SERVICE_UNAVAILABLE if verdict.retryable else protocol.CLOSE_UNAUTHORIZED
            await ws.close(code=code, reason=_refusal_text(verdict.reason))
            return
        try:
            hello = protocol.decode(await asyncio.wait_for(ws.receive_text(), HELLO_TIMEOUT))
            if hello.get("t") != "hello" or int(hello.get("v") or 0) != protocol.VERSION:
                raise protocol.ProtocolError("expected hello v1")
        except (TimeoutError, protocol.ProtocolError, ValueError) as exc:
            self.audit.record("relay.refused", reason="bad_hello", ip=ip, detail=str(exc)[:200])
            await ws.close(code=protocol.CLOSE_PROTOCOL, reason="expected hello")
            return
        caps = protocol.capabilities(hello.get("capabilities"))
        if not any(caps.values()):
            await ws.close(code=protocol.CLOSE_PROTOCOL, reason="nothing shared")
            return
        mode = "dry_run" if hello.get("computer_mode") == "dry_run" else "live"
        device = str(hello.get("device") or "computer")[:80]
        conn = RelayConnection(ws, loop=asyncio.get_running_loop(), hub=self, device=device, capabilities=caps,
                               computer_mode=mode, token=token, ip=ip)
        await self._attach(conn)
        reason = "closed"
        try:
            if caps["browser"]:
                await conn.start_cdp_endpoint()
                await asyncio.to_thread(_publish_cdp, conn.cdp_url)
            else:
                await asyncio.to_thread(_tools_changed)
            await conn.send("welcome", v=protocol.VERSION, session=conn.id)
            self.audit.record("relay.connected", connection=conn.id, device=device, ip=ip, browser=caps["browser"],
                              computer=caps["computer"], computer_mode=mode if caps["computer"] else None)
            reason = await self._run(conn)
        except (OSError, protocol.ProtocolError) as exc:  # the line or the peer failed
            reason = f"error: {exc}"
            logger.warning("vixi relay: connection %s failed: %s", conn.id, exc)
        except Exception as exc:  # never take the gateway down with a relay error
            reason = f"error: {exc}"
            logger.exception("vixi relay: connection %s failed", conn.id)
        finally:
            await conn.shutdown(reason)
            with self._lock:
                if self._conn is conn:
                    self._conn = None
            with contextlib.suppress(Exception):
                if conn.cdp_url:
                    await asyncio.to_thread(_withdraw_cdp, conn.cdp_url)
                else:
                    await asyncio.to_thread(_tools_changed)
            self.audit.record("relay.disconnected", connection=conn.id, device=device, reason=reason,
                              seconds=round(time.time() - conn.started, 1))
            with contextlib.suppress(Exception):
                await ws.close()

    async def _attach(self, conn: RelayConnection) -> None:
        with self._lock:
            previous, self._conn = self._conn, conn
        if previous is not None and previous.alive:
            with contextlib.suppress(Exception):
                await previous.ws.close(code=protocol.CLOSE_REPLACED, reason="replaced by a newer connection")

    async def _run(self, conn: RelayConnection) -> str:
        from starlette.websockets import WebSocketDisconnect

        async def receive() -> str:
            while True:
                try:
                    raw = await conn.ws.receive_text()
                except WebSocketDisconnect as exc:
                    return f"disconnected ({exc.code})"
                except RuntimeError:  # closed by us (replaced, or a bye)
                    return "closed"
                try:
                    await conn.handle(protocol.decode(raw))
                except _Bye:
                    with contextlib.suppress(Exception):
                        await conn.ws.close(code=1000)
                    return "stopped by the owner"
                except protocol.ProtocolError as exc:
                    await conn.ws.close(code=protocol.CLOSE_PROTOCOL, reason=str(exc)[:120])
                    return f"protocol error: {exc}"

        async def reverify() -> str:
            misses = 0
            while True:
                await asyncio.sleep(protocol.REVERIFY_SECONDS)
                verdict = await asyncio.to_thread(self.owner.verify, conn.token)
                if verdict.ok:
                    misses = 0
                    continue
                if verdict.retryable and misses < REVERIFY_GRACE:
                    misses += 1
                    continue
                self.audit.record("relay.refused", connection=conn.id, reason=f"reverify_{verdict.reason}", ip=conn.ip)
                await conn.ws.close(code=protocol.CLOSE_UNAUTHORIZED, reason=_refusal_text(verdict.reason))
                return f"owner check failed ({verdict.reason})"

        tasks = [asyncio.create_task(receive()), asyncio.create_task(reverify())]
        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
            with contextlib.suppress(BaseException):
                await task
        return next(iter(done)).result()


def _bearer(ws: Any) -> str:
    auth = ws.headers.get("authorization") or ""
    return auth[7:].strip() if auth.lower().startswith("bearer ") else ""


def _client_ip(ws: Any) -> str:
    forwarded = (ws.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    return forwarded or (ws.client.host if getattr(ws, "client", None) else "")


def _refusal_text(reason: str) -> str:
    return {
        "no_token": "Sign in to your Vixi account in the desktop app.",
        "token_rejected": "Your Vixi sign-in expired. Sign in again in the desktop app.",
        "not_owner": "This Vixi belongs to a different Vixi account.",
        "not_configured": "Computer sharing is not set up on this agent.",
        "unreachable": "Vixi could not check your sign-in right now. Try again shortly.",
    }.get(reason, "Not allowed.")


def _tools_changed() -> None:
    """Drop cached tool availability: ``computer_use`` (and the browser's CDP tools) follow sharing at once."""
    from tools.registry import invalidate_check_fn_cache
    invalidate_check_fn_cache()


def _swap_cdp(url: Optional[str]) -> None:
    """Publish (or withdraw) this profile's live CDP endpoint the way upstream's ``/browser connect`` does:
    close the profile's browser sessions before and after the swap, so none keeps driving the previous
    browser, then drop cached tool availability so ``browser_cdp``/``browser_dialog`` follow at once."""
    from browser.session_cdp import set_live_cdp_override
    from browser.session_lifecycle import cleanup_profile_browsers
    from hermes_constants import hermes_home_key

    def reap() -> None:
        with contextlib.suppress(Exception):
            cleanup_profile_browsers(hermes_home_key())

    reap()
    set_live_cdp_override(url)
    reap()
    _tools_changed()


def _publish_cdp(url: str) -> None:
    _swap_cdp(url)
    logger.info("vixi relay: the owner's Chrome is the browser (%s)", url)


def _withdraw_cdp(url: str) -> None:
    from browser.session_cdp import live_cdp_override
    if live_cdp_override() == url:
        _swap_cdp(None)
        logger.info("vixi relay: the owner's Chrome is no longer the browser")


HUB = RelayHub()
