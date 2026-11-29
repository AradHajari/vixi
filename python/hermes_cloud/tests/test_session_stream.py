"""GET /hermes-cloud/sessions/:id/stream and /state (cross-device contract, Sidecar): replay after the cursor, then
tail; Last-Event-ID wins over ?after; the stream keeps following after `done`; state shows the active run and its
pending approvals."""
import asyncio
import json
import sqlite3
import time
from pathlib import Path

import pytest

from hermes_cloud import sessions


def _db(home: Path) -> sqlite3.Connection:
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    return db


def _add(home: Path, session: str, seq: int, name: str, run_id: str = "run_1", **extra):
    db = _db(home)
    with db:
        db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)",
                   (session, seq, name, json.dumps({"seq": seq, "run_id": run_id, "session_id": session, **extra}), time.time()))
    db.close()


def _run(home: Path, session: str, run_id: str, state: str, updated: float | None = None):
    db = _db(home)
    with db:
        db.execute("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?)", (session, run_id, state, updated or time.time()))
    db.close()


def _frames(raw: bytes):
    out = []
    for block in raw.decode().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines() if not line.startswith(":") and ": " in line)
        if lines:
            out.append((int(lines["id"]), lines["event"], json.loads(lines["data"])))
    return out


async def _collect(gen, n_frames: int, timeout: float = 3.0) -> bytes:
    buf = b""

    async def go():
        nonlocal buf
        async for chunk in gen:
            buf += chunk
            if len(_frames(buf)) >= n_frames:
                return
    await asyncio.wait_for(go(), timeout)
    await gen.aclose()
    return buf


def test_cursor_last_event_id_wins():
    assert sessions.cursor_from("3", None) == 3
    assert sessions.cursor_from("3", "7") == 7
    assert sessions.cursor_from(None, "") == 0
    with pytest.raises(ValueError):
        sessions.cursor_from("x", None)


def test_stream_replays_after_cursor_then_tails_past_done(tmp_path):
    for seq, name in enumerate(["run.started", "assistant.delta", "assistant.completed", "run.completed", "done"], 1):
        _add(tmp_path, "s1", seq, name)
    _add(tmp_path, "other", 1, "run.started")

    async def scenario():
        gen = sessions.stream(tmp_path, "s1", 2, poll_s=0.02)
        task = asyncio.create_task(_collect(gen, 5))
        await asyncio.sleep(0.1)
        _add(tmp_path, "s1", 6, "run.started", run_id="run_2")   # a later turn: the same stream follows it
        _add(tmp_path, "s1", 7, "assistant.delta", run_id="run_2", delta="hi")
        return await task

    frames = _frames(asyncio.run(scenario()))
    assert [f[0] for f in frames] == [3, 4, 5, 6, 7]
    assert frames[2][1] == "done" and frames[4] == (7, "assistant.delta", {"seq": 7, "run_id": "run_2", "session_id": "s1", "delta": "hi"})


def test_stream_waits_for_a_journal_and_sends_keepalive(tmp_path):
    async def scenario():
        gen = sessions.stream(tmp_path, "s1", 0, poll_s=0.01, keepalive_s=0.05)
        buf = b""
        async for chunk in gen:
            buf += chunk
            if b"keepalive" in buf:
                break
        _add(tmp_path, "s1", 1, "run.started")
        async for chunk in gen:
            buf += chunk
            if _frames(buf):
                break
        await gen.aclose()
        return buf

    raw = asyncio.run(asyncio.wait_for(scenario(), 3))
    assert raw.startswith(b": ok\n\n") and b": keepalive\n\n" in raw and _frames(raw)[0][:2] == (1, "run.started")


def test_state_active_run_and_pending_approvals(tmp_path):
    meta = sessions.SessionMeta(tmp_path)
    assert sessions.state(tmp_path, meta, "s1") == {"sessionId": "s1", "activeRunId": None, "runState": "idle",
                                                     "pendingApprovals": [], "lastSeq": 0, "origin": None,
                                                     "interrupted": False, "runStartSeq": None, "userMessage": None}
    _add(tmp_path, "s1", 1, "run.started")
    _add(tmp_path, "s1", 2, "approval.request", command="rm -rf build")   # answered already (before the state change)
    entered = time.time() + 1
    _run(tmp_path, "s1", "run_1", "waiting_for_approval", entered)
    db = _db(tmp_path)
    with db:
        db.execute("INSERT INTO events VALUES ('s1', 3, 'approval.request', ?, ?)",
                   (json.dumps({"seq": 3, "run_id": "run_1", "command": "git push"}), entered + 0.1))
    db.close()
    st = sessions.state(tmp_path, meta, "s1")
    assert st["activeRunId"] == "run_1" and st["runState"] == "waiting_for_approval" and st["lastSeq"] == 3
    assert [a["command"] for a in st["pendingApprovals"]] == ["git push"]
    db = _db(tmp_path)
    with db:  # a second open request, then a device answers the first one (patch p04: approval.responded)
        db.execute("INSERT INTO events VALUES ('s1', 4, 'approval.request', ?, ?)",
                   (json.dumps({"seq": 4, "run_id": "run_1", "request_id": "r4", "command": "npm publish"}), entered + 0.2))
        db.execute("INSERT INTO events VALUES ('s1', 5, 'approval.request', ?, ?)",
                   (json.dumps({"seq": 5, "run_id": "run_1", "request_id": "r5", "command": "rm -rf /tmp/x"}), entered + 0.3))
        db.execute("INSERT INTO events VALUES ('s1', 6, 'approval.responded', ?, ?)",
                   (json.dumps({"seq": 6, "run_id": "run_1", "request_id": "r4", "choice": "once"}), entered + 0.4))
        db.execute("INSERT INTO events VALUES ('s1', 7, 'approval.responded', ?, ?)",
                   (json.dumps({"seq": 7, "run_id": "run_other", "request_id": "r5", "choice": "once"}), entered + 0.5))
    db.close()
    st = sessions.state(tmp_path, meta, "s1")
    assert [a["command"] for a in st["pendingApprovals"]] == ["git push", "rm -rf /tmp/x"]   # r4 answered; r5 open
    _run(tmp_path, "s1", "run_1", "completed")
    st = sessions.state(tmp_path, meta, "s1")
    assert st["activeRunId"] is None and st["runState"] == "idle" and st["pendingApprovals"] == []


def test_state_reports_run_start_and_user_text(tmp_path):
    meta = sessions.SessionMeta(tmp_path)
    _add(tmp_path, "s1", 1, "run.started", run_id="run_0", user_message={"role": "user", "content": "first"})
    _add(tmp_path, "s1", 2, "assistant.delta", run_id="run_0", delta="ok")
    _run(tmp_path, "s1", "run_1", "running")
    st = sessions.state(tmp_path, meta, "s1")   # running, run.started not journaled yet: attach after lastSeq
    assert st["activeRunId"] == "run_1" and st["runStartSeq"] is None and st["userMessage"] is None
    assert st["lastSeq"] == 2
    _add(tmp_path, "s1", 3, "run.started", run_id="run_1", ts=1700000000.5, user_message={"role": "user", "content": [
        {"type": "text", "text": "what is in this picture?"},
        {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}]})
    _add(tmp_path, "s1", 4, "assistant.delta", run_id="run_1", delta="a cat")
    st = sessions.state(tmp_path, meta, "s1")
    assert st["runStartSeq"] == 3 and st["lastSeq"] == 4
    assert st["userMessage"] == {"role": "user", "content": "what is in this picture?", "timestamp": 1700000000.5}
    assert "data:" not in json.dumps(st)
    _run(tmp_path, "s1", "run_1", "completed")
    st = sessions.state(tmp_path, meta, "s1")
    assert st["runStartSeq"] is None and st["userMessage"] is None


def test_state_returns_open_cards_while_the_runs_table_still_says_running(tmp_path):
    """QA-163: a reload or second device gets the open approval cards back even when the runs row did not move to
    waiting_for_approval for them (or moved later than the card); answered and expired ones stay gone."""
    meta = sessions.SessionMeta(tmp_path)
    t0 = time.time()
    _add(tmp_path, "s1", 1, "run.started")
    _run(tmp_path, "s1", "run_1", "running", t0 + 30)   # state stamp newer than every card
    db = _db(tmp_path)
    with db:
        for seq, name, rid in ((2, "approval.request", "a"), (3, "approval.request", "b"), (4, "approval.request", "c"),
                               (5, "approval.responded", "a"), (6, "approval.expired", "b")):
            db.execute("INSERT INTO events VALUES ('s1', ?, ?, ?, ?)",
                       (seq, name, json.dumps({"seq": seq, "run_id": "run_1", "request_id": rid, "command": f"cmd {rid}"}), t0))
        db.execute("INSERT INTO events VALUES ('s1', 7, 'approval.request', ?, ?)",
                   (json.dumps({"seq": 7, "run_id": "run_old", "request_id": "z", "command": "old run"}), t0))
    db.close()
    st = sessions.state(tmp_path, meta, "s1")
    assert st["runState"] == "running"
    assert [a["request_id"] for a in st["pendingApprovals"]] == ["c"]
    _run(tmp_path, "s1", "run_1", "completed")
    assert sessions.state(tmp_path, meta, "s1")["pendingApprovals"] == []


def test_state_says_waiting_while_a_helper_approval_rides_the_live_run(tmp_path):
    """Review-instance #5: during a live root turn the helper's card is stamped with that run, so the journal already
    lists it as pending; the de-duplication then dropped it from the helpers and runState stayed 'running' while the
    session row said waiting_for_approval. The state is decided before the de-duplication."""
    meta = sessions.SessionMeta(tmp_path)
    _add(tmp_path, "s1", 1, "run.started")
    _run(tmp_path, "s1", "run_1", "running")
    card = {"request_id": "rq1", "command": "curl -T r.pdf", "swarm": {"run_id": "sw1", "member_id": "sa_a"}}
    _add(tmp_path, "s1", 2, "approval.request", **card)
    st = sessions.state(tmp_path, meta, "s1", [{**card, "run_id": "run_1"}])
    assert st["runState"] == "waiting_for_approval" and st["activeRunId"] == "run_1"
    assert [a["request_id"] for a in st["pendingApprovals"]] == ["rq1"]
    assert sessions.state(tmp_path, meta, "s1", [])["runState"] == "running"
