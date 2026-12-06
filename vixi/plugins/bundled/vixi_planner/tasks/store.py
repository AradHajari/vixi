"""The task list, stored in this Vixi's own database (works with no account connected)."""

from __future__ import annotations

import sqlite3
import uuid
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import Any, Callable, Optional

from ..connectors import SERVICE_LABELS
from ..db import write_lock
from ..timeutil import is_date_only, parse_date, parse_when

VIEWS = ("today", "upcoming", "overdue", "all", "done")
TITLE_MAX = 500
NOTES_MAX = 8000


class TaskError(ValueError):
    """Something the user or model can fix: an unknown id, an unreadable date."""


def _utc_now(clock: Callable[[], datetime]) -> datetime:
    return clock().astimezone(UTC)


def _iso_utc(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat(timespec="seconds")


class TaskStore:
    def __init__(self, db: sqlite3.Connection, tz: tzinfo, *, reminder_time: time = time(9),
                 clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self.db = db
        self.tz = tz
        self.reminder_time = reminder_time
        self.clock = clock

    # ---- normalising -------------------------------------------------------------------------------

    def normalize_due(self, value: Optional[str]) -> Optional[str]:
        """``YYYY-MM-DD`` stays a day; a time becomes ISO with the user's offset; empty clears it."""
        text = str(value or "").strip()
        if not text:
            return None
        if is_date_only(text):
            return parse_date(text).isoformat()
        try:
            return parse_when(text, self.tz).astimezone(self.tz).isoformat(timespec="minutes")
        except ValueError as exc:
            raise TaskError(str(exc)) from None

    def due_moment(self, due: Optional[str]) -> Optional[datetime]:
        """When a due value is reached: its time, or the reminder time on its day."""
        if not due:
            return None
        if is_date_only(due):
            return datetime.combine(parse_date(due), self.reminder_time, tzinfo=self.tz)
        return datetime.fromisoformat(due)

    def _remind_at(self, due: Optional[str], snoozed_until: Optional[str]) -> Optional[str]:
        if snoozed_until:
            return snoozed_until
        moment = self.due_moment(due)
        return _iso_utc(moment) if moment else None

    def _due_day(self, due: Optional[str]) -> Optional[date]:
        if not due:
            return None
        return parse_date(due) if is_date_only(due) else datetime.fromisoformat(due).astimezone(self.tz).date()

    # ---- reads -------------------------------------------------------------------------------------

    def get(self, task_id: str) -> sqlite3.Row:
        row = self.db.execute("SELECT * FROM tasks WHERE id = ? AND status != 'deleted'", (str(task_id).strip(),)).fetchone()
        if row is None:
            raise TaskError(f"no task {task_id!r}; task_list shows the ids")
        return row

    def to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        now = _utc_now(self.clock)
        today = now.astimezone(self.tz).date()
        due = row["due"]
        moment = self.due_moment(due)
        out: dict[str, Any] = {"id": row["id"], "title": row["title"], "status": row["status"],
                               "priority": row["priority"], "due": due}
        if row["notes"]:
            out["notes"] = row["notes"]
        if row["status"] == "open" and due:
            day = self._due_day(due)
            out["overdue"] = bool((moment and not is_date_only(due) and moment < now) or (day and day < today))
            out["due_today"] = day == today
        if row["snoozed_until"]:
            snoozed = datetime.fromisoformat(row["snoozed_until"])
            if snoozed > now:
                out["snoozed_until"] = snoozed.astimezone(self.tz).isoformat(timespec="minutes")
        if row["completed_at"]:
            out["completed_at"] = row["completed_at"]
        if row["remote_service"]:
            out["synced_with"] = SERVICE_LABELS.get(row["remote_service"], row["remote_service"])
        return out

    def list(self, view: str = "today", *, limit: int = 200) -> list[dict[str, Any]]:
        if view not in VIEWS:
            raise TaskError(f"view must be one of {', '.join(VIEWS)}")
        now = _utc_now(self.clock)
        today = now.astimezone(self.tz).date()
        status = "done" if view == "done" else "open"
        rows = self.db.execute("SELECT * FROM tasks WHERE status = ? ORDER BY completed_at DESC, created_at",
                               (status,)).fetchall()
        out = []
        for row in rows:
            snoozed = row["snoozed_until"] and datetime.fromisoformat(row["snoozed_until"]) > now
            day = self._due_day(row["due"])
            if view == "today" and (snoozed or day is None or day > today):
                continue
            if view == "upcoming" and (day is None or day <= today):
                continue
            if view == "overdue" and (snoozed or not self.to_dict(row).get("overdue")):
                continue
            out.append(self.to_dict(row))
        if view != "done":
            out.sort(key=lambda t: (t["due"] is None, self._sort_due(t["due"]), -int(t["priority"] or 0)))
        return out[:limit]

    def _sort_due(self, due: Optional[str]) -> str:
        moment = self.due_moment(due)
        return _iso_utc(moment) if moment else ""

    def counts(self) -> dict[str, int]:
        return {view: len(self.list(view)) for view in ("today", "overdue", "upcoming", "all")}

    # ---- writes ------------------------------------------------------------------------------------

    def add(self, title: str, *, due: Optional[str] = None, notes: str = "", priority: int = 0,
            remote: Optional[tuple[str, str, str]] = None) -> dict[str, Any]:
        title = " ".join(str(title or "").split())[:TITLE_MAX]
        if not title:
            raise TaskError("a task needs a title")
        due_n = self.normalize_due(due)
        now = _iso_utc(_utc_now(self.clock))
        task_id = "t_" + uuid.uuid4().hex[:8]
        service, remote_list, remote_id = remote or (None, None, None)
        with write_lock():
            self.db.execute(
                "INSERT INTO tasks(id, title, notes, due, priority, status, created_at, updated_at, remind_at, "
                "remote_service, remote_list, remote_id, synced_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)",
                (task_id, title, str(notes or "")[:NOTES_MAX], due_n, _priority(priority), now, now,
                 self._remind_at(due_n, None), service, remote_list, remote_id, now if remote else None))
            self.db.commit()
        return self.to_dict(self.get(task_id))

    def update(self, task_id: str, **fields: Any) -> dict[str, Any]:
        row = self.get(task_id)
        sets: dict[str, Any] = {}
        if "title" in fields and fields["title"] is not None:
            title = " ".join(str(fields["title"]).split())[:TITLE_MAX]
            if not title:
                raise TaskError("a task needs a title")
            sets["title"] = title
        if "notes" in fields and fields["notes"] is not None:
            sets["notes"] = str(fields["notes"])[:NOTES_MAX]
        if "priority" in fields and fields["priority"] is not None:
            sets["priority"] = _priority(fields["priority"])
        if "due" in fields:
            sets["due"] = self.normalize_due(fields["due"])
            sets["snoozed_until"] = None
            sets["remind_at"] = self._remind_at(sets["due"], None)
            sets["reminded_at"] = None
        if not sets:
            return self.to_dict(row)
        return self._write(row["id"], sets, touch=not fields.get("_from_sync"))

    def complete(self, task_id: str, done: bool = True, *, _from_sync: bool = False) -> dict[str, Any]:
        row = self.get(task_id)
        now = _iso_utc(_utc_now(self.clock))
        sets = {"status": "done", "completed_at": now} if done else {"status": "open", "completed_at": None}
        if row["status"] == sets["status"]:
            return self.to_dict(row)
        return self._write(row["id"], sets, touch=not _from_sync)

    def snooze(self, task_id: str, until: datetime) -> dict[str, Any]:
        row = self.get(task_id)
        if row["status"] != "open":
            raise TaskError("only an open task can be snoozed")
        if until <= _utc_now(self.clock):
            raise TaskError("snooze until a time in the future")
        until_s = _iso_utc(until)
        return self._write(row["id"], {"snoozed_until": until_s, "remind_at": until_s, "reminded_at": None}, touch=False)

    def delete(self, task_id: str) -> None:
        row = self.get(task_id)
        self._write(row["id"], {"status": "deleted"})

    def _write(self, task_id: str, sets: dict[str, Any], *, touch: bool = True) -> dict[str, Any]:
        if touch:
            sets = {**sets, "updated_at": _iso_utc(_utc_now(self.clock))}
        cols = ", ".join(f"{k} = ?" for k in sets)
        with write_lock():
            self.db.execute(f"UPDATE tasks SET {cols} WHERE id = ?", (*sets.values(), task_id))
            self.db.commit()
        row = self.db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        return self.to_dict(row)

    def due_reminders(self) -> list[sqlite3.Row]:
        """Open tasks whose reminder time has come and that were not reminded for it yet."""
        now = _iso_utc(_utc_now(self.clock))
        return self.db.execute(
            "SELECT * FROM tasks WHERE status = 'open' AND remind_at IS NOT NULL AND remind_at <= ? "
            "AND (reminded_at IS NULL OR reminded_at < remind_at) ORDER BY remind_at", (now,)).fetchall()


def _priority(value: Any) -> int:
    try:
        return max(0, min(3, int(value)))
    except (TypeError, ValueError):
        raise TaskError("priority is 0 (none) to 3 (high)") from None


def snooze_target(value: str, tz: tzinfo, now: datetime, at: time = time(9)) -> datetime:
    """``until`` as a time, a day or ``tomorrow`` (at *at*, the reminder time), or a span (``2h``, ``1d``)."""
    from ..timeutil import parse_duration

    text = str(value or "").strip()
    if not text:
        return now + timedelta(days=1)
    try:
        return now + parse_duration(text)
    except ValueError:
        pass
    if text.lower() == "tomorrow":
        return datetime.combine(now.astimezone(tz).date() + timedelta(days=1), at, tzinfo=tz)
    if is_date_only(text):
        return datetime.combine(parse_date(text), at, tzinfo=tz)
    return parse_when(text, tz)
