"""The morning brief: today's calendar, due tasks, important unread mail and the weather.

:func:`compose` gathers the parts (each one optional: a part that is not connected or fails is left
out and named in ``skipped``), :func:`render` writes them as a short plain-text message. The
``vixi_morning_brief`` tool returns both, and the Morning brief routine template
(:data:`BLUEPRINT`) asks the agent to call it and send the result on.
"""

from __future__ import annotations

import itertools
import logging
import urllib.parse
from datetime import date, datetime, tzinfo
from typing import Any, Callable, Optional

from .calendars.service import CalendarService
from .connectors import ConnectorError, Connectors, Response
from .tasks.store import TaskStore
from .timeutil import day_window

logger = logging.getLogger(__name__)

MAIL_LIMIT = 5
WEATHER_CODES = {
    0: "clear", 1: "mostly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle", 57: "freezing drizzle",
    61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain",
    71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains", 80: "rain showers", 81: "rain showers",
    82: "heavy rain showers", 85: "snow showers", 86: "heavy snow showers", 95: "thunderstorms",
    96: "thunderstorms with hail", 99: "thunderstorms with hail",
}

BLUEPRINT: dict[str, Any] = {
    "key": "morning-brief",
    "title": "Vixi morning brief",
    "description": "Every morning: today's calendar, tasks due today or overdue, important unread mail and the weather, in one short message.",
    "category": "daily",
    "schedule_template": "{minute} {hour} * * {dow}",
    "prompt_template": (
        "It is the start of the user's day. Call the vixi_morning_brief tool and send its `text` as the "
        "message, lightly edited: keep it short and scannable, keep every time and title exactly as given, "
        "and add at most one line of advice when something needs preparing (an early meeting, a clash, "
        "an overdue task, rain). Do not change the calendar, tasks or mail. If the tool reports that "
        "nothing is connected, send the date and the weather and one line on connecting a calendar. "
        "Phone push: {push}. When it is 'on' and the vixi_notify tool is available, also call vixi_notify "
        "with the title 'Your morning brief' and the first two lines of the message as its body."
    ),
    "slots": [
        {"name": "time", "type": "time", "label": "What time?", "default": "07:30", "help": "24h local time, e.g. 07:30"},
        {"name": "recurrence", "type": "weekdays", "label": "Repeat on", "default": "weekdays",
         "options": ("everyday", "weekdays", "weekends")},
        {"name": "deliver", "type": "enum", "label": "Where to deliver?", "default": "local",
         "options": ("local", "origin", "telegram", "discord", "slack", "whatsapp", "signal", "email"), "strict": False,
         "help": "local = a desktop notification and the Vixi inbox; or any connected messaging platform"},
        {"name": "push", "type": "enum", "label": "Also push to my phone (Vixi Cloud)?", "default": "off",
         "options": ("off", "on")},
    ],
    "deliver_default": "local",
    "tags": ("daily", "briefing", "calendar", "tasks"),
}


# ── parts ────────────────────────────────────────────────────────────────────────────────────────────

def _calendar(service: CalendarService, day: date, tz: tzinfo) -> dict[str, Any]:
    start, end = day_window(day, tz)
    data = service.events(start, end)
    events = [e for e in data["events"] if e.get("busy", True) or e.get("all_day")]
    clashes = []
    timed = [e for e in events if not e.get("all_day")]
    for a, b in itertools.pairwise(timed):
        if b["start"] < a["end"]:
            clashes.append(f"{a['title']} / {b['title']}")
    return {"events": events, "clashes": clashes, "errors": data["errors"]}


def _tasks(store: TaskStore) -> dict[str, Any]:
    today = store.list("today")
    overdue = [t for t in today if t.get("overdue")]
    due = [t for t in today if not t.get("overdue")]
    return {"overdue": overdue, "today": due}


def _gmail(conn: Any) -> list[dict[str, str]]:
    base = "https://gmail.googleapis.com/gmail/v1/users/me/messages"
    q = urllib.parse.urlencode({"q": "is:unread is:important newer_than:2d -category:promotions", "maxResults": MAIL_LIMIT})
    ids = [m["id"] for m in (conn.json("GET", f"{base}?{q}") or {}).get("messages") or []]
    out = []
    for mid in ids[:MAIL_LIMIT]:
        msg = conn.json("GET", f"{base}/{urllib.parse.quote(mid, safe='')}?format=metadata"
                               "&metadataHeaders=From&metadataHeaders=Subject") or {}
        headers = {h.get("name", "").lower(): h.get("value", "") for h in (msg.get("payload") or {}).get("headers") or []}
        out.append({"from": _sender(headers.get("from", "")), "subject": headers.get("subject", "(no subject)")})
    return out


def _outlook(conn: Any) -> list[dict[str, str]]:
    params = urllib.parse.urlencode({
        "$filter": "isRead eq false and inferenceClassification eq 'focused'",
        "$top": str(MAIL_LIMIT), "$select": "subject,from,importance,receivedDateTime",
        "$orderby": "receivedDateTime desc"})
    items = (conn.json("GET", f"https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?{params}") or {}).get("value") or []
    return [{"from": _sender(((m.get("from") or {}).get("emailAddress") or {}).get("name") or
                             ((m.get("from") or {}).get("emailAddress") or {}).get("address") or ""),
             "subject": str(m.get("subject") or "(no subject)"),
             **({"important": "yes"} if m.get("importance") == "high" else {})} for m in items]


def _sender(value: str) -> str:
    value = value.strip()
    if "<" in value:
        name = value.split("<", 1)[0].strip().strip('"')
        return name or value.split("<", 1)[1].rstrip(">")
    return value


def _mail(connectors: Connectors) -> Optional[dict[str, Any]]:
    found = False
    messages: list[dict[str, str]] = []
    errors: list[str] = []
    for service, reader in (("gmail", _gmail), ("outlook-mail", _outlook)):
        conn = connectors.get(service)
        if conn is None:
            continue
        found = True
        try:
            messages.extend(reader(conn))
        except ConnectorError as exc:
            errors.append(str(exc))
    return {"messages": messages[:MAIL_LIMIT * 2], "errors": errors} if found else None


def _place(location: str, tz: tzinfo) -> str:
    if location.strip():
        return location.strip()
    key = getattr(tz, "key", "") or ""
    return key.rsplit("/", 1)[-1].replace("_", " ") if "/" in key else ""


def weather(transport: Callable[..., Response], location: str, tz: tzinfo, day: date) -> Optional[dict[str, Any]]:
    """Today's forecast from Open-Meteo (no key). *location*: a city or ``lat,lon``."""
    place = _place(location, tz)
    if not place:
        return None
    name = place
    try:
        lat_s, _, lon_s = place.partition(",")
        lat, lon = float(lat_s), float(lon_s)
    except ValueError:
        url = "https://geocoding-api.open-meteo.com/v1/search?" + urllib.parse.urlencode({"name": place, "count": 1})
        resp = transport("GET", url, headers={"Accept": "application/json"}, body=None)
        hits = (resp.json() or {}).get("results") or [] if resp.status == 200 else []
        if not hits:
            return None
        lat, lon, name = float(hits[0]["latitude"]), float(hits[0]["longitude"]), str(hits[0].get("name") or place)
    url = "https://api.open-meteo.com/v1/forecast?" + urllib.parse.urlencode({
        "latitude": f"{lat:.3f}", "longitude": f"{lon:.3f}", "timezone": "auto", "start_date": day.isoformat(),
        "end_date": day.isoformat(),
        "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max"})
    resp = transport("GET", url, headers={"Accept": "application/json"}, body=None)
    if resp.status != 200:
        return None
    daily = (resp.json() or {}).get("daily") or {}

    def first(key: str) -> Any:
        values = daily.get(key) or [None]
        return values[0]
    code = first("weather_code")
    return {"place": name, "summary": WEATHER_CODES.get(int(code), "") if code is not None else "",
            "high": first("temperature_2m_max"), "low": first("temperature_2m_min"),
            "rain_chance": first("precipitation_probability_max")}


# ── compose and render ──────────────────────────────────────────────────────────────────────────────

def compose(*, calendar: CalendarService, tasks: TaskStore, connectors: Connectors, tz: tzinfo, now: datetime,
            weather_location: str = "", include_mail: bool = True) -> dict[str, Any]:
    day = now.astimezone(tz).date()
    brief: dict[str, Any] = {"date": day.isoformat(), "weekday": day.strftime("%A"), "skipped": []}
    if calendar.providers():
        try:
            brief["calendar"] = _calendar(calendar, day, tz)
        except (ConnectorError, ValueError) as exc:
            brief["skipped"].append(f"calendar: {exc}")
    else:
        brief["skipped"].append("calendar: none connected")
    brief["tasks"] = _tasks(tasks)
    if include_mail:
        try:
            mail = _mail(connectors)
        except (ConnectorError, ValueError, OSError) as exc:  # mail is a bonus; never lose the brief over it
            logger.info("brief: mail failed: %s", exc)
            mail = None
            brief["skipped"].append("mail: unavailable")
        except Exception:
            logger.exception("brief: mail failed")
            mail = None
            brief["skipped"].append("mail: unavailable")
        if mail is None:
            brief["skipped"].append("mail: none connected")
        else:
            brief["mail"] = mail
    try:
        forecast = weather(connectors.transport, weather_location, tz, day)
    except (ConnectorError, ValueError, KeyError, TypeError) as exc:
        logger.info("brief: weather failed: %s", exc)
        forecast = None
    if forecast:
        brief["weather"] = forecast
    else:
        brief["skipped"].append("weather: no location" if not _place(weather_location, tz) else "weather: unavailable")
    brief["text"] = render(brief, tz)
    return brief


def _clock(value: str, tz: tzinfo) -> str:
    try:
        return datetime.fromisoformat(value).astimezone(tz).strftime("%H:%M")
    except ValueError:
        return value


def render(brief: dict[str, Any], tz: tzinfo) -> str:
    day = date.fromisoformat(brief["date"])
    lines = [f"Good morning. {day.strftime('%A %d %B')}."]
    w = brief.get("weather")
    if w:
        temps = ""
        if w.get("high") is not None and w.get("low") is not None:
            temps = f", {round(w['low'])}–{round(w['high'])}°"
        rain = f", {w['rain_chance']}% chance of rain" if (w.get("rain_chance") or 0) >= 30 else ""
        lines.append(f"Weather in {w['place']}: {w.get('summary') or 'forecast'}{temps}{rain}.")
    cal = brief.get("calendar")
    if cal is not None:
        events = cal["events"]
        if events:
            lines.append("")
            lines.append(f"Calendar ({len(events)}):")
            for e in events:
                when = "all day" if e.get("all_day") else f"{_clock(e['start'], tz)}–{_clock(e['end'], tz)}"
                where = f" @ {e['location']}" if e.get("location") else ""
                lines.append(f"• {when} {e['title']}{where}")
            for clash in cal.get("clashes") or []:
                lines.append(f"  Overlap: {clash}")
        else:
            lines.append("")
            lines.append("Calendar: nothing scheduled today.")
    t = brief.get("tasks") or {}
    if t.get("overdue") or t.get("today"):
        lines.append("")
        lines.append("Tasks:")
        for task in t.get("overdue", [])[:6]:
            lines.append(f"• {task['title']} (overdue since {str(task['due'])[:10]})")
        for task in t.get("today", [])[:6]:
            at = f" at {_clock(task['due'], tz)}" if task.get("due") and len(str(task["due"])) > 10 else ""
            lines.append(f"• {task['title']}{at}")
    mail = brief.get("mail")
    if mail and mail.get("messages"):
        lines.append("")
        lines.append("Mail that may need you:")
        for m in mail["messages"][:MAIL_LIMIT]:
            lines.append(f"• {m['from']}: {m['subject']}")
    return "\n".join(lines)
