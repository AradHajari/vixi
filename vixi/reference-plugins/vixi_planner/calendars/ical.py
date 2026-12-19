"""The small part of iCalendar (RFC 5545) CalDAV needs here: read VEVENTs, write one, shift its times."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import Optional

from ..timeutil import zone

_DURATION_RE = re.compile(r"^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")


@dataclass
class Prop:
    name: str
    params: dict[str, str]
    value: str


@dataclass
class VEvent:
    props: list[Prop] = field(default_factory=list)

    def get(self, name: str) -> Optional[Prop]:
        return next((p for p in self.props if p.name == name), None)

    def all(self, name: str) -> list[Prop]:
        return [p for p in self.props if p.name == name]

    def text(self, name: str) -> str:
        p = self.get(name)
        return unescape(p.value) if p else ""


def unfold(text: str) -> list[str]:
    lines: list[str] = []
    for raw in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if raw[:1] in (" ", "\t") and lines:
            lines[-1] += raw[1:]
        elif raw:
            lines.append(raw)
    return lines


def _parse_line(line: str) -> Prop:
    # NAME;PARAM=a;PARAM2="b:c":value  (a colon inside a quoted parameter is not the separator)
    in_quote = False
    split = -1
    for i, ch in enumerate(line):
        if ch == '"':
            in_quote = not in_quote
        elif ch == ":" and not in_quote:
            split = i
            break
    head, value = (line[:split], line[split + 1:]) if split >= 0 else (line, "")
    parts = head.split(";")
    params: dict[str, str] = {}
    for part in parts[1:]:
        key, _, val = part.partition("=")
        params[key.upper()] = val.strip('"')
    return Prop(parts[0].upper(), params, value)


def parse_events(text: str) -> list[VEvent]:
    events: list[VEvent] = []
    current: Optional[VEvent] = None
    depth = 0
    for line in unfold(text):
        upper = line.upper()
        if upper == "BEGIN:VEVENT":
            current, depth = VEvent(), 0
            continue
        if current is None:
            continue
        if upper.startswith("BEGIN:"):
            depth += 1  # VALARM and friends: skip their properties
            continue
        if upper.startswith("END:"):
            if upper == "END:VEVENT" and depth == 0:
                events.append(current)
                current = None
            else:
                depth = max(0, depth - 1)
            continue
        if depth == 0:
            current.props.append(_parse_line(line))
    return events


def unescape(value: str) -> str:
    return (value.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",")
            .replace("\\;", ";").replace("\\\\", "\\"))


def escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def parse_time(prop: Prop, fallback_tz: tzinfo) -> tuple[datetime, bool]:
    """(aware datetime, is a whole day)."""
    value = prop.value.strip()
    if prop.params.get("VALUE", "").upper() == "DATE" or re.fullmatch(r"\d{8}", value):
        d = date(int(value[:4]), int(value[4:6]), int(value[6:8]))
        return datetime.combine(d, time.min, tzinfo=fallback_tz), True
    dt = datetime.strptime(value.rstrip("Z"), "%Y%m%dT%H%M%S")
    if value.endswith("Z"):
        return dt.replace(tzinfo=UTC), False
    tz = zone(prop.params.get("TZID", "")) if prop.params.get("TZID") else None
    return dt.replace(tzinfo=tz or fallback_tz), False


def parse_duration(value: str) -> timedelta:
    m = _DURATION_RE.match(value.strip())
    if not m:
        return timedelta(0)
    sign = -1 if m.group(1) == "-" else 1
    w, d, h, mi, s = (int(x or 0) for x in m.groups()[1:])
    return sign * timedelta(weeks=w, days=d, hours=h, minutes=mi, seconds=s)


def fmt_utc(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")


def fmt_date(d: date) -> str:
    return d.strftime("%Y%m%d")


def fold(line: str) -> str:
    out, chunk = [], line
    while len(chunk.encode("utf-8")) > 75:
        cut = 75
        while len(chunk[:cut].encode("utf-8")) > 75:
            cut -= 1
        out.append(chunk[:cut])
        chunk = " " + chunk[cut:]
    out.append(chunk)
    return "\r\n".join(out)


def build_event(uid: str, title: str, start: datetime, end: datetime, *, all_day: bool, location: str = "",
                description: str = "", attendees: Optional[list[str]] = None, stamp: Optional[datetime] = None) -> str:
    stamp = stamp or datetime.now(UTC)
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vixi AI//Vixi Planner//EN", "BEGIN:VEVENT",
             f"UID:{uid}", f"DTSTAMP:{fmt_utc(stamp)}"]
    lines += _time_lines(start, end, all_day)
    lines.append(f"SUMMARY:{escape(title)}")
    if location:
        lines.append(f"LOCATION:{escape(location)}")
    if description:
        lines.append(f"DESCRIPTION:{escape(description)}")
    for a in attendees or []:
        lines.append(f"ATTENDEE;RSVP=TRUE:mailto:{a}")
    lines += ["END:VEVENT", "END:VCALENDAR"]
    return "\r\n".join(fold(line) for line in lines) + "\r\n"


def _time_lines(start: datetime, end: datetime, all_day: bool) -> list[str]:
    if all_day:
        last = end.date() if end.date() > start.date() else start.date() + timedelta(days=1)
        return [f"DTSTART;VALUE=DATE:{fmt_date(start.date())}", f"DTEND;VALUE=DATE:{fmt_date(last)}"]
    return [f"DTSTART:{fmt_utc(start)}", f"DTEND:{fmt_utc(end)}"]


def reschedule(ics: str, start: datetime, end: datetime, all_day: bool) -> str:
    """The same calendar object with the first VEVENT's DTSTART/DTEND (or DURATION) replaced and
    SEQUENCE raised; everything else, alarms and time zones included, is kept as it was."""
    out: list[str] = []
    in_event = False
    depth = 0
    done = False
    seq_seen = False
    for line in unfold(ics):
        upper = line.upper()
        if upper == "BEGIN:VEVENT" and not done:
            in_event, depth = True, 0
            out.append(line)
            continue
        if in_event:
            if upper.startswith("BEGIN:"):
                depth += 1
            elif upper.startswith("END:"):
                if upper == "END:VEVENT" and depth == 0:
                    if not seq_seen:
                        out.append("SEQUENCE:1")
                    out.extend(_time_lines(start, end, all_day))
                    in_event, done = False, True
                    out.append(line)
                    continue
                depth = max(0, depth - 1)
            elif depth == 0:
                name = _parse_line(line).name
                if name in ("DTSTART", "DTEND", "DURATION"):
                    continue
                if name == "SEQUENCE":
                    seq_seen = True
                    try:
                        line = f"SEQUENCE:{int(_parse_line(line).value) + 1}"
                    except ValueError:
                        line = "SEQUENCE:1"
        out.append(line)
    return "\r\n".join(fold(line) for line in out) + "\r\n"
