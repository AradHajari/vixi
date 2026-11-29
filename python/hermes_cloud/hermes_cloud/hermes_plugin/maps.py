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

Every other action goes to ``shopping.handle_maps`` unchanged; the schema is shopping's schema plus ``directions`` and
``device``, built at import time so a change in shopping.py carries over. Stdlib only.
"""
from __future__ import annotations

import copy
import json
import math
import urllib.error
from typing import Any

from . import shopping as sh

TOOLSET = sh.TOOLSET
MAX_LINE_POINTS = 120
MAX_STEPS = 40
_HERE = {"here", "me", "my location", "current location", "where i am", "my place"}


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
                            "link": sh.gmaps_link(o, d, mode)}
    r = osrm_route(o, d, mode, steps=steps) if mode != "transit" else None
    if r is None:  # transit, or the router did not answer: shopping's honest straight-line answer
        base = {k: v for k, v in sh.route(o, d, mode).items() if v is not None}
        card["summary"] = {k: base[k] for k in ("straight_line_km", "distance_km", "duration_min", "duration") if k in base}
        card["bbox"] = _bbox([[o["lat"], o["lon"]], [d["lat"], d["lon"]]])
        return _ok(origin=o.get("address"), destination=d.get("address"), **base, card=card)
    card["line"] = r["line"]
    card["bbox"] = _bbox(r["line"] or [[o["lat"], o["lon"]], [d["lat"], d["lon"]]])
    card["summary"] = {k: r[k] for k in ("distance_km", "duration_min", "duration")}
    res: dict[str, Any] = {"origin": o.get("address"), "destination": d.get("address"), "mode": mode,
                           "distance_km": r["distance_km"], "duration_min": r["duration_min"], "duration": r["duration"],
                           "link": card["link"]}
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
        for i, r in enumerate(rows[:12]):
            if "lat" in r and "lon" in r:
                markers.append({**_marker(r, "place", r.get("name") or r.get("query") or r.get("to")), "n": i + 1})
    except Exception:  # noqa: BLE001 - the answer stands without a card
        return raw
    if markers:
        out["card"] = {"kind": "map", "view": "places", "markers": markers,
                       "bbox": _bbox([[m["lat"], m["lon"]] for m in markers])}
        if action == "nearby":
            out["card"]["title"] = out.get("kind")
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
