"""Live view of the agent's cloud browser (docs/BROWSER-VIEW.md): ``/hermes-cloud/browser/*`` behind the chat's docked pane.

Attaches to the running Chromium(s) over CDP, read-mostly: it never replays the agent's own actions. It follows the page
targets, streams JPEG screencast frames for the tabs somebody watches, and reports pointer positions through a page-side
listener (trusted mouse events, which CDP-driven clicks also produce). Only a tab the agent *handed off* accepts input from
the user. Connections are lazy: nothing is attached until a client asks, and they are dropped when idle (handoffs stay in
memory regardless). Stdlib + websockets + httpx only (both already in the agent).
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import os
import re
import secrets
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator
from urllib.parse import parse_qs, urlsplit

import httpx
import websockets

from . import site_session

log = logging.getLogger("hermes_cloud.browser_view")

BINDING = "__hermesPointer"
# Reports trusted mouse events from the top frame only (iframes would report frame-relative coordinates).
POINTER_JS = """(() => {
  if (window.__hermesPtr || window !== window.top) return;
  window.__hermesPtr = 1;
  let last = 0;
  const send = (k, e) => {
    if (!e.isTrusted) return;
    try { window.%s(JSON.stringify({k, x: e.clientX, y: e.clientY, w: innerWidth, h: innerHeight})); } catch (_) {}
  };
  addEventListener('mousemove', e => { const n = performance.now(); if (n - last < 40) return; last = n; send('move', e); }, true);
  addEventListener('mousedown', e => send('down', e), true);
  addEventListener('mouseup', e => send('up', e), true);
})();""" % BINDING

FRAME_MIN_INTERVAL_S = 1 / 6          # per tab: at most 6 frames a second
POLL_INTERVAL_S = 0.5                 # background tabs render no screencast: capture them instead
MAX_FRAME_PX = 1024
JPEG_QUALITY = 55
VIEW_MIN_INTERVAL_S = 0.1
KEEPALIVE_S = 15.0
DISCOVER_INTERVAL_S = 2.0
IDLE_DETACH_S = 60.0
CALL_TIMEOUT_S = 15.0
MAX_POINTERS = 64
BUSY_S = 3.0                          # agent activity this recent locks the tab against the user
USER_NAV_S = 4.0                      # page changes this soon after the user's input are theirs, not the agent's
MAX_TABS = 32
TYPED_MASK = "[typed by the user]"
TYPED_TTL_S = 3600.0                  # how long typed values are scrubbed from what the agent reads
MAX_TYPED = 64
SKIP_URL = re.compile(r"^(devtools|chrome-extension|chrome-untrusted)://")
BLANK = re.compile(r"^(about:blank)?$")   # a fresh launch's empty page is not a tab (the agent's page opens by navigating)
REATTACH_S = 1.0                      # a watched tab without a CDP session is attached again, at most this often
PAGE_STATE_TIMEOUT_S = 2.0
# What a sign-in page looks like (page_state): its path, or a host made for signing in.
LOGIN_PATH = re.compile(r"/(login|log-in|signin|sign-in|sign_in|session|sessions/new|auth|oauth/authorize|u/login)(/|$|\?)", re.I)
LOGIN_HOST = ("login.", "accounts.", "auth.", "signin.")
# Read-only probe, evaluated in an isolated world (no page-visible globals, no events).
# A CAPTCHA counts only when the user could act on it: a rendered, visible iframe at least CAPTCHA_MIN_PX on each side, not
# reCAPTCHA's invisible badge (size=invisible) and not parked off-screen (reCAPTCHA v3's challenge frame). Ordinary sites load
# the invisible kind on every page, so counting it would tell the agent to stop and hand off on any browse task.
CAPTCHA_MIN_PX = 30
PAGE_STATE_JS = """(() => {
  const min = %d;
  const shown = (f) => {
    if (/[?&]size=invisible/.test(f.src)) return false;
    const r = f.getBoundingClientRect();
    if (r.width < min || r.height < min) return false;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight + 4000) return false;
    for (let e = f; e && e.nodeType === 1; e = e.parentElement) {
      const c = getComputedStyle(e);
      if (c.display === 'none' || c.visibility === 'hidden' || parseFloat(c.opacity) === 0) return false;
    }
    return true;
  };
  return {url: location.href,
    password: !!document.querySelector('input[type=password]:not([disabled])'),
    otp: !!document.querySelector('input[autocomplete=one-time-code]'),
    captcha: Array.from(document.querySelectorAll('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare"]')).some(shown),
    blocked: (() => {
      // A bot-protection page instead of the site (S13-B3: bestbuy.ca's Akamai "Access Denied"): which vendor, or ''.
      const t = (document.title || '').trim(), b = ((document.body && document.body.innerText) || '').slice(0, 2000);
      if (/^Access Denied$/i.test(t) && /Reference #|edgesuite|errors\.edgesuite/i.test(b)) return 'akamai';
      if (/^Just a moment\.\.\.$|^Attention Required! \| Cloudflare$/i.test(t) || document.querySelector('#challenge-form,#cf-challenge-running')) return 'cloudflare';
      if (document.querySelector('iframe[src*="captcha-delivery.com"]')) return 'datadome';
      if (document.querySelector('#px-captcha') || /^Access to this page has been denied/i.test(t)) return 'perimeterx';
      if (/Pardon Our Interruption/i.test(t) || /Request unsuccessful\. Incapsula/i.test(b)) return 'imperva';
      if (/^(403 Forbidden|Access Denied)$/i.test(t) && b.length < 600) return 'refused';
      // A bare human-check page (Amazon's "Robot or human?", Google's "unusual traffic"): short body only, so a shop page with a captcha footer never counts.
      if (b.length < 1500 && (/^(Robot or human\?|Are you a (robot|human)\?|Human Verification|Security Check)$/i.test(t) || /unusual traffic from your computer network|verify (that )?you('re| are) (a )?human/i.test(b))) return 'captcha';
      return '';
    })()};
})()""" % CAPTCHA_MIN_PX

CONTROLS_TIMEOUT_S = 2.5
CONTROLS_MAX_PROBES = 24
# Read-only probe for the cloud-browser floor (hermes_plugin/browser_risk.py), in the same isolated world: the visible clickable
# controls with their labels, what the code's selectors and click points resolve to, and the focused control. No clicks, no events.
CONTROLS_JS = """((q) => {
  const SEL = 'button,a[href],[role=button],[role=link],[role=menuitem],[role=tab],[role=switch],input[type=submit],' +
              'input[type=button],input[type=image],input[type=reset],summary,[onclick]';
  const txt = (e) => String(e.getAttribute('aria-label') || (e.tagName === 'INPUT' ? e.value : '') || e.innerText ||
                            e.textContent || e.title || e.alt || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  const ctl = (e) => {
    if (!e || e.nodeType !== 1) return null;
    const c = e.closest(SEL) || e;
    const t = String(c.getAttribute('type') || '').toLowerCase();
    const f = c.form || c.closest('form');
    const submit = !!f && ((c.tagName === 'BUTTON' && (t === '' || t === 'submit')) ||
                           (c.tagName === 'INPUT' && (t === 'submit' || t === 'image')));
    return {label: c === e || e.closest(SEL) ? txt(c) : (e.children.length ? '' : txt(e)), tag: c.tagName.toLowerCase(), id: String(c.id || '').slice(0, 60),
            name: String(c.getAttribute('name') || '').slice(0, 60),
            test: String(c.getAttribute('data-testid') || c.getAttribute('data-test') || '').slice(0, 60),
            cls: String(typeof c.className === 'string' ? c.className : '').slice(0, 80), submit,
            href: c.tagName === 'A' ? String(c.getAttribute('href') || '').slice(0, 120) : ''};
  };
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(e);
    return s.visibility !== 'hidden' && s.display !== 'none';
  };
  const out = {url: location.href, controls: [], sel: {}, pts: [], active: null};
  for (const e of document.querySelectorAll(SEL)) {
    if (out.controls.length >= 150) break;
    if (shown(e)) out.controls.push(ctl(e));
  }
  for (const s of q.sel) { try { out.sel[s] = ctl(document.querySelector(s)); } catch (_) { out.sel[s] = null; } }
  for (const p of q.pts) out.pts.push(ctl(document.elementFromPoint(p[0], p[1])));
  const a = document.activeElement;
  if (a && a !== document.body && a.nodeType === 1) {
    const f = a.form || a.closest('form');
    const btn = f && (f.querySelector('button:not([type=button]):not([type=reset]),input[type=submit],input[type=image]'));
    out.active = {field: ctl(a), submitBtn: btn ? ctl(btn) : null};
  }
  return out;
})(%s)"""

_SPECIAL_KEYS = {
    "Enter": 13, "Backspace": 8, "Tab": 9, "Escape": 27, "Delete": 46, "Home": 36, "End": 35, "PageUp": 33,
    "PageDown": 34, "ArrowLeft": 37, "ArrowUp": 38, "ArrowRight": 39, "ArrowDown": 40, " ": 32,
}


class ViewError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code = status, code

    def response(self) -> tuple[int, dict[str, str], bytes]:
        return self.status, {"content-type": "application/json"}, json.dumps(
            {"error": {"code": self.code, "message": str(self)}}).encode()


# ---------------------------------------------------------------------------------------------- discovery
def find_cdp_ports(proc_root: str = "/proc") -> list[int]:
    """Debugging ports of running Chromium browser processes (not renderers), newest first.

    ``--remote-debugging-port=N`` gives it directly; port 0 (ephemeral) is read from the user-data-dir's
    ``DevToolsActivePort``. ``--remote-debugging-pipe`` browsers cannot be attached to and are skipped."""
    found: list[tuple[float, int]] = []
    try:
        pids = [p for p in os.listdir(proc_root) if p.isdigit()]
    except OSError:
        return []
    for pid in pids:
        try:
            raw = Path(proc_root, pid, "cmdline").read_bytes()
        except OSError:
            continue
        argv = [a.decode("utf-8", "replace") for a in raw.split(b"\0") if a]
        if not argv or not re.search(r"(chrom|headless_shell)", os.path.basename(argv[0]), re.I):
            continue
        if any(a.startswith("--type=") for a in argv):
            continue
        port, data_dir = 0, None
        for a in argv:
            if a.startswith("--remote-debugging-port="):
                with contextlib.suppress(ValueError):
                    port = int(a.split("=", 1)[1])
            elif a.startswith("--user-data-dir="):
                data_dir = a.split("=", 1)[1]
        if port <= 0 and data_dir:
            try:
                port = int(Path(data_dir, "DevToolsActivePort").read_text(encoding="utf-8-sig").splitlines()[0])
            except (OSError, ValueError, IndexError):
                port = 0
        if port > 0:
            try:
                started = os.stat(Path(proc_root, pid)).st_mtime
            except OSError:
                started = 0.0
            found.append((started, port))
    return [p for _, p in sorted(found, reverse=True)]


# ---------------------------------------------------------------------------------------------- CDP connection
class Cdp:
    """One browser-level CDP websocket (flattened sessions)."""

    def __init__(self, ws: Any, on_event) -> None:
        self.ws = ws
        self.on_event = on_event
        self._id = 0
        self._pending: dict[int, asyncio.Future] = {}
        self.closed = asyncio.Event()
        self._reader = asyncio.ensure_future(self._read())

    async def _read(self) -> None:
        try:
            async for raw in self.ws:
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if "id" in msg:
                    fut = self._pending.pop(msg["id"], None)
                    if fut and not fut.done():
                        if "error" in msg:
                            fut.set_exception(ViewError(502, "browser_error", str(msg["error"].get("message", "cdp error"))))
                        else:
                            fut.set_result(msg.get("result") or {})
                elif "method" in msg:
                    try:
                        self.on_event(self, msg["method"], msg.get("params") or {}, msg.get("sessionId"))
                    except Exception:  # noqa: BLE001 - one bad event must not stop the reader
                        log.exception("browser_view: event handler failed")
        except Exception:  # noqa: BLE001
            pass
        finally:
            self.closed.set()
            for fut in self._pending.values():
                if not fut.done():
                    fut.set_exception(ViewError(502, "browser_unavailable", "The browser connection closed."))
                    fut.exception()   # mark retrieved: nobody may be awaiting it
            self._pending.clear()

    async def call(self, method: str, params: dict | None = None, session: str | None = None,
                   timeout: float = CALL_TIMEOUT_S) -> dict:
        if self.closed.is_set():
            raise ViewError(502, "browser_unavailable", "The browser connection closed.")
        self._id += 1
        msg: dict[str, Any] = {"id": self._id, "method": method, "params": params or {}}
        if session:
            msg["sessionId"] = session
        fut = asyncio.get_running_loop().create_future()
        self._pending[self._id] = fut
        await self.ws.send(json.dumps(msg))
        return await asyncio.wait_for(fut, timeout)

    async def close(self) -> None:
        with contextlib.suppress(Exception):
            await self.ws.close()
        self._reader.cancel()
        with contextlib.suppress(BaseException):
            await self._reader


# ---------------------------------------------------------------------------------------------- state
@dataclass
class Tab:
    id: str
    conn: Cdp
    title: str = ""
    url: str = ""
    loading: bool = False
    opened_by: str = "agent"
    last_activity: float = field(default_factory=lambda: time.time() * 1000)
    session: str | None = None
    vw: int = 0
    vh: int = 0
    frame: bytes = b""
    frame_id: int = 0
    frame_w: int = 0
    frame_h: int = 0
    frame_at: float = 0.0
    user_until: float = 0.0            # page changes before this follow the user's own input
    agent_at: float = 0.0              # monotonic time of the last thing the agent did here
    watchers: int = 0
    screencast: bool = False
    worker: asyncio.Task | None = None
    prep: asyncio.Future | None = None  # _prepare (session attach) in flight; page_state waits for it
    prep_at: float = 0.0               # monotonic time of the last _prepare start (re-attach is paced)

    def busy(self, handoff: dict | None) -> bool:
        """The agent is working in this tab right now (a handed-off tab is the user's)."""
        return handoff is None and time.monotonic() - self.agent_at < BUSY_S

    def public(self, handoff: dict | None, active: bool) -> dict[str, Any]:
        return {"id": self.id, "title": self.title, "url": self.url, "active": active, "loading": self.loading,
                "openedBy": self.opened_by, "handoff": handoff, "busy": self.busy(handoff),
                "lastActivityAt": int(self.last_activity)}


@dataclass(eq=False)
class Subscriber:
    tabs: frozenset[str]
    view_seq: int = -1
    pointer_seq: int = 0
    sent_frame: dict[str, int] = field(default_factory=dict)
    last_view_at: float = 0.0
    busy_sig: frozenset[str] = frozenset()


def sse(event: str, data: Any) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n".encode()


class BrowserViewer:
    def __init__(self, *, cdp_url: str | None = None, proc_root: str = "/proc",
                 idle_detach_s: float = IDLE_DETACH_S, discover_interval_s: float = DISCOVER_INTERVAL_S,
                 control=None) -> None:
        # ``control(method, path, body) -> (status, payload)``: the agent's control proxy, for per-site sessions (QA-160).
        self.control = control
        self._signin: dict[str, dict[str, str]] = {}   # tab -> {site, provider} handed off for a sign-in (kept until Done)
        self._restored: dict[tuple[Any, str], float] = {}   # (port, site) -> monotonic time cookies were last put back
        self.cdp_url = cdp_url if cdp_url is not None else os.environ.get("HERMES_BROWSER_CDP_URL") or None
        self.proc_root = proc_root
        self.idle_detach_s = idle_detach_s
        self.discover_interval_s = discover_interval_s
        self.epoch = secrets.token_hex(4)
        self.seq = 0
        self.tabs: dict[str, Tab] = {}
        self.handoffs: dict[str, dict[str, Any]] = {}
        self.pointers: deque[dict[str, Any]] = deque(maxlen=MAX_POINTERS)
        self._pointer_seq = 0
        self._conns: dict[str, Cdp] = {}          # endpoint -> connection
        self._subs: set[Subscriber] = set()
        self._changed = asyncio.Condition()
        self._supervisor: asyncio.Task | None = None
        self._idle_since = time.monotonic()
        self._user_input_until = 0.0
        self._typed: dict[str, float] = {}        # values the user typed into a pane -> expiry (monotonic); never logged
        self._typing: dict[str, str] = {}         # tab -> characters typed so far since the last Enter/Tab/click
        self._worlds: dict[str, int] = {}         # tab -> isolated-world execution context for page_state
        self.user_input_at = 0.0                  # wall time of the user's last input in any pane (linger_state)
        self._input_at_port: dict[int, float] = {}  # the same, per Chromium debugging port (one chat's browser)
        self._http = httpx.AsyncClient(timeout=3.0)

    # ------------------------------------------------------------------ lifecycle
    async def ensure(self) -> None:
        if self._supervisor is None or self._supervisor.done():
            self._supervisor = asyncio.ensure_future(self._supervise())
        self._idle_since = time.monotonic()
        # First caller waits for one discovery pass so /view answers truthfully.
        if not self._conns:
            await self._discover()

    async def aclose(self) -> None:
        if self._supervisor:
            self._supervisor.cancel()
            with contextlib.suppress(BaseException):
                await self._supervisor
        await self._detach_all()
        await self._http.aclose()

    async def _supervise(self) -> None:
        while True:
            await asyncio.sleep(self.discover_interval_s)
            if not self._subs and not self.handoffs and time.monotonic() - self._idle_since > self.idle_detach_s:
                await self._detach_all()
                return
            if self._subs:
                self._idle_since = time.monotonic()
            await self._discover()

    async def _endpoints(self) -> list[str]:
        if self.cdp_url:
            return [self.cdp_url]
        return [f"http://127.0.0.1:{p}" for p in await asyncio.to_thread(find_cdp_ports, self.proc_root)]

    async def _discover(self) -> None:
        for endpoint in list(self._conns):
            if self._conns[endpoint].closed.is_set():
                await self._drop(endpoint)
        for endpoint in await self._endpoints():
            if endpoint in self._conns:
                if self._subs:   # titles change without a reliable event: refresh while somebody watches
                    with contextlib.suppress(Exception):
                        for info in (await self._conns[endpoint].call("Target.getTargets")).get("targetInfos") or []:
                            self._target_info(self._conns[endpoint], info)
                continue
            try:
                await self._attach(endpoint)
            except Exception as exc:  # noqa: BLE001 - not up yet / not CDP: try again next pass
                log.debug("browser_view: attach %s failed: %s", endpoint, exc)

    async def _attach(self, endpoint: str) -> None:
        ws_url = endpoint
        if endpoint.startswith(("http://", "https://")):
            r = await self._http.get(endpoint.rstrip("/") + "/json/version")
            ws_url = r.json()["webSocketDebuggerUrl"]
        ws = await websockets.connect(ws_url, max_size=32 * 1024 * 1024, ping_interval=None, open_timeout=5)
        conn = Cdp(ws, self._on_event)
        self._conns[endpoint] = conn
        try:
            await conn.call("Target.setDiscoverTargets", {"discover": True})
            for info in (await conn.call("Target.getTargets")).get("targetInfos") or []:   # first view must not be empty
                self._target_info(conn, info)
        except Exception:
            await self._drop(endpoint)
            raise

    async def _drop(self, endpoint: str) -> None:
        conn = self._conns.pop(endpoint, None)
        if not conn:
            return
        for tid in [t.id for t in self.tabs.values() if t.conn is conn]:
            self._forget(tid)
        await conn.close()
        self._bump()

    async def _detach_all(self) -> None:
        for endpoint in list(self._conns):
            await self._drop(endpoint)

    # ------------------------------------------------------------------ change signalling
    def _bump(self) -> None:
        self.seq += 1
        asyncio.ensure_future(self._notify())

    async def _notify(self) -> None:
        async with self._changed:
            self._changed.notify_all()

    # ------------------------------------------------------------------ CDP events
    def _on_event(self, conn: Cdp, method: str, p: dict, session: str | None) -> None:
        if method in ("Target.targetCreated", "Target.targetInfoChanged"):
            self._target_info(conn, p.get("targetInfo") or {})
        elif method == "Target.targetDestroyed":
            self._forget(p.get("targetId", ""))
        elif method == "Target.detachedFromTarget":
            for t in self.tabs.values():
                if t.session and t.session == p.get("sessionId"):
                    t.session, t.screencast = None, False
        elif method == "Page.screencastFrame" and session:
            self._on_frame(conn, session, p)
        elif method == "Page.frameStartedLoading" and session:
            self._set_loading(session, True)
        elif method == "Page.frameStoppedLoading" and session:
            self._set_loading(session, False)
        elif method == "Runtime.bindingCalled" and p.get("name") == BINDING and session:
            self._on_pointer(session, p.get("payload", ""))

    def _tab_by_session(self, session: str) -> Tab | None:
        return next((t for t in self.tabs.values() if t.session == session), None)

    def _target_info(self, conn: Cdp, info: dict) -> None:
        tid = info.get("targetId")
        if not tid or info.get("type") != "page" or SKIP_URL.match(info.get("url") or ""):
            return
        tab = self.tabs.get(tid)
        if tab is None:
            if len(self.tabs) >= MAX_TABS or BLANK.match(info.get("url") or ""):
                return
            tab = self.tabs[tid] = Tab(id=tid, conn=conn)
            if info.get("openerId") is None and self._user_input_until > time.monotonic():
                tab.opened_by = "user"
            else:
                tab.agent_at = time.monotonic()
            tab.prep, tab.prep_at = asyncio.ensure_future(self._prepare(tab)), time.monotonic()
            self._bump()
        title, url = info.get("title") or "", info.get("url") or ""
        if (title, url) != (tab.title, tab.url):
            tab.title, tab.url = title, url
            tab.last_activity = time.time() * 1000
            if not self._user_drove(tab):
                tab.agent_at = time.monotonic()
            self._bump()

    def _forget(self, tid: str) -> None:
        tab = self.tabs.pop(tid, None)
        self.handoffs.pop(tid, None)
        self._worlds.pop(tid, None)
        if tab and tab.worker:
            tab.worker.cancel()
        if tab:
            self._bump()

    @staticmethod
    def _user_drove(tab: Tab) -> bool:
        return time.monotonic() < tab.user_until

    def _set_loading(self, session: str, loading: bool) -> None:
        tab = self._tab_by_session(session)
        if tab and tab.loading != loading:
            tab.loading = loading
            if loading and not self._user_drove(tab):
                tab.agent_at = time.monotonic()
            self._bump()

    async def _prepare(self, tab: Tab) -> None:
        """Attach a session and install the pointer listener; failures leave the tab listed without frames."""
        try:
            res = await tab.conn.call("Target.attachToTarget", {"targetId": tab.id, "flatten": True})
            tab.session = res["sessionId"]
            await tab.conn.call("Page.enable", session=tab.session)
            await tab.conn.call("Runtime.enable", session=tab.session)   # bindingCalled needs it
            await tab.conn.call("Runtime.addBinding", {"name": BINDING}, session=tab.session)
            await tab.conn.call("Page.addScriptToEvaluateOnNewDocument", {"source": POINTER_JS}, session=tab.session)
            await tab.conn.call("Runtime.evaluate", {"expression": POINTER_JS}, session=tab.session)
            self._sync_watchers()
        except Exception as exc:  # noqa: BLE001
            log.debug("browser_view: prepare %s failed: %s", tab.id, exc)

    def _on_pointer(self, session: str, payload: str) -> None:
        tab = self._tab_by_session(session)
        try:
            d = json.loads(payload)
            x, y, w, h = float(d["x"]), float(d["y"]), float(d["w"]), float(d["h"])
        except (ValueError, KeyError, TypeError):
            return
        if not tab or w <= 0 or h <= 0 or d.get("k") not in ("move", "down", "up"):
            return
        tab.vw, tab.vh = int(w), int(h)
        self._pointer_seq += 1
        user = time.monotonic() < self._user_input_until
        self.pointers.append({"tab": tab.id, "x": max(0.0, min(x, w)), "y": max(0.0, min(y, h)), "w": int(w), "h": int(h),
                              "kind": d["k"], "seq": self._pointer_seq, "at": int(time.time() * 1000),
                              "source": "user" if user else "agent"})
        if not user:
            tab.last_activity = time.time() * 1000
            tab.agent_at = time.monotonic()
        self._bump()

    # ------------------------------------------------------------------ frames
    def _on_frame(self, conn: Cdp, session: str, p: dict) -> None:
        tab = self._tab_by_session(session)
        asyncio.ensure_future(self._ack(conn, session, p.get("sessionId")))
        if not tab:
            return
        meta = p.get("metadata") or {}
        try:
            raw = base64.b64decode(p.get("data", ""))
        except ValueError:
            return
        self._store_frame(tab, raw, int(meta.get("deviceWidth") or tab.vw or 0), int(meta.get("deviceHeight") or tab.vh or 0))

    async def _ack(self, conn: Cdp, session: str, frame_session: Any) -> None:
        # The ack is the backpressure: Chromium sends the next frame only after it.
        await asyncio.sleep(FRAME_MIN_INTERVAL_S)
        with contextlib.suppress(Exception):
            await conn.call("Page.screencastFrameAck", {"sessionId": frame_session}, session=session)

    def _store_frame(self, tab: Tab, raw: bytes, w: int, h: int) -> None:
        if not raw:
            return
        now = time.monotonic()
        tab.frame, tab.frame_at = raw, now
        tab.frame_id += 1
        if w > 0 and h > 0:
            tab.frame_w, tab.frame_h = w, h
            tab.vw, tab.vh = w, h
        asyncio.ensure_future(self._notify())

    def _sync_watchers(self) -> None:
        wanted: dict[str, int] = {}
        for sub in self._subs:
            for tid in sub.tabs:
                wanted[tid] = wanted.get(tid, 0) + 1
        for tab in self.tabs.values():
            tab.watchers = wanted.get(tab.id, 0)
            # A failed attach or a detach (renderer crash) used to leave the tab listed forever without a picture (QA-158).
            if tab.watchers and not tab.session and (tab.prep is None or tab.prep.done()) and time.monotonic() - tab.prep_at >= REATTACH_S:
                tab.prep, tab.prep_at = asyncio.ensure_future(self._prepare(tab)), time.monotonic()
            running = tab.worker is not None and not tab.worker.done()
            if tab.watchers and tab.session and not running:
                tab.worker = asyncio.ensure_future(self._frame_loop(tab))
            elif not tab.watchers and running:
                tab.worker.cancel()

    async def _frame_loop(self, tab: Tab) -> None:
        """Screencast while it delivers; capture on a timer while the tab is in the background (no frames then)."""
        try:
            if not tab.session:
                return
            await self._start_screencast(tab)
            while tab.watchers and tab.session:
                before = tab.frame_id
                await asyncio.sleep(0.4 if not tab.frame else 1.2 if tab.screencast else POLL_INTERVAL_S)
                if tab.frame_id != before and tab.screencast:
                    continue
                await self._capture(tab)
                if tab.screencast and tab.frame_id == before + 1:
                    await self._start_screencast(tab)   # nudge a stalled screencast
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            log.debug("browser_view: frame loop %s ended: %s", tab.id, exc)
        finally:
            if tab.session and tab.screencast:
                tab.screencast = False
                with contextlib.suppress(Exception):
                    await tab.conn.call("Page.stopScreencast", session=tab.session, timeout=3)

    async def _start_screencast(self, tab: Tab) -> None:
        await tab.conn.call("Page.startScreencast", {"format": "jpeg", "quality": JPEG_QUALITY, "maxWidth": MAX_FRAME_PX,
                                                     "maxHeight": MAX_FRAME_PX, "everyNthFrame": 1}, session=tab.session)
        tab.screencast = True

    async def _capture(self, tab: Tab) -> None:
        res = await tab.conn.call("Page.captureScreenshot", {"format": "jpeg", "quality": JPEG_QUALITY}, session=tab.session)
        w = h = 0
        with contextlib.suppress(Exception):
            m = await tab.conn.call("Page.getLayoutMetrics", session=tab.session)
            vp = m.get("cssVisualViewport") or {}
            w, h = int(vp.get("clientWidth") or 0), int(vp.get("clientHeight") or 0)
        self._store_frame(tab, base64.b64decode(res.get("data", "")), w, h)

    # ------------------------------------------------------------------ views
    def _active_id(self) -> str | None:
        if not self.tabs:
            return None
        return max(self.tabs.values(), key=lambda t: t.last_activity).id

    def snapshot(self, sub: Subscriber | None = None) -> dict[str, Any]:
        active = self._active_id()
        tabs = [t.public(self.handoffs.get(t.id), t.id == active) for t in self.tabs.values()]
        newest = self.pointers[-1] if self.pointers else None
        events: list[dict[str, Any]] = []
        if sub is not None:
            events = [p for p in self.pointers if p["kind"] == "down" and p["seq"] > sub.pointer_seq][-32:]
            sub.pointer_seq = self._pointer_seq
        return {"version": 1, "state": "ready" if self._conns else "none", "epoch": self.epoch, "seq": self.seq,
                "tabs": tabs, "pointer": newest, "pointerEvents": events}

    async def view(self) -> dict[str, Any]:
        await self.ensure()
        return self.snapshot()

    def frame_event(self, tab: Tab) -> dict[str, Any]:
        return {"tab": tab.id, "id": tab.frame_id, "w": tab.frame_w or tab.vw, "h": tab.frame_h or tab.vh,
                "at": int(time.time() * 1000), "data": base64.b64encode(tab.frame).decode()}

    async def stream(self, tab_ids: list[str]) -> AsyncIterator[bytes]:
        await self.ensure()
        sub = Subscriber(tabs=frozenset(tab_ids[:8]))
        self._subs.add(sub)
        self._sync_watchers()
        try:
            yield sse("view", self.snapshot(sub))
            sub.view_seq = self.seq
            last_out = time.monotonic()
            while True:
                try:
                    async with self._changed:
                        await asyncio.wait_for(self._changed.wait(), timeout=1.0)
                except asyncio.TimeoutError:
                    pass
                self._sync_watchers()
                out = False
                busy = frozenset(t.id for t in self.tabs.values() if t.busy(self.handoffs.get(t.id)))
                if busy != sub.busy_sig:          # busy ends by timeout, not by an event
                    sub.busy_sig = busy
                    self._bump()
                for tid in sub.tabs:
                    tab = self.tabs.get(tid)
                    if tab and tab.frame_id > sub.sent_frame.get(tid, 0) and tab.frame:
                        sub.sent_frame[tid] = tab.frame_id
                        yield sse("frame", self.frame_event(tab))
                        out = True
                now = time.monotonic()
                if self.seq != sub.view_seq and now - sub.last_view_at < VIEW_MIN_INTERVAL_S:
                    await asyncio.sleep(VIEW_MIN_INTERVAL_S - (now - sub.last_view_at))   # coalesce, never drop
                    now = time.monotonic()
                if self.seq != sub.view_seq and now - sub.last_view_at >= VIEW_MIN_INTERVAL_S:
                    sub.view_seq, sub.last_view_at = self.seq, now
                    yield sse("view", self.snapshot(sub))
                    out = True
                if out:
                    last_out = now
                elif now - last_out >= KEEPALIVE_S:
                    last_out = now
                    yield b": keepalive\n\n"
        finally:
            self._subs.discard(sub)
            self._sync_watchers()
            self._idle_since = time.monotonic()

    async def latest_frame(self, tab_id: str) -> tuple[bytes, dict[str, str]]:
        await self.ensure()
        tab = self._tab(tab_id)
        if not tab.frame or time.monotonic() - tab.frame_at > 2:
            if not tab.session:
                raise ViewError(502, "browser_unavailable", "The tab is not ready yet.")
            await self._capture(tab)
        return tab.frame, {"x-frame-id": str(tab.frame_id), "x-frame-w": str(tab.frame_w or tab.vw),
                           "x-frame-h": str(tab.frame_h or tab.vh)}

    # ------------------------------------------------------------------ actions
    def _tab(self, tab_id: str) -> Tab:
        tab = self.tabs.get(tab_id)
        if not tab:
            raise ViewError(404, "not_found", "No such tab.")
        return tab

    def handoff(self, message: str, tab_id: str | None = None, site: str | None = None, provider: str | None = None) -> dict[str, Any]:
        """Agent socket: leave a tab open for the user. Default: the most recently active tab."""
        message = (message or "").strip()
        if not message or len(message) > 500:
            raise ViewError(400, "invalid", "message is required (max 500 characters).")
        if tab_id:
            tab = self._tab(tab_id)
        else:
            tid = self._active_id()
            if not tid:
                raise ViewError(409, "browser_unavailable", "There is no open browser tab to hand off.")
            tab = self.tabs[tid]
        self.handoffs[tab.id] = {"message": message, "at": int(time.time() * 1000)}
        # A sign-in handed to the user (the site is named, or the tab is on a sign-in page): when they tap Done, the cookies
        # their sign-in left for that site alone are kept (_save_session). The social provider is only a label.
        host = site_session.host_of(site or "") or (site_session.host_of(tab.url) if self._looks_like_signin(tab.url) else "")
        if host:
            self._signin[tab.id] = {"site": site_session.site_key(host), "provider": re.sub(r"[^a-z]", "", (provider or "").lower())[:20]}
        else:
            self._signin.pop(tab.id, None)
        tab.last_activity = time.time() * 1000
        self._bump()
        return {"ok": True, "tab": tab.id, "url": tab.url}

    def linger_state(self, port: int | None = None) -> dict[str, Any]:
        """What keeps a finished turn's browser alive (hermes_plugin/browser_linger.py): a handoff, or recent user input.
        ``port`` names one chat's Chromium, so another chat's handoff never keeps (or saves) this one; without it the
        answer covers every browser on the instance."""
        if port is None or self.cdp_url:
            tabs = list(self.tabs.values())
            input_at = self.user_input_at
        else:
            conns = self._conns_for(port)
            tabs = [t for t in self.tabs.values() if t.conn in conns]
            input_at = self._input_at_port.get(port, 0.0)
        return {"tabs": len(tabs), "handoff": any(t.id in self.handoffs for t in tabs),
                "userInputAt": int(input_at * 1000)}

    async def page_state(self, port: int | None = None) -> dict[str, Any]:
        """Read-only: is the calling chat's tab a sign-in page (password field, sign-in URL), a code or a CAPTCHA?
        ``port`` is that chat's Chromium debugging port (the plugin asks upstream for it); without it the answer comes
        only when exactly one browser runs, so a lingering browser of another chat is never mistaken for this one.
        ``{}`` when it can't tell (no tab, CDP error, slower than 2 s). Feeds the login-wall note in browser_exec results."""
        try:
            return await asyncio.wait_for(self._page_state(port), PAGE_STATE_TIMEOUT_S)
        except Exception:  # noqa: BLE001 - fail-soft: the tool result just carries no note
            return {}

    def _conns_for(self, port: int | None) -> list[Cdp]:
        if port is None or self.cdp_url:   # a fixed endpoint (dev override) is the only browser there is
            return list(self._conns.values())
        return [c for e, c in self._conns.items() if _endpoint_port(e) == port]

    async def _agent_tab(self, port: int | None) -> Tab | None:
        """The tab the agent worked in last, in the browser ``port`` names (the only browser when no port is given), with its
        CDP session attached; None when it can't be told (no browser, several browsers and none named, no tab, no session)."""
        conns = self._conns_for(port)
        if port is None or not conns:
            # A browser this turn just started is not attached yet (ensure() discovers only while nothing is).
            await self._discover()
            conns = self._conns_for(port)
        if len(conns) != 1:
            return None   # not attached, or several browsers and none named: not this chat's to judge
        conn = conns[0]
        # The page the agent just opened may not have reached us as an event yet.
        for info in (await conn.call("Target.getTargets")).get("targetInfos") or []:
            self._target_info(conn, info)
        tabs = [t for t in self.tabs.values() if t.conn is conn]
        if not tabs:
            return None
        tab = max(tabs, key=lambda t: (t.agent_at, t.last_activity))
        if not tab.session and tab.prep is not None:
            await asyncio.shield(tab.prep)   # first look at a fresh tab: its session attach is still in flight
        return tab if tab.session else None

    async def _world_eval(self, tab: Tab, expression: str) -> Any:
        """Evaluate ``expression`` in the tab's isolated world (no page-visible globals, no events); None on a script error."""
        res = None
        for attempt in range(2):   # the cached world dies with a navigation: make a fresh one once
            ctx_id = self._worlds.get(tab.id)
            if ctx_id is None or attempt:
                tree = await tab.conn.call("Page.getFrameTree", session=tab.session)
                frame_id = ((tree.get("frameTree") or {}).get("frame") or {}).get("id")
                world = await tab.conn.call("Page.createIsolatedWorld", {"frameId": frame_id, "worldName": "vixi-page-state"},
                                            session=tab.session)
                ctx_id = self._worlds[tab.id] = int(world["executionContextId"])
            try:
                res = await tab.conn.call("Runtime.evaluate", {"expression": expression, "returnByValue": True,
                                                               "contextId": ctx_id}, session=tab.session)
            except ViewError:
                if attempt:
                    raise
                continue
            if "exceptionDetails" not in res:
                break
        return ((res or {}).get("result") or {}).get("value")

    async def _page_state(self, port: int | None) -> dict[str, Any]:
        tab = await self._agent_tab(port)
        if tab is None:
            return {}
        val = await self._world_eval(tab, PAGE_STATE_JS)
        if not isinstance(val, dict):
            return {}
        return page_facts(val, tab.id, tab.id in self.handoffs)

    async def controls(self, port: int | None, probe: dict[str, Any]) -> dict[str, Any]:
        """Read-only (docs/AUTO-MODE.md "Cloud browser floor"): what the calling chat's current tab would do when acted on.
        ``probe`` = ``{sel: [css selector], pts: [[x, y]]}``; the answer is ``{url, controls, sel, pts, active}`` where each
        control is ``{label, tag, id, name, test, cls, href, submit}`` (``controls``: the visible clickable ones, ``sel``/``pts``:
        what each selector / viewport point resolves to, ``active``: the focused control). ``{}`` when it can't tell (no tab,
        CDP error, slower than 2.5 s): the plugin then fails closed."""
        sel = [str(x)[:200] for x in (probe.get("sel") or [])[:CONTROLS_MAX_PROBES] if isinstance(x, str)]
        pts = [[float(p[0]), float(p[1])] for p in (probe.get("pts") or [])[:CONTROLS_MAX_PROBES]
               if isinstance(p, (list, tuple)) and len(p) == 2 and all(isinstance(v, (int, float)) for v in p)]
        try:
            return await asyncio.wait_for(self._controls(port, sel, pts), CONTROLS_TIMEOUT_S)
        except Exception:  # noqa: BLE001 - fail-soft here, fail-closed in the plugin
            return {}

    async def _controls(self, port: int | None, sel: list[str], pts: list[list[float]]) -> dict[str, Any]:
        tab = await self._agent_tab(port)
        if tab is None:
            return {}
        val = await self._world_eval(tab, CONTROLS_JS % json.dumps({"sel": sel, "pts": pts}))
        return val if isinstance(val, dict) else {}

    @staticmethod
    def _looks_like_signin(url: str) -> bool:
        try:
            u = urlsplit(url)
        except ValueError:
            return False
        return bool(LOGIN_PATH.search(u.path or "/") or (u.hostname or "").startswith(LOGIN_HOST))

    async def release(self, tab_id: str) -> dict[str, Any]:
        tab = self._tab(tab_id)
        self.handoffs.pop(tab_id, None)
        pending = self._signin.pop(tab_id, None)
        self._bump()
        if pending:
            await self._save_session(tab, pending["site"], pending["provider"])
        return {"ok": True}

    async def _save_session(self, tab: Tab, site: str, provider: str) -> bool:
        """Done on a sign-in handoff: keep this site's cookies (encrypted, per user, in control's vault) so the sign-in survives
        the browser closing and instance restarts. Never raises: a failure only means the user signs in again next time."""
        if self.control is None:
            return False
        try:
            got = await asyncio.wait_for(tab.conn.call("Storage.getCookies"), 5.0)
            cookies = site_session.pick(site, got.get("cookies") or [])
            if not cookies:
                return False
            status, _ = await self.control("POST", "/internal/instance/browser-sessions",
                                           {"site": site, "provider": provider, "cookies": cookies})
            return status in (200, 201)
        except Exception:  # noqa: BLE001
            log.warning("browser_view: could not keep the %s session", site, exc_info=True)
            return False

    async def restore_session(self, site: str, port: int | None = None) -> dict[str, Any]:
        """Put a site's kept cookies back into this chat's browser (before the page is reloaded). Once per site per 10 minutes
        per browser, so an expired session is not restored in a loop. ``{restored: n}``."""
        site = site_session.site_key(site)
        if self.control is None or not site:
            return {"restored": 0}
        key = (port, site)
        if time.monotonic() - self._restored.get(key, -1e9) < 600:
            return {"restored": 0, "already": True}
        try:
            status, payload = await self.control("GET", f"/internal/instance/browser-sessions/{site}")
            cookies = site_session.for_restore(site, (payload or {}).get("cookies")) if status == 200 else []
            conns = self._conns_for(port)
            if not cookies or len(conns) != 1:
                return {"restored": 0}
            self._restored[key] = time.monotonic()
            await asyncio.wait_for(conns[0].call("Storage.setCookies", {"cookies": cookies}), 5.0)
            return {"restored": len(cookies)}
        except Exception:  # noqa: BLE001
            return {"restored": 0}

    async def close_tab(self, tab_id: str) -> dict[str, Any]:
        tab = self._tab(tab_id)
        await tab.conn.call("Target.closeTarget", {"targetId": tab_id})
        self._forget(tab_id)
        return {"ok": True}

    async def activate(self, tab_id: str) -> dict[str, Any]:
        tab = self._tab(tab_id)
        await tab.conn.call("Target.activateTarget", {"targetId": tab_id})
        return {"ok": True}

    async def send_input(self, d: dict[str, Any]) -> dict[str, Any]:
        tab = self._tab(str(d.get("tab", "")))
        if tab.busy(self.handoffs.get(tab.id)):
            raise ViewError(409, "agent_busy", "Vixi is working in this tab right now; try again in a moment.")
        if not tab.session:
            raise ViewError(502, "browser_unavailable", "The tab is not ready yet.")
        kind = d.get("type")
        self.user_input_at = time.time()
        port = next((_endpoint_port(e) for e, c in self._conns.items() if c is tab.conn), None)
        if port is not None:
            self._input_at_port[port] = self.user_input_at
        self._user_input_until = time.monotonic() + 0.6
        tab.user_until = time.monotonic() + USER_NAV_S
        send = lambda m, p: tab.conn.call(m, p, session=tab.session)  # noqa: E731
        if kind == "click":
            self._typing.pop(tab.id, None)
        if kind in ("click", "move"):
            x, y = self._xy(tab, d)
            if kind == "move":
                await send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
            else:
                button = d.get("button") if d.get("button") in ("left", "right", "middle") else "left"
                base = {"x": x, "y": y, "button": button, "clickCount": 1}
                await send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
                await send("Input.dispatchMouseEvent", {**base, "type": "mousePressed"})
                await send("Input.dispatchMouseEvent", {**base, "type": "mouseReleased"})
        elif kind == "scroll":
            x, y = self._xy(tab, d)
            dx, dy = self._num(d, "dx", -5000, 5000), self._num(d, "dy", -5000, 5000)
            await send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": dx, "deltaY": dy})
        elif kind == "key":
            key = d.get("key")
            if not isinstance(key, str) or not 1 <= len(key) <= 20:
                raise ViewError(400, "invalid", "key must be a key name like Enter or a single character.")
            code = _SPECIAL_KEYS.get(key)
            if code is None and len(key) != 1:
                raise ViewError(400, "invalid", f"unsupported key {key}")
            self.note_key(tab.id, key)
            ev: dict[str, Any] = {"key": key, "windowsVirtualKeyCode": code or ord(key.upper())}
            text = "\r" if key == "Enter" else (key if len(key) == 1 else "")
            await send("Input.dispatchKeyEvent", {**ev, "type": "keyDown", **({"text": text} if text else {})})
            await send("Input.dispatchKeyEvent", {**ev, "type": "keyUp"})
        elif kind == "text":
            text = d.get("text")
            if not isinstance(text, str) or not text or len(text) > 2000:
                raise ViewError(400, "invalid", "text is required (max 2000 characters).")
            self.note_text(tab.id, text)
            await send("Input.insertText", {"text": text})
        else:
            raise ViewError(400, "invalid", "type must be click, move, scroll, key or text.")
        return {"ok": True}

    def note_text(self, tab_id: str, text: str) -> None:
        """Remember a value the user typed in the pane so it can be scrubbed from tool results (TST-hand5-w-001)."""
        if len(text) >= 2:
            self._typed[text] = time.monotonic() + TYPED_TTL_S
            while len(self._typed) > MAX_TYPED:
                self._typed.pop(next(iter(self._typed)))

    def note_key(self, tab_id: str, key: str) -> None:
        """Key-by-key typing builds the same kind of value; Enter/Tab/Escape/click end it."""
        prev = self._typing.get(tab_id, "")
        if len(key) != 1:
            self._typing.pop(tab_id, None)
            return
        if prev:
            self._typed.pop(prev, None)
        self._typing[tab_id] = prev + key
        self.note_text(tab_id, prev + key)

    def scrub(self, text: str) -> str:
        """``text`` with every remembered user-typed value replaced by a mask."""
        now = time.monotonic()
        for v in [v for v, until in self._typed.items() if until < now]:
            del self._typed[v]
        for v in sorted(self._typed, key=len, reverse=True):
            text = text.replace(v, TYPED_MASK)
        return text

    @staticmethod
    def _num(d: dict, k: str, lo: float, hi: float) -> float:
        v = d.get(k, 0)
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise ViewError(400, "invalid", f"{k} must be a number")
        return max(lo, min(float(v), hi))

    def _xy(self, tab: Tab, d: dict) -> tuple[float, float]:
        x, y = self._num(d, "x", 0, 100_000), self._num(d, "y", 0, 100_000)
        w, h = self._num(d, "w", 0, 100_000), self._num(d, "h", 0, 100_000)
        vw, vh = (tab.frame_w or tab.vw), (tab.frame_h or tab.vh)
        if w > 0 and h > 0 and vw > 0 and vh > 0:
            return x * vw / w, y * vh / h
        return x, y

    # ------------------------------------------------------------------ HTTP (tunnel local handler)
    async def dispatch(self, method: str, path: str, body: bytes) -> tuple[int, dict[str, str], Any]:
        route, _, query = path.partition("?")
        route = route.rstrip("/")
        rest = route[len("/hermes-cloud/browser"):]
        try:
            if rest == "/view" and method == "GET":
                return 200, {"content-type": "application/json"}, json.dumps(await self.view()).encode()
            if rest == "/stream" and method == "GET":
                raw = (parse_qs(query).get("tabs") or [""])[0]
                tabs = [t for t in raw.split(",") if re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", t)]
                return 200, {"content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no"}, \
                    self.stream(tabs)
            m = re.fullmatch(r"/tabs/([^/]+)/(frame|release|activate)", rest)
            if m:
                tab_id, action = m.group(1), m.group(2)
                if action == "frame" and method == "GET":
                    data, hdrs = await self.latest_frame(tab_id)
                    return 200, {"content-type": "image/jpeg", "cache-control": "no-store", **hdrs}, data
                if action == "release" and method == "POST":
                    return _json(200, await self.release(tab_id))
                if action == "activate" and method == "POST":
                    return _json(200, await self.activate(tab_id))
            m = re.fullmatch(r"/tabs/([^/]+)", rest)
            if m and method == "DELETE":
                return _json(200, await self.close_tab(m.group(1)))
            if rest == "/input" and method == "POST":
                try:
                    data = json.loads(body) if body else None
                except ValueError:
                    data = None
                if not isinstance(data, dict):
                    raise ViewError(400, "invalid", "JSON object expected.")
                return _json(200, await self.send_input(data))
            return _json(404, {"error": {"code": "not_found", "message": route}})
        except ViewError as e:
            return e.response()
        except asyncio.TimeoutError:
            return ViewError(504, "browser_unavailable", "The browser did not answer in time.").response()


def _endpoint_port(endpoint: str) -> int | None:
    from urllib.parse import urlsplit
    try:
        return urlsplit(endpoint).port
    except ValueError:
        return None


def page_facts(val: dict[str, Any], tab_id: str, handoff: bool) -> dict[str, Any]:
    """page_state's answer from the probe's raw values: adds ``login`` (password field or a sign-in URL / host)."""
    from urllib.parse import urlsplit
    url = str(val.get("url") or "")
    try:
        u = urlsplit(url)
        host, origin = (u.hostname or "").lower(), (f"{u.scheme}://{u.netloc}" if u.scheme in ("http", "https") else "")
    except ValueError:
        host, origin, u = "", "", None
    path = (u.path + ("?" + u.query if u.query else "")) if u else ""
    password = bool(val.get("password"))
    login = password or bool(path and LOGIN_PATH.search(path)) or host.startswith(LOGIN_HOST)
    return {"tab": tab_id, "url": url, "origin": origin, "host": host, "login": login, "password": password,
            "otp": bool(val.get("otp")), "captcha": bool(val.get("captcha")), "handoff": handoff,
            "blocked": str(val.get("blocked") or "")[:40]}


def _json(status: int, payload: Any) -> tuple[int, dict[str, str], bytes]:
    return status, {"content-type": "application/json"}, json.dumps(payload).encode()
