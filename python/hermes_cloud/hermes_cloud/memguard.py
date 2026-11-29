"""Keep one runaway command from taking the whole instance down (docs/perf/user-limits.md).

The container's memory limit is enforced by the HOST cgroup on the gVisor sandbox as a whole: past it the kernel kills
``gvisor_sentry``, i.e. the gateway, the sidecar, every chat and every helper at once (measured 2026-11-15: a helper's
``python -c 'bytearray(3 GB)'`` restarted the instance, exit 137, ``OOMKilled=true``). The host pids limit does not see
guest processes at all (gVisor runs them inside the Sentry), so a fork bomb also ends as a sandbox OOM.

This guard is the instance's own OOM killer, one level earlier: a thread in the sidecar reads the sandbox's memory use
(gVisor's ``memory.usage_in_bytes``, which tracks the host cgroup) and the process count; past ``KILL_FRACTION`` of the
limit it SIGKILLs the biggest user process groups (terminal commands, background processes, builds a helper started)
until their RSS brings it back under ``TARGET_FRACTION``, all in one pass; past ``MAX_PROCS`` processes, the groups with
the most processes. The gateway, the sidecar and their ancestors are never candidates. The helper
whose command died sees an ordinary "killed" exit and goes on; the instance stays up.

Runs only where a sandbox memory limit is visible (the cloud container). On a computer running the agent (desktop
runtime) there is no such file and it does nothing. Polls slowly when memory is low (one read every ``SLOW_S``), faster
as it rises; nothing is listed or ranked until a threshold is crossed.
"""
from __future__ import annotations

import logging
import os
import signal
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

log = logging.getLogger("hermes_cloud.memguard")

CGROUP = Path("/sys/fs/cgroup/memory")
PROC = Path("/proc")
# Freed memory goes back to the host at once (measured), so the risk is only a burst between two looks: a helper whose
# command was killed often reruns it within a second or two, and several start together. Hence a wide margin (~460 MB
# at 1.5 GiB: a 300 MB job starting right after a look still fits) and quick looks while anything big runs.
KILL_FRACTION = 0.7         # 1.5 GiB limit -> act at ~1.05 GiB (the idle gateway + sidecar use ~0.3 GiB)
TARGET_FRACTION = 0.5       # ... and kill until the killed groups' RSS brings it back under ~0.77 GiB
FAST_FRACTION = 0.3         # above ~0.45 GiB (anything running beyond the idle pair) look every FAST_S
HOT_FRACTION = 0.5          # above ~0.77 GiB look every HOT_S
HOT_S = 0.25
SLOW_S = 2.0
FAST_S = 0.5
MAX_PROCS = 512             # a fork bomb; normal use is < 100 (two pythons + a few shells/builds per helper)
SETTLE_S = 0.25             # after a kill (freed memory is back at once): look again soon, a rerun may follow
MAX_LIMIT = 64 << 30        # bigger (or "unlimited") = not a sandbox limit: stay off


def _read_int(p: Path) -> int | None:
    try:
        return int(p.read_text().split()[0])
    except (OSError, ValueError, IndexError):
        return None


@dataclass
class Proc:
    pid: int
    ppid: int
    pgid: int
    uid: int
    rss: int          # bytes
    name: str = ""


@dataclass
class Group:
    key: int          # pgid, or -pid when the process shares a protected group
    pids: list[int] = field(default_factory=list)
    rss: int = 0
    name: str = ""


def list_procs(proc: Path = PROC) -> list[Proc]:
    out: list[Proc] = []
    page = os.sysconf("SC_PAGE_SIZE") if hasattr(os, "sysconf") else 4096
    for d in proc.iterdir():
        if not d.name.isdigit():
            continue
        try:
            stat = (d / "stat").read_text()
            # "pid (comm) state ppid pgrp ..." - comm may hold spaces/parens: split after the last ')'
            name = stat[stat.index("(") + 1:stat.rindex(")")]
            rest = stat[stat.rindex(")") + 2:].split()
            ppid, pgid = int(rest[1]), int(rest[2])
            rss = int((d / "statm").read_text().split()[1]) * page
            uid = d.stat().st_uid
        except (OSError, ValueError, IndexError):
            continue
        out.append(Proc(pid=int(d.name), ppid=ppid, pgid=pgid, uid=uid, rss=rss, name=name))
    return out


def protected(procs: list[Proc], roots: set[int]) -> set[int]:
    """The roots (sidecar, gateway) and all their ancestors."""
    by = {p.pid: p for p in procs}
    keep: set[int] = set()
    for r in roots:
        pid = r
        while pid and pid not in keep:
            keep.add(pid)
            p = by.get(pid)
            pid = p.ppid if p else 0
    return keep


def groups(procs: list[Proc], keep: set[int], uid: int) -> list[Group]:
    """Killable process groups: our uid only (root's s6 is out of reach anyway), never a protected pid. A process in a
    protected pid's group is its own group (killing the group would take the gateway with it)."""
    keep_pg = {p.pgid for p in procs if p.pid in keep}
    out: dict[int, Group] = {}
    for p in procs:
        if p.pid in keep or p.uid != uid or p.pid <= 1:
            continue
        key = -p.pid if p.pgid in keep_pg else p.pgid
        g = out.setdefault(key, Group(key=key))
        g.pids.append(p.pid)
        g.rss += p.rss
        if not g.name or p.pid == p.pgid:
            g.name = p.name
    return list(out.values())


def gateway_pid(procs: list[Proc], proc: Path = PROC) -> int | None:
    for p in procs:
        try:
            cmd = (proc / str(p.pid) / "cmdline").read_bytes().replace(b"\0", b" ")
        except OSError:
            continue
        if b" gateway run" in cmd and (b"hermes" in cmd):
            return p.pid
    return None


def kill(g: Group, sig: int = getattr(signal, "SIGKILL", 9)) -> None:   # no SIGKILL on Windows (desktop runner; memguard is off there)
    if g.key > 0:
        try:
            os.killpg(g.key, sig)
            return
        except OSError:
            pass
    for pid in g.pids:
        try:
            os.kill(pid, sig)
        except OSError:
            pass


class MemGuard:
    def __init__(self, cgroup: Path = CGROUP, proc: Path = PROC, *, on_kill: Callable[[dict], None] | None = None,
                 killer: Callable[[Group], None] = kill) -> None:
        self.cgroup, self.proc, self.on_kill, self.killer = cgroup, proc, on_kill, killer
        self.limit = _read_int(cgroup / "memory.limit_in_bytes")
        self.kills = 0
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.limit) and self.limit < MAX_LIMIT

    def usage(self) -> int | None:
        return _read_int(self.cgroup / "memory.usage_in_bytes")

    def nprocs(self) -> int:
        try:
            return sum(1 for d in os.scandir(self.proc) if d.name.isdigit())
        except OSError:
            return 0

    def check(self) -> float:
        """One look; returns the seconds until the next one."""
        used = self.usage()
        if used is None or not self.limit:
            return SLOW_S * 5
        frac = used / self.limit
        over_mem = frac >= KILL_FRACTION
        over_procs = self.nprocs() > MAX_PROCS     # one /proc listing (~100 entries)
        if not (over_mem or over_procs):
            return HOT_S if frac >= HOT_FRACTION else FAST_S if frac >= FAST_FRACTION else SLOW_S
        procs = list_procs(self.proc)
        roots = {os.getpid()}
        gw = gateway_pid(procs, self.proc)
        if gw:
            roots.add(gw)
        cands = groups(procs, protected(procs, roots), os.getuid())
        if not cands:
            return FAST_S
        why = "memory" if over_mem else "processes"
        # Kill as many groups as it takes in ONE pass: ten helpers each starting a 300 MB job at once outgrow one kill
        # per look (measured 2026-11-16: one group per 2 s lost the race and the sandbox OOMed).
        if over_mem:
            order, need = sorted(cands, key=lambda g: g.rss, reverse=True), used - int(TARGET_FRACTION * self.limit)
            size = lambda g: g.rss  # noqa: E731
        else:
            order, need = sorted(cands, key=lambda g: len(g.pids), reverse=True), len(procs) - MAX_PROCS // 2
            size = lambda g: len(g.pids)  # noqa: E731
        victims: list[Group] = []
        for g in order:
            if need <= 0 and victims:
                break
            self.killer(g)
            victims.append(g)
            need -= size(g)
        self.kills += len(victims)
        info = {"why": why, "used_mb": used >> 20, "limit_mb": self.limit >> 20, "procs": len(procs),
                "victims": [v.name[:40] for v in victims][:12], "victim_groups": len(victims),
                "victim_pids": sum(len(v.pids) for v in victims), "victim_rss_mb": sum(v.rss for v in victims) >> 20}
        log.warning("memguard: killed %s", info)
        if self.on_kill:
            try:
                self.on_kill(info)
            except Exception:  # noqa: BLE001
                pass
        return SETTLE_S

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                wait = self.check()
            except Exception:  # noqa: BLE001 - the guard must never die
                log.warning("memguard check failed", exc_info=True)
                wait = SLOW_S * 5
            self._stop.wait(wait)

    def start(self) -> bool:
        if not self.enabled or self._thread:
            return False
        self._thread = threading.Thread(target=self._run, name="vixi-memguard", daemon=True)
        self._thread.start()
        log.info("memguard on: limit %d MiB, kill at %.0f%%, max %d processes", self.limit >> 20, KILL_FRACTION * 100,
                 MAX_PROCS)
        return True

    def stop(self) -> None:
        self._stop.set()
