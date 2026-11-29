---
name: calendar-events
description: "Calendar with calendar_* tools: what's on, find free time, create, move or cancel events, recurring scopes, inviting guests, answering invites."
triggers: ["what's on my calendar tomorrow", "am i free friday afternoon", "find time for", "book a meeting with", "move my meeting", "cancel my", "add to my calendar", "schedule a call", "accept the invite", "decline the meeting", "when is my next", "reschedule", "every tuesday at", "block 2 hours for", "my week ahead"]
tools: [calendar_events, calendar_find_time, calendar_create_event, calendar_update_event, calendar_delete_event, calendar_respond, calendar_list_calendars]
related: [calendar-todos, schedule-reminders, schedule-conditions, accounts-google, accounts-microsoft]
version: 1.0.3
---
# Calendar (`calendar_*`)

Google, Outlook, iCloud & Vixi calendars (provider-first sync, Undo card per write). `connected_api` only for gaps (room resources, settings).

## Times
Current time = newest "Now:" line (else prompt time) in user's zone. Pass ISO 8601 with offset (`2026-11-05T15:00:00-05:00`); resolve relative times yourself. All-day: `all_day:true`, `start_date`, `end_date`.

## Operations
- `calendar_events(from,to)`: default next 24h; `query` filters; recurring events expand with per-instance ids.
- `calendar_find_time(duration_min,from,to,attendees?)`: ranked free slots (default 3, working hours, 7d) on a pickable card.
- `calendar_create_event`: `end` or `duration_min`, primary calendar default (`calendar_list_calendars` for others); dictated solo events run directly; `recurrence:["RRULE:FREQ=WEEKLY;BYDAY=TU"]`.
- `calendar_update_event(id,fields,scope)` / `calendar_delete_event(id,scope)`: recurring `scope` = `this` (default)|`following`|`all` (ask if unclear).
- `calendar_respond(id,response,note?)`: `accept`|`decline`|`maybe`.

## Cards & pitfalls
- Auto-carded (call directly): `attendees` on create/update, editing guest events (unless `notify_guests:false`), RSVPs, deleting guest events or `following`/`all` of series.
- `needs_access`: Allow button shown — 1 line, end turn, retry on `[connection ...]`.
- Check conflicts before booking. Timed reminders → `schedule/reminders` unless requested on calendar.
