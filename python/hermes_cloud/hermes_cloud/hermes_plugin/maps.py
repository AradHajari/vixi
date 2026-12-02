"""Maps for everyday use (docs/INTEGRATIONS.md §2): the ``maps`` tool of shopping.py, extended in place.

shopping.py (shipped, docs/SHOPPING.md) owns the OpenStreetMap client: Nominatim geocoding (1 request/s, a User-Agent,
cache), OSRM routing and Overpass places. This module re-registers the same tool name in the same toolset (allowed by the
registry: same-toolset re-registration replaces the entry) with:

* ``directions``: turn-by-turn steps plus the route line (OSRM ``steps=true``), for "how do I get to", "directions to";
* the route line on ``route`` too, so the chat can draw it;
* a ``card`` on every answer: ``{kind: "map", view: route|places, markers, line?, summary?, steps?, link}``; the chat
  draws it as a small schematic map (no third-party tiles: nothing about the user's places leaves the app to draw it);
* ``origin`` "here" / "me" / empty with nothing to go on: ``needs_location`` + a ``location_ask`` card (the user's device
  shares its position only when they tap "Use my location"). Maps never guess the user's city.

Transit uses Transitous (schedules from the agencies' open GTFS feeds: legs, lines, times); every card carries Google and
Apple Maps links, and nearby places say whether they are open now (from OpenStreetMap's opening_hours).

Every other action goes to ``shopping.handle_maps`` unchanged; the schema is shopping's schema plus ``directions`` and
``device``, built at import time so a change in shopping.py carries over. Stdlib only.
"""
from __future__ import annotations

import copy
import json
import math
import os
import re
import urllib.error
import urllib.parse
from datetime import datetime, timezone
from typing import Any

from . import shopping as sh

TOOLSET = sh.TOOLSET
MAX_LINE_POINTS = 120
MAX_STEPS = 40
_HERE = {"here", "me", "my location", "current location", "where i am", "my place"}
# Transitous (transitous.org): a free, community-run public transit router over the open GTFS feeds of most countries.
TRANSIT_URL = os.environ.get("VIXI_TRANSIT_URL", "https://api.transitous.org/api/v1/plan")


def _ok(**kw: Any) -> str:
    return json.dumps({"ok": True, **kw}, ensure_ascii=False)


# ------------------------------------------------------------------------------------------------------------ geometry
def simplify(points: list[list[float]], max_points: int = MAX_LINE_POINTS) -> list[list[float]]:
    """Douglas-Peucker on [lat, lon] until at most ``max_points`` remain (keeps the ends), 5 decimals."""
    if len(points) <= max_points:
        return [[round(a, 5), round(b, 5)] for a, b in points]

    def dp(pts: list[list[float]], eps: float) -> list[list[float]]:
        keep = [False] * len(pts)
        keep[0] = keep[-1] = True
        stack = [(0, len(pts) - 1)]
        while stack:
            i, j = stack.pop()
            (ay, ax), (by, bx) = pts[i], pts[j]
            dx, dy = bx - ax, by - ay
            norm = math.hypot(dx, dy) or 1e-12
            best, idx = -1.0, -1
            for k in range(i + 1, j):
                py, px = pts[k]
                d = abs(dy * (px - ax) - dx * (py - ay)) / norm
                if d > best:
                    best, idx = d, k
            if idx > 0 and best > eps:
                keep[idx] = True
                stack += [(i, idx), (idx, j)]
        return [p for p, k in zip(pts, keep) if k]

    eps = 1e-5
    out = dp(points, eps)
    while len(out) > max_points:
        eps *= 2
        out = dp(points, eps)
    return [[round(a, 5), round(b, 5)] for a, b in out]


def _bbox(pts: list[list[float]]) -> list[float]:
    lats, lons = [p[0] for p in pts], [p[1] for p in pts]
    return [round(min(lats), 5), round(min(lons), 5), round(max(lats), 5), round(max(lons), 5)]


# --------------------------------------------------------------------------------------------------------- OSRM steps
_TURN = {"left": "left", "right": "right", "slight left": "slightly left", "slight right": "slightly right",
         "sharp left": "sharp left", "sharp right": "sharp right", "straight": "straight", "uturn": "around"}


def step_text(s: dict[str, Any]) -> str:
    m = s.get("maneuver") or {}
    kind, mod = m.get("type", ""), m.get("modifier", "")
    road = s.get("name") or s.get("ref") or ""
    on = f" onto {road}" if road else ""
    turn = _TURN.get(mod, mod)
    if kind == "depart":
        return f"Head {_heading(m.get('bearing_after'))}" + (f" on {road}" if road else "")
    if kind == "arrive":
        side = f" on the {mod}" if mod in ("left", "right") else ""
        return f"Arrive at the destination{side}"
    if kind in ("turn", "end of road", "fork"):
        return (f"Keep {turn}" if kind == "fork" else f"Turn {turn}") + on
    if kind in ("roundabout", "rotary", "exit roundabout", "exit rotary"):
        ex = m.get("exit")
        return f"At the roundabout, take exit {ex}{on}" if ex else f"Go through the roundabout{on}"
    if kind in ("merge", "on ramp", "off ramp"):
        return {"merge": "Merge", "on ramp": "Take the ramp", "off ramp": "Take the exit"}[kind] + (f" {turn}" if turn else "") + on
    if kind == "new name":
        return f"Continue{on}" if on else "Continue"
    if kind == "continue":
        return f"Continue {turn}{on}".replace("Continue straight", "Continue straight").strip()
    return f"Continue{on}"


_TURN_KEY = {"left": "left", "right": "right", "slight left": "slightLeft", "slight right": "slightRight", "sharp left": "sharpLeft",
             "sharp right": "sharpRight", "straight": "straight", "uturn": "uturn"}
_DIR_KEY = {"north": "n", "northeast": "ne", "east": "e", "southeast": "se", "south": "s", "southwest": "sw", "west": "w", "northwest": "nw"}


def step_parts(s: dict[str, Any]) -> dict[str, Any]:
    """The same step as step_text, as a message key + values, so every client words it in the user's language."""
    m = s.get("maneuver") or {}
    kind, mod = m.get("type", ""), m.get("modifier", "")
    road = s.get("name") or s.get("ref") or ""
    turn = _TURN_KEY.get(mod)
    onto = "Onto" if road else ""
    if kind == "depart":
        d = _DIR_KEY.get(_heading(m.get("bearing_after")))
        k = ("departOn" if road else "depart") if d else ("contOnto" if road else "cont")
    elif kind == "arrive":
        k = {"left": "arriveLeft", "right": "arriveRight"}.get(mod, "arrive")
        d = None
    elif kind in ("turn", "end of road", "fork") and turn:
        k, d = ("keep" if kind == "fork" else "turn") + onto, None
    elif kind in ("roundabout", "rotary", "exit roundabout", "exit rotary"):
        k, d = ("roundaboutExit" + onto) if m.get("exit") else "roundabout", None
    elif kind in ("merge", "on ramp", "off ramp"):
        k, d = {"merge": "merge", "on ramp": "ramp", "off ramp": "exitRamp"}[kind] + onto, None
    elif kind == "continue" and turn and turn != "straight":
        k, d = "contTurn", None
    else:
        k, d = "cont" + onto, None
    out: dict[str, Any] = {"k": k}
    if road and "Onto" in k or k == "departOn":
        out["road"] = road
    if turn and k.startswith(("turn", "keep", "contTurn")):
        out["turn"] = turn
    if d:
        out["dir"] = d
    if k.startswith("roundaboutExit"):
        out["exit"] = m.get("exit")
    return out


def _heading(b: Any) -> str:
    try:
        return ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"][int(((float(b) % 360) + 22.5) // 45) % 8]
    except (TypeError, ValueError):
        return "out"


def osrm_route(o: dict[str, Any], d: dict[str, Any], mode: str, *, steps: bool) -> dict[str, Any] | None:
    base = sh.OSRM.get(mode)
    if not base:
        return None
    q = "overview=full&geometries=geojson" + ("&steps=true" if steps else "")
    try:
        j = sh._get_json(f"{base}/{o['lon']},{o['lat']};{d['lon']},{d['lat']}?{q}")
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None
    if not j or j.get("code") != "Ok" or not j.get("routes"):
        return None
    r = j["routes"][0]
    line = [[c[1], c[0]] for c in ((r.get("geometry") or {}).get("coordinates") or [])]
    out: dict[str, Any] = {"distance_km": round(r["distance"] / 1000, 1), "duration_min": round(r["duration"] / 60),
                           "duration": sh._fmt_min(r["duration"]), "line": simplify(line) if line else []}
    if steps:
        rows = []
        for leg in r.get("legs") or []:
            for s in leg.get("steps") or []:
                rows.append({"text": step_text(s), "m": step_parts(s), "distance_m": round(float(s.get("distance") or 0))})
        merged: list[dict[str, Any]] = []  # fold "Continue" steps into the one before (shorter, same meaning)
        for s in rows:
            if merged and s["text"].startswith("Continue") and s["text"] == merged[-1]["text"]:
                merged[-1]["distance_m"] += s["distance_m"]
            else:
                merged.append(s)
        out["steps"] = merged[:MAX_STEPS]
        if len(merged) > MAX_STEPS:
            out["steps_more"] = len(merged) - MAX_STEPS
    return out


# ----------------------------------------------------------------------------------------------------------- links
_APPLE_FLAG = {"driving": "d", "walking": "w", "transit": "r", "cycling": "c"}


def apple_link(o: dict[str, Any], d: dict[str, Any] | None = None, mode: str = "driving", name: str | None = None) -> str:
    if d is None:
        q = {"ll": f"{o['lat']},{o['lon']}", "q": name or f"{o['lat']},{o['lon']}"}
        return "https://maps.apple.com/?" + urllib.parse.urlencode(q)
    return "https://maps.apple.com/?" + urllib.parse.urlencode({
        "saddr": f"{o['lat']},{o['lon']}", "daddr": f"{d['lat']},{d['lon']}", "dirflg": _APPLE_FLAG.get(mode, "d")})


# ----------------------------------------------------------------------------------------------------------- transit
def decode_polyline(s: str, precision: int = 7) -> list[list[float]]:
    pts, i, lat, lon, f = [], 0, 0, 0, 10 ** precision
    while i < len(s):
        vals = []
        for _ in range(2):
            shift = res = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                res |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            vals.append(~(res >> 1) if res & 1 else res >> 1)
        lat += vals[0]
        lon += vals[1]
        pts.append([lat / f, lon / f])
    return pts


_TRANSIT_MODE = {"WALK": "walk", "BUS": "bus", "COACH": "bus", "SUBWAY": "subway", "METRO": "subway", "TRAM": "tram",
                 "RAIL": "rail", "REGIONAL_RAIL": "rail", "REGIONAL_FAST_RAIL": "rail", "SUBURBAN": "rail",
                 "LONG_DISTANCE": "rail", "HIGHSPEED_RAIL": "rail", "NIGHT_RAIL": "rail", "FERRY": "ferry",
                 "CABLE_CAR": "cable", "AERIAL_LIFT": "cable", "FUNICULAR": "cable", "BIKE": "bike", "CAR": "car"}


def _clock(iso: Any, tz: str | None) -> str | None:
    try:
        t = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        return None
    if tz:
        try:
            from zoneinfo import ZoneInfo  # noqa: PLC0415
            t = t.astimezone(ZoneInfo(tz))
        except Exception:  # noqa: BLE001 - an unknown zone: UTC is still a time
            pass
    return t.strftime("%H:%M")


def _stop(name: Any) -> str:
    n = str(name or "").strip()
    return "" if n in ("START", "END") else (n.title() if n.isupper() and len(n) > 4 else n)


def transit_route(o: dict[str, Any], d: dict[str, Any]) -> dict[str, Any] | None:
    """The next trip by public transit: legs with line, direction, stops and local times, plus the drawn line."""
    q = urllib.parse.urlencode({"fromPlace": f"{o['lat']},{o['lon']}", "toPlace": f"{d['lat']},{d['lon']}", "numItineraries": 3})
    try:
        j = sh._get_json(f"{TRANSIT_URL}?{q}")
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None
    its = [x for x in (j or {}).get("itineraries") or [] if any(leg.get("mode") != "WALK" for leg in x.get("legs") or [])]
    if not its:
        return None
    it = min(its, key=lambda x: str(x.get("endTime") or ""))   # arrives first
    tz = next((leg["from"].get("tz") for leg in it["legs"] if (leg.get("from") or {}).get("tz")), None)
    legs, line = [], []
    for leg in it["legs"]:
        mode = _TRANSIT_MODE.get(str(leg.get("mode")), "transit")
        geom = leg.get("legGeometry") or {}
        try:
            line += decode_polyline(geom.get("points") or "", int(geom.get("precision") or 7))
        except (IndexError, ValueError):
            pass
        fr, to = leg.get("from") or {}, leg.get("to") or {}
        row = {"mode": mode, "duration_min": max(1, round(float(leg.get("duration") or 0) / 60)),
               "from": _stop(fr.get("name")), "to": _stop(to.get("name")),
               "depart": _clock(leg.get("startTime"), tz), "arrive": _clock(leg.get("endTime"), tz)}
        if mode == "walk":
            row["distance_m"] = round(float(leg.get("distance") or 0))
        else:
            row.update({k: v for k, v in {
                "route": leg.get("routeShortName") or leg.get("displayName"), "name": leg.get("routeLongName"),
                "headsign": leg.get("headsign"), "agency": leg.get("agencyName"),
                "color": f"#{leg['routeColor']}" if re.fullmatch(r"[0-9a-fA-F]{6}", str(leg.get("routeColor") or "")) else None,
                "text_color": f"#{leg['routeTextColor']}" if re.fullmatch(r"[0-9a-fA-F]{6}", str(leg.get("routeTextColor") or "")) else None,
                "stops": len(leg.get("intermediateStops") or []) + 1, "realtime": bool(leg.get("realTime")) or None,
            }.items() if v not in (None, "")})
        legs.append(row)
    dur = float(it.get("duration") or 0)
    return {"duration_min": round(dur / 60), "duration": sh._fmt_min(dur), "depart": _clock(it.get("startTime"), tz),
            "arrive": _clock(it.get("endTime"), tz), "transfers": int(it.get("transfers") or 0), "legs": legs,
            "line": simplify(line) if line else [], "tz": tz}


def leg_text(leg: dict[str, Any]) -> str:
    if leg["mode"] == "walk":
        return f"Walk {leg['duration_min']} min" + (f" to {leg['to']}" if leg.get("to") else "")
    what = " ".join(x for x in (leg["mode"].capitalize(), leg.get("route")) if x)
    toward = f" toward {leg['headsign']}" if leg.get("headsign") else ""
    stops = f", {leg['stops']} stop{'s' if leg.get('stops') != 1 else ''}" if leg.get("stops") else ""
    return f"{leg.get('depart') or ''} {what}{toward} from {leg.get('from')} to {leg.get('to')} ({leg['duration_min']} min{stops})".strip()


# ----------------------------------------------------------------------------------------------------- opening hours
_DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]


def open_now(spec: Any, now: datetime) -> tuple[bool | None, str | None]:
    """(open now, today's hours) from an OpenStreetMap opening_hours value in its common forms ('24/7',
    'Mo-Fr 07:00-19:00; Sa,Su 08:00-17:00', '... 22:00-02:00', 'Su off'); (None, None) for anything else."""
    s = str(spec or "").strip()
    if not s:
        return None, None
    if s == "24/7":
        return True, "24/7"
    day = now.weekday()
    mins = now.hour * 60 + now.minute
    today: list[tuple[int, int]] | None = None
    yday: list[tuple[int, int]] = []
    for rule in [r.strip() for r in s.split(";") if r.strip()]:
        m = re.fullmatch(r"((?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?,?)+)?\s*(.*)", rule)
        if not m:
            return None, None
        days_part, times = m.group(1), m.group(2).strip()
        days: set[int] = set(range(7)) if not days_part else set()
        for chunk in filter(None, (days_part or "").split(",")):
            a, _, b = chunk.partition("-")
            i, k = _DAYS.index(a), _DAYS.index(b or a)
            days |= set(range(i, k + 1)) if i <= k else set(range(i, 7)) | set(range(0, k + 1))
        if times.lower() in ("off", "closed"):
            ranges: list[tuple[int, int]] = []
        else:
            ranges = []
            for tr in times.split(","):
                tm = re.fullmatch(r"\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\+?\s*", tr)
                if not tm:
                    return None, None
                a1, a2, b1, b2 = map(int, tm.groups())
                ranges.append((a1 * 60 + a2, b1 * 60 + b2))
        if day in days:
            today = ranges            # a later rule for the same day wins (OSM semantics)
        if (day - 1) % 7 in days:
            yday = [(a, b) for a, b in ranges if b <= a]   # last night's hours past midnight
    if today is None:
        today = []
    is_open = any(a <= mins < b if b > a else mins >= a for a, b in today) or any(mins < b for _, b in yday)
    text = ", ".join(f"{a // 60:02d}:{a % 60:02d}–{b // 60:02d}:{b % 60:02d}" for a, b in today) or "closed today"
    return is_open, text


def _local_now() -> datetime:
    try:
        from zoneinfo import ZoneInfo  # noqa: PLC0415
        from . import weather  # noqa: PLC0415
        return datetime.now(ZoneInfo(weather.user_tz()))
    except Exception:  # noqa: BLE001
        return datetime.now(timezone.utc)


# --------------------------------------------------------------------------------------------------------------- tool
def _schema() -> dict[str, Any]:
    s = copy.deepcopy(sh.MAPS_SCHEMA)
    props = s["parameters"]["properties"]
    acts = props["action"]["enum"]
    if "directions" not in acts:
        acts.append("directions")
    props["origin"]["description"] = (props["origin"].get("description", "") + " 'lat,lon' for the user's shared position. "
                                      "Do not guess the user's place: leave it empty and the user can share their location.")
    props["destination"]["description"] = "route/directions: where to."
    props["device"] = {"type": "boolean", "description": "True when origin is the 'lat,lon' the user shared from their device."}
    s["description"] = (s["description"].rstrip(".") + ". directions: turn-by-turn steps for a trip (route gives only the "
                        "total). The chat shows a map card with the route or the places; keep your answer short.")
    return s


SCHEMA = _schema()


def _needs_location() -> str:
    return _ok(needs_location=True, card={"kind": "location_ask", "purpose": "maps"},
               note=("No starting point. Use the user's address from memory if you know it; otherwise ask where they are. "
                     "The card lets them share their device location."))


def _here(v: Any) -> bool:
    return not str(v or "").strip() or str(v).strip().lower() in _HERE


def _marker(p: dict[str, Any], role: str, label: str | None = None) -> dict[str, Any]:
    return {"lat": round(float(p["lat"]), 5), "lon": round(float(p["lon"]), 5), "role": role,
            "label": (label or p.get("name") or str(p.get("address") or "").split(",")[0] or "")[:80]}


def destination(spec: Any, o: dict[str, Any]) -> dict[str, Any]:
    """The destination, preferring a match near the origin; a trip to another city (Toronto -> Ottawa, 350 km) falls back
    to the plain search (shopping's near-filter drops anything past 250 km, which is right for local listings only)."""
    try:
        return sh._point(spec, near=(o["lat"], o["lon"]))
    except sh.ArgError:
        return sh._point(spec)


def _route(p: dict[str, Any], *, steps: bool) -> str:
    if _here(p.get("origin")):
        return _needs_location()
    mode = str(p.get("mode") or "driving")
    o = sh._point(p.get("origin"))
    d = destination(p.get("destination"), o)
    card: dict[str, Any] = {"kind": "map", "view": "route", "mode": mode,
                            "markers": [_marker(o, "origin", str(p.get("origin"))), _marker(d, "destination", str(p.get("destination")))],
                            "link": sh.gmaps_link(o, d, mode), "apple_link": apple_link(o, d, mode)}
    if mode == "transit":
        t = transit_route(o, d)
        if t is not None:
            card["line"] = t["line"]
            card["bbox"] = _bbox(t["line"] or [[o["lat"], o["lon"]], [d["lat"], d["lon"]]])
            card["summary"] = {k: t[k] for k in ("duration_min", "duration", "depart", "arrive", "transfers") if t.get(k) is not None}
            card["legs"] = t["legs"]
            card["source"] = "Transitous"
            return _ok(origin=o.get("address"), destination=d.get("address"), mode=mode, duration_min=t["duration_min"],
                       duration=t["duration"], depart=t["depart"], arrive=t["arrive"], transfers=t["transfers"],
                       legs=[leg_text(x) for x in t["legs"]], link=card["link"], apple_link=card["apple_link"],
                       note="Next departure from the agencies' published schedules (Transitous); live delays may differ.",
                       card=card)
    r = osrm_route(o, d, mode, steps=steps) if mode != "transit" else None
    if r is None:  # no transit router for this place, or the router did not answer: shopping's honest straight-line answer
        base = {k: v for k, v in sh.route(o, d, mode).items() if v is not None}
        card["summary"] = {k: base[k] for k in ("straight_line_km", "distance_km", "duration_min", "duration") if k in base}
        card["bbox"] = _bbox([[o["lat"], o["lon"]], [d["lat"], d["lon"]]])
        return _ok(origin=o.get("address"), destination=d.get("address"), **base, card=card)
    card["line"] = r["line"]
    card["bbox"] = _bbox(r["line"] or [[o["lat"], o["lon"]], [d["lat"], d["lon"]]])
    card["summary"] = {k: r[k] for k in ("distance_km", "duration_min", "duration")}
    res: dict[str, Any] = {"origin": o.get("address"), "destination": d.get("address"), "mode": mode,
                           "distance_km": r["distance_km"], "duration_min": r["duration_min"], "duration": r["duration"],
                           "link": card["link"], "apple_link": card["apple_link"]}
    if mode == "driving":
        res["note"] = "Typical travel time without live traffic."
    if steps:
        card["steps"] = r.get("steps") or []  # with "m": the step as a message key, worded by each client in the user's language
        res["steps"] = [{k: v for k, v in x.items() if k != "m"} for x in card["steps"]]
        if r.get("steps_more"):
            res["steps_more"] = r["steps_more"]
    return _ok(**res, card=card)


def _with_places_card(raw: str, p: dict[str, Any], action: str) -> str:
    try:
        out = json.loads(raw)
    except ValueError:
        return raw
    if not out.get("ok"):
        return raw
    markers: list[dict[str, Any]] = []
    try:
        if action in ("nearby", "distances"):
            c = sh._point(p.get("origin") or p.get("near"))  # cached: the call above already placed it
            markers.append(_marker(c, "origin", str(p.get("origin") or p.get("near") or "")))
        rows = out.get("places") or out.get("results") or []
        now = _local_now() if any(r.get("opening_hours") for r in rows) else None
        for i, r in enumerate(rows[:12]):
            if "lat" in r and "lon" in r:
                markers.append({**_marker(r, "place", r.get("name") or r.get("query") or r.get("to")), "n": i + 1})
                r["apple_link"] = apple_link(r, name=r.get("name"))
                if now is not None and r.get("opening_hours"):
                    is_open, today = open_now(r["opening_hours"], now)
                    if is_open is not None:
                        r["open_now"], r["hours_today"] = is_open, today
    except Exception:  # noqa: BLE001 - the answer stands without a card
        return raw
    if markers:
        out["card"] = {"kind": "map", "view": "places", "markers": markers,
                       "bbox": _bbox([[m["lat"], m["lon"]] for m in markers])}
        if action == "nearby":
            out["card"]["title"] = out.get("kind")
            c0 = markers[0]
            kind = str(out.get("kind") or "")
            out["card"]["link"] = f"https://www.google.com/maps/search/{urllib.parse.quote(kind)}/@{c0['lat']},{c0['lon']},15z"
            out["card"]["apple_link"] = "https://maps.apple.com/?" + urllib.parse.urlencode({"q": kind, "sll": f"{c0['lat']},{c0['lon']}"})
    return json.dumps(out, ensure_ascii=False)


def handle(params: dict[str, Any] | None, **kw: Any) -> str:
    p = dict(params or {})
    action = str(p.get("action") or "").strip()
    try:
        if action in ("route", "directions"):
            return _route(p, steps=action == "directions")
        if action in ("nearby", "distances") and _here(p.get("origin") or p.get("near")):
            return _needs_location()
        return _with_places_card(sh.handle_maps(p, **kw), p, action)
    except sh.ArgError as e:
        return sh._err("invalid", str(e))
    except (urllib.error.URLError, TimeoutError) as e:
        return sh._err("maps_unavailable", f"The map service did not answer ({e}). Try again, or use web_search for the address.")


def register(ctx) -> None:
    """After shopping.register: the same name and toolset, so this entry replaces shopping's."""
    try:  # OSM calls share control's rate limit + cache (geo.py)
        from . import geo; geo.install()  # noqa: E702
    except Exception:  # noqa: BLE001
        pass
    ctx.register_tool(name="maps", toolset=TOOLSET, schema=SCHEMA, handler=handle)
