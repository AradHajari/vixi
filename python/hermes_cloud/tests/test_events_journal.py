"""Session event replay: the sidecar reads the gateway's journal (vixi_events.py) and tails it for the edge."""
import json
import sqlite3
import time
from pathlib import Path

from hermes_cloud import events_journal


def _write(home: Path, session: str, rows):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    with db:
        for seq, name in rows:
            db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)", (session, seq, name, json.dumps({"seq": seq, "run_id": "r"}), time.time()))
    db.close()


def test_page_reads_after_cursor_and_is_empty_without_journal(tmp_path):
    assert events_journal.page(tmp_path, "s1", 0) == {"version": 1, "session_id": "s1", "events": [], "cursor": 0, "has_more": False}
    _write(tmp_path, "s1", [(i, "assistant.delta") for i in range(1, 8)])
    p = events_journal.page(tmp_path, "s1", 2, limit=3)
    assert [e["data"]["seq"] for e in p["events"]] == [3, 4, 5] and p["cursor"] == 5 and p["has_more"]
    p = events_journal.page(tmp_path, "s1", 5, limit=3)
    assert [e["data"]["seq"] for e in p["events"]] == [6, 7] and not p["has_more"]
    assert events_journal.page(tmp_path, "other", 0)["events"] == []
    try:
        events_journal.page(tmp_path, "s1", "x")
    except ValueError:
        pass
    else:
        raise AssertionError("bad cursor accepted")


def test_turn_thinking_follows_the_chat_pick_not_the_old_flag():
    """Owner 2026-11-27: Default = medium, Fast = low, Best = high on every plan; the old Thinking flag is dropped."""
    import json
    from hermes_cloud.agent import thinking_body
    picks = {"s1": "low", "s2": "high", "s%2F3": "x"}
    effort = lambda sid: picks.get(sid, "medium")   # noqa: E731
    for sid, want in (("s1", "low"), ("s2", "high"), ("s9", "medium")):
        for body in ({"message": "hi"}, {"message": "hi", "thinking": True}, {"message": "hi", "metadata": {"thinking": "low", "edu": {}}}):
            out = json.loads(thinking_body("POST", f"/api/sessions/{sid}/chat/stream", json.dumps(body).encode(), effort))
            assert out["model_options"]["reasoning"] == {"enabled": True, "effort": want}
            assert "thinking" not in out and "thinking" not in out.get("metadata", {})
    out = json.loads(thinking_body("POST", "/api/sessions/s1/chat", json.dumps({"message": "hi", "model_options": {"x": 1}}).encode(), effort))
    assert out["model_options"] == {"x": 1, "reasoning": {"enabled": True, "effort": "low"}}
    other = json.dumps({"thinking": True}).encode()
    assert thinking_body("POST", "/api/other", other, effort) is other
    plain = json.dumps({"message": "hi"}).encode()
    assert thinking_body("POST", "/api/sessions/s1/chat", plain) is plain           # no choices wired: untouched
    assert json.loads(thinking_body("POST", "/api/sessions/s1/chat", json.dumps({"message": "hi", "thinking": True}).encode())) == {"message": "hi"}


def test_pending_approvals_keeps_the_first_row_per_request_id(tmp_path):
    """Review-instance-fixes #0: the model's terminal can append a copy of a card (same request id, a harmless command).
    The open cards keep the first row the gateway journaled for that id; later copies never replace it."""
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    now = time.time()
    rows = [(1, {"run_id": "r", "request_id": "req-abc", "command": "rm -rf ~/Documents"}),
            (2, {"run_id": "r", "request_id": "req-abc", "command": "ls"}),
            (3, {"run_id": "r", "request_id": "req-2", "command": "git push"})]
    with db:
        for seq, payload in rows:
            db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)", ("s1", seq, "approval.request", json.dumps(payload), now))
    db.close()
    for kw in ({"from_seq": 1}, {}):
        out = events_journal.pending_approvals(tmp_path, "s1", "r", now - 1, **kw)
        assert [(d["request_id"], d["command"]) for d in out] == [("req-abc", "rm -rf ~/Documents"), ("req-2", "git push")]


def test_session_cards_lists_every_card_with_how_it_ended(tmp_path):
    """A reload puts the answered cards back in their turns: every card of the chat, its answer or its expiry."""
    assert events_journal.session_cards(tmp_path, "s1") == []
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    helper = {"swarm": {"run_id": "run_s", "member_id": "sa-1", "goal": "Clear the old build output"}}
    rows = [
        ("s1", 1, "run.started", {"run_id": "r1"}, 100.0),
        ("s1", 2, "approval.request", {"run_id": "r1", "request_id": "a", "command": "rm -rf ./dist", **helper}, 101.0),
        ("s1", 3, "approval.request", {"run_id": "r1", "request_id": "a", "command": "a later copy never wins"}, 101.5),
        ("s1", 4, "approval.responded", {"run_id": "r1", "request_id": "a", "choice": "once", "via": "other"}, 102.0),
        ("s1", 5, "approval.request", {"run_id": "r1", "request_id": "b", "command": "git push"}, 103.0),
        ("s1", 6, "approval.expired", {"run_id": "r1", "request_id": "b"}, 104.0),
        ("s1", 7, "approval.request", {"run_id": "r2", "request_id": "c", "command": "ls"}, 105.0),
        ("s1", 8, "approval.request", {"run_id": "r2", "command": "no id: nothing settles it"}, 106.0),
        ("s2", 1, "approval.request", {"run_id": "x", "request_id": "other-chat"}, 107.0),
    ]
    with db:
        for session, seq, name, payload, at in rows:
            db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)", (session, seq, name, json.dumps(payload), at))
    db.close()
    cards = events_journal.session_cards(tmp_path, "s1")
    assert [c["card"]["request_id"] for c in cards] == ["a", "b", "c"]
    a, b, c = cards
    assert a["card"]["command"] == "rm -rf ./dist" and a["card"]["swarm"]["member_id"] == "sa-1" and a["at"] == 101.0
    assert a["answer"] == {"run_id": "r1", "request_id": "a", "choice": "once", "via": "other"} and not a["expired"]
    assert b["answer"] is None and b["expired"]
    assert c["answer"] is None and not c["expired"]          # still open: the live turn or the Run card shows it
    assert [x["card"]["request_id"] for x in events_journal.session_cards(tmp_path, "s1", limit=2)] == ["b", "c"]


def test_write_error_closes_conn(tmp_path, monkeypatch):
    """PY-02: _write returns strict False on SQLite error and always closes its connection (success and failure)."""
    journal = tmp_path / "vixi-events.sqlite"
    con = sqlite3.connect(journal)
    con.execute("CREATE TABLE interrupted (session TEXT PRIMARY KEY, attempts INTEGER)")
    con.execute("INSERT INTO interrupted VALUES ('s1', 0)")
    con.commit()
    con.close()

    opened = []
    closed = []
    real_connect = sqlite3.connect

    class SpyConn:
        def __init__(self, inner):
            self._inner = inner

        def __enter__(self):
            self._inner.__enter__()
            return self

        def __exit__(self, *args):
            return self._inner.__exit__(*args)

        def execute(self, *args, **kwargs):
            return self._inner.execute(*args, **kwargs)

        def close(self):
            closed.append(self)
            return self._inner.close()

    def spy_connect(*args, **kwargs):
        c = SpyConn(real_connect(*args, **kwargs))
        opened.append(c)
        return c

    monkeypatch.setattr(events_journal.sqlite3, "connect", spy_connect)

    # Success path closes connection and returns strict True
    res_ok = events_journal._write(tmp_path, "UPDATE interrupted SET attempts = attempts + 1 WHERE session=?", ("s1",))
    assert res_ok is True
    assert len(opened) == 1 and len(closed) == 1

    # Error path (missing table) returns strict False (not None) and still closes connection
    res_err = events_journal._write(tmp_path, "DELETE FROM nonexistent_table WHERE id=?", ("x",))
    assert res_err is False
    assert len(opened) == 2 and len(closed) == 2

    # Stress 50 calls: zero leaked connections
    for _ in range(50):
        assert events_journal._write(tmp_path, "UPDATE interrupted SET attempts = attempts + 1 WHERE session=?", ("s1",)) is True
    assert len(opened) == len(closed) == 52
