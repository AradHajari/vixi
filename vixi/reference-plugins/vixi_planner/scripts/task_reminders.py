"""Vixi task reminders: the script of the "Vixi task reminders" routine.

Installed by the vixi-planner plugin as ``<HERMES_HOME>/scripts/vixi_task_reminders.py`` and run by
the routine scheduler every few minutes as a no-agent job: whatever it prints is delivered (a desktop
notification and the inbox, or the messaging channel the routine names). With nothing due it prints
the ``{"wakeAgent": false}`` gate: a silent run, and no model call when the routine pushes to the phone. Standard library only: it runs in its own process, without Hermes or the plugin loaded.
"""

from __future__ import annotations

import os
import sqlite3
import sys
from datetime import UTC, datetime
from pathlib import Path

MAX_LINES = 10
QUIET = '{"wakeAgent": false}'


def _home() -> Path:
    # The home whose scripts/ folder holds this file: under several profiles HERMES_HOME can name
    # the launch profile, not the one that owns the routine.
    here = Path(__file__).resolve().parent
    if here.name == "scripts":
        return here.parent
    return Path(os.environ.get("HERMES_HOME") or here.parent)


def _when(due: str) -> str:
    if not due:
        return ""
    if len(due) == 10:
        return " (due today)" if due == datetime.now().date().isoformat() else f" (due {due})"
    try:
        return f" (due {datetime.fromisoformat(due).strftime('%H:%M')})"
    except ValueError:
        return ""


def main(home: Path) -> int:
    db_path = home / "plugin-data" / "vixi-planner" / "data.db"
    if not db_path.is_file():
        print(QUIET)
        return 0
    now = datetime.now(UTC).isoformat(timespec="seconds")
    conn = sqlite3.connect(str(db_path), timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT id, title, due, remind_at FROM tasks WHERE status = 'open' AND remind_at IS NOT NULL "
            "AND remind_at <= ? AND (reminded_at IS NULL OR reminded_at < remind_at) ORDER BY remind_at",
            (now,)).fetchall()
        if not rows:
            print(QUIET)
            return 0
        lines = [f"• {r['title']}{_when(r['due'] or '')}" for r in rows[:MAX_LINES]]
        if len(rows) > MAX_LINES:
            lines.append(f"… and {len(rows) - MAX_LINES} more")
        header = "Task reminder" if len(rows) == 1 else f"{len(rows)} task reminders"
        sys.stdout.write(header + "\n" + "\n".join(lines) + "\n")
        sys.stdout.flush()
        conn.executemany("UPDATE tasks SET reminded_at = ? WHERE id = ?", [(now, r["id"]) for r in rows])
        conn.commit()
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(_home()))
