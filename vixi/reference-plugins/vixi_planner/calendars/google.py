"""Google Calendar (API v3)."""

from __future__ import annotations

import urllib.parse
from datetime import date, datetime, time, tzinfo
from typing import Any, Optional

from ..connectors import Connection, ConnectorError
from ..timeutil import utc_iso, zone
from .model import CalendarInfo, Event, EventDraft

BASE = "https://www.googleapis.com/calendar/v3"


def _q(value: str) -> str:
    return urllib.parse.quote(value, safe="")


class GoogleCalendar:
    service = "google-calendar"

    def __init__(self, conn: Connection, tz: tzinfo) -> None:
        self.conn = conn
        self.tz = tz

    def list_calendars(self) -> list[CalendarInfo]:
        out: list[CalendarInfo] = []
        page = ""
        while True:
            url = f"{BASE}/users/me/calendarList?maxResults=250" + (f"&pageToken={_q(page)}" if page else "")
            data = self.conn.json("GET", url) or {}
            for item in data.get("items") or []:
                if item.get("deleted") or item.get("hidden"):
                    continue
                out.append(CalendarInfo(
                    service=self.service, id=str(item["id"]), name=str(item.get("summaryOverride") or item.get("summary") or item["id"]),
                    primary=bool(item.get("primary")), writable=item.get("accessRole") in ("owner", "writer"),
                    color=str(item.get("backgroundColor") or ""), account=str(item["id"]) if item.get("primary") else ""))
            page = data.get("nextPageToken") or ""
            if not page:
                return out

    def list_events(self, calendar_id: str, start: datetime, end: datetime) -> list[Event]:
        events: list[Event] = []
        page = ""
        while True:
            params = {"timeMin": utc_iso(start), "timeMax": utc_iso(end), "singleEvents": "true",
                      "orderBy": "startTime", "maxResults": "250"}
            if page:
                params["pageToken"] = page
            url = f"{BASE}/calendars/{_q(calendar_id)}/events?{urllib.parse.urlencode(params)}"
            data = self.conn.json("GET", url) or {}
            for item in data.get("items") or []:
                ev = self._event(calendar_id, item)
                if ev is not None and ev.status != "cancelled":
                    events.append(ev)
            page = data.get("nextPageToken") or ""
            if not page:
                return events

    def get_event(self, calendar_id: str, event_id: str) -> Optional[Event]:
        resp = self.conn.request("GET", f"{BASE}/calendars/{_q(calendar_id)}/events/{_q(event_id)}", ok=(404, 410))
        return None if resp.status in (404, 410) else self._event(calendar_id, resp.json() or {})

    def create_event(self, calendar_id: str, draft: EventDraft) -> Event:
        body: dict[str, Any] = {"summary": draft.title, **self._times(draft.start, draft.end, draft.all_day)}
        if draft.location:
            body["location"] = draft.location
        if draft.description:
            body["description"] = draft.description
        if draft.attendees:
            body["attendees"] = [{"email": a} for a in draft.attendees]
        url = f"{BASE}/calendars/{_q(calendar_id)}/events" + ("?sendUpdates=all" if draft.attendees else "")
        return self._event(calendar_id, self.conn.json("POST", url, json=body))  # type: ignore[return-value]

    def move_event(self, event: Event, start: datetime, end: datetime) -> Event:
        url = f"{BASE}/calendars/{_q(event.calendar_id)}/events/{_q(event.id)}?sendUpdates=all"
        data = self.conn.json("PATCH", url, json=self._times(start, end, event.all_day))
        return self._event(event.calendar_id, data)  # type: ignore[return-value]

    def delete_event(self, event: Event) -> None:
        url = f"{BASE}/calendars/{_q(event.calendar_id)}/events/{_q(event.id)}?sendUpdates=all"
        self.conn.request("DELETE", url, ok=(404, 410))

    # ---- mapping ----------------------------------------------------------------------------------

    def _times(self, start: datetime, end: datetime, all_day: bool) -> dict[str, Any]:
        if all_day:
            first, last = EventDraft("", start, end).all_day_dates()
            return {"start": {"date": first.isoformat()}, "end": {"date": last.isoformat()}}
        tzn = getattr(self.tz, "key", None)
        start_d: dict[str, Any] = {"dateTime": start.isoformat()}
        end_d: dict[str, Any] = {"dateTime": end.isoformat()}
        if tzn:
            start_d["timeZone"] = end_d["timeZone"] = tzn
        return {"start": start_d, "end": end_d}

    def _when(self, value: dict[str, Any]) -> tuple[datetime, bool]:
        if value.get("dateTime"):
            dt = datetime.fromisoformat(str(value["dateTime"]))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=zone(str(value.get("timeZone") or "")) or self.tz)
            return dt, False
        d = date.fromisoformat(str(value.get("date")))
        return datetime.combine(d, time.min, tzinfo=self.tz), True

    def _event(self, calendar_id: str, item: dict[str, Any]) -> Optional[Event]:
        if not item or not item.get("id"):
            return None
        try:
            start, all_day = self._when(item.get("start") or {})
            end, _ = self._when(item.get("end") or item.get("start") or {})
        except (ValueError, TypeError):
            raise ConnectorError(f"Google Calendar sent an event without a usable time ({item.get('id')})")
        attendees = item.get("attendees") or []
        declined = any(a.get("self") and a.get("responseStatus") == "declined" for a in attendees)
        return Event(
            service=self.service, calendar_id=calendar_id, id=str(item["id"]),
            title=str(item.get("summary") or "(no title)"), start=start, end=end, all_day=all_day,
            location=str(item.get("location") or ""), description=str(item.get("description") or ""),
            attendees=[str(a.get("email")) for a in attendees if a.get("email") and not a.get("self")],
            status=str(item.get("status") or "confirmed"),
            busy=item.get("transparency") != "transparent" and not declined,
            recurring=bool(item.get("recurringEventId") or item.get("recurrence")),
            link=str(item.get("htmlLink") or ""), etag=str(item.get("etag") or ""))
