"""Vixi's own desktops next to the user's, on every OS (docs/COMPUTER-USE-V2.md §2.1, §2.5; docs/COMPUTER-USE-XPLAT.md).

A desktop is where Vixi may use a real pointer and keyboard, put apps in front and leave windows open, without touching what the user
sees. What a desktop IS depends on the OS (desk_backend.py): a macOS VM (Lume), a private X display on Linux, a hidden desktop or
Windows Sandbox on Windows. This module is everything that is the same everywhere:

- ids: `vm-main` is the persistent desktop (keeps the sign-ins made there); `vm-c-<hex4>` are extra desktops for parallel work,
  deleted when closed or idle. (The `vm-` prefix is the agent-facing name on every OS.)
- Governor: before a desktop starts, the backend's hard cap, the computer's memory (and pressure), disk, battery and heat are checked;
  a watchdog stops desktops under memory pressure or low disk. Nothing here may push the user's computer into swap death.
- Garbage collection: idle desktops stop after STOP_IDLE_S, extra desktops are deleted after CLONE_IDLE_S, whatever a crashed node
  left is stopped/deleted on start (backend.leftovers), every desktop stops when the node exits.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import secrets
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from hermes_node.tools import ToolError
from hermes_node.tools.computer import hostos
from hermes_node.tools.computer.desk_backend import Backend, DeskDriver, Share

log = logging.getLogger("hermes_node.computer")

MAIN = "vixi-main"
CLONE_PREFIX = "vixi-c-"
HOST_RESERVE_GB = 8              # never plan desktops into the memory the user's own work needs
MEM_HEADROOM = 2 << 30           # a new desktop needs its planned size + this much available memory
LOW_DISK = 8 << 30               # watchdog: below this, idle extra desktops are deleted
MIN_BATTERY = 30
STOP_IDLE_S = 600.0              # an idle desktop is stopped (its state stays)
CLONE_IDLE_S = 1800.0            # an idle extra desktop is deleted
WATCH_S = 30.0
MAX_DESKTOPS = 4                 # registry entries (running or not); extra desktops beyond this are refused
GRACEFUL_S = 25.0                # a kept desktop's apps get this long to quit normally


def capacity(backend: Backend, ram_bytes: int) -> int:
    """How many desktops of this kind may run at once on this computer: the backend's hard cap, and never into the memory the
    user's own work needs."""
    gb = ram_bytes / (1 << 30)
    return max(0, min(backend.max_running, int((gb - reserve_gb(backend)) // max(backend.memory_gb, 0.25))))


def reserve_gb(backend: Backend) -> float:
    """Memory never planned for desktops: the user's own work. A backend whose desktop is a whole VM keeps HOST_RESERVE_GB; a
    light one (a private X display) says how much it needs kept (desk_linux: 2 GB)."""
    return float(getattr(backend, "host_reserve_gb", HOST_RESERVE_GB))


@dataclass
class Machine:
    """What the governor reads (injectable for tests)."""
    ram: Callable[[], int] = hostos.ram_bytes
    available: Callable[[], int] = hostos.available_memory_bytes
    pressure: Callable[[], int] = hostos.memory_pressure_level
    disk: Callable[[str], int] = hostos.free_disk_bytes
    power: Callable[[], dict[str, Any]] = hostos.power


def admission(m: Machine, backend: Backend, running: int, home: str) -> str | None:
    """None when one more desktop may start now; otherwise the reason (shown to the agent and the user)."""
    where = hostos.NAME
    cap = capacity(backend, m.ram())
    if cap == 0:
        return (f"this {where} has {m.ram() >> 30} GB of memory; Vixi's own desktops need at least "
                f"{reserve_gb(backend) + backend.memory_gb:g} GB")
    if running >= cap:
        return f"{running} Vixi desktop(s) already running, the most this {where} takes at once ({cap})"
    if m.pressure() >= 2:
        return f"the {where} is short of memory right now"
    need = int(backend.memory_gb * (1 << 30)) + int(getattr(backend, "mem_headroom_gb", MEM_HEADROOM / (1 << 30)) * (1 << 30))
    if m.available() < need:
        return f"only {m.available() / (1 << 30):.1f} GB of memory is free; a desktop needs {need / (1 << 30):.0f} GB"
    if m.disk(home) < backend.min_free_disk_gb * (1 << 30):
        return f"only {m.disk(home) >> 30} GB of disk is free; a desktop needs {backend.min_free_disk_gb:g} GB"
    p = m.power()
    if p.get("on_battery") and (p.get("percent") or 0) < MIN_BATTERY:
        return f"the {where} is on battery at {p.get('percent')} %"
    if p.get("thermal_limited"):
        return f"the {where} is too hot right now"
    return None


def default_backend(home: Path) -> Backend:
    if sys.platform == "darwin":
        from hermes_node.tools.computer.desk_mac import LumeBackend
        return LumeBackend(home)
    if sys.platform == "win32":
        from hermes_node.tools.computer.desk_windows import default_windows_backend
        return default_windows_backend(home)
    from hermes_node.tools.computer.desk_linux import DisplayBackend
    return DisplayBackend(home)


# ------------------------------------------------------------------ the registry and manager
@dataclass
class DesktopRec:
    id: str              # what agents call it: "vm-main", "vm-c-ab12"
    name: str            # the backend's name for it ("vixi-main", "vixi-c-ab12")
    kind: str            # "main" | "clone"
    created: float = 0.0
    last_used: float = 0.0
    state: str = "stopped"      # stopped | starting | running | failed
    error: str | None = None


@dataclass
class DesktopManager:
    home: Path
    folders: Callable[[], list[str]] = list
    backend: Backend | None = None
    machine: Machine = field(default_factory=Machine)
    clock: Callable[[], float] = time.time
    on_stop: Callable[[str], Awaitable[None]] | None = None      # Computer drops the desktop's agents and driver
    busy: Callable[[str], bool] = lambda _id: False              # an agent call is in flight on that desktop: never stopped under it
    recs: dict[str, DesktopRec] = field(default_factory=dict)
    drivers: dict[str, DeskDriver] = field(default_factory=dict)
    _lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    _starting: dict[str, asyncio.Task] = field(default_factory=dict)
    _watch: asyncio.Task | None = None
    _reaped: bool = False
    _warned: int = 0

    def __post_init__(self) -> None:
        if self.backend is None:
            self.backend = default_backend(self.home)

    @property
    def be(self) -> Backend:
        assert self.backend is not None
        return self.backend

    # ---------------------------------------------------------- paths
    @property
    def dir(self) -> Path:
        return self.home / "computer" / "desktops"

    @property
    def registry(self) -> Path:
        return self.dir / "desktops.json"

    def load(self) -> None:
        try:
            raw = json.loads(self.registry.read_text())
        except (OSError, ValueError):
            raw = {}
        out: dict[str, DesktopRec] = {}
        for k, v in raw.items():
            if not isinstance(v, dict):
                continue
            v = {**v, "name": v.get("name") or v.get("vm")}          # registries written before the backends kept the Lume name as `vm`
            v = {f: v[f] for f in DesktopRec.__dataclass_fields__ if f in v}
            if v.get("name"):
                out[k] = DesktopRec(**{**v, "state": "stopped"})
        self.recs = out

    def save(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self.registry.with_suffix(".tmp")
        tmp.write_text(json.dumps({k: asdict(v) for k, v in self.recs.items()}, indent=1))
        os.replace(tmp, self.registry)

    # ---------------------------------------------------------- what the agent sees
    def available(self) -> bool:
        return self.be.available()

    def _running(self) -> int:
        return sum(1 for r in self.recs.values() if r.state in ("running", "starting"))

    async def listing(self) -> dict[str, Any]:
        why = None if self.available() else self.be.unavailable_reason()
        why = why or admission(self.machine, self.be, self._running(), str(self.home))
        return {"desktops": [{"id": "host", "kind": "host", "note": f"the user's own {hostos.NAME}: background only"}] +
                [{"id": r.id, "kind": r.kind, "type": self.be.kind, "state": r.state, "idle_s": int(self.clock() - r.last_used),
                  **({"error": r.error} if r.error else {})} for r in self.recs.values()],
                "can_open_more": why is None, **({"why_not": why} if why else {}),
                "capacity": capacity(self.be, self.machine.ram())}

    # ---------------------------------------------------------- lifecycle
    async def reap(self) -> None:
        """Crash recovery: stop every desktop of ours this node process did not start; delete extra desktops it does not know."""
        if self._reaped or not self.be.available():
            return
        self._reaped = True
        self.load()
        for name, running in await self.be.leftovers():
            clone = name.startswith(CLONE_PREFIX)
            if running or clone:
                log.info("computer desktops: %s leftover %s", "deleting" if clone else "stopping", name)
                with contextlib.suppress(ToolError):
                    await self.be.kill_leftover(name, delete=clone)
            if clone:
                self.recs = {k: r for k, r in self.recs.items() if r.name != name}
            elif name == MAIN and "vm-main" not in self.recs:
                self.recs["vm-main"] = DesktopRec("vm-main", MAIN, "main", created=self.clock())
        self.recs = {k: r for k, r in self.recs.items() if r.kind == "main"}
        self.save()

    def _shares(self) -> list[Share]:
        out, seen = [], set()
        for f in self.folders():
            p = Path(f).expanduser()
            if p.is_dir() and p.name not in seen and p != Path.home():
                seen.add(p.name)
                out.append(Share(str(p), True))         # read-write: the user allowed Vixi this folder
        return out

    def _unavailable(self) -> ToolError:
        return ToolError("desktops_unavailable", f"Vixi's own desktops cannot run on this {hostos.NAME} yet: {self.be.unavailable_reason()}")

    async def open(self, *, fresh: bool = False) -> DesktopRec:
        """A running desktop: vm-main (made on first use), or with `fresh` a new extra desktop for parallel work."""
        if not self.available():
            raise self._unavailable()
        await self.reap()
        async with self._lock:
            if not fresh:
                rec = self.recs.get("vm-main") or DesktopRec("vm-main", MAIN, "main", created=self.clock())
            else:
                if len(self.recs) >= MAX_DESKTOPS:
                    raise ToolError("desktop_limit", f"{len(self.recs)} Vixi desktops exist, the most allowed. Close one first.")
                cid = secrets.token_hex(2)
                rec = DesktopRec(f"vm-c-{cid}", f"{CLONE_PREFIX}{cid}", "clone", created=self.clock())
            self.recs.setdefault(rec.id, rec)
        return await self.up(rec.id)

    async def up(self, desk_id: str) -> DesktopRec:
        """Make the desktop `desk_id` run (start it when stopped), within what the governor allows. Concurrent callers share one start."""
        if not self.available():
            raise self._unavailable()
        await self.reap()
        async with self._lock:
            rec = self.recs.get(desk_id)
            if rec is None:
                raise ToolError("unknown_desktop", f"there is no desktop {desk_id!r}")
            task = self._starting.get(rec.id)
            if rec.state != "running" and task is None:
                why = admission(self.machine, self.be, self._running(), str(self.home))
                if why:
                    if rec.kind == "clone" and not await self.be.exists(rec.name):
                        self.recs.pop(rec.id, None)
                    raise ToolError("no_room_for_desktop", f"Vixi cannot run its own desktop now: {why}. Nothing was started. Next: keep "
                                                           f"working on the user's {hostos.NAME} in the background, or close another Vixi desktop.")
                if not await self.be.exists(rec.name):
                    await self.be.create(rec.name, main=rec.kind == "main")
                rec.state, rec.error = "starting", None
                self.save()
                task = self._starting[rec.id] = asyncio.ensure_future(self._boot(rec))
        if task is not None:
            await asyncio.shield(task)
        if rec.state != "running":
            raise ToolError("desktop_failed", f"the desktop did not start: {rec.error or 'unknown'}")
        rec.last_used = self.clock()
        self.ensure_watchdog()
        return rec

    async def _boot(self, rec: DesktopRec) -> None:
        try:
            self.dir.mkdir(parents=True, exist_ok=True)
            self.drivers[rec.id] = await self.be.start(rec.name, self._shares(), self.dir)
            rec.state = "running"
            log.info("computer desktops: %s up (%s)", rec.name, self.be.kind)
        except Exception as e:  # noqa: BLE001
            rec.state, rec.error = "failed", str(getattr(e, "message", e))[:200]
            log.warning("computer desktops: %s failed: %s", rec.name, rec.error)
            with contextlib.suppress(Exception):
                await self.be.stop(rec.name, None, graceful=False, budget=0.0)
        finally:
            self._starting.pop(rec.id, None)
            self.save()

    def driver(self, desk_id: str) -> DeskDriver | None:
        return self.drivers.get(desk_id)

    def touch(self, desk_id: str) -> None:
        r = self.recs.get(desk_id)
        if r is not None:
            r.last_used = self.clock()

    async def close(self, desk_id: str) -> dict[str, Any]:
        r = self.recs.get(desk_id)
        if r is None:
            raise ToolError("unknown_desktop", f"there is no desktop {desk_id!r}")
        await self._stop(r, delete=r.kind == "clone")
        return {"closed": desk_id, "deleted": r.kind == "clone"}

    async def _stop(self, r: DesktopRec, *, delete: bool, force: bool = False) -> None:
        if self.on_stop is not None:
            with contextlib.suppress(Exception):
                await self.on_stop(r.id)
        d = self.drivers.pop(r.id, None)
        # a kept desktop's apps quit normally first (they save their state; no "restore?" next time); extra desktops are thrown away
        graceful = not delete
        with contextlib.suppress(ToolError):
            await self.be.stop(r.name, d, graceful=graceful, budget=(10.0 if force else GRACEFUL_S) if graceful else 0.0)
        r.state = "stopped"
        if delete:
            with contextlib.suppress(ToolError):
                await self.be.delete(r.name)
            self.recs.pop(r.id, None)
        self.save()
        log.info("computer desktops: %s stopped%s", r.name, " and deleted" if delete else "")

    async def shutdown(self) -> None:
        """The node is exiting: every desktop stops (extra ones are deleted), nothing outlives the node."""
        if self._watch is not None:
            self._watch.cancel()
        for r in list(self.recs.values()):
            if r.state in ("running", "starting") or r.kind == "clone":
                await self._stop(r, delete=r.kind == "clone", force=True)

    # ---------------------------------------------------------- watchdog / GC
    def ensure_watchdog(self) -> None:
        if self._watch is None or self._watch.done():
            with contextlib.suppress(RuntimeError):
                self._watch = asyncio.get_running_loop().create_task(self._watchdog())

    async def _watchdog(self) -> None:
        while any(r.state in ("running", "starting") or r.kind == "clone" for r in self.recs.values()):
            await asyncio.sleep(WATCH_S)
            with contextlib.suppress(Exception):
                await self.sweep()

    async def sweep(self) -> list[str]:
        """One GC pass; returns what it did. A desktop with an agent call in flight (`busy`) is never stopped under it, except at
        critical memory pressure."""
        busy = self.busy
        now, did = self.clock(), []
        running = sorted((r for r in self.recs.values() if r.state == "running"), key=lambda r: r.last_used)
        live = [r for r in running if not busy(r.id)]
        p = self.machine.pressure()
        self._warned = self._warned + 1 if p == 2 else 0
        # the user's computer comes first: critical pressure stops the least recently used desktop even mid-task (its agent is told
        # it stopped); a warning that lasts two sweeps stops an idle one
        victim = (running[0] if running else None) if p >= 4 else (live[0] if live and self._warned >= 2 else None)
        if victim is not None:
            await self._stop(victim, delete=victim.kind == "clone", force=True)
            did.append(f"pressure:{victim.id}")
            live = [r for r in live if r is not victim]
            self._warned = 0
        if self.machine.disk(str(self.home)) < LOW_DISK:
            for r in [r for r in live if r.kind == "clone"]:
                await self._stop(r, delete=True, force=True)
                live.remove(r)
                did.append(f"disk:{r.id}")
        for r in list(live):
            if now - r.last_used > STOP_IDLE_S:
                await self._stop(r, delete=r.kind == "clone" and now - r.last_used > CLONE_IDLE_S)
                did.append(f"idle:{r.id}")
        for r in [r for r in self.recs.values() if r.kind == "clone" and r.state in ("stopped", "failed")]:
            if now - r.last_used > CLONE_IDLE_S or r.state == "failed":
                await self._stop(r, delete=True)
                did.append(f"gc:{r.id}")
        return did


def valid_desk_id(s: str) -> bool:
    return bool(re.fullmatch(r"vm-(main|c-[0-9a-f]{4})", s))
