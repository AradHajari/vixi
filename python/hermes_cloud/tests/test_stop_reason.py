"""A run cut off by the owner's own action (sign-out, quitting, an update) says so, and is resumable; a crash stays a crash."""
import importlib.util
import json
import sqlite3
import time
from pathlib import Path

import pytest

from hermes_cloud import events_journal, run_supervisor as rs, stop_reason
from hermes_cloud.hands import HandsRouter

from test_run_supervisor import FakeGateway, _seed, _state, _sup

PATCHES = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"


def _vixi(home: Path):
    import os
    os.environ["HERMES_HOME"] = str(home)
    spec = importlib.util.spec_from_file_location(f"vixi_events_{id(home)}", PATCHES / "vixi_events.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_marker_roundtrip_and_limits(tmp_path):
    assert stop_reason.failure(tmp_path) is None
    assert not stop_reason.write(tmp_path, "crashed")                 # unknown reasons are never recorded
    assert stop_reason.write(tmp_path, "signed_out")
    code, words = stop_reason.failure(tmp_path)
    assert code == "signed_out" and "signed out" in words and "Nothing was lost" in words
    assert stop_reason.failure(tmp_path, now=time.time() + stop_reason.MAX_AGE_S + 5) is None   # a leftover
    stop_reason.clear(tmp_path)
    assert stop_reason.failure(tmp_path) is None
    (tmp_path / stop_reason.FILE).write_text("not json")
    assert stop_reason.failure(tmp_path) is None


async def test_supervisor_names_a_sign_out_not_a_crash(tmp_path):
    _seed(tmp_path)
    stop_reason.write(tmp_path, "signed_out")
    gw = FakeGateway()
    gw.up = False
    sup, _, _ = _sup(tmp_path, gw)
    for _ in range(rs.HEALTH_FAILS):
        await sup.tick()
    state, events = _state(tmp_path)
    assert state == "failed" and events[-1][1]["code"] == "signed_out"
    assert events[-1][1]["resumable"] is True and "Nothing was lost" in events[-1][1]["error"]


async def test_supervisor_ignores_a_stale_marker(tmp_path):
    _seed(tmp_path)
    stop_reason.write(tmp_path, "app_restarted", now=time.time() - stop_reason.LIVE_AGE_S - 60)
    gw = FakeGateway()
    gw.up = False
    sup, _, _ = _sup(tmp_path, gw)
    for _ in range(rs.HEALTH_FAILS):
        await sup.tick()
    assert _state(tmp_path)[1][-1][1]["code"] == "instance_restarted"


def test_every_restart_class_failure_is_resumable(tmp_path):
    _seed(tmp_path)
    events_journal.fail_run(tmp_path, "s1", "r1", "instance_restarted", "x")
    assert _state(tmp_path)[1][-1][1]["resumable"] is True
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    with db:
        db.execute("UPDATE runs SET state='running'")
        db.execute("INSERT INTO events VALUES ('s1', 3, 'run.started', '{\"run_id\": \"r2\"}', 1)")
        db.execute("UPDATE runs SET run_id='r2'")
    db.close()
    events_journal.fail_run(tmp_path, "s1", "r2", "node_offline", "x")
    assert "resumable" not in _state(tmp_path)[1][-1][1]               # a computer that went offline is a retry, not a resume


def test_gateway_start_reads_and_consumes_the_marker(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    v = _vixi(home)
    v.record_run("s1", "run_a", "running")
    stop_reason.write(home, "app_restarted")
    v.reset_stale_runs()
    db = sqlite3.connect(home / "vixi-events.sqlite")
    rows = [json.loads(p) for (p,) in db.execute("SELECT payload FROM events WHERE name='run.failed'")]
    assert [(r["code"], r["resumable"]) for r in rows] == [("app_restarted", True)]
    assert "updated and restarted" in rows[0]["error"]
    assert stop_reason.failure(home) is None                          # consumed: a later crash is a crash
    # and the interrupted record (what Continue resumes) carries the cause
    assert db.execute("SELECT reason FROM interrupted").fetchone()[0] == "app_restarted"


def test_gateway_start_without_marker_is_still_a_restart(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    v = _vixi(home)
    v.record_run("s1", "run_a", "running")
    v.reset_stale_runs()
    db = sqlite3.connect(home / "vixi-events.sqlite")
    (p,) = db.execute("SELECT payload FROM events WHERE name='run.failed'").fetchone()
    assert json.loads(p)["code"] == "instance_restarted" and json.loads(p)["resumable"] is True


def test_clean_drain_stamps_the_cause_on_the_restart_cancel(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    v = _vixi(home)
    stop_reason.write(home, "signed_out")
    j = v.Journal("s1")
    plain = {"seq": 1, "run_id": "r1", "interrupted": True}           # a Stop is not a restart: untouched
    j.append("run.cancelled", plain)
    cut = {"seq": 2, "run_id": "r1", "restarted": True}
    j.append("run.cancelled", cut)
    assert "stop_reason" not in plain and cut["stop_reason"] == "signed_out"


def test_words_match_between_sidecar_and_gateway(tmp_path):
    v = _vixi(tmp_path)
    for code, words in stop_reason.FAILURES.items():
        assert v.FAIL_MESSAGES[code] == words
    assert stop_reason.RESUMABLE == set(v.RESUMABLE)


def test_state_names_the_cause_of_an_interrupted_chat(tmp_path):
    from hermes_cloud import sessions
    now = time.time()
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    db.execute("CREATE TABLE runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    db.execute("CREATE TABLE interrupted (session TEXT PRIMARY KEY, run_id TEXT, reason TEXT, at REAL, attempts INTEGER DEFAULT 0)")
    db.execute("CREATE TABLE vixi_meta (key TEXT PRIMARY KEY, value REAL)")
    db.execute("CREATE TABLE events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.executemany("INSERT INTO interrupted VALUES (?, ?, ?, ?, 0)", [("s1", "r1", "signed_out", now), ("s2", "r2", "killed", now)])
    db.executemany("INSERT INTO runs VALUES (?, ?, 'cancelled', ?)", [("s1", "r1", now), ("s2", "r2", now)])
    db.commit()
    db.close()
    meta = sessions.SessionMeta(tmp_path)
    assert sessions.state(tmp_path, meta, "s1")["interruptedReason"] == "signed_out"
    assert "interruptedReason" not in sessions.state(tmp_path, meta, "s2")   # a crash has no owner-side cause


def test_the_resume_prompt_never_lets_a_payment_through():
    from hermes_cloud import resume
    assert "payment" in resume.RESUME_PROMPT.lower() and "ask the person to approve it again" in resume.RESUME_PROMPT


def test_a_sign_out_is_held_for_continue_never_resumed_by_itself():
    from hermes_cloud import resume
    now = 1_000_000.0
    msgs = [{"role": "user", "content": "do it"}]
    row = {"session": "s1", "run_id": "r1", "reason": "signed_out", "at": now - 30, "attempts": 0}
    assert resume.decide(row, ("r1", "failed", now), msgs, now=now, booted=0) == "hold"
    assert resume.decide(row, ("r1", "failed", now), msgs, now=now, booted=0, auto=False) == "resume"   # the Continue button
    assert resume.decide({**row, "reason": "app_restarted"}, ("r1", "failed", now), msgs, now=now, booted=0) == "resume"
