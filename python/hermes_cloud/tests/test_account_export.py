# "Download your data", instance half: chats from state.db (read-only), memory, learned skills, workspace file index.
import io
import json
import sqlite3
import zipfile
from pathlib import Path

from hermes_cloud import account_export


class FakeKnowledge:
    def export(self, fmt):
        if fmt == "json":
            return "m.json", json.dumps({"memory": [], "skills": [{"path": "cooking/pasta", "text": "# Pasta\nBoil water."}]}).encode(), "application/json"
        return "m.md", b"# What Vixi knows about you\n", "text/markdown"


def make_home(tmp_path: Path) -> Path:
    c = sqlite3.connect(tmp_path / "state.db")
    c.executescript("""
        CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, title TEXT, started_at REAL, ended_at REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL, tool_name TEXT);
    """)
    c.execute("INSERT INTO sessions VALUES ('s1', 'api', 'Trip to Lisbon', 1760000000, NULL)")
    c.execute("INSERT INTO sessions VALUES ('s2', 'api', NULL, 1760100000, NULL)")
    c.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s1', 'user', 'Plan a QA trip', 1760000001)")
    c.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s1', 'assistant', 'Here is a plan', 1760000002)")
    c.execute("INSERT INTO messages (session_id, role, content, timestamp, tool_name) VALUES ('s2', 'tool', 'ok', 1760100001, 'terminal')")
    c.commit()
    c.close()
    (tmp_path / "workspaces" / "proj").mkdir(parents=True)
    (tmp_path / "workspaces" / "proj" / "notes.txt").write_text("hello")
    return tmp_path


def test_zip_has_chats_memory_skills_and_file_index(tmp_path):
    home = make_home(tmp_path)
    status, headers, body = account_export.handle(home, FakeKnowledge())
    assert status == 200 and headers["content-type"] == "application/zip"
    z = zipfile.ZipFile(io.BytesIO(body))
    names = z.namelist()
    chats = [n for n in names if n.startswith("chats/")]
    assert len([n for n in chats if n.endswith(".json")]) == 2 and len([n for n in chats if n.endswith(".md")]) == 2
    lisbon = next(n for n in chats if "trip-to-lisbon" in n and n.endswith(".json"))
    rec = json.loads(z.read(lisbon))
    assert [m["role"] for m in rec["messages"]] == ["user", "assistant"]
    assert rec["messages"][0]["timestamp"].endswith("Z")
    md = z.read(lisbon.replace(".json", ".md")).decode()
    assert "**You**" in md and "Plan a QA trip" in md
    assert "memory/memory.md" in names and "memory/memory.json" in names
    assert z.read("skills/learned/cooking-pasta.md").decode().startswith("# Pasta")
    idx = json.loads(z.read("files/index.json"))
    assert idx == [{"path": "proj/notes.txt", "size": 5, "modified": idx[0]["modified"]}]
    assert "TRUNCATED.txt" not in names


def test_no_state_db_and_size_cap(tmp_path, monkeypatch):
    status, _, body = account_export.handle(tmp_path, None)
    assert status == 200
    assert zipfile.ZipFile(io.BytesIO(body)).namelist() == ["files/index.json"]
    home = make_home(tmp_path)
    monkeypatch.setattr(account_export, "MAX_UNCOMPRESSED", 10)
    z = zipfile.ZipFile(io.BytesIO(account_export.export_account(home, None)))
    names = z.namelist()
    assert "TRUNCATED.txt" in names
    assert [n for n in names if n.startswith("chats/")] == ["chats/not_included.json"]
    note = z.read("TRUNCATED.txt").decode()
    assert "Trip to Lisbon" in note and "Untitled chat" in note and "support" not in note.lower()
    assert [c["id"] for c in json.loads(z.read("chats/not_included.json"))] == ["s2", "s1"]  # newest first


def test_skips_a_chat_that_does_not_fit_and_keeps_smaller_ones(tmp_path, monkeypatch):
    home = make_home(tmp_path)
    c = sqlite3.connect(home / "state.db")
    c.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s2', 'user', ?, 1760100002)", ("x" * 5000,))
    c.commit()
    c.close()
    monkeypatch.setattr(account_export, "MAX_UNCOMPRESSED", 3000)
    z = zipfile.ZipFile(io.BytesIO(account_export.export_account(home, None)))
    names = z.namelist()
    assert any("trip-to-lisbon" in n for n in names)  # older but small: still included
    assert [c["id"] for c in json.loads(z.read("chats/not_included.json"))] == ["s2"]
