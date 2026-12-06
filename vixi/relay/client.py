"""Desktop side of the relay: the outbound connection that lets the owner's cloud agent use this computer.

:class:`RelayClient` dials ``wss://<agent>/api/plugins/vixi-cloud/relay`` with the owner's Vixi access
token, says what the owner chose to share (``hello``), then serves the agent's requests until it is
stopped:

* ``http`` / ``ws_open`` / ``ws_msg``: CDP discovery requests and DevTools sockets, opened on the
  Chrome this computer exposes (a Chrome started with a debugging port, or upstream's real-profile
  browser). Only ``/json…`` and ``/devtools/…`` paths are allowed.
* ``computer``: one ``computer_use`` backend call, run by :class:`vixi.relay.computer.ComputerExecutor`.

It runs on its own thread and event loop. :meth:`stop` takes effect at once: the stopped flag is
checked before anything is forwarded, every Chrome socket is closed, the computer backend is
released, and the agent gets a ``bye`` when the socket is still up. Nothing is shared again until a
new client is started (the owner's consent is per sharing session).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import ssl
import subprocess
import threading
import time
from collections import deque
from typing import Any, Callable, Optional
from urllib.parse import urlsplit

from . import protocol
from .audit import AuditLog
from .computer import ComputerExecutor, summarize

logger = logging.getLogger("vixi.relay")


class ChromeUnreachable(RuntimeError):
    """The caller's Chrome finder failed: the agent hears "Chrome is not reachable"."""

BACKOFF_FLOOR = 2.0
BACKOFF_CEIL = 60.0
NOT_RUNNING_WAIT = 30.0

# Close codes after which retrying cannot help: the owner must act first.
_FINAL_CODES = {
    protocol.CLOSE_UNAUTHORIZED: ("signed_out", "Your Vixi sign-in was not accepted by your agent. Sign in again."),
    protocol.CLOSE_DISABLED: ("disabled", "Computer sharing is turned off on your agent."),
    protocol.CLOSE_REPLACED: ("replaced", "Another device started sharing with your agent."),
    protocol.CLOSE_PROTOCOL: ("error", "Your agent did not understand this app. Update Vixi."),
}


def relay_url(agent_url: str) -> str:
    parts = urlsplit(agent_url.strip())
    scheme = {"https": "wss", "http": "ws"}.get(parts.scheme)
    if scheme is None or not parts.netloc:
        raise ValueError(f"not an agent URL: {agent_url!r}")
    return f"{scheme}://{parts.netloc}{parts.path.rstrip('/')}{protocol.PATH}"


def cdp_root(url: str) -> str:
    """``http://host:port`` for a CDP endpoint given as ``ws://host:port/devtools/...`` or ``http://host:port``."""
    parts = urlsplit((url or "").strip())
    if parts.scheme not in ("ws", "wss", "http", "https") or not parts.netloc:
        raise ValueError(f"not a Chrome DevTools address: {url!r}")
    return f"{'https' if parts.scheme in ('https', 'wss') else 'http'}://{parts.netloc}"


def _ssl_context() -> ssl.SSLContext:
    cafile = os.environ.get("SSL_CERT_FILE")
    if not cafile:
        with contextlib.suppress(ImportError):
            import certifi
            cafile = certifi.where()
    return ssl.create_default_context(cafile=cafile)


class RelayClient:
    def __init__(self, *, agent_url: str, token: Callable[[], str], share_browser: bool, share_computer: bool,
                 cdp_source: Optional[Callable[[], str]] = None, computer_mode: str = "live",
                 computer: Optional[ComputerExecutor] = None, device: str = "", audit: Optional[AuditLog] = None,
                 agent_running: Optional[Callable[[], bool]] = None,
                 alive: Optional[Callable[[], bool]] = None) -> None:
        if not (share_browser or share_computer):
            raise ValueError("share the browser, the computer, or both")
        if share_browser and cdp_source is None:
            raise ValueError("sharing the browser needs a Chrome DevTools address")
        self.url = relay_url(agent_url)
        self.agent_url = agent_url
        self._token = token
        self.share_browser = share_browser
        self.share_computer = share_computer
        self._cdp_source = cdp_source
        self.computer_mode = computer_mode
        self._computer = computer or (ComputerExecutor(computer_mode) if share_computer else None)
        self.device = device or _device_name()
        self.audit = audit or AuditLog(side="desktop")
        self._agent_running = agent_running
        self._alive = alive  # the owner's indicator is still up (a dead-man switch); None = no check
        self._stopped = threading.Event()
        self._stop_reason = ""
        self._thread: Optional[threading.Thread] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._ws: Any = None
        self._streams: dict[int, Any] = {}
        self._cdp_root = ""
        self._state = "starting"
        self._error = ""
        self._error_code = ""
        self._since = time.time()
        self._connected_at: Optional[float] = None
        self._session = ""
        self._activity: deque[dict[str, Any]] = deque(maxlen=30)
        self._seq = 0
        self._lock = threading.Lock()
        self._tasks: set[asyncio.Task[None]] = set()

    # ---- control (any thread) --------------------------------------------------------------
    def start(self) -> RelayClient:
        self._thread = threading.Thread(target=self._run_thread, name="vixi-relay", daemon=True)
        self._thread.start()
        return self

    def stop(self, reason: str = "stopped_by_owner") -> None:
        """Stop sharing now. Safe to call twice, from any thread."""
        if self._stopped.is_set():
            return
        self._stop_reason = reason
        self._stopped.set()
        self._set_state("stopped")
        if self._computer is not None:
            self._computer.close()
        loop = self._loop
        if loop is not None and loop.is_running():
            asyncio.run_coroutine_threadsafe(self._teardown(), loop)
        self.audit.record("relay.stopped", reason=reason, agent=self.agent_url)

    def join(self, timeout: Optional[float] = None) -> None:
        if self._thread is not None:
            self._thread.join(timeout)

    @property
    def stopped(self) -> bool:
        return self._stopped.is_set()

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "state": self._state, "error": self._error or None, "error_code": self._error_code or None,
                "agent_url": self.agent_url, "device": self.device, "since": self._since,
                "connected_at": self._connected_at, "session": self._session or None,
                "browser": self.share_browser, "computer": self.share_computer,
                "computer_mode": self.computer_mode if self.share_computer else None,
                "stop_reason": self._stop_reason or None, "activity": list(self._activity),
            }

    # ---- internals ---------------------------------------------------------------------------
    def _set_state(self, state: str, error: str = "", code: str = "") -> None:
        with self._lock:
            self._state = state
            self._error = error
            self._error_code = code

    def _note(self, kind: str, text: str) -> None:
        with self._lock:
            last = self._activity[-1] if self._activity else None
            if last and last["kind"] == kind and last["text"] == text:
                last["at"] = time.time()
                last["count"] = last.get("count", 1) + 1
            else:
                self._seq += 1
                self._activity.append({"seq": self._seq, "at": time.time(), "kind": kind, "text": text})

    def _run_thread(self) -> None:
        loop = asyncio.new_event_loop()
        self._loop = loop
        try:
            loop.run_until_complete(self._main())
        except Exception:
            logger.exception("vixi relay: client crashed")
            self._set_state("error", "The connection to your agent failed unexpectedly.", "crashed")
        finally:
            with contextlib.suppress(Exception):
                loop.run_until_complete(loop.shutdown_asyncgens())
            loop.close()
            self._loop = None

    async def _main(self) -> None:
        import aiohttp

        backoff = BACKOFF_FLOOR
        watchdog = asyncio.create_task(self._watch_alive())
        try:
            async with aiohttp.ClientSession() as session:
                while not self._stopped.is_set():
                    if self._agent_running is not None:
                        running = await asyncio.to_thread(_safe_bool, self._agent_running)
                        if not running:
                            self._set_state("waiting", "Your agent is asleep. Sharing resumes when it wakes.", "agent_asleep")
                            await self._sleep(NOT_RUNNING_WAIT)
                            continue
                    outcome = await self._connect_once(session)
                    if outcome == "final" or self._stopped.is_set():
                        break
                    if outcome == "connected":
                        backoff = BACKOFF_FLOOR
                    self._set_state("reconnecting", self._error, self._error_code)
                    await self._sleep(backoff)
                    backoff = min(BACKOFF_CEIL, backoff * 2)
        finally:
            watchdog.cancel()
            await self._teardown()

    async def _sleep(self, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while not self._stopped.is_set() and time.monotonic() < deadline:
            await asyncio.sleep(min(0.25, deadline - time.monotonic()))

    async def _watch_alive(self) -> None:
        if self._alive is None:
            return
        while not self._stopped.is_set():
            await asyncio.sleep(1.0)
            if not _safe_bool(self._alive):
                self.stop("indicator_closed")
                return

    async def _connect_once(self, session: Any) -> str:
        import aiohttp

        try:
            token = await asyncio.to_thread(self._token)
        except Exception as exc:  # health: allow BLE001 -- the caller's token source (account sign-in or an env var); any failure is shown to the owner as signed out
            logger.debug("vixi relay: no sign-in token", exc_info=True)
            self._set_state("error", str(exc) or "Sign in to your Vixi account.", "signed_out")
            return "final"
        self._set_state("connecting")
        try:
            ws = await session.ws_connect(
                self.url, headers={"Authorization": f"Bearer {token}"}, heartbeat=20.0, autoping=True,
                max_msg_size=protocol.MAX_FRAME_BYTES, ssl=_ssl_context() if self.url.startswith("wss") else True,
                timeout=aiohttp.ClientWSTimeout(ws_close=5.0))
        except aiohttp.WSServerHandshakeError as exc:
            self._set_state("reconnecting", f"Your agent refused the connection ({exc.status}).", "handshake")
            return "retry"
        except (TimeoutError, aiohttp.ClientError, OSError) as exc:
            self._set_state("reconnecting", f"Cannot reach your agent: {exc}", "unreachable")
            return "retry"
        self._ws = ws
        try:
            await ws.send_str(protocol.encode(
                "hello", v=protocol.VERSION, device=self.device, client="vixi-desktop",
                capabilities={"browser": self.share_browser, "computer": self.share_computer},
                computer_mode=self.computer_mode))
            first = await ws.receive(timeout=30.0)
            if first.type != aiohttp.WSMsgType.TEXT:
                return self._closed_outcome(ws)
            welcome = protocol.decode(first.data)
            if welcome.get("t") != "welcome":
                self._set_state("error", "Your agent answered with something unexpected.", "protocol")
                return "final"
            with self._lock:
                self._session = str(welcome.get("session") or "")
                self._connected_at = time.time()
            self._set_state("connected")
            self.audit.record("relay.connected", agent=self.agent_url, session=self._session,
                              browser=self.share_browser, computer=self.share_computer,
                              computer_mode=self.computer_mode if self.share_computer else None)
            pusher = asyncio.create_task(self._push_tokens(ws))
            try:
                async for msg in ws:
                    if self._stopped.is_set():
                        break
                    if msg.type == aiohttp.WSMsgType.TEXT:
                        try:
                            await self._handle(ws, protocol.decode(msg.data))
                        except protocol.ProtocolError as exc:
                            logger.warning("vixi relay: bad frame from agent: %s", exc)
                    elif msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSING,
                                      aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR):
                        break
            finally:
                pusher.cancel()
            if self._stopped.is_set():
                return "final"
            outcome = self._closed_outcome(ws)
            if outcome != "final":
                self.audit.record("relay.disconnected", agent=self.agent_url, code=ws.close_code)
            return outcome if outcome == "final" else "connected"
        except (TimeoutError, aiohttp.ClientError, OSError, protocol.ProtocolError) as exc:
            self._set_state("reconnecting", f"The connection to your agent dropped: {exc}", "dropped")
            return "retry"
        finally:
            await self._close_streams()
            self._ws = None
            with contextlib.suppress(Exception):
                await ws.close()

    def _closed_outcome(self, ws: Any) -> str:
        code = ws.close_code
        if code in _FINAL_CODES:
            err_code, text = _FINAL_CODES[code]
            self._set_state("error", text, err_code)
            self.audit.record("relay.disconnected", agent=self.agent_url, code=code, final=True)
            return "final"
        self._set_state("reconnecting", "Your agent closed the connection. Reconnecting…", "closed")
        return "retry"

    async def _push_tokens(self, ws: Any) -> None:
        while True:
            await asyncio.sleep(protocol.TOKEN_PUSH_SECONDS)
            with contextlib.suppress(Exception):
                token = await asyncio.to_thread(self._token)
                await ws.send_str(protocol.encode("auth", token=token))

    async def _teardown(self) -> None:
        await self._close_streams()
        ws = self._ws
        if ws is not None and not ws.closed:
            with contextlib.suppress(Exception):
                await ws.send_str(protocol.encode("bye", reason=self._stop_reason or "stopped"))
            with contextlib.suppress(Exception):
                await ws.close()

    async def _close_streams(self) -> None:
        streams, self._streams = list(self._streams.values()), {}
        for chrome in streams:
            with contextlib.suppress(Exception):
                await chrome.close()

    # ---- the agent's requests ----------------------------------------------------------------
    async def _send(self, ws: Any, kind: str, **fields: Any) -> None:
        if not ws.closed:
            await ws.send_str(protocol.encode(kind, **fields))

    async def _chrome_root(self) -> str:
        if not self._cdp_root:
            assert self._cdp_source is not None
            try:
                source = await asyncio.to_thread(self._cdp_source)
            except Exception as exc:  # health: allow BLE001 -- the caller's Chrome finder (desktop or CLI); any failure reaches the agent as "Chrome is not reachable"
                raise ChromeUnreachable(str(exc) or type(exc).__name__) from exc
            self._cdp_root = cdp_root(source)
        return self._cdp_root

    async def _handle(self, ws: Any, frame: dict[str, Any]) -> None:
        kind = frame["t"]
        spawn = {"http": self._http, "ws_open": self._open_stream, "computer": self._computer_call}.get(kind)
        if spawn is not None:
            self._spawn(spawn(ws, frame))
        elif kind == "ws_msg":
            await self._forward_to_chrome(frame)
        elif kind == "ws_close":
            chrome = self._streams.pop(int(frame.get("sid") or 0), None)
            if chrome is not None:
                with contextlib.suppress(Exception):
                    await chrome.close()
        else:
            logger.debug("vixi relay: ignoring frame %r", kind)

    def _spawn(self, coro: Any) -> None:
        """Run one request on its own task; the set keeps it alive and a crash is logged, not lost."""
        task = asyncio.ensure_future(coro)
        self._tasks.add(task)
        task.add_done_callback(self._task_done)

    def _task_done(self, task: asyncio.Task[None]) -> None:
        self._tasks.discard(task)
        if not task.cancelled() and task.exception() is not None:
            logger.error("vixi relay: request handler crashed", exc_info=task.exception())

    async def _forward_to_chrome(self, frame: dict[str, Any]) -> None:
        chrome = self._streams.get(int(frame.get("sid") or 0))
        data = str(frame.get("data") or "")
        if chrome is not None and not self._stopped.is_set():
            self._note_cdp(data)
            with contextlib.suppress(Exception):
                await chrome.send_str(data)

    async def _http(self, ws: Any, frame: dict[str, Any]) -> None:
        import aiohttp

        rid, path = frame.get("rid"), str(frame.get("path") or "")
        method = str(frame.get("method") or "GET").upper()
        if not self.share_browser or self._stopped.is_set() or not protocol.allowed_http_path(path) \
                or method not in ("GET", "PUT"):
            await self._send(ws, "http_res", rid=rid, status=403, body="not shared")
            return
        try:
            root = await self._chrome_root()
            async with aiohttp.ClientSession() as session:
                async with session.request(method, root + path, timeout=aiohttp.ClientTimeout(total=15)) as resp:
                    body = await resp.text()
                    status = resp.status
        except (ChromeUnreachable, ValueError, OSError, aiohttp.ClientError) as exc:
            self._cdp_root = ""  # the browser may have restarted on another port; resolve again next time
            await self._send(ws, "http_res", rid=rid, status=502, body=f"Chrome is not reachable: {exc}")
            return
        await self._send(ws, "http_res", rid=rid, status=status, body=body)

    async def _open_stream(self, ws: Any, frame: dict[str, Any]) -> None:
        import aiohttp

        sid, path = int(frame.get("sid") or 0), str(frame.get("path") or "")
        if not self.share_browser or self._stopped.is_set() or not protocol.allowed_ws_path(path):
            await self._send(ws, "ws_closed", sid=sid, reason="not shared")
            return
        session: Any = None
        try:
            root = await self._chrome_root()
            session = aiohttp.ClientSession()
            chrome = await session.ws_connect(root.replace("http", "ws", 1) + path, max_msg_size=protocol.MAX_FRAME_BYTES,
                                              autoping=True)
        except (ChromeUnreachable, ValueError, OSError, aiohttp.ClientError) as exc:
            if session is not None:
                with contextlib.suppress(Exception):
                    await session.close()
            self._cdp_root = ""
            await self._send(ws, "ws_closed", sid=sid, reason=f"Chrome is not reachable: {exc}")
            return
        if self._stopped.is_set():
            await chrome.close()
            await session.close()
            return
        self._streams[sid] = chrome
        self._note("browser", "Connected to your Chrome")
        await self._send(ws, "ws_opened", sid=sid)
        try:
            async for msg in chrome:
                if self._stopped.is_set():
                    break
                if msg.type == aiohttp.WSMsgType.TEXT:
                    await self._send(ws, "ws_msg", sid=sid, data=msg.data)
                elif msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.ERROR):
                    break
        except (OSError, aiohttp.ClientError):
            logger.debug("vixi relay: Chrome stream %s ended", sid, exc_info=True)  # Chrome or the agent went away
        finally:
            self._streams.pop(sid, None)
            with contextlib.suppress(Exception):
                await chrome.close()
            await session.close()
            with contextlib.suppress(Exception):
                await self._send(ws, "ws_closed", sid=sid, reason="closed")

    def _note_cdp(self, data: str) -> None:
        if "Page.navigate" not in data and "Target.createTarget" not in data and "Input.dispatch" not in data:
            return
        with contextlib.suppress(Exception):
            msg = json.loads(data)
            method = str(msg.get("method") or "")
            params = msg.get("params") or {}
            if method in ("Page.navigate", "Target.createTarget") and params.get("url"):
                url = str(params["url"])[:300]
                self._note("browser", f"Opening {url}")
                self.audit.record("browser.navigate", url=url)
            elif method.startswith("Input.dispatchKey"):
                self._note("browser", "Typing in Chrome")
            elif method.startswith("Input.dispatchMouse"):
                self._note("browser", "Clicking in Chrome")

    async def _computer_call(self, ws: Any, frame: dict[str, Any]) -> None:
        rid, op = frame.get("rid"), str(frame.get("op") or "")
        args = frame.get("args") if isinstance(frame.get("args"), dict) else {}
        if not self.share_computer or self._computer is None or self._stopped.is_set():
            await self._send(ws, "computer_res", rid=rid, ok=False, error="The owner is not sharing this computer.")
            return
        text = summarize(op, args)
        self._note("computer", text[:1].upper() + text[1:])
        self.audit.record("computer.action", op=op, summary=text, mode=self.computer_mode)
        try:
            value = await asyncio.to_thread(self._computer.run, op, args)
        except (RuntimeError, ValueError, TypeError, OSError, subprocess.SubprocessError) as exc:
            await self._send(ws, "computer_res", rid=rid, ok=False, error=str(exc) or type(exc).__name__)
            return
        except Exception as exc:
            logger.exception("vixi relay: computer call %r failed", op)
            await self._send(ws, "computer_res", rid=rid, ok=False, error=str(exc) or type(exc).__name__)
            return
        if self._stopped.is_set():
            await self._send(ws, "computer_res", rid=rid, ok=False, error="The owner stopped sharing.")
            return
        await self._send(ws, "computer_res", rid=rid, ok=True, value=value)


def _safe_bool(fn: Callable[[], bool]) -> bool:
    try:
        return bool(fn())
    except Exception:  # health: allow BLE001 -- the caller's liveness check, polled every second; an unreadable check never stops or blocks sharing on its own
        logger.debug("vixi relay: liveness check failed", exc_info=True)
        return True


def _device_name() -> str:
    import platform
    import socket
    name = socket.gethostname().split(".")[0] or platform.node() or "this computer"
    return name[:80]
