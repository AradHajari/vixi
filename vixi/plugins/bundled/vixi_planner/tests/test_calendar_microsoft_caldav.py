"""Calendar tools over a mocked Microsoft Graph and a mocked CalDAV server."""

from __future__ import annotations

import json
import re
import urllib.parse

from conftest import mod

# ── Microsoft Graph ──────────────────────────────────────────────────────────────────────────────────


class FakeGraph:
    def __init__(self, http):
        self.events = {
            "AAA": {"id": "AAA", "subject": "Board review", "isAllDay": False, "showAs": "busy",
                    "start": {"dateTime": "2026-12-07T13:00:00.0000000", "timeZone": "UTC"},
                    "end": {"dateTime": "2026-12-07T14:00:00.0000000", "timeZone": "UTC"},
                    "location": {"displayName": "Room 4"}, "responseStatus": {"response": "organizer"},
                    "attendees": [{"emailAddress": {"address": "ceo@example.com"}}], "type": "singleInstance"},
            "BBB": {"id": "BBB", "subject": "Declined thing", "isAllDay": False, "showAs": "busy",
                    "start": {"dateTime": "2026-12-07T15:00:00.0000000", "timeZone": "UTC"},
                    "end": {"dateTime": "2026-12-07T16:00:00.0000000", "timeZone": "UTC"},
                    "responseStatus": {"response": "declined"}},
        }
        http.on("GET", r"/me/calendars\?", {"value": [
            {"id": "CAL1", "name": "Calendar", "isDefaultCalendar": True, "canEdit": True, "hexColor": "#aa0000",
             "owner": {"address": "me@contoso.com"}}],
            "@odata.nextLink": None})
        http.on("GET", r"/me/calendars/CAL1/calendarView", lambda c, m: {"value": list(self.events.values())})
        http.on("GET", r"/me/events/([^/?]+)$", lambda c, m: self.events[m.group(1)])
        http.on("POST", r"/me/calendars/CAL1/events", self.create)
        http.on("PATCH", r"/me/events/([^/?]+)$", self.patch)
        http.on("DELETE", r"/me/events/([^/?]+)$", self.delete)

    def create(self, call, m):
        body = call.json()
        ev = {"id": "NEW", "showAs": "busy", **body}
        self.events["NEW"] = ev
        return 201, ev

    def patch(self, call, m):
        self.events[m.group(1)].update(call.json())
        return self.events[m.group(1)]

    def delete(self, call, m):
        self.events.pop(m.group(1))
        return 204, b""


def _call(tools, name, **args):
    return json.loads(tools.handlers()[name](args))


def test_graph_lists_moves_and_undoes(make_planner, http):
    graph = FakeGraph(http)
    tools = mod("tools").Tools(make_planner("microsoft-calendar"))
    data = _call(tools, "calendar_list_events", start="2026-12-07")
    board = data["events"][0]
    assert board["title"] == "Board review" and board["start"] == "2026-12-07T14:00:00+01:00"
    assert board["location"] == "Room 4" and board["source"] == "Outlook calendar"
    assert data["events"][1]["busy"] is False  # declined
    view = http.find("GET", "calendarView")[0]
    assert view.headers["Prefer"] == 'outlook.timezone="UTC"'
    qs = urllib.parse.parse_qs(urllib.parse.urlparse(view.url).query)
    assert qs["startDateTime"] == ["2026-12-06T23:00:00Z"]

    moved = _call(tools, "calendar_move_event", event_id=board["id"], start="2026-12-08T10:00")
    assert moved["moved"]["start"] == "2026-12-08T10:00:00+01:00"
    assert graph.events["AAA"]["start"] == {"dateTime": "2026-12-08T09:00:00", "timeZone": "UTC"}
    _call(tools, "calendar_undo")
    assert graph.events["AAA"]["start"] == {"dateTime": "2026-12-07T13:00:00", "timeZone": "UTC"}


def test_graph_create_and_cancel_restore(make_planner, http):
    graph = FakeGraph(http)
    tools = mod("tools").Tools(make_planner("microsoft-calendar"))
    created = _call(tools, "calendar_create_event", title="1:1", start="2026-12-09T09:00", end="2026-12-09T09:30",
                    attendees=["pat@contoso.com"], location="Teams")
    body = http.find("POST", "/me/calendars/CAL1/events")[0].json()
    assert body["start"] == {"dateTime": "2026-12-09T08:00:00", "timeZone": "UTC"}
    assert body["attendees"][0]["emailAddress"]["address"] == "pat@contoso.com"
    assert created["created"]["title"] == "1:1"
    board = _call(tools, "calendar_list_events", start="2026-12-07")["events"][0]
    _call(tools, "calendar_cancel_event", event_id=board["id"])
    assert "AAA" not in graph.events
    _call(tools, "calendar_undo")  # Graph cannot undelete: the event is created again from the snapshot
    recreated = [e for e in graph.events.values() if e.get("subject") == "Board review"]
    assert recreated and recreated[0]["start"]["dateTime"] == "2026-12-07T13:00:00"


# ── CalDAV ──────────────────────────────────────────────────────────────────────────────────────────

ICS_SINGLE = """BEGIN:VCALENDAR\r
VERSION:2.0\r
BEGIN:VTIMEZONE\r
TZID:Europe/Berlin\r
END:VTIMEZONE\r
BEGIN:VEVENT\r
UID:abc-1\r
DTSTART;TZID=Europe/Berlin:20261207T110000\r
DTEND;TZID=Europe/Berlin:20261207T120000\r
SUMMARY:Design review\\, round 2\r
LOCATION:Studio\r
DESCRIPTION:Bring the\\nprototypes\r
ATTENDEE;CN=Kim:mailto:kim@example.com\r
BEGIN:VALARM\r
TRIGGER:-PT15M\r
ACTION:DISPLAY\r
DESCRIPTION:Reminder\r
END:VALARM\r
END:VEVENT\r
END:VCALENDAR\r
"""

ICS_ALLDAY = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:d1\r\nDTSTART;VALUE=DATE:20261207\r\nDTEND;VALUE=DATE:20261208\r\nSUMMARY:Mum's birthday\r\nTRANSP:TRANSPARENT\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"


def _ms(*responses: str) -> str:
    return ('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" '
            'xmlns:a="http://apple.com/ns/ical/">' + "".join(responses) + "</d:multistatus>")


def _resp(href: str, prop: str) -> str:
    return f"<d:response><d:href>{href}</d:href><d:propstat><d:prop>{prop}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"


class FakeDAV:
    BASE = "https://dav.example.com"

    def __init__(self, http):
        self.objects = {"/cal/home/work/abc-1.ics": ICS_SINGLE, "/cal/home/work/d1.ics": ICS_ALLDAY}
        self.puts = []
        http.on("PROPFIND", r"dav\.example\.com/$", self.propfind_root)
        http.on("PROPFIND", r"/principals/me/$", lambda c, m: (207, _ms(_resp(
            "/principals/me/", "<c:calendar-home-set><d:href>/cal/home/</d:href></c:calendar-home-set>"))))
        http.on("PROPFIND", r"/cal/home/$", lambda c, m: (207, _ms(
            _resp("/cal/home/", "<d:resourcetype><d:collection/></d:resourcetype>"),
            _resp("/cal/home/work/", "<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>"
                  "<d:displayname>Work</d:displayname><a:calendar-color>#00AA00FF</a:calendar-color>"
                  "<c:supported-calendar-component-set><c:comp name=\"VEVENT\"/></c:supported-calendar-component-set>"),
            _resp("/cal/home/todo/", "<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>"
                  "<d:displayname>Reminders</d:displayname>"
                  "<c:supported-calendar-component-set><c:comp name=\"VTODO\"/></c:supported-calendar-component-set>"))))
        http.on("REPORT", r"/cal/home/work/$", self.report)
        http.on("GET", r"(/cal/home/work/[^/]+\.ics)$", lambda c, m: (200, self.objects[m.group(1)], {"etag": '"e1"'})
                if m.group(1) in self.objects else (404, ""))
        http.on("PUT", r"(/cal/home/work/[^/]+\.ics)$", self.put)
        http.on("DELETE", r"(/cal/home/work/[^/]+\.ics)$", self.delete)

    def propfind_root(self, call, m):
        assert call.headers["Depth"] == "0" and call.headers["Authorization"].startswith("Basic ")
        return 207, _ms(_resp("/", "<d:current-user-principal><d:href>/principals/me/</d:href></d:current-user-principal>"))

    def report(self, call, m):
        assert b"<c:time-range" in call.body and b"<c:expand" in call.body
        return 207, _ms(*[_resp(href, f'<d:getetag>"e1"</d:getetag><c:calendar-data>{_xml(ics)}</c:calendar-data>')
                          for href, ics in self.objects.items()])

    def put(self, call, m):
        self.puts.append((m.group(1), dict(call.headers), call.body.decode()))
        self.objects[m.group(1)] = call.body.decode()
        return 201, b"", {"etag": '"e2"'}

    def delete(self, call, m):
        self.objects.pop(m.group(1), None)
        return 204, b""


def _xml(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def test_caldav_discovers_and_lists(make_planner, http):
    FakeDAV(http)
    tools = mod("tools").Tools(make_planner("caldav", kind="basic", base_url="https://dav.example.com/"))
    cals = _call(tools, "calendar_list_calendars")["calendars"]
    assert [c["name"] for c in cals] == ["Work"]  # the VTODO-only list is not a calendar
    assert cals[0]["color"] == "#00AA00"
    events = _call(tools, "calendar_list_events", start="2026-12-07")["events"]
    review = next(e for e in events if e["title"].startswith("Design"))
    assert review["title"] == "Design review, round 2" and review["start"] == "2026-12-07T11:00:00+01:00"
    assert review["attendees"] == ["kim@example.com"] and review["location"] == "Studio"
    bday = next(e for e in events if e["all_day"])
    assert bday["start"] == "2026-12-07" and bday["busy"] is False


def test_caldav_create_move_cancel_undo(make_planner, http):
    dav = FakeDAV(http)
    tools = mod("tools").Tools(make_planner("caldav", kind="basic", base_url="https://dav.example.com/"))
    created = _call(tools, "calendar_create_event", title="Climbing", start="2026-12-10T18:00", duration_minutes=90)
    href, headers, body = dav.puts[-1]
    assert headers["If-None-Match"] == "*" and "SUMMARY:Climbing" in body
    assert "DTSTART:20261210T170000Z" in body and "DTEND:20261210T183000Z" in body
    assert created["created"]["title"] == "Climbing"

    review = next(e for e in _call(tools, "calendar_list_events", start="2026-12-07")["events"]
                  if e["title"].startswith("Design"))
    _call(tools, "calendar_move_event", event_id=review["id"], start="2026-12-07T15:00")
    href, headers, body = dav.puts[-1]
    assert href == "/cal/home/work/abc-1.ics" and headers["If-Match"] == '"e1"'
    assert "DTSTART:20261207T140000Z" in body and "DTEND:20261207T150000Z" in body
    assert "SEQUENCE:1" in body and "TRIGGER:-PT15M" in body and "LOCATION:Studio" in body  # alarm and fields kept
    assert len(re.findall("DTSTART", body)) == 1

    _call(tools, "calendar_cancel_event", event_id=review["id"])
    assert "/cal/home/work/abc-1.ics" not in dav.objects
    _call(tools, "calendar_undo")
    assert "DTSTART:20261207T140000Z" in dav.objects["/cal/home/work/abc-1.ics"]  # the saved object is put back


def test_ical_parsing_details(plugin):
    ical = mod("calendars.ical")
    folded = "BEGIN:VEVENT\r\nSUMMARY:A very long\r\n  title\r\nDTSTART:20261207T100000Z\r\nDURATION:PT1H30M\r\nEND:VEVENT\r\n"
    ev = ical.parse_events(folded)[0]
    assert ev.text("SUMMARY") == "A very long title"
    assert ical.parse_duration("PT1H30M").total_seconds() == 5400
    line = ical.fold("DESCRIPTION:" + "x" * 200)
    assert all(len(part.encode()) <= 75 for part in line.split("\r\n"))
