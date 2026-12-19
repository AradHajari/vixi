"""Provider-neutral calendar records and the interface every calendar provider implements."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Optional, Protocol


@dataclass
class CalendarInfo:
    service: str
    id: str
    name: str
    primary: bool = False
    writable: bool = True
    color: str = ""
    account: str = ""


@dataclass
class Event:
    service: str
    calendar_id: str
    id: str
    title: str
    start: datetime
    end: datetime
    all_day: bool = False
    location: str = ""
    description: str = ""
    attendees: list[str] = field(default_factory=list)
    status: str = "confirmed"        # confirmed | tentative | cancelled
    busy: bool = True                # False for "free"/transparent events and declined invitations
    recurring: bool = False
    link: str = ""
    etag: str = ""
    raw: Any = None                  # provider payload kept for update and undo (CalDAV: the ICS text)

    def snapshot(self) -> dict[str, Any]:
        data = asdict(self)
        data["start"], data["end"] = self.start.isoformat(), self.end.isoformat()
        return data

    @classmethod
    def from_snapshot(cls, data: dict[str, Any]) -> Event:
        data = dict(data)
        data["start"], data["end"] = datetime.fromisoformat(data["start"]), datetime.fromisoformat(data["end"])
        return cls(**data)


@dataclass
class EventDraft:
    title: str
    start: datetime
    end: datetime
    all_day: bool = False
    location: str = ""
    description: str = ""
    attendees: list[str] = field(default_factory=list)

    def all_day_dates(self) -> tuple[date, date]:
        """(first day, day after the last day): the exclusive end every provider uses."""
        first = self.start.date()
        last = self.end.date()
        if last <= first:
            last = first + timedelta(days=1)
        return first, last


class CalendarProvider(Protocol):
    service: str

    def list_calendars(self) -> list[CalendarInfo]: ...

    def list_events(self, calendar_id: str, start: datetime, end: datetime) -> list[Event]: ...

    def create_event(self, calendar_id: str, draft: EventDraft) -> Event: ...

    def move_event(self, event: Event, start: datetime, end: datetime) -> Event: ...

    def delete_event(self, event: Event) -> None: ...

    def get_event(self, calendar_id: str, event_id: str) -> Optional[Event]: ...
