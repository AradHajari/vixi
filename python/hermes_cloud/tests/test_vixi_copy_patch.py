"""Patch p05 against the pinned upstream (QA 2026-10-29 UX-CHAT-1, UX-PERM-6): the write-denied message speaks Vixi to
the model and the tool row, the restart/shutdown boundary rows say Vixi (never Hermes), an attended turn a shutdown
cut off is recorded for the resumer and a user Stop is not, and every notice the patch writes is one the app knows.

Point HERMES_UPSTREAM_ROOT at a checkout of the pinned HERMES_SHA (64dbae6, hermes-agent v0.22.4); skipped otherwise.
The patched modules are imported from a scratch copy with the rest of the upstream tree on sys.path."""
import importlib.util
import os
import re
import shutil
import sqlite3
import sys
import types
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
PATCHES = REPO / "images" / "hermes-user" / "patches"
ACTIVITY_TS = REPO / "packages" / "client" / "src" / "activity.ts"
UPSTREAM = Path(os.environ.get("HERMES_UPSTREAM_ROOT", "/nonexistent"))
pytestmark = pytest.mark.skipif(not (UPSTREAM / "agent/file_safety.py").is_file(),
                                reason="set HERMES_UPSTREAM_ROOT to a checkout of the pinned hermes-agent")


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture()
def patched(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.syspath_prepend(str(PATCHES))
    monkeypatch.syspath_prepend(str(UPSTREAM))
    root = tmp_path / "tree"
    for rel in ("agent/file_safety.py", "gateway/session_settlement_recovery.py", "gateway/platforms/api_server_runs.py",
                "tools/file_tools_write_guards.py", "tools/skill_lock.py"):
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(UPSTREAM / rel, root / rel)
    p05 = _load("p05_vixi_copy", PATCHES / "p05_vixi_copy.py")
    p05.apply(root)
    p05.verify(root)
    p05.apply(root)  # re-run is a no-op
    p05.verify(root)
    # gateway.run imports the whole gateway (ruamel, aiohttp...): only its two interrupt reasons are needed here.
    fake_run = types.ModuleType("gateway.run")
    fake_run._INTERRUPT_REASON_GATEWAY_SHUTDOWN = "Gateway shutting down"
    fake_run._INTERRUPT_REASON_GATEWAY_RESTART = "Gateway restarting"
    monkeypatch.setitem(sys.modules, "gateway.run", fake_run)
    platforms = types.ModuleType("gateway.platforms")  # the real package imports every adapter
    platforms.__path__ = [str(UPSTREAM / "gateway/platforms")]  # its light submodules (event, ...) still import
    monkeypatch.setitem(sys.modules, "gateway.platforms", platforms)
    vixi = _load("gateway.platforms.vixi_events", PATCHES / "vixi_events.py")
    platforms.vixi_events = vixi
    safety = _load("vixi_test_file_safety", root / "agent/file_safety.py")
    recovery = _load("vixi_test_settlement_recovery", root / "gateway/session_settlement_recovery.py")
    yield p05, safety, recovery, vixi, home
    vixi._RUNS_DB = None


def test_write_denied_speaks_vixi(patched, monkeypatch):
    _, safety, _, _, home = patched
    monkeypatch.setenv("HERMES_WRITE_SAFE_ROOT", f"{home}{os.pathsep}/tmp")
    msg = safety.get_write_denied_error("/etc/x")
    assert "folders Vixi can save files in" in msg and str(home / "workspaces") in msg
    assert "Unset the variable" not in msg and "HERMES_WRITE_SAFE_ROOT" not in msg
    assert safety.get_write_denied_error("/etc/x", verb="Patch").startswith("Patch denied")
    assert safety.get_write_denied_error("/tmp/qa-b2.txt") is None  # /tmp is inside the roots now


def test_notices_are_vixi(patched):
    p05, _, recovery, _, _ = patched
    for notice in (recovery.RESTART_INTERRUPT_NOTICE, recovery.SHUTDOWN_INTERRUPT_NOTICE):
        assert "Vixi" in notice and "Hermes" not in notice and "Gateway" not in notice
    assert recovery.RESTART_INTERRUPT_NOTICE == p05.VIXI_INTERRUPT


def _interrupted(home: Path):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    try:
        return db.execute("SELECT session, run_id, reason FROM interrupted").fetchall()
    finally:
        db.close()


def test_shutdown_is_recorded_and_user_stop_is_not(patched):
    _, _, recovery, vixi, home = patched
    vixi.record_run("api_s1", "run_1", "running")
    vixi.record_run("api_s2", "run_2", "running")
    attended = {"target_session_id": "api_s1", "principal_id": "api_server", "payload": {}}
    shutdown = {"result": {"interrupt_message": "Gateway shutting down"}}
    assert recovery.owner_stop_notice(shutdown, "interrupted", attended) == recovery.SHUTDOWN_INTERRUPT_NOTICE
    assert _interrupted(home) == [("api_s1", "run_1", "shutdown")]
    # A user Stop (any other interrupt cause) has no notice and no record.
    user_stop = {"result": {"interrupt_message": "Stopped by user"}}
    assert recovery.owner_stop_notice(user_stop, "interrupted", {**attended, "target_session_id": "api_s2"}) is None
    # A session the API server never ran (a messaging chat: no runs row) is not recorded either.
    restart = {"result": {"interrupt_message": "Gateway restarting"}}
    recovery.owner_stop_notice(restart, "interrupted", {**attended, "target_session_id": "telegram_x"})
    assert _interrupted(home) == [("api_s1", "run_1", "shutdown")]
    # An unattended (cron) turn gets the automation copy and no record.
    cron = {"target_session_id": "api_s2", "principal_id": "automation:cron", "payload": {}}
    assert "automated" in recovery.owner_stop_notice(shutdown, "interrupted", cron)
    assert _interrupted(home) == [("api_s1", "run_1", "shutdown")]


def test_restart_marks_the_terminal_events(patched):
    """A run a restart/shutdown interrupted says so on its terminal events (the live view shows the restart notice, as a
    reload does); a user Stop stays a plain cancel. The module imports aiohttp and adapters: only the two functions run."""
    import ast
    from typing import Any
    p05 = patched[0]
    src = (Path(patched[4]).parent / "tree" / p05.RUNS).read_text(encoding="utf-8")
    funcs = [n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef)
             and n.name in ("_vixi_cut_by_restart", "terminal_run_status")]
    ns: dict = {"Any": Any}
    exec(compile(ast.Module(body=funcs, type_ignores=[]), "api_server_runs", "exec"), ns)
    status, fields = ns["terminal_run_status"]({"interrupted": True, "interrupt_message": "Gateway shutting down"})
    assert status == "cancelled" and fields["restarted"] is True
    status, fields = ns["terminal_run_status"]({"interrupted": True, "interrupt_message": "Stopped by user"})
    assert status == "cancelled" and "restarted" not in fields
    assert "restarted" not in ns["terminal_run_status"]({"completed": True})[1]


def test_every_notice_is_known_to_the_app(patched):
    p05, _, recovery, _, _ = patched
    ts = ACTIVITY_TS.read_text(encoding="utf-8")
    table = ts[ts.index("export const TURN_NOTICE_COPIES"):]
    table = table[:table.index("};")]
    known = set(re.findall(r'"((?:[^"\\]|\\.)+)":\s*"(?:interrupted|notRun|partial|automation)"', table))
    from agent import turn_failure_copy as tfc
    upstream_recovery = (UPSTREAM / "gateway/session_settlement_recovery.py").read_text(encoding="utf-8")
    old = re.findall(r"(?:RESTART|SHUTDOWN)_INTERRUPT_NOTICE = \(('[^']*'\s*'[^']*')\)", upstream_recovery)
    old_copies = {"".join(re.findall(r"'([^']*)'", o)) for o in old}
    assert len(old_copies) == 2
    for notice in {p05.VIXI_INTERRUPT, recovery.SHUTDOWN_INTERRUPT_NOTICE, tfc.FAILED_TURN_NOTICE,
                   tfc.PARTIAL_FAILED_TURN_NOTICE, tfc.AUTOMATION_INTERRUPTED_NOTICE, *old_copies}:
        assert notice in known, notice


def test_skill_lock_refusals_speak_vixi(tmp_path, monkeypatch):
    """User skill locks: the refusal points at What Vixi knows, never at `hermes curator unlock` or Desktop."""
    monkeypatch.syspath_prepend(str(PATCHES))
    root = tmp_path / "tree"
    (root / "tools").mkdir(parents=True)
    shutil.copy(UPSTREAM / "tools/skill_lock.py", root / "tools/skill_lock.py")
    p05 = _load("p05_vixi_copy_lock", PATCHES / "p05_vixi_copy.py")
    from install import edit
    edit(root / p05.LOCK, (p05.LOCK_REFUSAL_OLD, p05.LOCK_REFUSAL_NEW), (p05.UNLOCK_OLD, p05.UNLOCK_NEW))
    monkeypatch.syspath_prepend(str(UPSTREAM))
    lock = _load("vixi_test_skill_lock", root / "tools/skill_lock.py")
    for msg in (lock.skill_refusal("weekly-report"), lock.UNLOCK_REFUSAL):
        assert "What Vixi knows" in msg and "hermes" not in msg.lower() and "Desktop" not in msg
    assert "'weekly-report'" in lock.skill_refusal("weekly-report")
