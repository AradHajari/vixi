"""The plugin's SQLite database: ``<HERMES_HOME>/plugin-data/vixi-planner/data.db``.

Tables: ``tasks`` (the task list), ``cal_refs`` (short event ids the model and the UI use),
``cal_changes`` (the calendar undo journal), ``meta`` (sync cursors). The reminder script
(``scripts/task_reminders.py``) reads ``tasks`` with the standard library only, so the columns it
uses (``id``, ``title``, ``status``, ``remind_at``, ``reminded_at``, ``due``) must keep their names.
"""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path
from typing import Optional

DATA_NAME = "vixi-planner"
SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    due TEXT,                 -- YYYY-MM-DD, or an ISO datetime with offset when a time was given
    priority INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',   -- open | done | deleted
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    snoozed_until TEXT,       -- ISO datetime (UTC): hidden from Today and reminded again at this time
    remind_at TEXT,           -- ISO datetime (UTC) the reminder is due, or NULL
    reminded_at TEXT,         -- ISO datetime (UTC) the reminder last went out
    remote_service TEXT,
    remote_list TEXT,
    remote_id TEXT,
    synced_at TEXT
);
CREATE INDEX IF NOT EXISTS tasks_open ON tasks(status, due);
CREATE INDEX IF NOT EXISTS tasks_remind ON tasks(status, remind_at);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_remote ON tasks(remote_service, remote_id) WHERE remote_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS cal_refs (
    ref TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    calendar_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    start TEXT NOT NULL DEFAULT '',
    end TEXT NOT NULL DEFAULT '',
    seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cal_changes (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,       -- create | move | cancel | undo
    ref TEXT NOT NULL,
    summary TEXT NOT NULL,
    before TEXT,              -- JSON snapshot of the event before the change
    after TEXT,               -- JSON snapshot after
    undone_by TEXT
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""

_lock = threading.RLock()


def open_db(path: Optional[Path] = None) -> sqlite3.Connection:
    """Open (and create) the database; *path* is for tests and the reminder script."""
    if path is None:
        from plugins.plugin_storage import plugin_db
        conn = plugin_db(DATA_NAME)
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    with _lock:
        conn.executescript(SCHEMA)
        conn.execute("INSERT OR IGNORE INTO meta(key, value) VALUES ('schema', ?)", (str(SCHEMA_VERSION),))
        conn.commit()
    return conn


def get_meta(conn: sqlite3.Connection, key: str, default: str = "") -> str:
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    with _lock:
        conn.execute("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                     (key, value))
        conn.commit()


def write_lock() -> threading.RLock:
    return _lock
