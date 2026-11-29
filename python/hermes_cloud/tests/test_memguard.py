"""memguard.py (docs/perf/user-limits.md): the instance kills its biggest runaway process group before the sandbox OOM
takes every chat down; the gateway, the sidecar and their ancestors are never candidates."""
from __future__ import annotations

import os
from pathlib import Path

from hermes_cloud import memguard as mg

PAGE = os.sysconf("SC_PAGE_SIZE")
ME = os.getuid()


def _proc(root: Path, pid: int, ppid: int, pgid: int, rss_mb: int, name: str, cmd: str = "") -> None:
    d = root / str(pid)
    d.mkdir()
    (d / "stat").write_text(f"{pid} ({name}) S {ppid} {pgid} {pgid} 0 -1\n")
    (d / "statm").write_text(f"100 {rss_mb * (1 << 20) // PAGE} 0 0 0 0 0\n")
    (d / "cmdline").write_bytes((cmd or name).replace(" ", "\0").encode())


def _box(tmp: Path, used_mb: int, limit_mb: int = 1536):
    cg, proc = tmp / "cg", tmp / "proc"
    cg.mkdir(); proc.mkdir()
    (cg / "memory.limit_in_bytes").write_text(str(limit_mb << 20))
    (cg / "memory.usage_in_bytes").write_text(str(used_mb << 20))
    me = os.getpid()
    _proc(proc, 1, 0, 1, 2, "s6-svscan")
    _proc(proc, 146, 1, 146, 360, "python", "/opt/hermes/.venv/bin/python -P /opt/hermes-cloud/hermes gateway run --replace")
    _proc(proc, me, 1, me, 80, "python", "python -m hermes_cloud.agent run")
    _proc(proc, 300, 146, 300, 5, "sh")                 # a helper's terminal command (own group, setsid)
    _proc(proc, 301, 300, 300, 900, "python")           # ... its memory hog
    _proc(proc, 400, 146, 400, 200, "node")             # another helper's build
    _proc(proc, 500, 146, 146, 50, "yes")               # a child left in the gateway's own group
    return cg, proc


def test_kills_the_biggest_group_never_the_gateway_or_sidecar(tmp_path):
    cg, proc = _box(tmp_path, used_mb=1400)
    killed = []
    g = mg.MemGuard(cg, proc, killer=killed.append)
    assert g.enabled
    assert g.check() == mg.SETTLE_S
    assert [(v.key, sorted(v.pids)) for v in killed] == [(300, [300, 301])]
    cands = mg.groups(mg.list_procs(proc), mg.protected(mg.list_procs(proc), {os.getpid(), 146}), ME)
    keys = {c.key for c in cands}
    assert 146 not in keys and os.getpid() not in keys and 1 not in keys
    assert -500 in keys     # sharing the gateway's group: killed alone, never by group


def test_quiet_below_the_threshold_and_off_without_a_sandbox_limit(tmp_path):
    cg, proc = _box(tmp_path, used_mb=900)
    killed = []
    g = mg.MemGuard(cg, proc, killer=killed.append)
    assert g.check() == mg.HOT_S and not killed
    (cg / "memory.usage_in_bytes").write_text(str(300 << 20))
    assert g.check() == mg.SLOW_S
    (cg / "memory.limit_in_bytes").write_text(str(1 << 62))
    assert not mg.MemGuard(cg, proc).enabled
    assert not mg.MemGuard(tmp_path / "missing", proc).enabled


def test_too_many_processes_kills_the_largest_group_by_count(tmp_path, monkeypatch):
    cg, proc = _box(tmp_path, used_mb=500)
    for i in range(6):
        _proc(proc, 600 + i, 400, 400, 1, "node")
    monkeypatch.setattr(mg, "MAX_PROCS", 8)
    killed = []
    assert mg.MemGuard(cg, proc, killer=killed.append).check() == mg.SETTLE_S
    assert killed[0].key == 400 and len(killed[0].pids) == 7


def test_many_hogs_at_once_are_killed_in_one_pass(tmp_path):
    """Ten helpers each starting a 300 MB job: one kill per look lost the race on staging; enough go in one pass."""
    cg, proc = _box(tmp_path, used_mb=1300)
    for i in range(6):
        _proc(proc, 700 + i, 146, 700 + i, 160, "python")
    killed = []
    assert mg.MemGuard(cg, proc, killer=killed.append).check() == mg.SETTLE_S
    # 1300 - 0.5 * 1536 = 532 MB to free: the 905 MB group alone is enough
    assert [v.key for v in killed] == [300]
    killed.clear()
    (proc / "301").rename(tmp_path / "gone")        # that hog is gone; six 160 MB ones remain, usage still 1300
    assert mg.MemGuard(cg, proc, killer=killed.append).check() == mg.SETTLE_S
    assert len(killed) == 4 and {v.key for v in killed} <= {400} | {700 + i for i in range(6)}
