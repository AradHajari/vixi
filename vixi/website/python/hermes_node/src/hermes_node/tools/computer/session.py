"""Computer: the user's settings, the driver session, approvals, and the one entry point `invoke` (a single action or a batch)."""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import json
import re
import logging
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from hermes_node.store import write_json_private, write_private
from hermes_node.tools import ToolError
from hermes_node.tools.computer.abilities import Abilities, alias as alias_action
from hermes_node.tools.computer.actions import FG_TOOLS, Actions, needs_front
from hermes_node.tools.computer.constants import (APPROVAL_MODES, BATCH_STEP_GAP_S, BLOCKED_CODES, CALL_TIMEOUT_S, COMPOSED, CURSOR_BEFORE, CURSOR_MOTION,
                                                  DRIVER_GONE_CODES, FOCUS_MOVERS, IMAGE_FRAME_B64, INPUT_TOOLS, LIFECYCLE, LONG_TEXT_CHARS, MAX_ALLOWED_APPS,
                                                  MAX_BATCH_STEPS, MAX_STATE_ELEMENTS, MUTATING, READ_ONLY, SESSION_EXPIRES_S,
                                                  SESSION_IDLE_S, SESSION_LABEL, TARGETED, TOOLS, TYPING_TOOLS)
from hermes_node.tools.computer import hostos, xplat
from hermes_node.tools.computer.constants import ACTION_VERBS, ACTIVITY_LINGER_S
from hermes_node.tools.computer.driver import DRIVER_LINK, Driver, assert_embedded, find_driver_binary, make_driver, manifest_text, valid_bundle_id
from hermes_node.tools.computer.desktops import DesktopManager
from hermes_node.tools.computer.handoff import HANDOFF_MODES, Desk

OPEN_URLS_ON_HOST = ("opening a page or file in an app on the user's own screen raises that app's window over their work (and can switch "
                     "their Space), so nothing was opened. Next: for a web page use the user_browser tools (they open background tabs "
                     "in the user's browser), or open it on Vixi's own desktop (computer_use open_desktop, then launch_app with "
                     "desktop=<id> and urls). Launching the app without urls is fine.")
from hermes_node.tools.computer.leases import WindowLeases
from hermes_node.tools.computer.guard import OFF_SPACE_MESSAGE, check_call, check_typing_target, is_risky, mentions_secret, risk_keys
from hermes_node.tools.computer.memory import ScreenMemory
from hermes_node.tools.computer.view import (session_ended, clean, compact_state, describe, off_space, refusal_code, refused_as,
                                             slim_action_result, slim_window_state, strip_images, take_images)

# The structured facts behind the approval line, handed to the approval callable (local_api.LocalApprovals.ask) in-task.
APPROVAL_DETAIL: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar("approval_detail", default=None)
# Set by the approval callable (in the asking task) when the person chose "Always allow" on the sheet.
APPROVAL_ALWAYS: contextvars.ContextVar[bool] = contextvars.ContextVar("approval_always", default=False)

log = logging.getLogger("hermes_node.computer")


class _Phases:
    """Milliseconds spent in each phase of one action (session, resolve, approve, driver, look, verify): the node log line carries
    them so a slow click says which phase was slow. Numbers only, never any content."""

    def __init__(self) -> None:
        self.ms: dict[str, int] = {}

    @contextlib.contextmanager
    def __call__(self, name: str):
        t0 = time.monotonic()
        try:
            yield
        finally:
            self.ms[name] = self.ms.get(name, 0) + int((time.monotonic() - t0) * 1000)

    def line(self) -> str:
        if not self.ms:
            return ""
        calls, ms = DRIVER_STATS.get() or [0, 0]
        return " phases=" + ",".join(f"{k}:{v}" for k, v in self.ms.items()) + f" calls={calls} driver_ms={ms}"


PHASES: contextvars.ContextVar[_Phases] = contextvars.ContextVar("computer_phases", default=_Phases())
# Per action: [driver calls, their total ms] (a mutable list, so tasks the action spawns count into the same action). Numbers only.
DRIVER_STATS: contextvars.ContextVar[list[int] | None] = contextvars.ContextVar("computer_driver_stats", default=None)

ApprovalFn = Callable[[str, str, int], Awaitable[bool]]  # (summary, "computer", timeout_s) -> allowed


@dataclass
class Activity:
    ts: float
    tool: str
    summary: str
    outcome: str  # ok | denied | error | blocked


AGENT_IDLE_S = 30 * 60          # an agent context (its memory, driver link, cursor) is dropped after this long without a call
MAX_AGENTS_PER_DESK = {"host": 6, "vm": 4}
# Calls that put something into a window (or change it): they need the window's lease (docs/COMPUTER-USE-V2.md §2.4). Reads never lease.
LEASED = INPUT_TOOLS | {"invoke_menu", "set_window_frame", "bring_to_front", "focus_window", "kill_app"}


CHROMIUM_BUNDLES = {"com.google.chrome", "com.google.chrome.beta", "com.google.chrome.canary", "com.microsoft.edgemac",
                    "com.brave.browser", "com.vivaldi.vivaldi", "org.chromium.chromium", "company.thebrowser.browser", "com.operasoftware.opera"}
WIN_CHROMIUM_EXES = {"msedge.exe", "chrome.exe", "brave.exe", "vivaldi.exe", "opera.exe", "chromium.exe"}
FRONT_WATCH_TRIES, FRONT_WATCH_GAP_S = 3, 0.1
CHROMIUM_QUIET_FLAGS = ("--no-default-browser-check", "--no-first-run", "--hide-crash-restore-bubble", "--disable-session-crashed-bubble")
MENU_MISS = re.compile(r"path segment \d+ .* was not found under")


def refusal_message(res: Any) -> str:
    return str(((res.get("refusal") or {}).get("message") if isinstance(res, dict) else "") or "")


def _menu_norm(s: Any) -> str:
    return re.sub(r"[…\.\s]+$", "", str(s or "")).strip().lower()


def driver_stack(lw: Any) -> list[dict[str, Any]] | None:
    """The driver's list_windows as an on-screen stack, front to back, in the shape hostos.spot_visible takes. The driver's z_index:
    the largest is frontmost; None when any window has no z_index (stacking unavailable: do not guess)."""
    ws = []
    for w in (lw.get("windows") or []) if isinstance(lw, dict) else []:
        if not isinstance(w, dict) or w.get("is_on_screen") is False or w.get("on_current_space") is False:
            continue
        b = w.get("bounds") or {}
        ws.append({"window_id": w.get("window_id"), "pid": w.get("pid"), "layer": w.get("layer") or 0, "z": w.get("z_index"),
                   "x": b.get("x", 0), "y": b.get("y", 0), "w": b.get("width", 0), "h": b.get("height", 0)})
    if any(not isinstance(w["z"], int) or isinstance(w["z"], bool) for w in ws):
        return None
    return sorted(ws, key=lambda w: -w["z"])


@dataclass(eq=False)
class AgentCtx:
    """One agent (a chat session or a swarm helper) on one desk: its own screen memory, tokens, repeat guard, driver link and labelled
    cursor. Its calls run in order (`lock`); other agents run at the same time."""
    desk: Desk
    agent: str
    mem: ScreenMemory
    actions: "Actions"
    link: str = "main"
    label: str = SESSION_LABEL
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    repeats: dict = field(default_factory=dict)
    queued: int = 0
    last_used: float = 0.0
    state: "ComputerState | None" = None          # the default agent keeps its session in ComputerState (status, old callers)
    _session: str | None = None
    doing: dict | None = None                     # the step running now (or just finished): what the cursor caption says
    done_at: float = 0.0
    cursor_on: bool | None = None                 # what the driver was last told (None: not told yet: it starts shown)
    pointer: dict | None = None                   # a mouse_down waiting for its mouse_up (abilities.py): nothing is pressed until then
    opening: bool = False                         # the node's own `open` action is running: launch_app may hand a file to the app (in a hand-off)

    @property
    def session(self) -> str | None:
        return self.state.session if self.state is not None else self._session

    @session.setter
    def session(self, v: str | None) -> None:
        if self.state is not None:
            self.state.session = v
        else:
            self._session = v


WALK_MS, WALK_SLOW_MS = 3000, 8000
VM_POINTER_TOOLS = ("click", "double_click", "right_click", "drag", "scroll")
DESKTOP_ACTIONS = {"desktops", "open_desktop", "close_desktop"}
CURRENT: contextvars.ContextVar[AgentCtx | None] = contextvars.ContextVar("computer_agent", default=None)


@dataclass
class ComputerState:
    apps: list[str] = field(default_factory=list)
    approval: bool = True          # ask before state-changing calls (the Mac's master switch)
    trusted_apps: list[str] = field(default_factory=list)   # "Always allow": never asked for these (except risky actions)
    attention_at: float = 0.0      # when something last asked to use this computer while it was not ready (the app opens the missing pane)
    stopped: bool = False          # emergency stop engaged until the user re-enables
    handoff: str = "auto"          # host hand-offs (docs/COMPUTER-USE-V2.md §2.3): "auto" (only while the user is idle) or "never"
    session: str | None = None
    started: float = 0.0
    last_used: float = 0.0
    activity: list[Activity] = field(default_factory=list)


APP_SEEN_S = 40.0   # the app polls the node every 2-12 s (apps/macos PollPolicy); 40 s allows a slow poll or two
APP_FIRST_POLL_S = 15.0   # right after the node starts, no poll yet means "unknown", not "the app is not running"


class Computer(Abilities):
    def __init__(self, home: Path, driver: Driver | None = None, approval: ApprovalFn | None = None,
                 clock: Callable[[], float] = time.time, folders: Callable[[], list[str]] | None = None,
                 desktops: DesktopManager | None = None):
        self.home = home
        self.state = ComputerState()
        self._driver = driver
        self.approval = approval
        self.clock = clock
        self.host = Desk()
        self.leases = WindowLeases()
        self.desks: dict[str, Desk] = {}         # Vixi's own desktops that are up (docs/COMPUTER-USE-V2.md §2.1)
        self._vm_locks: dict[str, asyncio.Lock] = {}
        self.desktops = desktops or DesktopManager(home, folders=folders or list)
        self.desktops.on_stop = self._desk_stopped
        self.desktops.busy = lambda desk_id: any(c.lock.locked() for c in self._ctxs.values() if c.desk.id == desk_id)
        self._daemon_lock = asyncio.Lock()       # starting / stopping the driver daemon (shared by every agent on the host desk)
        self._warming: asyncio.Task[None] | None = None
        self._idle_task: asyncio.Task | None = None
        self._grants: set[str] = set()           # bundle ids the user approved this session (cleared with the session)
        self._epoch = 0                          # bumped by stop / app changes / session end: in-flight calls compare it
        self._installed: tuple[float, list[dict[str, Any]]] | None = None     # Windows/Linux: the last installed-apps listing
        self._ctxs: dict[tuple[str, str], AgentCtx] = {}
        self._links = 0
        self._default = self._new_ctx(self.host, "default")
        # When the Vixi AI app last asked this node for its status (local_api `status`; it polls every 2-12 s while it
        # runs). Only a running app opens the missing Privacy pane on `node.attention` (S13-B2), so the agent is told
        # whether that can happen instead of claiming it did.
        self.app_seen_at: float | None = None
        # ... and when an app that acts on node.attention polled (the native Mac app says so with `attention: true`; the
        # Tauri desktop app polls too but never opens anything, so its poll alone must not make the agent say it opened).
        self.opener_seen_at: float | None = None
        self.started_mono = time.monotonic()
        self.load()

    # ------------------------------------------------------------ agents (docs/COMPUTER-USE-V2.md §2.4)
    def _new_ctx(self, desk: Desk, agent: str) -> AgentCtx:
        mem = ScreenMemory(self.clock)
        default = desk is self.host and agent == "default"
        if not default:
            self._links += 1
        n = self._links
        ctx = AgentCtx(desk=desk, agent=agent, mem=mem, actions=Actions(mem, self._driver_call, desk),
                       link="main" if default else f"a{n}", label=SESSION_LABEL if default else f"{SESSION_LABEL} {n + 1}",
                       state=self.state if default else None, last_used=self.clock())
        self._ctxs[(desk.id, agent)] = ctx
        return ctx

    @property
    def ctx(self) -> AgentCtx:
        return CURRENT.get() or self._default

    @property
    def mem(self) -> ScreenMemory:
        return self.ctx.mem

    @property
    def actions(self) -> Actions:
        return self.ctx.actions

    @property
    def _repeats(self) -> dict:
        return self.ctx.repeats

    @_repeats.setter
    def _repeats(self, v: dict) -> None:
        self.ctx.repeats = v

    @property
    def _queued(self) -> int:
        return self.ctx.queued

    @_queued.setter
    def _queued(self, v: int) -> None:
        self.ctx.queued = v

    def _desk(self, desk_id: str) -> Desk:
        if desk_id in ("", "host"):
            return self.host
        desk = self.desks.get(desk_id)
        if desk is None:
            if desk_id not in self.desktops.recs:
                raise ToolError("unknown_desktop", f"there is no desktop {desk_id!r}: call computer_use desktops to list them, or open_desktop")
            desk = self.desks[desk_id] = Desk(id=desk_id, kind="vm")      # known but stopped: it starts again on the first call
        return desk

    async def _desk_stopped(self, desk_id: str) -> None:
        """A desktop stopped (closed, idle, the watchdog): its agents, leases and driver links go with it."""
        self.desks.pop(desk_id, None)
        for key, c in list(self._ctxs.items()):
            if c.desk.id == desk_id:
                self._ctxs.pop(key, None)
                c.mem.reset()
                c.session = None
                await self.leases.release_agent(c.agent)

    async def _desktop_action(self, action: str, args: dict[str, Any]) -> dict[str, Any]:
        """desktops / open_desktop / close_desktop: Vixi's own desktops (no approval: nothing of the user's is touched)."""
        if self.state.stopped:
            raise ToolError("stopped", "computer control is stopped; the user must turn it back on in the Vixi AI app")
        if action == "desktops":
            out = await self.desktops.listing()
            for d in out["desktops"]:
                d["agents"] = [c.agent for c in self._ctxs.values() if c.desk.id == d["id"] and (c.session or c is not self._default)]
            return {"result": out}
        if action == "open_desktop":
            rec = await self.desktops.open(fresh=args.get("fresh") is True)
            self._desk(rec.id)
            self._log("open_desktop", f"Vixi opened its own desktop {rec.id}", "ok")
            return {"result": {"desktop": rec.id, "state": rec.state, "how": (
                f"pass desktop=\"{rec.id}\" on every computer_use call for this desktop. It is a separate Mac with the user's apps "
                "(launch them by bundle id as usual) and the folders the user allowed Vixi under /Volumes/My Shared Files/<folder name>. "
                "Nobody is looking at it: menus, sheets, drags, canvas and the clipboard all work there. close_desktop when done.")}}
        desk_id = str(args.get("desktop") or args.get("id") or "")
        if desk_id in ("", "host"):
            raise ToolError("invalid_args", "close_desktop needs desktop=<id> of one of Vixi's own desktops")
        out = await self.desktops.close(desk_id)
        self._log("close_desktop", f"Vixi closed its desktop {desk_id}", "ok")
        return {"result": out}

    def _agent(self, desk: Desk, agent: str) -> AgentCtx:
        """The context for (desk, agent): an existing one, or a new one when the desk has room (idle ones are dropped first)."""
        self._gc_agents()
        ctx = self._ctxs.get((desk.id, agent))
        if ctx is None:
            mine = [c for c in self._ctxs.values() if c.desk is desk and c is not self._default]
            if len(mine) >= MAX_AGENTS_PER_DESK.get(desk.kind, 4):
                # full: the least recently used helper that is not mid-action makes room (its context is only remembered windows and
                # tokens, rebuilt by its next read); refused only when every helper on this desk is acting right now
                idle = sorted((c for c in mine if not c.lock.locked()), key=lambda c: c.last_used)
                if idle:
                    self._drop_ctx((desk.id, idle[0].agent))
                    mine.remove(idle[0])
            if len(mine) >= MAX_AGENTS_PER_DESK.get(desk.kind, 4):
                raise ToolError("agents_busy", f"{len(mine)} Vixi helpers are already working on this desktop (the most it takes at once). "
                                               "Nothing was sent. Wait for one to finish, or use another desktop (open_desktop).")
            ctx = self._new_ctx(desk, agent)
        ctx.last_used = self.clock()
        return ctx

    def _gc_agents(self) -> None:
        now = self.clock()
        for key, c in list(self._ctxs.items()):
            if c is not self._default and not c.lock.locked() and now - c.last_used > AGENT_IDLE_S:
                self._drop_ctx(key)

    def _drop_ctx(self, key: tuple[str, str]) -> None:
        c = self._ctxs.pop(key, None)
        if c is None:
            return
        c.mem.reset()
        d = self.host_driver if c.desk is self.host else self.desktops.driver(c.desk.id)
        closer = getattr(d, "close_link", None)
        if closer is not None and c.link != "main":
            with contextlib.suppress(RuntimeError):
                asyncio.get_running_loop().create_task(closer(c.link))
        with contextlib.suppress(RuntimeError):
            asyncio.get_running_loop().create_task(self.leases.release_agent(c.agent))

    def now(self) -> list[dict[str, Any]]:
        """What every agent is doing this moment, for the live view: one entry per agent with a step running or just finished
        (ACTIVITY_LINGER_S). Fields: desktop ("host" or a Vixi desktop id), agent, session (the cursor's label: "Vixi", "Vixi 2"),
        tool, verb ("Clicking"...), app (bundle id or None), pid, window_id, x, y (screen points of where it acts on that desktop, or
        None), since (seconds ago), busy (still running), cursor_visible (False while the spot is hidden from the person: the
        overlay cursor is hidden then, and a live view should not draw one either)."""
        t, out = self.clock(), []
        for c in self._ctxs.values():
            d = c.doing
            if not d or not (c.lock.locked() or t - c.done_at < ACTIVITY_LINGER_S):
                continue
            out.append({"desktop": c.desk.id, "agent": c.agent, "session": c.label, **{k: d.get(k) for k in
                        ("tool", "verb", "app", "pid", "window_id", "x", "y")}, "since": round(t - d["at"], 1),
                        "busy": c.lock.locked() and not d.get("ended"), "cursor_visible": c.cursor_on is not False})
        return out

    def agents(self) -> list[dict[str, Any]]:
        now = self.clock()
        return [{"desktop": c.desk.id, "agent": c.agent, "busy": c.lock.locked(), "idle_s": int(now - c.last_used), "cursor": c.label}
                for c in self._ctxs.values() if c is not self._default or c.session]

    # ------------------------------------------------------------ settings (non-secret, <home>/computer.json)
    @property
    def settings_path(self) -> Path:
        return self.home / "computer.json"

    def load(self) -> None:
        try:
            d = json.loads(self.settings_path.read_text())
        except (OSError, ValueError):
            return
        self.state.apps = [a for a in d.get("apps", []) if valid_bundle_id(a)]   # recheck on every load
        self.state.approval = bool(d.get("approval", True))
        self.state.trusted_apps = [a for a in d.get("trusted_apps", []) if valid_bundle_id(a) and a in self.state.apps]
        self.state.stopped = bool(d.get("stopped", False))
        self.state.handoff = d.get("handoff") if d.get("handoff") in HANDOFF_MODES else "auto"
        self.host.mode = self.state.handoff

    def save(self) -> None:
        write_json_private(self.settings_path, {"apps": self.state.apps, "approval": self.state.approval, "stopped": self.state.stopped,
                                                "trusted_apps": self.state.trusted_apps, "handoff": self.state.handoff})

    @property
    def driver(self) -> Driver | None:
        """The driver of the desk the current agent works on: the host's own, or the VM's (over SSH)."""
        ctx = CURRENT.get()
        if ctx is not None and ctx.desk is not self.host:
            return self.desktops.driver(ctx.desk.id)        # type: ignore[return-value]
        return self.host_driver

    @property
    def host_driver(self) -> Driver | None:
        if self._driver is None:
            b = find_driver_binary(self.home)
            if b is None:
                return None
            self._driver = make_driver(b, self.home)
        return self._driver

    def installed(self) -> bool:
        return self.host_driver is not None

    def live_driver(self) -> tuple[Driver, str] | None:
        """The running driver and its session label for read-only live-view captures (tools/screen.py), else None. Never starts
        anything and takes no lock: a frame may be captured while an action runs."""
        d = self._driver
        if d is None or self.state.stopped or not self.state.session or not d.running():
            return None
        return d, self.state.session

    def supported(self) -> bool:
        """Can this computer do screen control? macOS: always (the app installs the driver). Windows / Linux: only with the bundled
        cua-driver present and a desktop this process can reach (not a service in session 0, not a headless shell); a driver whose
        health_report failed shows up as missing permissions, not as unsupported."""
        if sys.platform == "darwin":
            return True
        return self.host_driver is not None and xplat.environment_problem() is None

    def _allowed(self) -> set[str]:
        return {a.lower() for a in self.state.apps}

    # ------------------------------------------------------------ user-controlled settings
    async def set_apps(self, apps: list[str]) -> list[str]:
        clean_apps = [a for a in dict.fromkeys(apps) if valid_bundle_id(a)]
        if len(clean_apps) > MAX_ALLOWED_APPS:
            raise ToolError("invalid_args", f"at most {MAX_ALLOWED_APPS} allowed apps")
        changed = clean_apps != self.state.apps
        self.state.apps = clean_apps
        self.state.trusted_apps = [a for a in self.state.trusted_apps if a in clean_apps]   # an app no longer allowed is no longer trusted
        self.save()
        if changed:
            # The manifest is fixed at daemon start: end the session now (invalidating anything in flight), restart on the next call.
            await self._end_session()
        return clean_apps

    async def untrust(self, bundle: str) -> list[str]:
        """Stop "Always allow" for one app (it is asked again, once per session)."""
        self.state.trusted_apps = [a for a in self.state.trusted_apps if a.lower() != bundle.lower()]
        self.save()
        return list(self.state.trusted_apps)

    def set_handoff(self, mode: str) -> str:
        """Host hand-offs: "auto" (short foreground steps only while the user is idle) or "never" (those steps are refused)."""
        if mode not in HANDOFF_MODES:
            raise ToolError("invalid_args", f"handoff must be one of {', '.join(HANDOFF_MODES)}")
        self.state.handoff = self.host.mode = mode
        self.save()
        return mode

    def set_approval(self, on: bool) -> None:
        self.state.approval = bool(on)
        self.save()

    async def emergency_stop(self) -> None:
        self.state.stopped = True      # first, with no await before it: an approved action that resumes after this sees it
        self._epoch += 1
        self.state.session = None
        self.save()
        await self._end_session()
        self._log("emergency_stop", "emergency stop", "ok")

    async def emergency_stop_driver(self) -> None:
        """Daemon shutdown: end the driver without engaging the user-visible emergency stop. Vixi's desktops stop too (clones are
        deleted): nothing of computer use outlives the node."""
        await self._end_session()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(self.desktops.shutdown(), 90)

    def resume(self) -> None:
        self.state.stopped = False
        self.save()

    # ------------------------------------------------------------ status
    def need_attention(self) -> None:
        """Computer use was wanted but this computer is not ready: the Vixi AI app reads this and opens what is missing."""
        self.state.attention_at = self.clock()

    def app_seen(self, opens: bool = False) -> None:
        """A Vixi app just polled this node (local_api `status`); `opens`: it acts on node.attention (the native Mac app)."""
        self.app_seen_at = time.monotonic()
        if opens:
            self.opener_seen_at = self.app_seen_at

    def _seen(self, at: float | None, within_s: float) -> bool | None:
        if at is not None and time.monotonic() - at <= within_s:
            return True
        if at is None and time.monotonic() - self.started_mono < APP_FIRST_POLL_S:
            return None        # the node just started: the app may not have polled yet (unknown, not "not running")
        return False

    def app_running(self, within_s: float = APP_SEEN_S) -> bool | None:
        """A Vixi app polled within `within_s` (it polls at least every 12 s while it runs). None: just started, unknown."""
        return self._seen(self.app_seen_at, within_s)

    def opener_running(self, within_s: float = APP_SEEN_S) -> bool | None:
        """The app that opens the missing Privacy pane on `need_attention` (the native Mac app) polled within `within_s`."""
        return self._seen(self.opener_seen_at, within_s)

    async def status(self, fresh: bool = True) -> dict[str, Any]:
        """`fresh=False` (the app's background poll): permissions may come from a probe up to a minute old instead of a new one."""
        hd = self.host_driver
        perms = dict(await hd.permissions(fresh=fresh) if hd else {"accessibility": False, "screen_recording": False})
        ready = bool(hd) and perms["accessibility"] and perms["screen_recording"] and bool(self.state.apps) and not self.state.stopped
        attention = None
        if self.state.attention_at:
            attention = {"at": self.state.attention_at,
                         "missing": [n for n, ok in (("accessibility", perms["accessibility"]), ("screen_recording", perms["screen_recording"])) if not ok],
                         "no_apps": not self.state.apps}
        return {"attention": attention, "installed": self.installed(), "supported": self.supported(), "permissions": perms, "apps": list(self.state.apps),
                "approval": self.state.approval, "stopped": self.state.stopped, "ready": ready,
                "trusted_apps": list(self.state.trusted_apps), "session": bool(self.state.session), "handoff": self.state.handoff,
                "agents": self.agents(), "leases": self.leases.snapshot(),
                "expires_in": max(0, int(self.state.started + SESSION_EXPIRES_S - self.clock())) if self.state.session else 0}

    async def capable(self) -> bool:
        """Advertise the `computer_use` capability to the edge only when it can actually work."""
        return bool((await self.status())["ready"])

    async def installed_apps(self) -> list[dict[str, Any]]:
        """Windows / Linux: the apps the person can allow, as the driver lists them (installed and running: Start-Menu shortcuts and Store
        apps on Windows, XDG desktop entries on Linux), with the node's app ids and whether each can never be allowed. The Vixi AI app's
        Computer page shows these (macOS scans its own /Applications instead: []). Listing works before any app is allowed (the manifest
        then admits no app); a driver started only for this is stopped again."""
        if not xplat.is_xplat() or self.state.stopped:
            return []
        if self._installed and self.clock() - self._installed[0] < INSTALLED_TTL_S:
            return list(self._installed[1])     # the Computer page asks every few seconds: list through the driver at most once a minute
        d = self.host_driver
        if d is None or xplat.environment_problem() is not None:
            return []
        async with self._daemon_lock:
            started = not d.running()
            if started:
                mp = self.home / "computer" / "manifest.yaml"
                write_private(mp, manifest_text(self.state.apps))
                await d.start(mp)
            try:
                res = await d.call("list_apps", {}, 30.0)
            finally:
                if started and not self.state.session:
                    await d.stop()
        seen: dict[str, dict[str, Any]] = {}
        for r in (res.get("apps") if isinstance(res, dict) else None) or []:
            aid = r.get("bundle_id") if isinstance(r, dict) else None
            if not isinstance(aid, str) or not aid or aid.lower() in seen:
                continue
            ok = valid_bundle_id(aid)
            if not ok and not xplat.valid_app_id(aid):
                continue                    # not an id the node can hold at all
            seen[aid.lower()] = {"id": aid, "name": str(r.get("name") or aid), "never": not ok, "running": bool(r.get("running"))}
        out = sorted(seen.values(), key=lambda a: (a["never"], a["name"].lower()))
        self._installed = (self.clock(), out)
        return list(out)

    def activity(self, limit: int = 100) -> list[dict[str, Any]]:
        return [{"ts": a.ts, "tool": a.tool, "summary": a.summary, "outcome": a.outcome} for a in self.state.activity[-limit:]]

    def _log(self, tool: str, summary: str, outcome: str) -> None:
        self.state.activity.append(Activity(self.clock(), tool, summary, outcome))
        del self.state.activity[:-500]

    # ------------------------------------------------------------ session lifecycle
    def _expired(self) -> bool:
        s, now = self.state, self.clock()
        return bool(s.session) and (now - s.started > SESSION_EXPIRES_S or now - s.last_used > SESSION_IDLE_S)

    async def _end_session(self) -> None:
        d = self.host_driver
        self._epoch += 1
        self.state.session = None
        self._grants.clear()
        for key, c in list(self._ctxs.items()):
            c.session = None
            c.mem.reset()
            if c is not self._default and not c.lock.locked():
                self._ctxs.pop(key, None)
        for c in self._ctxs.values():
            await self.leases.release_agent(c.agent)
        if d:
            d.forget_permissions()
        task, self._idle_task = self._idle_task, None
        if task is not None and task is not asyncio.current_task():
            task.cancel()
        for vd in list(self.desktops.drivers.values()):     # Vixi's desktops: their links too (the next call restarts with the new manifest)
            with contextlib.suppress(Exception):
                await vd.stop()
        if d:                           # stop is idempotent; running() can be False while a daemon is still alive (the stdio link died)
            await d.stop()

    def _start_idle_task(self) -> None:
        """Shut the driver down once the session has been idle for SESSION_IDLE_S, instead of leaving it up until the next call."""
        if self._idle_task is None or self._idle_task.done():
            self._idle_task = asyncio.ensure_future(self._idle_watch(self._epoch))

    async def _idle_watch(self, epoch: int) -> None:
        while True:
            await asyncio.sleep(max(0.05, self.state.last_used + SESSION_IDLE_S - self.clock()))
            if epoch != self._epoch or not self.state.session:
                return
            if self.clock() - self.state.last_used < SESSION_IDLE_S:
                continue
            async with self._daemon_lock:
                if epoch != self._epoch or self.clock() - self.state.last_used < SESSION_IDLE_S:
                    continue
                self._idle_task = None
                await self._end_session()
            return

    def _check_alive(self, epoch: int, *, need_session: bool = True) -> None:
        """Raise unless nothing stopped or restarted the driver since `epoch` was read. Called after every await that a stop, an
        app change or the approval wait could have overlapped, and right before every driver call."""
        if self.state.stopped or epoch != self._epoch:
            raise ToolError("stopped", "computer control was stopped or changed; the action was not run")
        d = self.driver
        if d is None or not d.running():
            raise ToolError("computer_reconnecting", RECONNECT_MESSAGE)
        if need_session and not ((self.state.session or self.ctx.desk is not self.host) and self.ctx.session):
            raise ToolError("computer_reconnecting", RECONNECT_MESSAGE)

    async def _ensure_session(self) -> None:
        """The driver daemon (one per desk, shared by every agent there) and THIS agent's own driver session on its own link."""
        if self.state.stopped:
            raise ToolError("stopped", "computer control is stopped; the user must turn it back on in the Vixi AI app")
        if not self.state.apps:
            self.need_attention()
            raise ToolError("no_apps_allowed", "no apps are allowed yet; the user adds apps in Vixi AI > Computer")
        ctx = self.ctx
        if ctx.desk is not self.host:
            await self._ensure_vm_session(ctx)
            return
        d = self.driver
        if d is None:
            raise ToolError("not_installed", "the computer-use driver is not installed on this computer")
        if self.state.session and ctx.session and d.running() and not self._expired():       # live: nothing to set up or re-check
            self.state.last_used = self.clock()
            return
        async with self._daemon_lock:
            epoch = self._epoch
            if not (self.state.session and d.running() and not self._expired()):
                await self._start_daemon(d, epoch)
                epoch = self._epoch
        if not ctx.session:
            self._check_alive(epoch, need_session=False)
            await self._start_agent_session(ctx, d)
            await self._check_stop_stopping(epoch, d)
        self.state.last_used = self.clock()
        self._start_idle_task()

    async def _start_daemon(self, d: Driver, epoch: int) -> None:
        """Permissions, the daemon with the current manifest, and the default agent's session (the daemon's liveness marker)."""
        perms = await d.permissions()
        if not perms["accessibility"] or not perms["screen_recording"]:
            self.need_attention()
            if xplat.is_xplat():
                raise ToolError("permission_missing", "screen control cannot work here yet: " + str(perms.get("hint") or "the driver cannot reach this desktop"))
            if perms.get("hint"):       # macOS: not running as the helper (driver.helper_host_problem); granting more would not help
                raise ToolError("driver_identity", str(perms["hint"]))
            missing = [n for n, ok in (("Accessibility", perms["accessibility"]), ("Screen Recording", perms["screen_recording"])) if not ok]
            raise ToolError("permission_missing", f"macOS permission needed: {', '.join(missing)} (Vixi AI > Computer > Permissions)")
        self._check_stop(epoch)
        if self._expired():
            await self._end_session()
            epoch = self._epoch
        if not d.running():
            mp = self.home / "computer" / "manifest.yaml"
            write_private(mp, manifest_text(self.state.apps))
            await d.start(mp)
            if self.state.session:      # the driver died under a live session: the new one knows none of the old tokens or windows
                for c in self._ctxs.values():
                    c.mem.reset()
                    c.session = None
            self.state.session = None
            await self._check_stop_stopping(epoch, d)
        if not self.state.session:
            self._check_alive(epoch, need_session=False)
            tok = CURRENT.set(self._default)
            link = DRIVER_LINK.set(self._default.link)
            try:
                await d.call("start_session", {"session": SESSION_LABEL}, CALL_TIMEOUT_S)
                problem = None if xplat.is_xplat() else await assert_embedded(d, SESSION_LABEL)
                if problem:
                    await d.stop()
                    log.error("computer-use driver is not embedded: %s", problem)
                    raise ToolError("driver_identity", "the computer-use driver did not start inside the Vixi AI helper, so macOS would not "
                                    "let it see windows. Restart Vixi AI; if it happens again, reinstall computer control in Vixi AI > Computer.")
                await self._start_agent_session(self._default, d, started=True)
            finally:
                CURRENT.reset(tok)
                DRIVER_LINK.reset(link)
            await self._check_stop_stopping(epoch, d)
            self.state.started = self.clock()

    async def _ensure_vm_session(self, ctx: AgentCtx) -> None:
        """One of Vixi's own desktops: the VM up (it may have been stopped while idle), its driver started with the user's manifest (the
        same allowed apps as on the host), and this agent's own session there."""
        desk_id = ctx.desk.id
        self.desktops.touch(desk_id)
        d = self.desktops.driver(desk_id)
        lock = self._vm_locks.setdefault(desk_id, asyncio.Lock())
        epoch = self._epoch
        async with lock:
            if d is None:
                await self.desktops.up(desk_id)
                d = self.desktops.driver(desk_id)
                if d is None:
                    raise ToolError("desktop_failed", f"the desktop {desk_id} did not come up")
            if not d.running():
                mp = self.home / "computer" / "manifest.yaml"
                write_private(mp, manifest_text(self.state.apps))
                await d.start(mp)
                for c in self._ctxs.values():
                    if c.desk.id == desk_id:
                        c.session = None
                        c.mem.reset()
            self._check_stop(epoch)
        if not ctx.session:
            await self._start_agent_session(ctx, d)
        self.desktops.ensure_watchdog()

    async def _start_agent_session(self, ctx: AgentCtx, d: Driver, *, started: bool = False) -> None:
        """A named driver session on the agent's own link: its own labelled cursor, its own snapshots and tokens."""
        if not started:
            await d.call("start_session", {"session": ctx.label}, CALL_TIMEOUT_S)
        try:
            await d.call("set_agent_cursor_motion", {"session": ctx.label, **CURSOR_MOTION}, 5.0)
        except Exception:  # noqa: BLE001 - an older driver without the knob just keeps its default speed
            pass
        ctx.session, ctx.cursor_on = ctx.label, None       # a new session's cursor starts shown

    def warm(self) -> None:
        """Start the driver session in the background so the first action of a run is not the cold one. Only when computer use is
        ready; never prompts, never raises."""
        if self._warming is not None and not self._warming.done():
            return
        try:
            self._warming = asyncio.get_running_loop().create_task(self._warm())
        except RuntimeError:        # no running loop: nothing to warm
            self._warming = None

    async def _warm(self) -> None:
        try:
            if not (await self.status())["ready"]:
                return
            async with self._default.lock:
                await self._ensure_session()
        except Exception:  # noqa: BLE001 - a failed warm-up only means the first action starts the session itself
            log.info("computer warm-up skipped")

    def _check_stop(self, epoch: int) -> None:
        if self.state.stopped or epoch != self._epoch:
            raise ToolError("stopped", "computer control was stopped; the action was not run")

    async def _check_stop_stopping(self, epoch: int, d: Driver) -> None:
        """A stop that landed while the daemon was starting: end it too."""
        if self.state.stopped or epoch != self._epoch:
            await d.stop()
            raise ToolError("stopped", "computer control was stopped; the action was not run")

    async def _driver_call(self, tool: str, args: dict[str, Any], timeout: float, *, _retry: bool = True) -> Any:
        """A call to the driver inside the running session. A driver that is gone (it crashed, the helper restarted, the connection
        dropped) is restarted on the next call; this one reports `reconnecting` so the agent waits and re-reads instead of giving up. A
        session the DRIVER ended on its own (its idle limit is shorter than ours) is started again and the call runs once more: the
        agent never sees it."""
        assert self.driver is not None
        stats, t0 = DRIVER_STATS.get(), time.monotonic()
        if tool == "get_window_state" and "timeout_ms" not in args:
            # driver 0.44 stops the accessibility walk after 1 s and then may return NO elements (TextEdit with a few documents and
            # rulers, a window on another Space): give it 3 s, and once 8 s when even that came back cut off and empty
            args = {**args, "timeout_ms": WALK_MS}
        try:
            res = await self.driver.call(tool, {**args, "session": self.ctx.session}, timeout)
            if tool == "get_window_state" and isinstance(res, dict) and res.get("truncation_reason") == "timeout" and \
                    len(res.get("elements") or []) <= 2 and args.get("timeout_ms") == WALK_MS:     # nothing but the window shell
                res = await self.driver.call(tool, {**args, "timeout_ms": WALK_SLOW_MS, "session": self.ctx.session}, max(timeout, 20.0))
        except ToolError as e:
            if e.code == "driver_not_running" or (e.code in DRIVER_GONE_CODES and not self.driver.running()):
                if self.ctx.desk is not self.host:       # one of Vixi's desktops lost its driver: only its agents restart, never the host
                    for c in self._ctxs.values():
                        if c.desk is self.ctx.desk:
                            c.session = None
                            c.mem.reset()
                    with contextlib.suppress(Exception):
                        await self.driver.stop()
                    raise ToolError("computer_reconnecting", RECONNECT_MESSAGE) from e
                await self._end_session()
                raise ToolError("computer_reconnecting", RECONNECT_MESSAGE) from e
            self.driver.forget_permissions()        # a refusal may mean a permission was switched off: ask again next time
            raise
        finally:
            if stats is not None:
                stats[0] += 1
                stats[1] += int((time.monotonic() - t0) * 1000)
        if _retry and session_ended(res) and tool != "start_session":
            log.info("computer session ended by the driver; starting a fresh one")
            await self._revive_session()
            return await self._driver_call(tool, args, timeout, _retry=False)
        return res

    async def _revive_session(self) -> None:
        """Start this agent's driver session again (the driver never revives an ended name by itself). Which windows belong to which app
        does not change with the session, so that stays; the element tokens were the old session's, so the next typing call reads the
        window again and a refused token is healed from what the node remembers."""
        d = self.driver
        assert d is not None
        ctx = self.ctx
        ctx.mem.focus_dirty = True
        await self._start_agent_session(ctx, d)
        if ctx is self._default:
            self.state.started = self.clock()

    # ------------------------------------------------------------ the tool
    async def invoke(self, action: str, args: dict[str, Any], *, timeout_s: float = CALL_TIMEOUT_S,
                     cancel: asyncio.Event | None = None) -> dict[str, Any]:
        """One action or a batch for one agent on one desk. `agent` (the calling chat session; swarm helpers have their own) and `desktop`
        (default "host") come from the cloud; old clouds send neither and get the default agent on the host, exactly as before."""
        args = dict(args)
        agent = clean(str(args.pop("agent", "") or "default"), 80)
        if action in DESKTOP_ACTIONS:
            return await self._desktop_action(action, args)
        desk = self._desk(str(args.pop("desktop", "") or "host"))
        ctx = self._agent(desk, agent)
        tok, link = CURRENT.set(ctx), DRIVER_LINK.set(ctx.link)
        try:
            if action == "batch":
                return await self._batch(args, timeout_s, cancel)
            return await self._one(action, args, timeout_s, cancel, look=True)
        finally:
            ctx.last_used = self.clock()
            CURRENT.reset(tok)
            DRIVER_LINK.reset(link)

    async def _batch(self, args: dict[str, Any], timeout_s: float, cancel: asyncio.Event | None) -> dict[str, Any]:
        """Several actions in one call (one model turn instead of one per click). Each step goes through `_one`, so the allowed apps,
        approvals, risk rules and Emergency Stop apply to every step exactly as if it were sent alone. It stops at the first
        problem (a failed step, or the driver refusing it) and nothing after it runs on a screen the agent has not seen. Only the
        end state comes back: the last picture and element list (a final read is the answer)."""
        steps = args.get("steps")
        if not isinstance(steps, list) or not steps or len(steps) > MAX_BATCH_STEPS or \
                not all(isinstance(x, dict) and isinstance(x.get("action"), str) and isinstance(x.get("args", {}), dict) for x in steps):
            raise ToolError("invalid_args", f"steps must be 1 to {MAX_BATCH_STEPS} items like {{\"action\": \"click\", \"args\": {{...}}}}")
        mode = args.get("approval_mode")
        auto_allow = args.get("auto_allow")
        done: list[dict[str, Any]] = []
        last: dict[str, Any] = {}
        prev = ""
        for i, st in enumerate(steps):
            act, a = st["action"], dict(st.get("args") or {})
            if act == "batch":
                raise ToolError("invalid_args", "a batch cannot contain a batch")
            if mode in APPROVAL_MODES:
                a["approval_mode"] = mode
            if isinstance(auto_allow, list):
                a["auto_allow"] = auto_allow
            # A failed step stops the batch (nothing after it runs on a screen the agent has not seen) unless on_error is "continue", on the
            # step or the batch: for drawing and cleanup steps that are independent of each other. A risky step always stops it.
            cont = st.get("on_error", args.get("on_error")) == "continue" and not self._risky_step(act, a)
            failure: dict[str, Any] | None = None
            try:
                if prev in INPUT_TOOLS and act in INPUT_TOOLS:      # only two presses in a row can be dropped by an animating button
                    await asyncio.sleep(BATCH_STEP_GAP_S)
                prev = act
                last = await self._one(act, a, timeout_s, cancel, look=(i == len(steps) - 1), step=f"{i + 1}/{len(steps)}")
            except ToolError as e:
                failure = {"code": e.code, "message": str(e)}
            else:
                res = last.get("result")
                if isinstance(res, dict) and refused_as(res, ""):
                    why = res.get("refusal") or {"code": res.get("code"), "message": res.get("reason")}
                    failure = {"code": str(why.get("code") if isinstance(why, dict) and why.get("code") else "refused"),
                               "message": clean((why.get("message") if isinstance(why, dict) else why) or "the driver refused it", 300)}
            if failure:
                done.append({"step": i, "action": act, "ok": False, "error": failure})
                if not cont:
                    break
                continue
            brief = last.get("result") if act not in READ_ONLY else None
            done.append({"step": i, "action": act, "ok": True, **({"result": brief} if isinstance(brief, dict) and len(json.dumps(brief, default=str)) < 400 else {})})
        completed = sum(1 for d in done if d["ok"])
        failed = [d["step"] for d in done if not d["ok"]]
        out: dict[str, Any] = {"result": {"steps": done, "completed": completed, "of": len(steps)}}
        if failed:
            out["result"]["failed_step"] = failed[0]
            if len(failed) > 1:
                out["result"]["failed_steps"] = failed
            out["result"]["next"] = ("the other steps ran" if len(done) == len(steps) else "the steps before it ran") + \
                "; the picture shows the screen now. Fix or redo the failed steps"
        self._log("batch", f"batch of {len(steps)} steps ({completed} done)", "ok" if completed == len(steps) else "error")
        if done and not done[-1]["ok"]:
            look = await self._look_view()      # the failed step has no picture: show where the screen stands now
            if look:
                last = {"after": strip_images(compact_state(take_images(look)[0]))[0], "images": take_images(look)[1]}
        for k in ("after", "images"):
            if last.get(k):
                out[k] = last[k]
        if completed == len(steps) and "result" in last and steps[-1]["action"] in READ_ONLY:
            out["result"]["last"] = last["result"]          # a final read (get_window_state...) is the answer the model wanted
        return out

    def _risky_step(self, tool: str, args: dict[str, Any]) -> bool:
        return is_risky(tool, args, self.mem.element(args), self.mem.bundle_of_call(tool, args))

    async def _look_view(self) -> dict[str, Any] | None:
        v = self.mem.last_view
        if not v:
            return None
        async with self.ctx.lock:
            if not self.ctx.session:
                return None
            return await self.actions.look_after("click", dict(v), {"ok": True})

    async def _one(self, tool: str, args: dict[str, Any], timeout_s: float, cancel: asyncio.Event | None, *, look: bool,
                   step: str = "") -> dict[str, Any]:
        """One action with the ledger line (`computer.click ok effect=... ms=...`: the node log says what failed and why) and the
        repeat guard (the same call that failed twice is not run a third time: the agent must choose another action)."""
        # the same call, or (for text and keys) the same kind of call at the same window / field whatever the text: a failing approach
        same = ("pid", "window_id", "element_token") if tool in TYPING_TOOLS else None
        key = (tool, json.dumps({k: v for k, v in args.items() if k not in ("approval_mode", "auto_allow") and (same is None or k in same)}, sort_keys=True, default=str))
        if tool in MUTATING and self._repeats.get(key, 0) >= 2:
            raise ToolError("repeat_failed", "this approach already failed twice. Stop repeating it: read the window (get_window_state with the "
                            "window_id of the sheet or panel you mean), then use set_value on the field's element_token and click the button "
                            "by token (or a menu item, or Return / Escape in a panel)")
        t0 = time.monotonic()
        ph = _Phases()
        PHASES.set(ph)
        DRIVER_STATS.set([0, 0])
        try:
            out = await self._run(tool, args, timeout_s, cancel, look=look)
        except ToolError as e:
            self._ledger(tool, key, args, e.code, None, t0, step)
            raise
        res = out.get("result")
        failed = isinstance(res, dict) and (refused_as(res, "") or res.get("ok") is False and bool(res.get("code")))
        code = refusal_code(res) if failed else None
        self._ledger(tool, key, args, code, res.get("effect") if isinstance(res, dict) else None, t0, step)
        return out

    def _ledger(self, tool: str, key: tuple[str, str], args: dict[str, Any], code: str | None, effect: str | None, t0: float, step: str) -> None:
        a = args      # who got the input, never what: pid / window / how many characters (traces a stray keystroke)
        where = "".join(f" {k}={a[k]}" for k in ("pid", "window_id", "element_token") if a.get(k) is not None)
        el = self.mem.element(a)
        if el and not mentions_secret(el) and (el.get("label") or el.get("title")):
            where += f" label={str(el.get('label') or el.get('title'))[:24]!r}"
        typed = a.get("text") if isinstance(a.get("text"), str) else a.get("value")
        size = f" chars={len(typed)}" if isinstance(typed, str) else ""
        log.info("computer.%s %s%s%s%s%s ms=%d%s%s", tool, "fail" if code else "ok", f" code={code}" if code else "",
                 f" effect={effect}" if effect else "", where, size, (time.monotonic() - t0) * 1000, f" batch={step}" if step else "", PHASES.get().line())
        if not code:
            self._repeats = {}
        elif code not in ("computer_reconnecting", "stopped", "denied_locally", "cancelled", "repeat_failed"):
            self._repeats = {key: self._repeats.get(key, 0) + 1}      # only a run of the SAME failing call counts

    async def _run(self, tool: str, args: dict[str, Any], timeout_s: float, cancel: asyncio.Event | None, *, look: bool) -> dict[str, Any]:
        tool, args = alias_action(tool, args)
        if tool not in TOOLS and tool not in COMPOSED:
            raise ToolError("unknown_tool", f"computer.{tool} is not available. Actions: list_apps, list_windows, get_window_state, screenshot, click, "
                                            "double_click, triple_click, right_click, middle_click, mouse_move, mouse_down, mouse_up, drag, scroll, key, hold_key, "
                                            "type_text, paste_text, set_value, wait, launch_app, quit_app, hide_app, window, open, invoke_menu, menu, "
                                            "clipboard_read, clipboard_write, record, batch")
        if tool in LIFECYCLE:
            return await self._lifecycle(tool)
        if args.pop("look", True) is False:
            look = False                  # no picture back: for steps whose result the agent does not need to see
        if tool in COMPOSED:
            return await self._compose(tool, args, timeout_s, cancel, look)
        args = self.actions.normalize_point(tool, args)
        mode = args.pop("approval_mode", None)       # the chat's mode, from the cloud: never forwarded to the driver
        mode = mode if mode in APPROVAL_MODES else None
        # What the user allowed without asking in Auto chats (docs/AUTO-MODE.md), from the cloud: ignored outside Auto, never forwarded.
        raw_allow = args.pop("auto_allow", None)
        allow = frozenset(str(k) for k in raw_allow if isinstance(k, str)) if mode == "auto" and isinstance(raw_allow, list) else frozenset()
        secrets_ok = "passwords" in allow
        include_menus = args.pop("include_menus", False) is True        # ours too: ask for the menu items, not only the titles
        wait_for = args.pop("wait_for", None)                           # ours too: {label, timeout_s} polled after the action
        summary = describe(tool, args)
        after: dict[str, Any] | None = None
        waiting = True
        ctx = self.ctx
        self._queued += 1
        lease = None
        try:
            async with ctx.lock:
                self._queued, waiting = self._queued - 1, False
                ph = PHASES.get()
                with ph("session"):
                    await self._ensure_session()
                epoch = self._epoch
                with ph("resolve"):
                    args = await self.actions.resolve_target(tool, args)
                    args = await self.actions.repoint_token(tool, args)
                    args = self.actions.target_window(tool, args)
                    if tool in TYPING_TOOLS:
                        check_typing_target(tool, args, self.mem)
                        args = await self.actions.refresh_for_typing(args, self.clock())
                        args = await self.actions.resolve_field(tool, args)
                    before = self.mem.element(args)
                    check_call(tool, args, self.mem, self._allowed(), self.clock(), secrets_ok=secrets_ok, any_space=ctx.desk.is_host)
                if tool in LEASED:
                    pid, wid = self.mem.window_of(args)
                    if pid is not None:
                        with ph("lease"):
                            lease = await self.leases.acquire(ctx.desk.id, pid, wid, ctx.agent)
                with ph("approve"):
                    summary = await self._approve(tool, args, mode, epoch, allow)
                if cancel is not None and cancel.is_set():
                    raise ToolError("cancelled", "cancelled")
                watched = self.actions.watch(args) if tool in self.actions.CHANGE_CHECKED else None
                front = await asyncio.to_thread(ctx.desk.front) if self._guards_front(tool) else (None, None)
                self._check_alive(epoch)    # no await between this and the driver call below
                self.actions.burst = None
                with ph("driver"):
                    res = await self._execute(tool, args, timeout_s)
                if front[0] is not None and isinstance(res, dict):
                    res = {**res, **await self._keep_front(front[0], self.mem.window_of(args)[0])}
                if isinstance(res, dict) and tool in INPUT_TOOLS | {"invoke_menu"} and not refused_as(res, ""):
                    # which lane the action took (bg: background, fg: foreground / hand-off): logged, so the takeover rate is
                    # measurable (docs/COMPUTER-USE-V2.md §2.2); not shown to the model (a hand-off is, as `handoff`)
                    lane = res.get("lane") or ("fg" if self.actions.burst is not None else "bg")
                    res = {k: v for k, v in res.items() if k != "lane"}
                    log.info("computer lane tool=%s lane=%s desk=%s agent=%s", tool, lane, ctx.desk.id, ctx.agent)
                if self.actions.burst is not None and ctx.desk.is_host and isinstance(res, dict):
                    res = {**res, "handoff": self.actions.burst.report()}
                    self._log(tool, f"Vixi used the screen for {self.actions.burst.took_s:.1f} s ({self.actions.burst.reason})", "ok")
                if isinstance(res, dict) and res.get("waited_seconds") is not None:
                    return {"result": res}
                if tool in FOCUS_MOVERS:
                    self.mem.focus_dirty = True
                if isinstance(wait_for, dict) and isinstance(wait_for.get("label"), str) and isinstance(res, dict):
                    target = self.actions.look_target(tool, args, res)
                    if target:
                        t = wait_for.get("timeout_s")
                        found = await self.actions.wait_for(target[0], target[1], wait_for["label"], float(t) if isinstance(t, (int, float)) else 5.0)
                        res = {**res, "wait_for": "found" if found else "not_found_in_time"}
                with ph("look"):
                    after = await self.actions.look_after(tool, args, res, yield_to=lambda: self._queued > 0) if look else None
                    typed = args.get("text") if tool == "type_text" else args.get("value") if tool == "set_value" else None
                    if after and isinstance(typed, str) and typed.strip() and isinstance(res, dict) and res.get("confirmed") is True and \
                            not any(typed.strip() in str(e.get("value") or "") for e in after.get("elements") or []):
                        # the driver confirmed the insert but the picture lacks it: a window on another Space reports its text a moment late: one calm second read,
                        # so the agent is not shown an empty field and tempted to type the text again
                        await asyncio.sleep(0.5)
                        after = await self.actions.look_after(tool, args, res, yield_to=lambda: self._queued > 0) or after
                with ph("verify"):
                    res = self.actions.verify_typed(tool, args, before, res, after)
                    if watched is not None:
                        res = self.actions.verify_changed(tool, args, res, watched, after)
                self.state.last_used = self.clock()
                self._log(tool, summary, "ok")
        except ToolError as e:
            if e.code != "denied_locally":
                self._log(tool, summary, "blocked" if e.code in BLOCKED_CODES else "error")
            raise
        finally:
            if waiting:
                self._queued -= 1
            if ctx.doing is not None and ctx.doing.get("at", 0) >= 0:
                ctx.doing["ended"], ctx.done_at = True, self.clock()
            if lease is not None:
                await self.leases.done(lease)
        return self._package(tool, res, after, include_menus)

    async def _approve(self, tool: str, args: dict[str, Any], mode: str | None, epoch: int, allow: frozenset[str] = frozenset()) -> str:
        """Who is asked: Manual and Smart chats ask once per app (then it runs for the session); Always-allowed apps and Auto chats
        are not asked for routine actions. Risky ones (quit, close, delete, send, pay, force-quit, protected apps) always ask,
        except in an Auto chat whose user allowed every key the call needs (`allow`, docs/AUTO-MODE.md). Returns the line."""
        summary, detail = self._summary_detail(tool, args)
        bundle = self.mem.bundle_of_call(tool, args)
        keys = risk_keys(tool, args, self.mem.element(args), bundle)
        risky = bool(keys)
        covered = (bool(bundle) and not risky and (bundle in self.state.trusted_apps or bundle in self._grants)) or \
            (mode == "auto" and keys <= allow)
        if tool not in MUTATING or not self.state.approval or covered:
            return summary
        if bundle and not risky:
            summary += " (then Vixi keeps going in this app until you stop it)"
            detail = {**detail, "grant": "session"}
        tok, always = APPROVAL_DETAIL.set(detail), APPROVAL_ALWAYS.set(False)
        try:
            allowed = self.approval is not None and await self.approval(summary, "computer", 60)
            chose_always = APPROVAL_ALWAYS.get()
        finally:
            APPROVAL_DETAIL.reset(tok)
            APPROVAL_ALWAYS.reset(always)
        if not allowed:
            self._log(tool, summary, "denied")
            raise ToolError("denied_locally", "the action was not approved on this computer")
        # The approval wait can overlap a stop, an app change or a session end: nothing above is trusted now.
        self._check_alive(epoch)
        check_call(tool, args, self.mem, self._allowed(), self.clock(), secrets_ok="passwords" in allow, any_space=self.ctx.desk.is_host)
        if bundle and not is_risky(tool, args, self.mem.element(args), bundle):
            self._grants.add(bundle)
            if chose_always and bundle in self.state.apps and bundle not in self.state.trusted_apps:
                self.state.trusted_apps.append(bundle)
                self.save()
                self._log(tool, f"always allow {bundle}", "ok")
        return summary

    async def _execute(self, tool: str, args: dict[str, Any], timeout_s: float) -> Any:
        """Run one checked call on the driver, with the node's help: pixel -> element, long text as a value, stale tokens healed."""
        mem, acts = self.mem, self.actions
        if tool == "wait":
            try:
                secs = min(max(float(args.get("seconds", 1)), 0.0), 10.0)
            except (TypeError, ValueError):
                secs = 1.0
            await asyncio.sleep(secs)
            return {"waited_seconds": secs}
        if tool == "bring_to_front" and acts.on_host:
            raise ToolError("not_on_host", "bring_to_front is not used on the user's own Mac: it would take their screen (and maybe their "
                            "Space). Vixi works there in the background: just act on the window. A step that truly needs the app in front "
                            "takes a short hand-off by itself; for whole tasks like that, open_desktop.")
        await self._cursor_for(tool, args)
        if not acts.in_sheet(tool, args):
            await acts.ensure_front(tool, args)
        if tool == "set_value" and acts.is_web(args):
            return await acts.web_fill(args)
        if acts.in_sheet(tool, args):
            return await acts.act_in_sheet(tool, args)
        composed = {"focus_window": acts.focus_window, "paste_text": acts.paste_text, "stroke": acts.canvas.stroke, "menu": acts.menus.list,
                    "read_pixels": acts.canvas.read_pixels, "compare_to_reference": acts.canvas.compare_to_reference,
                    "read_text": acts.read_text, "verify": acts.verify}.get(tool)
        if composed:
            return await composed(args)
        if (routed := await acts.unresolved_route(tool, args)) is not None:
            return routed
        call_args = dict(args)
        if tool == "clipboard_read":
            call_args = {"include_text": True, **call_args}
        if tool == "clipboard_write":
            if set(call_args) - {"text", "file_path"} or not (isinstance(call_args.get("text"), str) or call_args.get("file_path")):
                raise ToolError("invalid_args", "clipboard_write takes `text`, or `file_path` of a file in a folder the user allowed")
            if call_args.get("file_path"):
                if self.resolve_path is None:
                    raise ToolError("no_workspaces", "no folder is allowed for Vixi on this computer yet: the user adds one in Vixi AI > Settings")
                call_args["file_path"] = self.resolve_path(str(call_args["file_path"]))
        if tool == "move_cursor" and call_args.get("pid") is not None and call_args.get("window_id") is not None and "target" not in call_args:
            pid, wid = call_args.pop("pid"), call_args.pop("window_id")
            call_args["target"] = {"kind": "window", "pid": pid, "window_id": wid}
            if call_args.get("delivery_mode") == "foreground" and self.ctx.desk is self.host:
                async with acts.fg("hover", pid, wid):          # the real pointer: only inside the hand-off
                    return await self._driver_call(tool, call_args, min(timeout_s, 30.0))
        if tool in ("click", "double_click", "right_click") and (call_args.get("modifier") or (call_args.get("count") or 0) >= 3) \
                and call_args.get("window_id") is not None and "delivery_mode" not in call_args:
            if (clicked := await self._pixel_click(tool, call_args)) is not None:
                return clicked
        if tool == "launch_app" and self.ctx.desk is not self.host and str(call_args.get("bundle_id") or "").lower() in CHROMIUM_BUNDLES:
            # Vixi's own desktop: a Chromium browser starts without the default-browser bar, first-run pages or a "restore pages?"
            # bubble (they shift or cover the page a step was planned on). Never on the user's Mac: their browser stays as they set it.
            extra = [a for a in (call_args.get("additional_arguments") or []) if isinstance(a, str)]
            call_args["additional_arguments"] = extra + [f for f in CHROMIUM_QUIET_FLAGS if f not in extra]
        front_before: tuple[int | None, str | None] = (None, None)
        if tool == "launch_app" and self.ctx.desk is self.host and sys.platform != "darwin":
            # Windows / Linux: a started app takes the front (GNOME focuses new windows; macOS launches here never do). Remember
            # what the user had in front to give it back right after.
            front_before = await asyncio.to_thread(hostos.frontmost)
        if tool == "launch_app" and self.ctx.desk is self.host and call_args.get("urls") and self.ctx.opening:
            # the node's own `open` (abilities.py): the file or link goes to the app inside a hand-off (idle user, same Space, setting, front
            # given back), never in the background
            async with acts.fg("open", None, None):
                res = await self._driver_call(tool, call_args, min(timeout_s, 60.0))
            return {**res, "lane": "fg"} if isinstance(res, dict) else res
        if tool == "launch_app" and self.ctx.desk is self.host and call_args.get("urls"):
            # The user's own desktop: an app handed a page or file raises a window for it, however it is asked (`open -g` too):
            # Chrome brought its window forward and macOS switched the user to Chrome's Space (2026-11-08, measured). Nothing is
            # sent; pages go through the browser extension (background tabs) or Vixi's own desktop.
            raise ToolError("needs_own_desktop", OPEN_URLS_ON_HOST)
        if tool == "list_windows":  # windows only carry a pid: learn which app each pid is first
            mem.remember_pids(await self._driver_call("list_apps", {}, 30.0))
        if (via_point := acts.element_at_point(tool, call_args)):
            call_args = via_point
        if (as_value := acts.replaces_field(tool, call_args) or acts.long_text_as_value(tool, call_args)):
            tool, call_args = as_value
        elif tool == "type_text" and isinstance(call_args.get("text"), str) and len(call_args["text"]) > LONG_TEXT_CHARS:
            return await acts.paste_text(call_args)       # typing it would take a minute: the clipboard does it in one step
        if tool == "invoke_menu" and call_args.get("window_id") is None and call_args.get("pid") is not None:
            call_args, done = await acts.windowless_menu(call_args)
            if done is not None:
                return done
        if self.ctx.desk is not self.host and tool in VM_POINTER_TOOLS and "delivery_mode" not in call_args and \
                call_args.get("window_id") is not None and call_args.get("element_token") is None and \
                any(isinstance(call_args.get(k), (int, float)) for k in ("x", "from_x")):
            # Vixi's own desktop: nobody is looking, so a pointer gesture at a pixel goes as the real mouse (what canvases and web pages
            # take), one burst at a time per desktop so two helpers never fight over its single pointer. Keys, text and element
            # actions keep the driver's own delivery: foreground type_text inserts nothing in apps without a text field.
            async with acts.fg(f"vm:{tool}", call_args.get("pid"), call_args.get("window_id")):
                # foreground input goes to whatever is in front: raise the target first (another helper may have left its app there)
                await self._driver_call("bring_to_front", {"pid": call_args.get("pid"), "window_id": call_args["window_id"]}, 8.0)
                res = await self._driver_call(tool, {**call_args, "delivery_mode": "foreground"}, min(timeout_s, 120.0))
        elif self._raises_window(tool, call_args):
            # Windows: Chromium (Edge, Chrome) answers an accessibility value write by activating its window, so this step takes the
            # user's foreground like any step in front: it goes through the hand-off gate (idle user, setting), which gives it back
            async with acts.fg(f"{tool}:raises_window", call_args.get("pid"), call_args.get("window_id")):
                res = await self._driver_call(tool, call_args, min(timeout_s, 120.0))
        else:
            res = await self._driver_call(tool, call_args, min(timeout_s, 120.0))
        if not isinstance(res, dict):
            return res
        if via_point and not res.get("refusal"):
            res = {**res, "via": "element_at_point"}
        if tool == "launch_app":
            # The launch result already names the app's pid and windows: the agent can act without listing first.
            res = await acts.settle_launch(res, str(call_args["bundle_id"]))
            if front_before[0] and res.get("pid") and front_before[0] != res.get("pid"):
                res = {**res, **await self._give_front_back(front_before[0], res["pid"])}
            if res.get("pid") is not None:      # only the verified pid is remembered
                mem.remember_pids(res)
                mem.remember_targets(mem.tag_windows(res))
                mem.note_windows(res)
        if tool == "invoke_menu" and isinstance(call_args.get("path"), list) and (refused_as(res, "menu_path_unavailable") or
                                                                                  MENU_MISS.search(refusal_message(res))):
            res = await self._fix_menu_path(call_args, res)
            if isinstance(res, dict) and isinstance(res.get("resolved_path"), list):
                call_args["path"] = res["resolved_path"]        # every retry below (in front, ...) sends the real item
        if tool in TARGETED and refused_as(res, "window_id_not_found"):
            res = await acts.recover_window(tool, call_args, res)
        if tool == "launch_app" and refused_as(res, ""):
            res = {**res, "hint": "call list_apps (it lists installed apps too) for the exact bundle_id; the app may still be starting: "
                                  "wait 2 seconds and retry once. If launch_app returned a note, follow it"}
        if tool in ("type_text", "press_key", "hotkey") and res.get("code") == "same_pid_keyboard_ambiguity":
            again = await acts.exact_keys(tool, call_args)
            res = again if isinstance(again, dict) and not refused_as(again, "") else await acts.type_into_focused(tool, call_args, res)
        if tool in ("click", "double_click", "right_click") and call_args.get("element_token") and "-25205" in json.dumps(res.get("refusal") or res):
            again = await acts.click_centre(tool, call_args)
            if isinstance(again, dict) and not refused_as(again, ""):
                res = {**again, "via": "centre_click"}
        if call_args.get("element_token") and refused_as(res, "stale_element_token"):
            res = await acts.heal(tool, call_args, res)
        if tool == "type_text" and not call_args.get("element_token") and (res.get("refusal") or {}).get("driver_code") == "no_focused_text_input":
            res = await acts.type_as_keys(call_args, res)        # a keypad (Calculator, a game): the characters as key presses, background
        if needs_front(res) and (tool in FG_TOOLS or tool == "invoke_menu") and not (tool in ("press_key", "hotkey") and
                                                                                   (res.get("refusal") or {}).get("driver_code") == "window_not_key"):
            res = await acts.retry_in_front(tool, call_args, res)
        if tool in ("press_key", "hotkey") and (res.get("refusal") or {}).get("driver_code") == "window_not_key":
            res = await acts.key_to_frontmost(tool, call_args, res)
        if tool in ("set_value", "type_text") and call_args.get("element_token") and \
                (res.get("refusal") or {}).get("driver_code") == "element_outside_target_window":
            res = await acts.inline_edit(tool, call_args, res)
        if tool == "get_window_state" and off_space(res):
            res = await acts.reread_unresolved(call_args, res)
        elif tool == "get_window_state" and res.get("on_current_space") is False and res.get("elements") and not acts.on_host:
            res = {**res, "off_space": True, "note": OFF_SPACE_MESSAGE}       # readable, but input is refused until focus_window brings it here
        if tool == "list_apps":
            mem.remember_pids(res)
        elif tool == "list_windows":
            res = mem.tag_windows(res)
            mem.note_windows(res)
            if call_args.get("all") is not True:
                res = acts.present_windows(res)
        mem.remember(tool, res)
        if tool == "get_window_state" and args.get("pid") is not None:
            mem.last_view = {"pid": args["pid"], **({"window_id": args["window_id"]} if args.get("window_id") is not None else {})}
        return res

    async def _fix_menu_path(self, call_args: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
        """invoke_menu says a path segment was not found: resolve it against the menu's real items (one fits: run it; none or several: the
        refusal lists the real labels, no more blind guessing)."""
        msg = refusal_message(res)
        m = re.search(r"segment (\d+)", msg)
        bad = int(m.group(1)) if m else len(call_args["path"]) - 1
        path = [str(x) for x in call_args["path"]]
        # cua-driver 0.44 names the real items in its refusal: "Save" is "Save…" there. One item that matches apart from a trailing
        # ellipsis and case is the one meant: run it without reading the menu again
        items = re.findall(r'"([^"]+)"', msg.split("Items there:", 1)[1]) if "Items there:" in msg else []
        if 0 <= bad < len(path) and items:
            hit = [i for i in items if _menu_norm(i) == _menu_norm(path[bad])]
            if len(hit) == 1:
                fixed = path[:bad] + hit + path[bad + 1:]
                again = await self._driver_call("invoke_menu", {**call_args, "path": fixed}, 15.0)
                if isinstance(again, dict) and not MENU_MISS.search(refusal_message(again)):
                    return {**again, "resolved_path": fixed}     # done, or refused for another reason (in front): retried with `fixed`
        try:
            fixed = await self.actions.menus.resolve(call_args.get("pid"), call_args.get("window_id"), path, min(max(bad, 0), len(path) - 1))
            # one fixed segment can leave later ones loose too ("edit" > "select all"): resolve each in turn against its real menu
            k = bad + 1
            while fixed and isinstance(fixed[0], str) and k < len(path):
                nxt = await self.actions.menus.resolve(call_args.get("pid"), call_args.get("window_id"), fixed, k)
                if not (nxt and isinstance(nxt[0], str)):
                    fixed, bad = nxt, k
                    break
                fixed, k = nxt, k + 1
        except ToolError:
            return res
        if fixed and isinstance(fixed[0], str):
            again = await self._driver_call("invoke_menu", {**call_args, "path": fixed}, 15.0)
            return {**again, "resolved_path": fixed} if isinstance(again, dict) else again
        return {**res, "available": [f["label"] for f in fixed], "hint": f"'{path[bad]}' is not an item of {' > '.join(path[:bad]) or 'the menu bar'}: use one of `available`"}

    def _spot(self, args: dict[str, Any]) -> tuple[float, float] | None:
        """Where on the desk's screen (points) this step acts: the element's centre, else the picture pixel converted through the
        window's last picture, else None."""
        fr = self.mem.frame_of(args)
        if fr:
            f = fr[2]
            try:
                return float(f["x"]) + float(f["w"]) / 2, float(f["y"]) + float(f["h"]) / 2
            except (KeyError, TypeError, ValueError):
                return None
        g = self.mem.geoms.get(str(args.get("window_id"))) or self.mem.geom
        x, y = args.get("x", args.get("from_x")), args.get("y", args.get("from_y"))
        if g and str(g.get("window_id")) == str(args.get("window_id")) and isinstance(x, (int, float)) and isinstance(y, (int, float)):
            sc = float(g.get("scale") or 1) or 1.0
            return float(g["x"]) + x / sc, float(g["y"]) + y / sc
        return None

    async def _give_front_back(self, user_pid: int, app_pid: Any) -> dict[str, Any]:
        """The app Vixi just started took the front of the user's desktop: hand it back to the window the user had in front. Only
        when the started app IS in front (if the user already moved on by themselves, nothing is touched). The new window may take
        moment to map and take focus (a browser only after its first page loaded), so this watches for up to 5 seconds."""
        for _ in range(25):
            front = (await asyncio.to_thread(hostos.frontmost))[0]
            if front == app_pid:
                ok = await asyncio.to_thread(hostos.activate_pid, user_pid)
                log.info("computer: launch took the front; given back to pid %s ok=%s", user_pid, ok)
                return {"front_given_back": bool(ok)}
            if front not in (None, user_pid):
                log.info("computer: launch: front moved to pid %s (not the launched %s): left alone", front, app_pid)
                return {}
            await asyncio.sleep(0.2)
        return {}

    def _guards_front(self, tool: str) -> bool:
        """Windows has no background-only input route for every app: an input step on the user's PC may raise the target's window."""
        return sys.platform == "win32" and self.ctx.desk is self.host and tool in INPUT_TOOLS | {"invoke_menu"}

    def _raises_window(self, tool: str, call_args: dict[str, Any]) -> bool:
        if tool != "set_value" or sys.platform != "win32" or self.ctx.desk is not self.host:
            return False
        return str(self.mem.pid_bundle.get(str(call_args.get("pid"))) or "").lower() in WIN_CHROMIUM_EXES

    async def _keep_front(self, user_pid: int, app_pid: Any) -> dict[str, Any]:
        """The step raised the app it acted on over the window the user had in front: give that window the front back. Only when
        the acted-on app is the one in front now; if the user went to another window meanwhile, nothing is touched. Watches briefly,
        because the app may activate its window just after the call returned."""
        desk = self.host
        for i in range(FRONT_WATCH_TRIES):
            if i:
                await asyncio.sleep(FRONT_WATCH_GAP_S)
            front = (await asyncio.to_thread(desk.front))[0]
            if front is None or front == user_pid:
                continue
            if app_pid is None or str(front) != str(app_pid):
                return {}
            ok = await asyncio.to_thread(desk.activate, user_pid)
            log.info("computer: step raised pid %s over the user's front; given back to pid %s ok=%s", app_pid, user_pid, ok)
            return {"front_given_back": bool(ok)}
        return {}

    async def _visible(self, pid: Any, wid: Any, spot: tuple[float, float] | None) -> bool | None:
        """Can the person see this window at this spot? On the user's Mac: the real window stack from macOS (the driver only lists
        Vixi's allowed apps, so it cannot see the user's own windows in front). On a Vixi desktop: the driver's list (z order) is all
        there is. None: unknown."""
        if self.ctx.desk is self.host:
            ws = await asyncio.to_thread(self.host.windows)
        else:
            try:
                lw = await self._driver_call("list_windows", {}, 5.0)
            except Exception:  # noqa: BLE001
                return None
            ws = driver_stack(lw)
        if ws is None:
            return None
        return hostos.spot_visible(ws, wid, pid, *(spot or (None, None)))

    async def _cursor_for(self, tool: str, args: dict[str, Any]) -> None:
        """The agent cursor and its caption, before the step: note what this agent is doing (now()), show the cursor only where the
        person can see the window it acts on (never floating over their own unrelated windows, another app, or another Space), and
        glide it to the element for steps that never move the pointer by themselves (typing, keys, menus). Best effort: never blocks."""
        ctx, pid, wid = self.ctx, args.get("pid"), args.get("window_id")
        spot = self._spot(args)
        ctx.doing = {"tool": tool, "verb": ACTION_VERBS.get(tool), "app": self.mem.bundle_of_call(tool, args), "pid": pid,
                     "window_id": wid, "x": spot[0] if spot else None, "y": spot[1] if spot else None, "at": self.clock()}
        if tool not in ACTION_VERBS or wid is None or not ctx.session:
            return
        try:
            seen = await self._visible(pid, wid, spot)
            if seen is not None and seen != ctx.cursor_on:
                await self._driver_call("set_agent_cursor_enabled", {"session": ctx.session, "enabled": seen}, 5.0)
                ctx.cursor_on = seen
            if seen is False or tool not in CURSOR_BEFORE or not spot:
                return
            g = self.mem.geoms.get(str(wid)) or self.mem.geom
            if not g or str(g.get("window_id")) != str(wid):
                return
            sc = float(g.get("scale") or 1) or 1.0          # a window target takes the window's picture pixels, not screen points
            await self._driver_call("move_cursor", {"x": (spot[0] - float(g["x"])) * sc, "y": (spot[1] - float(g["y"])) * sc,
                                                    "target": {"kind": "window", "pid": pid, "window_id": wid}}, 5.0)
        except Exception:  # noqa: BLE001
            log.debug("computer: cursor update failed", exc_info=True)

    def _package(self, tool: str, res: Any, after: dict[str, Any] | None, include_menus: bool) -> dict[str, Any]:
        """The answer the agent gets: the (slimmed) result, the fresh element list, and the pictures that fit one device frame."""
        res = self.mem.filter_listing(tool, res, self._allowed())
        if tool == "get_window_state" and isinstance(res, dict) and "elements" in res:
            res = slim_window_state(res, MAX_STATE_ELEMENTS, include_menus)
        res, images = take_images(res)
        out: dict[str, Any] = {"result": slim_action_result(strip_images(res)[0])}
        if after:
            state, more = take_images(after)
            out["after"] = strip_images(compact_state(state))[0]
            images += more
        kept, total = [], 0
        for img in images:       # one device frame is at most 1 MiB at the edge: keep what fits, newest last
            if total + len(img["data"]) <= IMAGE_FRAME_B64:
                kept.append(img)
                total += len(img["data"])
        if kept:
            out["images"] = kept
        return out

    async def _lifecycle(self, tool: str) -> dict[str, Any]:
        async with self.ctx.lock:
            ctx = self.ctx
            if tool == "start_session":
                await self._ensure_session()
                await self._revive_session()          # a fresh driver session, not a no-op: the model calls it when the old one ended
                return {"session": ctx.session, "expires_in": SESSION_EXPIRES_S}
            if ctx is not self._default:              # a helper ends only its own session (its cursor and tokens), never the others'
                if ctx.session and self.driver is not None and self.driver.running():
                    with contextlib.suppress(Exception):
                        await self.driver.call("end_session", {"session": ctx.session}, 10.0)
                ctx.session = None
                ctx.mem.reset()
                await self.leases.release_agent(ctx.agent)
                return {"session": None}
            await self._end_session()
            return {"session": None}

    # ------------------------------------------------------------ what the approver sees
    def _summary_detail(self, tool: str, args: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        """The approval line plus the same facts as separate fields (`app`, `bundle_id`, `role`, `label`, `text_length`,
        `text_preview`) for the Mac sheet. Both come from the same values, so the sheet can check they agree."""
        t = self.mem.target(args)
        target = None
        if t:
            target = f"{t[1]} ({t[0]})" if t[1] and t[1] != t[0] else t[0]
        elif any(k in args for k in ("pid", "window_id")):
            target = "unverified (not in the last app/window list)"
        elif isinstance(args.get("bundle_id"), str):
            target = args["bundle_id"]
        el = self.mem.element(args)
        elem = None
        if el:
            role = clean(el.get("role") or "element", 40)
            label = el.get("label") or el.get("title")
            elem = f"{role}" + (f', the page calls it “{clean(label, 60)}”' if label else "")
        line = describe(tool, args, target, elem)
        detail: dict[str, Any] = {}
        if t:
            detail["bundle_id"] = t[0]
            detail["app"] = t[1] or t[0]
        elif isinstance(args.get("bundle_id"), str):
            detail["bundle_id"] = clean(args["bundle_id"], 120)
            tail = detail["bundle_id"].rsplit(".", 1)[-1]          # com.apple.calculator -> Calculator, for the sheet's title and button
            detail["app"] = (tail[:1].upper() + tail[1:]) if tail else detail["bundle_id"]
        if el:
            detail["role"] = clean(el.get("role") or "element", 40)
            if el.get("label") or el.get("title"):
                detail["label"] = clean(el.get("label") or el.get("title"), 60)
        for k in ("text", "value"):
            v = args.get(k)
            if isinstance(v, str):
                detail["text_length"] = len(v)
                prev = clean(v, 200)
                if prev in line:
                    detail["text_preview"] = prev
                break
        return line, detail


INSTALLED_TTL_S = 60.0

RECONNECT_MESSAGE = ("The computer connection was restarted. Nothing was run. Wait a few seconds, call list_windows and get_window_state "
                     "to see where the screen stands, then continue the task; do not tell the user it failed.")
