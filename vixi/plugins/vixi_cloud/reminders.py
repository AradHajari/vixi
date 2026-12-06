"""Location reminders on the owner's phone.

The agent cannot watch the owner's location, and should not: the phone does it. The tool
``vixi_location_reminder`` sends the owner a push notification whose tap target is a
``vixi://remind?…`` link (vixi/CONTRACT.md "Deep links"). The Vixi app asks the owner to confirm it
in a system dialog, geocodes the place on the phone if needed, and keeps a geofence that shows a
local notification on arrival or departure. Nothing about the owner's location comes back here,
so the tool cannot report whether or when the reminder fires.
"""

from __future__ import annotations

import json
import math
import urllib.parse
from typing import Any

from .push import CATEGORY_RE, PushClient, PushError, _truncate

CATEGORY = "location_reminder"
assert CATEGORY_RE.match(CATEGORY)
TITLE_MAX = 120
BODY_MAX = 500
PLACE_MAX = 300
RADIUS_MIN, RADIUS_MAX, RADIUS_DEFAULT = 100, 5000, 200
LINK_MAX = 2048  # /api/internal/push

SCHEMA: dict[str, Any] = {
    "name": "vixi_location_reminder",
    "description": (
        "Set a reminder on the owner's phone that goes off when they arrive at, or leave, a place "
        "(for example 'remind me to buy milk when I get to Safeway on Main Street'). The owner gets "
        "a notification and confirms the reminder on their phone; the phone then keeps it and shows "
        "it at the place, without sharing their location with you. Give a specific place: a full "
        "address or a named place with its street or city, or coordinates if you know them. You "
        "will not learn whether or when it fires. Use it only when the owner asks for a reminder "
        "tied to a place."),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "description": "What to remind them of, up to 120 characters, e.g. 'Buy milk'."},
            "body": {"type": "string", "description": "Optional detail shown in the reminder, up to 500 characters."},
            "place": {
                "type": "string",
                "description": "Address or place name the phone looks up, e.g. 'Safeway, 1641 Davie St, Vancouver'."},
            "latitude": {"type": "number", "description": "Optional latitude, with longitude, instead of or as well as place."},
            "longitude": {"type": "number", "description": "Optional longitude, with latitude."},
            "radius_m": {
                "type": "integer",
                "description": f"Optional size of the area in metres, {RADIUS_MIN}-{RADIUS_MAX}, default {RADIUS_DEFAULT}."},
            "when": {"type": "string", "enum": ["arrive", "leave"], "description": "Arrive (default) or leave."},
        },
        "required": ["title"],
        "additionalProperties": False,
    },
}


def _coordinate(value: Any, limit: float, name: str) -> float | None:
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise PushError(f"{name} must be a number") from None
    if not math.isfinite(number) or abs(number) > limit:
        raise PushError(f"{name} must be between -{limit:g} and {limit:g}")
    return number


def reminder_link(params: dict[str, Any]) -> tuple[str, str, str]:
    """Validate the tool's arguments. Returns (link, title, place description)."""
    title = _truncate(str(params.get("title") or ""), TITLE_MAX)
    if not title:
        raise PushError("title is required")
    place = _truncate(str(params.get("place") or ""), PLACE_MAX)
    lat = _coordinate(params.get("latitude"), 90, "latitude")
    lon = _coordinate(params.get("longitude"), 180, "longitude")
    if (lat is None) != (lon is None):
        raise PushError("give both latitude and longitude, or neither")
    if not place and lat is None:
        raise PushError("place (an address or place name) or latitude and longitude is required")
    when = str(params.get("when") or "arrive").strip().lower()
    if when not in ("arrive", "leave"):
        raise PushError("when must be 'arrive' or 'leave'")
    radius = params.get("radius_m")
    try:
        radius_m = int(radius) if radius not in (None, "") else RADIUS_DEFAULT
    except (TypeError, ValueError):
        raise PushError("radius_m must be a whole number of metres") from None
    radius_m = max(RADIUS_MIN, min(RADIUS_MAX, radius_m))

    def build(title: str, body: str, place: str) -> str:
        query: list[tuple[str, str]] = [("title", title)]
        if body:
            query.append(("body", body))
        if place:
            query.append(("place", place))
        if lat is not None and lon is not None:
            query += [("lat", f"{lat:.6f}"), ("lon", f"{lon:.6f}")]
        query += [("radius", str(radius_m)), ("when", when)]
        return "vixi://remind?" + urllib.parse.urlencode(query, quote_via=urllib.parse.quote)

    def shorter(text: str, floor: int) -> str:
        """About a fifth shorter, never below `floor`; a body under 10 characters goes."""
        target = max(floor, len(text) * 4 // 5)
        return _truncate(text, target) if target >= 10 else ""

    # The push url may be at most LINK_MAX characters, and non-Latin text grows up to nine times
    # when encoded: the optional body gives way first, then the place, then the title.
    body = _truncate(str(params.get("body") or ""), BODY_MAX)
    link = build(title, body, place)
    while len(link) > LINK_MAX:
        if body:
            body = shorter(body, 0)
        elif len(place) > 40:
            place = shorter(place, 40)
        elif len(title) > 20:
            title = shorter(title, 20)
        else:  # pragma: no cover - 20 + 40 characters always fit
            raise PushError("the reminder is too long")
        link = build(title, body, place)
    where = place or f"{lat:.4f}, {lon:.4f}"
    return link, title, ("when they leave " if when == "leave" else "when they arrive at ") + where


class ReminderTool:
    def __init__(self, client: PushClient) -> None:
        self.client = client

    def handle(self, params: dict[str, Any], **kwargs: Any) -> str:
        del kwargs
        params = params if isinstance(params, dict) else {}
        try:
            link, title, where = reminder_link(params)
        except PushError as exc:
            return json.dumps({"success": False, "error": str(exc)})
        # The payload is built here: build_payload only takes links to this Vixi's pages, and this
        # one is the app's own vixi:// link, which /api/internal/push accepts.
        payload = {
            "title": _truncate(f"Reminder: {title}", TITLE_MAX),
            "body": _truncate(f"Tap to turn on this reminder for {where}.", BODY_MAX),
            "url": link,
            "category": CATEGORY,
        }
        result = self.client.send(payload).as_dict()
        if result.get("success"):
            result["note"] = ("Sent to the owner's phone. The reminder starts once they confirm it there; "
                              "tell them to tap the notification if they have not.")
        return json.dumps(result)
