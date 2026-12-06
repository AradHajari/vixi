"""Microsoft Outlook calendar (Microsoft Graph v1.0). Times are asked for and sent in UTC."""

from __future__ import annotations

import urllib.parse
from datetime import UTC, date, datetime, time, tzinfo
from typing import Any, Optional

from ..connectors import Connection
from .model import CalendarInfo, Event, EventDraft

BASE = "https://graph.microsoft.com/v1.0"
UTC_PREFER = {"Prefer": 'outlook.timezone="UTC"'}


def _q(value: str) -> str:
    return urllib.parse.quote(value, safe="")


def _graph_time(dt: datetime) -> dict[str, str]:
    return {"dateTime": dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S"), "timeZone": "UTC"}


class MicrosoftCalendar:
    service = "microsoft-calendar"

    def __init__(self, conn: Connection, tz: tzinfo) -> None:
        self.conn = conn
        self.tz = tz

    def _pages(self, url: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        while url:
            data = self.conn.json("GET", url, headers=UTC_PREFER) or {}
            items.extend(data.get("value") or [])
            url = data.get("@odata.nextLink") or ""
        return items

    def list_calendars(self) -> list[CalendarInfo]:
        return [CalendarInfo(service=self.service, id=str(c["id"]), name=str(c.get("name") or "Calendar"),
                             primary=bool(c.get("isDefaultCalendar")), writable=bool(c.get("canEdit", True)),
                             color=str(c.get("hexColor") or ""),
                             account=str((c.get("owner") or {}).get("address") or ""))
                for c in self._pages(f"{BASE}/me/calendars?$top=100")]

    def list_events(self, calendar_id: str, start: datetime, end: datetime) -> list[Event]:
        params = urllib.parse.urlencode({
            "startDateTime": _graph_time(start)["dateTime"] + "Z", "endDateTime": _graph_time(end)["dateTime"] + "Z",
            "$top": "250", "$orderby": "start/dateTime"})
        items = self._pages(f"{BASE}/me/calendars/{_q(calendar_id)}/calendarView?{params}")
        return [e for e in (self._event(calendar_id, i) for i in items) if e is not None and e.status != "cancelled"]

    def get_event(self, calendar_id: str, event_id: str) -> Optional[Event]:
        resp = self.conn.request("GET", f"{BASE}/me/events/{_q(event_id)}", headers=UTC_PREFER, ok=(404,))
        return None if resp.status == 404 else self._event(calendar_id, resp.json() or {})

    def create_event(self, calendar_id: str, draft: EventDraft) -> Event:
        body: dict[str, Any] = {"subject": draft.title, **self._times(draft.start, draft.end, draft.all_day)}
        if draft.location:
            body["location"] = {"displayName": draft.location}
        if draft.description:
            body["body"] = {"contentType": "text", "content": draft.description}
        if draft.attendees:
            body["attendees"] = [{"emailAddress": {"address": a}, "type": "required"} for a in draft.attendees]
        data = self.conn.json("POST", f"{BASE}/me/calendars/{_q(calendar_id)}/events", json=body, headers=UTC_PREFER)
        return self._event(calendar_id, data)  # type: ignore[return-value]

    def move_event(self, event: Event, start: datetime, end: datetime) -> Event:
        data = self.conn.json("PATCH", f"{BASE}/me/events/{_q(event.id)}", json=self._times(start, end, event.all_day),
                              headers=UTC_PREFER)
        return self._event(event.calendar_id, data)  # type: ignore[return-value]

    def delete_event(self, event: Event) -> None:
        self.conn.request("DELETE", f"{BASE}/me/events/{_q(event.id)}", ok=(404,))

    def _times(self, start: datetime, end: datetime, all_day: bool) -> dict[str, Any]:
        if all_day:
            first, last = EventDraft("", start, end).all_day_dates()
            tzn = getattr(self.tz, "key", "UTC")
            return {"isAllDay": True,
                    "start": {"dateTime": f"{first.isoformat()}T00:00:00", "timeZone": tzn},
                    "end": {"dateTime": f"{last.isoformat()}T00:00:00", "timeZone": tzn}}
        return {"start": _graph_time(start), "end": _graph_time(end)}

    def _when(self, value: dict[str, Any], all_day: bool) -> datetime:
        raw = str(value.get("dateTime") or "")
        if all_day:
            return datetime.combine(date.fromisoformat(raw[:10]), time.min, tzinfo=self.tz)
        dt = datetime.fromisoformat(raw[:19])
        return dt.replace(tzinfo=UTC)  # asked for in UTC (Prefer header)

    def _event(self, calendar_id: str, item: dict[str, Any]) -> Optional[Event]:
        if not item or not item.get("id"):
            return None
        all_day = bool(item.get("isAllDay"))
        response = ((item.get("responseStatus") or {}).get("response") or "").lower()
        return Event(
            service=self.service, calendar_id=calendar_id, id=str(item["id"]),
            title=str(item.get("subject") or "(no title)"),
            start=self._when(item.get("start") or {}, all_day), end=self._when(item.get("end") or {}, all_day),
            all_day=all_day, location=str((item.get("location") or {}).get("displayName") or ""),
            description=str(item.get("bodyPreview") or ""),
            attendees=[str((a.get("emailAddress") or {}).get("address")) for a in item.get("attendees") or []
                       if (a.get("emailAddress") or {}).get("address")],
            status="cancelled" if item.get("isCancelled") else ("tentative" if response == "tentativelyaccepted" else "confirmed"),
            busy=item.get("showAs") not in ("free", "workingElsewhere") and response != "declined",
            recurring=item.get("type") in ("occurrence", "exception", "seriesMaster"),
            link=str(item.get("webLink") or ""), etag=str(item.get("@odata.etag") or ""))
