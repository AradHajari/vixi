"""QA-096 / QA-100: background claims after a gateway restart, and a stopped process's exit code (plugin side only:
the process registry is faked, so this runs without the gateway image)."""
from __future__ import annotations

import json
import sys
import time
import types

import pytest

from hermes_cloud import activity
from hermes_cloud.hermes_plugin import background as bg


class _Registry:
    def __init__(self, live):
        self.live = set(live)

    def get(self, proc):
        return object() if proc in self.live else None

    def is_completion_consumed(self, proc):
        return False


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(bg, "_claims", {})
    monkeypatch.setattr(bg, "_pending", {})
    monkeypatch.setattr(bg, "_loaded", False)
    monkeypatch.setattr(bg, "_ensure_thread", lambda: None)
    return tmp_path


def _registry(monkeypatch, live):
    mod = types.ModuleType("tools.process_registry")
    mod.process_registry = _Registry(live)
    monkeypatch.setitem(sys.modules, "tools", sys.modules.get("tools") or types.ModuleType("tools"))
    monkeypatch.setitem(sys.modules, "tools.process_registry", mod)


def _claims_file(home, claims):
    d = home / ".hermes-cloud"
    d.mkdir(exist_ok=True)
    (d / "bg-claims.json").write_text(json.dumps(claims))


def test_processes_lost_in_a_restart_are_finished_and_the_chat_is_told(home, monkeypatch):
    _claims_file(home, {
        "proc_live": {"chat": "s1", "command": "sleep 500", "startedAt": time.time() - 60},
        "proc_gone1": {"chat": "s1", "command": "sleep 200; echo a", "startedAt": time.time() - 60},
        "proc_gone2": {"chat": "s2", "command": "make", "startedAt": time.time() - 60},
        "job_laptop": {"chat": "s1", "command": "npm test", "where": "computer", "node": "mac", "startedAt": 1}})
    _registry(monkeypatch, live={"proc_live"})
    assert sorted(bg.reconcile_lost()) == ["proc_gone1", "proc_gone2"]
    rows = {r["id"]: r for r in json.loads(bg.finished_file().read_text())}
    assert set(rows) == {"proc_gone1", "proc_gone2"}
    assert rows["proc_gone1"]["exitCode"] is None and rows["proc_gone1"]["stoppedBy"] is None
    assert bg.pending_for("s1") == 1 and bg.pending_for("s2") == 1      # a notice for each chat that started one
    body = bg._pending["s1"][0].body
    assert "Vixi restarted" in body and "proc_gone1" in body and "sleep 200" in body
    assert set(bg._claims) == {"proc_live", "job_laptop"}                  # live and laptop claims untouched
    assert bg.reconcile_lost() == []                        # idempotent: nothing is told twice


def test_a_user_stop_never_records_exit_code_zero(home):
    claim = {"chat": "s1", "command": "sleep 400", "stoppedBy": "user", "startedAt": time.time() - 14}
    bg._record_finished("proc_x", claim, {"exit_code": 0})
    bg._record_finished("proc_y", {"chat": "s1", "command": "echo hi"}, {"exit_code": 0})
    rows = {r["id"]: r for r in json.loads(bg.finished_file().read_text())}
    assert rows["proc_x"]["exitCode"] is None and rows["proc_x"]["stoppedBy"] == "user"
    assert rows["proc_y"]["exitCode"] == 0   # an ordinary finish keeps its code


def test_finished_list_reads_old_stopped_rows_as_no_exit_code(tmp_path):
    d = tmp_path / ".hermes-cloud"
    d.mkdir()
    now = time.time()
    (d / "bg-finished.json").write_text(json.dumps([
        {"id": "proc_old", "sessionId": "s1", "command": "sleep 400", "exitCode": 0, "stoppedBy": "user", "endedAt": now - 5}]))
    assert activity.background_finished_list(tmp_path, now)[0]["exitCode"] is None
