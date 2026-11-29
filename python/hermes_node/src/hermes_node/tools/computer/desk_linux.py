"""Vixi's own desktop on Linux: a private X display next to the user's session (docs/COMPUTER-USE-XPLAT.md §Linux).

One desktop = Xvfb `:N` (1440x900, no TCP, no screen of the user's) + openbox (EWMH: an active window, so foreground input works) +
its own D-Bus session (`dbus-run-session`: GNOME/GTK apps do not hand off to the user's running instance, and AT-SPI gets its own
bus) + its own HOME and XDG dirs (browsers and apps keep their own profile: no "already running" hand-off to the user's window). The
driver daemon runs inside that environment; every app it launches inherits it. Apps come from the system as installed; the folders the
user allowed Vixi appear in the desktop's HOME as links (read-write). Measured on Ubuntu 24.04 GNOME/Wayland (aarch64), driver 0.44:
health "ok" (AT-SPI + XSendEvent/XTest input + capture), background typing works, foreground keys need the window manager.

Measured cost: Xvfb + openbox ~40 MB; apps as usual. Nothing reaches the user's screen, input or clipboard (X selections are per
display). Requires the packages `xvfb` and `openbox` (the .deb depends on them; AppImage users are told to install them).

Leftovers: every process of a desktop carries the desktop's directory in its command line or environment (`VIXI_DESK=<dir>`); a node
that crashed is cleaned up by scanning /proc for that marker.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import shutil
import signal
import time
from pathlib import Path
from typing import Any

from hermes_node.tools import ToolError
from hermes_node.tools.computer import xplat
from hermes_node.tools.computer.desk_backend import DeskDriver, Share
from hermes_node.tools.computer.desktops import CLONE_PREFIX, MAIN

log = logging.getLogger("hermes_node.computer")

SCREEN = "1440x900x24"
FIRST_DISPLAY = 90               # :90 and up (the user's are :0/:1; leaves room for other X servers)
DESK_MEMORY_GB = 1.0             # Xvfb + a browser and an editor
MAX_DESKTOPS_RUNNING = 4
MIN_FREE_DISK_GB = 2.0
X_START_S = 10.0
WM_CANDIDATES = ("openbox", "xfwm4", "metacity", "icewm", "fluxbox", "matchbox-window-manager")
# what a GUI app must see so it uses this X display and nothing of the user's session (Wayland socket, the user's D-Bus, portals)
DROP_ENV = ("WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY", "SESSION_MANAGER", "XDG_SESSION_ID", "GNOME_TERMINAL_SCREEN",
            "DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN", "GTK_MODULES", "SSH_AUTH_SOCK", "GPG_AGENT_INFO")


def _which(name: str) -> str | None:
    return shutil.which(name)


class DisplayBackend:
    kind = "display"
    memory_gb = DESK_MEMORY_GB
    host_reserve_gb = 2.0            # a display desktop is light: keep 2 GB for the user's own work (a VM keeps 8)
    mem_headroom_gb = 0.5
    max_running = MAX_DESKTOPS_RUNNING
    min_free_disk_gb = MIN_FREE_DISK_GB

    def __init__(self, home: Path, driver_binary: Path | None = None):
        self.home = home
        self._binary = driver_binary
        self._procs: dict[str, list[Any]] = {}          # name -> [Xvfb, wm] processes this node started
        self._display: dict[str, int] = {}

    # ---------------------------------------------------------- what is here
    @property
    def root(self) -> Path:
        return self.home / "computer" / "desktops"

    def _dir(self, name: str) -> Path:
        return self.root / name

    def binary(self) -> Path | None:
        if self._binary is not None:
            return self._binary
        for p in xplat.driver_candidates(self.home, "linux"):
            if p.is_file() and os.access(p, os.X_OK):
                return p
        return None

    def _wm(self) -> str | None:
        return next((w for w in WM_CANDIDATES if _which(w)), None)

    def available(self) -> bool:
        return not self.unavailable_reason()

    def unavailable_reason(self) -> str:
        missing = [p for p, ok in (("xvfb", _which("Xvfb")), ("openbox", self._wm()), ("dbus", _which("dbus-run-session"))) if not ok]
        if missing:
            return f"the packages {', '.join(missing)} are not installed (for example: sudo apt install {' '.join(missing)})"
        if self.binary() is None:
            return "the computer-use driver is not installed (reinstall Vixi AI)"
        return ""

    # ---------------------------------------------------------- leftovers (crash recovery)
    def _marked(self) -> dict[str, list[int]]:
        """name -> pids of every process that belongs to one of our desktops (marker: the desk dir in its command line or env)."""
        out: dict[str, list[int]] = {}
        root = str(self.root) + os.sep
        for d in Path("/proc").iterdir() if Path("/proc").is_dir() else []:
            if not d.name.isdigit() or int(d.name) == os.getpid():
                continue
            try:
                blob = (d / "cmdline").read_bytes() + b"\0" + (d / "environ").read_bytes()
            except OSError:
                continue
            i = blob.find(root.encode())
            if i < 0:
                continue
            rest = blob[i + len(root):].split(b"/")[0].split(b"\0")[0].decode(errors="replace")
            if rest.startswith("vixi-"):
                out.setdefault(rest, []).append(int(d.name))
        return out

    async def leftovers(self) -> list[tuple[str, bool]]:
        running = self._marked()
        names = set(running)
        if self.root.is_dir():
            names |= {p.name for p in self.root.iterdir() if p.is_dir() and p.name.startswith("vixi-")}
        return [(n, n in running) for n in sorted(names)]

    async def kill_leftover(self, name: str, delete: bool) -> None:
        await self._kill_marked(name, graceful=False, budget=0.0)
        if delete:
            await self.delete(name)

    async def _kill_marked(self, name: str, *, graceful: bool, budget: float) -> None:
        pids = self._marked().get(name, [])
        if graceful and pids:
            for pid in pids:
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.kill(pid, signal.SIGTERM)          # apps quit normally (browsers save their session, editors their state)
            deadline = time.monotonic() + budget
            while time.monotonic() < deadline and self._marked().get(name):
                await asyncio.sleep(0.3)
        for pid in self._marked().get(name, []):
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(pid, signal.SIGKILL)

    # ---------------------------------------------------------- lifecycle
    async def exists(self, name: str) -> bool:
        return (self._dir(name) / "home").is_dir()

    async def create(self, name: str, *, main: bool) -> None:
        d = self._dir(name)
        for sub in ("home", "run", "home/.config", "home/.local/share", "home/.cache"):
            (d / sub).mkdir(parents=True, exist_ok=True)
        os.chmod(d, 0o700)
        os.chmod(d / "run", 0o700)

    def _free_display(self) -> int:
        n = FIRST_DISPLAY
        while Path(f"/tmp/.X11-unix/X{n}").exists() or Path(f"/tmp/.X{n}-lock").exists() or n in self._display.values():
            n += 1
        return n

    def _link_shares(self, home: Path, shares: list[Share]) -> None:
        """The allowed folders appear in the desktop's HOME by name (a link to the user's real folder: what is saved there is the
        user's file). Links of folders no longer allowed are removed."""
        want = {Path(s.path).name: s.path for s in shares}
        for p in home.iterdir():
            if p.is_symlink() and (p.name not in want or os.readlink(p) != want[p.name]):
                p.unlink()
        for n, src in want.items():
            dst = home / n
            if not dst.exists() and not dst.is_symlink():
                dst.symlink_to(src)

    def desk_env(self, name: str, display: int) -> dict[str, str]:
        d = self._dir(name)
        env = {k: v for k, v in os.environ.items() if k not in DROP_ENV}
        env.update({
            "DISPLAY": f":{display}", "HOME": str(d / "home"), "XDG_RUNTIME_DIR": str(d / "run"), "XDG_SESSION_TYPE": "x11",
            "XDG_CONFIG_HOME": str(d / "home" / ".config"), "XDG_DATA_HOME": str(d / "home" / ".local" / "share"),
            "XDG_CACHE_HOME": str(d / "home" / ".cache"), "XAUTHORITY": str(d / "Xauthority"),
            "GDK_BACKEND": "x11", "QT_QPA_PLATFORM": "xcb", "MOZ_ENABLE_WAYLAND": "0", "ELECTRON_OZONE_PLATFORM_HINT": "x11",
            "NO_AT_BRIDGE": "0", "GTK_A11Y": "atspi", "ACCESSIBILITY_ENABLED": "1", "QT_LINUX_ACCESSIBILITY_ALWAYS_ON": "1",
            "VIXI_DESK": str(d)})
        env.pop("CUA_DRIVER_RS_ENABLE_WAYLAND", None)
        return env

    async def start(self, name: str, shares: list[Share], log_dir: Path) -> DeskDriver:
        from hermes_node.tools.computer.driver import DirectDriver
        if not self.available():
            raise ToolError("desktop_failed", self.unavailable_reason())
        d = self._dir(name)
        await self.create(name, main=name == MAIN)
        await self._kill_marked(name, graceful=False, budget=0.0)       # a half-dead earlier run of this desktop
        self._link_shares(d / "home", shares)
        n = self._free_display()
        self._display[name] = n
        env = self.desk_env(name, n)
        auth = await self._cookie(d / "Xauthority", n)      # only processes of this desktop may connect to its display
        logf = open(d / "x.log", "ab")
        try:
            xvfb = await asyncio.create_subprocess_exec(
                _which("Xvfb") or "Xvfb", f":{n}", "-screen", "0", SCREEN, "-nolisten", "tcp", "-noreset", *(["-auth", str(auth)] if auth else []),
                stdin=asyncio.subprocess.DEVNULL, stdout=logf, stderr=logf, env=env, cwd=str(d / "home"), start_new_session=True)
        finally:
            logf.close()
        self._procs[name] = [xvfb]
        deadline = time.monotonic() + X_START_S
        while not Path(f"/tmp/.X11-unix/X{n}").exists():
            if xvfb.returncode is not None or time.monotonic() > deadline:
                await self.stop(name, None, graceful=False, budget=0.0)
                raise ToolError("desktop_failed", f"the private display did not start ({(d / 'x.log').read_text(errors='replace')[-200:].strip()})")
            await asyncio.sleep(0.1)
        wm = self._wm()
        wm_args = [wm, "--sm-disable"] if wm == "openbox" else [wm]
        wmp = await asyncio.create_subprocess_exec(*wm_args, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL,
                                                   stderr=asyncio.subprocess.DEVNULL, env=env, cwd=str(d / "home"), start_new_session=True)
        self._procs[name].append(wmp)
        binary = self.binary()
        assert binary is not None
        log.info("computer desktops: %s on :%d (%s)", name, n, wm)
        return DirectDriver(binary, "linux", sock=d / "cua.sock", env=env, wrap=[_which("dbus-run-session") or "dbus-run-session", "--"],
                            fallback=False, name=name)

    async def _cookie(self, path: Path, n: int) -> Path | None:
        """An MIT-MAGIC-COOKIE for :n in `path` (xauth), so other local users cannot reach this display. None without xauth (the
        display then relies on the socket's permissions, as a plain Xvfb does)."""
        xauth = _which("xauth")
        if not xauth:
            return None
        with contextlib.suppress(OSError):
            path.unlink()
        path.touch(mode=0o600)
        p = await asyncio.create_subprocess_exec(xauth, "-f", str(path), "add", f":{n}", ".", os.urandom(16).hex(),
                                                 stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(p.wait(), 5.0)
        return path if p.returncode == 0 else None

    async def stop(self, name: str, driver: DeskDriver | None, *, graceful: bool, budget: float) -> None:
        if driver is not None:
            with contextlib.suppress(Exception):
                await driver.stop()
        await self._kill_marked(name, graceful=graceful, budget=budget)
        for p in self._procs.pop(name, []):
            with contextlib.suppress(ProcessLookupError):
                if p.returncode is None:
                    p.kill()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(p.wait(), 3.0)
        n = self._display.pop(name, None)
        if n is not None:                                   # a killed Xvfb leaves its lock and socket: the number is ours to free
            for f in (f"/tmp/.X{n}-lock", f"/tmp/.X11-unix/X{n}"):
                with contextlib.suppress(OSError):
                    Path(f).unlink()

    async def delete(self, name: str) -> None:
        if not name.startswith(CLONE_PREFIX):               # only extra desktops are ever deleted (main keeps the sign-ins)
            raise ToolError("invalid_args", f"refusing to delete {name}")
        d = self._dir(name)
        if d.is_dir():
            for p in (d / "home").iterdir() if (d / "home").is_dir() else []:
                if p.is_symlink():
                    p.unlink()                              # never follow a link into the user's folders
            shutil.rmtree(d, ignore_errors=True)
