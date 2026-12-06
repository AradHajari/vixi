"""CalDAV (RFC 4791): iCloud, Fastmail, Nextcloud, Radicale and other servers.

Discovery: the configured URL's ``current-user-principal`` → its ``calendar-home-set`` → the
calendar collections in it. A URL that already is a calendar collection, or a calendar home, works
too. Events come from a ``calendar-query`` REPORT with a time range and server-side expansion of
recurring events. Writes are ``PUT`` (create with ``If-None-Match: *``, update with ``If-Match``)
and ``DELETE`` on the event's resource.
"""

from __future__ import annotations

import urllib.parse
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, tzinfo
from typing import Optional

from ..connectors import Connection, ConnectorError
from . import ical
from .model import CalendarInfo, Event, EventDraft

NS = {"d": "DAV:", "c": "urn:ietf:params:xml:ns:caldav", "a": "http://apple.com/ns/ical/", "cs": "http://calendarserver.org/ns/"}
XML = {"Content-Type": "application/xml; charset=utf-8", "Accept": "application/xml, text/xml"}

PROPFIND_PRINCIPAL = b"""<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"""
PROPFIND_HOME = b"""<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>"""
PROPFIND_CALENDARS = b"""<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">
<d:prop><d:resourcetype/><d:displayname/><a:calendar-color/><c:supported-calendar-component-set/>
<d:current-user-privilege-set/></d:prop></d:propfind>"""


def _report(start: datetime, end: datetime) -> bytes:
    s, e = ical.fmt_utc(start), ical.fmt_utc(end)
    return f"""<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
<d:prop><d:getetag/><c:calendar-data><c:expand start="{s}" end="{e}"/></c:calendar-data></d:prop>
<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="{s}" end="{e}"/>
</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>""".encode()


class CalDAVCalendar:
    service = "caldav"

    def __init__(self, conn: Connection, tz: tzinfo) -> None:
        self.conn = conn
        self.tz = tz
        base = conn.credential.base_url.strip()
        if not base.startswith(("https://", "http://")):
            raise ConnectorError("the CalDAV URL must start with https://", service=self.service)
        self.base = base

    # ---- WebDAV plumbing ----------------------------------------------------------------------------

    def _abs(self, href: str) -> str:
        return urllib.parse.urljoin(self.base, href)

    def _multistatus(self, method: str, url: str, body: bytes, depth: str) -> list[ET.Element]:
        resp = self.conn.request(method, url, body=body, headers={**XML, "Depth": depth})
        try:
            root = ET.fromstring(resp.body)
        except ET.ParseError:
            raise ConnectorError("the CalDAV server sent a reply that is not XML", service=self.service) from None
        return root.findall("d:response", NS)

    @staticmethod
    def _href(response: ET.Element) -> str:
        return (response.findtext("d:href", default="", namespaces=NS) or "").strip()

    @staticmethod
    def _ok_prop(response: ET.Element) -> Optional[ET.Element]:
        for propstat in response.findall("d:propstat", NS):
            status = propstat.findtext("d:status", default="", namespaces=NS)
            if " 200 " in f" {status} ":
                return propstat.find("d:prop", NS)
        return None

    def _single_href(self, url: str, body: bytes, path: str) -> str:
        for response in self._multistatus("PROPFIND", url, body, "0"):
            prop = self._ok_prop(response)
            node = prop.find(path, NS) if prop is not None else None
            href = node.findtext("d:href", default="", namespaces=NS) if node is not None else ""
            if href:
                return self._abs(href.strip())
        return ""

    def _home(self) -> str:
        principal = self._single_href(self.base, PROPFIND_PRINCIPAL, "d:current-user-principal")
        home = self._single_href(principal, PROPFIND_HOME, "c:calendar-home-set") if principal else ""
        return home or self.base

    # ---- provider -----------------------------------------------------------------------------------

    def list_calendars(self) -> list[CalendarInfo]:
        home = self._home()
        out: list[CalendarInfo] = []
        for response in self._multistatus("PROPFIND", home, PROPFIND_CALENDARS, "1"):
            prop = self._ok_prop(response)
            if prop is None or prop.find("d:resourcetype/c:calendar", NS) is None:
                continue
            comps = prop.find("c:supported-calendar-component-set", NS)
            if comps is not None and len(comps) and not any(c.get("name") == "VEVENT" for c in comps):
                continue  # a task-only (VTODO) collection
            href = self._abs(self._href(response))
            privileges = prop.find("d:current-user-privilege-set", NS)
            writable = privileges is None or any(
                p.find(f"d:{name}", NS) is not None for p in privileges.findall("d:privilege", NS)
                for name in ("write", "write-content", "all"))
            out.append(CalendarInfo(
                service=self.service, id=href,
                name=(prop.findtext("d:displayname", default="", namespaces=NS) or "").strip() or href.rstrip("/").rsplit("/", 1)[-1],
                primary=not out, writable=writable,
                color=(prop.findtext("a:calendar-color", default="", namespaces=NS) or "")[:7],
                account=self.conn.credential.account))
        return out

    def list_events(self, calendar_id: str, start: datetime, end: datetime) -> list[Event]:
        events: list[Event] = []
        for response in self._multistatus("REPORT", calendar_id, _report(start, end), "1"):
            prop = self._ok_prop(response)
            if prop is None:
                continue
            data = prop.findtext("c:calendar-data", default="", namespaces=NS) or ""
            etag = (prop.findtext("d:getetag", default="", namespaces=NS) or "").strip()
            href = self._abs(self._href(response))
            for index, vevent in enumerate(ical.parse_events(data)):
                ev = self._event(calendar_id, href, vevent, data, etag, index)
                if ev is not None and ev.status != "cancelled" and ev.end > start and ev.start < end:
                    events.append(ev)
        return sorted(events, key=lambda e: e.start)

    def get_event(self, calendar_id: str, event_id: str) -> Optional[Event]:
        href = event_id.split("#", 1)[0]
        resp = self.conn.request("GET", href, headers={"Accept": "text/calendar"}, ok=(404, 410))
        if resp.status in (404, 410):
            return None
        vevents = ical.parse_events(resp.text)
        return self._event(calendar_id, href, vevents[0], resp.text, resp.headers.get("etag", ""), 0) if vevents else None

    def create_event(self, calendar_id: str, draft: EventDraft) -> Event:
        uid = f"{uuid.uuid4()}@vixi"
        href = calendar_id.rstrip("/") + f"/{uid.split('@')[0]}.ics"
        body = ical.build_event(uid, draft.title, draft.start, draft.end, all_day=draft.all_day,
                                location=draft.location, description=draft.description, attendees=draft.attendees)
        resp = self.conn.request("PUT", href, body=body.encode("utf-8"),
                                 headers={"Content-Type": "text/calendar; charset=utf-8", "If-None-Match": "*"})
        vevent = ical.parse_events(body)[0]
        return self._event(calendar_id, href, vevent, body, resp.headers.get("etag", ""), 0)  # type: ignore[return-value]

    def move_event(self, event: Event, start: datetime, end: datetime) -> Event:
        if event.recurring:
            raise ConnectorError("moving one occurrence of a repeating CalDAV event is not supported yet; "
                                 "change it in your calendar app", service=self.service)
        href = event.id.split("#", 1)[0]
        current = self.conn.request("GET", href, headers={"Accept": "text/calendar"})
        body = ical.reschedule(current.text, start, end, event.all_day)
        headers = {"Content-Type": "text/calendar; charset=utf-8"}
        etag = current.headers.get("etag") or event.etag
        if etag:
            headers["If-Match"] = etag
        resp = self.conn.request("PUT", href, body=body.encode("utf-8"), headers=headers)
        vevent = ical.parse_events(body)[0]
        return self._event(event.calendar_id, href, vevent, body, resp.headers.get("etag", ""), 0)  # type: ignore[return-value]

    def delete_event(self, event: Event) -> None:
        if event.recurring:
            raise ConnectorError("cancelling one occurrence of a repeating CalDAV event is not supported yet; "
                                 "change it in your calendar app", service=self.service)
        self.conn.request("DELETE", event.id.split("#", 1)[0], ok=(404, 410))

    def restore(self, event: Event) -> Event:
        """Put a deleted event back from its saved calendar object (undo of a cancel)."""
        href = event.id.split("#", 1)[0]
        body = str(event.raw or "")
        if not body:
            return self.create_event(event.calendar_id, EventDraft(event.title, event.start, event.end, event.all_day,
                                                                   event.location, event.description))
        self.conn.request("PUT", href, body=body.encode("utf-8"),
                          headers={"Content-Type": "text/calendar; charset=utf-8", "If-None-Match": "*"})
        return event

    def _event(self, calendar_id: str, href: str, vevent: ical.VEvent, data: str, etag: str,
               index: int) -> Optional[Event]:
        dtstart = vevent.get("DTSTART")
        if dtstart is None:
            return None
        start, all_day = ical.parse_time(dtstart, self.tz)
        dtend = vevent.get("DTEND")
        if dtend is not None:
            end, _ = ical.parse_time(dtend, self.tz)
        elif vevent.get("DURATION") is not None:
            end = start + ical.parse_duration(vevent.text("DURATION"))
        else:
            end = start + (timedelta(days=1) if all_day else timedelta(0))
        status = (vevent.text("STATUS") or "CONFIRMED").lower()
        attendees: list[str] = []
        for p in vevent.all("ATTENDEE"):
            addr = p.value
            if addr.lower().startswith("mailto:"):
                attendees.append(addr[7:])
        recurring = vevent.get("RRULE") is not None or vevent.get("RECURRENCE-ID") is not None
        event_id = href if not recurring else f"{href}#{vevent.text('RECURRENCE-ID') or index}"
        return Event(
            service=self.service, calendar_id=calendar_id, id=event_id, title=vevent.text("SUMMARY") or "(no title)",
            start=start, end=end, all_day=all_day, location=vevent.text("LOCATION"),
            description=vevent.text("DESCRIPTION"), attendees=attendees, status=status,
            busy=vevent.text("TRANSP").upper() != "TRANSPARENT", recurring=recurring, etag=etag,
            raw=data if not recurring else None)
