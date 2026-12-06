"""`vixi-node run`: keep a WebSocket to the edge, register over `hands`, heartbeat, and serve HNP calls.

Three layers with separate lifetimes, so a failure in one never takes another down:

* the process (`run_forever`): the token refresher, the running tool calls and their finished results. These outlive a socket.
* the connect loop: one socket after another, with a backoff chosen by how the last one ended.
* a session (`_session`): one socket. Its writer, reader, heartbeat, config watch and registration end with it.

A dropped socket does not cancel the tools (except `computer.*`: nobody is watching the screen). They keep running for
`RECONNECT_GRACE_S`; a result that finishes meanwhile is kept and sent as a `tool.result` notification once the next socket
has registered (`node.register` says `resume: true` so the instance holds the calls that long).
"""

from __future__ import annotations

import asyncio
import collections
import contextlib
import itertools
import json
import logging
import random
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import httpx
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidStatus, WebSocketException

from hermes_node.control import REFRESH_MARGIN_S, ControlError, Revoked, TokenManager, require_secure_url
from hermes_node.hnp import INTERNAL, Dispatcher, dumps_wire
from hermes_node.store import write_private

log = logging.getLogger("hermes_node.runtime")

HEARTBEAT_S = 30.0
PING_S = 20.0
MAX_MSGS_PER_S = 40  # edge closes a socket above 50 frames/s (SOCKET_MSG_PER_SEC)
EXIT_REVOKED = 3

RECONNECT_GRACE_S = 45.0    # how long tools keep running with no registered socket (the instance holds their calls as long)
RESULT_BUFFER_MAX = 32      # finished results kept for a replay
RESULT_TTL_S = 120.0
RESEND_WINDOW_S = 45.0      # a socket that died without a close frame may have swallowed what was sent this shortly before
STABLE_S = 30.0             # a session registered this long resets the reconnect backoff
BACKOFF_MIN_S, BACKOFF_MAX_S = 1.0, 30.0
EDGE_RESTART_WINDOW_S, EDGE_RESTART_BACKOFF_S = 120.0, 4.0   # after a 1001/1012 close: retries stay short this long
SLOW_CLOSE_S = 5.0          # least wait after the edge said "too many messages" (1008), "too big" (1009) or HTTP 429
REGISTER_RETRY_S = (2.0, 4.0, 8.0)
WAKE_JUMP_S = 30.0          # the clocks disagree by more than this after a tick: the computer slept
CLOCK_TICK_S = 5.0
MAX_FRAME_BYTES = 1_000_000     # the edge's limit is 1 MiB of UTF-8
OUT_MAX_FRAMES = 512            # queued frames other than live output
OUT_MAX_STREAM_CHARS = 2 * 1024 * 1024   # queued live output; older output is skipped beyond this (the result still has it)
STREAM_FRAME_CHARS = 96 * 1024  # live output of one call is merged up to this much per frame when the socket is backed up

LINK_FILE = "link.json"


def ws_url(edge_url: str) -> str:
    """wss:// for the edge. Plain ws:// only to this computer itself (development): InsecureUrl otherwise."""
    u = require_secure_url(edge_url, "edge address").rstrip("/")
    if u.startswith("https://"):
        u = "wss://" + u[len("https://"):]
    elif u.startswith("http://"):
        u = "ws://" + u[len("http://"):]
    return u + "/v1/connect"


class _RateLimiter:
    def __init__(self, per_s: int):
        self.per_s = per_s
        self.window: list[float] = []

    async def wait(self) -> None:
        while True:
            now = time.monotonic()
            self.window = [t for t in self.window if now - t < 1.0]
            if len(self.window) < self.per_s:
                self.window.append(now)
                return
            await asyncio.sleep(1.0 - (now - self.window[0]) + 0.005)


def _hands(body: dict[str, Any]) -> dict[str, Any]:
    return {"ch": "hands", "kind": "rpc", "body": body}


class Outbox:
    """What one socket still has to send. Answers, registration, heartbeats and approvals go first; live terminal output
    (`tool.stream`) goes when nothing else waits, merged per call while it queues, and the oldest of it is skipped when too much
    piles up. Bounded: `put` says False when full instead of growing."""

    def __init__(self, max_frames: int = OUT_MAX_FRAMES, max_stream_chars: int = OUT_MAX_STREAM_CHARS):
        self.max_frames, self.max_stream_chars = max_frames, max_stream_chars
        self._first: collections.deque[tuple[dict[str, Any], Any]] = collections.deque()
        self._stream: collections.deque[list[Any]] = collections.deque()    # [call_id, stream, [chunks], chars]
        self._tail: dict[str, list[Any]] = {}       # call_id -> its newest queued entry (the one a new chunk may join)
        self._skipped: set[str] = set()
        self._stream_chars = 0
        self._ready = asyncio.Event()

    def __len__(self) -> int:
        return len(self._first) + len(self._stream)

    def put(self, frame: dict[str, Any], tag: Any = None) -> bool:
        if len(self._first) >= self.max_frames:
            return False
        self._first.append((frame, tag))
        self._ready.set()
        return True

    def put_stream(self, call_id: str, stream: str, chunk: str) -> None:
        tail = self._tail.get(call_id)
        if tail is not None and tail[1] == stream and tail[3] + len(chunk) <= STREAM_FRAME_CHARS:
            tail[2].append(chunk)
            tail[3] += len(chunk)
        else:
            tail = self._tail[call_id] = [call_id, stream, [chunk], len(chunk)]
            self._stream.append(tail)
        self._stream_chars += len(chunk)
        while self._stream_chars > self.max_stream_chars and len(self._stream) > 1:
            old = self._stream.popleft()
            self._stream_chars -= old[3]
            self._skipped.add(old[0])
            if self._tail.get(old[0]) is old:
                del self._tail[old[0]]
        self._ready.set()

    async def get(self) -> tuple[dict[str, Any], Any]:
        while True:
            if self._first:
                return self._first.popleft()
            if self._stream:
                call_id, stream, chunks, chars = self._stream.popleft()
                if (tail := self._tail.get(call_id)) is not None and tail[2] is chunks:
                    del self._tail[call_id]
                self._stream_chars -= chars
                chunk = "".join(chunks)
                if call_id in self._skipped:
                    self._skipped.discard(call_id)
                    chunk = "\n[some earlier live output was skipped; the result has it]\n" + chunk
                return _hands({"jsonrpc": "2.0", "method": "tool.stream",
                               "params": {"call_id": call_id, "stream": stream, "chunk": chunk}}), None
            self._ready.clear()
            await self._ready.wait()


@dataclass
class _Done:
    """A finished tool call until its result has safely reached the instance."""
    call_id: str
    rpc_id: Any                 # id of the tool.invoke request (None: it was a notification)
    has_id: bool
    body: dict[str, Any]        # {"result": payload} or {"error": {code, message}}
    at: float                   # monotonic
    sent_at: float | None = None
    replay: bool = False        # owed to the instance as a `tool.result` after the next register


class LinkState:
    """`<home>/link.json`: what the connection is doing, for the apps and `vixi-node status` (atomic, at most one write a second)."""

    def __init__(self, path: Path | None, seconds_left: Callable[[], float]):
        self.path, self.seconds_left = path, seconds_left
        self.data: dict[str, Any] = {"state": "stopped", "since": int(time.time()), "registered": False, "instance_status": None,
                                     "last_close_code": None, "last_error": None, "next_retry_s": None}
        self._written = 0.0
        self._timer: asyncio.TimerHandle | None = None

    def update(self, **changes: Any) -> None:
        changed = False
        for k, v in changes.items():
            if self.data.get(k) != v:
                if k == "state":
                    self.data["since"] = int(time.time())
                self.data[k] = v
                changed = True
        if not changed or self.path is None:
            return
        gap = time.monotonic() - self._written
        if gap >= 1.0:
            self.flush()
        elif self._timer is None:
            try:
                self._timer = asyncio.get_running_loop().call_later(1.0 - gap, self.flush)
            except RuntimeError:
                self.flush()

    def snapshot(self) -> dict[str, Any]:
        return {**self.data, "token_seconds_left": round(self.seconds_left())}

    def flush(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        if self.path is None:
            return
        self._written = time.monotonic()
        try:
            write_private(self.path, json.dumps(self.snapshot()) + "\n")
        except OSError as e:
            log.debug("could not write %s: %s", self.path.name, type(e).__name__)


class NodeRuntime:
    def __init__(self, edge_url: str, tokens: TokenManager, dispatcher: Dispatcher, *,
                 heartbeat_s: float = HEARTBEAT_S, ping_s: float = PING_S,
                 on_event: Callable[[str, dict[str, Any]], None] | None = None):
        self.url = ws_url(edge_url)
        self.tokens = tokens
        self.dispatcher = dispatcher
        dispatcher.notify = self._notify
        dispatcher.resume = True
        self.heartbeat_s, self.ping_s = heartbeat_s, ping_s
        self.on_event = on_event or (lambda kind, data: None)
        self._out: Outbox | None = None
        self._ids = itertools.count(1)
        self._pending: dict[str, asyncio.Future[Any]] = {}
        self.registered = False
        self._advertised: list[str] | None = None  # workspaces sent in the last node.register
        self.instance_status: str | None = None
        self._stop = asyncio.Event()
        self._tasks: set[asyncio.Task[Any]] = set()                 # this session's helpers; cancelled with the socket
        self._free_tasks: set[asyncio.Task[Any]] = set()            # local-link work; outlives edge sockets
        self.config_watch_s = 1.0
        self._register_task: asyncio.Task[Any] | None = None
        self._register_inflight: asyncio.Task[Any] | None = None     # _spawn_register
        self._register_dirty = False     # a change arrived while a registration was in flight
        self._dirty_refresh = False
        self._last_params: dict[str, Any] | None = None
        # tunables (tests shorten them)
        self.grace_s, self.stable_s = RECONNECT_GRACE_S, STABLE_S
        self.backoff_min_s, self.backoff_max_s, self.slow_close_s = BACKOFF_MIN_S, BACKOFF_MAX_S, SLOW_CLOSE_S
        self.register_retry_s: tuple[float, ...] = REGISTER_RETRY_S
        self.wake_jump_s, self.clock_tick_s = WAKE_JUMP_S, CLOCK_TICK_S
        self.resend_window_s = RESEND_WINDOW_S
        # calls outlive a socket
        self._calls: dict[str, tuple[asyncio.Task[Any], str]] = {}  # call_id -> (task, tool) while running
        self._done: collections.OrderedDict[str, _Done] = collections.OrderedDict()
        self._grace: asyncio.Task[Any] | None = None
        # session bookkeeping
        self._kicked = asyncio.Event()
        self._kick_reason: str | None = None
        self._retry_now = asyncio.Event()       # reconnect_now(): skip the rest of the backoff
        self._registered_at: float | None = None
        self._register_tries = 0
        self._register_retry: asyncio.Task[Any] | None = None
        self._socket_token: str | None = None   # the access token the open socket last authenticated with
        self._revoked: str | None = None
        # Local hands link (local_hands.py): requests that came from this computer's own runner, answered there.
        self._local_rids: dict[Any, Any] = {}     # rpc id of a request that came over the local link -> Peer
        self._local_calls: dict[str, Any] = {}    # call_id of a tool.invoke that came over the local link -> Peer
        # The runner's lease check after a wake (runner.DeviceRunner.local_gate; cli wires it): awaited per local tool call.
        self.local_gate: Callable[[], Any] | None = None
        self._local_pending: dict[str, asyncio.Future[Any]] = {}
        self.local_peers: set[Any] = set()
        self.on_registered: Callable[[Any], Any] | None = None   # helper_host.HelperHost.on_reconnect(node.register answer)
        self.on_disconnected: Callable[[float], None] | None = None  # helper_host.HelperHost.on_disconnect
        self._asleep_since: float | None = None   # wall clock just before a sleep the heartbeat noticed (wake kick)
        home = getattr(getattr(dispatcher, "cfg", None), "home", None)
        self.link = LinkState(Path(home) / LINK_FILE if home else None, tokens.seconds_left)

    def reconnect_now(self) -> None:
        """Skip what is left of the reconnect backoff and start again from the shortest one (the runner just reached control
        after an outage while this socket still waits out a backoff grown during it)."""
        self._retry_now.set()

    async def reconnect_and_wait(self, timeout: float) -> bool:
        """reconnect_now() unless registered, then wait up to `timeout` s for a registered edge socket. True when there is one."""
        if self._out is None:       # connected but not registered yet: registering already; nothing to skip (and a flag
            self.reconnect_now()    # left set would cut the backoff of some later, unrelated drop)
        end = time.monotonic() + timeout
        while not (self._out is not None and self.registered):
            if self._stop.is_set() or time.monotonic() >= end:
                return False
            await asyncio.sleep(0.25)
        return True

    def stop(self) -> None:
        self._stop.set()

    def revoke(self, reason: str) -> None:
        """Another part of this node (the runner's heartbeat) learned the device was removed: end the session and exit as
        revoked, the same way an edge 4003 does (revoked.json, exit 0 from `run`)."""
        self._revoked = reason
        self._kick("revoked")

    # ------------------------------------------------------------ sending
    def _send_frame(self, frame: dict[str, Any], tag: Any = None) -> bool:
        """Queue a frame on the open socket. False when there is none, or its queue is full (the socket is then dropped:
        something this far behind is not coming back)."""
        out = self._out
        if out is None:
            return False
        if not out.put(frame, tag):
            self._kick("outbox_full")
            return False
        return True

    async def drain_room(self) -> bool:
        """Wait until the open socket's queue is at most half full (a burst sender lets the writer catch up instead of
        overflowing it, which drops the socket: outbox_full). False when there is no socket (stop sending)."""
        while (out := self._out) is not None and len(out) >= out.max_frames // 2:
            await asyncio.sleep(0.02)
        return self._out is not None

    def _send_rpc(self, body: dict[str, Any], tag: Any = None) -> bool:
        peer = self._local_route(body)
        if peer is not None and peer.send(_hands(body)):
            if isinstance(tag, _Done):
                tag.sent_at = time.monotonic()
            return True
        return self._send_frame(_hands(body), tag)

    # ------------------------------------------------------------ local hands link
    def _local_route(self, body: dict[str, Any]) -> Any:
        """The local peer a frame belongs to: the answer to a request it sent, or a stream/result of a call it started."""
        if not (self._local_rids or self._local_calls):
            return None
        if "method" not in body and "id" in body:
            return self._local_rids.pop(body.get("id"), None)
        if body.get("method") in ("tool.stream", "tool.result"):
            cid = (body.get("params") or {}).get("call_id")
            return self._local_calls.get(cid) if isinstance(cid, str) else None
        return None

    async def on_local_frame(self, f: dict[str, Any], peer: Any) -> None:
        body = f["body"]
        gate = self.local_gate
        if gate is not None and body.get("method") == "tool.invoke":
            # H1: after a wake the runner checks its lease first; the call waits for that (in its own task, so the
            # link keeps reading) and is refused if the cloud took over, never run past the edge's generation fence.
            self._spawn(self._gated_local(body, peer, gate))
            return
        await self._on_local_frame(body, peer)

    async def _gated_local(self, body: dict[str, Any], peer: Any, gate: Any) -> None:
        try:
            ok = await gate()
        except Exception:  # noqa: BLE001 - a broken gate must not run calls unchecked
            log.exception("local gate failed")
            ok = False
        if ok:
            await self._on_local_frame(body, peer)
            return
        log.info("refused a tool call from this computer's runtime: it no longer holds the run (woke after the cloud took over)")
        p = body.get("params") if isinstance(body.get("params"), dict) else {}
        res = {"call_id": p.get("call_id"), "ok": False, "truncated": False, "result": {"error": {
            "code": "superseded", "message": "This computer slept and Vixi moved on; this step did not run here."}}}
        peer.send(_hands({"jsonrpc": "2.0", "id": body["id"], "result": res} if "id" in body
                         else {"jsonrpc": "2.0", "method": "tool.result", "params": res}))

    async def _on_local_frame(self, body: dict[str, Any], peer: Any) -> None:
        if "method" in body:
            p = body.get("params") if isinstance(body.get("params"), dict) else {}
            if "id" in body:
                self._local_rids[body["id"]] = peer
            cid = p.get("call_id")
            if body.get("method") == "tool.invoke" and isinstance(cid, str) and cid:
                self._local_calls[cid] = peer
            self._serve(body)
            return
        rid = body.get("id")
        fut = self._local_pending.get(rid) if isinstance(rid, str) else None
        if fut and not fut.done():
            if "error" in body:
                err = body["error"] or {}
                fut.set_exception(HnpError(err.get("code"), err.get("message", "")))
            else:
                fut.set_result(body.get("result"))

    async def request_local(self, peer: Any, method: str, params: dict[str, Any], timeout: float = 10.0) -> Any:
        rid = f"l{next(self._ids)}"
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._local_pending[rid] = fut
        try:
            if not peer.send(_hands({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})):
                raise ConnectionError("local link closed")
            return await asyncio.wait_for(fut, timeout)
        finally:
            self._local_pending.pop(rid, None)

    async def on_local_connect(self, peer: Any) -> None:
        """The runner's sidecar connected: register here too, so it knows this node even while the edge is unreachable."""
        self.local_peers.add(peer)
        self._spawn_free(self._local_register(peer))

    def _spawn_free(self, coro: Any) -> None:
        t = asyncio.create_task(coro)       # not a session task: the local link does not depend on the edge socket
        self._free_tasks.add(t)
        t.add_done_callback(self._free_tasks.discard)

    async def _local_register(self, peer: Any) -> None:
        try:
            if self.dispatcher.computer_summary is None:
                await self.dispatcher.refresh_computer()
            await self.request_local(peer, "node.register", self._with_owed(self.dispatcher.register_params()))
        except (HnpError, asyncio.TimeoutError, ConnectionError) as e:
            log.info("local register failed (%s)", e)
            return
        while not peer.closed:
            await asyncio.sleep(self.heartbeat_s)
            if peer.closed:
                break
            calls = sorted(self.dispatcher.running)
            try:
                await self.request_local(peer, "node.heartbeat", {"node_id": self.dispatcher.cfg.node_id,
                                                                  "running": len(calls), "calls": calls})
            except HnpError as e:
                if "not registered" in (e.message or ""):
                    with contextlib.suppress(HnpError, asyncio.TimeoutError, ConnectionError):
                        await self.request_local(peer, "node.register", self._with_owed(self.dispatcher.register_params()))
            except (asyncio.TimeoutError, ConnectionError):
                pass
        self.local_peers.discard(peer)

    async def _notify(self, method: str, params: dict[str, Any]) -> None:
        if method == "tool.stream" and isinstance(params.get("call_id"), str):
            peer = self._local_calls.get(params["call_id"])
            if peer is not None and peer.send(_hands({"jsonrpc": "2.0", "method": method, "params": params})):
                return
        # a structured event (coder.event carries `event`, not `chunk`) must go whole and in order: the stream queue merges
        # and skips plain text chunks, which would turn every coding-agent event into an empty string
        if method == "tool.stream" and self._out is not None and isinstance(params.get("call_id"), str) and "event" not in params:
            self._out.put_stream(params["call_id"], str(params.get("stream", "stdout")), str(params.get("chunk", "")))
            return
        self._send_rpc({"jsonrpc": "2.0", "method": method, "params": params})

    async def request(self, method: str, params: dict[str, Any], timeout: float = 15.0) -> Any:
        """Send a JSON-RPC request to the instance; returns the result or raises HnpError(code, message)."""
        rid = f"n{next(self._ids)}"
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[rid] = fut
        try:
            if not self._send_rpc({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}):
                raise ConnectionError("not connected")
            return await asyncio.wait_for(fut, timeout)
        finally:
            self._pending.pop(rid, None)

    async def _writer(self, ws: ClientConnection, out: Outbox) -> None:
        rl = _RateLimiter(MAX_MSGS_PER_S)
        while True:
            frame, tag = await out.get()
            try:
                data = dumps_wire(frame)
            except (TypeError, ValueError) as e:     # not JSON: nothing a retry would fix
                log.error("dropped an outgoing %s frame that could not be encoded (%s)", frame.get("ch"), type(e).__name__)
                if isinstance(tag, _Done):
                    tag.sent_at = time.monotonic()
                continue
            if len(data.encode("utf-8")) > MAX_FRAME_BYTES:
                # Tool results are already cut to size (hnp.fit_result); this is the last line of defence, because one
                # oversized frame makes the edge close the socket (1009) and every running call with it.
                small = _too_large_answer(frame)
                if small is None:
                    log.warning("dropped an outgoing %s frame over the size limit", frame.get("ch"))
                    continue
                data = dumps_wire(small)
            await rl.wait()
            await ws.send(data)
            if isinstance(tag, _Done):
                tag.sent_at = time.monotonic()

    # ------------------------------------------------------------ RemoteChannel (local_api.LocalApprovals)
    def available(self) -> bool:
        return self._out is not None and self.registered and self.instance_status == "running"

    async def announce(self, entry: dict[str, Any]) -> int:
        """Ask the instance to put this approval in front of the user's phone. Returns how many devices got it."""
        res = await self.request("approval.request", {
            "request_id": entry["request_id"], "node_id": self.dispatcher.cfg.node_id, "name": self.dispatcher.cfg.name,
            "kind": entry["kind"], "summary": entry["summary"], "expires_at": entry["expires_at"], "timeout_s": entry["timeout_s"],
            "nonce": entry.get("phone_nonce"), "device_id": self.tokens.device_id,
            # which chat and agent asked, so the instance shows the approval in that chat instead of guessing
            **{k: entry[k] for k in ("session_id", "agent_id", "call_id") if isinstance(entry.get(k), str)},
        }, timeout=10.0)
        try:
            return int((res or {}).get("delivered", 0))
        except (TypeError, ValueError):
            return 0

    async def cancel(self, request_id: str, outcome: str) -> None:
        if self._out is not None:
            await self._notify("approval.cancel", {"request_id": request_id, "outcome": outcome})

    # ------------------------------------------------------------ lifecycle
    async def run_forever(self) -> int:
        self.tokens.on_change = self._on_token
        refresher = asyncio.create_task(self._token_loop())
        try:
            return await self._connect_loop()
        finally:
            refresher.cancel()
            if self._grace is not None:
                self._grace.cancel()
            running = [t for t, _ in self._calls.values()]
            for t in running:
                t.cancel()
            if running:      # let terminal calls kill their process groups before the loop goes away
                await asyncio.wait(running, timeout=5)
            self.link.update(state="revoked" if self._revoked else "stopped", registered=False, next_retry_s=None)
            self.link.flush()

    def _revoked_exit(self, reason: str, how: str) -> int:
        self._revoked = reason
        log.error("device revoked or not paired (%s: %s); stopping; the Vixi AI app reconnects this computer.", how, reason)
        self.on_event("revoked", {"reason": reason})
        return EXIT_REVOKED

    async def _forced_refresh(self) -> bool:
        """After a 401 / 4004. True when a new token is in hand; Revoked passes through; anything else is logged and retried later."""
        try:
            await self.tokens.refresh(force=True)
            return True
        except (ControlError, httpx.HTTPError, OSError) as e:
            log.warning("token refresh failed (%s); retrying", e)
            self.on_event("error", {"error": f"auth_{getattr(e, 'status', type(e).__name__)}"})
            return False

    async def _connect_loop(self) -> int:
        backoff = self.backoff_min_s
        restart_until = 0.0
        retry_401_now = True     # one immediate retry with a fresh token; a second 401 in a row waits like any failure
        while not self._stop.is_set():
            if self._revoked:
                return self._revoked_exit(self._revoked, "token refresh")
            code: int | None = None
            error: str | None = None
            slow = False
            self._kick_reason = None
            self._registered_at = None
            self.link.update(state="connecting", registered=False, next_retry_s=None)
            try:
                token = await self.tokens.access_token()
                async with connect(self.url, subprotocols=["bearer", token], open_timeout=20, close_timeout=5,  # type: ignore[list-item]
                                   ping_interval=self.ping_s, ping_timeout=self.ping_s, max_size=4 * 1024 * 1024) as ws:
                    retry_401_now = True
                    try:
                        await self._session(ws, token)
                    finally:
                        code = ws.close_code
            except Revoked as e:
                return self._revoked_exit(str(e), "token refresh")
            except ControlError as e:
                # Not a revocation (those raise Revoked): control unreachable, a clock off after sleep, a refresh race. Retry.
                log.warning("token refresh failed (%s); retrying", e)
                error = f"auth_{e.status}"
                self.on_event("error", {"error": error})
            except InvalidStatus as e:
                status = e.response.status_code
                error = f"http_{status}"
                self.on_event("rejected", {"status": status})
                if status == 401:
                    try:
                        fresh = await self._forced_refresh()
                    except Revoked as r:
                        return self._revoked_exit(str(r), "edge 401")
                    if fresh and retry_401_now:
                        retry_401_now = False
                        continue
                slow = status == 429
                log.warning("edge rejected the connection: HTTP %s", status)
            except ConnectionClosed as e:
                code = e.rcvd.code if e.rcvd else None
                self.on_event("closed", {"code": code})
                if code == 4003:
                    return self._revoked_exit("4003", "edge close")
                log.warning("edge connection closed (code %s); reconnecting", code)
            except (OSError, asyncio.TimeoutError, WebSocketException, httpx.HTTPError) as e:
                # no network, DNS, TLS, a proxy answering instead of the edge (the InvalidHandshake family), control down
                error = type(e).__name__
                log.warning("edge connection failed: %s", error)
                self.on_event("error", {"error": error})
            except Exception as e:  # noqa: BLE001 - a bug here must cost one reconnect, never the node
                error = type(e).__name__
                log.exception("connection attempt failed")
                self.on_event("error", {"error": error})
            if self._revoked:
                return self._revoked_exit(self._revoked, "token refresh")
            if self._stop.is_set():
                break
            stable = self._registered_at is not None and time.monotonic() - self._registered_at >= self.stable_s
            if stable:
                backoff = self.backoff_min_s
            if code == 4004 and self.tokens.tokens is not None and self.tokens.tokens.access_token == self._socket_token:
                # The edge says the socket's token expired and we hold no newer one (our clock is behind): get one now.
                try:
                    await self._forced_refresh()
                except Revoked as r:
                    return self._revoked_exit(str(r), "edge 4004")
            if self._kick_reason == "wake" or (code == 4004 and stable):
                delay = 0.0      # the computer woke up, or a routine token-expiry close: nothing is wrong, reconnect at once
            else:
                if code in (1001, 1012):
                    # The edge is restarting on purpose (deploy, drain): it is back within seconds, so retry on a short
                    # jittered cap for a while instead of letting the outage grow the wait to BACKOFF_MAX_S.
                    restart_until = time.monotonic() + EDGE_RESTART_WINDOW_S
                if time.monotonic() < restart_until:
                    backoff = min(backoff, EDGE_RESTART_BACKOFF_S)
                delay = min(backoff, self.backoff_max_s) * (0.8 + 0.4 * random.random())
                if slow or code in (1008, 1009):
                    delay = max(delay, self.slow_close_s)     # rate limited / frame too big: hammering makes it worse
                backoff = min(backoff * 2, self.backoff_max_s)
            self.on_event("backoff", {"delay": round(delay, 2), "code": code, "error": error or self._kick_reason})
            self.link.update(state="backoff", registered=False, last_close_code=code, last_error=error or self._kick_reason,
                             next_retry_s=round(delay, 1))
            if await self._backoff_wait(delay):
                backoff = self.backoff_min_s
        return 0

    async def _backoff_wait(self, delay: float) -> bool:
        """Sleep `delay` unless stopped or told to reconnect now (True: start the backoff over)."""
        waits = [asyncio.ensure_future(self._stop.wait()), asyncio.ensure_future(self._retry_now.wait())]
        try:
            await asyncio.wait(waits, timeout=delay, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for t in waits:
                t.cancel()
        if self._retry_now.is_set():
            self._retry_now.clear()
            return True
        return False

    def _kick(self, reason: str) -> None:
        """End the current session (the connect loop decides what happens next)."""
        if not self._kicked.is_set():
            self._kick_reason = reason
            self._kicked.set()

    async def _session(self, ws: ClientConnection, token: str) -> None:
        out = self._out = Outbox()
        self.registered = False
        self._register_tries = 0
        self._register_task = self._register_retry = self._register_inflight = None
        self._register_dirty = self._dirty_refresh = False
        self._kicked.clear()
        self._retry_now.clear()      # connected: a reconnect_now() asked before this has been answered
        self._socket_token = token
        self.on_event("connected", {})
        self.link.update(state="connected", registered=False, last_error=None, next_retry_s=None)
        writer = asyncio.create_task(self._writer(ws, out))
        reader = asyncio.create_task(self._reader(ws))
        stopper = asyncio.create_task(self._stop.wait())
        kicker = asyncio.create_task(self._kicked.wait())
        helpers = [asyncio.create_task(self._heartbeat()), asyncio.create_task(self._config_watch())]
        try:
            self._on_token(self.tokens.tokens.access_token if self.tokens.tokens else token)   # refreshed while connecting
            try:
                if self.dispatcher.coders is None:
                    await self.dispatcher.detect_coders()
                await self.dispatcher.refresh_computer()
            except Exception:  # noqa: BLE001 - register with what is known
                log.exception("capability check failed")
            self._spawn_register()
            done, _ = await asyncio.wait({writer, reader, stopper, kicker}, return_when=asyncio.FIRST_COMPLETED)
            if stopper in done or kicker in done:
                if kicker in done:
                    log.info("closing the edge connection (%s)", self._kick_reason)
                await ws.close()
                return
            for t in done:
                if t.exception():
                    raise t.exception()  # type: ignore[misc]
        finally:
            self._out = None
            self.registered = False
            for t in (writer, reader, stopper, kicker, *helpers, *self._tasks):
                t.cancel()
            for f in self._pending.values():
                if not f.done():
                    f.set_exception(ConnectionError("disconnected"))
            self._disconnected(lost=ws.close_code in (None, 1006))

    def _disconnected(self, *, lost: bool) -> None:
        """The socket is gone. Computer actions stop at once (nobody is watching); everything else gets the grace."""
        # Wall clock of the last moment this socket could still carry anything: the drop is only noticed after a wake
        # (a frame sent on the dead socket meanwhile never arrived), so a sleep counts from when the computer went to sleep.
        last_alive, self._asleep_since = getattr(self, "_asleep_since", None) or time.time(), None
        if (hook := getattr(self, "on_disconnected", None)) is not None:
            with contextlib.suppress(Exception):
                hook(last_alive)
        now = time.monotonic()
        for d in self._done.values():
            # Never handed to the socket, or handed to one that died without a close frame shortly after (it may never
            # have left this computer): owe it again. The instance ignores a result for a call it already resolved.
            if d.sent_at is None or (lost and now - d.sent_at < self.resend_window_s):
                d.replay = True
        # A call the on-device runner sent over the local hands link does not depend on the edge: its peer still waits.
        edge = [cid for cid in self._calls if not self._is_local(cid)]
        dropped = sorted(cid for cid in edge if self._calls[cid][1].startswith("computer."))
        for cid in dropped:
            self._calls[cid][0].cancel()
        if dropped:
            self.on_event("calls_abandoned", {"calls": dropped, "reason": "disconnected"})
        if self._stop.is_set():
            return
        if (len(edge) > len(dropped) or any(d.replay for d in self._done.values())) and (self._grace is None or self._grace.done()):
            self._grace = asyncio.create_task(self._grace_expiry())

    def _is_local(self, call_id: str) -> bool:
        peer = self._local_calls.get(call_id)
        return peer is not None and not getattr(peer, "closed", False)

    async def _grace_expiry(self) -> None:
        await asyncio.sleep(self.grace_s)
        calls = sorted(cid for cid in self._calls if not self._is_local(cid))
        for cid in calls:
            self._calls[cid][0].cancel()
        results = sorted(cid for cid, d in self._done.items() if d.replay)
        self._done.clear()
        if calls or results:
            log.warning("no connection for %.0f s: stopped %d running call(s), dropped %d result(s)", self.grace_s, len(calls), len(results))
            self.on_event("calls_abandoned", {"calls": calls, "results": results, "reason": "grace_expired"})

    async def _reader(self, ws: ClientConnection) -> None:
        async for raw in ws:
            if isinstance(raw, bytes):
                continue
            try:
                f = json.loads(raw)
            except ValueError:
                continue
            if isinstance(f, dict):
                await self._on_frame(f)

    async def _on_frame(self, f: dict[str, Any]) -> None:
        ch, kind, body = f.get("ch"), f.get("kind"), f.get("body")
        if ch == "presence" and kind == "instance" and isinstance(body, dict):
            prev, self.instance_status = self.instance_status, body.get("status")
            self.on_event("presence", {"status": self.instance_status})
            if self.instance_status == "running" and (prev != "running" or not self.registered):
                self._spawn_register()
            if self.instance_status != "running":
                self.registered = False
            self.link.update(instance_status=self.instance_status, registered=self.registered)
            return
        if ch == "hands" and isinstance(body, dict):
            if "method" in body:
                self._serve(body)
                return
            rid = body.get("id")
            fut = self._pending.get(rid) if isinstance(rid, str) else None
            if fut and not fut.done():
                if "error" in body:
                    err = body["error"] or {}
                    fut.set_exception(HnpError(err.get("code"), err.get("message", "")))
                else:
                    fut.set_result(body.get("result"))
            return
        if ch == "auth":
            # `ok`: the edge moved this socket's expiry to the new token. `error`, or no answer at all from an older edge:
            # nothing to do, the socket closes with 4004 at the old expiry and we reconnect.
            self.on_event("auth", {"ok": kind == "ok", "exp": body.get("exp") if isinstance(body, dict) else None})
            return
        if kind == "error":
            log.warning("edge frame error on %s: %s", ch, (body or {}).get("message") if isinstance(body, dict) else body)

    def _spawn_register(self) -> asyncio.Task[Any]:
        """One node.register at a time: the connect path and the `running` presence frame race on every connect."""
        t = self._register_inflight
        if t is None or t.done():
            t = self._register_inflight = self._spawn(self._register())
        return t

    def _spawn(self, coro: Any) -> asyncio.Task[Any]:
        t = asyncio.create_task(coro)
        self._tasks.add(t)
        t.add_done_callback(self._tasks.discard)
        return t

    # ------------------------------------------------------------ serving
    def _serve(self, msg: dict[str, Any]) -> None:
        p = msg.get("params")
        call_id = p.get("call_id") if isinstance(p, dict) else None
        if msg.get("method") != "tool.invoke" or not isinstance(call_id, str) or not call_id:
            self._spawn(self._serve_plain(msg))
            return
        if call_id in self._calls or self.dispatcher.finished(call_id) is not None:
            # A repeat of a call we run or just finished: the dispatcher answers it with that call's result, no second run.
            self._spawn(self._serve_plain(msg))
            return
        tool = p.get("tool") if isinstance(p.get("tool"), str) else ""
        task = asyncio.create_task(self._serve_call(msg, call_id))      # not a session task: it survives a reconnect
        self._calls[call_id] = (task, tool)
        task.add_done_callback(lambda t, cid=call_id: self._calls.pop(cid, None) if self._calls.get(cid, (None,))[0] is t else None)
        if call_id in self._local_calls:
            # the answer is routed before the task ends (it is sent from inside); forget the peer a little later
            task.add_done_callback(lambda t, cid=call_id: asyncio.get_running_loop().call_later(5, self._local_calls.pop, cid, None))

    async def _serve_plain(self, msg: dict[str, Any]) -> None:
        resp = await self.dispatcher.handle(msg)
        if resp is not None:
            self._send_rpc(resp)

    async def _serve_call(self, msg: dict[str, Any], call_id: str) -> None:
        has_id = "id" in msg
        # Always ask the dispatcher for an answer: a notification's result is delivered (and kept for a replay) from here.
        resp = await self.dispatcher.handle(msg if has_id else {**msg, "id": None})
        if resp is None:
            return
        p = msg.get("params") or {}
        ok = resp["result"].get("ok") if isinstance(resp.get("result"), dict) else None
        self.on_event("tool", {"call_id": call_id, "tool": p.get("tool"), "ok": ok})
        if "error" in resp and not has_id:
            return      # a malformed notification has nobody to answer
        done = _Done(call_id, msg.get("id"), has_id, {"error": resp["error"]} if "error" in resp else {"result": resp.get("result")},
                     time.monotonic())
        self._remember(done)
        if has_id:
            frame = {"jsonrpc": "2.0", "id": done.rpc_id, **done.body}
        else:
            frame = {"jsonrpc": "2.0", "method": "tool.result", "params": done.body["result"]}
        if not self._send_rpc(frame, done):
            done.replay = True      # no socket right now: it goes out as `tool.result` after the next register

    def _remember(self, done: _Done) -> None:
        now = time.monotonic()
        for cid in [cid for cid, d in self._done.items() if now - d.at > RESULT_TTL_S]:
            del self._done[cid]
        self._done[done.call_id] = done
        while len(self._done) > RESULT_BUFFER_MAX:
            self._done.popitem(last=False)

    def _replay_results(self) -> None:
        """Registered again: hand over what finished while there was no socket."""
        now = time.monotonic()
        sent = []
        for d in list(self._done.values()):
            if not d.replay or now - d.at > RESULT_TTL_S:
                continue
            d.replay, d.sent_at = False, None
            if not self._send_rpc({"jsonrpc": "2.0", "method": "tool.result",
                                   "params": {"call_id": d.call_id, "rpc_id": d.rpc_id, **d.body}}, d):
                d.replay = True
                break
            sent.append(d.call_id)
        if sent:
            log.info("sent %d result(s) that finished while disconnected", len(sent))
            self.on_event("results_replayed", {"calls": sent})

    # ------------------------------------------------------------ registration
    def _with_owed(self, params: dict[str, Any]) -> dict[str, Any]:
        # A finished call whose result is still owed counts as ours: the instance must not fail it before the replay lands.
        owed = [cid for cid, d in self._done.items() if d.replay]
        return {**params, "calls": sorted({*params.get("calls", []), *owed})} if owed else params

    async def _register(self) -> None:
        try:
            if self.dispatcher.computer_summary is None:
                await self.dispatcher.refresh_computer()  # first register can race the session setup: never omit the status
            params = self.dispatcher.register_params()
            self._advertised = list(params["workspaces"])
            res = await self.request("node.register", self._with_owed(params))
            self._last_params = params
            newly = not self.registered      # a caps/folder re-register of a registered node replays nothing
            self.registered = True
            self._register_tries = 0
            if self._registered_at is None:
                self._registered_at = time.monotonic()
            if self._grace is not None:
                self._grace.cancel()
                self._grace = None
            self.link.update(registered=True, last_error=None)
            self.on_event("registered", {"result": res})
            self._replay_results()
            if self.on_registered is not None and newly:
                self._spawn(self.on_registered(res))
        except HnpError as e:
            # -32003 instance_unavailable: no tunnel yet. We re-register when presence says `running`.
            self.on_event("register_failed", {"code": e.code, "message": e.message})
            self._retry_register()
        except (asyncio.TimeoutError, ConnectionError):
            self.on_event("register_failed", {"code": None, "message": "timeout"})
            self._retry_register()

    def _retry_register(self) -> None:
        """A register the instance did not accept is tried again after 2, 4, 8 s (then the heartbeat keeps trying)."""
        if self._out is None or self.registered or self.instance_status not in ("running", None):
            return      # asleep / starting: the `running` presence frame registers
        if self._register_retry is not None and not self._register_retry.done():
            return
        if self._register_tries >= len(self.register_retry_s):
            return
        delay = self.register_retry_s[self._register_tries]
        self._register_tries += 1
        self._register_retry = self._spawn(self._register_later(delay))

    async def _register_later(self, delay: float) -> None:
        await asyncio.sleep(delay)
        self._register_retry = None
        if not self.registered and self._out is not None:
            await self._register()

    def request_register(self, *, refresh_computer: bool = False) -> None:
        """What this computer advertises changed (a folder, an app, approval): tell the instance within a moment. Bursts share one
        registration. Nothing to do while disconnected: the connect / `running` paths register with the current values anyway."""
        if self._out is None or self.instance_status != "running":
            return
        if self._register_task is not None and not self._register_task.done():
            self._register_dirty = True        # a change during an in-flight registration: run again once it finishes
            self._dirty_refresh = self._dirty_refresh or refresh_computer
            return
        self._register_task = self._spawn(self._register_soon(refresh_computer))

    async def _register_soon(self, refresh_computer: bool) -> None:
        await asyncio.sleep(0.15)      # collect a burst of changes
        try:
            if refresh_computer:
                await self.dispatcher.refresh_computer()
            if self.registered and self.dispatcher.register_params() == self._last_params:
                return      # nothing the instance shows has changed
            await self._register()
        finally:
            if self._register_dirty:
                again, self._register_dirty, self._dirty_refresh = self._dirty_refresh, False, False
                self._register_task = None
                self.request_register(refresh_computer=again)

    async def _config_watch(self) -> None:
        """`vixi-node workspaces add/remove` writes config.json from another process: notice it within a second or two."""
        while True:
            await asyncio.sleep(self.config_watch_s)
            try:
                self.dispatcher.cfg.refresh()
                if list(self.dispatcher.cfg.workspaces) != self._advertised or (
                        self._last_params is not None and self.dispatcher.caps() != self._last_params.get("caps")):   # live_view switched
                    self.request_register()
            except Exception:  # noqa: BLE001 - a bad config read must not end the session
                log.exception("config watch failed")

    async def _heartbeat(self) -> None:
        """Every `heartbeat_s`: tell the instance what runs here and re-check what this computer advertises. In between,
        every few seconds: compare the wall clock with the monotonic one. They only drift apart when the computer slept
        (or, where the monotonic clock counts sleep, a tick takes far too long); the socket is then dead without knowing it,
        so reconnect now instead of waiting for a ping to time out."""
        due = time.monotonic() + self.heartbeat_s
        while True:
            step = max(0.01, min(self.clock_tick_s, due - time.monotonic()))
            wall0, mono0 = time.time(), time.monotonic()
            await asyncio.sleep(step)
            wall, mono = time.time() - wall0, time.monotonic() - mono0
            if max(wall - mono, mono - step) > self.wake_jump_s:
                log.info("this computer was asleep for about %.0f s; reconnecting", max(wall, mono))
                self.on_event("wake", {"slept_s": round(max(wall, mono))})
                self._asleep_since = wall0
                self._kick("wake")
                return
            if time.monotonic() < due:
                continue
            due = time.monotonic() + self.heartbeat_s
            try:
                await self._beat()
            except Exception:  # noqa: BLE001 - one bad beat must not end the session
                log.exception("heartbeat failed")

    async def _beat(self) -> None:
        owed = [cid for cid, d in self._done.items() if d.replay]
        calls = sorted({*self.dispatcher.running, *owed})
        beat = {"node_id": self.dispatcher.cfg.node_id, "running": len(self.dispatcher.running), "calls": calls}
        if self.registered:
            # A request, not a notification: an instance that restarted behind a tunnel that came straight back (no presence
            # change reaches us) answers "not registered", and we register again instead of sitting unknown to it.
            try:
                await self.request("node.heartbeat", beat, timeout=10.0)
            except HnpError as e:
                if "not registered" in (e.message or ""):
                    self.registered = False
            except (asyncio.TimeoutError, ConnectionError):
                pass
        else:
            await self._notify("node.heartbeat", beat)
        self.dispatcher.cfg.refresh()   # pick up folders added from the CLI / desktop app (other callers may have consumed the change flag)
        folders_changed = list(self.dispatcher.cfg.workspaces) != self._advertised   # compare with what the cloud last heard, not refresh()'s one-shot return
        if (await self.dispatcher.refresh_computer() or folders_changed) and self.registered:
            # permissions, allowed apps or folders changed: advertise them. Not _spawn_register: an in-flight register carries
            # the old values, and refresh_computer() reports a change only once.
            self._spawn(self._register())
        if not self.registered and self.instance_status == "running":
            self._spawn_register()  # the instance did not answer the last registers: keep trying
        self.link.update(registered=self.registered)

    # ------------------------------------------------------------ tokens
    def _on_token(self, token: str) -> None:
        """The access token changed while a socket is open: authenticate the socket with it, so the edge does not close it
        (4004) when the token it was opened with expires."""
        self.link.flush()   # link.json carries the token's time left: write the new one, or `status` counts down the old token
        if self._out is None or token == self._socket_token:
            return
        if self._send_frame({"ch": "auth", "kind": "token", "body": {"token": token}}):
            self._socket_token = token

    async def _token_loop(self) -> None:
        """Refresh ahead of expiry for the whole life of the process, connected or not. A failure here (no network, control
        down, a clock off after sleep) is retried with a backoff and never touches the open socket; only a real revocation ends it."""
        fails = 0
        while True:
            if fails:
                wait = min(60.0, 5.0 * 2 ** min(fails - 1, 4)) * (0.8 + 0.4 * random.random())
            else:
                wait = max(5.0, self.tokens.seconds_left() - REFRESH_MARGIN_S + 1)
            await asyncio.sleep(wait)
            try:
                await self.tokens.access_token()
                fails = 0
            except Revoked as e:
                self._revoked = str(e)
                self._kick("revoked")
                return
            except Exception as e:  # noqa: BLE001
                fails += 1
                log.warning("token refresh failed (%s); retrying", e)
                self.on_event("error", {"error": f"auth_{getattr(e, 'status', type(e).__name__)}"})


def _too_large_answer(frame: dict[str, Any]) -> dict[str, Any] | None:
    """An oversized hands answer becomes a small error for the same request; anything else has no small form."""
    body = frame.get("body")
    if frame.get("ch") != "hands" or not isinstance(body, dict):
        return None
    err = {"code": INTERNAL, "message": "too_large: the answer does not fit in one message; ask for less at a time"}
    if "id" in body and "method" not in body:
        return _hands({"jsonrpc": "2.0", "id": body["id"], "error": err})
    params = body.get("params")
    if body.get("method") == "tool.result" and isinstance(params, dict) and "call_id" in params:
        return _hands({"jsonrpc": "2.0", "method": "tool.result",
                       "params": {"call_id": params["call_id"], "rpc_id": params.get("rpc_id"), "error": err}})
    return None


class HnpError(Exception):
    def __init__(self, code: Any, message: str):
        super().__init__(f"{code}: {message}")
        self.code, self.message = code, message
