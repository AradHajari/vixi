"""Live screens of the user's paired computers (docs/SCREEN-VIEW.md): ``/hermes-cloud/screens/*`` behind the chat's Live pane.

Two halves:
* activity: the sidecar's node-tool path (agent.py ``node_tool``) reports each call that reaches a device (``begin`` / ``end``):
  newest per device, recent per chat, with a human title (``Clicking "Send" in Mail``, ``$ npm test``, ``Reading ~/x.txt``).
  Window and element names come from what earlier computer results listed (pid -> app, element token -> label), so a click
  that only names a token still reads as a sentence. Typed text never appears in a title.
* frames: ``screen.frame`` pulled from the node over hands, only while somebody watches that device: one capture in flight per
  device, at most 4 a second while a step runs there (or ran in the last few seconds), 1 a second otherwise. No viewer, no capture.

Calls go through ``HandsRouter.call`` (raw ``tool.invoke``), not ``invoke``: a frame is not a tool call of the chat, so it must not
show in ``inflight``, count as an active run or wake the status report several times a second.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import sqlite3
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator, Callable
from urllib.parse import parse_qs, unquote

from .hands import VIXI_CHROME, HandsError, HandsRouter, root_session

log = logging.getLogger("hermes_cloud.screen_view")

CAP_SCREEN_VIEW = "screen.view"
ACTIVE_FPS_S = 0.25          # ≤ 4 fps while a step is running on the device
IDLE_FPS_S = 1.0             # ≤ 1 fps otherwise
ACTIVE_LINGER_MS = 5_000     # a step that ended this recently still counts as running for pacing (the next step is coming)
FRAME_TIMEOUT_S = 10.0
FRAME_ARGS = {"max_w": 1280, "quality": 60}
ERROR_BACKOFF_S = {"screen_view_off": 10.0, "environment_problem": 30.0, "unknown_tool": 30.0}
DEFAULT_BACKOFF_S = 3.0
KEEPALIVE_S = 15.0
VIEW_MIN_INTERVAL_S = 0.1
MAX_WATCH = 8
RECENT_PER_SESSION = 20
RECENT_SESSION_MS = 30 * 60_000    # a chat that worked on a device this recently is listed in its `sessions`
SESSION_DEVICES_TTL_S = 2.0
MEMO_MAX = 600
FRAME_KEEP_S = 30.0                # the last picture of a screen nobody watches any more is dropped after this
PRUNE_EVERY_S = 300.0              # how often the activity maps are pruned (on a new activity)
RECENT_KEEP_MS = 6 * 3600_000      # a chat's recent activities are kept this long after its last one
RECENT_SESSIONS_MAX = 300          # ... and for at most this many chats (oldest dropped)
TITLE_MAX = 120
DEVICE_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")

# ---- browser screens: a tile per browser Vixi works in (the Chrome extension tab, the Vixi Chrome window, Safari), fed by
# window/tab-scoped captures (`browser.screenshot` with `live`), never the whole display. Virtual device id:
# "<node device id>:browser:<kind>:<tab>" (one screen per TAB Vixi works in; the old "<node>:browser:<kind>" still resolves to
# that browser's most recently used tab).
VB_SEP = ":browser:"
MAX_TABS = 12                    # tab screens kept per browser (the most recently used; older idle ones are dropped)
MAX_DEVICES = 64                 # SCREEN_MAX_DEVICES of the protocol
TAB_RACE_S = 3.0                 # a tab used this recently is not dropped because a `browser.tabs` answer (started earlier) lacks it
COMPUTER_TAKEOVER_TTL_S = 1800.0  # a computer takeover (no input to renew it) is handed back to Vixi after this long
TOOK_OVER_MESSAGE = "The user took over this computer; ask them to hand it back or continue when they say so."
BROWSER_ACTIVE_FPS_S = 0.5       # <= 2 fps while a step runs in that browser
BROWSER_IDLE_FPS_S = 4.0         # a watched but quiet browser refreshes now and then
BROWSER_FRAME_ARGS = {"live": True, "max_w": 960, "quality": 55, "max_b64": 270_000}   # <= 200 KB of JPEG per frame
BROWSER_BACKOFF_S = 3.0
BROWSER_SETTLE_MS = 800          # a picture taken this long after the last step ended is the one left on the tile
BROWSER_PAUSED_POLL_S = 1.0      # Vixi's tab is in the background: ask again this often (no picture is re-sent), resume as soon as it is selected
BG_MESSAGE = "Vixi's tab is in the background in its browser window. Showing the last view; it resumes when the tab is selected."
# node error code -> (HTTP status, code shown on the tile): codes the tile can explain; anything else stays `capture_failed`
BROWSER_PASS_CODES = {"screen_recording_denied": 409}
TAKEOVER_TTL_S = 600.0           # a takeover nobody uses for this long is handed back to Vixi
BROWSER_LABELS = {"chrome": "Chrome", "vixi-chrome": "Vixi Chrome", "safari": "Safari", "edge": "Edge", "brave": "Brave", "arc": "Arc"}
BROWSER_AIM_TOOLS = {"click", "hover", "type", "select", "scroll", "drag"}
BROWSER_AIM_TIMEOUT_S = 4.0
INPUT_TYPES = {"click", "scroll", "text", "key", "navigate", "activate"}


class ViewError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code = status, code

    def response(self) -> tuple[int, dict[str, str], bytes]:
        return _json(self.status, {"error": {"code": self.code, "message": str(self)}})


def sse(event: str, data: Any) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n".encode()


# ---------------------------------------------------------------------------------------------- titles
def _clip(s: str, n: int) -> str:
    s = " ".join(str(s).split())
    return s if len(s) <= n else s[: n - 1] + "…"


def short_path(p: Any) -> str:
    s = str(p or "").strip()
    s = re.sub(r"^(/Users/[^/]+|/home/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\]|$)", "~", s)
    return _clip(s, 80)


def _app_from_bundle(b: str) -> str:
    tail = re.split(r"[.\\/]", b.strip())[-1]
    tail = re.sub(r"\.exe$", "", tail, flags=re.I)
    return tail[:1].upper() + tail[1:] if tail else b


_VERBS = {"click": "Clicking", "double_click": "Double-clicking", "right_click": "Right-clicking", "scroll": "Scrolling",
          "drag": "Dragging", "stroke": "Drawing", "type_text": "Typing", "paste_text": "Typing", "set_value": "Typing",
          "press_key": "Pressing", "hotkey": "Pressing"}
_LOOK = {"get_window_state", "get_accessibility_tree", "zoom", "read_text", "read_pixels", "verify", "verify_state",
         "compare_to_reference", "menu"}


@dataclass
class _Memo:
    apps: dict[str, str] = field(default_factory=dict)       # pid -> app name
    labels: dict[str, str] = field(default_factory=dict)     # element token -> label
    bundles: dict[str, str] = field(default_factory=dict)    # app name (lower case) -> bundle id (what `computer.launch_app` needs)

    def harvest(self, v: Any, depth: int = 0) -> None:
        """Remember app names and element labels a computer result listed (bounded; oldest dropped)."""
        if depth > 5:
            return
        if isinstance(v, list):
            for x in v[:800]:
                self.harvest(x, depth + 1)
            return
        if not isinstance(v, dict):
            return
        pid, app = v.get("pid"), v.get("app_name") or v.get("app")
        if pid is not None and isinstance(app, str) and app.strip():
            self._put(self.apps, str(pid), app.strip())
        elif pid is not None and isinstance(v.get("name"), str) and ("windows" in v or "bundle_id" in v):
            self._put(self.apps, str(pid), v["name"].strip())
        bid, bname = v.get("bundle_id"), v.get("name") or v.get("app_name") or v.get("app")
        if isinstance(bid, str) and bid.strip() and isinstance(bname, str) and bname.strip():
            self._put(self.bundles, bname.strip().lower(), bid.strip())
        tok, label = v.get("element_token"), v.get("label") or v.get("title")
        if tok is not None and isinstance(label, str) and label.strip():
            self._put(self.labels, str(tok), label.strip())
        for k, x in v.items():
            if isinstance(x, (dict, list)) and k not in ("images", "image"):
                self.harvest(x, depth + 1)

    _SNAP_REF = re.compile(r'^\s*- (?:[\w-]+)(?: "((?:[^"\\]|\\.)*)")? \[ref=([^\]]+)\]', re.M)

    def harvest_snapshot(self, text: Any) -> None:
        """Remember what a browser snapshot called each element (`- button "Sign in" [ref=e12]`), so a click that only names
        `ref=e12` reads as `Clicking "Sign in"`."""
        if not isinstance(text, str):
            return
        for m in list(self._SNAP_REF.finditer(text[:200_000]))[:800]:
            if m.group(1):
                self._put(self.labels, m.group(2), m.group(1).replace('\\"', '"'))

    @staticmethod
    def _put(d: dict[str, str], k: str, val: str) -> None:
        d.pop(k, None)
        d[k] = _clip(val, 60)
        while len(d) > MEMO_MAX:
            d.pop(next(iter(d)))


def computer_title(act: str, args: dict[str, Any], memo: _Memo | None = None) -> tuple[str, str | None]:
    """(title, app) for one computer action. Never includes typed text."""
    memo = memo or _Memo()
    if act == "batch":
        steps = [s for s in (args.get("steps") or []) if isinstance(s, dict) and isinstance(s.get("action"), str)]
        if not steps:
            return "Working on the computer", None
        acting = next((s for s in steps if s["action"] not in _LOOK), steps[0])
        t, app = computer_title(acting["action"], acting.get("args") if isinstance(acting.get("args"), dict) else {}, memo)
        return (f"{t} (+{len(steps) - 1} more)" if len(steps) > 1 else t), app
    app = None
    for k in ("app", "app_name"):
        if isinstance(args.get(k), str) and args[k].strip():
            app = args[k].strip()
    if app is None and args.get("pid") is not None:
        app = memo.apps.get(str(args["pid"]))
    if app is None and isinstance(args.get("bundle_id"), str) and args["bundle_id"].strip():
        app = _app_from_bundle(args["bundle_id"])
    if app is None and act == "launch_app" and isinstance(args.get("name"), str):
        app = args["name"].strip() or None
    app = _clip(app, 40) if app else None
    where = f" in {app}" if app else ""
    label = None
    tok = args.get("element_token", args.get("element_index"))
    if tok is not None:
        label = memo.labels.get(str(tok))
    for k in ("label", "element", "element_label", "title"):
        if label is None and isinstance(args.get(k), str) and args[k].strip():
            label = args[k].strip()
    label = _clip(label, 40) if label else None
    if act in ("click", "double_click", "right_click"):
        return (f'{_VERBS[act]} "{label}"{where}' if label else f"{_VERBS[act]}{where}"), app
    if act in ("type_text", "paste_text", "set_value"):
        return (f'Typing in "{label}"{where}' if label and act == "set_value" else f"Typing{where}"), app
    if act in ("press_key", "hotkey"):
        keys = args.get("keys") if isinstance(args.get("keys"), list) else [args.get("key")] if args.get("key") else []
        k = "+".join(str(x) for x in keys if x)[:30]
        return (f"Pressing {k}{where}" if k else f"Pressing a key{where}"), app
    if act in ("scroll", "drag", "stroke"):
        return f"{_VERBS[act]}{where}", app
    if act == "launch_app":
        return (f"Opening {app}" if app else "Opening an app"), app
    if act == "invoke_menu":
        path = args.get("path")
        p = " > ".join(str(x) for x in path) if isinstance(path, list) else str(path or "")
        return (f"Choosing {_clip(p, 50)}{where}" if p else f"Using a menu{where}"), app
    if act in ("bring_to_front", "focus_window"):
        return (f"Bringing {app} to the front" if app else "Bringing a window to the front"), app
    if act == "kill_app":
        return (f"Quitting {app}" if app else "Quitting an app"), app
    if act == "list_apps":
        return "Looking at open apps", app
    if act == "list_windows":
        return f"Looking at windows{where}", app
    if act in _LOOK:
        return (f"Looking at {app}" if app else "Looking at the screen"), app
    if act == "wait":
        return "Waiting", app
    words = act.replace("_", " ").strip()
    return f"{words[:1].upper()}{words[1:]}{where}" if words else "Working on the computer", app


def _host(url: Any) -> str:
    m = re.match(r"^[a-z][a-z0-9+.-]*://([^/?#]+)", str(url or "").strip(), re.I)
    return re.sub(r"^www\.", "", m.group(1))[:60] if m else _clip(str(url or ""), 60)


def browser_title(act: str, args: dict[str, Any], memo: _Memo | None = None) -> str:
    """The words next to the agent's cursor for one browser step (`Clicking "Sign in"`). Never includes typed text."""
    memo = memo or _Memo()
    label = None
    if args.get("ref") is not None:
        label = memo.labels.get(str(args["ref"]))
    for k in ("label", "name"):
        if label is None and isinstance(args.get(k), str) and args[k].strip():
            label = args[k].strip()
    label = _clip(label, 40) if label else None
    q = f' "{label}"' if label else ""
    if act == "click":
        return f"{'Double-clicking' if args.get('double') else 'Right-clicking' if args.get('button') == 'right' else 'Clicking'}{q}"
    if act == "hover":
        return f"Hovering over{q}" if label else "Hovering"
    if act == "type":
        return f'Typing in "{label}"' if label else "Typing"
    if act == "select":
        return f"Selecting{q}" if label else "Selecting an option"
    if act == "press":
        k = _clip(str(args.get("key") or ""), 30)
        return f"Pressing {k}" if k else "Pressing a key"
    if act == "scroll":
        d = str(args.get("direction") or "")
        if d in ("up", "top"):
            return "Scrolling up" if d == "up" else "Scrolling to the top"
        if d == "bottom":
            return "Scrolling to the bottom"
        dy = args.get("dy")
        return "Scrolling up" if isinstance(dy, (int, float)) and dy < 0 else "Scrolling down"
    if act in ("navigate", "open"):
        action = str(args.get("action") or "")
        if action in ("back", "forward", "reload"):
            return {"back": "Going back", "forward": "Going forward", "reload": "Reloading the page"}[action]
        h = _host(args.get("url"))
        return f"Opening {h}" if h else "Opening a page"
    if act == "drag":
        return "Dragging"
    if act in ("snapshot", "text", "dom"):
        return "Reading the page"      # the words of the in-page AI cursor (overlay-i18n.ts), so the preview says the same
    if act == "find":
        return "Searching the page"
    if act == "screenshot":
        return "Viewing the page"
    if act == "wait":
        return "Waiting for the page"
    if act == "evaluate":
        return "Checking the page"
    if act == "upload":
        return "Uploading a file"
    if act == "pdf":
        return "Finishing a file"
    if act == "tabs":
        return "Looking at the open tabs"
    if act in ("close", "activate"):
        return "Closing a tab" if act == "close" else "Bringing a tab to the front"
    return f"Browser: {act.replace('_', ' ')}"


def describe(tool: str, args: dict[str, Any], memo: _Memo | None = None) -> dict[str, Any]:
    """kind, title, detail, app for a node tool call (the hands tool name: terminal, file.*, computer.<act>, browser.*)."""
    if tool == "terminal":
        cmd = str(args.get("command") or "").strip().splitlines()
        return {"kind": "terminal", "title": "$ " + _clip(cmd[0] if cmd else "", 78), "detail": None, "app": None}
    if tool.startswith("file."):
        verb = {"file.read": "Reading", "file.write": "Writing", "file.list": "Listing", "file.put": "Sending"}.get(tool, "Using")
        return {"kind": "files", "title": f"{verb} {short_path(args.get('path') or '.')}", "detail": None, "app": None}
    if tool.startswith("computer."):
        title, app = computer_title(tool.split(".", 1)[1], args, memo)
        return {"kind": "computer", "title": _clip(title, TITLE_MAX), "detail": None, "app": app}
    if tool.startswith("browser."):
        url = args.get("url")
        return {"kind": "browser", "title": _clip(browser_title(tool.split(".", 1)[1], args, memo), TITLE_MAX),
                "detail": _clip(str(url), 200) if isinstance(url, str) else None, "app": None}
    return {"kind": "computer", "title": _clip(tool, TITLE_MAX), "detail": None, "app": None}


# ---------------------------------------------------------------------------------------------- state
@dataclass(eq=False)
class _Sub:
    session: str | None
    devices: frozenset[str]
    view_seq: int = -1
    last_view_at: float = 0.0
    sent: dict[str, int] = field(default_factory=dict)


@dataclass
class _Screen:
    frame: dict[str, Any] | None = None
    frame_id: int = 0
    frame_at: float = 0.0            # monotonic
    pump: asyncio.Task | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    error: str | None = None
    paused: str | None = None        # browser screens: "background" while the tab is not the selected one (last frame stays)
    kick: asyncio.Event = field(default_factory=asyncio.Event)   # a step started here: re-pace the idle wait now
    captured_ms: int = 0             # wall clock of the last picture taken (browser screens: parked once one was taken after the last step ended)


@dataclass
class _Browser:
    """One TAB of a browser Vixi works in, as a screen (virtual device `<node>:browser:<kind>:<tab>`)."""
    vid: str
    node_id: str
    kind: str                         # chrome | vixi-chrome | safari | edge | …
    tab: str | None = None            # the tab (frames are of this tab only)
    seq: int = 0                      # use counter: the highest of a browser is its most recently used tab
    title: str = ""
    url: str = ""
    point: tuple[float, float] | None = None       # the agent's target, viewport CSS px
    point_at: float = 0.0
    viewport: tuple[float, float] | None = None    # viewport CSS px of the newest frame
    user_point: tuple[float, float] | None = None  # the user's last click while steering, viewport CSS px
    user_point_at: float = 0.0
    takeover: bool = False
    takeover_at: float = 0.0          # monotonic, last input
    used: int = 0                     # ms


@dataclass(eq=False)
class BrowserStep:
    """One browser tool call being tracked (begin -> end). `b` is None while the tab is not known yet (`browser.open`: the tab
    id is in the result): the screen is created at `browser_end`, never as a ghost before."""
    b: _Browser | None
    act: dict[str, Any]
    tool: str
    blocked: bool = False
    node_id: str = ""
    kind: str = ""
    args: dict[str, Any] = field(default_factory=dict)
    session_id: str | None = None
    call_id: str | None = None
    t0: int = 0


class ScreenViewer:
    def __init__(self, hands: HandsRouter, *, home: Path | None = None, clock: Callable[[], float] = time.time) -> None:
        self.hands = hands
        self.meta_path = (home / "vixi-session-meta.sqlite") if home else None
        self.clock = clock
        self.seq = 0
        self.latest: dict[str, dict[str, Any]] = {}                       # device -> newest activity
        self.recent: dict[str, deque[dict[str, Any]]] = {}               # session -> its recent activities (newest last)
        self.used: dict[str, dict[str, int]] = {}                        # device -> {session: last activity ms}
        self.memo: dict[str, _Memo] = {}
        self.screens: dict[str, _Screen] = {}
        self.browsers: dict[str, _Browser] = {}                           # virtual device id -> tab screen
        self._tick = 0                                                    # use counter of the tab screens
        self.cu_app: dict[str, str] = {}                                  # computer -> the app of its latest computer.* activity
        self.cu_takeover: dict[str, float] = {}                           # computer -> monotonic time the user took it over
        self._aims: set[asyncio.Task] = set()
        self._subs: set[_Sub] = set()
        self._wake = asyncio.Event()
        self._sd_cache: tuple[float, dict[str, list[str]]] = (0.0, {})
        self._dev_sig: Any = None
        self._pruned_at = time.monotonic()

    # ------------------------------------------------------------------ activity
    def _ms(self) -> int:
        return int(self.clock() * 1000)

    def _bump(self) -> None:
        self.seq += 1
        self._notify()

    def _notify(self) -> None:
        ev, self._wake = self._wake, asyncio.Event()
        ev.set()

    def begin(self, session_id: str | None, device_id: str, tool: str, args: dict[str, Any], call_id: str | None = None) -> dict[str, Any]:
        d = describe(tool, args if isinstance(args, dict) else {}, self.memo.get(device_id))
        now = self._ms()
        act = {"sessionId": session_id or "", "callId": call_id or f"a-{uuid.uuid4().hex[:12]}", "tool": tool, **d,
               "state": "running", "startedAt": now, "endedAt": None}
        self.latest[device_id] = act
        if tool.startswith("computer."):
            if d.get("app"):
                self.cu_app[device_id] = d["app"]
                if isinstance(args, dict) and isinstance(args.get("bundle_id"), str) and args["bundle_id"].strip():
                    self.memo.setdefault(device_id, _Memo())._put(self.memo[device_id].bundles, d["app"].lower(), args["bundle_id"].strip())
        if device_id in self.screens:
            self.screens[device_id].kick.set()
        if session_id:
            self.recent.setdefault(session_id, deque(maxlen=RECENT_PER_SESSION)).append({**act, "deviceId": device_id})
            self.used.setdefault(device_id, {})[session_id] = now
        if time.monotonic() - self._pruned_at >= PRUNE_EVERY_S:
            self.prune()
        self._bump()
        return act

    def prune(self) -> None:
        """Bound the activity maps (they grew for the sidecar's whole life): chats idle for hours, `used` stamps too old
        to be listed, and everything kept for a computer that is no longer paired."""
        self._pruned_at = time.monotonic()
        now = self._ms()
        last = {s: max((a.get("endedAt") or a["startedAt"]) for a in q) for s, q in self.recent.items() if q}
        keep = sorted((s for s, at in last.items() if at >= now - RECENT_KEEP_MS), key=lambda s: -last[s])[:RECENT_SESSIONS_MAX]
        self.recent = {s: self.recent[s] for s in keep}
        paired = set(self.hands.nodes)
        for v in [v for v, b in self.browsers.items() if not (b.node_id in paired and (b.takeover or b.used >= now - RECENT_KEEP_MS))]:
            self._drop_tab(v)
        self.cu_app = {d: a for d, a in self.cu_app.items() if d in paired}
        self.cu_takeover = {d: t for d, t in self.cu_takeover.items() if d in paired}
        paired |= set(self.browsers)
        self.used = {d: live for d, m in self.used.items() if d in paired
                     and (live := {s: at for s, at in m.items() if at >= now - RECENT_SESSION_MS})}
        self.memo = {d: m for d, m in self.memo.items() if d in paired}
        self.latest = {d: a for d, a in self.latest.items() if d in paired}
        for d in [d for d, scr in self.screens.items() if d not in paired and (scr.pump is None or scr.pump.done())]:
            del self.screens[d]

    def end(self, device_id: str, act: dict[str, Any], ok: bool, result: Any = None) -> None:
        act["state"] = "done" if ok else "failed"
        act["endedAt"] = self._ms()
        if act.get("kind") == "computer" and result is not None:
            try:
                self.memo.setdefault(device_id, _Memo()).harvest(result)
            except Exception:  # noqa: BLE001 - names are a nicety
                pass
        sid = act.get("sessionId")
        for a in self.recent.get(sid, ()) if sid else ():
            if a.get("callId") == act.get("callId"):
                a.update(state=act["state"], endedAt=act["endedAt"])
        if sid:
            self.used.setdefault(device_id, {})[sid] = act["endedAt"]
        self._bump()

    def _settled(self, device_id: str, scr: _Screen) -> bool:
        """No step is running here and the last picture is newer than the end of the last step (plus a beat to settle)."""
        a = self.latest.get(device_id)
        if a is None:
            return True
        return a["state"] != "running" and scr.captured_ms >= (a.get("endedAt") or a.get("startedAt") or 0) + BROWSER_SETTLE_MS

    def _active(self, device_id: str) -> bool:
        a = self.latest.get(device_id)
        if not a:
            return False
        return a["state"] == "running" or (a.get("endedAt") or 0) >= self._ms() - ACTIVE_LINGER_MS

    # ------------------------------------------------------------------ devices
    def _session_devices(self) -> dict[str, list[str]]:
        """device -> chats connected to it, from lane A's session_devices table (read-only; absent table = none)."""
        at, cached = self._sd_cache
        if self.meta_path is None or time.monotonic() - at < SESSION_DEVICES_TTL_S:
            return cached
        out: dict[str, list[str]] = {}
        try:
            if self.meta_path.exists():
                con = sqlite3.connect(f"file:{self.meta_path}?mode=ro", uri=True, timeout=0.5)
                try:
                    for sess, dev in con.execute("SELECT session, device_id FROM session_devices WHERE state = 'connected'"):
                        out.setdefault(str(dev).lower(), []).append(str(sess))
                finally:
                    con.close()
        except sqlite3.Error:
            out = {}
        self._sd_cache = (time.monotonic(), out)
        return out

    def _computers(self) -> list[Any]:
        return [n for n in self.hands.nodes.values() if n.is_computer()]

    def device(self, n: Any, connected: dict[str, list[str]]) -> dict[str, Any]:
        now_ms = self._ms()
        sessions = list(dict.fromkeys(connected.get(n.device_id.lower(), []) + [
            s for s, at in sorted(self.used.get(n.device_id, {}).items(), key=lambda kv: -kv[1]) if at >= now_ms - RECENT_SESSION_MS]))
        act = self.latest.get(n.device_id)
        scr = self.screens.get(n.device_id)
        app = self.cu_app.get(n.device_id)
        return {"deviceId": n.device_id, "name": _clip(f"{n.label} — {app}" if app else n.label, 120), "os": n.os or "",
                "online": n.online(self.hands.clock()),
                "canView": CAP_SCREEN_VIEW in n.caps, "sessions": sessions[:50], "error": scr.error if scr else None,
                "activity": dict(act) if act else None,
                "lastActivityAt": (act.get("endedAt") or act["startedAt"]) if act else None,
                "kind": "computer", "computer": {"takenOver": self.computer_taken_over(n.device_id), "app": app}}

    def snapshot(self, session: str | None = None) -> dict[str, Any]:
        connected = self._session_devices()
        devs = [self.device(n, connected) for n in self._computers()] + [self.browser_device(b) for b in self.browsers.values()]
        if session:
            mine = {a["deviceId"] for a in self.recent.get(session, ())}
            first = lambda d: 0 if (session in d["sessions"] or d["deviceId"] in mine) else 1  # noqa: E731
        else:
            first = lambda d: 0  # noqa: E731
        # session's own screens first, then ALL screens (tabs and computers) by latest activity, newest on top; a screen without
        # any activity sorts last (offline, then name break ties)
        devs.sort(key=lambda d: (first(d), d["lastActivityAt"] is None, -(d["lastActivityAt"] or 0), not d["online"], d["name"].lower()))
        return {"version": 1, "seq": self.seq, "devices": devs[:MAX_DEVICES]}

    def _signature(self) -> Any:
        connected = self._session_devices()
        now = self.hands.clock()
        return (tuple(sorted((n.device_id, n.label, n.os, n.online(now), CAP_SCREEN_VIEW in n.caps,
                              tuple(connected.get(n.device_id.lower(), ())), self.computer_taken_over(n.device_id)) for n in self._computers())),
                tuple(sorted((b.vid, b.tab, b.takeover, bool(self.hands.nodes.get(b.node_id) and self.hands.nodes[b.node_id].online(now)))
                             for b in self.browsers.values())))

    def _check_devices(self) -> None:
        sig = self._signature()
        if sig != self._dev_sig:
            first = self._dev_sig is None
            self._dev_sig = sig
            if not first:
                self._bump()

    # ------------------------------------------------------------------ browser screens
    @staticmethod
    def browser_kind(n: Any, ref: Any, tab: Any) -> str:
        """Which of the node's browsers a call is for: the Vixi Chrome window ("vc3" tabs), Safari ("window:index" tabs),
        else what the caller named, else the node's first browser."""
        raw = [c.split(".", 1)[1].lower() for c in n.caps if c.startswith("browser.")] or [(n.os or "chrome").lower()]
        if len(raw) > 1:
            t, hint = str(tab or ""), str(ref or "").strip().lower()
            if t.startswith("vc") and VIXI_CHROME in raw:
                return VIXI_CHROME
            if re.fullmatch(r"\d+:\d+", t) and "safari" in raw:
                return "safari"
            if hint in raw:
                return hint
            if hint == "chrome" and VIXI_CHROME in raw:
                return VIXI_CHROME
        return raw[0]

    def browser_name(self, b: _Browser) -> str:
        label = BROWSER_LABELS.get(b.kind, b.kind.title())
        what = b.title or (_host(b.url) if b.url else "")
        return _clip(f"{label} — {what}" if what else label, 120)

    # -- tab screens
    @staticmethod
    def tab_vid(node_id: str, kind: str, tab: str) -> str:
        pre = f"{node_id}{VB_SEP}{kind}:"
        return pre + re.sub(r"[^A-Za-z0-9_.:-]", "_", tab)[: max(1, 128 - len(pre))]

    def _touch(self, b: _Browser) -> None:
        self._tick += 1
        b.seq, b.used = self._tick, self._ms()

    def _tabs_of(self, node_id: str, kind: str) -> list[_Browser]:
        return [b for b in self.browsers.values() if b.node_id == node_id and b.kind == kind]

    def _latest_tab(self, node_id: str, kind: str) -> _Browser | None:
        return max(self._tabs_of(node_id, kind), key=lambda b: b.seq, default=None)

    def _tab_screen(self, node_id: str, kind: str, tab: str, create: bool = True) -> _Browser | None:
        vid = self.tab_vid(node_id, kind, tab)
        b = self.browsers.get(vid)
        if b is None and create:
            b = self.browsers[vid] = _Browser(vid=vid, node_id=node_id, kind=kind, tab=tab)
            self._touch(b)
            self._cap_tabs(node_id, kind, keep=vid)
            self._bump()
        return b

    def _cap_tabs(self, node_id: str, kind: str, keep: str) -> None:
        """At most MAX_TABS screens per browser: the oldest idle ones (not taken over, no step running) go first."""
        tabs = self._tabs_of(node_id, kind)
        while len(tabs) > MAX_TABS:
            idle = [t for t in tabs if t.vid != keep and not t.takeover and (self.latest.get(t.vid) or {}).get("state") != "running"]
            if not idle:
                return
            victim = min(idle, key=lambda t: t.seq)
            self._drop_tab(victim.vid)
            tabs.remove(victim)

    def _drop_tab(self, vid: str) -> None:
        """The tab is closed (or aged out): its screen, activity, memo and picture go."""
        if self.browsers.pop(vid, None) is None:
            return
        self.latest.pop(vid, None)
        self.used.pop(vid, None)
        self.memo.pop(vid, None)
        scr = self.screens.pop(vid, None)
        if scr and scr.pump and not scr.pump.done():
            try:
                cur = asyncio.current_task()
            except RuntimeError:
                cur = None
            if scr.pump is not cur:
                scr.pump.cancel()
        self._bump()

    def canon(self, dev: str) -> str:
        """The compatibility window: the old `<node>:browser:<kind>` id means that browser's most recently used tab."""
        if dev in self.browsers or VB_SEP not in dev:
            return dev
        tabs = [b for b in self.browsers.values() if dev == f"{b.node_id}{VB_SEP}{b.kind}"]
        return max(tabs, key=lambda b: b.seq).vid if tabs else dev

    def browser_begin(self, ref: Any, tool: str, args: dict[str, Any], session_id: str | None, call_id: str | None = None) -> BrowserStep | None:
        """A browser tool call of the agent starts: the tab it acts on becomes a screen (tile) and the step is its activity. A call
        without a tab acts on that browser's most recently used tab; `open` (and a call whose tab is not known) creates its screen
        at `browser_end`, when the result names the tab. None when the browser cannot be resolved (the call itself then reports
        why). `blocked`: the user took that tab over."""
        try:
            n = self.hands._resolve_browser(ref if isinstance(ref, str) else None)
        except HandsError:
            return None
        raw = args.get("tab")
        tab = str(raw) if isinstance(raw, (str, int)) and not isinstance(raw, bool) and str(raw) else None
        kind = self.browser_kind(n, ref, tab)
        b = None
        if tab:
            b = self._tab_screen(n.device_id, kind, tab, create=tool != "close")
        elif tool != "open":
            b = self._latest_tab(n.device_id, kind)
        if b is None:
            return BrowserStep(None, {}, tool, node_id=n.device_id, kind=kind, args=args, session_id=session_id, call_id=call_id, t0=self._ms())
        if b.takeover:
            return BrowserStep(b, {}, tool, blocked=True)
        return self._start_step(b, tool, args, session_id, call_id)

    def _start_step(self, b: _Browser, tool: str, args: dict[str, Any], session_id: str | None, call_id: str | None) -> BrowserStep:
        act = self.begin(session_id, b.vid, f"browser.{tool}", args, call_id)
        self._touch(b)
        if tool in BROWSER_AIM_TOOLS:
            t = asyncio.get_running_loop().create_task(self._aim(b, tool, args))
            self._aims.add(t)
            t.add_done_callback(self._aims.discard)
        return BrowserStep(b, act, tool, args=args, session_id=session_id, call_id=call_id)

    def browser_end(self, step: BrowserStep, ok: bool, res: Any = None) -> None:
        out = res.get("result") if isinstance(res, dict) and isinstance(res.get("result"), dict) else {}
        err = out.get("error") if isinstance(out.get("error"), dict) else {}
        b = step.b
        new_tabs = [t for t in (out.get("new_tabs") if ok and isinstance(out.get("new_tabs"), list) else [])[:3]
                    if isinstance(t, dict) and t.get("tab") not in (None, "")]
        if b is None:        # the tab was not known at the start: the result names it (open) -> the screen exists now
            tab = out.get("tab") if ok and step.tool == "open" and out.get("tab") not in (None, "") else None
            if tab is None and ok and step.tool != "close" and new_tabs:
                tab = new_tabs.pop(0)["tab"]
            if tab is None:
                return
            b = self._tab_screen(step.node_id, step.kind, str(tab))
            if b is None or b.takeover:
                return
            step.b, step.act = b, self.begin(step.session_id, b.vid, f"browser.{step.tool}", step.args, step.call_id)
            step.act["startedAt"] = step.t0
        if step.blocked:
            return
        if step.tool == "close" and ok or (not ok and err.get("code") == "no_tab"):
            self._drop_tab(b.vid)           # the tab is gone: so is its screen
            return
        if ok and out:
            if isinstance(out.get("title"), str) and out["title"].strip():
                b.title = _clip(out["title"], 80)
            if isinstance(out.get("url"), str):
                b.url = _clip(out["url"], 300)
            self.memo.setdefault(b.vid, _Memo()).harvest_snapshot(out.get("snapshot"))
        self._touch(b)
        self.end(b.vid, step.act, ok)
        scr = self.screens.get(b.vid)
        if scr:
            scr.kick.set()            # the page changed: the next picture now
        for t in reversed(new_tabs):        # the click opened tab(s): each is a screen of its own (Vixi continues in the first = most recent)
            nb = self._tab_screen(b.node_id, b.kind, str(t["tab"]))
            if nb is not None and not nb.takeover:
                a = self.begin(step.session_id or step.act.get("sessionId") or None, nb.vid, f"browser.{step.tool}", step.args)
                if isinstance(t.get("title"), str) and t["title"].strip():
                    nb.title = _clip(t["title"], 80)
                if isinstance(t.get("url"), str):
                    nb.url = _clip(t["url"], 300)
                self._touch(nb)
                self.end(nb.vid, a, True)

    def browser_tabs_seen(self, ref: Any, res: Any) -> None:
        """A `browser.tabs` answer lists every tab of the browser: screens of tabs that are not in it (closed by the user or the
        page) go. Only when the answer is for one unambiguous browser, and never a tab used in the last few seconds."""
        out = res.get("result") if isinstance(res, dict) and isinstance(res.get("result"), dict) else None
        if not (isinstance(res, dict) and res.get("ok") and out and isinstance(out.get("tabs"), list)):
            return
        try:
            n = self.hands._resolve_browser(ref if isinstance(ref, str) else None)
        except HandsError:
            return
        raw = [c.split(".", 1)[1].lower() for c in n.caps if c.startswith("browser.")]
        if len(raw) > 1 and str(ref or "").strip().lower() not in raw:
            return
        kind = self.browser_kind(n, ref, None)
        have = {str(t["tab"]) for t in out["tabs"] if isinstance(t, dict) and t.get("tab") is not None}
        now = self._ms()
        for b in self._tabs_of(n.device_id, kind):
            if b.tab not in have and now - b.used > TAB_RACE_S * 1000:
                self._drop_tab(b.vid)

    async def _aim(self, b: _Browser, tool: str, args: dict[str, Any]) -> None:
        """Where the agent's cursor goes for a step: the x,y it was given, else the centre of the element it names (a box read
        through the page agent; any node, no node-side change). Moves the cursor before the click lands."""
        try:
            pt = None
            if tool == "drag" and isinstance(args.get("from"), dict):
                args = {**args, **args["from"]}
            if isinstance(args.get("x"), (int, float)) and isinstance(args.get("y"), (int, float)) and not isinstance(args.get("x"), bool):
                pt = (float(args["x"]), float(args["y"]))
            elif (args.get("ref") is not None or args.get("selector")) and b.tab:
                n = self.hands.nodes.get(b.node_id)
                if n is None or not n.online(self.hands.clock()):
                    return
                a = {"tab": b.tab, "mode": "box", **{k: args[k] for k in ("ref", "selector", "frame") if args.get(k) is not None}}
                if n.has_cap("browser." + VIXI_CHROME):
                    a["browser"] = b.kind
                res = await self.hands.call(n.device_id, "tool.invoke", {"call_id": f"sv-{uuid.uuid4().hex[:16]}", "tool": "browser.dom", "args": a,
                                                                       "timeout_s": BROWSER_AIM_TIMEOUT_S}, timeout=BROWSER_AIM_TIMEOUT_S + 2)
                out = res.get("result") if isinstance(res, dict) and res.get("ok") else None
                r = out.get("rect") if isinstance(out, dict) else None
                if isinstance(r, dict) and all(isinstance(r.get(k), (int, float)) for k in ("x", "y", "width", "height")):
                    pt = (r["x"] + r["width"] / 2, r["y"] + r["height"] / 2)
            if pt is not None:
                b.point, b.point_at = pt, time.monotonic()
                scr = self.screens.get(b.vid)
                if scr:
                    scr.kick.set()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - the cursor position is a nicety
            log.debug("browser aim failed", exc_info=True)

    def browser_cursor(self, b: _Browser, w: float, h: float) -> dict[str, float] | None:
        """The agent's cursor in frame px: only while a step runs there (or just ran)."""
        if b.point is None or not b.viewport or not self._active(b.vid):
            return None
        vw, vh = b.viewport
        return {"x": round(b.point[0] * w / vw, 1), "y": round(b.point[1] * h / vh, 1)}

    def taken_over(self, vid: str) -> bool:
        b = self.browsers.get(self.canon(vid))
        return bool(b and b.takeover)

    def browser_device(self, b: _Browser) -> dict[str, Any]:
        n = self.hands.nodes.get(b.node_id)
        act = self.latest.get(b.vid)
        scr = self.screens.get(b.vid)
        sessions = [s for s, at in sorted(self.used.get(b.vid, {}).items(), key=lambda kv: -kv[1]) if at >= self._ms() - RECENT_SESSION_MS]
        return {"deviceId": b.vid, "name": self.browser_name(b), "os": b.kind, "online": bool(n and n.online(self.hands.clock())),
                "canView": True, "sessions": sessions[:50], "error": scr.error if scr else None,
                "activity": dict(act) if act else None, "lastActivityAt": (act.get("endedAt") or act["startedAt"]) if act else None,
                "kind": "browser", **({"paused": scr.paused} if scr and scr.paused else {}),
                "browser": {"kind": b.kind, "nodeId": b.node_id, "tab": b.tab, "title": b.title or None, "url": b.url or None,
                            "takenOver": b.takeover}}

    async def _capture_browser(self, b: _Browser) -> dict[str, Any]:
        """One picture of the tab Vixi drives (never the whole display)."""
        n = self.hands.nodes.get(b.node_id)
        if n is None or not n.online(self.hands.clock()):
            raise ViewError(503, "device_offline", "That browser is offline.")
        if not b.tab:
            raise ViewError(409, "capture_failed", "Vixi has no tab open in that browser yet.")
        scr = self.screens.setdefault(b.vid, _Screen())
        async with scr.lock:
            a: dict[str, Any] = {**BROWSER_FRAME_ARGS, "tab": b.tab}
            if n.has_cap("browser." + VIXI_CHROME):
                a["browser"] = b.kind
            params = {"call_id": f"sv-{uuid.uuid4().hex[:16]}", "tool": "browser.screenshot", "args": a, "timeout_s": FRAME_TIMEOUT_S}
            try:
                res = await self.hands.call(n.device_id, "tool.invoke", params, timeout=FRAME_TIMEOUT_S + 5)
            except HandsError as e:
                code = "device_offline" if e.code in ("node_offline", "node_dropped") else e.code
                raise ViewError(503 if code == "device_offline" else 502, code, e.message) from None
            if not isinstance(res, dict):
                raise ViewError(502, "capture_failed", "malformed frame from the browser")
            out = res.get("result") if isinstance(res.get("result"), dict) else {}
            if not res.get("ok"):
                err = out.get("error") if isinstance(out.get("error"), dict) else {}
                code = err.get("code")
                if code == "background_tab":
                    return self._browser_paused(b, scr)
                if code == "no_tab":
                    self._drop_tab(b.vid)        # the tab was closed: its screen goes
                    raise ViewError(404, "not_found", "That tab is closed.")
                if code in BROWSER_PASS_CODES:
                    raise ViewError(BROWSER_PASS_CODES[code], code, str(err.get("message") or code))
                raise ViewError(502, "capture_failed", str(err.get("message") or "the browser tab could not be captured"))
            data = out.get("data")
            if not isinstance(data, str) or not data:
                raise ViewError(502, "capture_failed", "the browser sent no picture")
            w, h = _pos(out.get("width"), 1), _pos(out.get("height"), 1)
            # The page's own AI cursor and action label (extension >= 0.9.0) are already in the picture: no second one on top.
            vp = out.get("viewport") if isinstance(out.get("viewport"), dict) else {}
            vw, vh = _pos(vp.get("w"), w), _pos(vp.get("h"), h)    # older nodes send the picture at viewport size
            b.viewport = (vw, vh)
            scr.captured_ms = self._ms()
            prev = scr.frame
            if prev is not None and out.get("cursor_in_frame") and prev.get("data") == data and not prev.get("paused") and scr.error is None and not scr.paused:
                scr.frame_at = time.monotonic()     # the page did not change: the same picture is not sent again
                return prev
            scr.frame_id += 1
            scr.frame_at = time.monotonic()
            if scr.error is not None or scr.paused:
                scr.error = scr.paused = None
                self._bump()
            user = None
            if b.user_point and time.monotonic() - b.user_point_at < 6.0:
                user = {"x": round(b.user_point[0] * w / vw, 1), "y": round(b.user_point[1] * h / vh, 1)}
            scr.frame = {"deviceId": b.vid, "id": scr.frame_id, "w": w, "h": h, "screenW": vw, "screenH": vh, "at": self._ms(), "data": data,
                         "cursor": user, "agentCursor": None if out.get("cursor_in_frame") else self.browser_cursor(b, w, h), "viewport": {"w": vw, "h": vh},
                         **({"cursorInFrame": True} if out.get("cursor_in_frame") else {})}
            return scr.frame

    def _browser_paused(self, b: _Browser, scr: _Screen) -> dict[str, Any]:
        """The tab is not the selected tab of its browser window (Safari will not photograph it, and Vixi never switches the
        user's tab): keep serving the last good frame, marked `paused: "background"` (sent once, not at 2 fps), and poll slowly
        until the tab is selected again, when the next real frame clears the mark."""
        if scr.paused != "background":
            scr.paused = "background"
            self._bump()
        f = scr.frame
        if f is None:
            raise ViewError(409, "background_tab", BG_MESSAGE)
        if not f.get("paused"):
            scr.frame_id += 1
            f = scr.frame = {**f, "id": scr.frame_id, "at": self._ms(), "paused": "background"}
        return f

    async def browser_input(self, vid: str, body: dict[str, Any]) -> tuple[int, dict[str, str], bytes]:
        """The user steers the browser from the preview (only after a takeover): click / scroll / type / key / navigate, run
        as the same `browser.*` tools the agent uses, on the tab Vixi drives. Positions come as fractions of the picture."""
        vid = self.canon(vid)
        b = self.browsers.get(vid)
        if b is None or not b.tab:
            raise ViewError(404, "not_found", "No such browser screen.")
        if not b.takeover and body.get("type") != "activate":     # showing the tab in the user's own browser needs no takeover
            raise ViewError(409, "not_taken_over", "Take over first, then you can click and type.")
        n = self.hands.nodes.get(b.node_id)
        if n is None or not n.online(self.hands.clock()):
            raise ViewError(503, "device_offline", "That browser is offline.")
        typ = body.get("type")
        if typ not in INPUT_TYPES:
            raise ViewError(400, "invalid", "type must be one of: " + ", ".join(sorted(INPUT_TYPES)))
        vw, vh = b.viewport or (0.0, 0.0)

        def num(k: str, lo: float, hi: float) -> float | None:
            v = body.get(k)
            return max(lo, min(float(v), hi)) if isinstance(v, (int, float)) and not isinstance(v, bool) else None
        tool, args = "", {"tab": b.tab}
        if typ == "click":
            fx, fy = num("fx", 0, 1), num("fy", 0, 1)
            if fx is None or fy is None or not vw:
                raise ViewError(400, "invalid", "click needs fx and fy (0..1) and a picture to point at")
            x, y = round(fx * vw, 1), round(fy * vh, 1)
            tool, args = "browser.click", {**args, "x": x, "y": y, "button": "right" if body.get("button") == "right" else "left", "double": body.get("double") is True}
            b.user_point, b.user_point_at = (x, y), time.monotonic()
        elif typ == "scroll":
            dy, dx = num("dy", -5000, 5000), num("dx", -5000, 5000)
            if dy is None and dx is None:
                raise ViewError(400, "invalid", "scroll needs dy and/or dx")
            tool, args = "browser.scroll", {**args, **({"dy": dy} if dy is not None else {}), **({"dx": dx} if dx is not None else {})}
        elif typ == "text":
            text = body.get("text")
            if not isinstance(text, str) or not text or len(text) > 2000:
                raise ViewError(400, "invalid", "text must be 1 to 2000 characters")
            tool, args = "browser.type", {**args, "text": text, "clear": False}
        elif typ == "key":
            key = body.get("key")
            if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9+ ]{1,30}", key):
                raise ViewError(400, "invalid", "key must be a key name like Enter or Meta+a")
            tool, args = "browser.press", {**args, "key": key}
        elif typ == "activate":
            tool = "browser.activate"      # bring the tab Vixi worked in to the front of the user's browser (their own click)
        else:
            url, action = body.get("url"), body.get("action")
            if action in ("back", "forward", "reload"):
                tool, args = "browser.navigate", {**args, "action": action}
            elif isinstance(url, str) and 0 < len(url) <= 2000:
                tool, args = "browser.navigate", {**args, "url": url}
            else:
                raise ViewError(400, "invalid", "navigate needs a url or action back / forward / reload")
        if n.has_cap("browser." + VIXI_CHROME):
            args["browser"] = b.kind
        b.takeover_at = time.monotonic()
        try:
            res = await self.hands.call(n.device_id, "tool.invoke", {"call_id": f"sv-{uuid.uuid4().hex[:16]}", "tool": tool, "args": args, "timeout_s": 20.0}, timeout=25.0)
        except HandsError as e:
            raise ViewError(502, e.code, e.message) from None
        ok = isinstance(res, dict) and bool(res.get("ok"))
        out = res.get("result") if isinstance(res, dict) and isinstance(res.get("result"), dict) else {}
        if ok:
            if isinstance(out.get("title"), str) and out["title"]:
                b.title = _clip(out["title"], 80)
            if isinstance(out.get("url"), str):
                b.url = _clip(out["url"], 300)
            scr = self.screens.get(vid)
            if scr:
                scr.kick.set()
            self._bump()
            return _json(200, {"ok": True})
        err = out.get("error") if isinstance(out.get("error"), dict) else {}
        raise ViewError(502, str(err.get("code") or "input_failed"), str(err.get("message") or "the browser did not accept that"))

    def browser_takeover(self, vid: str, on: bool) -> tuple[int, dict[str, str], bytes]:
        b = self.browsers.get(self.canon(vid))
        if b is None:
            raise ViewError(404, "not_found", "No such browser screen.")
        if b.takeover != on:
            b.takeover, b.takeover_at = on, time.monotonic()
            self._bump()
        return _json(200, {"ok": True, "takenOver": b.takeover})

    def _expire_takeovers(self) -> None:
        now = time.monotonic()
        for b in self.browsers.values():
            if b.takeover and now - b.takeover_at > TAKEOVER_TTL_S:
                b.takeover = False
                self._bump()
        for dev in [d for d, t in self.cu_takeover.items() if now - t > COMPUTER_TAKEOVER_TTL_S]:
            del self.cu_takeover[dev]
            self._bump()

    # ------------------------------------------------------------------ computer screens (Take over = pause Vixi; no remote control)
    def computer_taken_over(self, device_id: str) -> bool:
        t = self.cu_takeover.get(device_id)
        return t is not None and time.monotonic() - t <= COMPUTER_TAKEOVER_TTL_S

    def computer_takeover(self, dev: str, on: bool) -> tuple[int, dict[str, str], bytes]:
        """The user takes the computer over: Vixi's `computer.*` calls fail with `user_took_over` until they hand it back. The
        preview never sends mouse or keys to a computer (a hijacked web session must not drive the Mac): the person uses it themselves."""
        n = self._node(dev)
        if on != self.computer_taken_over(n.device_id):
            if on:
                self.cu_takeover[n.device_id] = time.monotonic()
            else:
                self.cu_takeover.pop(n.device_id, None)
            self._bump()
        return _json(200, {"ok": True, "takenOver": self.computer_taken_over(n.device_id)})

    async def computer_input(self, dev: str, body: dict[str, Any]) -> tuple[int, dict[str, str], bytes]:
        """`activate` = "Open": bring the app Vixi last used to the front, with the node's `computer.launch_app`. Nothing else is
        accepted: there is no remote mouse or keyboard for a computer."""
        n = self._node(dev)
        typ = body.get("type")
        if typ not in INPUT_TYPES:
            raise ViewError(400, "invalid", "type must be one of: " + ", ".join(sorted(INPUT_TYPES)))
        if typ != "activate":
            raise ViewError(400, "not_supported", "A computer cannot be steered from the preview (no remote mouse or keyboard): take it over "
                            "to pause Vixi, then use the computer yourself, or use Open to bring Vixi's app to the front.")
        if not n.online(self.hands.clock()):
            raise ViewError(503, "device_offline", f"{n.label} is offline.")
        app = self.cu_app.get(n.device_id)
        bundle = self.memo.get(n.device_id, _Memo()).bundles.get(app.lower()) if app else None
        if not bundle:
            raise ViewError(409, "no_app", "Vixi has not used an app on this computer that can be opened from here.")
        act = self.cu_last_session(n.device_id)
        args: dict[str, Any] = {"bundle_id": bundle}
        params: dict[str, Any] = {"call_id": f"sv-{uuid.uuid4().hex[:16]}", "tool": "computer.launch_app", "args": args, "timeout_s": 20.0}
        if act:
            params["session_id"], params["agent_id"] = (root_session(act) or act)[:200], act[:200]
            if n.has_cap("computer_parallel"):
                args["agent"] = act[:80]
        try:
            res = await self.hands.call(n.device_id, "tool.invoke", params, timeout=25.0)
        except HandsError as e:
            raise ViewError(502, e.code, e.message) from None
        if isinstance(res, dict) and res.get("ok"):
            return _json(200, {"ok": True, "app": app})
        out = res.get("result") if isinstance(res, dict) and isinstance(res.get("result"), dict) else {}
        err = out.get("error") if isinstance(out.get("error"), dict) else {}
        raise ViewError(502, str(err.get("code") or "input_failed"), str(err.get("message") or "the computer did not open that app"))

    def cu_last_session(self, device_id: str) -> str | None:
        a = self.latest.get(device_id)
        return a["sessionId"] if a and a.get("sessionId") else None

    # ------------------------------------------------------------------ frames
    def _node(self, device_id: str) -> Any:
        n = self.hands.nodes.get(device_id)
        if n is None:
            n = next((x for x in self.hands.nodes.values() if x.device_id.lower() == device_id.lower()), None)
        if n is None or not n.is_computer():
            raise ViewError(404, "not_found", "No paired computer with that id.")
        return n

    def _ready(self, device_id: str) -> Any:
        device_id = self.canon(device_id)
        if device_id in self.browsers:
            b = self.browsers[device_id]
            n = self.hands.nodes.get(b.node_id)
            if n is None or not n.online(self.hands.clock()):
                raise ViewError(503, "device_offline", "That browser is offline.")
            return n
        n = self._node(device_id)
        if not n.online(self.hands.clock()):
            raise ViewError(503, "device_offline", f"{n.label} is offline.")
        if CAP_SCREEN_VIEW not in n.caps:
            raise ViewError(409, "unsupported", f"{n.label} cannot show its screen (update Vixi AI there, and turn on computer control).")
        return n

    async def _capture(self, device_id: str) -> dict[str, Any]:
        """One screen.frame from the node -> ScreenFrame (raises ViewError). One in flight per device."""
        device_id = self.canon(device_id)
        if device_id in self.browsers:
            return await self._capture_browser(self.browsers[device_id])
        n = self._ready(device_id)
        scr = self.screens.setdefault(n.device_id, _Screen())
        async with scr.lock:
            params = {"call_id": f"sv-{uuid.uuid4().hex[:16]}", "tool": "screen.frame", "args": dict(FRAME_ARGS),
                      "timeout_s": FRAME_TIMEOUT_S}
            try:
                res = await self.hands.call(n.device_id, "tool.invoke", params, timeout=FRAME_TIMEOUT_S + 5)
            except HandsError as e:
                code = "device_offline" if e.code in ("node_offline", "node_dropped") else e.code
                raise ViewError(503 if code == "device_offline" else 502, code, e.message) from None
            if not isinstance(res, dict):
                raise ViewError(502, "capture_failed", "malformed frame from the computer")
            out = res.get("result") if isinstance(res.get("result"), dict) else {}
            if not res.get("ok"):
                err = out.get("error") if isinstance(out.get("error"), dict) else {}
                code = str(err.get("code") or "capture_failed")
                if code in ("unknown_tool", "environment_problem"):
                    code = "unsupported"
                raise ViewError(409 if code in ("screen_view_off", "unsupported") else 502, code,
                                str(err.get("message") or "the screen could not be captured"))
            data = out.get("data")
            if not isinstance(data, str) or not data:
                raise ViewError(502, "capture_failed", "the computer sent no picture")
            scr.frame_id += 1
            scr.frame_at = time.monotonic()
            if scr.error is not None:
                scr.error = None
                self._bump()          # the tile's error badge goes away

            def pt(v: Any) -> dict[str, float] | None:
                if isinstance(v, dict) and all(isinstance(v.get(k), (int, float)) and not isinstance(v.get(k), bool) for k in ("x", "y")):
                    return {"x": float(v["x"]), "y": float(v["y"])}
                return None

            w, h = _pos(out.get("w"), 1), _pos(out.get("h"), 1)
            scr.frame = {"deviceId": n.device_id, "id": scr.frame_id, "w": w, "h": h,
                         "screenW": _pos(out.get("screen_w"), w), "screenH": _pos(out.get("screen_h"), h),
                         "at": int(out["at"]) if isinstance(out.get("at"), (int, float)) else self._ms(), "data": data,
                         "cursor": pt(out.get("cursor")), "agentCursor": pt(out.get("agent_cursor")),
                         "agents": [{**p, "label": str(a.get("label") or "Vixi")[:24], "verb": (str(a["verb"])[:32] if a.get("verb") else None),
                                     "busy": bool(a.get("busy"))}
                                    for a in (out.get("agents") if isinstance(out.get("agents"), list) else [])[:8]
                                    if isinstance(a, dict) and (p := pt(a))]}
            return scr.frame

    def _wanted(self) -> set[str]:
        return {d for s in self._subs for d in s.devices}

    def _sync_pumps(self) -> None:
        self._expire_takeovers()
        for dev in self._wanted():
            b = self.browsers.get(dev)
            n = self.hands.nodes.get(b.node_id if b else dev)
            if b is not None:
                if n is None or not n.online(self.hands.clock()):
                    continue
                scr = self.screens.setdefault(dev, _Screen())
                if scr.pump is None or scr.pump.done():
                    scr.pump = asyncio.get_running_loop().create_task(self._pump(dev))
                continue
            if n is None or not n.is_computer() or CAP_SCREEN_VIEW not in n.caps or not n.online(self.hands.clock()):
                continue
            scr = self.screens.setdefault(dev, _Screen())
            if scr.pump is None or scr.pump.done():
                scr.pump = asyncio.get_running_loop().create_task(self._pump(dev))

    async def _pump(self, dev: str) -> None:
        while dev in self._wanted():
            t0 = time.monotonic()
            backoff: float | None = None
            if dev not in self.browsers and not self._active(dev):
                await self._pace(dev, t0, None)       # a computer nobody is using is not photographed: wait for its next step
                continue
            try:
                await self._capture(dev)
                self._notify()
                if dev in self.browsers and (pscr := self.screens.get(dev)) and pscr.paused:
                    backoff = BROWSER_PAUSED_POLL_S
            except ViewError as e:
                scr = self.screens.get(dev)
                if scr and scr.error != e.code and e.code != "background_tab":
                    scr.error = e.code
                    self._bump()      # viewers see why the tile has no picture (Screen Recording, live view off, …)
                if e.code in ("not_found", "device_offline", "unsupported"):
                    return            # _sync_pumps starts it again when the device is back / gains the cap
                backoff = (BROWSER_PAUSED_POLL_S if e.code == "background_tab" else BROWSER_BACKOFF_S) if dev in self.browsers else ERROR_BACKOFF_S.get(e.code, DEFAULT_BACKOFF_S)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - never let one bad frame end the pump
                log.exception("screen frame failed")
                backoff = DEFAULT_BACKOFF_S
            await self._pace(dev, t0, backoff)

    async def _pace(self, dev: str, t0: float, backoff: float | None) -> None:
        """Wait until the next capture is due: the interval counts from the previous request's start, and a step starting on
        the device meanwhile shortens an idle wait at once."""
        scr = self.screens.setdefault(dev, _Screen())
        while True:
            vb = dev in self.browsers
            # A browser Vixi is not using is not photographed: once a picture was taken after the last step ended, the tile keeps
            # that last view (the page stays open for the user) until a step, a steering input or a page change wakes it.
            # A computer's desktop is not photographed either unless Vixi is working on it (its tile only exists then): no step running
            # (nor one that just ended) = nothing is captured until the next computer step starts.
            if not vb and backoff is None and not self._active(dev):
                scr.kick.clear()
                try:
                    await asyncio.wait_for(scr.kick.wait(), 5.0)
                except asyncio.TimeoutError:
                    if dev not in self._wanted():
                        return
                    continue
                return
            if vb and backoff is None and scr.frame is not None and not scr.paused and scr.error is None and self._settled(dev, scr):
                scr.kick.clear()
                try:
                    await asyncio.wait_for(scr.kick.wait(), 5.0)
                except asyncio.TimeoutError:
                    if dev not in self._wanted():
                        return
                    continue
                return
            interval = backoff if backoff is not None else ((BROWSER_ACTIVE_FPS_S if vb else ACTIVE_FPS_S) if self._active(dev) else (BROWSER_IDLE_FPS_S if vb else IDLE_FPS_S))
            left = interval - (time.monotonic() - t0)
            if left <= 0:
                return
            scr.kick.clear()
            try:
                await asyncio.wait_for(scr.kick.wait(), left)
            except asyncio.TimeoutError:
                return

    async def stream(self, session: str | None, devices: list[str]) -> AsyncIterator[bytes]:
        sub = _Sub(session=session, devices=frozenset(self.canon(d) for d in devices[:MAX_WATCH]))
        self._subs.add(sub)
        self._check_devices()
        try:
            yield sse("view", self.snapshot(session))
            sub.view_seq, sub.last_view_at = self.seq, time.monotonic()
            last_out = time.monotonic()
            while True:
                self._sync_pumps()
                ev = self._wake
                try:
                    await asyncio.wait_for(ev.wait(), timeout=1.0)
                except asyncio.TimeoutError:
                    pass
                self._check_devices()
                out = False
                for dev in sub.devices:
                    scr = self.screens.get(dev)
                    if scr and scr.frame and scr.frame_id > sub.sent.get(dev, 0):
                        sub.sent[dev] = scr.frame_id
                        yield sse("frame", scr.frame)
                        out = True
                now = time.monotonic()
                if self.seq != sub.view_seq and now - sub.last_view_at < VIEW_MIN_INTERVAL_S:
                    await asyncio.sleep(VIEW_MIN_INTERVAL_S - (now - sub.last_view_at))     # coalesce, never drop
                    now = time.monotonic()
                if self.seq != sub.view_seq:
                    sub.view_seq, sub.last_view_at = self.seq, now
                    yield sse("view", self.snapshot(session))
                    out = True
                if out:
                    last_out = now
                elif now - last_out >= KEEPALIVE_S:
                    last_out = now
                    yield b": keepalive\n\n"
        finally:
            self._subs.discard(sub)
            for dev in sub.devices - self._wanted():
                scr = self.screens.get(dev)
                if scr and scr.pump and not scr.pump.done():
                    scr.pump.cancel()
                if scr and scr.frame is not None:
                    try:   # nobody watches this screen now: its last picture is not kept around (or shown stale later)
                        asyncio.get_running_loop().call_later(FRAME_KEEP_S, self._drop_frame, dev)
                    except RuntimeError:
                        self._drop_frame(dev)

    def _drop_frame(self, dev: str) -> None:
        scr = self.screens.get(dev)
        if scr is not None and dev not in self._wanted():
            scr.frame = None     # frame_id keeps counting, so a later viewer never mistakes a new picture for an old one

    async def frame_jpeg(self, device_id: str) -> tuple[bytes, dict[str, str]]:
        """A fresh capture (or the pump's frame when it is under a second old)."""
        device_id = self.canon(device_id)
        n = self._ready(device_id)
        key = device_id if device_id in self.browsers else n.device_id
        scr = self.screens.get(key)
        f = scr.frame if scr and scr.frame and time.monotonic() - scr.frame_at < 1.0 else None
        if f is None:
            f = await self._capture(key)
        return base64.b64decode(f["data"]), {"x-frame-id": str(f["id"]), "x-frame-w": str(f["w"]), "x-frame-h": str(f["h"])}

    async def aclose(self) -> None:
        for scr in self.screens.values():
            if scr.pump and not scr.pump.done():
                scr.pump.cancel()

    # ------------------------------------------------------------------ HTTP (tunnel local handler)
    async def dispatch(self, method: str, path: str, body: bytes) -> tuple[int, dict[str, str], Any]:
        route, _, query = path.partition("?")
        rest = route.rstrip("/")[len("/hermes-cloud/screens"):]
        q = parse_qs(query)
        session = (q.get("session") or [""])[0].strip()[:200] or None
        try:
            if rest == "/view" and method == "GET":
                return _json(200, self.snapshot(session))
            if rest == "/stream" and method == "GET":
                raw = (q.get("devices") or [""])[0]
                devs = [d for d in raw.split(",") if DEVICE_ID.fullmatch(d)]
                return 200, {"content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no"}, \
                    self.stream(session, devs)
            m = re.fullmatch(r"/([^/]+)/(takeover|input)", rest)
            if m and method == "POST":
                try:
                    data = json.loads(body.decode() or "{}") if body else {}
                except ValueError:
                    raise ViewError(400, "invalid", "the body must be JSON") from None
                if not isinstance(data, dict):
                    raise ViewError(400, "invalid", "the body must be a JSON object")
                vid = self.canon(unquote(m.group(1)))
                if vid not in self.browsers and VB_SEP not in vid and any(
                        x.device_id.lower() == vid.lower() and x.is_computer() for x in self.hands.nodes.values()):
                    if m.group(2) == "takeover":
                        return self.computer_takeover(vid, data.get("on") is not False)
                    return await self.computer_input(vid, data)
                if m.group(2) == "takeover":
                    return self.browser_takeover(vid, data.get("on") is not False)
                return await self.browser_input(vid, data)
            m = re.fullmatch(r"/([^/]+)/frame", rest)
            if m and method == "GET":
                data, hdrs = await self.frame_jpeg(unquote(m.group(1)))
                return 200, {"content-type": "image/jpeg", "cache-control": "no-store", **hdrs}, data
            return _json(404, {"error": {"code": "not_found", "message": route}})
        except ViewError as e:
            return e.response()
        except asyncio.TimeoutError:
            return ViewError(504, "device_offline", "The computer did not answer in time.").response()


def _pos(v: Any, default: float) -> float:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else float(default)


def _json(status: int, payload: Any) -> tuple[int, dict[str, str], bytes]:
    return status, {"content-type": "application/json"}, json.dumps(payload).encode()
