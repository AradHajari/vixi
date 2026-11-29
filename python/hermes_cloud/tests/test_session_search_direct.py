"""R3-H2 / R4-H1: session_search and memory_tree always direct, never deferred (recall.keep_direct, patch p42), the
recall rule on both tools' texts, and connected_api hidden only on an instance with no control plane
(connected.available)."""
import sqlite3

from hermes_cloud.hermes_plugin import recall
import pytest


@pytest.fixture(autouse=True)
def _r4h1_on(monkeypatch):
    monkeypatch.setenv("VIXI_RECALL_R4H1", "1")   # the R4-H1 changes are behind this flag, default OFF


def _db(path, chats):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, source TEXT)")
    c.execute("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT)")
    for sid, source, role in chats:
        c.execute("INSERT OR IGNORE INTO sessions VALUES (?, ?)", (sid, source))
        c.execute("INSERT INTO messages (session_id, role, content) VALUES (?, ?, 'hi')", (sid, role))
    c.commit()
    c.close()


def _reset(monkeypatch):
    monkeypatch.setattr(recall, "_history", {"seen": False, "checked": 0.0})
    monkeypatch.setattr(recall, "HISTORY_RECHECK_S", 0.0)


def test_one_chat_stays_deferred_two_chats_go_direct(tmp_path, monkeypatch):
    _reset(monkeypatch)
    db = tmp_path / "state.db"
    _db(db, [("now", "api_server", "user"), ("cron1", "cron", "user"), ("sub", "subagent", "user"),
             ("bot", "api_server", "assistant")])
    assert recall.has_past_chats(str(db)) is False
    _db(db, [("past", "cli", "user")])
    assert recall.has_past_chats(str(db)) is True
    monkeypatch.setattr(recall, "_state_db", lambda: str(tmp_path / "missing.db"))
    assert recall.has_past_chats() is True                               # sticky


def test_recall_pair_is_always_direct_even_without_history(tmp_path, monkeypatch):
    _reset(monkeypatch)
    monkeypatch.setattr(recall, "_state_db", lambda: str(tmp_path / "missing.db"))
    assert recall.keep_direct() == frozenset({"session_search", "memory_tree"})


def test_recall_rule_is_general_and_on_both_tools():
    for text in (recall.MEMORY_NOTE, recall.SESSION_SEARCH_DESCRIPTION):
        assert recall.RECALL_RULE in text
    rule = recall.RECALL_RULE.lower()
    assert "memory_tree and session_search" in rule and "not proof" in rule and "2+ word variants" in rule
    for bench in ("longmemeval", "locomo", "memoryagentbench", "archival", "benchmark"):
        assert bench not in rule
    assert "Saved facts only" in recall.MEMORY_NOTE_SHARED and "session_search" not in recall.MEMORY_NOTE_SHARED


def test_schema_gains_date_and_eight_chats(monkeypatch):
    schema = {"name": "session_search", "description": "x", "parameters": {"properties": {
        "query": {"type": "string", "description": "q"}, "limit": {"type": "integer", "description": "l"},
        "after": {"type": "string", "description": "a"}}}}
    monkeypatch.setattr(recall, "_session_search_schema", lambda: schema)
    assert recall.shape_session_search() is True
    props = schema["parameters"]["properties"]
    assert props["date"]["type"] == "string" and "search 8" in props["limit"]["description"]


def test_no_db_or_bad_schema_is_deferred(tmp_path, monkeypatch):
    _reset(monkeypatch)
    assert recall.has_past_chats(str(tmp_path / "none.db")) is False
    bad = tmp_path / "bad.db"
    sqlite3.connect(bad).close()
    assert recall.has_past_chats(str(bad)) is False


def test_flag_off_keeps_today_s_behaviour(monkeypatch):
    monkeypatch.delenv("VIXI_RECALL_R4H1", raising=False)
    assert recall.keep_direct() == frozenset()                       # nothing kept direct: session_search stays deferred
    assert recall.RECALL_RULE not in recall.MEMORY_NOTE_V0
    schema = {"description": "upstream", "parameters": {"properties": {
        "query": {"type": "string", "description": "upstream"}, "limit": {"type": "integer", "description": "upstream"},
        "after": {"type": "string", "description": "upstream"}}, "required": []}}
    monkeypatch.setattr(recall, "_session_search_schema", lambda: schema)
    assert recall.shape_session_search() is True
    assert schema["description"] == recall.SESSION_SEARCH_DESCRIPTION_V0
    assert "date" not in schema["parameters"]["properties"]
    assert schema["parameters"]["properties"]["limit"]["description"].startswith("Chats to return: search 3")
