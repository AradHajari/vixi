"""Tests for PY-17 (vixi_events indexing, throttled pruning, thread-safe _RUNS_DB)."""
from __future__ import annotations

import importlib.util
import sqlite3
import threading
from pathlib import Path

PATCHES = Path(__file__).resolve().parents[3] / "images/hermes-user/patches"


def _load_vixi_events(name: str):
    spec = importlib.util.spec_from_file_location(name, PATCHES / "vixi_events.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_events_at_index_used_for_prune(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    ve = _load_vixi_events("ve_idx_test")
    j = ve.Journal("s1")
    try:
        plan = j.db.execute("EXPLAIN QUERY PLAN DELETE FROM events WHERE at < 0").fetchall()
        plan_text = " ".join(str(r[-1]) for r in plan)
        assert "idx_events_at" in plan_text, plan
    finally:
        j.close()
        ve.close_runs_db()


def test_journal_prune_is_throttled(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    ve = _load_vixi_events("ve_prune_test")
    deletes = 0
    real_connect = ve._connect

    class _CountingConn:
        def __init__(self, conn: sqlite3.Connection):
            self._conn = conn

        def execute(self, sql: str, *args, **kwargs):
            nonlocal deletes
            if sql.strip().upper().startswith("DELETE FROM EVENTS"):
                deletes += 1
            return self._conn.execute(sql, *args, **kwargs)

        def __enter__(self):
            return self._conn.__enter__()

        def __exit__(self, *a):
            return self._conn.__exit__(*a)

        def close(self):
            self._conn.close()

    monkeypatch.setattr(ve, "_connect", lambda: _CountingConn(real_connect()))
    journals = [ve.Journal(f"s{i}") for i in range(25)]
    for j in journals:
        j.close()
    assert deletes == 1, f"expected 1 pruned delete, got {deletes}"
    ve.close_runs_db()


def test_runs_db_concurrent_access_and_close(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    ve = _load_vixi_events("ve_thread_test")
    errors: list[BaseException] = []

    def worker(i: int):
        try:
            for k in range(20):
                ve.record_run(f"s_{i}_{k}", f"r_{i}_{k}", "running")
                ve.set_flag(f"s_{i}_{k}", f"r_{i}_{k}", "interrupted", "msg")
                assert ve.take_flag(f"s_{i}_{k}", f"r_{i}_{k}") == ("interrupted", "msg")
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors, errors
    ve.close_runs_db()
    assert ve._RUNS_DB is None
