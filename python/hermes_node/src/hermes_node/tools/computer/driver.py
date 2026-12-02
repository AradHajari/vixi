"""The cua-driver: capability manifest, allowed-app rules, the daemon process and macOS permission checks.

The node never talks to the screen itself. It runs a private cua-driver daemon (own socket, `--permission-mode bounded`)
with a capability manifest it writes from the user's allowed-apps list, and forwards tool calls to it over ONE long-lived
`cua-driver mcp` stdio session (mcp_stdio.py). A bundled driver without `mcp` falls back to a `cua-driver call` process per call.
HERMES_NODE_CUA_TRANSPORT=cli|mcp (default mcp) picks the transport, so a field problem can be reverted without a code change.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import json
import logging
import os
import re
import signal
import sys
import time
from pathlib import Path
from typing import Any, Protocol

from hermes_node.osutil import pid_alive
from hermes_node.tools import ToolError
from hermes_node.tools.computer.mcp_stdio import McpError, McpStdio
from hermes_node.tools.computer import xplat
from hermes_node.tools.computer.constants import (BUNDLE_ID, DEFAULT_EXPIRES, DEFAULT_IDLE, DRIVER_NAME, HOST_BUNDLE_ID, PERMISSION_TTL_S,
                                                  MANIFEST_TOOLS)

# Apps the user can never allow, whatever the Auto-mode settings: Vixi's own app, node and driver. Operating them would let the
# agent change its own permissions or press its own Stop (docs/AUTO-MODE.md, hard floor). Compared lowercase.
NEVER_ALLOW_HARD = {"com.trycua.driver", "dev.tavix.mac"}
# Anything owned by our own node, app or driver.
NEVER_ALLOW_PREFIXES = ("dev.tavix.", "com.tavix.", "dev.hermes.", "com.hermes.", "com.trycua.", "app.tavix.")
# Protected apps: they can grant more, reach saved secrets, or open any other app. The user may add them to the allowed apps;
# every action in them then asks, unless an Auto chat has "Use protected apps" allowed (key `protected_apps`).
PROTECTED_APPS = {
    "com.apple.systempreferences", "com.apple.securityagent", "com.apple.keychainaccess", "com.apple.passwords",
    "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "com.mitchellh.ghostty", "net.kovidgoyal.kitty",
    "com.github.wez.wezterm", "co.zeit.hyper", "org.alacritty",
    "com.apple.scripteditor2", "com.apple.shortcuts", "com.apple.shortcuts.events", "com.apple.automator",
    "com.apple.finder", "com.apple.dt.xcode", "com.apple.activitymonitor", "com.apple.console",
    "com.apple.screensharing", "com.apple.remotedesktop", "com.apple.loginwindow", "com.apple.appstore",
    "com.apple.coreservices.uiagent", "com.apple.universalaccessauthwarn", "com.apple.systemuiserver",
    "com.apple.accessibility.universalaccessd", "com.1password.1password", "com.agilebits.onepassword7",
    "com.bitwarden.desktop", "com.lastpass.lastpass", "com.apple.dock", "com.apple.notificationcenterui",
}


def is_protected(bundle: Any) -> bool:
    """Protected on any platform (the Windows / Linux lists are in xplat.py; every list applies everywhere)."""
    return isinstance(bundle, str) and (bundle.lower() in PROTECTED_APPS or xplat.protected_xplat(bundle))


log = logging.getLogger("hermes_node.computer")
# Which stdio link a call goes over (docs/COMPUTER-USE-V2.md §2.4): the driver keeps snapshots, tokens and sessions per transport, so every
# agent context has its own link to the same daemon. "main" is the default agent's (and the only one before multi-agent).
DRIVER_LINK: contextvars.ContextVar[str] = contextvars.ContextVar("computer_driver_link", default="main")
MCP_CONNECT_S = 8.0
START_BACKOFF_S = 2.0          # DirectDriver: a failed start is not retried before this, doubling per failure ...
START_BACKOFF_MAX_S = 60.0     # ... up to this
PING_S = 2.0


class Driver(Protocol):
    async def call(self, tool: str, args: dict[str, Any], timeout: float) -> dict[str, Any]: ...
    async def start(self, manifest_path: Path) -> None: ...
    async def stop(self) -> None: ...
    def running(self) -> bool: ...
    async def permissions(self, fresh: bool = False) -> dict[str, Any]: ...
    def forget_permissions(self) -> None: ...



def valid_bundle_id(b: Any, platform: str | None = None) -> bool:
    """A well-formed app id for this platform (macOS bundle id; Windows exe name or AUMID; Linux desktop-file id) that is on no
    never-allow list. Vixi's own ids are refused everywhere; the Windows/Linux floors (xplat.py: password managers, keyrings, UAC,
    polkit, security tools) apply off macOS, where the Mac keeps password managers protected (allowable, always asking)."""
    p = platform or xplat.current()
    if p == "darwin":
        if not (isinstance(b, str) and BUNDLE_ID.fullmatch(b) and "." in b and any(c.isalpha() for c in b)):
            return False
    elif not xplat.valid_app_id(b, p):
        return False
    low = b.lower()
    return low not in NEVER_ALLOW_HARD and not low.startswith(NEVER_ALLOW_PREFIXES) and not (p != "darwin" and xplat.never_allowed_xplat(low))


def manifest_text(apps: list[str], *, expires: str = DEFAULT_EXPIRES, idle: str = DEFAULT_IDLE, platform: str | None = None) -> str:
    """The cua-driver capability manifest (bounded mode, narrow-only, deny by default). No YAML library needed."""
    lines = [
        "# Written by vixi-node from the allowed-apps list in the Vixi AI app. Do not edit: it is rewritten on change.",
        "version: 3",
        f"expires_after: {expires}",
        f"idle_timeout: {idle}",
        "",
        "allow:",
        "  tools:",
        *[f"    - {t}" for t in MANIFEST_TOOLS],
        # Windows / Linux: the driver's health report is the permission answer (read-only; macOS asks TCC instead)
        *(["    - health_report"] if xplat.is_xplat(platform) else []),
        "",
        "resources:",
    ]
    p = platform or xplat.current()
    good = [a for a in dict.fromkeys(apps) if valid_bundle_id(a, p)]
    if good:
        lines.append("  apps:")
        entries: list[tuple[str, str]] = []
        for a in good:
            entries.append(("bundle_id", a))
            # Windows attests a desktop app by its executable path: name the exe too, where this computer has it (an entry each).
            for path in (xplat.resolve_exe(a) if p == "win32" and a.lower().endswith(".exe") else []):
                entries.append(("executable", path))
            # Linux 0.44 bounded mode launches only a named program (never a desktop id): the allowed app's Exec= program
            exe = xplat.desktop_exec(a) if p == "linux" else None
            if exe:
                entries.append(("executable", exe))
        for key, val in dict.fromkeys(entries):
            lines += [f"    - {key}: {json.dumps(val)}", "      launch: true", "      windows: all", "      terminate: driver_launched"]
    else:
        lines.append("  apps: []")
    # display: true lets the driver answer list_apps / list_windows for the whole desktop; _filter_listing then keeps
    # only allowed apps, and _guard refuses every other call that does not name an allowed window.
    lines += ["", "  desktop:", "    display: true", ""]
    return "\n".join(lines)


def find_driver_binary(home: Path | None = None) -> Path | None:
    """Where the app installed cua-driver; override with HERMES_NODE_CUA_DRIVER."""
    if xplat.is_xplat():
        return next((c for c in xplat.driver_candidates(home) if c.is_file() and os.access(c, os.X_OK)), None)
    cands: list[Path] = []
    if os.environ.get("HERMES_NODE_CUA_DRIVER"):
        cands.append(Path(os.environ["HERMES_NODE_CUA_DRIVER"]).expanduser())
    if home:
        cands += [home / "computer" / "cua-driver" / DRIVER_NAME, home / "computer" / "cua-driver" / "cua-driver"]
    cands.append(Path.home() / "Library/Application Support/Tavix/computer/cua-driver/cua-driver")
    for c in cands:
        if c.is_file() and os.access(c, os.X_OK):
            return c
    return None



def _driver_env() -> dict[str, str]:
    """The driver normally disclaims the app that started it and becomes its own macOS identity, which then needs its own
    Accessibility and Screen Recording grants: a second row in the Privacy lists that the person has to find and switch on
    separately. Embedded mode keeps it a child of the helper app: one identity, one row, one grant. On macOS this is not optional
    (there is no switch to turn it off): every process this module starts from the driver binary gets it."""
    env = dict(os.environ)
    if sys.platform == "darwin":
        env["CUA_DRIVER_EMBEDDED"] = "1"
        env["CUA_DRIVER_HOST_BUNDLE_ID"] = HOST_BUNDLE_ID
        env.update({"CUA_DRIVER_RS_TELEMETRY_ENABLED": "0", "CUA_DRIVER_RS_UPDATE_CHECK": "0"})    # as xplat.driver_env
    return env


def responsible_path(pid: int | None = None) -> str | None:
    """The program macOS holds responsible for `pid` (this process by default): the one TCC asks about. None when unknown."""
    if sys.platform != "darwin":
        return None
    try:
        import ctypes
        lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
        f = lib.responsibility_get_pid_responsible_for_pid
        f.restype, f.argtypes = ctypes.c_int, [ctypes.c_int]
        rpid = f(os.getpid() if pid is None else pid)
        buf = ctypes.create_string_buffer(4096)
        return buf.value.decode("utf-8", "replace") if rpid > 0 and lib.proc_pidpath(rpid, buf, 4096) > 0 else None
    except (OSError, AttributeError):
        return None


def helper_host_problem(path: str | None = None) -> str | None:
    """The release node (the frozen vixi-node of the Vixi AI app) starts the driver only while macOS holds "Vixi AI Computer Use"
    responsible for it, so Accessibility / Screen Recording are asked for and listed once, under that name. Run any other way
    (a child of Vixi AI itself, a terminal) the driver would be judged as another app: a second entry and a second prompt.
    Development nodes (not frozen) are not checked. Returns the problem, or None."""
    if sys.platform != "darwin" or not getattr(sys, "frozen", False):
        return None
    path = path or responsible_path()
    if path is None:
        return None     # cannot tell (no such call on this macOS): the embedded check after start still applies
    p = Path(path)
    if p.name == "VixiHelper" and p.parent.name == "MacOS":
        try:
            import plistlib
            if plistlib.loads((p.parent.parent / "Info.plist").read_bytes()).get("CFBundleIdentifier") == HOST_BUNDLE_ID:
                return None
        except (OSError, ValueError):
            pass
    return (f"computer control runs only inside the Vixi AI Computer Use helper, but macOS attributes this process to {path}. "
            "Quit and reopen Vixi AI so it restarts the helper.")


def _alive(pid: int) -> bool:
    return pid_alive(pid)      # never os.kill(pid, 0) directly: on Windows that terminates the process


class CliDriver:
    """Runs `cua-driver serve --socket S --permission-mode bounded ...` (the daemon) and `cua-driver call --socket S tool json`
    (one process per call: the fallback transport, and the base of LocalDriver)."""

    def __init__(self, binary: Path, sock: Path):
        self.binary, self.sock = binary, sock
        self._proc: asyncio.subprocess.Process | None = None
        self._perms: tuple[float, dict[str, Any]] | None = None       # (monotonic time, a result with both permissions granted)

    def _daemon_running(self) -> bool:
        return self._proc is not None and self._proc.returncode is None

    def running(self) -> bool:
        return self._daemon_running()

    async def start(self, manifest_path: Path) -> None:
        if self._daemon_running():
            return
        problem = helper_host_problem()
        if problem:
            raise ToolError("driver_identity", problem)
        self.sock.parent.mkdir(parents=True, exist_ok=True)
        await self._kill_stale()
        if self.sock.exists():
            self.sock.unlink()
        self._proc = await asyncio.create_subprocess_exec(
            str(self.binary), "serve", *(["--embedded", "--host-bundle-id", HOST_BUNDLE_ID] if sys.platform == "darwin" else []),
            "--socket", str(self.sock), "--permission-mode", "bounded",
            "--capability-manifest", str(manifest_path), "--approve-capability-manifest", "--no-permissions-gate",
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
            start_new_session=True, env=_driver_env(),
        )
        for _ in range(100):
            if self.sock.exists():
                return
            if self._proc.returncode is not None:
                raise ToolError("driver_failed", "the computer-use driver exited while starting")
            await asyncio.sleep(0.1)
        raise ToolError("driver_failed", "the computer-use driver did not start")

    async def _kill_stale(self) -> None:
        """The daemon runs in its own session so it outlives this process: after every node restart the old one kept running
        (nine of them piled up), and a call could reach one of those instead of ours. End any daemon on OUR socket first."""
        try:
            p = await asyncio.create_subprocess_exec("pgrep", "-f", f"(serve|mcp|call)( .*)? --socket {self.sock}( |$)", stdout=asyncio.subprocess.PIPE,
                                                     stderr=asyncio.subprocess.DEVNULL)
            out, _ = await asyncio.wait_for(p.communicate(), 5.0)
        except (OSError, asyncio.TimeoutError):
            return
        pids = [int(x) for x in out.decode().split() if x.isdigit() and int(x) != os.getpid()]
        for sig in (signal.SIGTERM, getattr(signal, "SIGKILL", signal.SIGTERM)):  # no SIGKILL on Windows
            alive = []
            for pid in pids:
                try:
                    os.kill(pid, sig)
                    alive.append(pid)
                except (ProcessLookupError, PermissionError):
                    pass
            if not alive:
                return
            await asyncio.sleep(0.5)
            pids = [pid for pid in alive if _alive(pid)]

    async def stop(self) -> None:
        try:
            if self._daemon_running():
                await self._run(["revoke", "--all"], 5.0)
        except ToolError:
            pass
        p, self._proc = self._proc, None
        if p and p.returncode is None:
            p.terminate()
            try:
                await asyncio.wait_for(p.wait(), 3.0)
            except asyncio.TimeoutError:
                p.kill()
        await self._kill_stale()
        if self.sock.exists():
            self.sock.unlink()

    async def _run(self, argv: list[str], timeout: float, *, daemon: bool = True) -> str:
        """Run a driver subcommand. Commands that talk to the daemon get `--socket` for OUR private daemon, and only
        while it is running: `cua-driver call` could otherwise auto-start a default, unbounded daemon. Fail closed."""
        sock_args: list[str] = []
        if daemon:
            if not self._daemon_running() or not self.sock.exists():
                raise ToolError("driver_not_running", "the computer-use driver is not running; nothing was sent")
            sock_args = ["--socket", str(self.sock)]
        p = await asyncio.create_subprocess_exec(
            str(self.binary), *argv, *sock_args,
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=_driver_env(),
        )
        try:
            out, err = await asyncio.wait_for(p.communicate(), timeout)
        except asyncio.TimeoutError:
            p.kill()
            raise ToolError("timeout", "the computer-use driver did not answer in time")
        self.last_error = err.decode("utf-8", "replace")
        return out.decode("utf-8", "replace")

    async def call(self, tool: str, args: dict[str, Any], timeout: float) -> dict[str, Any]:
        out = await self._run(["call", tool, json.dumps(args)], timeout)
        try:
            return json.loads(out)
        except ValueError:
            # A tool the driver turned down answers in plain text, not JSON. That is a refusal with a reason the agent can read, not a
            # broken driver: the session and everything the node knows stay as they are.
            text = " ".join((out.strip() or getattr(self, "last_error", "").strip() or "no answer").split())[:400]
            return {"refusal": {"code": "driver_error", "message": text}}

    def forget_permissions(self) -> None:
        self._perms = None

    async def permissions(self, fresh: bool = False) -> dict[str, Any]:
        """Both permissions as macOS says now. Asking costs a new process, so a granted answer is trusted for PERMISSION_TTL_S on a
        live session; `fresh=True` (the app's Computer page) always asks, and a missing permission is never remembered, so a person who
        just switched one on sees it at once."""
        if not fresh and self._perms and time.monotonic() - self._perms[0] < PERMISSION_TTL_S:
            return dict(self._perms[1])
        got = await self._ask_permissions(TCC_FRESH_TTL_S if fresh else TCC_IDLE_TTL_S)
        self._perms = (time.monotonic(), got) if got.get("accessibility") and got.get("screen_recording") else None
        return got

    async def _ask_permissions(self, max_age: float = 0.0) -> dict[str, Any]:
        problem = helper_host_problem()
        if problem:     # never "granted" for an identity the driver must not run under (the app then asks for the helper's)
            return {"accessibility": False, "screen_recording": False, "hint": problem}
        here = await _tcc_fresh(max_age or TCC_FRESH_TTL_S)
        if here is not None:
            return here
        if sys.platform == "darwin":        # never ask the CLI: it would judge itself as a separate (path) identity
            return {"accessibility": False, "screen_recording": False}
        try:
            out = await self._run(["permissions", "status", "--json"], 10.0, daemon=False)
            d = json.loads(out)
            return {"accessibility": bool(d.get("accessibility")), "screen_recording": bool(d.get("screen_recording"))}
        except (ToolError, ValueError):
            return {"accessibility": False, "screen_recording": False}


def _trace(tool: str, args: dict[str, Any], res: Any) -> None:
    """Diagnostics only: HERMES_NODE_CUA_TRACE=<file> appends one line per driver call (tool, args, a short answer; pictures dropped)."""
    path = os.environ.get("HERMES_NODE_CUA_TRACE")
    if not path:
        return
    def short(o: Any) -> Any:
        if isinstance(o, dict):
            return {k: ("<big>" if isinstance(v, str) and len(v) > 300 else short(v)) for k, v in o.items()}
        if isinstance(o, list):
            return [short(x) for x in o[:60]]
        return o
    if tool == "get_window_state" and isinstance(res, dict):
        res = {"elements": [e for e in res.get("elements") or [] if isinstance(e, dict) and isinstance(e.get("frame"), dict) and e["frame"].get("y", 0) > 40
                            and ("Menu" in str(e.get("role")) or e.get("sheet") or "PopUp" in str(e.get("role")))]}
    try:
        with open(path, "a") as f:
            f.write(json.dumps({"t": time.time(), "tool": tool, "args": short(args), "res": short(res)}, default=str)[:6000] + "\n")
    except OSError:
        pass


class LocalDriver(CliDriver):
    """The default driver: the private daemon plus one `cua-driver mcp` stdio session (see mcp_stdio.py). `mode` is "mcp", or "cli"
    when the bundled driver has no `mcp` (then every call is a `cua-driver call` process, as before). A tool the driver turned down is
    an answer; a lost connection is `driver_failed` with `running()` False, which `Computer` turns into `computer_reconnecting`."""

    def __init__(self, binary: Path, sock: Path):
        super().__init__(binary, sock)
        self.mode = "mcp"
        self._mcp: McpStdio | None = None
        self._links: dict[str, McpStdio] = {}       # the other agents' links to the same daemon (opened on first use)
        self._link_lock = asyncio.Lock()
        self._full: bool | None = None      # does this driver take get_window_state full_output? (learned on the first read)

    def running(self) -> bool:
        return self._daemon_running() and (self.mode == "cli" or (self._mcp is not None and self._mcp.alive))

    def _argv(self) -> list[str]:
        return [str(self.binary), "mcp", *(["--embedded", "--host-bundle-id", HOST_BUNDLE_ID] if sys.platform == "darwin" else []),
                "--socket", str(self.sock)]

    async def _link(self, name: str) -> McpStdio:
        """An agent's own stdio link (one `cua-driver mcp` process, a few MB): opened on its first call, closed with the agent."""
        m = self._links.get(name)
        if m is not None and m.alive:
            return m
        async with self._link_lock:
            m = self._links.get(name)
            if m is not None and m.alive:
                return m
            m = McpStdio(self._argv(), _driver_env())
            try:
                await m.start(MCP_CONNECT_S)
            except (McpError, OSError, asyncio.TimeoutError) as e:
                raise ToolError("driver_failed", f"could not open a driver link for this helper ({getattr(e, 'code', type(e).__name__)})") from e
            self._links[name] = m
            log.info("computer driver: link %s open (%d links)", name, len(self._links) + 1)
            return m

    async def close_link(self, name: str) -> None:
        m = self._links.pop(name, None)
        if m is not None:
            await m.close()

    async def start(self, manifest_path: Path) -> None:
        if self.running():
            return
        if self._daemon_running():      # the stdio link is gone but the daemon (with the OLD manifest and session) lives: replace both
            await self.stop()
        await self._close_mcp()
        await super().start(manifest_path)
        self.mode = "cli" if os.environ.get("HERMES_NODE_CUA_TRANSPORT", "mcp").lower() == "cli" else "mcp"
        if self.mode == "cli":
            return
        m = McpStdio(self._argv(), _driver_env())
        try:
            await m.start(MCP_CONNECT_S)
        except (McpError, OSError, asyncio.TimeoutError) as e:
            log.info("computer driver: stdio unavailable (%s), using per-call mode", getattr(e, "code", type(e).__name__))
            self.mode = "cli"
            return
        self._mcp = m
        log.info("computer driver: mcp session start")

    async def _close_mcp(self) -> None:
        m, self._mcp = self._mcp, None
        links, self._links = list(self._links.values()), {}
        for x in ([m] if m is not None else []) + links:
            await x.close()

    async def stop(self) -> None:
        await self._close_mcp()
        await super().stop()

    async def call(self, tool: str, args: dict[str, Any], timeout: float) -> dict[str, Any]:
        if self.mode == "cli":
            return await super().call(tool, args, timeout)
        m = self._mcp
        if not self._daemon_running() or m is None or not m.alive:
            raise ToolError("driver_not_running", "the computer-use driver is not running; nothing was sent")
        name = DRIVER_LINK.get()
        if name == "main":
            return await _mcp_call(self, m, tool, args, timeout)
        link = await self._link(name)
        try:
            return await _mcp_call(_LinkOwner(self, link), link, tool, args, timeout)
        except ToolError:
            if not link.alive:          # only this helper's link broke: drop it (the next call opens a fresh one), never the daemon
                self._links.pop(name, None)
            raise


class _LinkOwner:
    """`_mcp_call`'s owner for a helper's link: shares what the driver learned (`_full`), but a broken link stops only itself."""

    def __init__(self, drv: "LocalDriver", link: McpStdio):
        self._drv, self._mcp = drv, link

    @property
    def _full(self) -> bool | None:
        return self._drv._full

    @_full.setter
    def _full(self, v: bool | None) -> None:
        self._drv._full = v

    async def stop(self) -> None:
        await self._mcp.close()


async def _mcp_call(owner: Any, m: McpStdio, tool: str, args: dict[str, Any], timeout: float) -> dict[str, Any]:
    """One tool call over a held stdio session (LocalDriver on macOS, DirectDriver on Windows/Linux). `owner` keeps `_full`, `_mcp`
    and `stop()`."""
    # cua-driver 0.38 answers a window read with a Markdown tree only; the structured `elements` list (what this node works from) is opt-in
    # with full_output. 0.21 has no such argument and refuses it: that is learned once and the argument is left out from then on.
    ask_full = tool == "get_window_state" and owner._full is not False
    try:
        res = await m.call_tool(tool, {**args, "full_output": True} if ask_full else args, timeout)
        if ask_full:
            refusal = res.get("refusal") if isinstance(res, dict) else None
            if isinstance(refusal, dict) and "full_output" in str(refusal.get("message")):
                owner._full = False
                res = await m.call_tool(tool, args, timeout)
            else:
                owner._full = True
        _trace(tool, args, res)
        return res
    except McpError as e:
        if e.code == "timeout":
            if await m.ping(PING_S):
                raise ToolError("timeout", "the computer-use driver did not answer in time") from e
            if owner._mcp is m:
                await owner.stop()      # hung or spinning: restart instead of staying at 100% CPU
            raise ToolError("driver_failed", "the computer-use driver stopped answering") from e
        if e.code == "rpc_error":      # one bad call, the link is fine: an answer (with its reason), not a restart
            return {"refusal": {"code": "driver_error", "message": str(e)[:400]}}
        if owner._mcp is m:             # a concurrent call may already have restarted us: never stop the fresh session
            await owner.stop()          # the daemon must not outlive its stdio link: the next start gets a fresh daemon and manifest
        raise ToolError("driver_failed", f"the computer-use driver connection failed ({e.code})") from e


# Input tools whose `delivery_mode` the Windows/Linux driver takes; "background" (its default) refuses with background_unavailable
# where the toolkit drops focus-free input (X11 keys without uinput, GTK buttons, Chromium, VCL). The call was approved for an
# allowed app's window, so the node retries it ONCE in "foreground" (the driver activates that window, delivers, restores).
DELIVERY_TOOLS = {"click", "double_click", "right_click", "drag", "scroll", "press_key", "hotkey", "type_text"}


def _background_refused(res: Any) -> bool:
    r = res.get("refusal") if isinstance(res, dict) else None
    return isinstance(r, dict) and r.get("driver_code") == "background_unavailable" or \
        isinstance(res, dict) and res.get("code") == "background_unavailable"


class DirectDriver:
    """Windows and Linux, the user's desktop and Vixi's own: the driver daemon (`cua-driver serve --socket S`) plus one `cua-driver mcp
    --socket S` stdio link per agent (its own session: its own labelled cursor, snapshots and tokens), as on macOS (LocalDriver). The
    daemon is bounded by the node's capability manifest through the environment (xplat.driver_env). When the daemon cannot start (an
    older driver, a platform without its socket), the host falls back to ONE bare `cua-driver mcp` process that every agent shares.

    Arguments and answers are translated at this edge so the rest of the node keeps its macOS contract: cmd -> ctrl, launch_app
    {bundle_id} -> aumid / launch_path / name, list_apps ids -> the node's app ids (xplat.canonical_apps). A step the background route
    refuses (`background_unavailable`) is returned as it is: the session decides (actions.retry_in_front through the hand-off gate on
    the user's desktop, straight to the foreground on Vixi's own). It is never pushed to the foreground here, behind the user's back.

    Vixi's own desktop on Linux / Windows passes `env` (its display, D-Bus session, HOME), `wrap` (e.g. `dbus-run-session --`) and
    `spawn` (Windows: start the daemon on the hidden desktop); `fallback=False` there (no daemon, no desktop)."""

    def __init__(self, binary: Path, platform: str | None = None, *, sock: Path | None = None, env: dict[str, str] | None = None,
                 wrap: list[str] | None = None, spawn: Any = None, fallback: bool = True, name: str = "host"):
        self.binary, self.platform = binary, platform or xplat.current()
        self.sock, self.env_extra, self.wrap, self.spawn, self.fallback, self.name = sock, env or {}, wrap or [], spawn, fallback, name
        self.mode = "mcp"
        self._mcp: McpStdio | None = None
        self._links: dict[str, McpStdio] = {}
        self._link_lock = asyncio.Lock()
        self._daemon: Any = None              # asyncio Process (or the backend's handle with .returncode / .terminate / .kill / .wait)
        self._full: bool | None = None
        self._allowed: set[str] = set()
        self._launch: dict[str, str] = {}
        self._health: tuple[float, dict[str, Any]] | None = None
        self._env: dict[str, str] = {}
        self._failed: tuple[float, ToolError, bytes, int] | None = None     # (retry not before, the error, manifest bytes, failures)
        self.version = ""

    def _daemon_alive(self) -> bool:
        return self._daemon is not None and self._daemon.returncode is None

    def running(self) -> bool:
        return self._mcp is not None and self._mcp.alive and (self._daemon is None or self._daemon_alive())

    def _link_argv(self) -> list[str]:
        return [str(self.binary), "mcp", *(["--socket", str(self.sock)] if self._daemon is not None else [])]

    async def _start_daemon(self) -> bool:
        """The daemon on our socket; False when it cannot run here (the caller falls back or fails)."""
        if self.sock is None:
            return False
        self.sock.parent.mkdir(parents=True, exist_ok=True)
        if os.name != "nt":
            with contextlib.suppress(OSError):
                self.sock.unlink()
        self._kill_orphan()
        argv = [*self.wrap, str(self.binary), "serve", "--socket", str(self.sock)]
        try:
            if self.spawn is not None:
                self._daemon = await self.spawn(argv, self._env)
            else:
                logf = open(self._daemon_log(), "ab")        # what the daemon says when it refuses to start (shown in the error)
                try:
                    self._daemon = await asyncio.create_subprocess_exec(
                        *argv, stdin=asyncio.subprocess.DEVNULL, stdout=logf, stderr=logf, env=self._env,
                        # on Vixi's own desktop apps start in its home (a save dialog opens there), never the node's directory
                        cwd=self.env_extra.get("HOME") or None,
                        **({"creationflags": 0x08000000 | 0x00000200} if os.name == "nt" else {"start_new_session": True}))
                finally:
                    logf.close()
            with contextlib.suppress(OSError):
                self._pidfile().write_text(str(self._daemon.pid))
        except OSError as e:
            log.info("computer driver %s: daemon did not start (%s)", self.name, e)
            self._daemon = None
            return False
        for _ in range(100):                       # the socket appears a moment after start
            if os.name == "nt" or self.sock.exists():
                m = McpStdio(self._link_argv(), self._env, windowless=self.platform == "win32")
                try:
                    await m.start(MCP_CONNECT_S)
                    self._mcp = m
                    return True
                except (McpError, OSError, asyncio.TimeoutError):
                    await m.close()
            if not self._daemon_alive():
                break
            await asyncio.sleep(0.1)
        await self._kill_daemon()
        return False

    def _pidfile(self) -> Path:
        assert self.sock is not None
        return self.sock.with_name(self.sock.name + ".pid")

    def _kill_orphan(self) -> None:
        """A daemon an earlier node left running (the node crashed or was killed: the daemon runs in its own session and outlives
        it). Stopped only when it is verifiably ours: a cua-driver `serve` on this very socket."""
        try:
            pid = int(self._pidfile().read_text().strip())
        except (OSError, ValueError, AssertionError):
            return
        if os.name == "nt":
            return                      # Windows: handled with the PC work (docs/handoffs/cu-windows-pc.md), not here
        try:
            argv = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0") if Path("/proc").is_dir() else []
        except OSError:
            argv = []
        ours = bool(argv) and any(a.endswith(b"cua-driver") for a in argv) and b"serve" in argv and str(self.sock).encode() in argv
        if ours and pid_alive(pid):
            log.info("computer driver %s: stopping the daemon an earlier node left running (pid %d)", self.name, pid)
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(pid, signal.SIGTERM)
        with contextlib.suppress(OSError):
            self._pidfile().unlink()

    def _daemon_log(self) -> Path:
        assert self.sock is not None
        p = self.sock.parent / "cua-daemon.log"
        try:
            if p.stat().st_size > 256_000:
                p.unlink()
        except OSError:
            pass
        return p

    def _daemon_said(self) -> str:
        """The daemon's last words (e.g. "Error: application resources repeat an identity"), for the error the agent sees."""
        try:
            lines = [ln.strip() for ln in self._daemon_log().read_text(errors="replace").splitlines() if ln.strip()]
        except (OSError, AssertionError):
            return ""
        return lines[-1][:200] if lines else ""

    async def _kill_daemon(self) -> None:
        p, self._daemon = self._daemon, None
        if p is None:
            return
        with contextlib.suppress(ProcessLookupError, OSError):
            if p.returncode is None:
                if os.name != "nt" and getattr(p, "pid", None):
                    with contextlib.suppress(ProcessLookupError, PermissionError):
                        os.killpg(p.pid, signal.SIGTERM)       # the daemon and whatever it runs in (dbus-run-session)
                else:
                    p.terminate()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(p.wait(), 3.0)
        if p.returncode is None:
            with contextlib.suppress(ProcessLookupError, OSError):
                p.kill()

    async def start(self, manifest_path: Path) -> None:
        """Start (or keep) the driver. A start that failed is not retried for a growing cool-down (2 s doubling up to 60 s; the same
        error is answered meanwhile): every driver start connects to the desktop's accessibility bus, and a driver that dies at once,
        restarted on every call, makes the user's desktop shell handle a storm of clients coming and going. GNOME Shell 46 crashed
        on exactly that (atk-bridge, 2026-11-09). A changed manifest (the user allowed or removed an app) may try again at once."""
        if self.running():
            return
        try:
            stamp = manifest_path.read_bytes()
        except OSError:
            stamp = b""
        fail = self._failed
        if fail is not None and fail[2] == stamp and time.monotonic() < fail[0]:
            raise fail[1]
        try:
            await self._start(manifest_path)
        except ToolError as e:
            n = (fail[3] + 1) if fail is not None and fail[2] == stamp else 1
            self._failed = (time.monotonic() + min(START_BACKOFF_MAX_S, START_BACKOFF_S * 2 ** (n - 1)), e, stamp, n)
            raise
        self._failed = None

    async def _start(self, manifest_path: Path) -> None:
        await self.stop()
        try:
            self._allowed = {x.lower() for x in re.findall(r'bundle_id: "([^"]*)"', manifest_path.read_text())}
        except OSError:
            self._allowed = set()
        # Vixi's own desktop passes its whole environment (its display, D-Bus, HOME; none of the user's Wayland session)
        self._env = xplat.driver_env(manifest_path, self.platform, base=self.env_extra or None)
        gap = await asyncio.to_thread(self._desktop_gap)
        if gap:
            raise ToolError("permission_missing", f"screen control cannot work here yet: {gap}")
        if not await self._start_daemon():
            said = self._daemon_said()
            # a daemon that refused its configuration ("Error: ...", e.g. the manifest) is not cured by a bare stdio driver with the
            # same configuration; an older driver without `serve` ("error: unrecognized subcommand") is
            if not self.fallback or (said.startswith("Error:") and "unrecognized" not in said):
                raise ToolError("driver_failed", "the computer-use driver did not start on this desktop" + (f" ({said})" if said else ""))
            m = McpStdio([str(self.binary), "mcp"], self._env, windowless=self.platform == "win32")
            try:
                await m.start(MCP_CONNECT_S)
            except (McpError, OSError, asyncio.TimeoutError) as e:
                raise ToolError("driver_failed", f"the computer-use driver did not start ({getattr(e, 'code', type(e).__name__)})") from e
            self._mcp = m
        h = await self._ask_health()
        if h.get("version") and not xplat.version_ok(h["version"]):
            await self.stop()
            raise ToolError("driver_failed", f"cua-driver {h['version']} is older than the pinned {xplat.PINNED_TEXT}; reinstall Vixi AI")
        if h and not (h["accessibility"] and h["screen_recording"]):
            await self.stop()
            raise ToolError("permission_missing", "screen control cannot work here yet: " + (h.get("hint") or "the driver cannot read or "
                            "capture windows on this desktop"))
        log.info("computer driver %s: %s (%s, driver %s)", self.name, "daemon + links" if self._daemon is not None else "single stdio",
                 self.platform, h.get("version") or "?")

    async def _link(self, name: str) -> McpStdio:
        """An agent's own stdio link to the daemon (its own driver session). Without a daemon every agent shares the one process."""
        if self._daemon is None:
            assert self._mcp is not None
            return self._mcp
        m = self._links.get(name)
        if m is not None and m.alive:
            return m
        async with self._link_lock:
            m = self._links.get(name)
            if m is not None and m.alive:
                return m
            m = McpStdio(self._link_argv(), self._env, windowless=self.platform == "win32")
            try:
                await m.start(MCP_CONNECT_S)
            except (McpError, OSError, asyncio.TimeoutError) as e:
                raise ToolError("driver_failed", f"could not open a driver link for this helper ({getattr(e, 'code', type(e).__name__)})") from e
            self._links[name] = m
            return m

    async def close_link(self, name: str) -> None:
        m = self._links.pop(name, None)
        if m is not None:
            await m.close()

    async def stop(self) -> None:
        m, self._mcp = self._mcp, None
        links, self._links = list(self._links.values()), {}
        for x in ([m] if m is not None else []) + links:
            await x.close()
        await self._kill_daemon()

    async def call(self, tool: str, args: dict[str, Any], timeout: float) -> dict[str, Any]:
        m = self._mcp
        if m is None or not self.running():
            raise ToolError("driver_not_running", "the computer-use driver is not running; nothing was sent")
        name = DRIVER_LINK.get()
        if name != "main" and self._daemon is not None:
            m = await self._link(name)
            owner: Any = _LinkOwner(self, m)        # type: ignore[arg-type]
        else:
            owner = self
        out = xplat.translate_args(tool, args, self._launch, self.platform)
        try:
            res = await _mcp_call(owner, m, tool, out, timeout)
        except ToolError:
            if owner is not self and not m.alive:
                self._links.pop(name, None)
            raise
        if tool in ("list_apps", "list_windows"):
            res = self._own(res, "apps" if tool == "list_apps" else "windows")
        if tool == "list_apps":
            res, launch = xplat.canonical_apps(res, self._allowed, self.platform)
            self._launch.update(launch)
        elif tool == "launch_app" and isinstance(args.get("bundle_id"), str):
            if self.platform == "linux" and self._manifest_refused(res) and args["bundle_id"].lower() in self._allowed:
                res = await self._launch_as_desktop(m, args["bundle_id"], args.get("urls") or [], res, timeout)
            res = await self._settle_launch(m, args["bundle_id"], res, timeout)
        return res

    def _own(self, res: Any, key: str) -> Any:
        """Linux: the driver scans every process of this user, so the user's desktop and each of Vixi's own see each other's apps.
        Keep only this desktop's: on the user's desktop no process of a Vixi desktop (VIXI_DESK set), on a Vixi desktop only its own."""
        if self.platform != "linux" or not isinstance(res, dict) or not isinstance(res.get(key), list):
            return res
        from hermes_node.tools.computer import linuxos
        mine = self.env_extra.get("VIXI_DESK")
        def keep(r: Any) -> bool:
            pid = r.get("pid") if isinstance(r, dict) else None
            if not pid:
                return True                     # an installed, not running entry
            d = linuxos.desk_of(pid)
            return d == mine if mine else d is None
        return {**res, key: [r for r in res[key] if keep(r)]}

    @staticmethod
    def _manifest_refused(res: Any) -> bool:
        msg = str((res.get("refusal") or {}).get("message") or "") if isinstance(res, dict) else ""
        return "outside the capability manifest" in msg or "bounded launch requires" in msg

    async def _launch_as_desktop(self, m: McpStdio, app: str, urls: list[Any], res: Any, timeout: float) -> Any:
        """The driver could not launch an allowed app by itself (a snap: its launcher is /usr/bin/snap): start it from its .desktop
        file in this desktop's environment, then answer with its running entry once the driver sees it (as a launch would)."""
        from hermes_node.tools.computer import linuxos
        exe = xplat.desktop_exec(app) or ""
        if self.env_extra.get("VIXI_DESK") and (exe.startswith("/snap/") or os.path.realpath(exe) == "/usr/bin/snap"):
            return {"refusal": {"code": "app_unavailable_here", "message": (
                f"{app} is a snap, and snap apps cannot open on Vixi's own desktop on Linux (their confinement only reaches the "
                "user's screen). Next: use it on the user's desktop in the background, or a non-snap app (a .deb or official "
                "download) on Vixi's desktop.")}, "pid": None, "running": False}
        f = xplat.desktop_file(app)
        if f is None or not await asyncio.to_thread(linuxos.launch_desktop, str(f), [u for u in urls if isinstance(u, str)], self._env):
            return res
        deadline = time.monotonic() + min(timeout, 20.0)
        while time.monotonic() < deadline:
            await asyncio.sleep(0.7)
            listed, launch = xplat.canonical_apps(self._own(await _mcp_call(self, m, "list_apps", {}, 15.0), "apps"), self._allowed, self.platform)
            self._launch.update(launch)
            rows = [r for r in (listed.get("apps") or []) if isinstance(r, dict) and str(r.get("bundle_id") or "").lower() == app.lower()
                    and r.get("running") and r.get("pid")] if isinstance(listed, dict) else []
            if not rows:
                continue
            # the app's processes (a browser has many); its window is whichever of them owns one (list_apps carries no windows on
            # Wayland, list_windows does)
            pids = {r["pid"] for r in rows}
            lw = self._own(await _mcp_call(self, m, "list_windows", {}, 15.0), "windows")
            wins = [w for w in (lw.get("windows") or []) if isinstance(w, dict) and w.get("pid") in pids] if isinstance(lw, dict) else []
            if wins:
                return {"pid": wins[0]["pid"], "name": rows[0].get("name"), "bundle_id": app, "running": True, "windows": wins,
                        "via": "desktop_activation"}
        return {"refusal": {"code": "launch_timeout", "message": f"{app} was started from its desktop entry but no window appeared in time"},
                "pid": None, "running": False}

    async def _settle_launch(self, m: McpStdio, app: str, res: Any, timeout: float) -> Any:
        """Linux hands a single-instance app (Mousepad, GNOME apps) to D-Bus activation; when it is already running no NEW window appears
        and the driver answers launch_handoff_timeout although the app is there. Then the running entry from list_apps is the answer."""
        if isinstance(res, dict) and res.get("pid"):
            return {**res, "bundle_id": app}       # the launched pid belongs to the app the node asked for
        code = (res.get("refusal") or {}).get("driver_code") if isinstance(res, dict) else None
        if code not in ("launch_handoff_timeout", "already_running"):
            return res
        listed, launch = xplat.canonical_apps(self._own(await _mcp_call(self, m, "list_apps", {}, timeout), "apps"), self._allowed | {app.lower()}, self.platform)
        self._launch.update(launch)
        row = next((r for r in (listed.get("apps") or []) if isinstance(r, dict) and str(r.get("bundle_id") or "").lower() == app.lower()
                    and r.get("running") and r.get("pid")), None) if isinstance(listed, dict) else None
        if row is None:
            return res
        return {"pid": row["pid"], "name": row.get("name"), "bundle_id": app, "running": True, "windows": row.get("windows") or [],
                "note": "it was already running; this is its window"}

    def forget_permissions(self) -> None:
        self._health = None

    async def _ask_health(self) -> dict[str, Any]:
        m = self._mcp
        if m is None or not m.alive:
            return {}
        try:
            rep = await m.call_tool("health_report", {}, 15.0)
        except McpError:
            return {}
        if not isinstance(rep, dict) or rep.get("refusal") or not rep.get("checks"):
            return {}       # no report (refused, older driver): unknown, not "missing"; the actions themselves will say
        h = xplat.read_health(rep)
        self.version = h.get("version") or self.version
        self._health = (time.monotonic(), h)
        return h

    def _desktop_gap(self) -> str | None:
        """What the user's own desktop still lacks for screen control (GNOME Wayland: cua's Shell helper, then one re-login)."""
        if self.platform != "linux" or self.sock is None or self.env_extra:      # Vixi's own desktops are X displays: nothing to add
            return None
        from hermes_node.tools.computer import gnome_helper
        return gnome_helper.gap(self.binary)

    async def permissions(self, fresh: bool = False) -> dict[str, Any]:
        """{accessibility, screen_recording} as the driver's health_report says (UI Automation / AT-SPI, and capture). Before the
        driver runs: what the environment allows (a service in session 0, or no display, never works); the app's Computer page
        polls this every 2 s, so it never starts the driver by itself."""
        problem = xplat.environment_problem(self.platform) or self._desktop_gap()
        if problem:
            return {"accessibility": False, "screen_recording": False, "hint": problem}
        if self.running() and (fresh or not self._health or time.monotonic() - self._health[0] > PERMISSION_TTL_S):
            await self._ask_health()
        if self._health:
            h = self._health[1]
            return {"accessibility": bool(h["accessibility"]), "screen_recording": bool(h["screen_recording"]),
                    **({"hint": h["hint"]} if h.get("hint") else {})}
        return {"accessibility": True, "screen_recording": True}


def make_driver(binary: Path, home: Path) -> "LocalDriver | DirectDriver":
    """The driver for this OS: macOS keeps its embedded daemon + stdio links (LocalDriver); Windows and Linux the same model without
    the macOS embedding (DirectDriver), falling back to one bare stdio driver where the daemon cannot run."""
    if xplat.is_xplat():
        return DirectDriver(binary, sock=home / "computer" / ("cua-pipe" if xplat.current() == "win32" else "cua.sock"))
    return LocalDriver(binary, home / "computer" / "cua.sock")


def _tcc_here() -> dict[str, bool] | None:
    """Accessibility / Screen Recording as macOS sees THIS process. The helper runs as a child of VixiHelper inside
    Vixi AI.app, so this is the grant the person gave "Vixi AI" (the driver, started from here, is judged the same way).
    None off macOS or when the system libraries cannot be read."""
    if sys.platform != "darwin":
        return None
    try:
        import ctypes
        ax = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
        cg = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
        ax.AXIsProcessTrusted.restype = ctypes.c_bool
        cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
        return {"accessibility": bool(ax.AXIsProcessTrusted()), "screen_recording": bool(cg.CGPreflightScreenCaptureAccess())}
    except (OSError, AttributeError):
        return None


TCC_PROBE_ARG = "_tcc-probe"     # cli.main: print _tcc_here() as JSON and exit (the frozen app has no `python -c`)
TCC_FRESH_TTL_S = 5.0
TCC_IDLE_TTL_S = 60.0   # status {fresh:false} (the app's background poll): the last probe answers for this long, granted or not
_tcc_cache: tuple[float, dict[str, bool]] | None = None
_tcc_inflight: "asyncio.Future[dict[str, bool] | None] | None" = None


def _tcc_probe_argv() -> list[str]:
    """In the PyInstaller app sys.executable is the vixi-node CLI itself, which rejects `-I -c` ('invalid choice')."""
    if getattr(sys, "frozen", False):
        return [sys.executable, TCC_PROBE_ARG]
    return [sys.executable, "-I", "-c",
            "import json; from hermes_node.tools.computer.driver import _tcc_here; print(json.dumps(_tcc_here()))"]


async def _tcc_fresh(max_age: float = TCC_FRESH_TTL_S) -> dict[str, bool] | None:
    """`_tcc_here` answered by a NEW short-lived process. A long-running process keeps the permission answers macOS gave it when
    it started, so a person who switches a permission on (or off) in System Settings would see "not ready" until the helper was
    restarted. A child process starts from the same responsible app (Vixi AI Computer Use) and asks afresh.
    Coalesced: the app's status poll asks every few seconds; one probe serves everyone for `max_age` (TCC_FRESH_TTL_S when the
    Computer page is open, TCC_IDLE_TTL_S for the background poll that asks with fresh:false)."""
    global _tcc_cache, _tcc_inflight
    if sys.platform != "darwin":
        return None
    if _tcc_cache and time.monotonic() - _tcc_cache[0] < max(max_age, TCC_FRESH_TTL_S):
        return dict(_tcc_cache[1])
    if _tcc_inflight is not None and not _tcc_inflight.done():
        got = await asyncio.shield(_tcc_inflight)
        return dict(got) if got else got
    _tcc_inflight = asyncio.ensure_future(_tcc_probe())
    got = await asyncio.shield(_tcc_inflight)
    if got:
        _tcc_cache = (time.monotonic(), dict(got))
    return dict(got) if got else got


async def _tcc_probe() -> dict[str, bool] | None:
    try:
        p = await asyncio.create_subprocess_exec(
            *_tcc_probe_argv(),
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        out, _ = await asyncio.wait_for(p.communicate(), 6.0)
        v = json.loads(out.decode() or "null")
        if isinstance(v, dict) and isinstance(v.get("accessibility"), bool) and isinstance(v.get("screen_recording"), bool):
            return v
    except (OSError, ValueError, asyncio.TimeoutError):
        pass
    return _tcc_here()   # could not start a child: this process's own answer is better than none




async def assert_embedded(d: Driver, label: str) -> str | None:
    """The driver must be the helper app's child, not an identity of its own: ask it how macOS attributes it. If embedded mode
    silently failed it would read every window as empty while the helper's grants look fine, so the caller stops and says what is
    really wrong. Returns the problem, or None."""
    try:
        r = await d.call("check_permissions", {"session": label}, 6.0)
    except Exception:  # noqa: BLE001 - an older driver without the check: nothing to assert
        return None
    src = r.get("source") if isinstance(r, dict) else None
    if not isinstance(src, dict) or "attribution" not in src:
        return None
    if src.get("attribution") != "host" or src.get("embedded") is not True or src.get("disclaim_env") is True:
        return f"attribution={src.get('attribution')} embedded={src.get('embedded')} disclaim_env={src.get('disclaim_env')}"
    return None
