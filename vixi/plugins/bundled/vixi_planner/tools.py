"""Agent tools: schemas the model reads and their handlers. Every handler returns a JSON string and
never raises: a problem the model can act on comes back as ``{"error": ...}``."""

from __future__ import annotations

import json
import logging
from datetime import timedelta
from typing import Any, Callable

from .calendars.model import EventDraft
from .calendars.service import CalendarError
from .connectors import ConnectorError
from .planner import Planner
from .tasks.store import TaskError, snooze_target
from .timeutil import day_window, is_date_only, parse_date, parse_when

logger = logging.getLogger(__name__)

CALENDAR_TOOLSET = "vixi_calendar"
TASKS_TOOLSET = "vixi_tasks"
BRIEF_TOOLSET = "vixi_brief"

CALENDAR_WRITES = ("calendar_create_event", "calendar_move_event", "calendar_cancel_event", "calendar_undo")

_TIME_HELP = ("ISO 8601 in the user's time zone unless it has an offset, e.g. 2026-12-08T15:00 "
              "(a bare date means that whole day). Resolve 'tomorrow', 'next Friday' yourself.")

SCHEMAS: dict[str, dict[str, Any]] = {
    "calendar_list_calendars": {
        "name": "calendar_list_calendars",
        "description": "List the user's calendars across every connected account (Google, Outlook, CalDAV), with ids for the other calendar tools.",
        "parameters": {"type": "object", "properties": {}},
    },
    "calendar_list_events": {
        "name": "calendar_list_events",
        "description": ("Read the user's calendar: events between start and end (default: the rest of today and "
                        "tomorrow) across every connected calendar. Each event has an id for calendar_move_event "
                        "and calendar_cancel_event."),
        "parameters": {"type": "object", "properties": {
            "start": {"type": "string", "description": "Range start. " + _TIME_HELP},
            "end": {"type": "string", "description": "Range end (at most 62 days after start)."},
            "query": {"type": "string", "description": "Only events whose title, place or notes contain this text."},
            "calendar": {"type": "string", "description": "One calendar's id or name (default: all)."},
        }},
    },
    "calendar_find_free_time": {
        "name": "calendar_find_free_time",
        "description": ("Find free slots of a given length in the user's calendars, inside their working hours, "
                        "earliest first (one per free gap). Use it before suggesting or booking a time."),
        "parameters": {"type": "object", "properties": {
            "duration_minutes": {"type": "integer", "description": "Length of the slot in minutes."},
            "start": {"type": "string", "description": "Search from (default now). " + _TIME_HELP},
            "end": {"type": "string", "description": "Search until (default 7 days after start)."},
            "limit": {"type": "integer", "description": "How many slots (default 5, at most 20)."},
            "working_hours": {"type": "string", "description": "HH:MM-HH:MM; default the user's setting."},
            "include_weekends": {"type": "boolean", "description": "Default false."},
        }, "required": ["duration_minutes"]},
    },
    "calendar_create_event": {
        "name": "calendar_create_event",
        "description": ("Add an event to the user's calendar (the user approves it first). Check for clashes with "
                        "calendar_list_events or calendar_find_free_time before booking. Guests in attendees are "
                        "sent an invitation."),
        "parameters": {"type": "object", "properties": {
            "title": {"type": "string"},
            "start": {"type": "string", "description": _TIME_HELP},
            "end": {"type": "string", "description": "End time; or give duration_minutes."},
            "duration_minutes": {"type": "integer", "description": "Default 60 when there is no end."},
            "all_day": {"type": "boolean", "description": "A whole-day event (start and end are dates; end inclusive)."},
            "calendar": {"type": "string", "description": "Calendar id or name (default: the user's chosen or primary calendar)."},
            "location": {"type": "string"},
            "description": {"type": "string"},
            "attendees": {"type": "array", "items": {"type": "string"}, "description": "Guest email addresses."},
        }, "required": ["title", "start"]},
    },
    "calendar_move_event": {
        "name": "calendar_move_event",
        "description": "Move an event to a new time (the user approves it first); keeps its length unless end is given. Guests are told.",
        "parameters": {"type": "object", "properties": {
            "event_id": {"type": "string", "description": "The event's id from calendar_list_events."},
            "start": {"type": "string", "description": "New start. " + _TIME_HELP},
            "end": {"type": "string", "description": "New end (optional)."},
        }, "required": ["event_id", "start"]},
    },
    "calendar_cancel_event": {
        "name": "calendar_cancel_event",
        "description": "Cancel (delete) an event from the user's calendar (the user approves it first). Guests are told. calendar_undo can restore it.",
        "parameters": {"type": "object", "properties": {
            "event_id": {"type": "string", "description": "The event's id from calendar_list_events."},
        }, "required": ["event_id"]},
    },
    "calendar_undo": {
        "name": "calendar_undo",
        "description": "Undo a calendar change made through these tools: the last one, or the change_id a create, move or cancel returned.",
        "parameters": {"type": "object", "properties": {
            "change_id": {"type": "string", "description": "Optional; default the most recent change not undone yet."},
        }},
    },
    "task_add": {
        "name": "task_add",
        "description": ("Add a task to the user's own task list (shown on the Tasks page; reminded when due). Use it for "
                        "'add X to my tasks', 'remind me to …'. This is the user's list, not your own step plan "
                        "(that is the todo tool). Check task_list first so you never add a duplicate."),
        "parameters": {"type": "object", "properties": {
            "title": {"type": "string", "description": "Short, e.g. 'Call the bank'."},
            "due": {"type": "string", "description": "YYYY-MM-DD, or a time (" + _TIME_HELP + ")"},
            "notes": {"type": "string"},
            "priority": {"type": "integer", "enum": [0, 1, 2, 3], "description": "0 none, 1 low, 2 medium, 3 high."},
        }, "required": ["title"]},
    },
    "task_list": {
        "name": "task_list",
        "description": "Read the user's task list: 'today' (due today and overdue), 'upcoming', 'overdue', 'all' open tasks, or 'done'.",
        "parameters": {"type": "object", "properties": {
            "view": {"type": "string", "enum": ["today", "upcoming", "overdue", "all", "done"], "description": "Default today."},
        }},
    },
    "task_complete": {
        "name": "task_complete",
        "description": "Tick a task off (done=false reopens it).",
        "parameters": {"type": "object", "properties": {
            "task_id": {"type": "string"}, "done": {"type": "boolean", "description": "Default true."},
        }, "required": ["task_id"]},
    },
    "task_snooze": {
        "name": "task_snooze",
        "description": ("Snooze a task: hide it from today's list and remind the user again later. 'until' is a span "
                        "(2h, 1d, 1w), 'tomorrow', a date or a time. Set move_due to also move its due date there."),
        "parameters": {"type": "object", "properties": {
            "task_id": {"type": "string"},
            "until": {"type": "string", "description": "Default 1d."},
            "move_due": {"type": "boolean", "description": "Also move the due date (default false)."},
        }, "required": ["task_id"]},
    },
    "task_sync": {
        "name": "task_sync",
        "description": "Sync the task list with the service chosen in the settings (Google Tasks, Microsoft To Do or Todoist) now.",
        "parameters": {"type": "object", "properties": {}},
    },
    "vixi_morning_brief": {
        "name": "vixi_morning_brief",
        "description": ("Gather the user's morning brief: today's calendar, tasks due today or overdue, important "
                        "unread mail (when a mail account is connected) and the weather. Returns the parts and a "
                        "ready-to-send `text`. Read-only."),
        "parameters": {"type": "object", "properties": {}},
    },
}


def _ok(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, default=str)


def _err(message: str) -> str:
    return json.dumps({"error": message}, ensure_ascii=False)


def _guard(fn: Callable[..., Any]) -> Callable[..., str]:
    def handler(params: dict[str, Any] | None = None, **kwargs: Any) -> str:
        del kwargs
        try:
            return _ok(fn(params if isinstance(params, dict) else {}))
        except (CalendarError, TaskError, ConnectorError, ValueError) as exc:
            return _err(str(exc))
        except Exception as exc:  # never raise into the agent loop
            logger.warning("vixi-planner: %s failed", getattr(fn, "__name__", "tool"), exc_info=True)
            return _err(f"{type(exc).__name__}: {exc}")
    handler.__name__ = getattr(fn, "__name__", "handler")
    return handler


class Tools:
    def __init__(self, planner: Planner) -> None:
        self.p = planner

    # ---- calendar -----------------------------------------------------------------------------------

    def calendar_list_calendars(self, a: dict[str, Any]) -> Any:
        data = self.p.calendar().list_calendars()
        if not data["connected"]:
            data["note"] = _not_connected_note()
        return data

    def calendar_list_events(self, a: dict[str, Any]) -> Any:
        tz, now = self.p.tz, self.p.now()
        start = parse_when(a["start"], tz) if a.get("start") else now
        if a.get("end"):
            end = parse_when(a["end"], tz)
            if is_date_only(a["end"]):
                end = day_window(parse_date(a["end"]), tz)[1]
        elif a.get("start") and is_date_only(a["start"]):
            end = day_window(parse_date(a["start"]), tz)[1]
        elif a.get("start"):
            end = start + timedelta(days=1)
        else:
            end = day_window(now.date() + timedelta(days=1), tz)[1]
        service = self.p.calendar()
        if not service.providers():
            return {"events": [], "note": _not_connected_note()}
        return service.events(start, end, calendar=str(a.get("calendar") or ""), query=str(a.get("query") or ""))

    def calendar_find_free_time(self, a: dict[str, Any]) -> Any:
        tz, now = self.p.tz, self.p.now()
        start = parse_when(a["start"], tz) if a.get("start") else now
        end = parse_when(a["end"], tz) if a.get("end") else start + timedelta(days=7)
        if a.get("end") and is_date_only(a["end"]):
            end = day_window(parse_date(a["end"]), tz)[1]
        minutes = int(a.get("duration_minutes") or 0)
        return self.p.calendar().free_time(timedelta(minutes=minutes), start, end, limit=int(a.get("limit") or 5),
                                           hours=str(a.get("working_hours") or ""),
                                           weekends=bool(a.get("include_weekends")))

    def calendar_create_event(self, a: dict[str, Any]) -> Any:
        tz = self.p.tz
        title = " ".join(str(a.get("title") or "").split())
        if not title:
            raise CalendarError("an event needs a title")
        all_day = bool(a.get("all_day")) or (
            is_date_only(str(a.get("start", ""))) and (not a.get("end") or is_date_only(str(a["end"])))
            and not a.get("duration_minutes"))
        start = parse_when(a["start"], tz)
        if all_day:
            last = parse_when(a["end"], tz) if a.get("end") else start
            end = last + timedelta(days=1)  # the tool's end is inclusive; providers want the day after
        elif a.get("end"):
            end = parse_when(a["end"], tz)
        else:
            end = start + timedelta(minutes=int(a.get("duration_minutes") or 60))
        attendees = [str(x).strip() for x in a.get("attendees") or [] if "@" in str(x)]
        draft = EventDraft(title=title, start=start, end=end, all_day=all_day, location=str(a.get("location") or ""),
                           description=str(a.get("description") or ""), attendees=attendees)
        return self.p.calendar().create(draft, calendar=str(a.get("calendar") or ""))

    def calendar_move_event(self, a: dict[str, Any]) -> Any:
        tz = self.p.tz
        end = parse_when(a["end"], tz) if a.get("end") else None
        return self.p.calendar().move(str(a.get("event_id") or ""), parse_when(a["start"], tz), end)

    def calendar_cancel_event(self, a: dict[str, Any]) -> Any:
        return self.p.calendar().cancel(str(a.get("event_id") or ""))

    def calendar_undo(self, a: dict[str, Any]) -> Any:
        return self.p.calendar().undo(str(a.get("change_id") or ""))

    # ---- tasks --------------------------------------------------------------------------------------

    def task_add(self, a: dict[str, Any]) -> Any:
        store = self.p.tasks()
        task = store.add(str(a.get("title") or ""), due=a.get("due"), notes=str(a.get("notes") or ""),
                         priority=a.get("priority") or 0)
        out: dict[str, Any] = {"added": task}
        out.update(self._after_write(task.get("due")))
        return out

    def task_list(self, a: dict[str, Any]) -> Any:
        view = str(a.get("view") or "today")
        store = self.p.tasks()
        tasks = store.list(view)
        return {"view": view, "tasks": tasks, "counts": store.counts(), "today": self.p.now().date().isoformat()}

    def task_complete(self, a: dict[str, Any]) -> Any:
        done = a.get("done")
        task = self.p.tasks().complete(str(a.get("task_id") or ""), True if done is None else bool(done))
        out: dict[str, Any] = {"task": task}
        out.update(self._after_write(None))
        return out

    def task_snooze(self, a: dict[str, Any]) -> Any:
        store = self.p.tasks()
        until = snooze_target(str(a.get("until") or ""), self.p.tz, self.p.now(), at=store.reminder_time)
        task = store.snooze(str(a.get("task_id") or ""), until)
        if a.get("move_due"):
            row = store.get(task["id"])
            new_due = until.date().isoformat() if is_date_only(row["due"] or "") else until.isoformat(timespec="minutes")
            store.update(task["id"], due=new_due)
            task = store.snooze(task["id"], until)
        out: dict[str, Any] = {"snoozed": task}
        out.update(self._after_write(until.isoformat()))
        return out

    def task_sync(self, a: dict[str, Any]) -> Any:
        from .tasks.sync import make_provider, sync

        choice = str(self.p.setting("task_sync", "none") or "none")
        provider = make_provider(choice, self.p.connectors, self.p.tz)
        return sync(self.p.tasks(), provider)

    def _after_write(self, due: Any) -> dict[str, Any]:
        """Reminder routine and background sync after a task write; problems are reported, not raised."""
        out: dict[str, Any] = {}
        reminders_on = bool(self.p.setting("task_reminders", True))
        if due or not reminders_on:
            try:
                from .tasks.reminders import ensure_reminder_job
                state = ensure_reminder_job(str(self.p.setting("reminder_deliver", "local") or "local"),
                                            enabled=reminders_on, push=bool(self.p.setting("reminder_push", False)))
                if state["status"] == "created":
                    out["reminders"] = "Reminders are on: the 'Vixi task reminders' routine checks every 5 minutes."
            except (ImportError, OSError, ValueError, KeyError) as exc:
                logger.info("vixi-planner: reminder routine unavailable: %s", exc)
                if reminders_on:
                    out["reminders"] = f"could not set up the reminder routine: {exc}"
            except Exception as exc:
                logger.exception("vixi-planner: reminder routine failed")
                if reminders_on:
                    out["reminders"] = f"could not set up the reminder routine: {exc}"
        choice = str(self.p.setting("task_sync", "none") or "none")
        if choice != "none":
            try:
                result = self.task_sync({})
                out["sync"] = {k: result[k] for k in ("service", "pushed", "pulled", "added_here", "added_there") if k in result}
            except (ConnectorError, ValueError) as exc:
                out["sync"] = {"error": str(exc)}
        return out

    # ---- brief --------------------------------------------------------------------------------------

    def vixi_morning_brief(self, a: dict[str, Any]) -> Any:
        from .brief import compose

        return compose(calendar=self.p.calendar(), tasks=self.p.tasks(), connectors=self.p.connectors, tz=self.p.tz,
                       now=self.p.now(), weather_location=str(self.p.setting("weather_location", "") or ""),
                       include_mail=bool(self.p.setting("brief_mail", True)))

    # ---- approval -----------------------------------------------------------------------------------

    def approval(self, tool_name: str = "", args: Any = None, **kwargs: Any) -> Any:
        """``pre_tool_call``: calendar writes wait for the user's approval (setting on by default)."""
        del kwargs
        if tool_name not in CALENDAR_WRITES or not self.p.setting("confirm_calendar_changes", True):
            return None
        try:
            message = self.p.calendar().describe(tool_name, args if isinstance(args, dict) else {})
        except (CalendarError, ConnectorError, ValueError, KeyError, TypeError):
            message = f"Change your calendar ({tool_name})"
        except Exception:
            logger.exception("vixi-planner: could not describe %s for approval", tool_name)
            message = f"Change your calendar ({tool_name})"
        return {"action": "approve", "message": message, "rule_key": f"vixi-planner:{tool_name}"}

    def handlers(self) -> dict[str, Callable[..., str]]:
        return {name: _guard(getattr(self, name)) for name in SCHEMAS}


def _not_connected_note() -> str:
    return ("No calendar is connected. Connect Google Calendar or Outlook in Vixi's connectors, sign in with your own "
            "client (`vixi auth add vixi-planner:google` or `vixi-planner:microsoft`), or add a CalDAV account in the "
            "vixi-planner settings.")


__all__ = ["BRIEF_TOOLSET", "CALENDAR_TOOLSET", "CALENDAR_WRITES", "SCHEMAS", "TASKS_TOOLSET", "Tools"]
