"""What one OS must provide for Vixi's own desktops (docs/COMPUTER-USE-XPLAT.md). The DesktopManager (desktops.py) owns everything
generic: the registry, ids (`vm-main`, `vm-c-xxxx`), the governor (admission + watchdog), idle stop, clone GC, crash recovery and
agent bookkeeping. A backend only knows how to make, start, stop and delete ITS kind of desktop and hand back a connected driver.

  macOS    desk_mac.LumeBackend          a macOS VM (Lume) from the provisioned template; driver over SSH
  Linux    desk_linux.DisplayBackend     a private X display (Xvfb) + own D-Bus session + own HOME; local driver daemon
  Windows  desk_windows.HiddenBackend    a hidden Win32 desktop (CreateDesktop) in the user's session; local driver daemon on it
           desk_windows.SandboxBackend   Windows Sandbox (Pro/Enterprise) for steps that need a real mouse/keyboard

Rules every backend keeps:
- every await is bounded in time; failures raise ToolError("desktop_failed", <one plain sentence>);
- nothing it starts outlives the node: `leftovers()` must find whatever a crashed node left (by a marker in the name/path/command
  line), and `kill_leftover()` must remove it;
- `stop(graceful=True)` lets the apps quit normally first (they save state, no "restore pages?" next time), bounded by `budget`;
- only clones are ever deleted; the main desktop's state (sign-ins) is kept.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol


@dataclass
class Share:
    path: str
    writable: bool


class DeskDriver(Protocol):
    """The Driver protocol (driver.Driver) for one desktop, plus per-agent links (DRIVER_LINK contextvar picks the link)."""
    mode: str

    def running(self) -> bool: ...
    async def start(self, manifest_path: Path) -> None: ...          # (re)start with the user's allowed-apps manifest
    async def stop(self) -> None: ...
    async def close_link(self, name: str) -> None: ...
    async def call(self, tool: str, args: dict[str, Any], timeout: float) -> dict[str, Any]: ...
    async def permissions(self, fresh: bool = False) -> dict[str, Any]: ...
    def forget_permissions(self) -> None: ...


class Backend(Protocol):
    kind: str                 # "vm" | "display" | "hidden" | "sandbox": shown in listings
    memory_gb: float          # planned memory per running desktop (governor)
    max_running: int          # hard cap regardless of memory (Apple: 2 macOS guests; Windows Sandbox: 1)
    min_free_disk_gb: float   # admission refuses below this
    # optional: host_reserve_gb (memory never planned for desktops, default desktops.HOST_RESERVE_GB) and mem_headroom_gb

    def available(self) -> bool: ...
    def unavailable_reason(self) -> str: ...                        # plain sentence, e.g. "Xvfb is not installed (sudo apt install xvfb)"
    async def leftovers(self) -> list[tuple[str, bool]]: ...          # (name, running) of every desktop this backend ever made
    async def kill_leftover(self, name: str, delete: bool) -> None: ...
    async def exists(self, name: str) -> bool: ...
    async def create(self, name: str, *, main: bool) -> None: ...     # clone / make its home; main is made once and kept
    async def start(self, name: str, shares: list[Share], log_dir: Path) -> DeskDriver: ...   # running + settled; the session starts the returned driver with the manifest
    async def stop(self, name: str, driver: DeskDriver | None, *, graceful: bool, budget: float) -> None: ...
    async def delete(self, name: str) -> None: ...                     # clones only


class UnavailableBackend:
    """A platform without its desktop backend yet: every listing says why, nothing is ever started."""
    kind, memory_gb, max_running, min_free_disk_gb = "none", 1.0, 0, 1.0

    def __init__(self, reason: str):
        self.reason = reason

    def available(self) -> bool:
        return False

    def unavailable_reason(self) -> str:
        return self.reason

    async def leftovers(self) -> list[tuple[str, bool]]:
        return []

    async def kill_leftover(self, name: str, delete: bool) -> None:
        return None

    async def exists(self, name: str) -> bool:
        return False

    async def create(self, name: str, *, main: bool) -> None:
        raise RuntimeError(self.reason)

    async def start(self, name: str, shares: list[Share], log_dir: Path) -> DeskDriver:
        raise RuntimeError(self.reason)

    async def stop(self, name: str, driver: DeskDriver | None, *, graceful: bool, budget: float) -> None:
        if driver is not None:
            await driver.stop()

    async def delete(self, name: str) -> None:
        return None
