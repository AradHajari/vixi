"""SQLite flush helpers: WAL checkpoints before sleep and consistent copies for backups."""
from __future__ import annotations

import logging
import os
import sqlite3
from pathlib import Path

log = logging.getLogger("hermes_cloud.flush")

STAGING_DIRNAME = ".hermes-cloud/dbsnap"


# Top-level HERMES_HOME entries that hold user/tool data rather than Hermes state: their SQLite
# files (a user's app.db in a repo, browser profiles) are backed up as plain files, never touched.
SKIP_TOP = {"workspaces", "home", ".local", ".npm", ".cache", "cache", "sandboxes", "browser-profile",
            "browser-workspace", "node_modules", ".hermes-cloud", "installs", "logs"}
SQLITE_MAGIC = b"SQLite format 3\x00"


def hermes_databases(home: Path) -> list[Path]:
    """Every SQLite database Vixi keeps under ``home`` (state.db, kanban, cron/executions.db,
    response_store, profiles/*, plugin data...), excluding user workspaces and caches."""
    out: list[Path] = []
    for root, dirs, files in os.walk(home):
        if Path(root) == home:
            dirs[:] = [d for d in dirs if d not in SKIP_TOP]
        dirs[:] = [d for d in dirs if d not in ("node_modules", "__pycache__")
                   and not os.path.islink(os.path.join(root, d))]
        for f in files:
            if not f.endswith((".db", ".sqlite", ".sqlite3")):
                continue
            path = Path(root) / f
            if path.is_symlink() or not path.is_file():
                continue
            try:
                with open(path, "rb") as fh:
                    if fh.read(16) != SQLITE_MAGIC:
                        continue
            except OSError:
                continue
            out.append(path)
    return sorted(out)


def checkpoint(db: Path, timeout: float = 5.0) -> str:
    """``PRAGMA wal_checkpoint(TRUNCATE)``; returns a short status for logs/evidence."""
    try:
        conn = sqlite3.connect(str(db), timeout=timeout)
        try:
            conn.execute(f"PRAGMA busy_timeout={int(timeout * 1000)}")
            mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            if str(mode).lower() != "wal":
                return f"{mode}:skip"
            busy, log_frames, ckpt = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
            return "ok" if not busy else f"busy({ckpt}/{log_frames})"
        finally:
            conn.close()
    except sqlite3.Error as exc:
        return f"error:{exc}"


def checkpoint_all(home: Path) -> dict[str, str]:
    res = {str(db.relative_to(home)): checkpoint(db) for db in hermes_databases(home)}
    log.info("flush: checkpointed %s", res)
    return res


def snapshot_dbs(home: Path, dest: Path) -> dict[str, str]:
    """Write a transactionally consistent copy of every Hermes DB to ``dest/<relpath>`` using the
    SQLite online-backup API (safe while Hermes is writing). The live files are then excluded from
    the restic snapshot and ``hermes-restore`` moves these copies back into place."""
    dest.mkdir(parents=True, exist_ok=True)
    res: dict[str, str] = {}
    for db in hermes_databases(home):
        rel = db.relative_to(home)
        if str(rel).startswith(".hermes-cloud"):
            continue
        out = dest / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_name(out.name + ".tmp")
        tmp.unlink(missing_ok=True)
        try:
            src = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=10)
            dst = None
            try:
                dst = sqlite3.connect(str(tmp))
                src.backup(dst)
                dst.execute("PRAGMA journal_mode=DELETE")
            finally:
                if dst is not None:
                    dst.close()
                src.close()
            tmp.replace(out)
            res[str(rel)] = "ok"
        except sqlite3.Error as exc:
            tmp.unlink(missing_ok=True)
            res[str(rel)] = f"error:{exc}"
    return res
