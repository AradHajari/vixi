"""The sidecar side of editing an earlier message / branching from it (hermes_cloud/session_edit.py): what it sends the
gateway (patch p12) and what it keeps consistent around it: run outcomes, swarm runs, restart records, origins, control's
index. Real sqlite files (outcomes, swarm store, session meta, journal); the gateway is stubbed."""
from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from types import SimpleNamespace

from hermes_cloud import events_journal, outcomes
from hermes_cloud.hermes_plugin import swarm_store as st
from hermes_cloud.session_edit import RUN_LEAD_S, SessionEditor
from hermes_cloud.sessions import SessionMeta

DEV = "0b7d4f9e-1c2a-4e5b-9f60-7a8b9c0d1e2f"


class _Reporter:
    def __init__(self):
        self.touched: list[str] = []
        self.forks: list[tuple[str, str]] = []

    def touch(self, sid, **_kw):
        self.touched.append(sid)

    def forked(self, child, parent):
        self.forks.append((child, parent))
        self.touch(child)


def _agent(tmp_path, answers):
    calls: list[tuple[str, dict]] = []

    async def gateway_post(path, body):
        calls.append((path, body))
        return answers[path.rsplit("/", 1)[1]]
    agent = SimpleNamespace(s=SimpleNamespace(hermes_home=tmp_path), gateway_post=gateway_post, session_meta=SessionMeta(tmp_path),
                            session_reporter=_Reporter(), swarm=SimpleNamespace(store=st.Store(tmp_path / "swarm.db")))
    return agent, calls


def _outcome(home, run_id, sid, started):
    db = outcomes._db(home)
    with db:
        db.execute("INSERT INTO run_outcomes (run_id, session, state, user_text, started) VALUES (?,?,?,?,?)",
                   (run_id, sid, "cancelled", "x", started))
    db.close()


def _ended_run(store, sid, created):
    run = store.ensure_run(sid)
    store.set_run_status(run["id"], "done")
    with store.tx() as c:
        c.execute("UPDATE runs SET created_at=? WHERE id=?", (created, run["id"]))
    return run["id"]


def test_rewind_forwards_and_forgets_the_cut_turns(tmp_path):
    t = time.time()
    agent, calls = _agent(tmp_path, {"rewind": (200, {"rewound_count": 4, "text": "plan paris", "target_timestamp": t})})
    store = agent.swarm.store
    old, cut = _ended_run(store, "s1", t - 600), _ended_run(store, "s1", t + 5)
    _outcome(tmp_path, "run_old", "s1", t - 600)
    _outcome(tmp_path, "run_cut", "s1", t - RUN_LEAD_S / 2)   # its run.started came just before the row was stored
    _outcome(tmp_path, "run_other", "s2", t + 5)
    status, body = asyncio.run(SessionEditor(agent).rewind("s1", json.dumps({"message_id": 7}).encode()))
    assert status == 200 and body["text"] == "plan paris"
    assert calls == [("/api/sessions/s1/rewind", {"message_id": 7})]
    assert {o["runId"] for o in outcomes.list_for(tmp_path, "s1")} == {"run_old"}
    assert {o["runId"] for o in outcomes.list_for(tmp_path, "s2")} == {"run_other"}
    assert [r["id"] for r in store.runs_for("s1", shown=True)] == [old]
    assert {r["id"] for r in store.runs_for("s1")} == {old, cut}   # kept, only no longer listed for the chat
    assert agent.session_reporter.touched == ["s1"]


def test_rewind_is_refused_while_helpers_work_and_passes_gateway_refusals_through(tmp_path):
    agent, calls = _agent(tmp_path, {"rewind": (409, {"error": {"code": "run_active"}})})
    run = agent.swarm.store.ensure_run("s1")   # running
    status, body = asyncio.run(SessionEditor(agent).rewind("s1", b'{"message_id": 3}'))
    assert status == 409 and body["error"]["code"] == "helpers_running" and calls == []
    agent.swarm.store.set_run_status(run["id"], "stopped")
    status, body = asyncio.run(SessionEditor(agent).rewind("s1", b'{"message_id": 3}'))
    assert status == 409 and body["error"]["code"] == "run_active" and agent.session_reporter.touched == []
    for bad in (b"", b"[]", b'{"message_id": "3"}', b'{"message_id": 0}', b'{"message_id": true}'):
        assert asyncio.run(SessionEditor(agent).rewind("s1", bad))[0] == 400


def test_rewind_drops_a_restart_record_of_the_cut_turn(tmp_path):
    t = time.time()
    agent, _ = _agent(tmp_path, {"rewind": (200, {"rewound_count": 2, "text": "x", "target_timestamp": t})})
    db = sqlite3.connect(events_journal.journal_path(tmp_path))
    db.execute("CREATE TABLE interrupted (session TEXT PRIMARY KEY, run_id TEXT, reason TEXT, at REAL, attempts INTEGER DEFAULT 0)")
    db.execute("INSERT INTO interrupted VALUES ('s1', 'run_1', 'shutdown', ?, 0)", (t,))
    db.commit()
    db.close()
    assert asyncio.run(SessionEditor(agent).rewind("s1", b'{"message_id": 3}'))[0] == 200
    assert sqlite3.connect(events_journal.journal_path(tmp_path)).execute("SELECT COUNT(*) FROM interrupted").fetchone()[0] == 0


def test_branch_copies_where_the_chat_runs(tmp_path):
    agent, calls = _agent(tmp_path, {"branch": (201, {"session": {"id": "api_2", "title": "Trip #2"}, "text": "and rome"})})
    origin = {"kind": "node", "deviceId": DEV, "name": "Alex's Mac", "os": "macos"}
    agent.session_meta.set_origin("s1", origin)
    status, body = asyncio.run(SessionEditor(agent).branch("s1", b'{"message_id": 5, "title": "  Rome  "}'))
    assert status == 201 and body["session"]["id"] == "api_2"
    assert calls == [("/api/sessions/s1/branch", {"message_id": 5, "title": "Rome"})]
    assert agent.session_meta.get("api_2") == origin
    assert agent.session_reporter.touched == ["api_2"] and agent.session_reporter.forks == [("api_2", "s1")]


def test_branch_through_keeps_the_answer_and_is_passed_on(tmp_path):
    agent, calls = _agent(tmp_path, {"branch": (201, {"session": {"id": "api_4"}, "text": ""})})
    status, _ = asyncio.run(SessionEditor(agent).branch("s1", b'{"message_id": 5, "through": true}'))
    assert status == 201 and calls == [("/api/sessions/s1/branch", {"message_id": 5, "through": True})]
    # a client that does not send it (or sends something else) gets the before-the-message branch
    agent, calls = _agent(tmp_path, {"branch": (201, {"session": {"id": "api_5"}})})
    asyncio.run(SessionEditor(agent).branch("s1", b'{"message_id": 5, "through": "yes"}'))
    assert calls == [("/api/sessions/s1/branch", {"message_id": 5})]


def test_branch_of_a_cloud_chat_and_a_refused_branch(tmp_path):
    agent, _ = _agent(tmp_path, {"branch": (201, {"session": {"id": "api_3"}})})
    assert asyncio.run(SessionEditor(agent).branch("s1", b'{"message_id": 5}'))[0] == 201
    assert agent.session_meta.get("api_3") is None
    agent, _ = _agent(tmp_path, {"branch": (409, {"error": {"code": "not_rewindable"}})})
    assert asyncio.run(SessionEditor(agent).branch("s1", b'{"message_id": 5}'))[0] == 409
    assert agent.session_reporter.touched == []


def test_rewind_supersedes_what_the_cut_turns_set_going(tmp_path):
    """A wake a cut turn set would wake the agent about a request no longer in the chat (it would redo it); its
    background turns and processes must stop and stay silent. Earlier wakes stay."""
    from hermes_cloud.hermes_plugin import swarm_wake
    t = time.time()
    agent, _ = _agent(tmp_path, {"rewind": (200, {"rewound_count": 2, "text": "x", "target_timestamp": t})})
    store = agent.swarm.store
    c = swarm_wake.ensure(store)
    with store.tx() as cx:
        for note, created in (("asked before the edit", t - 900), ("set by the cut turn", t + 3)):
            cx.execute("INSERT INTO wakes (session_id, note, due_at, created_at) VALUES (?, ?, ?, ?)",
                       ("s1", note, t + 3600, created))
        cx.execute("INSERT INTO wakes (session_id, note, due_at, created_at) VALUES (?, ?, ?, ?)", ("s2", "other", t + 60, t + 3))
    assert c is not None
    status, _ = asyncio.run(SessionEditor(agent).rewind("s1", json.dumps({"message_id": 7}).encode()))
    assert status == 200
    assert [w["note"] for w in swarm_wake.pending(store, "s1")] == ["asked before the edit"]
    assert [w["note"] for w in swarm_wake.pending(store, "s2")] == ["other"]
    req = json.loads((tmp_path / ".hermes-cloud" / "bg-rewind" / "s1").read_text())
    assert req == {"since": t - RUN_LEAD_S}
