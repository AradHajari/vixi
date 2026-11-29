"""Sidecar side of background processes (docs/BACKGROUND.md): the notice turn route, the finished list, the app's Stop."""
from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path
from types import SimpleNamespace

from hermes_cloud import activity
from hermes_cloud.agent import Agent


class FakeAgent:
    def __init__(self, home: Path, run=None):
        self.s = SimpleNamespace(hermes_home=home)
        self.started = []
        self.activity: list[bool] = []
        self._run = run

    async def start_message(self, sid, body, *, wait_s=60.0, device=None, user_activity=True):
        self.started.append((sid, json.loads(body)))
        self.activity.append(user_activity)
        return 202, {"runId": "run_9"}


def notice(agent, d):
    return asyncio.run(Agent.background_notice(agent, d))


def test_notice_starts_a_turn_through_the_send_path(tmp_path, monkeypatch):
    a = FakeAgent(tmp_path)
    monkeypatch.setattr("hermes_cloud.events_journal.run_row", lambda home, sid: ("r1", "completed", 1.0))
    status, payload = notice(a, {"session": "s1", "text": "[VIXI BACKGROUND] A background process ..."})
    assert status == 202 and a.started == [("s1", {"message": "[VIXI BACKGROUND] A background process ..."})]
    assert a.activity == [False]   # review #7: Vixi's own notice turn is not the person's activity


def test_notice_waits_while_the_chat_is_mid_turn(tmp_path, monkeypatch):
    a = FakeAgent(tmp_path)
    for state in ("running", "waiting_for_approval"):
        monkeypatch.setattr("hermes_cloud.events_journal.run_row", lambda home, sid, s=state: ("r1", s, 1.0))
        status, payload = notice(a, {"session": "s1", "text": "[VIXI BACKGROUND] x"})
        assert status == 409 and payload["error"]["code"] == "run_active"
    assert a.started == []


def test_notice_refuses_anything_but_a_background_notice(tmp_path):
    a = FakeAgent(tmp_path)
    assert notice(a, {"session": "s1", "text": "delete all my files"})[0] == 400
    assert notice(a, {"session": "../x", "text": "[VIXI BACKGROUND] x"})[0] == 400
    assert a.started == []


def test_finished_list_keeps_recent_rows(tmp_path):
    d = tmp_path / ".hermes-cloud"
    d.mkdir()
    now = time.time()
    (d / "bg-finished.json").write_text(json.dumps([
        {"id": "proc_aaaaaa", "sessionId": "s1", "command": "npm test", "exitCode": 0, "endedAt": now - 30},
        {"id": "proc_bbbbbb", "sessionId": "s1", "command": "make", "exitCode": 2, "endedAt": now - 3600},
        {"id": "proc_cccccc", "sessionId": "s1", "command": "sleep 99", "exitCode": -15, "stoppedBy": "user", "endedAt": now - 5},
    ]))
    rows = activity.background_finished_list(tmp_path, now)
    assert [r["id"] for r in rows] == ["proc_cccccc", "proc_aaaaaa"]
    assert rows[0]["stoppedBy"] == "user" and rows[1]["exitCode"] == 0


def test_stop_request_only_for_a_running_process(tmp_path):
    proc = __import__("subprocess").Popen(["sleep", "30"])
    try:
        (tmp_path / "processes.json").write_text(json.dumps([
            {"session_id": "proc_0123456789ab", "pid": proc.pid, "command": "sleep 30", "exited": False}]))
        assert activity.request_background_stop(tmp_path, "proc_0123456789ab")[0] == 202
        assert (tmp_path / ".hermes-cloud" / "bg-stop" / "proc_0123456789ab").exists()
        assert activity.request_background_stop(tmp_path, "proc_ffffffffffff")[0] == 404
        assert activity.request_background_stop(tmp_path, "../../etc")[0] == 400
    finally:
        proc.kill()


def test_background_turns_are_listed_counted_and_stoppable(tmp_path):
    """QA-019: a turn Send now moved to the background (image p19 writes bg-turns-running.json) shows in the list with
    its tail, keeps the instance awake, and takes the app's Stop like a process. A dead gateway pid drops its rows."""
    d = tmp_path / ".hermes-cloud"
    d.mkdir()
    (d / "bg-turns-running.json").write_text(json.dumps([
        {"id": "bt_0123456789ab", "kind": "turn", "sessionId": "s1", "runId": "run_1", "command": "pip install pandas",
         "tail": "Running terminal", "startedAt": time.time() - 9, "pid": os.getpid()},
        {"id": "bt_ffffffffffff", "kind": "turn", "sessionId": "s1", "command": "old", "startedAt": 1, "pid": 999999}]))
    rows = activity.background_process_list(tmp_path)
    assert [(r["id"], r["kind"], r["sessionId"], r["runId"], r["tail"]) for r in rows] == [
        ("bt_0123456789ab", "turn", "s1", "run_1", "Running terminal")]
    assert activity.background_processes(tmp_path) == 1
    assert activity.request_background_stop(tmp_path, "bt_0123456789ab")[0] == 202
    assert (d / "bg-stop" / "bt_0123456789ab").exists()
    assert activity.request_background_stop(tmp_path, "bt_ffffffffffff")[0] == 404
