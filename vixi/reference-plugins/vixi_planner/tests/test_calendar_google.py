"""Calendar tools over a mocked Google Calendar API: list, free time, create / move / cancel, undo,
and the approval gate in front of every write."""

from __future__ import annotations

import json
import urllib.parse

import pytest

from conftest import mod

BASE = "https://www.googleapis.com/calendar/v3"


class FakeGoogle:
    """Just enough of Calendar v3: two calendars, events kept in memory, cancelled events kept."""

    def __init__(self, http):
        self.events = {
            "ev1": {"id": "ev1", "summary": "Standup", "status": "confirmed",
                    "start": {"dateTime": "2026-12-07T09:30:00+01:00"}, "end": {"dateTime": "2026-12-07T10:00:00+01:00"}},
            "ev2": {"id": "ev2", "summary": "Lunch with Sam", "status": "confirmed", "location": "Café",
                    "start": {"dateTime": "2026-12-07T12:00:00+01:00"}, "end": {"dateTime": "2026-12-07T13:00:00+01:00"},
                    "attendees": [{"email": "sam@example.com"}, {"email": "me@example.com", "self": True}]},
            "ev3": {"id": "ev3", "summary": "Focus (free)", "status": "confirmed", "transparency": "transparent",
                    "start": {"dateTime": "2026-12-07T14:00:00+01:00"}, "end": {"dateTime": "2026-12-07T16:00:00+01:00"}},
            "ev4": {"id": "ev4", "summary": "Holiday", "status": "confirmed",
                    "start": {"date": "2026-12-08"}, "end": {"date": "2026-12-09"}},
        }
        self.next_id = 10
        http.on("GET", r"/users/me/calendarList", {"items": [
            {"id": "me@example.com", "summary": "me@example.com", "primary": True, "accessRole": "owner",
             "backgroundColor": "#3366ff"},
            {"id": "holidays@group", "summary": "Holidays", "accessRole": "reader"}]})
        http.on("GET", r"/calendars/([^/]+)/events\?", self.list)
        http.on("GET", r"/calendars/([^/]+)/events/([^/?]+)$", self.get)
        http.on("POST", r"/calendars/([^/]+)/events", self.create)
        http.on("PATCH", r"/calendars/([^/]+)/events/([^/?]+)", self.patch)
        http.on("DELETE", r"/calendars/([^/]+)/events/([^/?]+)", self.delete)

    def list(self, call, m):
        cal = urllib.parse.unquote(m.group(1))
        if cal != "me@example.com":
            return {"items": []}
        return {"items": [dict(e) for e in self.events.values()]}

    def get(self, call, m):
        ev = self.events.get(urllib.parse.unquote(m.group(2)))
        return (200, ev) if ev else (404, {"error": {"message": "Not Found"}})

    def create(self, call, m):
        body = call.json()
        eid = f"new{self.next_id}"
        self.next_id += 1
        self.events[eid] = {"id": eid, "status": "confirmed", **body}
        return self.events[eid]

    def patch(self, call, m):
        eid = urllib.parse.unquote(m.group(2))
        self.events[eid].update(call.json())
        return self.events[eid]

    def delete(self, call, m):
        eid = urllib.parse.unquote(m.group(2))
        self.events[eid]["status"] = "cancelled"
        return 204, b""


@pytest.fixture
def google(http):
    return FakeGoogle(http)


def _tools(planner):
    return mod("tools").Tools(planner)


def _call(tools, name, **args):
    return json.loads(tools.handlers()[name](args))


def test_lists_events_across_calendars_with_short_ids(make_planner, google, http):
    tools = _tools(make_planner("google-calendar"))
    cals = _call(tools, "calendar_list_calendars")
    assert [c["name"] for c in cals["calendars"]] == ["me@example.com", "Holidays"]
    assert cals["calendars"][0]["primary"] and not cals["calendars"][1]["writable"]
    data = _call(tools, "calendar_list_events", start="2026-12-07")
    titles = [e["title"] for e in data["events"]]
    assert titles == ["Standup", "Lunch with Sam", "Focus (free)", "Holiday"]
    lunch = next(e for e in data["events"] if e["title"] == "Lunch with Sam")
    assert lunch["id"].startswith("ev_") and lunch["start"] == "2026-12-07T12:00:00+01:00"
    assert lunch["attendees"] == ["sam@example.com"] and lunch["location"] == "Café"
    assert next(e for e in data["events"] if e["title"] == "Focus (free)")["busy"] is False
    # the range was sent to Google as UTC
    q = urllib.parse.parse_qs(urllib.parse.urlparse(http.find("GET", "/events?")[0].url).query)
    assert q["timeMin"] == ["2026-12-06T23:00:00Z"] and q["singleEvents"] == ["true"]
    # every request carried the connector's bearer token
    assert all(c.headers.get("Authorization") == "Bearer tok-google-calendar" for c in http.calls)


def test_query_filters_events(make_planner, google):
    tools = _tools(make_planner("google-calendar"))
    data = _call(tools, "calendar_list_events", start="2026-12-07", query="lunch")
    assert [e["title"] for e in data["events"]] == ["Lunch with Sam"]


def test_free_time_skips_busy_events_and_keeps_free_ones(make_planner, google):
    tools = _tools(make_planner("google-calendar"))
    data = _call(tools, "calendar_find_free_time", duration_minutes=60, start="2026-12-07T09:00",
                 end="2026-12-07T18:00", limit=5)
    starts = [s["start"][11:16] for s in data["slots"]]
    # 09:00-09:30 is too short; after standup 10:00-12:00; after lunch 13:00 (the transparent focus block is free)
    assert starts == ["10:00", "13:00"]


def test_create_move_cancel_and_undo(make_planner, google, http):
    tools = _tools(make_planner("google-calendar"))
    created = _call(tools, "calendar_create_event", title="Dentist", start="2026-12-09T15:00", duration_minutes=45)
    assert created["created"]["title"] == "Dentist" and created["created"]["end"] == "2026-12-09T15:45:00+01:00"
    post = http.find("POST", "/calendars/me%40example.com/events")[0].json()
    assert post["start"] == {"dateTime": "2026-12-09T15:00:00+01:00", "timeZone": "Europe/Berlin"}
    ev_id = created["created"]["id"]

    moved = _call(tools, "calendar_move_event", event_id=ev_id, start="2026-12-10T11:00")
    assert moved["moved"]["start"] == "2026-12-10T11:00:00+01:00" and moved["moved"]["end"] == "2026-12-10T11:45:00+01:00"

    undo_move = _call(tools, "calendar_undo")
    assert "back" in undo_move["summary"]
    assert google.events["new10"]["start"]["dateTime"] == "2026-12-09T15:00:00+01:00"

    lunch = next(e for e in _call(tools, "calendar_list_events", start="2026-12-07")["events"]
                 if e["title"] == "Lunch with Sam")
    cancelled = _call(tools, "calendar_cancel_event", event_id=lunch["id"])
    assert cancelled["cancelled"]["title"] == "Lunch with Sam" and "Guests" in cancelled["undo"]
    assert google.events["ev2"]["status"] == "cancelled"
    assert http.find("DELETE", "/events/ev2")[0].url.endswith("sendUpdates=all")

    restored = _call(tools, "calendar_undo", change_id=cancelled["change_id"])
    assert "Restored" in restored["summary"]
    assert google.events["ev2"]["status"] == "confirmed"  # the same event back, guests kept

    again = _call(tools, "calendar_undo", change_id=cancelled["change_id"])
    assert "already undone" in again["error"]

    undo_create = _call(tools, "calendar_undo", change_id=created["change_id"])
    assert "Removed" in undo_create["summary"] and google.events["new10"]["status"] == "cancelled"


def test_all_day_event_end_is_inclusive(make_planner, google, http):
    tools = _tools(make_planner("google-calendar"))
    _call(tools, "calendar_create_event", title="Trip", start="2026-12-14", end="2026-12-16", all_day=True)
    body = http.find("POST", "/events")[0].json()
    assert body["start"] == {"date": "2026-12-14"} and body["end"] == {"date": "2026-12-17"}


def test_unknown_event_and_read_only_calendar_are_errors(make_planner, google):
    tools = _tools(make_planner("google-calendar"))
    assert "unknown event id" in _call(tools, "calendar_move_event", event_id="ev_nope", start="2026-12-09T10:00")["error"]
    assert "no writable calendar" in _call(tools, "calendar_create_event", title="x", start="2026-12-09T10:00",
                                           calendar="Holidays")["error"]


def test_writes_go_through_the_approval_gate(make_planner, google):
    planner = make_planner("google-calendar")
    tools = _tools(planner)
    lunch = next(e for e in _call(tools, "calendar_list_events", start="2026-12-07")["events"] if e["title"] == "Lunch with Sam")
    verdict = tools.approval(tool_name="calendar_cancel_event", args={"event_id": lunch["id"]}, task_id="t")
    assert verdict["action"] == "approve" and "Lunch with Sam" in verdict["message"]
    create = tools.approval(tool_name="calendar_create_event", args={"title": "Dentist", "start": "2026-12-09T15:00",
                                                                    "attendees": ["a@example.com"]})
    assert "Dentist" in create["message"] and "invite a@example.com" in create["message"]
    assert tools.approval(tool_name="calendar_list_events", args={}) is None
    assert tools.approval(tool_name="terminal", args={}) is None
    off = _tools(make_planner("google-calendar", settings={"confirm_calendar_changes": False}))
    assert off.approval(tool_name="calendar_cancel_event", args={"event_id": "x"}) is None


def test_nothing_connected_explains_how_to_connect(make_planner, http):
    tools = _tools(make_planner())
    data = _call(tools, "calendar_list_events")
    assert data["events"] == [] and "vixi auth add vixi-planner:google" in data["note"]
    assert http.calls == []


def test_provider_error_is_reported_not_raised(make_planner, http):
    http.on("GET", r"/users/me/calendarList", (401, {"error": {"message": "Invalid Credentials"}}))
    tools = _tools(make_planner("google-calendar"))
    data = _call(tools, "calendar_list_events", start="2026-12-07")
    assert data["events"] == [] and "Google Calendar answered 401: Invalid Credentials" in data["errors"][0]
