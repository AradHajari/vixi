"""Study plans: fit the work into the days available, earliest deadline first.

Each task has minutes and an optional deadline (an exam date or an assignment's due date). Days get at
most ``minutes_per_day``; a task is split across days when it does not fit; tasks that cannot be finished
before their deadline are reported, never silently dropped. Reviews of the user's flashcards are added
each day when cards are due. The output can also be written as an iCalendar file.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone, UTC
from typing import Any, Optional

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}")


class PlanError(ValueError):
    pass


@dataclass
class Task:
    title: str
    minutes: int
    deadline: Optional[date]
    topic: str = ""
    source: str = ""


def parse_date(value: Any) -> Optional[date]:
    if not value:
        return None
    text = str(value)
    if not _DATE.match(text):
        raise PlanError(f"dates are YYYY-MM-DD, got {value!r}")
    return date.fromisoformat(text[:10])


def tasks_from(items: Any) -> list[Task]:
    if not isinstance(items, list):
        raise PlanError("items must be a list")
    out = []
    for raw in items[:200]:
        if not isinstance(raw, dict) or not str(raw.get("title") or "").strip():
            raise PlanError("each item needs a title")
        minutes = int(raw.get("minutes") or 30)
        if not 5 <= minutes <= 24 * 60:
            raise PlanError("item minutes must be between 5 and 1440")
        out.append(Task(str(raw["title"]).strip()[:200], minutes, parse_date(raw.get("due")),
                        str(raw.get("topic") or "")[:80], str(raw.get("source") or "")[:40]))
    return out


def build(tasks: list[Task], *, start: date, minutes_per_day: int, end: Optional[date] = None,
          rest_days: tuple[int, ...] = (), review_minutes: int = 0) -> dict[str, Any]:
    """Schedule *tasks* from *start*. ``rest_days`` are weekday numbers (Mon=0) left free."""
    if not 15 <= minutes_per_day <= 12 * 60:
        raise PlanError("minutes_per_day must be between 15 and 720")
    deadlines = [t.deadline for t in tasks if t.deadline]
    last = end or (max(deadlines) if deadlines else start + timedelta(days=13))
    if last < start:
        raise PlanError("every deadline is in the past")
    if (last - start).days > 180:
        last = start + timedelta(days=180)

    days: dict[date, list[dict[str, Any]]] = {}
    free: dict[date, int] = {}
    d = start
    while d <= last:
        if d.weekday() not in rest_days:
            days[d] = []
            free[d] = minutes_per_day
            if review_minutes:
                take = min(review_minutes, minutes_per_day)
                days[d].append({"title": "Review due flashcards", "minutes": take, "kind": "review"})
                free[d] -= take
        d += timedelta(days=1)

    ordered = sorted(enumerate(tasks), key=lambda it: (it[1].deadline or date.max, it[0]))
    unfinished = []
    for _, task in ordered:
        left = task.minutes
        # work ends the day BEFORE a deadline (the due day itself is for submitting / the exam)
        stop = (task.deadline - timedelta(days=1)) if task.deadline else last
        for day in sorted(days):
            if day > stop or left <= 0:
                break
            if free[day] <= 0:
                continue
            take = min(left, free[day])
            entry = {"title": task.title, "minutes": take, "kind": "work"}
            if take < task.minutes:
                entry["part"] = True
            if task.topic:
                entry["topic"] = task.topic
            if task.deadline:
                entry["due"] = task.deadline.isoformat()
            days[day].append(entry)
            free[day] -= take
            left -= take
        if left > 0:
            unfinished.append({"title": task.title, "minutes_short": left,
                               "due": task.deadline.isoformat() if task.deadline else None})
    schedule = [{"date": d.isoformat(), "weekday": d.strftime("%a"), "sessions": s,
                 "minutes": sum(x["minutes"] for x in s)} for d, s in sorted(days.items()) if s]
    return {"from": start.isoformat(), "to": last.isoformat(), "minutes_per_day": minutes_per_day,
            "days": schedule, "unfinished": unfinished,
            "total_minutes": sum(t.minutes for t in tasks)}


def _ics_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def to_ics(plan: dict[str, Any], *, title: str, start_hour: int = 17) -> str:
    """One all-day-free timed event per day (from *start_hour* local time, floating)."""
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vixi//Study plan//EN", "CALSCALE:GREGORIAN"]
    for i, day in enumerate(plan["days"]):
        d = date.fromisoformat(day["date"])
        begin = datetime(d.year, d.month, d.day, start_hour)
        finish = begin + timedelta(minutes=day["minutes"])
        body = "\n".join(f"{s['minutes']} min — {s['title']}" for s in day["sessions"])
        lines += ["BEGIN:VEVENT", f"UID:vixi-study-{d.isoformat()}-{i}@tavix.dev", f"DTSTAMP:{stamp}",
                  f"DTSTART:{begin:%Y%m%dT%H%M%S}", f"DTEND:{finish:%Y%m%dT%H%M%S}",
                  f"SUMMARY:{_ics_escape(title)}", f"DESCRIPTION:{_ics_escape(body)}", "END:VEVENT"]
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"
