"""Outbound reverse tunnel to the edge (docs/API.md "Tunnel").

The instance dials ``wss://{edge}/v1/tunnel`` with ``Authorization: Instance <token>`` and serves
multiplexed HTTP requests from the edge against the loopback Hermes API server. JSON frames,
bodies base64:

    edge->inst {t:"req", id, method, path, headers, body?}   inst->edge {t:"res", id, status, headers}
    inst->edge {t:"data", id, b64} ... {t:"end", id}          inst->edge {t:"err", id, message}
    edge->inst {t:"cancel", id}                               {t:"ping"} / {t:"pong"} every 15 s
  edge->inst {t:"refresh", what:"work"|"settings"}          org or plan changed: re-read the org context and settings now
    {t:"hands", to|from, frame}                               (node/phone traffic; handed to a callback)
"""
from __future__ import annotations

import asyncio
import contextvars
import re
import base64
import json
import logging
import random
import time
from typing import Any, AsyncIterator, Awaitable, Callable

import httpx
import websockets
from websockets.asyncio.client import connect as ws_connect

from . import turn_timing
from .activity import is_machine_request

# The headers of the edge request this task handles: the approval routes read the edge-signed card answer from them.
REQUEST_HEADERS: contextvars.ContextVar[dict[str, Any]] = contextvars.ContextVar("tunnel_request_headers", default={})
APPROVAL_PROOF = "x-hermes-approval-proof"

log = logging.getLogger("hermes_cloud.tunnel")

HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer",
    "transfer-encoding", "upgrade", "host", "content-length", "authorization", "cookie",
    "accept-encoding",  # ask the API server for identity bytes so chunks pass through verbatim
}
RESP_DROP = {"connection", "keep-alive", "transfer-encoding", "content-length", "content-encoding"}
ERROR_ENVELOPE_STATUSES = frozenset({409, 429})
_ERROR_CODES = {"rate_limit_exceeded": "rate_limited"}


def normalize_error(status: int, raw: bytes) -> bytes:
    """A gateway error body in OpenAI's shape -> Vixi's ``{error: {code, message, ...}}`` (``type``/``param`` dropped,
    ``rate_limit_exceeded`` -> ``rate_limited``; other fields such as ``run_id`` kept). Anything else: ``raw`` as is."""
    try:
        body = json.loads(raw)
    except ValueError:
        return raw
    err = body.get("error") if isinstance(body, dict) else None
    if not isinstance(err, dict) or not ({"type", "param"} & err.keys() or err.get("code") in _ERROR_CODES):
        return raw
    code = err.get("code") or ("rate_limited" if status == 429 else "conflict")
    out = {k: v for k, v in err.items() if k not in ("type", "param", "code", "message")}
    return json.dumps({**body, "error": {"code": _ERROR_CODES.get(code, code), "message": str(err.get("message") or ""),
                                         **out}}).encode()

# Local handler: (method, path, headers, body) -> (status, headers, body); body is bytes or an async
# iterator of bytes (streamed as data frames, e.g. file downloads).
LocalHandler = Callable[[str, str, dict[str, str], bytes], Awaitable[tuple[int, dict[str, str], Any]]]
# Request-body rewrite before forwarding to Hermes (chat attachments): new body bytes, or a full local
# response (status, headers, body) to answer instead (e.g. 400 unknown attachment).
BodyRewriter = Callable[[str, str, bytes], Awaitable["bytes | tuple[int, dict[str, str], bytes]"]]
# Response-stream filter for chat SSE (education Socratic guard): given (method, path), a wrapper over the upstream
# byte chunks, or None to pass the stream through untouched.
StreamFilter = Callable[[str, str], "Callable[[AsyncIterator[bytes]], AsyncIterator[bytes]] | None"]
UserActivityHook = Callable[[], None]
# Called with (method, path, status) once the gateway answered a forwarded request (before the body streams back):
# deletes and renames go straight to the gateway, so this is how the sidecar learns about them.
ForwardHook = Callable[[str, str, int], None]
HandsHandler = Callable[[dict[str, Any]], Awaitable[None]]
ReadyGate = Callable[[], Awaitable[None]]
_HEALTH = object()  # TunnelClient(ready=...) default: poll the local API's /health

DATA_CHUNK = 64 * 1024
STEER_PATH = re.compile(r"^/v1/runs/([^/]+)/steer$")


def is_user_initiated(method: str, path: str, body: bytes | None = None) -> bool:
    """B4: a prompt, message or approval from a client counts as user activity; reads and
    background reconnects (GET, event streams) do not. Nor does what control sends for an automation run or a
    workflow / teammate task (``activity.is_machine_request``), or a bare chat create: control creates one for each
    such run, and a person's new chat counts with its first message (review-ui-idle-hibernate: every automation held
    the instance for the whole idle window instead of the short background grace)."""
    if method.upper() in ("GET", "HEAD", "OPTIONS"):
        return False
    p = path.split("?", 1)[0]
    if p.startswith("/api/sessions"):
        # POST chat / chat/stream / fork; PATCH title; DELETE.
        if method.upper() == "POST" and p.rstrip("/") == "/api/sessions":
            return False
        return not is_machine_request(body)
    if p == "/v1/runs" or (p.startswith("/v1/runs/") and p.endswith(("/approval", "/stop", "/interrupt", "/steer"))):
        return True
    if p in ("/v1/chat/completions", "/v1/responses"):
        return True
    if p.startswith("/api/jobs"):
        return True
    return False


def is_stream_path(method: str, path: str) -> bool:
    p = path.split("?", 1)[0]
    return method.upper() == "POST" and (p.endswith("/chat/stream") or p == "/v1/runs")


class TunnelClient:
    def __init__(
        self,
        *,
        url: str,
        token: str,
        api_base: str,
        api_key_fn: Callable[[], str],
        local_handler: LocalHandler | None = None,
        on_user_activity: UserActivityHook | None = None,
        on_forwarded: ForwardHook | None = None,
        on_steered: Callable[[str, bytes], None] | None = None,
        on_stream_change: Callable[[str, bool], None] | None = None,
        on_hands: HandsHandler | None = None,
        on_refresh: Callable[[Any], Awaitable[None]] | None = None,
        rewrite_body: BodyRewriter | None = None,
        stream_filter: StreamFilter | None = None,
        dedupe: Callable[[str, str, dict], Any] | None = None,
        turn_origin: Callable[[str, str, dict], Any] | None = None,
        json_filter: Callable[[str, str], Callable[[bytes], bytes] | None] | None = None,
        ping_interval: float = 15.0,
        backoff_min: float = 0.5,
        backoff_max: float = 30.0,
        http: httpx.AsyncClient | None = None,
        ready: ReadyGate | None | object = _HEALTH,
        turn_timers: Any = None,
        connect_retry_s: float = 60.0,
        on_disconnect: Callable[[], None] | None = None,
        on_replaced: Callable[[], None] | None = None,
    ) -> None:
        # The edge keeps ONE tunnel per instance and closes the older one with 4001 "replaced" when a newer container
        # dials in. The replaced side must stop, not redial: redialing evicts the newer one in turn (ping-pong every few
        # seconds, QA-089 after a `docker restart` of a swarm task left two containers on one volume).
        self.on_replaced = on_replaced
        self.replaced = False
        # Readiness gate awaited before the FIRST dial (default: the local API answers /health; None: dial at once).
        # Reconnects only wait for /health, so a network blip is never held up by a boot warm-up that already ran.
        self.ready: ReadyGate | None = self._wait_health if ready is _HEALTH else ready  # type: ignore[assignment]
        self.turn_timers = turn_timers  # warmup.TurnTimers: one "turn timing" line per chat turn
        self.on_disconnect = on_disconnect
        self.connect_retry_s = connect_retry_s
        self.url = url
        self.token = token
        self.api_base = api_base.rstrip("/")
        self.api_key_fn = api_key_fn
        self.local_handler = local_handler
        self.on_user_activity = on_user_activity
        self.on_forwarded = on_forwarded
        self.on_steered = on_steered
        self.on_stream_change = on_stream_change
        self.on_hands = on_hands
        self.on_refresh = on_refresh
        self.rewrite_body = rewrite_body
        self.dedupe = dedupe
        self.turn_origin = turn_origin
        self.json_filter = json_filter
        self.stream_filter = stream_filter
        self.ping_interval = ping_interval
        self.backoff_min = backoff_min
        self.backoff_max = backoff_max
        self.http = http or httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=None, write=60.0, pool=10.0))
        self._ws: Any = None
        # Sending (see send): one frame on the wire at a time. Stream data ("data" frames: chat streams, live screen
        # frames, downloads) queues on _bulk_lock, so at most ONE data frame is ever ahead of a control frame (hands,
        # res / end / err, ping / pong), and it waits while a control frame is waiting.
        self._send_lock = asyncio.Lock()
        self._bulk_lock = asyncio.Lock()
        self._urgent = 0
        self._no_urgent = asyncio.Event()
        self._no_urgent.set()
        self._tasks: dict[str, asyncio.Task] = {}
        self._bg: set[asyncio.Task] = set()   # hands / refresh handlers: the loop only keeps weak references to tasks
        self._stopping = asyncio.Event()
        # Hibernate (gVisor checkpoint/restore; agent.py hibernate_prepare / hibernate_resume): pause() closes the socket
        # cleanly and holds the loop out of dialing; resume() may swap in the rotated instance token and dials at once,
        # cutting short any backoff wait (also one after a 401 with the revoked token, when pause() never ran).
        self.paused = False
        self._pausing = asyncio.Event()    # set while paused (ends a wait for the local API early)
        self._unpaused = asyncio.Event()   # set while not paused (ends the hold)
        self._unpaused.set()
        self._parked = asyncio.Event()     # the loop is holding: no socket open, nothing dialing
        self._wake = asyncio.Event()       # ends a backoff wait early
        self._looping = False
        self._prev_token = ""              # the token resume() replaced, still redacted from logs
        self.connected = asyncio.Event()
        self.connects = 0
        self.last_pong = 0.0

    # ---------------------------------------------------------------- lifecycle
    async def run_forever(self) -> None:
        self._looping = True
        try:
            await self._loop()
        finally:
            self._looping = False

    async def _loop(self) -> None:
        delay = self.backoff_min
        while not self._stopping.is_set():
            if self.paused:
                await self._hold()
                delay = self.backoff_min
                continue
            started = time.monotonic()
            try:
                await self._run_once()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - any failure means reconnect
                (log.info if self.paused else log.warning)("tunnel: connection ended: %s", self._redact(str(exc)))
            finally:
                self.connected.clear()
                await self._cancel_all("tunnel disconnected")
                if self.on_disconnect:
                    try:
                        self.on_disconnect()
                    except Exception:  # noqa: BLE001 - a hook must never stop the reconnect loop
                        log.exception("tunnel: on_disconnect failed")
            if self.replaced:
                log.error("tunnel: replaced by a newer connection for this instance (4001); another container holds it, exiting")
                self._stopping.set()
                if self.on_replaced:
                    try:
                        self.on_replaced()
                    except Exception:  # noqa: BLE001
                        log.exception("tunnel: on_replaced failed")
                break
            if self._stopping.is_set():
                break
            if self.paused:
                continue  # straight to the hold: no backoff, no dial
            if time.monotonic() - started > 30:
                delay = self.backoff_min
            sleep_for = min(self.backoff_max, delay) * (0.5 + random.random() / 2)
            log.info("tunnel: reconnecting in %.1fs", sleep_for)
            if await self._backoff(sleep_for):
                delay = self.backoff_min   # resume(): dial now, with the rotated token
            else:
                delay = min(self.backoff_max, delay * 2)

    async def _backoff(self, seconds: float) -> bool:
        """Wait out a reconnect delay (or a stop). True when pause() / resume() cut it short."""
        if not self._wake.is_set():
            await _first(self._stopping.wait(), self._wake.wait(), timeout=seconds)
        woke = self._wake.is_set()
        self._wake.clear()
        return woke

    async def _hold(self) -> None:
        """Paused: no socket and no dial until resume() (or stop())."""
        log.info("tunnel: paused (hibernating)")
        self._parked.set()
        try:
            await _first(self._stopping.wait(), self._unpaused.wait())
        finally:
            self._parked.clear()
            self._wake.clear()   # resume()'s kick is this dial
        if not self._stopping.is_set():
            log.info("tunnel: resumed, dialing")

    async def pause(self, timeout: float = 20.0) -> bool:
        """Hibernate: close the socket cleanly (4002 "hibernating") and dial nothing until resume(). True once the loop
        holds (or no loop runs); False when it did not get there within ``timeout`` (it is still paused: resume() undoes)."""
        self.paused = True
        self._unpaused.clear()
        self._pausing.set()
        self._wake.set()   # out of a backoff wait, into the hold
        ws = self._ws
        if ws is not None:
            await _close_ws(ws, 4002, "hibernating")
        if not self._looping or self._stopping.is_set():
            return True
        try:
            await asyncio.wait_for(self._parked.wait(), timeout)
        except asyncio.TimeoutError:
            log.warning("tunnel: pause did not settle within %.0fs", timeout)
            return False
        return True

    def resume(self, token: str | None = None) -> None:
        """Undo pause() and dial now, skipping any backoff wait. ``token``: the rotated instance token; a socket still open
        on the previous one is closed, so the loop redials with the new one at once. Never waits for the connection."""
        rotated = bool(token) and token != self.token
        if rotated:
            self._prev_token, self.token = self.token, str(token)
        self.paused = False
        self._pausing.clear()
        self._wake.set()
        self._unpaused.set()
        ws = self._ws
        if rotated and ws is not None:
            self._background(_close_ws(ws, 1000, "token rotated", timeout=2.0))

    def _redact(self, text: str) -> str:
        return _redact(_redact(text, self.token), self._prev_token)

    async def stop(self) -> None:
        self._stopping.set()
        await self._cancel_all("shutting down")
        ws = self._ws
        if ws is not None:
            try:
                await ws.close()
            except Exception:  # noqa: BLE001
                pass
        await self.http.aclose()

    async def _await_local_ready(self) -> None:
        """Dial the edge only once the local Hermes API is ready, so the edge keeps holding requests ("Waking Vixi…")
        during boot instead of getting connection errors."""
        if self.ready is None:
            return
        await (self.ready() if self.connects == 0 else self._wait_health())

    async def _wait_health(self) -> None:
        t0 = time.monotonic()
        while not self._stopping.is_set() and not self.paused:
            try:
                r = await self.http.get(self.api_base + "/health", headers={"Authorization": f"Bearer {self.api_key_fn()}"}, timeout=3.0)
                if r.status_code < 500:
                    log.info("tunnel: local API ready after %.1fs", time.monotonic() - t0)
                    return
            except (httpx.TransportError, OSError):
                pass
            try:
                await asyncio.wait_for(self._stopping.wait(), timeout=0.25)
            except asyncio.TimeoutError:
                pass

    async def _run_once(self) -> None:
        if self.paused:
            return
        ready = await _first(self._await_local_ready(), self._pausing.wait(), want=0)
        if not ready or self.paused:
            return   # paused while waiting for the local API
        dialed = self.token
        headers = {"Authorization": f"Instance {dialed}"}
        async with ws_connect(
            self.url, additional_headers=headers, max_size=32 * 1024 * 1024, open_timeout=15,
            # One keepalive per direction (round 2b): the JSON ping below (pong timeout -> reconnect) is ours; a protocol
            # ping on top doubled the frames of every idle instance.
            ping_interval=None, close_timeout=5,
        ) as ws:
            if self.paused or self.token != dialed:   # pause() / resume(new token) came while dialing
                await _close_ws(ws, *((4002, "hibernating") if self.paused else (1000, "token rotated")))
                return
            self._ws = ws
            self.connects += 1
            self.last_pong = time.monotonic()
            self.connected.set()
            log.info("tunnel: connected (%d)", self.connects)
            pinger = asyncio.create_task(self._pinger())
            try:
                async for raw in ws:
                    await self._on_frame(raw)
            finally:
                pinger.cancel()
                self._ws = None
                if ws.close_code == 4001:
                    self.replaced = True

    async def _pinger(self) -> None:
        # The only keepalive now (no protocol ping): the pong check must run even while a send is stuck on a dead TCP
        # path (a download filling the write buffer holds _send_lock), so the ping goes out in the background and the
        # close is abandoned for an abort when it cannot complete.
        sending: asyncio.Task | None = None
        try:
            while True:
                await asyncio.sleep(self.ping_interval)
                if time.monotonic() - self.last_pong > self.ping_interval * 3 + 5:
                    log.warning("tunnel: no pong for %.0fs, reconnecting", time.monotonic() - self.last_pong)
                    ws = self._ws
                    if ws is not None:
                        try:
                            await asyncio.wait_for(ws.close(code=4000, reason="pong timeout"), timeout=5)
                        except Exception:  # noqa: BLE001 - stuck or already broken: drop the connection
                            transport = getattr(ws, "transport", None)
                            if transport is not None:
                                transport.abort()
                    return
                if sending is None or sending.done():
                    sending = asyncio.create_task(self._safe_send({"t": "ping"}))
        finally:
            if sending is not None and not sending.done():
                sending.cancel()

    # ---------------------------------------------------------------- frames
    async def send(self, frame: dict[str, Any]) -> None:
        ws = self._ws
        if ws is None:
            raise ConnectionError("tunnel not connected")
        data = json.dumps(frame, separators=(",", ":"))
        if frame.get("t") == "data":
            # Stream data never delays a hands or control frame by more than the one frame already on the wire. A slow
            # consumer only slows its own stream: each stream awaits its send before it produces the next chunk, so
            # nothing queues here (the live screen stream then skips to its newest frame, screen_view.stream).
            async with self._bulk_lock:
                while self._urgent:
                    await self._no_urgent.wait()
                async with self._send_lock:
                    await ws.send(data)
            return
        self._urgent += 1
        self._no_urgent.clear()
        try:
            async with self._send_lock:
                await ws.send(data)
        finally:
            self._urgent -= 1
            if not self._urgent:
                self._no_urgent.set()

    async def _safe_send(self, frame: dict[str, Any]) -> bool:
        try:
            await self.send(frame)
            return True
        except Exception:  # noqa: BLE001
            return False

    async def _on_frame(self, raw: str | bytes) -> None:
        try:
            frame = json.loads(raw)
        except ValueError:
            log.warning("tunnel: dropping non-JSON frame")
            return
        if not isinstance(frame, dict):
            return
        t = frame.get("t")
        if t == "ping":
            await self._safe_send({"t": "pong"})
        elif t == "pong":
            self.last_pong = time.monotonic()
        elif t == "req":
            rid = str(frame.get("id", ""))
            if not rid:
                return
            old = self._tasks.pop(rid, None)
            if old:
                old.cancel()
            task = asyncio.create_task(self._handle_req(rid, frame))
            self._tasks[rid] = task
            task.add_done_callback(lambda _t, rid=rid: self._tasks.pop(rid, None) if self._tasks.get(rid) is _t else None)
        elif t == "cancel":
            task = self._tasks.pop(str(frame.get("id", "")), None)
            if task:
                task.cancel()
        elif t == "hands":
            if self.on_hands:
                self._background(self.on_hands(frame))
        elif t == "refresh":
            if self.on_refresh:
                self._background(self.on_refresh(frame.get("what")))
        # Any other frame type is ignored for forward compatibility. Any inbound frame proves liveness.
        self.last_pong = time.monotonic()

    def _background(self, coro: Any) -> None:
        """Run a frame handler on its own (it must not hold up the read loop), kept referenced until it ends."""
        task = asyncio.create_task(coro)
        self._bg.add(task)
        task.add_done_callback(self._bg_done)

    def _bg_done(self, task: asyncio.Task) -> None:
        self._bg.discard(task)
        if not task.cancelled() and task.exception() is not None:
            log.warning("tunnel: frame handler failed: %s", self._redact(repr(task.exception())))

    async def _cancel_all(self, reason: str) -> None:
        tasks = list(self._tasks.values())
        self._tasks.clear()
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    # ---------------------------------------------------------------- requests
    async def _handle_req(self, rid: str, frame: dict[str, Any]) -> None:
        method = str(frame.get("method") or "GET").upper()
        path = str(frame.get("path") or "/")
        if not path.startswith("/"):
            path = "/" + path
        headers_in = frame.get("headers") or {}
        REQUEST_HEADERS.set(headers_in if isinstance(headers_in, dict) else {})
        try:
            body = base64.b64decode(frame["body"]) if frame.get("body") else b""
        except (ValueError, TypeError):
            await self._safe_send({"t": "err", "id": rid, "message": "invalid body encoding"})
            return
        stream_marked = False
        release: _Claims | None = None
        timer: Any = None
        try:
            claims: list[Any] = []
            if self.dedupe:
                verdict = self.dedupe(method, path, headers_in)
                if verdict and verdict[0] == "reply":
                    await self._send_local(rid, verdict[1], verdict[2], verdict[3])
                    return
                if verdict and verdict[0] == "run":
                    claims.append(verdict[1])
            if self.turn_origin and not path.startswith("/hermes-cloud"):
                try:
                    turn = self.turn_origin(method, path, headers_in)
                except Exception as exc:  # noqa: BLE001 - recording who sent a turn must never block the turn
                    log.warning("tunnel: turn origin failed: %s", exc)
                    turn = None
                if turn is not None:
                    claims.append(turn)
            release = _Claims(claims) if claims else None
            if is_user_initiated(method, path, body) and self.on_user_activity:
                self.on_user_activity()
            if path.startswith("/hermes-cloud/") or path == "/hermes-cloud":
                await self._handle_local(rid, method, path, headers_in, body)
                return
            if self.turn_timers is not None and is_stream_path(method, path):
                timer = self.turn_timers.start(path, body)
            if self.rewrite_body:
                rewritten = await self.rewrite_body(method, path, body)
                if isinstance(rewritten, tuple):
                    if release:
                        release.release()  # refused before Vixi saw it (e.g. a bad attachment): the retry must run
                    await self._send_local(rid, *rewritten)
                    return
                body = rewritten
            if is_stream_path(method, path) and self.on_stream_change:
                self.on_stream_change(rid, True)
                stream_marked = True
            await self._forward(rid, method, path, headers_in, body, release, timer)
        except asyncio.CancelledError:
            if release:
                release.release()
            # Cancelled by the edge or by disconnect; closing the upstream stream lets Hermes see the
            # client go away. No frame is sent back for an edge cancel.
            raise
        except Exception as exc:  # noqa: BLE001
            log.warning("tunnel: request %s %s failed: %s", method, path, exc)
            if release:
                release.release()
            await self._safe_send({"t": "err", "id": rid, "message": f"{type(exc).__name__}: {exc}"[:500]})
        finally:
            if stream_marked and self.on_stream_change:
                self.on_stream_change(rid, False)
            if timer is not None:
                timer.finish()

    async def _handle_local(self, rid: str, method: str, path: str, headers: dict, body: bytes) -> None:
        if not self.local_handler:
            status, hdrs, out = 404, {"content-type": "application/json"}, b'{"error":{"code":"not_found","message":"no local handler"}}'
        else:
            status, hdrs, out = await self.local_handler(method, path, headers, body)
        await self._send_local(rid, status, hdrs, out)

    async def _send_local(self, rid: str, status: int, hdrs: dict[str, str], out: Any) -> None:
        await self.send({"t": "res", "id": rid, "status": status, "headers": hdrs})
        if isinstance(out, (bytes, bytearray)):
            for i in range(0, len(out), DATA_CHUNK):
                await self.send({"t": "data", "id": rid, "b64": base64.b64encode(out[i:i + DATA_CHUNK]).decode()})
        elif out is not None:
            try:
                async for chunk in out:
                    for i in range(0, len(chunk), DATA_CHUNK):
                        await self.send({"t": "data", "id": rid, "b64": base64.b64encode(chunk[i:i + DATA_CHUNK]).decode()})
            finally:
                aclose = getattr(out, "aclose", None)
                if aclose:
                    await aclose()
        await self.send({"t": "end", "id": rid})

    async def _forward(self, rid: str, method: str, path: str, headers_in: dict, body: bytes, release: Any = None,
                       timer: Any = None) -> None:
        # X-Vixi-* are set only by the agent itself (e.g. X-Vixi-Via: auto on an answer Auto gave): never from a client.
        headers = {str(k): str(v) for k, v in headers_in.items()
                   if str(k).lower() not in HOP_BY_HOP and not str(k).lower().startswith("x-vixi-")}
        t_start = time.monotonic()
        headers["Accept-Encoding"] = "identity"  # httpx would otherwise ask for gzip
        key = self.api_key_fn()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        req = self.http.build_request(method, self.api_base + path, headers=headers, content=body or None)
        deadline = time.monotonic() + self.connect_retry_s
        while True:
            try:
                resp = await self.http.send(req, stream=True)
                break
            except (httpx.ConnectError, httpx.RemoteProtocolError):
                # Local API restarting (e.g. config reload): retry for a while instead of failing the user.
                if time.monotonic() > deadline:
                    raise
                await asyncio.sleep(0.5)
                req = self.http.build_request(method, self.api_base + path, headers=headers, content=body or None)
        if self.on_forwarded:
            try:
                self.on_forwarded(method.upper(), path, resp.status_code)
            except Exception as exc:  # noqa: BLE001 - a hook must never break a request
                log.warning("tunnel: forward hook failed: %s", exc)
        if self.on_steered and method.upper() == "POST" and resp.status_code < 300:
            m = STEER_PATH.match(path.split("?", 1)[0])
            if m:
                try:
                    self.on_steered(m.group(1), body)   # QA-168: the other devices show the steer now
                except Exception as exc:  # noqa: BLE001
                    log.warning("tunnel: steer hook failed: %s", exc)
        try:
            if release:
                if resp.status_code >= 400:
                    release.release()  # Vixi refused it: the client's retry must run
                else:
                    release.accept()
            if timer is not None:
                timer.headers(resp.status_code)
            out_headers = {k: v for k, v in resp.headers.items() if k.lower() not in RESP_DROP}
            if resp.status_code in ERROR_ENVELOPE_STATUSES and "application/json" in resp.headers.get("content-type", ""):
                # The gateway answers some refusals in OpenAI's error shape ({error:{message,type,param,code}}, code
                # "rate_limit_exceeded"); every other Vixi API error is {error:{code,message}}. Clients switch on code.
                raw = await resp.aread()
                out = normalize_error(resp.status_code, raw)
                if out is not raw and resp.status_code == 429:
                    out_headers = {k: v for k, v in out_headers.items() if k.lower() != "retry-after"}
                    out_headers["retry-after"] = resp.headers.get("retry-after") or "2"
                await self.send({"t": "res", "id": rid, "status": resp.status_code, "headers": out_headers})
                if out:
                    await self.send({"t": "data", "id": rid, "b64": base64.b64encode(out).decode()})
                await self.send({"t": "end", "id": rid})
                return
            await self.send({"t": "res", "id": rid, "status": resp.status_code, "headers": out_headers})
            jf = None
            if self.json_filter and resp.status_code == 200 and "application/json" in resp.headers.get("content-type", ""):
                try:
                    jf = self.json_filter(method, path)
                except Exception as exc:  # noqa: BLE001
                    log.warning("tunnel: json filter failed: %s", exc)
            if jf:
                raw = await resp.aread()
                try:
                    out = jf(raw)
                except Exception as exc:  # noqa: BLE001 - a broken filter passes the original through
                    log.warning("tunnel: json filter failed: %s", exc)
                    out = raw
                for i in range(0, len(out), DATA_CHUNK):
                    await self.send({"t": "data", "id": rid, "b64": base64.b64encode(out[i:i + DATA_CHUNK]).decode()})
                await self.send({"t": "end", "id": rid})
                return
            source: AsyncIterator[bytes] = resp.aiter_raw()
            if self.stream_filter and resp.status_code == 200 and "text/event-stream" in resp.headers.get("content-type", ""):
                try:
                    wrap = self.stream_filter(method, path)
                except Exception as exc:  # noqa: BLE001 - a broken filter must not break the chat
                    log.warning("tunnel: stream filter failed: %s", exc)
                    wrap = None
                if wrap:
                    source = wrap(source)
            if timer is not None:
                source = timer.wrap(source)  # counts the deltas the client gets (after the edu filter)
            if is_stream_path(method, path) and resp.status_code == 200 and "text/event-stream" in resp.headers.get("content-type", ""):
                source = turn_timing.timed(source, turn_timing.session_of(path), t_start, int((time.monotonic() - t_start) * 1000))
            try:
                async for chunk in source:
                    if not chunk:
                        continue
                    for i in range(0, len(chunk), DATA_CHUNK):
                        await self.send({"t": "data", "id": rid, "b64": base64.b64encode(chunk[i:i + DATA_CHUNK]).decode()})
            finally:
                aclose = getattr(source, "aclose", None)
                if aclose:
                    await aclose()
            await self.send({"t": "end", "id": rid})
        finally:
            await resp.aclose()


class _Claims:
    """Every claim of one request (duplicate check, turn origin), accepted or released together."""

    def __init__(self, claims: list[Any]) -> None:
        self._claims = claims

    def accept(self) -> None:
        for c in self._claims:
            try:
                c.accept()
            except Exception as exc:  # noqa: BLE001
                log.warning("tunnel: claim accept failed: %s", exc)

    def release(self) -> None:
        for c in self._claims:
            try:
                c.release()
            except Exception as exc:  # noqa: BLE001
                log.warning("tunnel: claim release failed: %s", exc)


def _redact(text: str, secret: str) -> str:
    return text.replace(secret, "***") if secret else text


async def _close_ws(ws: Any, code: int, reason: str, timeout: float = 5.0) -> None:
    """Close cleanly, or drop the connection when the close cannot complete (a dead TCP path)."""
    try:
        await asyncio.wait_for(ws.close(code=code, reason=reason), timeout=timeout)
    except Exception:  # noqa: BLE001 - stuck or already broken
        transport = getattr(ws, "transport", None)
        if transport is not None:
            transport.abort()


async def _first(*aws: Awaitable[Any], timeout: float | None = None, want: int | None = None) -> bool:
    """Run ``aws`` until the first one ends (or ``timeout``); cancel the rest. ``want``: True only when that index ended
    first (its exception, if any, is raised); otherwise True when any ended."""
    tasks = [asyncio.ensure_future(a) for a in aws]
    try:
        done, _ = await asyncio.wait(tasks, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for t in tasks:
            if not t.done():
                t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    if want is None:
        return bool(done)
    t = tasks[want]
    if t in done:
        t.result()
        return True
    return False
