"""HandsRouter: the instance side of HNP (Hermes Node Protocol) over the tunnel `hands` frames.

Edge envelope (services/edge/src/server.ts, docs/API.md):
  device -> instance  {t:"hands", from:<deviceId>, frame:<JSON-RPC message>}
  instance -> device  {t:"hands", to:<deviceId>,   frame:<JSON-RPC message>}   (the edge wraps it as
                      {ch:"hands", kind:"rpc", body:frame} for the device socket)
  undeliverable request -> {t:"hands", from:<deviceId>, frame:{jsonrpc, id, error:{code:-32004, "device_offline"}}}
A frame that arrives already wrapped as a client frame {ch:"hands", kind:"rpc", body:{...}} is unwrapped.

Device -> instance methods: node.register{node_id, name, os, caps[], workspaces[], version, app_version?, coders, policy,
calls[]?, resume?} -> {ok:true}; node.heartbeat{node_id, running, calls[]?} (notification); tool.stream{call_id, stream,
chunk} and tool.result{call_id, rpc_id, result | error} notifications. Instance -> device: tool.invoke{call_id, tool, args,
cwd, timeout_s, env_allow[], session_id?, agent_id?} -> {call_id, ok, result, truncated}; tool.cancel{call_id}.
A node exists here only once it sent node.register: frames from a device that never registered create nothing.

HANDOFF B8: a call aimed at an offline node never silently runs elsewhere; it returns `node_offline`
with the options (cloud workspace, ask the user).

Short disconnects (md-contracts B): when a device's socket closes (`device.offline`) or the tunnel drops, the node is
offline for presence at once. A node that registered with `resume: true` keeps its running tools alive, so its pending
`tool.invoke` calls are HELD for RECONNECT_GRACE_S (not `computer.*`: nobody is watching, the node cancels those). A held
call resolves by the normal response, or by a `tool.result` notification matched on call_id (a result the node buffered
while it was away). When the node lists its running calls again (register / heartbeat `calls`), a held call it does not
list gets REGISTER_SETTLE_S for its buffered result, then fails `node_dropped`; so does every held call when the grace runs
out. Nodes without `resume` fail at once, as before.

Capabilities (docs/BROWSER.md): a node is a *computer* when it offers terminal/file tools (every vixi-node
registers `terminal`, `file.*`), and a *browser* when its caps include `browser` (the Vixi for Chrome extension:
`browser`, `browser.chrome`; a vixi-node with Safari control on adds `browser`, `browser.safari`). The node_*
tools only see computers and the user_browser_* tools only see browsers; an offline browser is `browser_offline`.

Screen lease (docs/SWARM.md §5): per device one screen holder at a time for `computer.*` calls (reads too) and the acting
`browser.*` calls. The holder is the calling chat session (each swarm child has its own). A call renews the lease; it
lapses SCREEN_IDLE_S after the holder's last call ends, or at once on `release_screen(holder)` (a helper finished).
Other holders queue FIFO up to SCREEN_WAIT_S, then get `screen_busy {holder_goal, since}`. `node_run` and the file tools
never lease. `list()` shows `screen: {holder, holder_goal, since} | null` per node; `on_screen(payload)` (injectable,
lane A1 emits `swarm.screen`) hears every change.
"""
from __future__ import annotations

import asyncio
import collections
import json
import logging
import re
import time
import unicodedata
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from .activity import iso_z

log = logging.getLogger("hermes_cloud.hands")

Send = Callable[[dict[str, Any]], Awaitable[None]]
StreamListener = Callable[[str, str], None]  # (stream, chunk)

DEVICE_OFFLINE = -32004
DEVICE_DROPPED = -32005  # local: the node's connection went away while a call was running
DEVICE_REMOVED = -32006  # local: the device was signed out / removed in Devices while a call was running
RECONNECT_GRACE_S = 45.0  # md-contracts B: how long a resume-capable node's calls are held after its connection went away
REGISTER_SETTLE_S = 5.0   # after the node is back: how long a call it no longer lists may still deliver its buffered result
#: Failure reasons counted per tool (HandsRouter.failures; the sidecar's status shows them).
FAILURE_REASONS = frozenset({"node_timeout", "node_dropped", "node_offline", "device_removed", "screen_busy", "busy", "too_large"})
CALL_GRACE_S = 5.0  # a heartbeat that omits a call younger than this may simply have raced it
METHOD_NOT_FOUND = -32601
BROWSER_RECENT_S = 20.0   # a browser node seen/registered this recently may be reconnecting right now
BROWSER_SETTLE_S = 3.0    # how long a browser call waits for it
ONLINE_WINDOW_S = 95.0  # node heartbeats every 30 s; three misses = offline
NAME_MISS_MAX_AGE = 5.0  # a computer name the model uses that we do not know: re-fetch Devices names at most this often
MAX_TAIL = 16 * 1024
SCREEN_IDLE_S = 45.0
SCREEN_WAIT_S = 120.0
# Acting browser tools (hermes_plugin/browser.py ACTING): they take the screen. Reads (tabs, snapshot, text, screenshot,
# wait) do not.
SCREEN_BROWSER_TOOLS = frozenset(f"browser.{t}" for t in ("open", "close", "activate", "navigate", "click", "type", "press",
                                                          "select", "scroll", "evaluate", "dialog", "drag", "upload",
                                                          "emulate", "window", "tab_action", "form_input"))


COMPUTER_CAPS = frozenset({"terminal", "file.read", "file.write", "file.list", "file.put"})
# "vixi-chrome": a Chrome window the node opens on its own Vixi profile and drives over CDP (no extension;
# hermes_node/tools/chrome_cdp.py). It answers to "chrome" too, but the extension (the user's real profile) wins when both are online.
VIXI_CHROME = "vixi-chrome"
CHROMIUM_OSES = frozenset({"chrome", "edge", "brave", "arc", "chromium", "opera", "vivaldi", VIXI_CHROME})
BROWSER_OSES = CHROMIUM_OSES | {"safari", "firefox"}
CAP_COMPUTER = "computer"
CAP_BROWSER = "browser"
CAP_COMPUTER_PARALLEL = "computer_parallel"   # node arbitrates agents itself: no device-wide screen lease for computer.*

# The user_browser_* tools attach the Connect card to no_browser (hermes_plugin/browser.py), so these name the tool
# call that shows the button, never a menu path.
CHROME_HELP = ('connectors(action="connect", id="chrome") shows the user a Connect button that installs the Vixi for '
               "Chrome extension (Chrome, Edge, Brave, Arc) and pairs it with one click")
SAFARI_HELP = 'for Safari on a Mac, connectors(action="connect", id="safari") does the same'
# What to do meanwhile: the cloud browser, and a sign-in there goes to the user in the pane (browser_handoff).
CLOUD_BROWSER_HELP = ("Until then use the cloud browser (browser_exec): for a site that needs their login, open it there "
                      "and call browser_handoff so they sign in in the pane. Never fall back to computer_use for a website: "
                      "it shows the user's whole screen.")
# The desktop app can open its own Chrome window with no extension (node op browsers.set, browser "vixi-chrome").
VIXI_CHROME_HELP = ('With the Vixi AI desktop app the Chrome Connect button also has the switch "Let Vixi open its own Chrome '
                    'window" (no extension): ask the user to turn it on.')


class HandsError(Exception):
    def __init__(self, code: str, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.code, self.message, self.extra = code, message, extra

    def to_dict(self) -> dict[str, Any]:
        return {"ok": False, "error": {"code": self.code, "message": self.message}, **self.extra}


@dataclass
class Node:
    device_id: str
    node_id: str = ""
    name: str = ""
    os: str = ""
    caps: list[str] = field(default_factory=list)
    workspaces: list[str] = field(default_factory=list)
    version: str = ""
    #: The Vixi AI desktop app around the node (VIXI_APP_VERSION); "" for the CLI and for apps from before in-app updates.
    app_version: str = ""
    coders: dict[str, Any] = field(default_factory=dict)
    policy: dict[str, Any] = field(default_factory=dict)
    registered_at: float = 0.0
    last_seen: float = 0.0
    running: int = 0
    #: Mac computer-control status from node.register (counts and flags only; see sanitize_computer_status).
    computer_status: dict[str, Any] | None = None
    #: The name the user gave this computer or browser in Devices (control); "" = none, show the node's own `name`
    #: (its hostname). Refreshed by HandsRouter.refresh_names.
    display_name: str = ""
    offline: bool = False  # set when its socket or the tunnel went away; cleared by any frame from it
    #: node.register `resume: true`: it keeps running tools alive across a short disconnect and buffers their results.
    resume: bool = False
    #: Helper host facts (docs/handoffs/multi-device.md §2): {slots, running, on_battery, battery_pct, sandbox} from
    #: node.register / node.heartbeat `helper_host`; empty when this computer cannot run helper loops.
    helper_host: dict[str, Any] = field(default_factory=dict)

    @property
    def label(self) -> str:
        """What the user and the model call this node: the Devices name, else the hostname, else an id."""
        return self.display_name or self.name or self.node_id or self.device_id

    def online(self, now: float) -> bool:
        return not self.offline and now - self.last_seen < ONLINE_WINDOW_S

    def is_browser(self) -> bool:
        return any(c == "browser" or c.startswith("browser.") for c in self.caps) or (
            not self.caps and (self.os or "").lower() in BROWSER_OSES)

    def is_computer(self) -> bool:
        """Offers terminal/file tools. A node that registered no caps at all (older or partial registration) still
        counts as a computer unless its os says it is a browser, so existing computers keep working."""
        if self.caps:
            return any(c in COMPUTER_CAPS for c in self.caps)
        return (self.os or "").lower() not in BROWSER_OSES

    def browser_kinds(self) -> set[str]:
        """Which browsers this node drives: {"chrome"} for the extension, {"safari"} for a Mac with Safari on, …
        Chromium forks (edge, brave, arc…) count as chrome too."""
        if not self.is_browser():
            return set()
        kinds = {c.split(".", 1)[1].lower() for c in self.caps if c.startswith("browser.")}
        os_ = (self.os or "").lower()
        if os_ in BROWSER_OSES:
            kinds.add(os_)
        if kinds & CHROMIUM_OSES:
            kinds.add("chrome")
        return kinds

    def real_chrome(self) -> bool:
        """Drives a Chrome-family browser other than the Vixi Chrome window (the extension in the user's own profile)."""
        os_ = (self.os or "").lower()
        raw = {c.split(".", 1)[1].lower() for c in self.caps if c.startswith("browser.")} | ({os_} if os_ in BROWSER_OSES else set())
        return self.is_browser() and bool(raw & (CHROMIUM_OSES - {VIXI_CHROME}))

    def vixi_chrome_only(self) -> bool:
        """The node's only Chrome is the Vixi Chrome window (no extension, no Safari): the fallback when the extension is online."""
        kinds = self.browser_kinds()
        return VIXI_CHROME in kinds and not (kinds - {VIXI_CHROME, "chrome"})

    def browser_label(self) -> str:
        kinds = self.browser_kinds()
        if "safari" in kinds and "chrome" not in kinds:
            return "Safari"
        if "chrome" in kinds:
            return "Chrome"
        return "browser"

    def has_cap(self, cap: str | None) -> bool:
        if cap is None:
            return True
        if cap == CAP_COMPUTER:
            return self.is_computer()
        if cap == CAP_BROWSER:
            return self.is_browser()
        return cap in self.caps

    def public(self, now: float) -> dict[str, Any]:
        online = self.online(now)
        status = self.computer_status
        if status is not None and not online and status.get("ready"):
            status = {**status, "ready": False}      # a computer that is asleep, quit or signed out is never advertised as ready
        return {
            "id": self.device_id, "node_id": self.node_id, "name": self.label,
            "host_name": self.name or None, "os": self.os, "online": online, "last_seen": iso_z(self.last_seen) if self.last_seen else None,
            "workspaces": self.workspaces, "caps": self.caps, "version": self.version, "app_version": self.app_version or None,
            "registered_at": iso_z(self.registered_at) if self.registered_at else None,
            "coders": self.coders or {},
            "require_local_approval": bool((self.policy or {}).get("require_local_approval")),
            "running": self.running,
            "computer_status": status,
            "computer": self.is_computer(),
            "platform": platform_id(self.os),
            "computer_control_supported": computer_control_supported(self.os, self.computer_status),
            # can run a swarm helper's whole loop itself (docs/handoffs/multi-device.md): a task with this `node` runs there
            "runs_helpers": online and "helper_host" in self.caps and int(self.helper_host.get("slots") or 0) > 0,
            "browser": ({"kind": self.browser_label().lower(), "kinds": sorted(self.browser_kinds())}
                        if self.is_browser() else None),
        }


PLATFORM_NAMES = {"macos": "Mac", "windows": "Windows PC", "linux": "Linux computer"}
PLATFORM_SYSTEMS = {"macos": "macOS", "windows": "Windows", "linux": "Linux"}


def platform_id(os: str | None) -> str:
    """macos | windows | linux | other, from the os string a node registers with."""
    o = (os or "").lower()
    if o.startswith(("mac", "darwin")):
        return "macos"
    if o.startswith("win"):
        return "windows"
    if o.startswith("linux"):
        return "linux"
    return "other"


def platform_label(os: str | None) -> str:
    return PLATFORM_NAMES.get(platform_id(os), "computer")


def computer_control_supported(os: str | None, status: dict[str, Any] | None) -> bool:
    """Can this computer ever do screen control? The node's own `supported` flag wins; older nodes fall back to the OS:
    Windows and Linux have no driver, an unknown OS is not assumed unsupported."""
    if isinstance(status, dict) and isinstance(status.get("supported"), bool):
        return status["supported"]
    return platform_id(os) not in ("windows", "linux")


def files_only_sentence(os: str | None) -> str:
    """The one sentence the person hears for a computer without screen control (same wording in skills and both UIs)."""
    pid = platform_id(os)
    return (f"This {platform_label(os)} can run files and commands; screen control is not available on "
            f"{PLATFORM_SYSTEMS.get(pid, 'this system')} yet.")


def sanitize_computer_status(v: Any) -> dict[str, Any] | None:
    """Only the known keys with the right types (counts and flags, never app ids, titles or activity)."""
    if not isinstance(v, dict):
        return None
    perms = v.get("permissions")
    apps = v.get("apps")
    flags = ("installed", "approval", "stopped", "ready")
    if not isinstance(perms, dict) or not all(isinstance(v.get(k), bool) for k in flags):
        return None
    if isinstance(apps, bool) or not isinstance(apps, int) or not 0 <= apps <= 100000:
        return None
    if not all(isinstance(perms.get(k), bool) for k in ("accessibility", "screen_recording")):
        return None
    out = {"installed": v["installed"], "permissions": {"accessibility": perms["accessibility"],
           "screen_recording": perms["screen_recording"]}, "apps": apps, "approval": v["approval"],
           "stopped": v["stopped"], "ready": v["ready"]}
    if isinstance(v.get("supported"), bool):
        out["supported"] = v["supported"]
    return out


def no_computer_use_message(gaps: list[dict[str, Any]]) -> str:
    """What the model is told when it asks for a computer that is not ready: exactly what is missing, that the Mac was asked to
    open the right page, and what to tell the person. Plain facts only (no secrets, no app names)."""
    if not gaps:
        return ("No paired computer has computer control ready. Nothing was done. The user needs the Vixi AI desktop app "
                "on a computer with an allowed app and its screen/accessibility permissions.")
    todo = [g for g in gaps if not g.get("unsupported")]
    notes = []
    for g in (g for g in gaps if g.get("unsupported")):
        notes.append(f"{g['name']}: screen control is not available on {PLATFORM_SYSTEMS.get(platform_id(g.get('os')), 'this system')} yet, "
                     "so no setup will fix it. It can still run files and commands (node_run, node_read_file, node_write_file, "
                     f"node_list_files). Tell the user plainly: '{files_only_sentence(g.get('os'))}' Offer to do the task with files "
                     "or commands, or on a Mac. Never tell them to Set up this Mac.")
    if not todo:
        return "Computer control is not available, so nothing was done. " + " | ".join(notes)
    lines = []
    for g in todo:
        what = "; ".join(g["missing"]) or "computer control is not ready yet (the app may still be starting)"
        lines.append(f"{g['name']}: {what}")
    perms = any(m in ("Accessibility", "Screen & System Audio Recording") for g in todo for m in g["missing"])
    return ("Computer control is not ready, so nothing was done. Missing: " + " | ".join(lines) + ". "
            + (_app_line(todo) if perms else "")
            + "Tell the user plainly what is missing"
            + (" and to switch on \"Vixi AI Computer Use\" in Privacy & Security" if perms else "")
            + ", and to ask again once it is done. Do not try another way to do the task."
            + "".join(" " + x for x in notes))


def attention_outcome(res: Any) -> bool | str | None:
    """node.attention's answer as one value: True (the Mac app opens the page), "no_opener" (a Vixi app runs there but does
    not open it, e.g. the Tauri desktop app), False (no Vixi app runs there), None (unknown: an older node, or it just
    started and no app polled yet)."""
    if not isinstance(res, dict):
        return None
    if "opens" not in res:                 # nodes before the opener split: app_running alone
        return res["app_running"] if isinstance(res.get("app_running"), bool) else None
    if res.get("opens") is True:
        return True
    if res.get("opens") is None:
        return None
    if res.get("app_running") is True:
        return "no_opener"
    return False if res.get("app_running") is False else None


def _app_line(todo: list[dict[str, Any]]) -> str:
    """What happened on the Mac itself (S13-B2: the agent said "I asked the Vixi AI app to open that settings page" while the
    app was not running). Only a running Vixi AI app opens the page; the node says whether it runs (``app_running``)."""
    running = [g["name"] for g in todo if g.get("app_running") is True]
    stopped = [g["name"] for g in todo if g.get("app_running") is False]
    no_opener = [g["name"] for g in todo if g.get("app_running") == "no_opener"]
    if no_opener and not running and not stopped:
        return ("A Vixi app is running on that Mac but cannot open System Settings by itself, so nothing opened: do not say "
                "you asked the app or opened anything. Tell the user where to switch it on in System Settings > Privacy & "
                "Security. ")
    if running and not stopped and not no_opener:
        return ("The Vixi AI app is running on that Mac and is opening the System Settings page for it now; you may say "
                "the page is opening there. ")
    if stopped and not running:
        return ("The Vixi AI app is NOT running on that Mac, so nothing opened there: do not say you asked the app or opened "
                "anything. Tell the user to open the Vixi AI app on that Mac first; it then opens the right System Settings "
                "page by itself. ")
    return ("Whether a System Settings page opened on that Mac is unknown (only a running Vixi AI app opens it): do not say "
            "you opened or asked for anything; tell the user where to switch it on. ")


CAP_APPROVAL_REMOTE = "approval.remote"
APPROVAL_NONCE_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
# Node replies (approval.resolve -> {resolved:false, reason}) that mean "the phone's signature was not accepted".
SIGNATURE_REASONS = frozenset({"signature_required", "signature_invalid", "signature_stale", "signature_replayed", "signature_unsupported", "unknown_signer"})
CAP_CONTROL_REMOTE = "control.remote"
MAX_PENDING_APPROVALS = 20
APPROVAL_ID_RE = re.compile(r"^[A-Za-z0-9]{16,64}$")
MAX_SUMMARY = 300
MAX_APPROVAL_TTL_S = 120.0
RESOLVE_TIMEOUT_S = 10.0
#: Event emitter: (kind, body) -> number of the user's live non-node sockets reached (0 if control is unreachable).
Emit = Callable[[str, dict[str, Any]], Awaitable[int]]


@dataclass
class _Call:
    device_id: str
    tool: str
    started: float
    listeners: list[StreamListener] = field(default_factory=list)
    tail: dict[str, str] = field(default_factory=dict)
    session_id: str | None = None
    holder_goal: str = ""


@dataclass
class _Lease:
    holder: str
    goal: str
    since: float
    last: float
    active: int = 0


class _Waiter:
    __slots__ = ("holder", "event")

    def __init__(self, holder: str) -> None:
        self.holder, self.event = holder, asyncio.Event()


@dataclass
class _Pending:
    device: str
    future: asyncio.Future
    call_id: str | None = None  # set for tool.invoke, so a heartbeat can fail just that call
    tool: str = ""
    held_at: float | None = None  # clock time the device went away while this call was running (it is held, not failed)
    timer: asyncio.TimerHandle | None = None  # the grace / settle deadline of a held call
    settling: bool = False  # the node is back and does not list it: waiting REGISTER_SETTLE_S for its buffered result


class HandsRouter:
    def __init__(self, send: Send, *, state_path: Path | None = None, on_change: Callable[[], None] | None = None,
                 clock: Callable[[], float] = time.time, emit: Emit | None = None,
                 names: Callable[[], Awaitable[dict[str, str] | None]] | None = None,
                 on_screen: Callable[[dict[str, Any]], Any] | None = None,
                 on_forget: Callable[[str], Any] | None = None) -> None:
        self._send = send
        #: Devices reachable over the local hands link (local_hands.py: this computer's own node, on a device runner). The
        #: edge's view of them (device.offline, a dropped tunnel) does not apply while the link is up.
        self.local_devices: set[str] = set()
        self.call_times: dict[str, Any] = {}
        self.call_counts: dict[str, int] = {}
        #: Extra device -> instance methods (remote_helpers.py: helper.event / helper.done / swarm.tool). Handler
        #: `(device_id, params) -> result`; runs as its own task (a swarm.tool wait can take minutes) and may raise HandsError.
        self.methods: dict[str, Callable[[str, dict[str, Any]], Awaitable[Any]]] = {}
        #: Extra fields of the node.register answer, per device (remote_helpers.py: `helper_seq`, what the host may skip
        #: replaying). Each `(device_id) -> dict`; a failing one is skipped.
        self.register_extras: list[Callable[[str], dict[str, Any]]] = []
        #: Called with the device id when a node is removed for good (the chats' device rows go with it).
        self.on_forget = on_forget
        self.reconnect_grace_s = RECONNECT_GRACE_S
        self.register_settle_s = REGISTER_SETTLE_S
        #: Failed device calls: reason -> tool family -> count since this sidecar started (failure_counts()).
        self.failures: dict[str, dict[str, int]] = {}
        #: Screen leases (docs/SWARM.md §5): device id -> holder; FIFO waiters per device; the change hook (swarm.screen).
        self.screens: dict[str, _Lease] = {}
        self._screen_queues: dict[str, list[_Waiter]] = {}
        self.on_screen = on_screen
        self.screen_idle_s = SCREEN_IDLE_S
        self.screen_wait_s = SCREEN_WAIT_S
        self.emit = emit
        #: Mac computer-control questions waiting for the user's phone/web answer (memory only; they expire in <= 2 min).
        self.approvals: dict[str, dict[str, Any]] = {}
        self.state_path = state_path
        self.on_change = on_change
        self.clock = clock
        self.nodes: dict[str, Node] = {}
        self._pending: dict[str, _Pending] = {}
        self._foreign: set[str] = set()  # devices already logged for answering a call that was sent to another device
        #: session id -> (device, monotonic-ish time) of the last call lost to a dropped/offline node; cleared when the
        #: device talks again. The run supervisor reads it to end a run whose computer never comes back.
        self.lost: dict[str, tuple[str, float]] = {}
        self.calls: dict[str, _Call] = {}
        #: Devices names from control ({device_id: name}); None = the fetch failed (keep the names we have).
        self._names = names
        self._names_at = 0.0
        self._names_lock = asyncio.Lock()
        self._tasks: set[asyncio.Task] = set()
        self._load()

    # ------------------------------------------------------------------ persistence
    def _load(self) -> None:
        if not self.state_path:
            return
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for d in data.get("nodes", []) if isinstance(data, dict) else []:
            try:
                n = Node(**{k: v for k, v in d.items() if k in Node.__dataclass_fields__})
            except TypeError:
                continue
            n.offline = True  # known from a previous wake; online again once it re-registers
            self.nodes[n.device_id] = n

    def _save(self) -> None:
        if not self.state_path:
            return
        try:
            self.state_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"nodes": [asdict(n) for n in self.nodes.values()]}), encoding="utf-8")
            tmp.replace(self.state_path)
        except OSError as exc:
            log.warning("hands: could not persist nodes: %s", exc)

    async def refresh_names(self, *, max_age: float) -> None:
        """Apply the names the user gave their computers and browsers in Devices (control is the source of truth; the
        node only knows its hostname). At most one fetch in flight; skipped when the last one is newer than `max_age`.
        Never raises: a failed fetch keeps the names we have."""
        if self._names is None or (self._names_at and self.clock() - self._names_at < max_age):
            return
        async with self._names_lock:
            if self._names_at and self.clock() - self._names_at < max_age:
                return  # another caller refreshed while we waited
            try:
                names = await self._names()
            except Exception as exc:  # noqa: BLE001
                log.info("hands: device names not refreshed: %s", exc)
                return
            if names is None:
                log.info("hands: device names not refreshed (control unavailable)")
                return
            self._names_at = self.clock()
            changed = False
            for n in self.nodes.values():
                want = str(names.get(n.device_id) or "")
                if n.display_name != want:
                    n.display_name, changed = want, True
            if changed:
                self._save()
                self._changed()

    @property
    def names_known(self) -> bool:
        """The Devices names were fetched at least once (a stale answer is then better than waiting for control)."""
        return bool(self._names_at)

    async def fresh_names(self, *, max_age: float, wait: float) -> None:
        """refresh_names, but wait at most `wait` seconds: a slow control keeps refreshing in the background and this
        caller serves the names it has."""
        task = asyncio.get_running_loop().create_task(self.refresh_names(max_age=max_age))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        await asyncio.wait({task}, timeout=wait)

    # ------------------------------------------------------------------ inbound
    async def handle(self, tframe: dict[str, Any]) -> None:
        """TunnelClient.on_hands callback: one `{t:"hands", from, frame}` tunnel frame."""
        device = str(tframe.get("from") or "")
        body = tframe.get("frame")
        if isinstance(body, dict) and body.get("ch") == "hands" and isinstance(body.get("body"), dict):
            body = body["body"]
        if not device or not isinstance(body, dict):
            return
        if "method" in body:
            await self._on_request(device, body)
        elif "id" in body and ("result" in body or "error" in body):
            self._on_response(device, body)

    def _touch(self, device: str) -> Node | None:
        """A frame from a registered node: it is alive. A device that never sent node.register is not a node (None):
        only node.register creates one, so a stray frame cannot leave a nameless computer in the list."""
        n = self.nodes.get(device)
        if n is None:
            return None
        n.last_seen = self.clock()
        n.offline = False
        for sid in [s for s, (d, _) in self.lost.items() if d == device]:
            del self.lost[sid]
        return n

    async def _on_request(self, device: str, msg: dict[str, Any]) -> None:
        method, params, mid = msg.get("method"), msg.get("params") or {}, msg.get("id")
        if not isinstance(params, dict):
            params = {}
        result: Any = None
        error: dict[str, Any] | None = None
        if method == "node.register":
            was_online = device in self.nodes and self.nodes[device].online(self.clock())
            if device not in self.nodes:
                self.nodes[device] = Node(device_id=device)
            n = self._touch(device)
            n.resume = params.get("resume") is True
            for k in ("node_id", "name", "os", "version"):
                if isinstance(params.get(k), str):
                    setattr(n, k, params[k])
            app_version = params.get("app_version")
            n.app_version = app_version[:32] if isinstance(app_version, str) else ""
            for k in ("caps", "workspaces"):
                if isinstance(params.get(k), list):
                    setattr(n, k, [str(x) for x in params[k]])
            for k in ("coders", "policy"):
                if isinstance(params.get(k), dict):
                    setattr(n, k, params[k])
            # The node is back: calls it still runs go on, the others get a moment for their buffered tool.result.
            calls = params.get("calls")
            self._reconcile_calls(device, calls if isinstance(calls, list) or not self._held(device) else [], settle=n.resume)
            if "computer" in params:
                n.computer_status = sanitize_computer_status(params["computer"])
            n.helper_host = _helper_facts(params.get("helper_host"))
            n.registered_at = self.clock()
            self._save()
            log.info("hands: node registered %s (%s, %s, %d workspaces)%s", n.label, device, n.os,
                     len(n.workspaces), "" if was_online else " [online]")
            self._changed()
            # A new or re-paired node: pick up its Devices name now (never blocks the register reply).
            task = asyncio.get_running_loop().create_task(self.refresh_names(max_age=0))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
            result = {"ok": True, "node": n.public(self.clock())["id"]}
            for extra in self.register_extras:
                try:
                    result.update(extra(device) or {})
                except Exception:  # noqa: BLE001 - the register answer never fails for an extra
                    log.debug("hands: register extra failed", exc_info=True)
        elif method == "node.revoked":
            # Only the edge sets `from`, and it sends this when that device was signed out or removed: forget it right away.
            await self.forget(device)
            return
        elif method == "node.heartbeat":
            n = self._touch(device)
            if n is None:
                error = {"code": METHOD_NOT_FOUND, "message": "not registered: send node.register first"}
            else:
                if isinstance(params.get("running"), int):
                    n.running = params["running"]
                if "helper_host" in params:
                    n.helper_host = _helper_facts(params.get("helper_host"))
                self._reconcile_calls(device, params.get("calls"))
                result = {"ok": True}
        elif method == "device.offline":
            # The edge says this device's last socket closed: offline at once; a resume-capable node's calls are held.
            self.fail_device(device, "device offline")
            return
        elif method == "approval.request":
            n = self._touch(device)
            if n is None or CAP_APPROVAL_REMOTE not in n.caps:
                error = {"code": METHOD_NOT_FOUND, "message": f"method not found: {method}"}
            else:
                result, error = await self._on_approval_request(n, params)
        elif method == "approval.cancel":
            self._touch(device)
            rid = str(params.get("request_id") or "")
            if self.approvals.get(rid, {}).get("device_id") == device:
                self.approvals.pop(rid, None)
                await self._nudge()
            return
        elif method == "tool.stream":
            self._touch(device)
            call = self.calls.get(str(params.get("call_id") or ""))
            if call and call.device_id == device:
                stream, chunk = str(params.get("stream") or "stdout"), str(params.get("chunk") or "")
                if stream == "coder.event" and isinstance(params.get("event"), dict):
                    # a coding agent's structured event (ADAPTER-EVENTS.md): one JSON line, not kept in the byte tail
                    chunk = json.dumps(params["event"], ensure_ascii=False, separators=(",", ":"))[:20000]
                    for fn in list(call.listeners):
                        try:
                            fn(stream, chunk)
                        except Exception:  # noqa: BLE001
                            log.exception("hands: stream listener failed")
                    return
                call.tail[stream] = (call.tail.get(stream, "") + chunk)[-MAX_TAIL:]
                for fn in list(call.listeners):
                    try:
                        fn(stream, chunk)
                    except Exception:  # noqa: BLE001
                        log.exception("hands: stream listener failed")
            return
        elif method == "tool.result":
            # A result the node kept while it was disconnected (md-contracts B), matched on call_id for this device.
            self._touch(device)
            p = self._pending_call(device, params.get("call_id"))
            if p and not p.future.done():
                err = params.get("error")
                p.future.set_result({"error": err} if isinstance(err, dict) else {"result": params.get("result")})
            return
        elif isinstance(method, str) and method in self.methods:
            if self._touch(device) is None:
                error = {"code": METHOD_NOT_FOUND, "message": "not registered: send node.register first"}
            else:
                t = asyncio.create_task(self._run_method(device, method, params, mid))
                self._tasks.add(t)
                t.add_done_callback(self._tasks.discard)
                return
        else:
            self._touch(device)
            error = {"code": METHOD_NOT_FOUND, "message": f"method not found: {method}"}
        if mid is None:
            return  # notification: no reply
        reply = {"jsonrpc": "2.0", "id": mid, **({"error": error} if error else {"result": result})}
        await self._safe_send({"t": "hands", "to": device, "frame": reply})

    # ------------------------------------------------------------------ remote approvals (control room)
    async def _run_method(self, device: str, method: str, params: dict[str, Any], mid: Any) -> None:
        result: Any = None
        error: dict[str, Any] | None = None
        try:
            result = await self.methods[method](device, params)
        except HandsError as e:
            error = {"code": -32000, "message": e.message, "data": e.to_dict()}
        except Exception as e:  # noqa: BLE001
            log.exception("hands: %s failed", method)
            error = {"code": -32603, "message": f"{type(e).__name__}"}
        if mid is None:
            return
        reply = {"jsonrpc": "2.0", "id": mid, **({"error": error} if error else {"result": result})}
        await self._safe_send({"t": "hands", "to": device, "frame": reply})

    def _expire_approvals(self) -> None:
        now = self.clock()
        for rid in [r for r, a in self.approvals.items() if a["expires_at"] <= now]:
            del self.approvals[rid]

    async def _on_approval_request(self, n: Node, params: dict[str, Any]) -> tuple[Any, dict[str, Any] | None]:
        bad = lambda m: (None, {"code": -32602, "message": m})  # noqa: E731
        rid, summary = params.get("request_id"), params.get("summary")
        if not isinstance(rid, str) or not APPROVAL_ID_RE.match(rid):
            return bad("request_id must be 16-64 letters or digits")
        if not isinstance(summary, str) or not summary.strip() or len(summary) > MAX_SUMMARY:
            return bad(f"summary must be 1-{MAX_SUMMARY} characters")
        ttl = params.get("expires_at")
        now = self.clock()
        expires = float(ttl) if isinstance(ttl, (int, float)) and not isinstance(ttl, bool) else now + 60.0
        if expires > 1e11:  # epoch milliseconds
            expires /= 1000.0
        expires = min(expires, now + MAX_APPROVAL_TTL_S)
        if expires <= now:
            return bad("expires_at is in the past")
        self._expire_approvals()
        if rid not in self.approvals and len(self.approvals) >= MAX_PENDING_APPROVALS:
            return None, {"code": -32000, "message": "too many pending approvals"}
        kind = params.get("kind") if params.get("kind") in ("computer",) else "computer"
        nonce = params.get("nonce")
        if not isinstance(nonce, str) or not APPROVAL_NONCE_RE.match(nonce):
            nonce = None   # an older node: its approvals cannot be Allowed from a phone (no proof can be bound to them)
        self.approvals[rid] = {"id": rid, "device_id": n.device_id, "node_id": n.node_id or n.device_id,
                               "node_name": n.label, "kind": kind,
                               "summary": summary.strip(), "expires_at": expires, "nonce": nonce,
                               **self._asking_session(n.device_id, params)}
        asked = self.approvals[rid]
        call_id = params.get("call_id")
        return {"delivered": await self._nudge(session_id=asked.get("session_id"),
                                               call_id=call_id if isinstance(call_id, str) and call_id else None)}, None

    async def _nudge(self, *, session_id: str | None = None, call_id: str | None = None) -> int:
        """Tell the user's clients to refetch (`events` frame `node_approval`, via control). Returns sockets reached.
        A new ask names its chat and call, so control can push once per call and stay quiet while that chat is on screen."""
        if not self.emit:
            return 0
        self._expire_approvals()
        body: dict[str, Any] = {"pending": len(self.approvals)}
        if session_id:
            body["sessionId"] = session_id[:200]
        if call_id:
            body["callId"] = call_id[:200]
        try:
            return int(await self.emit("node_approval", body))
        except Exception as exc:  # noqa: BLE001 - the node falls back to its own sheet
            log.warning("hands: node_approval event failed: %s", exc)
            return 0

    def pending_approvals(self) -> list[dict[str, Any]]:
        self._expire_approvals()
        return [{"id": a["id"], "nodeId": a["device_id"], "nodeName": a["node_name"], "kind": a["kind"],
                 "summary": a["summary"], "expiresAt": int(a["expires_at"] * 1000),
                 **({"nonce": a["nonce"]} if a.get("nonce") else {}),
                 **({"sessionId": a["session_id"]} if a.get("session_id") else {}),
                 **({"label": a["label"]} if a.get("label") else {})} for a in self.approvals.values()]

    def _asking_session(self, device_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """The chat whose computer call is waiting on this approval: a swarm child's ask shows in its ROOT chat with the
        child's goal as the label (docs/SWARM.md §4). The node says which call asked (md-contracts E: `call_id`, else the
        `agent_id` / `session_id` it was given with the call); an older node says nothing, so guess the newest in-flight
        `computer.*` call on the device."""
        p = params or {}
        mine = [c for c in self.calls.values() if c.device_id == device_id and c.session_id]
        c = self.calls.get(str(p.get("call_id") or ""))
        if c is None or c.device_id != device_id or not c.session_id:
            c = None
            for key in ("agent_id", "session_id"):   # only a session with a call in flight here: the ask blocks that call
                sid = p.get(key)
                hits = [x for x in mine if isinstance(sid, str) and sid and (x.session_id == sid or key == "session_id"
                                                                             and (root_session(x.session_id) or x.session_id) == sid)]
                if hits:
                    c = max(hits, key=lambda x: x.started)
                    break
        if c is None:
            calls = [x for x in mine if x.tool.startswith("computer.")]
            if not calls:
                return {}
            c = max(calls, key=lambda x: x.started)
        root = root_session(c.session_id) or c.session_id
        return {"session_id": root, **({"label": f"Helper: {c.holder_goal}"} if c.holder_goal else {})}

    async def resolve_approval(self, rid: str, allow: bool, proof: dict[str, Any] | None = None) -> None:
        """Relay the user's answer to the node, UNTOUCHED. The node, not this instance, decides whether an Allow is genuine: it
        verifies the phone's biometric payment-key signature (over request id, node device id, decision, ts, nonce) against keys it
        fetches from the control plane. This instance only makes sure an Allow carries the fields, and refuses (fail closed) an Allow
        for a request that cannot be signed (older node). A Decline is always relayed.
        Raises HandsError(approval_unknown | signature_required | computer_update_required | signature_rejected |
        approval_not_pending | node_offline | approval_unanswered). The request is dropped here only when the computer
        gave a definite answer; a timeout or a lost connection keeps it, so the phone (or another device) can try again
        until it expires."""
        self._expire_approvals()
        a = self.approvals.get(rid)
        if a is None:
            raise HandsError("approval_unknown", "No such approval.")
        params: dict[str, Any] = {"request_id": rid, "allow": bool(allow)}
        if allow:
            if not a.get("nonce"):
                raise HandsError("computer_update_required", "Update Vixi AI on that computer: this version can't be approved from the phone.")
            p = proof if isinstance(proof, dict) else {}
            sig, ts, nonce, signer = p.get("sig"), p.get("ts"), p.get("nonce"), p.get("signer")
            if not (isinstance(sig, str) and 10 <= len(sig) <= 200 and isinstance(nonce, str) and 16 <= len(nonce) <= 64
                    and isinstance(signer, str) and 0 < len(signer) <= 64 and isinstance(ts, int) and not isinstance(ts, bool)):
                raise HandsError("signature_required", "Approving from the phone needs the phone's Face ID / fingerprint confirmation.")
            params.update({"sig": sig, "ts": ts, "nonce": nonce, "signer": signer})
        try:
            res = await self.call(a["device_id"], "approval.resolve", params, timeout=RESOLVE_TIMEOUT_S)
        except HandsError as e:
            if e.code == "node_offline":
                raise
            if e.code in ("node_timeout", "node_dropped", "instance_offline"):
                # No answer is not "not pending": it may still be waiting on the computer, so everybody keeps the card.
                raise HandsError("approval_unanswered", "The computer didn't answer in time. Try again.") from e
            self.approvals.pop(rid, None)
            await self._nudge()
            raise HandsError("approval_not_pending", "The computer didn't take the answer (already answered or gone).") from e
        reason = res.get("reason") if isinstance(res, dict) else None
        if allow and isinstance(res, dict) and res.get("resolved") is not True and isinstance(reason, str) and reason in SIGNATURE_REASONS:
            # The computer did not accept the proof: it stays pending there (the Mac sheet can still answer), so keep it here too.
            raise HandsError("signature_rejected", "Your computer didn't accept the phone's confirmation.")
        self.approvals.pop(rid, None)  # first answer wins
        await self._nudge()
        if not (isinstance(res, dict) and res.get("resolved")):
            raise HandsError("approval_not_pending", "Already answered on the computer, or expired.")

    def setup_gaps(self) -> list[dict[str, Any]]:
        """For each online computer that cannot do computer use yet: its name and exactly what is missing (from the status
        it reported: permission flags and counts only)."""
        now, out = self.clock(), []
        for n in self.nodes.values():
            if not n.online(now) or n.has_cap("computer_use"):
                continue
            cs = n.computer_status or {}
            name = n.label
            if not computer_control_supported(n.os, n.computer_status):
                out.append({"name": name, "os": n.os, "unsupported": True, "missing": []})
                continue
            perms = cs.get("permissions") or {}
            missing: list[str] = []
            if cs.get("installed") is False:
                missing.append("the computer-control component (open the Vixi AI app and choose Set up this Mac)")
            else:
                if perms.get("accessibility") is False:
                    missing.append("Accessibility")
                if perms.get("screen_recording") is False:
                    missing.append("Screen & System Audio Recording")
                if cs.get("apps") == 0:
                    missing.append("at least one allowed app (Vixi AI > Settings > Allowed apps)")
                if cs.get("stopped"):
                    missing.append("computer control turned back on (it was stopped)")
            out.append({"name": name, "missing": missing, "os": n.os, "app_running": getattr(n, "_attention_app", None)})
        return out

    async def request_setup(self) -> int:
        """The agent wanted computer use and no computer is ready: tell each online computer that has not advertised it, so
        its Vixi AI app opens the missing Privacy pane. Best effort, at most once a minute per computer."""
        now, sent = self.clock(), 0
        for dev, n in list(self.nodes.items()):
            if (not n.online(now) or n.has_cap("computer_use") or now - getattr(n, "_attention_sent", 0.0) < 60
                    or not computer_control_supported(n.os, n.computer_status)):
                continue
            n._attention_sent = now
            n._attention_app = None
            try:
                res = await self.call(dev, "node.attention", {"reason": "computer_use_requested"}, timeout=5)
                sent += 1
                # S13-B2: whether the Vixi AI app runs there and so will open the page (None: an older node can't say)
                # True: the Mac app opens the page; "no_opener": a Vixi app runs but will not open it (the Tauri app);
                # False: no Vixi app runs there.
                n._attention_app = attention_outcome(res)
            except HandsError:
                pass  # an older app does not know the method: nothing to do
        return sent

    async def stop_node(self, device_id: str) -> dict[str, Any]:
        """Remote emergency stop of computer control. Raises HandsError(node_unknown | node_offline | not_supported)."""
        n = self.nodes.get(device_id)
        if n is None:
            raise HandsError("node_unknown", "No such computer.")
        if not n.online(self.clock()):
            raise HandsError("node_offline", f"{n.label} is offline.")
        try:
            res = await self.call(device_id, "node.stop", {}, timeout=RESOLVE_TIMEOUT_S)
        except HandsError as e:
            if e.code == "rpc_error" and "-32601" in e.message:
                raise HandsError("not_supported", "Update the Vixi AI app on that computer to stop it remotely.") from e
            raise
        cs = sanitize_computer_status((res or {}).get("computer")) if isinstance(res, dict) else None
        if cs is not None:
            n.computer_status = cs
            self._save()
            self._changed()
        # Anything the Mac was still asking is now denied by the node; drop it here too.
        for rid in [r for r, a in self.approvals.items() if a["device_id"] == device_id]:
            del self.approvals[rid]
        await self._nudge()
        return {"stopped": True}

    def _foreign_result(self, device: str, pend: _Pending) -> bool:
        """True when `device` (the paired device id the edge authenticated, not a socket: a reconnected node keeps it)
        is not the device this call was sent to. Its result is dropped: any of the user's devices could otherwise
        answer a call meant for another one. Logged once per device."""
        if pend.device == device:
            return False
        if device not in self._foreign:
            self._foreign.add(device)
            log.warning("hands: dropped a result from %s for a call sent to %s", device, pend.device)
        return True

    def _on_response(self, device: str, msg: dict[str, Any]) -> None:
        pend = self._pending.get(str(msg.get("id")))
        if pend and self._foreign_result(device, pend):
            return
        fut = pend.future if pend else None
        err = msg.get("error")
        if isinstance(err, dict) and err.get("code") == DEVICE_OFFLINE:
            n = self.nodes.get(device)
            if n:
                n.offline = True
                self._changed()
        else:
            self._touch(device)
        if fut and not fut.done():
            fut.set_result(msg)

    def _pending_call(self, device: str, call_id: Any) -> _Pending | None:
        """The open tool.invoke of `device` with this call id."""
        if not isinstance(call_id, str) or not call_id:
            return None
        return next((p for p in self._pending.values() if p.call_id == call_id and p.device == device), None)

    def _held(self, device: str) -> list[_Pending]:
        return [p for p in self._pending.values() if p.device == device and p.held_at is not None and not p.future.done()]

    def _reconcile_calls(self, device: str, calls: Any, *, settle: bool = False) -> None:
        """A node that lists the calls it is still running (heartbeat/register `calls`) lets us fail the ones it
        silently abandoned, e.g. after a reconnect. Old nodes send no list: nothing happens.
        A listed call that was held goes on as a normal call. An unlisted call that was held, or any unlisted call when
        `settle` (a resume-capable node registered again), may have finished while the node was away: its buffered
        `tool.result` gets REGISTER_SETTLE_S to arrive before the call fails."""
        if not isinstance(calls, list):
            return
        alive = {str(c) for c in calls}
        now = self.clock()
        for cid, c in list(self.calls.items()):
            if c.device_id != device:
                continue
            pend = self._pending_call(device, cid)
            held = pend is not None and pend.held_at is not None
            if cid in alive:
                if held:
                    self._set_timer(pend, None)
                    pend.held_at, pend.settling = None, False
            elif held or (settle and pend is not None and now - c.started > CALL_GRACE_S):
                if not pend.settling:   # a second register / heartbeat does not move the deadline
                    pend.settling = True
                    if pend.held_at is None:
                        pend.held_at = now
                    self._set_timer(pend, self.register_settle_s, "the node no longer runs this call")
            elif now - c.started > CALL_GRACE_S:
                self._fail_call(cid, "the node no longer runs this call")

    def _set_timer(self, pend: _Pending, delay: float | None, reason: str = "") -> None:
        """(Re)arm or clear the deadline of a held call."""
        if pend.timer is not None:
            pend.timer.cancel()
            pend.timer = None
        if delay is None:
            return
        try:
            pend.timer = asyncio.get_running_loop().call_later(delay, self._drop, pend, reason)
        except RuntimeError:   # no loop (a synchronous caller): nothing can deliver a late result either
            self._drop(pend, reason)

    @staticmethod
    def _drop(pend: _Pending, reason: str) -> None:
        pend.timer = None
        if not pend.future.done():
            pend.future.set_result({"error": {"code": DEVICE_DROPPED, "message": reason}})

    def _fail_call(self, call_id: str, reason: str) -> None:
        for pend in list(self._pending.values()):
            if pend.call_id == call_id and not pend.future.done():
                self._drop(pend, reason)

    def fail_device(self, device: str, reason: str) -> int:
        """`device`'s connection is gone: mark it offline now. Its calls fail now, except the tool calls of a
        resume-capable node (not `computer.*`), which are held for RECONNECT_GRACE_S (module docstring). Returns how many
        were failed at once."""
        if device in self.local_devices:
            return 0        # answered over the local link, not the edge
        n = self.nodes.get(device)
        if n:
            n.offline = True
        failed = 0
        for pend in list(self._pending.values()):
            if pend.device != device or pend.future.done():
                continue
            if n is not None and n.resume and pend.call_id and not pend.tool.startswith("computer."):
                if pend.held_at is None:   # already held (the tunnel dropped after the device did): keep its first deadline
                    pend.held_at = self.clock()
                    self._set_timer(pend, self.reconnect_grace_s, reason)
                continue
            self._drop(pend, reason)
            failed += 1
        self._changed()
        return failed

    def set_local(self, device: str, up: bool) -> None:
        """The local hands link to `device` came up / went down. Down: its calls in flight over the link are lost."""
        if up:
            self.local_devices.add(device)
            return
        self.local_devices.discard(device)
        self.fail_device(device, "the link to this computer's node dropped")

    def fail_all(self, reason: str) -> int:
        """The tunnel dropped: no reply can arrive for what was sent over it (same rules as fail_device, per device)."""
        return sum(self.fail_device(d, reason) for d in {p.device for p in self._pending.values()})

    # ------------------------------------------------------------------ failure counters
    def count_failure(self, reason: str, tool: str, *, device_id: str | None = None, call_id: str | None = None,
                      held_s: float = 0.0) -> None:
        """One failed device call: counted by reason and tool family, logged once."""
        if reason not in FAILURE_REASONS:
            return
        family = tool.split(".", 1)[0] if tool.startswith(("computer.", "browser.")) else tool
        by_tool = self.failures.setdefault(reason, {})
        by_tool[family] = by_tool.get(family, 0) + 1
        log.warning("hands: call failed %s", json.dumps({"device_id": device_id, "call_id": call_id, "tool": tool,
                                                         "reason": reason, "held_s": round(held_s, 1)}))

    def failure_counts(self) -> dict[str, dict[str, int]]:
        return {reason: dict(tools) for reason, tools in self.failures.items()}

    async def _safe_send(self, frame: dict[str, Any]) -> bool:
        try:
            await self._send(frame)
            return True
        except Exception as exc:  # noqa: BLE001
            log.warning("hands: send failed: %s", exc)
            return False

    async def forget(self, device_id: str) -> bool:
        """Remove a node for good (signed out, removed in Devices): its pending approvals go, its in-flight calls fail as
        `device_removed` (named as the user knew it), its screen lease and the chats' device rows (on_forget) go too."""
        n = self.nodes.pop(device_id, None)
        label = n.label if n else ""
        dropped = [r for r, a in self.approvals.items() if a.get("device_id") == device_id]
        for r in dropped:
            self.approvals.pop(r, None)
        for pend in list(self._pending.values()):
            if pend.device == device_id and not pend.future.done():
                self._set_timer(pend, None)
                pend.future.set_result({"error": {"code": DEVICE_REMOVED, "message": label}})
        if self.screens.pop(device_id, None) is not None:
            self._wake_screen(device_id)
        if n is None and not dropped:
            return False
        log.info("hands: node forgotten %s (%s)", label or "?", device_id)
        if n is not None and self.on_forget is not None:
            try:
                out = self.on_forget(device_id)
                if asyncio.iscoroutine(out):
                    await out
            except Exception:  # noqa: BLE001 - bookkeeping never keeps a removed node alive
                log.warning("hands: on_forget failed for %s", device_id, exc_info=True)
        self._save()
        self._changed()
        if dropped:
            await self._nudge()
        return True

    async def reconcile(self, fetch: Callable[[], Awaitable[Any]]) -> int:
        """Drop every node the control plane no longer lists as an active device (signed out while this instance slept, or the
        revoke frame was missed). ``fetch`` returns the list of active devices ({id, ...}) or None; on None (control down, any
        error) nothing is touched. Returns how many nodes were forgotten."""
        try:
            devices = await fetch()
        except Exception as exc:  # noqa: BLE001
            log.warning("hands: reconcile failed: %s", exc)
            return 0
        if not isinstance(devices, list):
            return 0
        active = {str(d.get("id")) for d in devices if isinstance(d, dict)}
        gone = [d for d in list(self.nodes) if d not in active]
        return sum([1 for d in gone if await self.forget(d)])

    def _changed(self) -> None:
        if self.on_change:
            try:
                self.on_change()
            except Exception:  # noqa: BLE001
                pass

    # ------------------------------------------------------------------ registry
    def list(self) -> list[dict[str, Any]]:
        """Every node. `ref` is what the model passes as `node`: the name, or `name #id` when two computers share it."""
        now = self.clock()
        refs = self._refs(list(self.nodes.values()))
        return sorted(({**n.public(now), "ref": refs[n.device_id], "screen": self.screen_info(n.device_id)}
                       for n in self.nodes.values()), key=lambda d: (not d["online"], d["name"].lower()))

    @staticmethod
    def _refs(nodes: list[Node]) -> dict[str, str]:
        """device id -> the name the model uses for it: the label, with ` #<short id>` when another node has the same."""
        groups: dict[str, list[Node]] = {}
        for n in nodes:
            groups.setdefault(n.label.lower(), []).append(n)
        out: dict[str, str] = {}
        for same in groups.values():
            short = short_ids([n.device_id for n in same])
            for n in same:
                out[n.device_id] = f"{n.label} #{short[n.device_id]}" if len(same) > 1 else n.label
        return {n.device_id: out[n.device_id] for n in nodes}

    # ------------------------------------------------------------------ screen lease (docs/SWARM.md §5)
    @staticmethod
    def screen_tool(tool: str, cap: str | None) -> bool:
        return tool.startswith("computer.") or (cap == CAP_BROWSER and tool in SCREEN_BROWSER_TOOLS)

    def _lease(self, device: str) -> _Lease | None:
        """The live lease (an idle one past SCREEN_IDLE_S is dropped here, with its change event)."""
        lease = self.screens.get(device)
        if lease is not None and lease.active <= 0 and self.clock() - lease.last >= self.screen_idle_s:
            del self.screens[device]
            self._screen_changed(device)
            return None
        return lease

    def screen_info(self, device: str) -> dict[str, Any] | None:
        lease = self._lease(device)
        return None if lease is None else {"holder": lease.holder, "holder_goal": lease.goal or None,
                                           "since": iso_z(lease.since)}

    def _screen_changed(self, device: str) -> None:
        lease = self.screens.get(device)
        payload = {"node": device, "holder": lease.holder if lease else None, "holder_goal": (lease.goal or None) if lease else None}
        if self.on_screen is None:
            return
        try:
            out = self.on_screen(payload)
            if asyncio.iscoroutine(out):
                task = asyncio.get_running_loop().create_task(out)
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)
        except Exception:  # noqa: BLE001 - an event never changes the lease
            log.warning("hands: screen event failed", exc_info=True)

    def _wake_screen(self, device: str) -> None:
        for w in self._screen_queues.get(device, []):
            w.event.set()

    async def acquire_screen(self, device: str, holder: str, goal: str = "", wait_s: float | None = None) -> _Lease:
        """Take or renew ``device``'s screen for ``holder`` (one active call more). FIFO behind other holders; after
        ``wait_s`` (default SCREEN_WAIT_S) raises HandsError(screen_busy) with ``holder_goal`` and ``since``."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + (self.screen_wait_s if wait_s is None else wait_s)
        queue = self._screen_queues.setdefault(device, [])
        waiter: _Waiter | None = None
        try:
            while True:
                lease = self._lease(device)
                if lease is not None and lease.holder == holder:
                    lease.active += 1
                    lease.last = self.clock()
                    if goal:
                        lease.goal = goal
                    return lease
                if lease is None and (not queue or queue[0] is waiter):
                    if waiter is not None:
                        queue.pop(0)
                        waiter = None
                    now = self.clock()
                    lease = self.screens[device] = _Lease(holder, goal, now, now, 1)
                    self._screen_changed(device)
                    return lease
                if waiter is None:
                    waiter = _Waiter(holder)
                    queue.append(waiter)
                remaining = deadline - loop.time()
                if remaining <= 0:
                    n = self.nodes.get(device)
                    who = f"another helper (“{lease.goal}”)" if lease is not None and lease.goal else "another chat"
                    since = iso_z(lease.since) if lease is not None else None
                    raise HandsError(
                        "screen_busy", f"{n.label if n else 'That device'}'s screen is in use by {who}"
                        + (f" since {since}" if since else "") + ". Nothing was done. Do other work or wait_for_message, "
                        "then try again.", holder_goal=(lease.goal or None) if lease else None, since=since)
                wake = remaining
                if lease is not None and lease.active <= 0:
                    wake = min(wake, max(0.01, lease.last + self.screen_idle_s - self.clock()))
                waiter.event.clear()
                try:
                    await asyncio.wait_for(waiter.event.wait(), wake)
                except asyncio.TimeoutError:
                    pass
        finally:
            if waiter is not None and waiter in queue:
                queue.remove(waiter)
            if not queue:
                self._screen_queues.pop(device, None)
            self._wake_screen(device)

    def _end_screen_call(self, device: str, holder: str) -> None:
        lease = self.screens.get(device)
        if lease is None or lease.holder != holder:
            return
        lease.active = max(0, lease.active - 1)
        lease.last = self.clock()
        if lease.active == 0:
            try:
                asyncio.get_running_loop().call_later(self.screen_idle_s + 0.05, self._expire_screen, device)
            except RuntimeError:
                pass
        self._wake_screen(device)

    def _expire_screen(self, device: str) -> None:
        if self._lease(device) is None:
            self._wake_screen(device)

    def release_screen(self, holder: str) -> list[str]:
        """Drop every lease ``holder`` has (a swarm member finished). Returns the devices freed."""
        freed = [d for d, lease in self.screens.items() if lease.holder == holder]
        for d in freed:
            del self.screens[d]
            self._screen_changed(d)
            self._wake_screen(d)
        return freed

    def resolve(self, ref: str | None, cap: str | None = None) -> Node:
        """Node by device id, node id or name (case-insensitive; unique prefix ok). With no ref, the only
        paired computer (several: ``node_required``, so a sleeping one never hands the job to another).
        ``cap``: ``computer`` (node_* tools: terminal/files) or ``browser`` (user_browser_* tools; ``ref`` may then
        also be ``chrome`` / ``safari``) limits the candidates."""
        if cap == CAP_BROWSER:
            return self._resolve_browser(ref)
        now = self.clock()
        nodes = [n for n in self.nodes.values() if n.has_cap(cap)]
        if not ref:
            if len(nodes) == 1:  # the only paired computer (invoke reports it if it is offline)
                return nodes[0]
            if not nodes:
                raise HandsError("no_nodes", "No computer is paired with this Vixi. The user can add one in the app "
                                 "(Settings > Add a computer, then `vixi-node login` on it).")
            raise HandsError("node_required", "Several computers are paired; say which one (node).",
                             nodes=list(self._refs(nodes).values()))
        return self._match(ref, nodes, now, "computer")

    async def resolve_fresh(self, ref: str | None, cap: str | None = None) -> Node:
        """resolve, but a name it doesn't know may be a rename made in Devices since the last refresh: fetch the names
        once (at most every NAME_MISS_MAX_AGE seconds) and try again."""
        try:
            return self.resolve(ref, cap)
        except HandsError as e:
            if e.code not in ("node_not_found", "browser_not_found") or self._names is None:
                raise
        await self.refresh_names(max_age=NAME_MISS_MAX_AGE)
        return self.resolve(ref, cap)

    def _match(self, ref: str, nodes: list[Node], now: float, noun: str) -> Node:
        r = name_key(ref)
        m = REF_SUFFIX.match(r)   # "name #1a2b": the name plus the start of the device id (two computers with one name)
        if m:
            hits = [n for n in nodes if m.group(1) in (name_key(n.display_name), name_key(n.name), name_key(n.label))
                    and compact_id(n.device_id).startswith(m.group(2))]
            if len(hits) == 1:
                return hits[0]
        for pred in (lambda n: r in (n.device_id.lower(), n.node_id.lower()),
                     lambda n: name_key(n.display_name) == r,
                     lambda n: name_key(n.name) == r,
                     lambda n: name_key(n.display_name).startswith(r) or name_key(n.name).startswith(r)
                     or n.node_id.lower().startswith(r)):
            hits = [n for n in nodes if pred(n)]
            if len(hits) == 1:
                return hits[0]
            if len(hits) > 1:
                hits_online = [n for n in hits if n.online(now)]
                if len(hits_online) == 1:
                    return hits_online[0]
                code = "browser_ambiguous" if noun == "browser" else "node_ambiguous"
                refs = self._refs(nodes)
                raise HandsError(code, f"'{ref}' matches several {noun}s. Nothing was run. Pass one of: "
                                 + ", ".join(refs[n.device_id] for n in hits) + ".", nodes=[refs[n.device_id] for n in hits])
        names = list(self._refs(nodes).values())
        if noun == "browser":
            raise HandsError("browser_not_found", f"No connected browser called '{ref}'. The user's browsers: "
                             + (", ".join(names) or "none") + ".", browsers=names)
        raise HandsError("node_not_found", f"No paired computer called '{ref}'.", nodes=names)

    def _resolve_browser(self, ref: str | None) -> Node:
        now = self.clock()
        browsers = [n for n in self.nodes.values() if n.is_browser()]
        kind = (ref or "").strip().lower()
        want = ""
        if kind in BROWSER_OSES:
            # "edge"/"brave"… pick that fork when one is connected, else any Chromium (they all run the extension)
            want = kind if any(kind in n.browser_kinds() for n in browsers) else (
                "chrome" if kind in CHROMIUM_OSES else kind)
            cands = [n for n in browsers if want in n.browser_kinds()]
            if not cands:
                raise self.no_browser_error(want)
        elif kind and kind not in ("browser", "default", "any"):
            return self._match(kind, browsers, now, "browser")
        else:
            cands = browsers
            if not cands:
                raise self.no_browser_error(None)
        online = [n for n in cands if n.online(now)]
        if len(online) > 1 and want != VIXI_CHROME:
            # the extension (the user's own profile and sign-ins) before the Vixi Chrome window
            fallback = (lambda n: not n.real_chrome()) if want == "chrome" else (lambda n: n.vixi_chrome_only())
            online = [n for n in online if not fallback(n)] or online
        if len(online) == 1:
            return online[0]
        if len(online) > 1:
            names = [n.public(now)["name"] for n in online]
            raise HandsError("browser_required", "Several of the user's browsers are connected (" + ", ".join(names)
                             + "); pass `browser` with one of these names (or 'chrome' / 'safari').", browsers=names)
        # none online: the most recently seen one (a tie: the newest install), so the caller reports browser_offline for it.
        # Every re-install of the extension is a new device and the replaced ones stay listed as offline.
        return max(cands, key=lambda n: (n.last_seen, n.registered_at))

    async def _await_registering_browser(self, ref: str | None, n: Node) -> Node:
        """At most BROWSER_SETTLE_S: when a browser node was seen or registered within BROWSER_RECENT_S, poll until one is
        online (re-resolving, so a newer install that registers meanwhile wins). Returns the node to use."""
        def recent(x: Node) -> bool:
            return self.clock() - max(x.last_seen, x.registered_at) < BROWSER_RECENT_S
        if not any(recent(x) for x in self.nodes.values() if x.is_browser()):
            return n
        for _ in range(int(BROWSER_SETTLE_S / 0.5)):   # counted, not clocked: a frozen test clock cannot spin forever
            await asyncio.sleep(0.5)
            try:
                cur = self._resolve_browser(ref)
            except HandsError:
                continue
            if cur.online(self.clock()):
                return cur
            n = cur
        return n

    @staticmethod
    def no_browser_error(kind: str | None) -> HandsError:
        if kind == "safari":
            msg = ('Safari is not connected to Vixi. Nothing was done. connectors(action="connect", id="safari") shows '
                   "the user a Connect button (or use Chrome: " + CHROME_HELP + "). " + CLOUD_BROWSER_HELP)
        elif kind and kind in BROWSER_OSES - CHROMIUM_OSES:
            msg = (f"{kind.title()} can't be connected to Vixi yet. Nothing was done. Supported: Chrome (and Edge, "
                   f"Brave, Arc): {CHROME_HELP}; {SAFARI_HELP}. {CLOUD_BROWSER_HELP}")
        else:
            what = "Chrome is not" if kind else "None of the user's own browsers is"
            msg = (f"{what} connected to Vixi. Nothing was done. To connect one: {CHROME_HELP}; {SAFARI_HELP}. "
                   + VIXI_CHROME_HELP + " " + CLOUD_BROWSER_HELP)
        return HandsError("no_browser", msg, options=["cloud_browser_handoff", "ask_user_to_connect"])

    @staticmethod
    def browser_offline_error(n: Node, now: float) -> HandsError:
        label = n.browser_label()
        name = n.label
        seen = iso_z(n.last_seen) if n.last_seen else "never"
        if n.vixi_chrome_only():
            return HandsError(
                "browser_offline",
                "The Vixi Chrome window isn't reachable right now: make sure the computer is awake and the Vixi AI app is "
                f"running there with \"Vixi Chrome window\" on. Nothing was done. ({name}, last seen {seen})",
                browser=n.public(now), options=["ask_user", "retry_later", "cloud_browser"])
        stale = bool(n.last_seen) and now - n.last_seen > 300
        if label == "Safari":
            how = ("make sure the Mac is awake and the Vixi AI connector is running there (`vixi-node run`) with Safari "
                   "control on (`vixi-node browser enable safari`)")
        elif stale:
            how = ("its Vixi extension is not connected, and it was last seen a while ago, so this may be an install that was "
                   "replaced by a re-install (each re-install is a new device) or a Chrome that is closed")
        else:
            how = "its Vixi extension is not connected (not an internet problem; Chrome may be closed or reconnecting)"
        todo = ("Tell the user in one line to open Chrome and press Reconnect in the Vixi extension"
                ' (connectors(action="connect", id="chrome") shows the install steps if it was removed or signed out). '
                "Do not retry in a loop and do not switch to computer_use for a web task; wait for the user, or if the task "
                "needs no sign-in use the Vixi Chrome window (browser: \"vixi-chrome\") when connected.")
        if label == "Safari":
            todo = "Tell the user in one line, and do not retry in a loop or switch to computer_use for a web task."
        return HandsError(
            "browser_offline",
            f"Your {label} isn't connected right now: {how}. Nothing was done. {todo} ({name}, last seen {seen})",
            browser=n.public(now), options=["ask_user", "retry_later", "cloud_browser"])

    @staticmethod
    def offline_error(n: Node, now: float) -> HandsError:
        name = n.label
        seen = iso_z(n.last_seen) if n.last_seen else "never"
        return HandsError(
            "node_offline",
            f"{name} is offline (last seen {seen}). Nothing was run. The user can wake that computer or open Vixi AI "
            f"on it, then you can try again. If the task does not need that computer, use the cloud workspace "
            f"(/opt/data/workspaces) instead.",
            node=n.public(now), options=["cloud_workspace", "ask_user"])

    @staticmethod
    def removed_error(label: str, *, running: bool) -> HandsError:
        name = label or "That computer"
        return HandsError(
            "device_removed",
            f"{name} was removed from the user's devices"
            + (" while this was running. It may have done part of it." if running else ". Nothing was run.")
            + " It cannot be used any more: go on without it, or ask the user to add it again.",
            options=["ask_user"])

    @staticmethod
    def dropped_error(n: Node, now: float) -> HandsError:
        # Deliberately NOT "Nothing was run": the call was already executing when the connection went away.
        name = n.label
        return HandsError(
            "node_dropped",
            f"{name} lost its connection while this was running. It may have done part or all of it, so check the "
            f"screen or file before repeating it. Options: wait for it to reconnect, or ask the user.",
            node=n.public(now), options=["verify_then_retry", "ask_user"])

    # ------------------------------------------------------------------ outbound
    async def call(self, device: str, method: str, params: dict[str, Any], timeout: float = 30.0,
                   cap: str | None = None, call_id: str | None = None,
                   session_id: str | None = None) -> Any:
        rid = f"i-{uuid.uuid4().hex[:16]}"
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        pend = self._pending[rid] = _Pending(device, fut, call_id, str(params.get("tool") or "") if call_id else "")
        t0 = time.perf_counter()
        try:
            out = await self._call(pend, rid, device, method, params, timeout, cap, session_id)
            self._time_call("local" if device in self.local_devices else "edge", method, time.perf_counter() - t0)
            return out
        except HandsError as e:
            e.held_s = self.clock() - pend.held_at if pend.held_at is not None else 0.0   # for the failure log, not the model
            raise
        finally:
            self._set_timer(pend, None)
            self._pending.pop(rid, None)

    def _time_call(self, route: str, method: str, secs: float) -> None:
        """Round trip per route (local link vs edge tunnel), a rolling window; logged for the first calls and every 25th
        (docs/perf/on-device-offload.md §9 measurements; ops: is the local link in use and fast)."""
        win = self.call_times.setdefault(route, collections.deque(maxlen=200))
        win.append(secs)
        n = self.call_counts[route] = self.call_counts.get(route, 0) + 1
        if n <= 3 or n % 25 == 0:
            srt = sorted(win)
            log.info("hands timing: %s n=%d p50=%.1fms p95=%.1fms last=%.1fms (%s)", route, n, srt[len(srt) // 2] * 1000,
                     srt[min(len(srt) - 1, int(len(srt) * 0.95))] * 1000, secs * 1000, method)

    async def _call(self, pend: _Pending, rid: str, device: str, method: str, params: dict[str, Any], timeout: float,
                    cap: str | None, session_id: str | None) -> Any:
        if not await self._safe_send({"t": "hands", "to": device,
                                      "frame": {"jsonrpc": "2.0", "id": rid, "method": method, "params": params}}):
            raise HandsError("instance_offline", "The cloud tunnel is down; try again in a moment.")
        try:
            msg = await asyncio.wait_for(pend.future, timeout)
        except asyncio.TimeoutError:
            what = "browser" if cap == CAP_BROWSER else "computer"
            raise HandsError("node_timeout", f"No answer from the {what} within {int(timeout)} s.") from None
        err = msg.get("error")
        if isinstance(err, dict):
            if err.get("code") == DEVICE_REMOVED:
                raise self.removed_error(str(err.get("message") or ""), running=True)
            if device not in self.nodes and err.get("code") in (DEVICE_OFFLINE, DEVICE_DROPPED):
                # removed between the send and the answer: never "<id> is offline (last seen never)"
                raise self.removed_error("", running=err.get("code") == DEVICE_DROPPED)
            if err.get("code") == DEVICE_OFFLINE:
                n = self.nodes[device]
                if cap == CAP_BROWSER:
                    raise self.browser_offline_error(n, self.clock())
                if session_id and cap != CAP_BROWSER:
                    self.lost.setdefault(session_id, (device, self.clock()))
                raise self.offline_error(n, self.clock())
            if err.get("code") == DEVICE_DROPPED:
                if session_id:
                    self.lost.setdefault(session_id, (device, self.clock()))
                raise self.dropped_error(self.nodes[device], self.clock())
            raise HandsError("rpc_error", f"{err.get('message', 'error')} ({err.get('code')})")
        return msg.get("result")

    async def invoke(self, ref: str | None, tool: str, args: dict[str, Any], *, cwd: str | None = None,
                     timeout_s: float = 600, env_allow: list[str] | None = None,
                     listener: StreamListener | None = None, cap: str | None = None,
                     grace_s: float = 20.0, session_id: str | None = None, holder_goal: str = "") -> dict[str, Any]:
        n = await self.resolve_fresh(ref, cap)
        now = self.clock()
        kind = (ref or "").strip().lower()
        if cap == CAP_BROWSER and kind in BROWSER_OSES and n.has_cap("browser." + VIXI_CHROME):
            args = {**args, "browser": kind}   # a node with Safari and the Vixi Chrome window: which one (hnp browser_for)
        if not n.online(now) and cap == CAP_BROWSER:
            # a browser that connected or re-registered a moment ago (a re-install, a service-worker wake) is online within
            # seconds: wait for it once instead of reporting it offline
            n = await self._await_registering_browser(ref, n)
            now = self.clock()
        if not n.online(now):
            if cap == CAP_BROWSER:
                raise self.browser_offline_error(n, now)
            if session_id:
                self.lost.setdefault(session_id, (n.device_id, now))   # keep the first loss time: the 300 s bound counts from it
            self.count_failure("node_offline", tool, device_id=n.device_id)
            raise self.offline_error(n, now)
        # A node with `computer_parallel` (docs/COMPUTER-USE-V2.md §2.4) arbitrates computer use itself: every agent has its own
        # context there, input works in the background, windows are leased per agent. The cloud names the agent (the calling session,
        # set last: the model cannot act as another chat) and no longer serialises the device. Older nodes keep the device lease.
        parallel = tool.startswith("computer.") and n.has_cap(CAP_COMPUTER_PARALLEL)
        if parallel and session_id:
            args = {**args, "agent": str(session_id)[:80]}
        leased = bool(session_id) and self.screen_tool(tool, cap) and not parallel
        if leased:
            try:
                await self.acquire_screen(n.device_id, str(session_id), holder_goal)
            except HandsError as e:
                self.count_failure(e.code, tool, device_id=n.device_id)
                raise
        try:
            return await self._invoke(n, tool, args, cwd=cwd, timeout_s=timeout_s, env_allow=env_allow, listener=listener,
                                      cap=cap, grace_s=grace_s, session_id=session_id, holder_goal=holder_goal)
        finally:
            if leased:
                self._end_screen_call(n.device_id, str(session_id))

    async def _invoke(self, n: Node, tool: str, args: dict[str, Any], *, cwd: str | None, timeout_s: float,
                      env_allow: list[str] | None, listener: StreamListener | None, cap: str | None, grace_s: float,
                      session_id: str | None, holder_goal: str) -> dict[str, Any]:
        now = self.clock()
        call_id = f"c-{uuid.uuid4().hex[:16]}"
        params: dict[str, Any] = {"call_id": call_id, "tool": tool, "args": args, "timeout_s": timeout_s}
        if cwd:
            params["cwd"] = cwd
        if env_allow:
            params["env_allow"] = env_allow
        if session_id:
            # md-contracts E: the chat (a swarm helper's ROOT chat) and the calling agent; the node hands them back with
            # an approval.request. Set here, never by the model.
            params["session_id"] = (root_session(str(session_id)) or str(session_id))[:200]
            params["agent_id"] = str(session_id)[:200]
        call = _Call(device_id=n.device_id, tool=tool, started=now, listeners=[listener] if listener else [],
                     session_id=str(session_id) if session_id else None, holder_goal=holder_goal)
        self.calls[call_id] = call
        self._changed()
        try:
            res = await self.call(n.device_id, "tool.invoke", params, timeout=float(timeout_s) + grace_s, cap=cap,
                                  call_id=call_id, session_id=session_id)
        except asyncio.CancelledError:
            await self._safe_send({"t": "hands", "to": n.device_id, "frame": {
                "jsonrpc": "2.0", "method": "tool.cancel", "params": {"call_id": call_id}}})
            raise
        except HandsError as e:
            self.count_failure(e.code, tool, device_id=n.device_id, call_id=call_id, held_s=getattr(e, "held_s", 0.0))
            raise
        finally:
            self.calls.pop(call_id, None)
            self._changed()
        if not isinstance(res, dict):
            raise HandsError("rpc_error", "malformed tool result from the node")
        if not res.get("ok"):   # the node's own refusals worth counting (busy, too_large)
            inner = res.get("result") if isinstance(res.get("result"), dict) else {}
            code = (inner.get("error") or {}).get("code") if isinstance(inner.get("error"), dict) else None
            if isinstance(code, str):
                self.count_failure(code, tool, device_id=n.device_id, call_id=call_id)
        return {"node": n.label, "node_id": n.device_id, "tool": tool, "call_id": call_id,
                "ok": bool(res.get("ok")), "truncated": bool(res.get("truncated")), "result": res.get("result")}

    def inflight(self) -> list[dict[str, Any]]:
        now = self.clock()
        return [{"call_id": cid, "node": c.device_id, "tool": c.tool, "seconds": round(now - c.started, 1),
                 "tail": {k: v[-2000:] for k, v in c.tail.items()}} for cid, c in self.calls.items()]


REF_SUFFIX = re.compile(r"^(.+?)\s*#\s*([0-9a-z]{2,32})$")
# macOS computer names carry typographic quotes ("Alex’s MacBook Pro"); the model and the person type straight ones.
_QUOTES = str.maketrans({"\u2019": "'", "\u2018": "'", "\u02bc": "'", "\u2032": "'", "\u201c": '"', "\u201d": '"'})


def name_key(name: str | None) -> str:
    """A device name as compared: NFKC, curly quotes/primes as straight ones, whitespace collapsed, casefolded."""
    s = unicodedata.normalize("NFKC", name or "").translate(_QUOTES)
    return " ".join(s.split()).casefold()


def _helper_facts(v: Any) -> dict[str, Any]:
    if not isinstance(v, dict):
        return {}
    out: dict[str, Any] = {}
    for k in ("slots", "running"):
        if isinstance(v.get(k), int) and 0 <= v[k] <= 64:
            out[k] = v[k]
    if isinstance(v.get("on_battery"), bool):
        out["on_battery"] = v["on_battery"]
    if isinstance(v.get("battery_pct"), (int, float)) and 0 <= v["battery_pct"] <= 100:
        out["battery_pct"] = int(v["battery_pct"])
    if isinstance(v.get("sandbox"), str):
        out["sandbox"] = v["sandbox"][:20]
    return out


def compact_id(device_id: str) -> str:
    return re.sub(r"[^0-9a-z]", "", device_id.lower())


def short_ids(device_ids: list[str]) -> dict[str, str]:
    """device id -> its start, short enough to say (`Alex's Mac #6f1d`) and long enough to tell these ids apart."""
    compact = {d: compact_id(d) or d.lower() for d in device_ids}
    k = 4
    while k < 32 and len({c[:k] for c in compact.values()}) < len(set(compact.values())):
        k += 1
    return {d: c[:k] for d, c in compact.items()}


def root_session(session_id: str | None) -> str | None:
    """A swarm child's ROOT chat via lane A1's lineage table (hermes_cloud.swarm.store); None when not a child / no store."""
    if not session_id:
        return None
    try:
        from .swarm import store  # type: ignore[attr-defined]
        root = store.lineage_root(session_id)
        return root if isinstance(root, str) and root else None
    except Exception:  # noqa: BLE001
        return None
