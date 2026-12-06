"""Times in the user's zone: parsing what the model or the UI sends, day windows, short labels."""

from __future__ import annotations

import logging
import re
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import Optional
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

_DURATION_RE = re.compile(r"^\s*(\d+)\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?|w|weeks?)\s*$", re.IGNORECASE)


def user_tz() -> tzinfo:
    """The profile's zone (Hermes' timezone setting), else the machine's local zone."""
    try:
        from hermes_time import get_timezone
        tz = get_timezone()
        if tz is not None:
            return tz
    except (ImportError, OSError, ValueError, KeyError):  # no Hermes, or a zone name that does not resolve
        logger.debug("vixi-planner: Hermes timezone unavailable; using the local zone", exc_info=True)
    return datetime.now().astimezone().tzinfo or UTC


def tz_name(tz: tzinfo) -> str:
    return getattr(tz, "key", None) or datetime.now(tz).tzname() or "UTC"


def now(tz: Optional[tzinfo] = None) -> datetime:
    return datetime.now(tz or user_tz())


def parse_when(value: str, tz: tzinfo) -> datetime:
    """An aware datetime from ISO 8601 (offset or naive = the user's zone), or a date (its midnight)."""
    text = str(value or "").strip()
    if not text:
        raise ValueError("a time is required")
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        raise ValueError(f"not an ISO 8601 time: {value!r} (use e.g. 2026-12-08T15:00 or 2026-12-08)") from None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=tz)
    return parsed


def parse_date(value: str) -> date:
    try:
        return date.fromisoformat(str(value).strip()[:10])
    except ValueError:
        raise ValueError(f"not a date: {value!r} (use YYYY-MM-DD)") from None


def is_date_only(value: str) -> bool:
    return bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(value or "").strip()))


def parse_duration(value: str) -> timedelta:
    m = _DURATION_RE.match(str(value or ""))
    if not m:
        raise ValueError(f"not a duration: {value!r} (use e.g. 30m, 2h, 1d, 1w)")
    n, unit = int(m.group(1)), m.group(2).lower()[0]
    return {"m": timedelta(minutes=n), "h": timedelta(hours=n), "d": timedelta(days=n), "w": timedelta(weeks=n)}[unit]


def day_start(d: date, tz: tzinfo) -> datetime:
    return datetime.combine(d, time.min, tzinfo=tz)


def day_window(d: date, tz: tzinfo) -> tuple[datetime, datetime]:
    start = day_start(d, tz)
    return start, day_start(d + timedelta(days=1), tz)


def parse_hhmm(value: str, default: time) -> time:
    m = re.fullmatch(r"\s*(\d{1,2}):(\d{2})\s*", str(value or ""))
    if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
        return default
    return time(int(m.group(1)), int(m.group(2)))


def parse_hours(value: str) -> tuple[time, time]:
    """``"09:00-18:00"`` -> (09:00, 18:00); anything malformed is the default 09:00-18:00."""
    first, _, second = str(value or "").partition("-")
    start, end = parse_hhmm(first, time(9)), parse_hhmm(second, time(18))
    return (start, end) if start < end else (time(9), time(18))


def iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def utc_iso(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def label(dt: datetime, tz: tzinfo, *, with_day: bool = True) -> str:
    local = dt.astimezone(tz)
    clock = local.strftime("%H:%M")
    return f"{local.strftime('%a %d %b')} {clock}" if with_day else clock


def zone(name: str) -> Optional[tzinfo]:
    try:
        return ZoneInfo(name)
    except (KeyError, ValueError, TypeError, OSError):  # ZoneInfoNotFoundError is a KeyError
        return None
