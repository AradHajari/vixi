import sqlite3

from hermes_cloud.sessions import archived_sessions


def _db(home, rows):
    c = sqlite3.connect(home / "state.db")
    c.execute("CREATE TABLE sessions (id TEXT, title TEXT, source TEXT, started_at REAL, ended_at REAL, archived INT, hidden INT)")
    c.executemany("INSERT INTO sessions VALUES (?,?,?,?,?,?,?)", rows)
    c.commit()
    c.close()


def test_lists_only_archived_user_chats_newest_first(tmp_path):
    _db(tmp_path, [("a", "Old", "api_server", 1, 10, 1, 0), ("b", "New", "api_server", 5, 50, 1, 0),
                   ("c", "Live", "api_server", 6, None, 0, 0), ("d", "Helper", "subagent", 7, 70, 1, 0),
                   ("e", "Hidden", "api_server", 8, 80, 1, 1)])
    out = archived_sessions(tmp_path)
    assert [r["id"] for r in out] == ["b", "a"]
    assert out[0]["title"] == "New" and out[0]["archived"] is True and out[0]["last_active"] == 50.0


def test_missing_db_or_columns_is_empty(tmp_path):
    assert archived_sessions(tmp_path) == []
    c = sqlite3.connect(tmp_path / "state.db"); c.execute("CREATE TABLE sessions (id TEXT)"); c.commit(); c.close()
    assert archived_sessions(tmp_path) == []
