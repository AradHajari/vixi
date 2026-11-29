"""Calendar tools (docs/TIME.md §5.4): typed calendar reads and writes over the user's Vixi calendar mirror.

Control is the source of truth (Google / Outlook / iCloud / Vixi calendars; writes go to the provider first), so these
replace raw ``connected_api`` calendar REST. Socket routes (sidecar ``time_proxy`` → ``/internal/instance/calendar/*``):

    GET  /calendar/calendars                     calendar_list_calendars
    GET  /calendar/events?from&to&calendars&q    calendar_events
    POST /calendar/find-time                     calendar_find_time
    POST /calendar/events                        calendar_create_event
    PATCH /calendar/events/:id                   calendar_update_event (body has scope this|following|all)
    DELETE /calendar/events/:id?scope&notifyGuests  calendar_delete_event
    POST /calendar/events/:id/rsvp               calendar_respond
    GET  /calendar/events/:id                    (time_approvals: does the event have guests?)

Guests / notify / RSVP and deleting a series or an event with guests are gated in ``time_approvals`` (pre_tool_call).
A 403 ``needs_access`` (Google connected read-only) comes back as the existing Allow card (connected.needs_access).
"""
from __future__ import annotations

from typing import Any

from . import time_common as tc

TOOLSET = "hermes_cloud"
ISO_HINT = (f"ISO 8601 with the UTC offset, e.g. 2026-11-05T15:00:00-05:00, in the user's time zone (count from "
            f"{tc.CURRENT_TIME}).")
SCOPES = ("this", "following", "all")

_ATTENDEES = {
    "type": "array", "maxItems": 200,
    "description": "Guests to invite (email addresses). Inviting people sends them an email from the user, so the app shows the user an approval card naming the guests: do not also ask in chat.",
    "items": {"type": "object", "properties": {
        "email": {"type": "string"}, "name": {"type": "string"}, "optional": {"type": "boolean"}}, "required": ["email"]},
}
_EVENT_FIELDS: dict[str, Any] = {
    "title": {"type": "string", "description": "Event title."},
    "start": {"type": "string", "description": "Start. " + ISO_HINT},
    "end": {"type": "string", "description": "End (ISO with offset). Or give duration_min instead."},
    "duration_min": {"type": "integer", "minimum": 1, "description": "Length in minutes when end is not given (default: the user's default length)."},
    "all_day": {"type": "boolean", "description": "All-day event: use start_date / end_date instead of start / end."},
    "start_date": {"type": "string", "description": "All-day first day YYYY-MM-DD."},
    "end_date": {"type": "string", "description": "All-day last day YYYY-MM-DD (inclusive; default = start_date)."},
    "calendar_id": {"type": "string", "description": "Calendar id from calendar_list_calendars. Default: the user's default calendar."},
    "location": {"type": "string"},
    "notes": {"type": "string", "description": "Description shown in the event."},
    "attendees": _ATTENDEES,
    "add_video": {"type": "boolean", "description": "Add a video link (Google Meet / Teams)."},
    "reminders_min": {"type": "array", "items": {"type": "integer", "minimum": 0}, "maxItems": 5,
                      "description": "Reminder offsets in minutes before the start, e.g. [10]."},
    "recurrence": {"type": "array", "items": {"type": "string"}, "maxItems": 10,
                   "description": "RFC 5545 lines, e.g. [\"RRULE:FREQ=WEEKLY;BYDAY=MO,WE\"]. [] / null on update removes repetition."},
    "notify_guests": {"type": "boolean", "description": "Email the guests about this change (default true when there are guests)."},
    "todo_id": {"type": "string", "description": "Link this event as the time block of a todo."},
}

SCHEMAS: dict[str, dict[str, Any]] = {
    "calendar_list_calendars": {
        "name": "calendar_list_calendars",
        "description": ("List the user's calendars (Google, Outlook, iCloud, the built-in Vixi calendar): id, name, account, "
                        "access (owner/writer/reader), which one is the default for new events, and whether Vixi may write "
                        "to the account. Call it only when you need a calendar id or the user names a calendar."),
        "parameters": {"type": "object", "properties": {}},
    },
    "calendar_events": {
        "name": "calendar_events",
        "description": ("Read the user's events between two times across all their visible calendars (recurring events are "
                        "expanded; each instance has its own id). Use it for 'what's on tomorrow', 'when is my dentist', "
                        "before moving or deleting something, and to check conflicts. Use this, not connected_api, for "
                        "calendar reads. Times: " + ISO_HINT),
        "parameters": {"type": "object", "properties": {
            "from": {"type": "string", "description": "Window start (ISO with offset). Default: now."},
            "to": {"type": "string", "description": "Window end (ISO with offset). Default: 24 h after from. Max 400 days."},
            "query": {"type": "string", "description": "Only events whose title/notes/location contain this text."},
            "calendars": {"type": "array", "items": {"type": "string"}, "description": "Only these calendar ids."},
            "include_ai": {"type": "boolean", "description": "Also list Vixi automations scheduled in the window."},
        }},
    },
    "calendar_find_time": {
        "name": "calendar_find_time",
        "description": ("Find free time slots of a given length across all the user's calendars (and the guests' free/busy "
                        "when they share it), respecting working hours. Returns up to `count` ranked slots; the user can "
                        "pick one from the card. Use before proposing a meeting time."),
        "parameters": {"type": "object", "properties": {
            "duration_min": {"type": "integer", "minimum": 5, "maximum": 1440, "description": "Slot length in minutes."},
            "from": {"type": "string", "description": "Search window start (ISO with offset). Default: now."},
            "to": {"type": "string", "description": "Search window end (ISO with offset). Default: 7 days after from."},
            "attendees": {"type": "array", "items": {"type": "string"}, "description": "Guest emails whose busy time counts too."},
            "working_hours_only": {"type": "boolean", "description": "Default true."},
            "count": {"type": "integer", "minimum": 1, "maximum": 10, "description": "How many slots (default 3)."},
        }, "required": ["duration_min"]},
    },
    "calendar_create_event": {
        "name": "calendar_create_event",
        "description": ("Create a calendar event (written to the user's Google/Outlook/iCloud calendar first, so it shows on "
                        "every device). Default calendar unless calendar_id is given. With attendees the guests get an "
                        "invitation from the user (the app shows an approval card first). Returns the event "
                        "(the chat shows it as a card with Undo)."),
        "parameters": {"type": "object", "properties": _EVENT_FIELDS, "required": ["title"]},
    },
    "calendar_update_event": {
        "name": "calendar_update_event",
        "description": ("Change an event: move, rename, add/remove guests, change repetition. Pass only the fields that "
                        "change. For a recurring event pass scope: 'this' (only this instance, default), 'following' (this "
                        "and later ones) or 'all' (the whole series); use the instance id from calendar_events. Changing an "
                        "event with guests emails them unless notify_guests=false."),
        "parameters": {"type": "object", "properties": {
            "id": {"type": "string", "description": "Event id from calendar_events."},
            "scope": {"type": "string", "enum": list(SCOPES), "description": "Recurring events: which instances (default this)."},
            **{k: ({kk: vv for kk, vv in v.items() if kk != "description"} if k not in ("recurrence", "start") else v)
               for k, v in _EVENT_FIELDS.items() if k != "todo_id"},
        }, "required": ["id"]},
    },
    "calendar_delete_event": {
        "name": "calendar_delete_event",
        "description": ("Delete an event (Undo stays available for a while). Recurring: scope 'this' (default), 'following' "
                        "or 'all'. Deleting a meeting with guests cancels it for them (the app shows an approval card first)."),
        "parameters": {"type": "object", "properties": {
            "id": {"type": "string", "description": "Event id from calendar_events."},
            "scope": {"type": "string", "enum": list(SCOPES)},
            "notify_guests": {"type": "boolean", "description": "Send the guests a cancellation (default true when there are guests)."},
        }, "required": ["id"]},
    },
    "calendar_respond": {
        "name": "calendar_respond",
        "description": "Answer an invitation as the user (the organizer is told): accept, decline or maybe, with an optional note.",
        "parameters": {"type": "object", "properties": {
            "id": {"type": "string", "description": "Event id from calendar_events."},
            "response": {"type": "string", "enum": ["accept", "decline", "maybe"]},
            "note": {"type": "string", "description": "Optional message to the organizer."},
        }, "required": ["id", "response"]},
    },
}
NAMES = tuple(SCHEMAS)


def _list_calendars(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    del p
    status, payload = tc.call("GET", "/calendar/calendars", session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    cals = tc.items(payload, "calendars")
    accounts = {a.get("id"): a for a in tc.items(payload, "accounts") if isinstance(a, dict)}
    out = []
    for c in cals:
        if not isinstance(c, dict):
            continue
        acc = accounts.get(c.get("accountId")) or {}
        out.append(tc.drop_none({
            "id": c.get("id"), "name": c.get("name"), "provider": c.get("provider"), "access": c.get("access"),
            "default": c.get("isDefault") or None, "primary": c.get("isPrimary") or None,
            "hidden": (c.get("visible") is False) or None, "kind": c.get("kind") if c.get("kind") not in (None, "regular") else None,
            "account": acc.get("label"), "canWrite": acc.get("canWrite") if acc else None,
        }))
    return {"ok": True, "calendars": out}


def _events(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    start = tc.iso(p.get("from"), "from")
    end = tc.iso(p.get("to"), "to")
    if not start:
        start, dflt_end = tc.window(1)
        end = end or dflt_end
    elif not end:
        from datetime import datetime, timedelta  # noqa: PLC0415
        end = tc.iso_offset(datetime.fromisoformat(start.replace("Z", "+00:00")) + timedelta(days=1))
    cals = p.get("calendars") if isinstance(p.get("calendars"), list) else None
    q = {"from": start, "to": end, "q": tc.text(p.get("query"), "query", 200), "calendars": cals,
         "include": "ai" if p.get("include_ai") else None}
    status, payload = tc.call("GET", "/calendar/events", query=q, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    evs = [tc.event_brief(e) for e in tc.items(payload, "events")]
    res: dict[str, Any] = {"ok": True, "from": start, "to": end, "events": evs,
                           "card": {"kind": "events", "from": start, "to": end}}
    ai = tc.items(payload, "ai") or tc.items(payload, "occurrences")
    if ai:
        res["ai"] = [tc.drop_none({"automationId": o.get("automationId"), "name": o.get("name"), "at": o.get("at")})
                     for o in ai[:10] if isinstance(o, dict)]
    if not evs:
        res["note"] = "No events in this window."
    return res


def _find_time(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    try:
        dur = int(p.get("duration_min"))
    except (TypeError, ValueError):
        raise tc.ToolArgError("duration_min is required (minutes)") from None
    if not 5 <= dur <= 1440:
        raise tc.ToolArgError("duration_min must be 5..1440")
    start = tc.iso(p.get("from"), "from")
    end = tc.iso(p.get("to"), "to")
    if not start:
        start, _ = tc.window(0)
    if not end:
        from datetime import datetime, timedelta  # noqa: PLC0415
        end = tc.iso_offset(datetime.fromisoformat(start.replace("Z", "+00:00")) + timedelta(days=7))
    att = [a["email"] for a in (tc.emails(p.get("attendees")) or [])]
    body = tc.drop_none({"durationMin": dur, "from": start, "to": end, "attendees": att or None,
                         "workingHoursOnly": p.get("working_hours_only") if isinstance(p.get("working_hours_only"), bool) else None,
                         "count": max(1, min(10, int(p.get("count") or 3)))})
    status, payload = tc.call("POST", "/calendar/find-time", body, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    slots = [tc.drop_none({"start": s.get("start"), "end": s.get("end"), "why": s.get("reason")})
             for s in tc.items(payload, "slots") if isinstance(s, dict)]
    res = {"ok": True, "durationMin": dur, "slots": slots, "card": {"kind": "find_time", "durationMin": dur,
                                                                     "attendees": att or None}}
    if not slots:
        res["note"] = "No free slot in that window; try a wider window or working_hours_only=false."
    return res


def event_body(p: dict[str, Any], *, partial: bool) -> dict[str, Any]:
    """Model arguments -> the contract's EventInput / EventPatch (camelCase)."""
    title = tc.text(p.get("title"), "title", 500, required=not partial)
    all_day = p.get("all_day") if isinstance(p.get("all_day"), bool) else None
    body: dict[str, Any] = {
        "title": title, "calendarId": tc.text(p.get("calendar_id"), "calendar_id", 80),
        "start": tc.iso(p.get("start"), "start"), "end": tc.iso(p.get("end"), "end"),
        "allDay": all_day, "startDate": tc.date(p.get("start_date"), "start_date"), "endDate": tc.date(p.get("end_date"), "end_date"),
        "location": tc.text(p.get("location"), "location", 1000), "notes": tc.text(p.get("notes"), "notes", 20000),
        "addVideo": p.get("add_video") if isinstance(p.get("add_video"), bool) else None,
        "attendees": tc.emails(p.get("attendees")),
        "notifyGuests": p.get("notify_guests") if isinstance(p.get("notify_guests"), bool) else None,
        "todoId": tc.text(p.get("todo_id"), "todo_id", 80),
    }
    if p.get("duration_min") is not None:
        try:
            body["durationMin"] = max(1, min(20160, int(p["duration_min"])))
        except (TypeError, ValueError):
            raise tc.ToolArgError("duration_min must be a number of minutes") from None
    clear_rec = False
    if "recurrence" in p:
        rec = p.get("recurrence")
        if rec in (None, []):
            clear_rec = partial   # update: null stops the repetition (create: nothing to clear)
        elif isinstance(rec, list):
            lines = [str(r).strip() for r in rec if str(r).strip()]
            body["recurrence"] = [ln if ":" in ln else "RRULE:" + ln for ln in lines][:10]
        else:
            raise tc.ToolArgError("recurrence must be a list of RRULE lines")
    if isinstance(p.get("reminders_min"), list):
        body["reminders"] = [max(0, min(40320, int(x))) for x in p["reminders_min"][:5] if isinstance(x, (int, float))]
    out = tc.drop_none(body)
    if clear_rec:
        out["recurrence"] = None
    if not partial:
        if all_day:
            if not out.get("startDate"):
                raise tc.ToolArgError("an all-day event needs start_date (YYYY-MM-DD)")
        elif not out.get("start"):
            raise tc.ToolArgError("start is required (or all_day with start_date)", ISO_HINT)
    if out.get("start") and out.get("end") and out["end"] <= out["start"] and out["start"][-6:] == out["end"][-6:]:
        raise tc.ToolArgError("end must be after start")
    return out


def _event_result(payload: Any, verb: str) -> dict[str, Any]:
    ev = tc.entity(payload, "event")
    brief = tc.event_brief(ev)
    res: dict[str, Any] = {"ok": True, verb: True, "event": brief,
                           "card": tc.drop_none({"kind": "event", "id": brief.get("id"), "changeId": tc.change_id(payload)})}
    if brief.get("sync") == "pending":
        res["note"] = "Saved; still syncing to the provider (the user sees a sync dot)."
    return res


def _create(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    body = event_body(p, partial=False)
    status, payload = tc.call("POST", "/calendar/events", body, session_id=sid)
    return tc.from_response(status, payload) or _event_result(payload, "created")


def _update(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    eid = tc.seg(p.get("id"))
    body = event_body(p, partial=True)
    body["scope"] = tc.enum(p.get("scope"), "scope", SCOPES, "this")
    if len(body) == 1:
        raise tc.ToolArgError("nothing to change: pass the fields that change (start, end, title, ...)")
    status, payload = tc.call("PATCH", f"/calendar/events/{eid}", body, session_id=sid)
    return tc.from_response(status, payload) or _event_result(payload, "updated")


def _delete(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    eid = tc.seg(p.get("id"))
    q = {"scope": tc.enum(p.get("scope"), "scope", SCOPES, "this"),
         "notifyGuests": p.get("notify_guests") if isinstance(p.get("notify_guests"), bool) else None}
    status, payload = tc.call("DELETE", f"/calendar/events/{eid}", query=q, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    return {"ok": True, "deleted": True, "id": p.get("id"), "scope": q["scope"],
            "card": tc.drop_none({"kind": "event", "id": p.get("id"), "deleted": True, "changeId": tc.change_id(payload)})}


RSVP = {"accept": "accepted", "decline": "declined", "maybe": "tentative", "accepted": "accepted",
        "declined": "declined", "tentative": "tentative"}


def _respond(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    eid = tc.seg(p.get("id"))
    resp = RSVP.get(str(p.get("response") or "").strip().lower())
    if not resp:
        raise tc.ToolArgError("response must be accept, decline or maybe")
    body = tc.drop_none({"response": resp, "note": tc.text(p.get("note"), "note", 1000)})
    status, payload = tc.call("POST", f"/calendar/events/{eid}/rsvp", body, session_id=sid)
    return tc.from_response(status, payload) or _event_result(payload, "responded")


HANDLERS = {
    "calendar_list_calendars": _list_calendars, "calendar_events": _events, "calendar_find_time": _find_time,
    "calendar_create_event": _create, "calendar_update_event": _update, "calendar_delete_event": _delete,
    "calendar_respond": _respond,
}


def handler(name: str):
    fn = HANDLERS[name]

    def h(params, **kwargs):
        return tc.run(fn, params, kwargs)
    return h


def get_event(event_id: str, session_id: Any = None) -> dict[str, Any] | None:
    """The event (EventDto) or None; for the approval gate (guests? series?)."""
    try:
        status, payload = tc.call("GET", f"/calendar/events/{tc.seg(event_id)}", session_id=session_id, timeout=8.0)
    except Exception:  # noqa: BLE001
        return None
    ev = tc.entity(payload, "event") if status == 200 else None
    return ev if isinstance(ev, dict) else None


def register(ctx) -> None:
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler(name))
