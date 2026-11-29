"""AutomationWatcher (automations_watch.py): run detection by session id / banner, silent / ok / needs_input / swarm."""
from __future__ import annotations

import json
import sqlite3
import time

import pytest

from hermes_cloud import automations_watch as aw


def make_home(tmp_path):
    db = sqlite3.connect(tmp_path / "state.db")
    db.executescript("""CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, timestamp REAL);""")
    db.commit()
    db.close()
    ev = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    ev.executescript("""CREATE TABLE runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL);
        CREATE TABLE events (seq INTEGER, session TEXT, name TEXT, payload TEXT, at REAL);""")
    ev.commit()
    ev.close()
    return tmp_path


def add_session(home, sid, *msgs, source="api_server"):
    db = sqlite3.connect(home / "state.db")
    db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (sid, source, time.time()))
    for role, content in msgs:
        db.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)",
                   (sid, role, content, time.time() - 60))
    db.commit()
    db.close()


def set_run(home, sid, state, updated=None, approval=None):
    ev = sqlite3.connect(home / "vixi-events.sqlite")
    ev.execute("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?)", (sid, "run_" + sid, state, updated or time.time()))
    if approval:
        ev.execute("INSERT INTO events VALUES (1, ?, 'approval.request', ?, ?)",
                   (sid, json.dumps({"run_id": "run_" + sid, "request_id": "q1", "description": approval}), time.time()))
    ev.commit()
    ev.close()


@pytest.fixture
def setup(tmp_path):
    home = make_home(tmp_path)
    sent = []

    async def report(run, body):
        sent.append((run, body))
        return 200, {}
    return home, sent, report


def test_run_id_of():
    assert aw.run_id_of("vixiauto_r1") == "r1"
    assert aw.run_id_of("api_1", "[Vixi automation: run_0002] Do it") == "run_0002"
    assert aw.run_id_of("api_1", "[Vixi automation: Morning brief · run 9f2c1e77] Trigger: {}") == "9f2c1e77"
    assert aw.run_id_of("api_1", "[Vixi automation: Inbox] Trigger: {}") is None      # a name, not a run id
    assert aw.run_id_of("api_1", "hello") is None


async def test_note_chat_metadata_is_the_main_path(setup):
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report, state_file=home / "w.json")
    body = json.dumps({"message": "[Vixi automation: Inbox] ...", "metadata": {"source": "automation", "runId": "R-1",
                                                                               "automationId": "a1"}}).encode()
    w.note_chat("POST", "/api/sessions/api_77/chat/stream", body)
    w.note_chat("POST", "/api/sessions/api_78/chat/stream", b'{"message": "hi"}')
    assert set(w.pending) == {"api_77"}
    add_session(home, "api_77", ("user", "[Vixi automation: Inbox] ..."), ("assistant", "2 new"))
    set_run(home, "api_77", "completed")
    w2 = aw.AutomationWatcher(home, report, state_file=home / "w.json")   # survives a restart
    await w2.scan()
    assert sent == [("R-1", {"status": "ok", "summary": "2 new", "sessionId": "api_77", "swarmRunId": None})]


@pytest.mark.parametrize("answer,status", [("[SILENT]", "silent"), ("  [silent] nothing new", "silent"), ("", "silent"),
                                           ("3 new emails", "ok")])
def test_classify(answer, status):
    assert aw.classify(answer)[0] == status


async def test_silent_and_ok_runs(setup):
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report, state_file=home / "w.json")
    add_session(home, "vixiauto_r1", ("user", "Check inbox"), ("assistant", "[SILENT]"))
    add_session(home, "api_x", ("user", "[Vixi automation: run_0002] Brief me"), ("assistant", "You have 2 meetings."))
    add_session(home, "api_plain", ("user", "hi"), ("assistant", "hello"))
    await w.scan()
    assert not sent and set(w.pending) == {"vixiauto_r1", "api_x"}     # not finished yet
    set_run(home, "vixiauto_r1", "completed")
    set_run(home, "api_x", "completed")
    await w.scan()
    got = {r: b for r, b in sent}
    assert got["r1"]["status"] == "silent" and got["r1"]["sessionId"] == "vixiauto_r1"
    assert got["run_0002"] == {"status": "ok", "summary": "You have 2 meetings.", "sessionId": "api_x", "swarmRunId": None}
    await w.scan()
    assert len(sent) == 2                                                  # once
    w2 = aw.AutomationWatcher(home, report, state_file=home / "w.json")    # restart: remembered
    await w2.scan()
    assert len(sent) == 2


async def test_needs_input_then_final(setup):
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report)
    add_session(home, "vixiauto_r3", ("user", "Invite Sam"))
    set_run(home, "vixiauto_r3", "waiting_for_approval", approval="Invite sam@y.com to Lunch")
    await w.scan()
    await w.scan()
    assert sent == [("r3", {"status": "needs_input", "summary": "Invite sam@y.com to Lunch", "sessionId": "vixiauto_r3",
                            "swarmRunId": None})]
    add_session(home, "noop")
    db = sqlite3.connect(home / "state.db")
    db.execute("INSERT INTO messages (session_id, role, content) VALUES ('vixiauto_r3', 'assistant', 'Invited Sam.')")
    db.commit()
    db.close()
    set_run(home, "vixiauto_r3", "completed")
    await w.scan()
    assert sent[-1][1]["status"] == "ok" and sent[-1][1]["summary"] == "Invited Sam."


async def test_failed_run(setup):
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report)
    add_session(home, "vixiauto_r4", ("user", "x"))
    set_run(home, "vixiauto_r4", "failed")
    await w.scan()
    assert sent[0][1]["status"] == "failed"


async def test_waits_for_swarm(setup):
    home, sent, report = setup
    swarm = {"runs": [{"id": "sw1", "status": "running", "created_at": 1}]}
    w = aw.AutomationWatcher(home, report, swarm_runs=lambda sid: swarm)
    add_session(home, "vixiauto_r5", ("user", "team task"), ("assistant", "Started helpers."))
    set_run(home, "vixiauto_r5", "completed", updated=time.time() - 30)
    await w.scan()
    assert not sent
    swarm["runs"][0].update(status="done", finished_at=time.time())       # root turn ended before the swarm: wait
    await w.scan()
    assert not sent
    set_run(home, "vixiauto_r5", "completed", updated=time.time() + 2)
    await w.scan()
    assert sent[0][1]["status"] == "ok" and sent[0][1]["swarmRunId"] == "sw1"


async def test_report_5xx_retries(setup):
    home, _, _ = setup
    calls = []

    async def flaky(run, body):
        calls.append(run)
        return (503, {}) if len(calls) == 1 else (200, {})
    w = aw.AutomationWatcher(home, flaky)
    add_session(home, "vixiauto_r6", ("user", "x"), ("assistant", "done"))
    set_run(home, "vixiauto_r6", "completed")
    await w.scan()
    await w.scan()
    await w.scan()
    assert calls == ["r6", "r6"]


# ---------------------------------------------------------------- addendum F: ask once, failed turns are retryable

def add_event(home, sid, name, run_id=None, seq=50, **payload):
    ev = sqlite3.connect(home / "vixi-events.sqlite")
    ev.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)",
               (seq, sid, name, json.dumps({"run_id": run_id or "run_" + sid, **payload}), time.time()))
    ev.commit()
    ev.close()


def add_msg(home, sid, role, content):
    db = sqlite3.connect(home / "state.db")
    db.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)", (sid, role, content, time.time()))
    db.commit()
    db.close()


@pytest.mark.parametrize("answer,question", [
    ("[NEEDS_INPUT] Gmail isn't connected. Connect it, or skip the inbox part?", "Gmail isn't connected. Connect it, or skip the inbox part?"),
    ("Calendar part done: 3 meetings.\n\n[NEEDS_INPUT]: Which Slack workspace should I post to?", "Which Slack workspace should I post to?"),
    ("**[needs_input]** Which card?", "Which card?"),
    # live probe answer shape: the question line, then the rules' summary line
    ("Gmail is not connected.\n[NEEDS_INPUT] Can you connect Google (Gmail) in Vixi Connections?\nSummary: Inbox digest not produced.",
     "Can you connect Google (Gmail) in Vixi Connections?"),
    ("[NEEDS_INPUT] Which workspace:\nAcme or Beta?\n\nSummary: waiting.", "Which workspace: Acme or Beta?"),
])
def test_classify_needs_input(answer, question):
    assert aw.classify(answer) == ("needs_input", question)


def test_classify_marker_mid_sentence_is_not_a_question():
    assert aw.classify("I did not need [NEEDS_INPUT] at all.")[0] == "ok"


async def test_agent_question_asks_once_then_the_reply_turn_finishes_the_run(setup):
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report, state_file=home / "w.json")
    add_session(home, "vixiauto_q1", ("user", "Brief"), ("assistant", "[NEEDS_INPUT] Gmail isn't connected. Connect it or skip?"))
    set_run(home, "vixiauto_q1", "completed", updated=time.time() - 5)
    await w.scan()
    await w.scan()
    w = aw.AutomationWatcher(home, report, state_file=home / "w.json")   # a restart keeps waiting, still once
    await w.scan()
    assert sent == [("q1", {"status": "needs_input", "summary": "Gmail isn't connected. Connect it or skip?",
                            "sessionId": "vixiauto_q1", "swarmRunId": None})]
    assert "vixiauto_q1" in w.pending
    add_msg(home, "vixiauto_q1", "user", "skip it")
    add_msg(home, "vixiauto_q1", "assistant", "Brief without the inbox: 3 meetings.")
    ev = sqlite3.connect(home / "vixi-events.sqlite")
    ev.execute("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?)", ("vixiauto_q1", "run_2", "completed", time.time()))
    ev.commit()
    ev.close()
    await w.scan()
    assert sent[-1] == ("q1", {"status": "ok", "summary": "Brief without the inbox: 3 meetings.", "sessionId": "vixiauto_q1",
                               "swarmRunId": None})
    assert "vixiauto_q1" not in w.pending and len(sent) == 2


async def test_unanswered_question_is_dropped_quietly(setup):
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report)
    add_session(home, "vixiauto_q2", ("user", "x"), ("assistant", "[NEEDS_INPUT] Which account?"))
    set_run(home, "vixiauto_q2", "completed")
    await w.scan()
    w.pending["vixiauto_q2"]["at"] -= w.WAITING_TTL_S + 1
    await w.scan()
    assert [b["status"] for _, b in sent] == ["needs_input"] and not w.pending


@pytest.mark.parametrize("name,payload,status,retryable", [
    ("run.failed", {"code": "agent_error", "error": "Provider timed out"}, "failed", True),
    ("run.failed", {"code": "instance_restarted", "error": "Vixi restarted while working. Try again."}, "failed", True),
    ("run.failed", {"code": "node_offline", "error": "Your computer went offline."}, "failed", False),
    ("run.cancelled", {"restarted": True}, "failed", True),
    ("run.cancelled", {}, "cancelled", None),
])
async def test_failed_turn_reports_retryable(setup, name, payload, status, retryable):
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report)
    add_session(home, "vixiauto_f1", ("user", "x"))
    set_run(home, "vixiauto_f1", "cancelled" if name == "run.cancelled" else "failed")
    add_event(home, "vixiauto_f1", name, **payload)
    await w.scan()
    body = sent[0][1]
    assert body["status"] == status and body.get("retryable") == retryable
    if name == "run.failed":
        assert body["error"] == payload["error"]


async def test_retry_turn_is_followed_again(setup):
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report, state_file=home / "w.json")
    add_session(home, "vixiauto_r9", ("user", "x"))
    set_run(home, "vixiauto_r9", "failed", updated=time.time() - 10)
    add_event(home, "vixiauto_r9", "run.failed", code="agent_error", error="boom")
    await w.scan()
    assert sent[-1][1]["retryable"] is True and "vixiauto_r9" not in w.pending
    # Control re-sends the turn (metadata.retry): followed again; the old failed row is not reported twice.
    w.note_chat("POST", "/api/sessions/vixiauto_r9/chat/stream",
                json.dumps({"message": "[Vixi automation retry 1] ...", "metadata": {"source": "automation", "runId": "r9", "retry": 1}}).encode())
    await w.scan()
    assert len(sent) == 1
    add_msg(home, "vixiauto_r9", "assistant", "Done after retry.")
    ev = sqlite3.connect(home / "vixi-events.sqlite")
    ev.execute("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?)", ("vixiauto_r9", "run_b", "completed", time.time() + 1))
    ev.commit()
    ev.close()
    await w.scan()
    assert sent[-1][1] == {"status": "ok", "summary": "Done after retry.", "sessionId": "vixiauto_r9", "swarmRunId": None}
    # A plain (non-retry) note for a reported run is still ignored.
    w.note_chat("POST", "/api/sessions/vixiauto_r9/chat/stream", json.dumps({"metadata": {"source": "automation", "runId": "r9"}}).encode())
    assert "vixiauto_r9" not in w.pending


async def test_needs_input_summary_has_no_approval_marker(setup):
    """QA-052: the [[vixi-ask:key]] first line of a plugin ask card never reaches the summary / push body."""
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report)
    add_session(home, "vixiauto_r7", ("user", "Invite Sam"))
    set_run(home, "vixiauto_r7", "waiting_for_approval", approval="[[vixi-ask:send_as_you]]\nInvite sam@y.com to Lunch")
    await w.scan()
    await w.scan()
    assert sent[0][1]["summary"] == "Invite sam@y.com to Lunch"


def test_plain_strips_marker():
    assert aw.plain("[[vixi-ask:destructive]] Delete  the file") == "Delete the file"
    assert aw.classify("[NEEDS_INPUT] [[vixi-ask:send_as_you]] Send it?")[1] == "Send it?"


async def test_run_report_carries_cost_cents(setup):
    """QA-050: costCents comes from the session's cost columns (actual first, else estimated); absent columns send nothing."""
    home, sent, report = setup
    w = aw.AutomationWatcher(home, report)
    add_session(home, "vixiauto_r8", ("user", "Brief me"), ("assistant", "Done."))
    db = sqlite3.connect(home / "state.db")
    db.execute("ALTER TABLE sessions ADD COLUMN estimated_cost_usd REAL")
    db.execute("ALTER TABLE sessions ADD COLUMN actual_cost_usd REAL")
    db.execute("UPDATE sessions SET estimated_cost_usd = 0.0234 WHERE id = 'vixiauto_r8'")
    db.commit()
    db.close()
    set_run(home, "vixiauto_r8", "completed")
    await w.scan()
    assert sent[0][1]["status"] == "ok" and sent[0][1]["costCents"] == 2
