"""Vixi's own desktop on macOS: a Lume VM (Apple Virtualization) made from the provisioned template (docs/COMPUTER-USE-V2.md §2.1).

The template `vixi-golden` has cua-driver installed as a LaunchAgent daemon with its Accessibility and Screen Recording grants,
autologin and no sleep (scripts/cu/provision-guest.sh). The user's apps are the host's /Applications shared read-only; the folders the
user allowed Vixi are shared read-write. Inside, anything goes (real cursor, clipboard, canvas, menus): nobody is looking. The guest's
driver is reached over SSH (a per-node key): one `cua-driver mcp --socket` proxy per agent link, all talking to the one daemon running
in the guest's GUI session (`RemoteDriver`). `vixi-main` is kept; extra desktops are APFS copy-on-write clones `vixi-c-<id>`.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import shutil
import sys
import time
from pathlib import Path
from typing import Any

from hermes_node.tools import ToolError
from hermes_node.tools.computer.desk_backend import DeskDriver, Share
from hermes_node.tools.computer.desktops import CLONE_PREFIX, MAIN
from hermes_node.tools.computer.driver import DRIVER_LINK, _LinkOwner, _mcp_call
from hermes_node.tools.computer.mcp_stdio import McpError, McpStdio

log = logging.getLogger("hermes_node.computer")

GUEST_USER = "lume"
GUEST_DRIVER = "/Users/lume/vixi/cua-driver/cua-driver"
GUEST_SOCK = "/Users/lume/vixi/cua.sock"
GUEST_MANIFEST = "/Users/lume/vixi/manifest.yaml"
GUEST_AGENT = "dev.vixi.guest.driver"
SHARE_ROOT = "/Volumes/My Shared Files"
TEMPLATE = "vixi-golden"
PREFIX = "vixi-"
APPLE_MAX_MACOS_VMS = 2          # Virtualization.framework: at most two macOS guests at once (license + framework limit)
VM_MEMORY_GB = 4
MIN_FREE_DISK_GB = 15            # clones grow as they are used
SETTLE_S = 60.0                  # after boot: wait at most this long for the login work to finish (see _settle)
SETTLE_CPU = 120                 # "settled": the guest's processes use less than 1.2 cores in total
BOOT_S = 240.0                   # boot to a usable driver (a new clone's first boot is the slow one)


# ------------------------------------------------------------------ Lume
class Lume:
    """The few Lume commands used here. Every call is bounded in time; JSON listing is the source of truth for state."""

    def __init__(self, binary: str | None = None):
        self.binary = binary or find_lume()

    @property
    def available(self) -> bool:
        return bool(self.binary)

    async def _run(self, *args: str, timeout: float = 60.0) -> tuple[int, str]:
        if not self.binary:
            raise ToolError("desktops_unavailable", "Vixi's own desktops are not installed on this Mac")
        env = {**os.environ, "LUME_TELEMETRY_ENABLED": "0"}
        p = await asyncio.create_subprocess_exec(self.binary, *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                                                 env=env, start_new_session=True)
        try:
            out, _ = await asyncio.wait_for(p.communicate(), timeout)
        except asyncio.TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                p.kill()
            raise ToolError("desktop_failed", f"lume {args[0]} did not finish in {int(timeout)} s")
        return p.returncode or 0, out.decode(errors="replace")

    async def ls(self) -> list[dict[str, Any]]:
        code, out = await self._run("ls", "--format", "json", timeout=30)
        i = out.find("[")
        try:
            return json.loads(out[i:]) if code == 0 and i >= 0 else []
        except ValueError:
            return []

    async def get(self, name: str) -> dict[str, Any] | None:
        return next((v for v in await self.ls() if v.get("name") == name), None)

    async def clone(self, src: str, dst: str) -> None:
        code, out = await self._run("clone", src, dst, timeout=120)
        if code != 0:
            raise ToolError("desktop_failed", f"could not make a desktop: {out.strip()[-300:]}")

    async def run(self, name: str, shares: list[str], log_file: Path) -> None:
        args = ["run", name, "--detach", "--display", "none", "--log-file", str(log_file)]
        for s in shares:
            args += ["--shared-dir", s]
        code, out = await self._run(*args, timeout=60)
        if code != 0:
            raise ToolError("desktop_failed", f"the desktop did not start: {out.strip()[-300:]}")

    async def stop(self, name: str, force: bool = False) -> None:
        await self._run("stop", name, *(["--force"] if force else ["--timeout", "20"]), timeout=60)

    async def delete(self, name: str) -> None:
        if not name.startswith(CLONE_PREFIX):          # only clones are ever deleted by the node
            raise ToolError("invalid_args", f"refusing to delete {name}")
        await self._run("delete", name, "--force", timeout=60)


def find_lume() -> str | None:
    if sys.platform != "darwin":        # Vixi's own desktops are macOS VMs on a Mac (other systems later)
        return None
    for p in (os.environ.get("VIXI_LUME"), str(Path.home() / ".vixi-dev/lume/lume"), str(Path.home() / ".local/bin/lume"),
              "/opt/homebrew/bin/lume", shutil.which("lume")):
        if p and Path(p).is_file() and os.access(p, os.X_OK):
            return p
    return None


# ------------------------------------------------------------------ the guest's driver over SSH
class RemoteDriver:
    """The Driver protocol for one VM: the guest runs the cua-driver daemon in its GUI session (LaunchAgent); every link here is a
    `cua-driver mcp --socket` proxy started over SSH. A broken link closes only itself; `running()` is the main link's health."""

    def __init__(self, ip: str, key: Path, name: str):
        self.ip, self.key, self.name = ip, key, name
        self.mode = "mcp"
        self._mcp: McpStdio | None = None
        self._links: dict[str, McpStdio] = {}
        self._link_lock = asyncio.Lock()
        self._full: bool | None = None
        self._perm: dict[str, Any] | None = None

    def ssh_argv(self, command: str) -> list[str]:
        return ["/usr/bin/ssh", "-i", str(self.key), "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o",
                "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=10",
                "-o", "ServerAliveCountMax=3", f"{GUEST_USER}@{self.ip}", command]

    async def sh(self, command: str, stdin: bytes | None = None, timeout: float = 30.0) -> tuple[int, str]:
        p = await asyncio.create_subprocess_exec(*self.ssh_argv(command), stdin=asyncio.subprocess.PIPE if stdin is not None else
                                                 asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
                                                 stderr=asyncio.subprocess.STDOUT, start_new_session=True)
        try:
            out, _ = await asyncio.wait_for(p.communicate(stdin), timeout)
        except asyncio.TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                p.kill()
            return 124, "timeout"
        return p.returncode or 0, out.decode(errors="replace")

    def _mcp_argv(self) -> list[str]:
        return self.ssh_argv(f"{GUEST_DRIVER} mcp --socket {GUEST_SOCK}")

    def running(self) -> bool:
        return self._mcp is not None and self._mcp.alive

    async def start(self, manifest_path: Path) -> None:
        """Push the user's manifest (the same allowed apps as the host), restart the guest daemon with it, open the main link."""
        if self.running():
            return
        await self.stop()
        code, out = await self.sh(f"cat > {GUEST_MANIFEST} && sudo -n /bin/launchctl kickstart -k gui/$(id -u)/{GUEST_AGENT}",
                                  stdin=manifest_path.read_bytes(), timeout=30)
        if code != 0:
            raise ToolError("desktop_failed", f"the desktop's driver did not restart ({out.strip()[-200:]})")
        last: Exception | None = None
        for _ in range(20):                                     # the daemon makes its socket a moment after kickstart
            m = McpStdio(self._mcp_argv())
            try:
                await m.start(10.0)
                self._mcp = m
                return
            except (McpError, OSError, asyncio.TimeoutError) as e:
                last = e
                await m.close()
                await asyncio.sleep(0.5)
        raise ToolError("desktop_failed", f"could not reach the desktop's driver ({getattr(last, 'code', type(last).__name__)})")

    async def _link(self, name: str) -> McpStdio:
        m = self._links.get(name)
        if m is not None and m.alive:
            return m
        async with self._link_lock:
            m = self._links.get(name)
            if m is not None and m.alive:
                return m
            m = McpStdio(self._mcp_argv())
            try:
                await m.start(10.0)
            except (McpError, OSError, asyncio.TimeoutError) as e:
                raise ToolError("driver_failed", f"could not open a link to the desktop ({getattr(e, 'code', type(e).__name__)})") from e
            self._links[name] = m
            return m

    async def close_link(self, name: str) -> None:
        m = self._links.pop(name, None)
        if m is not None:
            await m.close()

    async def stop(self) -> None:
        m, self._mcp = self._mcp, None
        links, self._links = list(self._links.values()), {}
        for x in ([m] if m else []) + links:
            await x.close()

    async def call(self, tool: str, args: dict[str, Any], timeout: float) -> dict[str, Any]:
        m = self._mcp
        if m is None or not m.alive:
            raise ToolError("driver_not_running", "the desktop's driver is not running; nothing was sent")
        name = DRIVER_LINK.get()
        if name == "main":
            return await _mcp_call(self, m, tool, args, timeout)
        link = await self._link(name)
        try:
            return await _mcp_call(_LinkOwner(self, link), link, tool, args, timeout)   # type: ignore[arg-type]
        except ToolError:
            if not link.alive:
                self._links.pop(name, None)
            raise

    def forget_permissions(self) -> None:
        self._perm = None

    async def permissions(self, fresh: bool = False) -> dict[str, Any]:
        """The guest's grants (set when the template was made). Asked once per start; unknown counts as granted (actions will say)."""
        if self._perm is not None and not fresh:
            return self._perm
        out = {"accessibility": True, "screen_recording": True}
        m = self._mcp
        if m is not None and m.alive:
            with contextlib.suppress(McpError, asyncio.TimeoutError):
                r = await m.call_tool("check_permissions", {"prompt": False}, 10.0)
                if isinstance(r, dict):
                    flat = json.dumps(r).lower()
                    out = {"accessibility": '"accessibility": false' not in flat, "screen_recording": '"screen_recording": false' not in flat}
        self._perm = out
        return out


# ------------------------------------------------------------------ the backend
class LumeBackend:
    kind = "vm"
    memory_gb = float(VM_MEMORY_GB)
    max_running = APPLE_MAX_MACOS_VMS
    min_free_disk_gb = float(MIN_FREE_DISK_GB)

    def __init__(self, home: Path, lume: Lume | None = None):
        self.home = home
        self.lume = lume or Lume()

    @property
    def key(self) -> Path:
        return self.home / "computer" / "desktops" / "id_ed25519"

    def available(self) -> bool:
        return self.lume.available and self.key.exists()

    def unavailable_reason(self) -> str:
        if not self.lume.available:
            return "the desktop runtime is not installed (Vixi AI > Computer > Own desktop)"
        return "Vixi's own desktop has not been set up yet (Vixi AI > Computer > Own desktop)"

    async def leftovers(self) -> list[tuple[str, bool]]:
        return [(str(v.get("name")), v.get("status") == "running") for v in await self.lume.ls()
                if str(v.get("name") or "").startswith(PREFIX) and v.get("name") != TEMPLATE]

    async def kill_leftover(self, name: str, delete: bool) -> None:
        with contextlib.suppress(ToolError):
            await self.lume.stop(name, force=True)
        if delete:
            await self.lume.delete(name)

    async def exists(self, name: str) -> bool:
        return await self.lume.get(name) is not None

    async def create(self, name: str, *, main: bool) -> None:
        await self.lume.clone(TEMPLATE, name)

    def _lume_shares(self, shares: list[Share]) -> list[str]:
        out, seen = ["/Applications:ro"], {"Applications"}       # the user's apps, read-only
        for s in shares:
            n = Path(s.path).name
            if n not in seen:
                seen.add(n)
                out.append(s.path if s.writable else f"{s.path}:ro")
        return out

    async def start(self, name: str, shares: list[Share], log_dir: Path) -> DeskDriver:
        v = await self.lume.get(name)
        if not v or v.get("status") != "running":
            await self.lume.run(name, self._lume_shares(shares), log_dir / f"{name}.log")
        deadline = time.monotonic() + BOOT_S
        last = "no address yet"
        while time.monotonic() < deadline:
            v = await self.lume.get(name)
            ip = (v or {}).get("ipAddress")
            if ip:
                d = RemoteDriver(ip, self.key, name)
                code, out = await d.sh(f"test -S {GUEST_SOCK} && echo ok", timeout=8)
                last = f"ssh {ip}: exit {code} {out.strip()[-160:]}"
                if code == 0:
                    settled = await self._settle(d)
                    log.info("computer desktops: %s at %s (settled after %.0f s)", name, ip, settled)
                    return d
            await asyncio.sleep(2)
        raise ToolError("desktop_failed", f"no driver after {int(BOOT_S)} s ({last})")

    async def _settle(self, d: "RemoteDriver") -> float:
        """A just-booted macOS spends its first ~20-40 s on login work (directory services, Find My, app registration): apps start
        slowly and the first steps time out. Wait until the guest's total CPU stays under SETTLE_CPU twice in a row, at most SETTLE_S,
        so open_desktop hands over a desktop that is ready to work on. Returns the seconds waited."""
        t0, calm = time.monotonic(), 0
        while time.monotonic() - t0 < SETTLE_S:
            code, out = await d.sh("ps -Ao %cpu= | awk '{s+=$1} END {print int(s)}'", timeout=8)
            busy = int(out.strip()) if code == 0 and out.strip().isdigit() else 999
            calm = calm + 1 if busy < SETTLE_CPU else 0
            if calm >= 2:
                break
            await asyncio.sleep(1 if calm else 2)
        return time.monotonic() - t0

    async def stop(self, name: str, driver: DeskDriver | None, *, graceful: bool, budget: float) -> None:
        if driver is not None:
            await driver.stop()
            if graceful and isinstance(driver, RemoteDriver):
                await self._shut_down_guest(name, driver, budget)
        await self.lume.stop(name, force=not graceful)

    async def _shut_down_guest(self, name: str, d: "RemoteDriver", budget: float) -> None:
        """A desktop that is kept (vixi-main) is shut down from inside first, like choosing Shut Down: its apps quit normally, so they
        save their state and do not open with "restore?" or "did not shut down correctly" next time. Bounded; the caller's stop
        follows either way."""
        with contextlib.suppress(Exception):
            await d.sh("sudo -n /sbin/shutdown -h now", timeout=8)
            deadline = time.monotonic() + budget
            while time.monotonic() < deadline:
                v = await self.lume.get(name)
                if not v or str(v.get("status")) == "stopped":
                    return
                await asyncio.sleep(1.0)

    async def delete(self, name: str) -> None:
        await self.lume.delete(name)
