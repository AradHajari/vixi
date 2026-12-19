"""One calendar over every connected account: listing, free time, writes with an undo journal.

Events and calendars get short ids (``ev_…``, ``cal_…``) the model and the UI pass back; the full
provider reference lives in ``cal_refs``. Every write is journalled in ``cal_changes`` with the
event before and after, so ``undo`` can put it back.
"""

from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import Any, Callable, Optional

from ..connectors import SERVICE_LABELS, ConnectorError, Connectors
from ..db import write_lock
from ..timeutil import iso, label, parse_hours
from .model import CalendarInfo, CalendarProvider, Event, EventDraft

logger = logging.getLogger(__name__)

CALENDAR_SERVICES = ("google-calendar", "microsoft-calendar", "caldav")
MAX_RANGE = timedelta(days=62)


def short_ref(prefix: str, *parts: str) -> str:
    digest = hashlib.sha1("\x1f".join(parts).encode("utf-8")).hexdigest()
    return f"{prefix}_{digest[:8]}"


def make_provider(service: str, conn: Any, tz: tzinfo) -> CalendarProvider:
    if service == "google-calendar":
        from .google import GoogleCalendar
        return GoogleCalendar(conn, tz)
    if service == "microsoft-calendar":
        from .microsoft import MicrosoftCalendar
        return MicrosoftCalendar(conn, tz)
    if service == "caldav":
        from .caldav import CalDAVCalendar
        return CalDAVCalendar(conn, tz)
    raise ValueError(f"unknown calendar service {service!r}")


class CalendarError(ValueError):
    """A request the user or model can fix (unknown id, bad time, read-only calendar)."""


@dataclass
class _Cal:
    ref: str
    info: CalendarInfo
    provider: CalendarProvider


class CalendarService:
    def __init__(self, connectors: Connectors, db: sqlite3.Connection, tz: tzinfo, *,
                 settings: Callable[[str, Any], Any] = lambda key, default: default,
                 clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self.connectors = connectors
        self.db = db
        self.tz = tz
        self.setting = settings
        self.clock = clock
        self._providers: Optional[dict[str, CalendarProvider]] = None

    # ---- accounts and calendars ---------------------------------------------------------------------

    def providers(self) -> dict[str, CalendarProvider]:
        if self._providers is None:
            found: dict[str, CalendarProvider] = {}
            for service in CALENDAR_SERVICES:
                conn = self.connectors.get(service)
                if conn is None:
                    continue
                try:
                    found[service] = make_provider(service, conn, self.tz)
                except ConnectorError as exc:
                    logger.info("calendar %s unusable: %s", service, exc)
            self._providers = found
        return self._providers

    def connected(self) -> list[dict[str, str]]:
        return [{"service": s, "label": SERVICE_LABELS[s], "source": p.conn.source}
                for s, p in self.providers().items()]

    def _calendars(self, errors: list[str]) -> list[_Cal]:
        out: list[_Cal] = []
        for service, provider in self.providers().items():
            try:
                infos = provider.list_calendars()
            except ConnectorError as exc:
                errors.append(str(exc))
                continue
            for info in infos:
                ref = short_ref("cal", service, info.id)
                self._remember(ref, service, info.id, "", info.name, "", "")
                out.append(_Cal(ref, info, provider))
        return out

    def list_calendars(self) -> dict[str, Any]:
        errors: list[str] = []
        cals = self._calendars(errors)
        return {"calendars": [self._cal_dict(c) for c in cals], "connected": self.connected(), "errors": errors}

    def _cal_dict(self, c: _Cal) -> dict[str, Any]:
        return {"id": c.ref, "name": c.info.name, "source": SERVICE_LABELS[c.info.service], "service": c.info.service,
                "primary": c.info.primary, "writable": c.info.writable, "color": c.info.color,
                "account": c.info.account}

    def _pick_calendars(self, calendar: str, errors: list[str]) -> list[_Cal]:
        cals = self._calendars(errors)
        if not calendar:
            return cals
        wanted = calendar.strip().lower()
        picked = [c for c in cals if c.ref == wanted or c.info.name.lower() == wanted]
        if not picked:
            raise CalendarError(f"no calendar {calendar!r}; calendar_list_calendars lists them")
        return picked

    def _target_calendar(self, calendar: str, errors: list[str]) -> _Cal:
        cals = [c for c in self._calendars(errors) if c.info.writable]
        if not cals:
            raise CalendarError("no calendar this Vixi can write to is connected" +
                                (f" ({'; '.join(errors)})" if errors else ""))
        wanted = (calendar or str(self.setting("default_calendar", "") or "")).strip().lower()
        if wanted:
            for c in cals:
                if c.ref == wanted or c.info.name.lower() == wanted:
                    return c
            if calendar:
                raise CalendarError(f"no writable calendar {calendar!r}; calendar_list_calendars lists them")
        return next((c for c in cals if c.info.primary), cals[0])

    # ---- reading -------------------------------------------------------------------------------------

    def events(self, start: datetime, end: datetime, *, calendar: str = "", query: str = "") -> dict[str, Any]:
        if end <= start:
            raise CalendarError("the end of the range must be after its start")
        if end - start > MAX_RANGE:
            raise CalendarError("ask for at most 62 days at a time")
        errors: list[str] = []
        found: list[tuple[_Cal, Event]] = []
        for cal in self._pick_calendars(calendar, errors):
            try:
                for ev in cal.provider.list_events(cal.info.id, start, end):
                    found.append((cal, ev))
            except ConnectorError as exc:
                errors.append(f"{cal.info.name}: {exc}")
        if query:
            q = query.lower()
            found = [(c, e) for c, e in found if q in e.title.lower() or q in e.location.lower()
                     or q in e.description.lower()]
        found.sort(key=lambda ce: (ce[1].start.astimezone(UTC), ce[1].title))
        return {"range": {"start": iso(start), "end": iso(end)}, "timezone": getattr(self.tz, "key", ""),
                "events": [self._event_dict(c, e) for c, e in found], "errors": errors}

    def _event_dict(self, cal: _Cal, ev: Event) -> dict[str, Any]:
        ref = short_ref("ev", ev.service, ev.calendar_id, ev.id)
        self._remember(ref, ev.service, ev.calendar_id, ev.id, ev.title, ev.start.isoformat(), ev.end.isoformat())
        out: dict[str, Any] = {
            "id": ref, "title": ev.title, "start": iso(ev.start.astimezone(self.tz)), "end": iso(ev.end.astimezone(self.tz)),
            "all_day": ev.all_day, "calendar": cal.info.name, "calendar_id": cal.ref,
            "source": SERVICE_LABELS[ev.service], "busy": ev.busy, "color": cal.info.color}
        if ev.all_day:
            out["start"], out["end"] = ev.start.date().isoformat(), ev.end.date().isoformat()
        for key in ("location", "link"):
            if getattr(ev, key):
                out[key] = getattr(ev, key)
        if ev.attendees:
            out["attendees"] = ev.attendees[:20]
        if ev.recurring:
            out["recurring"] = True
        if ev.status == "tentative":
            out["tentative"] = True
        return out

    def free_time(self, duration: timedelta, start: datetime, end: datetime, *, limit: int = 5,
                  hours: str = "", weekends: bool = False, calendar: str = "") -> dict[str, Any]:
        if duration <= timedelta(0) or duration > timedelta(hours=12):
            raise CalendarError("the duration must be between 1 minute and 12 hours")
        if end - start > MAX_RANGE:
            raise CalendarError("search at most 62 days at a time")
        now = self.clock().astimezone(self.tz)
        start = max(start, now)
        errors: list[str] = []
        busy: list[tuple[datetime, datetime]] = []
        for cal in self._pick_calendars(calendar, errors):
            try:
                for ev in cal.provider.list_events(cal.info.id, start, end):
                    if ev.busy and not ev.all_day:
                        busy.append((ev.start, ev.end))
            except ConnectorError as exc:
                errors.append(f"{cal.info.name}: {exc}")
        work_start, work_end = parse_hours(hours or str(self.setting("working_hours", "09:00-18:00")))
        slots = find_slots(busy, start, end, duration, work_start, work_end, self.tz, weekends=weekends,
                           limit=max(1, min(int(limit or 5), 20)))
        return {"duration_minutes": int(duration.total_seconds() // 60), "timezone": getattr(self.tz, "key", ""),
                "slots": [{"start": iso(s), "end": iso(e), "label": f"{label(s, self.tz)}–{label(e, self.tz, with_day=False)}"}
                          for s, e in slots], "errors": errors,
                "note": "" if self.providers() else "No calendar is connected, so every slot looks free."}

    # ---- writing -------------------------------------------------------------------------------------

    def create(self, draft: EventDraft, *, calendar: str = "") -> dict[str, Any]:
        if draft.end <= draft.start and not draft.all_day:
            raise CalendarError("the event must end after it starts")
        errors: list[str] = []
        cal = self._target_calendar(calendar, errors)
        ev = cal.provider.create_event(cal.info.id, draft)
        out = self._event_dict(cal, ev)
        change = self._journal("create", out["id"], f"Created “{ev.title}” {self._when(ev)}", None, ev)
        return {"created": out, "change_id": change, "undo": "calendar_undo can remove it again"}

    def move(self, ref: str, start: datetime, end: Optional[datetime]) -> dict[str, Any]:
        cal, ev = self._resolve(ref)
        if end is None:
            end = start + (ev.end - ev.start)
        if end <= start:
            raise CalendarError("the event must end after it starts")
        before = ev
        moved = cal.provider.move_event(ev, start, end)
        out = self._event_dict(cal, moved)
        change = self._journal("move", out["id"], f"Moved “{ev.title}” from {self._when(before)} to {self._when(moved)}",
                               before, moved)
        return {"moved": out, "change_id": change, "undo": "calendar_undo puts it back"}

    def cancel(self, ref: str) -> dict[str, Any]:
        cal, ev = self._resolve(ref)
        cal.provider.delete_event(ev)
        change = self._journal("cancel", ref, f"Cancelled “{ev.title}” {self._when(ev)}", ev, None)
        note = " Guests were told it is cancelled." if ev.attendees else ""
        return {"cancelled": {"id": ref, "title": ev.title}, "change_id": change,
                "undo": "calendar_undo restores it" + note}

    def undo(self, change_id: str = "") -> dict[str, Any]:
        with write_lock():
            if change_id:
                row = self.db.execute("SELECT * FROM cal_changes WHERE id = ?", (change_id,)).fetchone()
            else:
                row = self.db.execute("SELECT * FROM cal_changes WHERE undone_by IS NULL AND kind != 'undo' "
                                      "ORDER BY at DESC, rowid DESC LIMIT 1").fetchone()
        if row is None:
            raise CalendarError("there is no calendar change to undo" if not change_id else f"no change {change_id!r}")
        if row["undone_by"]:
            raise CalendarError("that change was already undone")
        if row["kind"] == "undo":
            raise CalendarError("an undo cannot be undone; make the change again instead")
        before = Event.from_snapshot(json.loads(row["before"])) if row["before"] else None
        after = Event.from_snapshot(json.loads(row["after"])) if row["after"] else None
        provider = self.providers().get((before or after).service)  # type: ignore[union-attr]
        if provider is None:
            raise CalendarError(f"{SERVICE_LABELS[(before or after).service]} is no longer connected")  # type: ignore[union-attr]
        kind = row["kind"]
        if kind == "create" and after is not None:
            current = provider.get_event(after.calendar_id, after.id) or after
            provider.delete_event(current)
            summary = f"Removed “{after.title}” again"
        elif kind == "move" and before is not None and after is not None:
            current = provider.get_event(after.calendar_id, after.id) or after
            provider.move_event(current, before.start, before.end)
            summary = f"Moved “{before.title}” back to {self._when(before)}"
        elif kind == "cancel" and before is not None:
            restored = self._restore(provider, before)
            new_ref = short_ref("ev", restored.service, restored.calendar_id, restored.id)
            self._remember(new_ref, restored.service, restored.calendar_id, restored.id, restored.title,
                           restored.start.isoformat(), restored.end.isoformat())
            summary = f"Restored “{before.title}” {self._when(before)}"
        else:
            raise CalendarError("this change cannot be undone")
        undo_id = self._journal("undo", row["ref"], summary, after, before)
        with write_lock():
            self.db.execute("UPDATE cal_changes SET undone_by = ? WHERE id = ?", (undo_id, row["id"]))
            self.db.commit()
        return {"undone": row["id"], "summary": summary}

    def changes(self, limit: int = 20) -> list[dict[str, Any]]:
        rows = self.db.execute("SELECT id, at, kind, ref, summary, undone_by FROM cal_changes ORDER BY at DESC, rowid DESC LIMIT ?",
                               (limit,)).fetchall()
        return [{"id": r["id"], "at": r["at"], "kind": r["kind"], "event_id": r["ref"], "summary": r["summary"],
                 "undone": bool(r["undone_by"])} for r in rows]

    @staticmethod
    def _restore(provider: CalendarProvider, before: Event) -> Event:
        restore = getattr(provider, "restore", None)
        if callable(restore):
            return restore(before)
        if before.service == "google-calendar":
            try:  # Google keeps a cancelled event: confirming it again restores it with its id and guests
                data = provider.conn.json("PATCH", f"https://www.googleapis.com/calendar/v3/calendars/"  # type: ignore[attr-defined]
                                          f"{_q(before.calendar_id)}/events/{_q(before.id)}", json={"status": "confirmed"})
                return provider._event(before.calendar_id, data) or before  # type: ignore[attr-defined]
            except ConnectorError:
                pass
        return provider.create_event(before.calendar_id, EventDraft(before.title, before.start, before.end,
                                                                    before.all_day, before.location,
                                                                    before.description, before.attendees))

    # ---- refs and journal ----------------------------------------------------------------------------

    def _remember(self, ref: str, service: str, calendar_id: str, event_id: str, title: str, start: str, end: str) -> None:
        with write_lock():
            self.db.execute(
                "INSERT INTO cal_refs(ref, service, calendar_id, event_id, title, start, end, seen_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(ref) DO UPDATE SET title = excluded.title, "
                "start = excluded.start, end = excluded.end, event_id = excluded.event_id, seen_at = excluded.seen_at",
                (ref, service, calendar_id, event_id, title, start, end, self.clock().isoformat()))
            self.db.commit()

    def lookup(self, ref: str) -> Optional[sqlite3.Row]:
        return self.db.execute("SELECT * FROM cal_refs WHERE ref = ?", (str(ref or "").strip(),)).fetchone()

    def _resolve(self, ref: str) -> tuple[_Cal, Event]:
        row = self.lookup(ref)
        if row is None or not row["event_id"]:
            raise CalendarError(f"unknown event id {ref!r}; list events first (calendar_list_events)")
        provider = self.providers().get(row["service"])
        if provider is None:
            raise CalendarError(f"{SERVICE_LABELS.get(row['service'], row['service'])} is not connected any more")
        ev = provider.get_event(row["calendar_id"], row["event_id"])
        if ev is None:
            raise CalendarError(f"“{row['title']}” is not on the calendar any more")
        cal_row = self.db.execute("SELECT title FROM cal_refs WHERE ref = ?",
                                  (short_ref("cal", row["service"], row["calendar_id"]),)).fetchone()
        info = CalendarInfo(row["service"], row["calendar_id"], cal_row["title"] if cal_row else "")
        return _Cal(short_ref("cal", row["service"], row["calendar_id"]), info, provider), ev

    def _journal(self, kind: str, ref: str, summary: str, before: Optional[Event], after: Optional[Event]) -> str:
        change_id = "chg_" + uuid.uuid4().hex[:10]
        with write_lock():
            self.db.execute("INSERT INTO cal_changes(id, at, kind, ref, summary, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)",
                            (change_id, self.clock().isoformat(timespec="microseconds"), kind, ref, summary,
                             json.dumps(before.snapshot()) if before else None,
                             json.dumps(after.snapshot()) if after else None))
            self.db.commit()
        return change_id

    def _when(self, ev: Event) -> str:
        if ev.all_day:
            return ev.start.strftime("%a %d %b") + " (all day)"
        return f"{label(ev.start, self.tz)}–{label(ev.end, self.tz, with_day=False)}"

    def describe(self, tool: str, args: dict[str, Any]) -> str:
        """One line for the approval prompt, from what is already known (no network)."""
        def known(ref: str) -> str:
            row = self.lookup(ref)
            if row is None:
                return f"event {ref}"
            try:
                return f"“{row['title']}” ({label(datetime.fromisoformat(row['start']), self.tz)})"
            except ValueError:
                return f"“{row['title']}”"
        if tool == "calendar_create_event":
            when = args.get("start", "")
            return f"Add “{args.get('title', '')}” to your calendar at {when}" + (
                f" and invite {', '.join(args.get('attendees') or [])}" if args.get("attendees") else "")
        if tool == "calendar_move_event":
            return f"Move {known(str(args.get('event_id', '')))} to {args.get('start', '')}"
        if tool == "calendar_cancel_event":
            return f"Cancel {known(str(args.get('event_id', '')))}"
        if tool == "calendar_undo":
            return "Undo your last calendar change" if not args.get("change_id") else f"Undo calendar change {args['change_id']}"
        return tool


def _q(value: str) -> str:
    import urllib.parse
    return urllib.parse.quote(value, safe="")


def find_slots(busy: list[tuple[datetime, datetime]], start: datetime, end: datetime, duration: timedelta,
               work_start: time, work_end: time, tz: tzinfo, *, weekends: bool = False, limit: int = 5,
               step: timedelta = timedelta(minutes=15)) -> list[tuple[datetime, datetime]]:
    """Free slots of *duration* inside working hours, earliest first, one per free gap (so the
    suggestions spread over the days instead of five slots in a row)."""
    merged: list[tuple[datetime, datetime]] = []
    for s, e in sorted((s.astimezone(tz), e.astimezone(tz)) for s, e in busy if e > s):
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))
    slots: list[tuple[datetime, datetime]] = []
    day: date = start.astimezone(tz).date()
    last_day = end.astimezone(tz).date()
    while day <= last_day and len(slots) < limit:
        if weekends or day.weekday() < 5:
            window_start = max(datetime.combine(day, work_start, tzinfo=tz), start.astimezone(tz))
            window_end = min(datetime.combine(day, work_end, tzinfo=tz), end.astimezone(tz))
            cursor = _round_up(window_start, step)
            for b_start, b_end in [*merged, (window_end, window_end)]:
                if b_end <= cursor:
                    continue
                gap_end = min(b_start, window_end)
                if gap_end - cursor >= duration:
                    slots.append((cursor, cursor + duration))
                    if len(slots) >= limit:
                        break
                cursor = _round_up(max(cursor, b_end), step)
                if cursor >= window_end:
                    break
        day += timedelta(days=1)
    return slots


def _round_up(dt: datetime, step: timedelta) -> datetime:
    minutes = int(step.total_seconds() // 60)
    extra = (dt.minute % minutes) * 60 + dt.second
    if extra == 0 and dt.microsecond == 0:
        return dt
    return (dt - timedelta(seconds=extra, microseconds=dt.microsecond)) + step
