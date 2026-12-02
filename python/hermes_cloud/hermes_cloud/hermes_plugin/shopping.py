"""Shopping tools (docs/SHOPPING.md): ``maps``, ``shop_rank``, ``deals`` and ``shop_check``.

* ``maps``: addresses, distances, drive/walk/bike times and places nearby from OpenStreetMap (Nominatim geocoding, OSRM
  routing, Overpass places). No key; one shared polite client (a User-Agent, 1 request/s to Nominatim, short timeouts).
  Every answer carries a Google Maps link the user can open.
* ``shop_rank``: scores the options Vixi found (stores, delivery apps, marketplace listings, homes, cars) on the user's
  priorities: total cost (price + shipping + fees + tax), speed (delivery days or minutes), reliability (seller/store
  rating, reviews, return policy, platform protection), distance and condition. Deterministic, so the same options give
  the same order and the user sees why; flags likely scams (price far under the rest, no reviews, off-platform payment,
  deposit asks, shipping-only "local" sellers).
* ``deals``: a tracker for multi-step buying and selling on marketplaces (prospects, messages, offers, proof the item
  works, meetups) kept in ``$HERMES_HOME/.hermes-cloud/deals.json`` so a negotiation continues across chats, scheduled
  follow-ups and instance sleeps.
* ``shop_check``: opens each link of a deal answer once and reports ok / not_found / blocked / user_browser, whether it
  is the product's own page, the page's price and stock, and whether the quoted price is on it (shop_verify.py, shared
  with the deal-finder eval).

Stdlib only (runs inside the gateway).
"""
from __future__ import annotations

import json
import math
import os
import re
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from statistics import median
from typing import Any

TOOLSET = "hermes_cloud"
UA = "VixiAI/1.0 (+https://github.com/AradHajari/vixi; shopping assistant)"
NOMINATIM = os.environ.get("VIXI_NOMINATIM_URL", "https://nominatim.openstreetmap.org")
OSRM = {
    "driving": os.environ.get("VIXI_OSRM_DRIVING_URL", "https://router.project-osrm.org/route/v1/driving"),
    "walking": os.environ.get("VIXI_OSRM_FOOT_URL", "https://routing.openstreetmap.de/routed-foot/route/v1/foot"),
    "cycling": os.environ.get("VIXI_OSRM_BIKE_URL", "https://routing.openstreetmap.de/routed-bike/route/v1/bike"),
}
OSRM_TABLE = os.environ.get("VIXI_OSRM_TABLE_URL", "https://router.project-osrm.org/table/v1/driving")
OVERPASS = os.environ.get("VIXI_OVERPASS_URL", "https://overpass-api.de/api/interpreter")
HTTP_TIMEOUT_S = 12.0

_nominatim_lock = threading.Lock()
_nominatim_last = [0.0]
_cache: dict[str, tuple[float, Any]] = {}
CACHE_TTL_S = 3600.0


def _ok(**kw: Any) -> str:
    return json.dumps({"ok": True, **kw}, ensure_ascii=False)


def _err(code: str, message: str, **kw: Any) -> str:
    return json.dumps({"ok": False, "error": {"code": code, "message": message, **kw}}, ensure_ascii=False)


class ArgError(ValueError):
    pass


# ----------------------------------------------------------------------------------------------------------- HTTP
def _get_json(url: str, *, data: bytes | None = None, nominatim: bool = False) -> Any:
    key = url + (data.decode() if data else "")
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < CACHE_TTL_S:
        return hit[1]
    if nominatim:  # usage policy: at most one request per second
        with _nominatim_lock:
            wait = 1.05 - (time.time() - _nominatim_last[0])
            if wait > 0:
                time.sleep(wait)
            _nominatim_last[0] = time.time()
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, "Accept": "application/json",
                                                           "Accept-Language": os.environ.get("VIXI_LOCALE", "en")})
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as r:  # noqa: S310 - fixed https hosts above
        out = json.loads(r.read().decode("utf-8"))
    _cache[key] = (time.time(), out)
    if len(_cache) > 500:
        for k in sorted(_cache, key=lambda k: _cache[k][0])[:100]:
            _cache.pop(k, None)
    return out


# ----------------------------------------------------------------------------------------------------------- maps
_LATLON = re.compile(r"^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$")


def _place_brief(p: dict[str, Any]) -> dict[str, Any]:
    addr = p.get("address") or {}
    return {k: v for k, v in {
        "name": p.get("name") or None,
        "address": p.get("display_name"),
        "lat": round(float(p["lat"]), 6), "lon": round(float(p["lon"]), 6),
        "type": p.get("type") or p.get("category"),
        "city": addr.get("city") or addr.get("town") or addr.get("village"),
        "postcode": addr.get("postcode"), "country_code": (addr.get("country_code") or "").upper() or None,
    }.items() if v not in (None, "")}


_CA_FSA = re.compile(r"^\s*[A-Za-z]\d[A-Za-z]\s*$")
_CA_POSTCODE = re.compile(r"\b[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d\b")
NEAR_MAX_KM = 250.0


def geocode(query: str, *, limit: int = 1, country: str | None = None, near: tuple[float, float] | None = None) -> list[dict[str, Any]]:
    m = _LATLON.match(query or "")
    if m:
        lat, lon = float(m.group(1)), float(m.group(2))
        return [{"address": f"{lat},{lon}", "lat": lat, "lon": lon}]
    if _CA_FSA.match(query or ""):  # OSM has no Canadian 3-character areas; free text "H2T" lands in Illinois
        raise ArgError(f"'{query}' is only the first half of a Canadian postcode, which the map cannot place; use the neighbourhood "
                       "and city from the listing (e.g. 'Mile End, Montreal') or the full postcode")
    q: dict[str, Any] = {"q": query, "format": "jsonv2", "limit": max(1, min(limit, 10)), "addressdetails": 1}
    if not country and _CA_POSTCODE.search(query or ""):
        country = "ca"
    if country:
        q["countrycodes"] = country.lower()
    if near:  # prefer results around a point (about 30 km box), not strictly bounded
        lat, lon = near
        q["viewbox"] = f"{lon - 0.4},{lat + 0.3},{lon + 0.4},{lat - 0.3}"
    out: list[dict[str, Any]] = []
    for text in [query, *_variants(query)][:4]:   # the exact words first; looser spellings only when nothing matched
        q["q"] = text
        rows = _get_json(f"{NOMINATIM}/search?{urllib.parse.urlencode(q)}", nominatim=True)
        out = [_place_brief(r) for r in rows or []]
        if near:  # a namesake far away is worse than nothing (the user's listings are local)
            out = [p for p in out if haversine_km(near, (p["lat"], p["lon"])) <= NEAR_MAX_KM]
        if out:
            break
    return out


_GENERIC = re.compile(r"\b(?:lookout|viewpoint|belvedere|belvédère|scenic|summit|entrance|main entrance|parking|the)\b", re.I)
_DIRS_FR = {"O": "Ouest", "E": "Est", "N": "Nord", "S": "Sud"}
_DIRS_EN = {"W": "West", "E": "East", "N": "North", "S": "South"}


def _variants(query: str) -> list[str]:
    """Spellings Nominatim may know when the user's did not match (live audit 2026-12-02: "Mount Royal Lookout
    (Kondiaronk), Montreal" and "175 Rue Sainte-Catherine O, Montréal, QC H2X 1Z8" found nothing)."""
    s = " ".join(str(query or "").split())
    city = s.split(",", 1)[1].strip() if "," in s else ""
    out: list[str] = []
    for inner in re.findall(r"\(([^)]+)\)", s):   # the name in brackets is often the map's own name
        out.append(f"{inner}, {city}" if city else inner)
    t = re.sub(r"\([^)]*\)", "", s)
    t = _CA_POSTCODE.sub("", t)
    t = re.sub(r"\b\d{5}(?:-\d{4})?\b", "", t)                       # US ZIP
    t = re.sub(r",\s*(?:QC|ON|BC|AB|MB|SK|NS|NB|NL|PE|YT|NT|NU|[A-Z]{2})\s*(?=,|$)", "", t)
    french = bool(re.search(r"\b(?:rue|boul(?:evard)?|avenue|chemin|place|côte)\b", t, re.I))
    dirs = _DIRS_FR if french else _DIRS_EN
    t = re.sub(r"\b([OENSW])\b(?=\s*,|$)", lambda m: dirs.get(m.group(1), m.group(1)), t)
    t = re.sub(r"\s+,", ",", re.sub(r",\s*,", ",", t)).strip(" ,")
    out.append(t)
    g = re.sub(r"\s+", " ", _GENERIC.sub("", t)).replace(" ,", ",").strip(" ,")
    out.append(g)
    seen, res = {s.lower()}, []
    for v in out:
        if v and v.lower() not in seen and len(v) > 2:
            seen.add(v.lower())
            res.append(v)
    return res


def _point(spec: Any, *, near: tuple[float, float] | None = None) -> dict[str, Any]:
    if isinstance(spec, dict) and "lat" in spec and "lon" in spec:
        return {"address": spec.get("address") or spec.get("name") or f"{spec['lat']},{spec['lon']}",
                "lat": float(spec["lat"]), "lon": float(spec["lon"])}
    s = str(spec or "").strip()
    if not s:
        raise ArgError("a place is empty")
    found = geocode(s, near=near)
    if not found:
        raise ArgError(f"could not find '{s}' on the map; give a fuller address, a postcode or lat,lon")
    return found[0]


def haversine_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371.0088 * 2 * math.asin(math.sqrt(h))


def gmaps_link(origin: dict[str, Any], dest: dict[str, Any] | None = None, mode: str = "driving") -> str:
    if dest is None:
        return f"https://www.google.com/maps/search/?api=1&query={origin['lat']},{origin['lon']}"
    travel = {"driving": "driving", "walking": "walking", "cycling": "bicycling", "transit": "transit"}.get(mode, "driving")
    return ("https://www.google.com/maps/dir/?api=1&" + urllib.parse.urlencode({
        "origin": f"{origin['lat']},{origin['lon']}", "destination": f"{dest['lat']},{dest['lon']}", "travelmode": travel}))


def _fmt_min(sec: float) -> str:
    m = round(sec / 60)
    return f"{m} min" if m < 60 else f"{m // 60} h {m % 60:02d} min"


def route(origin: dict[str, Any], dest: dict[str, Any], mode: str = "driving") -> dict[str, Any]:
    if mode == "transit":  # no open transit router: give the straight line and the link (Google Maps has the schedule)
        km = haversine_km((origin["lat"], origin["lon"]), (dest["lat"], dest["lon"]))
        return {"mode": "transit", "straight_line_km": round(km, 1), "link": gmaps_link(origin, dest, "transit"),
                "note": "Transit times are not available here; open the link for schedules."}
    base = OSRM.get(mode)
    if not base:
        raise ArgError("mode must be driving, walking, cycling or transit")
    url = f"{base}/{origin['lon']},{origin['lat']};{dest['lon']},{dest['lat']}?overview=false"
    try:
        j = _get_json(url)
    except (urllib.error.URLError, TimeoutError, ValueError):
        j = None
    if not j or j.get("code") != "Ok" or not j.get("routes"):
        km = haversine_km((origin["lat"], origin["lon"]), (dest["lat"], dest["lon"]))
        return {"mode": mode, "straight_line_km": round(km, 1), "estimated": True, "link": gmaps_link(origin, dest, mode),
                "note": "The router did not answer; this is the straight-line distance."}
    r = j["routes"][0]
    return {"mode": mode, "distance_km": round(r["distance"] / 1000, 1), "duration_min": round(r["duration"] / 60),
            "duration": _fmt_min(r["duration"]), "link": gmaps_link(origin, dest, mode),
            "note": "Typical travel time without live traffic." if mode == "driving" else None}


def distances(origin: dict[str, Any], dests: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Driving distance/time from one origin to many places in one router call (falls back to straight lines)."""
    coords = ";".join(f"{p['lon']},{p['lat']}" for p in [origin, *dests])
    try:
        j = _get_json(f"{OSRM_TABLE}/{coords}?sources=0&annotations=duration,distance")
        durs, dists = j["durations"][0][1:], j["distances"][0][1:]
    except Exception:  # noqa: BLE001 - router down or a point it cannot snap: straight lines
        durs, dists = [None] * len(dests), [None] * len(dests)
    out = []
    for p, du, di in zip(dests, durs, dists):
        row: dict[str, Any] = {"to": p.get("address"), "lat": p["lat"], "lon": p["lon"],
                               "straight_line_km": round(haversine_km((origin["lat"], origin["lon"]), (p["lat"], p["lon"])), 1)}
        if di is not None and du is not None:
            row.update(distance_km=round(di / 1000, 1), duration_min=round(du / 60))
        row["link"] = gmaps_link(origin, p)
        out.append(row)
    return out


_KIND_TAGS = {  # common words → OpenStreetMap tags (Overpass); anything else is a name/keyword search
    "grocery": '["shop"~"supermarket|grocery|convenience"]', "supermarket": '["shop"="supermarket"]',
    "electronics": '["shop"~"electronics|computer|mobile_phone"]', "pharmacy": '["amenity"="pharmacy"]',
    "hardware": '["shop"~"hardware|doityourself"]', "furniture": '["shop"="furniture"]', "mall": '["shop"="mall"]',
    "restaurant": '["amenity"~"restaurant|fast_food"]', "cafe": '["amenity"="cafe"]', "gas": '["amenity"="fuel"]',
    "car_dealer": '["shop"="car"]', "car_repair": '["shop"="car_repair"]', "bank": '["amenity"="bank"]',
    "police": '["amenity"="police"]', "school": '["amenity"="school"]', "park": '["leisure"="park"]',
    "transit": '["public_transport"="station"]', "hospital": '["amenity"="hospital"]', "gym": '["leisure"="fitness_centre"]',
    "post_office": '["amenity"="post_office"]', "clothes": '["shop"="clothes"]', "bookstore": '["shop"="books"]',
    "bar": '["amenity"~"bar|pub"]', "bakery": '["shop"="bakery"]', "atm": '["amenity"="atm"]',
    "ev_charging": '["amenity"="charging_station"]', "parking": '["amenity"="parking"]', "library": '["amenity"="library"]',
    "dentist": '["amenity"="dentist"]', "doctor": '["amenity"~"doctors|clinic"]', "vet": '["amenity"="veterinary"]',
    "hotel": '["tourism"~"hotel|motel|hostel"]', "cinema": '["amenity"="cinema"]', "convenience": '["shop"="convenience"]',
    "ice_cream": '["amenity"="ice_cream"]', "fast_food": '["amenity"="fast_food"]', "laundry": '["shop"~"laundry|dry_cleaning"]',
}
# What people say -> a _KIND_TAGS key ("coffee shops near me" must not become a keyword search for "coffee shops").
_KIND_ALIASES = {
    "coffee": "cafe", "coffee_shop": "cafe", "coffeeshop": "cafe", "café": "cafe", "espresso": "cafe", "tea": "cafe",
    "restaurants": "restaurant", "food": "restaurant", "place_to_eat": "restaurant", "dinner": "restaurant", "lunch": "restaurant",
    "gas_station": "gas", "petrol": "gas", "fuel": "gas", "pharmacies": "pharmacy", "drugstore": "pharmacy", "chemist": "pharmacy",
    "groceries": "grocery", "grocery_store": "grocery", "supermarkets": "supermarket", "pubs": "bar", "pub": "bar",
    "bars": "bar", "cash_machine": "atm", "charger": "ev_charging", "ev_charger": "ev_charging", "charging_station": "ev_charging", "ev": "ev_charging",
    "clinic": "doctor", "doctors": "doctor", "hospitals": "hospital", "er": "hospital", "emergency": "hospital",
    "veterinary": "vet", "veterinarian": "vet", "hotels": "hotel", "movie_theater": "cinema", "movies": "cinema",
    "bus_stop": "transit", "subway": "transit", "metro": "transit", "train_station": "transit", "station": "transit",
    "gym_": "gym", "fitness": "gym", "parks": "park", "banks": "bank", "books": "bookstore", "post": "post_office",
    "corner_store": "convenience", "dep": "convenience", "depanneur": "convenience", "laundromat": "laundry",
}


def kind_key(kind: str) -> str:
    """'Coffee shops' -> 'cafe': lower case, plural and the words people use mapped onto a tag key; else unchanged."""
    k = re.sub(r"\s+", "_", (kind or "").strip().lower())
    k = re.sub(r"_(near_me|nearby|around_here|close_by)$", "", k)
    for cand in (k, k[:-1] if k.endswith("s") else k, k[:-2] if k.endswith("es") else k):
        if cand in _KIND_TAGS:
            return cand
        if cand in _KIND_ALIASES:
            return _KIND_ALIASES[cand]
    return k


def nearby(center: dict[str, Any], kind: str, radius_m: int = 3000, limit: int = 10) -> list[dict[str, Any]]:
    radius_m = max(100, min(int(radius_m or 3000), 25000))
    limit = max(1, min(int(limit or 10), 25))
    tag = _KIND_TAGS.get(kind_key(kind))
    rows: list[dict[str, Any]] = []
    if tag:
        q = (f'[out:json][timeout:10];(node(around:{radius_m},{center["lat"]},{center["lon"]}){tag};'
             f'way(around:{radius_m},{center["lat"]},{center["lon"]}){tag};);out center {limit * 3};')
        try:
            j = _get_json(OVERPASS, data=urllib.parse.urlencode({"data": q}).encode())
            for e in j.get("elements", []):
                lat = e.get("lat") or (e.get("center") or {}).get("lat")
                lon = e.get("lon") or (e.get("center") or {}).get("lon")
                t = e.get("tags") or {}
                if lat is None or not t.get("name"):
                    continue
                street = " ".join(x for x in (t.get("addr:housenumber"), t.get("addr:street")) if x)
                rows.append({"name": t["name"], "address": street or None, "lat": lat, "lon": lon,
                             "cuisine": t.get("cuisine"),
                             "opening_hours": t.get("opening_hours"), "website": t.get("website") or t.get("contact:website"),
                             "phone": t.get("phone") or t.get("contact:phone")})
        except Exception:  # noqa: BLE001 - Overpass is busy often; fall through to the keyword search
            rows = []
    if not rows:
        lat, lon = center["lat"], center["lon"]
        d = radius_m / 111_000
        word = kind_key(kind) if tag else kind   # Nominatim knows "cafe" (a special phrase), not "coffee shops"
        q2 = {"q": word.replace("_", " "), "format": "jsonv2", "limit": limit, "bounded": 1, "addressdetails": 1, "extratags": 1,
              "viewbox": f"{lon - d * 1.4},{lat + d},{lon + d * 1.4},{lat - d}"}
        found = _get_json(f"{NOMINATIM}/search?{urllib.parse.urlencode(q2)}", nominatim=True) or []
        rows = [{**_place_brief(r), "opening_hours": (r.get("extratags") or {}).get("opening_hours"),
                 "website": (r.get("extratags") or {}).get("website")} for r in found]
    for r in rows:
        r["distance_km"] = round(haversine_km((center["lat"], center["lon"]), (r["lat"], r["lon"])), 2)
        r["link"] = gmaps_link({"lat": r["lat"], "lon": r["lon"]})
    rows.sort(key=lambda r: r["distance_km"])
    return [{k: v for k, v in r.items() if v not in (None, "")} for r in rows[:limit]]


MAPS_SCHEMA = {
    "name": "maps",
    "description": (
        "Maps from OpenStreetMap: find an address or place (geocode), the drive/walk/bike distance and time between two "
        "places (route), driving distance from one place to many (distances: rank marketplace listings, homes or stores "
        "by how far they are from the user), and places of a kind near a point (nearby: grocery, electronics, pharmacy, "
        "car_dealer, school, transit, park, restaurant... or any keyword). Places may be addresses, postcodes, names or "
        "'lat,lon'. Every answer has a Google Maps link for the user. Drive times are typical, without live traffic."),
    "parameters": {"type": "object", "properties": {
        "action": {"type": "string", "enum": ["geocode", "route", "distances", "nearby"]},
        "query": {"type": "string", "description": "geocode: the address or place."},
        "origin": {"type": "string", "description": "route/distances: start (e.g. the user's home address). nearby: the center."},
        "destination": {"type": "string", "description": "route: where to."},
        "destinations": {"type": "array", "items": {"type": "string"}, "maxItems": 25,
                         "description": "distances: up to 25 places (listing addresses, neighbourhoods, postcodes)."},
        "mode": {"type": "string", "enum": ["driving", "walking", "cycling", "transit"], "description": "route: default driving."},
        "kind": {"type": "string", "description": "nearby: what to look for."},
        "radius_km": {"type": "number", "description": "nearby: search radius, default 3, max 25."},
        "country": {"type": "string", "description": "geocode: 2-letter country code to limit results."},
        "limit": {"type": "integer", "description": "geocode/nearby: how many results (default 1 / 10)."},
    }, "required": ["action"]},
}


def handle_maps(params: dict[str, Any], **_: Any) -> str:
    p = params or {}
    action = str(p.get("action") or "").strip()
    try:
        if action == "geocode":
            q = str(p.get("query") or p.get("origin") or "").strip()
            if not q:
                raise ArgError("query is required")
            rows = geocode(q, limit=int(p.get("limit") or 1), country=p.get("country"))
            if not rows:
                return _err("not_found", f"Nothing on the map matches '{q}'. Try a fuller address or a postcode.")
            for r in rows:
                r["link"] = gmaps_link(r)
            return _ok(places=rows)
        if action == "route":
            o = _point(p.get("origin"))
            d = _point(p.get("destination"), near=(o["lat"], o["lon"]))
            return _ok(origin=o.get("address"), destination=d.get("address"), **{
                k: v for k, v in route(o, d, str(p.get("mode") or "driving")).items() if v is not None})
        if action == "distances":
            o = _point(p.get("origin"))
            dests = [x for x in (p.get("destinations") or []) if str(x).strip()][:25]
            if not dests:
                raise ArgError("destinations is required")
            pts, missing = [], []
            for x in dests:
                try:
                    pts.append(_point(x, near=(o["lat"], o["lon"])))
                except ArgError:
                    missing.append(x)
            rows = distances(o, pts) if pts else []
            for spec, r in zip([x for x in dests if x not in missing], rows):
                r["query"] = spec
            rows.sort(key=lambda r: r.get("duration_min", r["straight_line_km"] * 1.5))
            hint = ("use each listing's neighbourhood + city or full postcode (3-character Canadian codes and far-away "
                    "namesakes are not placed)")
            return _ok(origin=o.get("address"), results=rows, **({"not_found": missing, "not_found_hint": hint} if missing else {}))
        if action == "nearby":
            kind = str(p.get("kind") or p.get("query") or "").strip()
            if not kind:
                raise ArgError("kind is required")
            c = _point(p.get("origin") or p.get("near"))
            radius = float(p.get("radius_km") or 3) * 1000
            return _ok(center=c.get("address"), kind=kind, places=nearby(c, kind, int(radius), int(p.get("limit") or 10)))
        return _err("invalid", "action must be geocode, route, distances or nearby")
    except ArgError as e:
        return _err("invalid", str(e))
    except (urllib.error.URLError, TimeoutError) as e:
        return _err("maps_unavailable", f"The map service did not answer ({e}). Try again, or use web_search for the address.")


# ------------------------------------------------------------------------------------------------------- shop_rank
PRESETS: dict[str, dict[str, float]] = {
    "balanced": {"price": 3, "speed": 2, "reliability": 3, "distance": 1, "condition": 1},
    "cheapest": {"price": 5, "speed": 1, "reliability": 2, "distance": 1, "condition": 1},
    "fastest": {"price": 1, "speed": 5, "reliability": 2, "distance": 1, "condition": 1},
    "most_reliable": {"price": 2, "speed": 1, "reliability": 5, "distance": 1, "condition": 2},
    "closest": {"price": 2, "speed": 1, "reliability": 2, "distance": 5, "condition": 1},
    "best_condition": {"price": 2, "speed": 1, "reliability": 3, "distance": 1, "condition": 5},
}
CONDITION_SCORE = {"new": 1.0, "open_box": 0.9, "like_new": 0.88, "refurbished": 0.8, "excellent": 0.8,
                   "very_good": 0.72, "good": 0.62, "used": 0.55, "fair": 0.38, "poor": 0.2, "for_parts": 0.05}
# Buyer protection by platform (a missing value counts as neutral 0.5).
PROTECTION = {"amazon": 0.95, "costco": 0.95, "apple": 0.95, "bestbuy": 0.9, "walmart": 0.85, "target": 0.85,
              "ebay": 0.8, "etsy": 0.7, "instacart": 0.85, "ubereats": 0.8, "doordash": 0.8, "skipthedishes": 0.8,
              "facebook_marketplace": 0.3, "kijiji": 0.3, "craigslist": 0.2, "offerup": 0.45, "aliexpress": 0.55, "temu": 0.55}
RED_FLAG_WORDS = (
    ("deposit", "asks for a deposit before you see the item"), ("gift card", "wants payment in gift cards"),
    ("zelle", "wants Zelle/wire (no buyer protection)"), ("wire transfer", "wants a wire transfer"),
    ("western union", "wants Western Union"), ("crypto", "wants crypto"), ("bitcoin", "wants crypto"),
    ("shipping only", "local listing that only ships"), ("ship only", "local listing that only ships"),
    ("verification code", "asks for a verification code (account takeover scam)"),
    ("google voice", "asks for a phone code (Google Voice scam)"), ("out of town", "seller is 'out of town'"),
    ("military", "'deployed military' story"), ("pay first", "wants payment before meeting"),
)


def _num(v: Any) -> float | None:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v)
    m = re.search(r"-?\d[\d,]*(?:\.\d+)?", str(v))
    return float(m.group(0).replace(",", "")) if m else None


def _days(o: dict[str, Any], today: float) -> float | None:
    if _num(o.get("eta_minutes")) is not None:
        return _num(o["eta_minutes"]) / 1440
    if _num(o.get("delivery_days")) is not None:
        return _num(o["delivery_days"])
    d = o.get("delivery_date")
    if d:
        try:
            t = time.mktime(time.strptime(str(d)[:10], "%Y-%m-%d"))
            return max(0.0, (t - today) / 86400)
        except ValueError:
            return None
    if o.get("pickup") or _num(o.get("distance_km")) is not None:  # local pickup: today, plus the drive
        return 0.25
    return None


def _norm_platform(s: Any) -> str:
    t = str(s or "").lower().strip()
    if "facebook" in t or t in ("marketplace", "fb", "fbm"):
        return "facebook_marketplace"
    return re.sub(r"[^a-z]", "", t)


def rank(options: list[dict[str, Any]], *, weights: dict[str, float], budget: float | None = None,
         need_by_days: float | None = None, today: float | None = None,
         links: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    today = today if today is not None else time.time()
    rows = []
    for i, o in enumerate(options):
        price = _num(o.get("price"))
        if price is None:
            continue
        extra = sum(_num(o.get(k)) or 0.0 for k in ("shipping", "fees", "tax", "tip", "service_fee", "delivery_fee"))
        total = round(price + extra, 2)
        rows.append({"i": i, "o": o, "total": total, "days": _days(o, today),
                     "dist": _num(o.get("distance_km")), "plat": _norm_platform(o.get("source") or o.get("platform"))})
    if not rows:
        raise ArgError("each option needs a price")
    totals = [r["total"] for r in rows]
    lo, hi, med = min(totals), max(totals), median(totals)
    days = [r["days"] for r in rows if r["days"] is not None]
    dists = [r["dist"] for r in rows if r["dist"] is not None]
    use_deal = any(_num(o.get(k)) for o in options for k in ("typical_price", "low_price"))
    if use_deal:   # price history known for at least one option: how good the deal is counts too
        weights = {**weights, "deal": weights.get("deal", 1.0)}
    elif "deal" in weights:
        weights = {k: v for k, v in weights.items() if k != "deal"}
    wsum = sum(max(0.0, float(v)) for v in weights.values()) or 1.0
    out = []
    for r in rows:
        o = r["o"]
        s: dict[str, float] = {}
        s["price"] = 1.0 if hi == lo else 1 - (r["total"] - lo) / (hi - lo)
        if r["days"] is None:
            s["speed"] = 0.4
        else:
            dmin, dmax = (min(days), max(days)) if days else (0, 0)
            s["speed"] = 1.0 if dmax == dmin else 1 - (r["days"] - dmin) / (dmax - dmin)
        first = (lambda *ks: next((o[k] for k in ks if o.get(k) not in (None, "")), None))
        rating, reviews = _num(first("rating", "seller_rating")), _num(first("reviews", "seller_reviews"))
        rel = []
        if rating is not None:
            rmax = 5.0 if rating <= 5 else 100.0
            conf = min(1.0, math.log10((reviews or 0) + 1) / 3)   # 1000+ reviews = full confidence
            rel.append((rating / rmax) * (0.5 + 0.5 * conf) + 0.5 * (1 - conf) * 0.6)
        rel.append(PROTECTION.get(r["plat"], 0.5))
        rdays = _num(o.get("return_days"))
        if rdays is not None:   # the store's return window: 30+ days is as good as it gets, none is a final sale
            rel.append(0.95 if rdays >= 30 else 0.85 if rdays >= 14 else 0.7 if rdays > 0 else 0.3)
        elif o.get("returns") is True or str(o.get("returns")).lower() == "true":
            rel.append(0.9)
        elif o.get("returns") is False:
            rel.append(0.3)
        if o.get("warranty"):
            rel.append(0.9)
        s["reliability"] = sum(rel) / len(rel)
        if r["dist"] is None:
            s["distance"] = 0.7 if r["days"] is not None else 0.5   # shipped to the door: no trip
        else:
            dmax = max(dists) if dists else 0
            s["distance"] = 1.0 if dmax == 0 else max(0.0, 1 - r["dist"] / max(dmax, 1.0))
        deal = _deal(_num(o.get("price")) or r["total"], o)
        if use_deal:
            s["deal"] = deal.pop("_score")
        else:
            deal.pop("_score")
        s["condition"] = CONDITION_SCORE.get(str(o.get("condition") or "new").strip().lower().replace(" ", "_").replace("-", "_"), 0.6)
        score = sum(max(0.0, float(weights.get(k, 0))) * v for k, v in s.items()) / wsum
        flags: list[str] = list(deal.pop("flags", []))
        text = " ".join(str(o.get(k) or "") for k in ("title", "notes", "seller_notes", "description")).lower()
        for w, why in RED_FLAG_WORDS:
            if w in text and why not in flags:
                flags.append(why)
        if len(rows) >= 3 and r["total"] < 0.5 * med:
            flags.append(f"price is under half the typical {med:g}: check it is real")
        if r["plat"] in ("facebook_marketplace", "kijiji", "craigslist", "offerup"):
            if reviews is not None and reviews == 0:
                flags.append("seller has no ratings")
            if o.get("account_age_days") is not None and (_num(o.get("account_age_days")) or 0) < 60:
                flags.append("seller account is new")
        if budget is not None and r["total"] > budget:
            flags.append(f"over budget by {r['total'] - budget:g}")
        late = need_by_days is not None and r["days"] is not None and r["days"] > need_by_days
        if late:
            flags.append("arrives after the date you need it")
        if flags and any(("scam" in f or "deposit" in f or "gift" in f or "code" in f or "crypto" in f or "wire" in f
                          or "Zelle" in f or "Western" in f or "half" in f) for f in flags):
            score *= 0.6
        if late or (budget is not None and r["total"] > budget):
            score *= 0.75
        lk = (links or {}).get(str(o.get("url") or ""))
        if lk:   # shop_check of the option's own page (handle_rank): dead links sink, wrong prices are named
            if lk.get("status") == "not_found":
                flags.append("link is dead or the item is gone: drop it or find the live page")
                score *= 0.5
            elif lk.get("status") == "ok" and lk.get("price_on_page") is False:
                pp = lk.get("page_price")
                flags.append(f"the page shows {pp:g}, not {_num(o.get('price')):g}: re-read it" if isinstance(pp, (int, float))
                             else "this price is not on the page: re-read it")
            if lk.get("availability") and re.search(r"OutOfStock|SoldOut|Discontinued", str(lk["availability"])):
                flags.append("the page says it is out of stock")
                score *= 0.7
        why = sorted(((k, v) for k, v in s.items() if weights.get(k)), key=lambda kv: -kv[1] * weights.get(kv[0], 0))
        out.append({k: v for k, v in {
            "rank": 0, "title": o.get("title"), "source": o.get("source") or o.get("platform"), "url": o.get("url"),
            "total": r["total"], "currency": o.get("currency"),
            "arrives": o.get("delivery_date") or (f"{r['days']:g} days" if r["days"] is not None and r["days"] >= 1 else
                                                 (f"{round(r['days'] * 1440)} min" if r["days"] is not None else None)),
            "distance_km": r["dist"], "condition": o.get("condition"), "score": round(score * 100, 1),
            "deal": deal.get("verdict"), "returns": _returns_text(o), "link": (lk or {}).get("status"),
            "strengths": [k for k, v in why[:2] if v >= 0.6], "flags": flags,
            "breakdown": {k: round(v * 100) for k, v in s.items()}, "index": r["i"],
        }.items() if v not in (None, [], "")})
    out.sort(key=lambda x: (-x["score"], x["total"]))
    for n, x in enumerate(out, 1):
        x["rank"] = n
    best_price = min(out, key=lambda x: x["total"])
    fastest = [x for x in out if x.get("arrives")]
    summary = {"options": len(out), "lowest_total": best_price["total"], "lowest_total_from": best_price.get("source"),
               "typical_total": round(med, 2), "top_pick": out[0].get("title") or out[0].get("source")}
    if fastest:
        f = min(fastest, key=lambda x: next(r["days"] for r in rows if r["i"] == x["index"]) or 0)
        summary["fastest"] = f.get("source")
    summary["why_pick"] = _why_pick(out)
    return {"ranked": out, "summary": summary}


def _returns_text(o: dict[str, Any]) -> str | None:
    rd = _num(o.get("return_days"))
    if rd is not None:
        return f"{rd:g}-day returns" if rd > 0 else "final sale"
    if o.get("returns") is True:
        return "returns accepted"
    if o.get("returns") is False:
        return "no returns"
    return None


def _deal(price: float, o: dict[str, Any]) -> dict[str, Any]:
    """How good this price is against the item's own price history (typical_price = its usual price over the last
    months, low_price = its lowest recorded price, was_price = the store's crossed-out price). Neutral 0.5 when unknown."""
    typ, low, was = _num(o.get("typical_price")), _num(o.get("low_price")), _num(o.get("was_price"))
    out: dict[str, Any] = {"_score": 0.5, "flags": []}
    if typ and typ > 0:
        pct = (typ - price) / typ * 100
        out["_score"] = max(0.0, min(1.0, 0.5 + pct / 40))   # 20 % under the usual price = full marks
        if low and price <= low * 1.01:
            out["verdict"] = f"lowest recorded price ({pct:.0f}% under its usual {typ:g})"
            out["_score"] = max(out["_score"], 0.9)
        elif pct >= 8:
            out["verdict"] = f"{pct:.0f}% under its usual price {typ:g}"
        elif pct <= -5:
            out["verdict"] = f"{-pct:.0f}% above its usual price {typ:g}: not a deal right now"
        else:
            out["verdict"] = f"its normal price (usual {typ:g})"
        if was and was > typ * 1.15 and price >= typ * 0.95:
            out["flags"].append(f"the crossed-out price {was:g} is inflated: {typ:g} is what it usually sells for")
    elif low and low > 0:
        if price <= low * 1.01:
            out["verdict"], out["_score"] = "at its lowest recorded price", 0.9
        else:
            out["verdict"] = f"{(price - low) / low * 100:.0f}% above its lowest recorded price {low:g}"
            out["_score"] = max(0.0, 0.7 - (price - low) / low)
    elif was and was > price:
        out["verdict"] = f"{(was - price) / was * 100:.0f}% off the store's 'was' price (no price history checked)"
    return out


def _why_pick(out: list[dict[str, Any]]) -> str:
    """One plain sentence on why #1 beats #2, from the numbers (the agent explains the pick with these, plus the link)."""
    a = out[0]
    name = a.get("title") or a.get("source") or "the top option"
    bits = [f"{name} ({a.get('source')}) at {a['total']:g}" if a.get("source") and a.get("title") else f"{name} at {a['total']:g}"]
    if len(out) > 1:
        b = out[1]
        d = round(b["total"] - a["total"], 2)
        other = b.get("source") or b.get("title") or "#2"
        if d > 0:
            bits.append(f"{d:g} less than {other}")
        elif d < 0:
            better = [k for k in ("reliability", "speed", "condition", "distance", "deal")
                      if a.get("breakdown", {}).get(k, 0) - b.get("breakdown", {}).get(k, 0) >= 10]
            bits.append(f"{-d:g} more than {other}, but better on {', '.join(better) or 'the overall balance'}")
    for k in ("deal", "returns", "arrives"):
        if a.get(k):
            bits.append(str(a[k]) if k != "arrives" else f"arrives {a[k]}")
    if a.get("distance_km") is not None:
        bits.append(f"{a['distance_km']:g} km away")
    if a.get("flags"):
        bits.append("check: " + "; ".join(a["flags"]))
    return "; ".join(bits)


SHOP_RANK_SCHEMA = {
    "name": "shop_rank",
    "description": (
        "Rank the options you found (stores, delivery apps, rides, marketplace listings, homes, cars) on the user's "
        "priorities: total cost (price + shipping + fees + tax + tip), speed, reliability (rating, reviews, return window, "
        "warranty, platform buyer protection, seller account age), distance, condition and, with price history, how good "
        "the deal is. Returns the order, scores, red flags (scams, over budget, too late, fake 'was' prices) and why_pick. "
        "Call it once you have 2+ real options with prices; show the top 3 with why and links."),
    "parameters": {"type": "object", "properties": {
        "options": {"type": "array", "maxItems": 60, "items": {"type": "object", "properties": {
            "title": {"type": "string"}, "source": {"type": "string", "description": "amazon, walmart, ebay, facebook_marketplace, kijiji, ubereats..."},
            "url": {"type": "string"}, "price": {"type": "number"}, "currency": {"type": "string"},
            "shipping": {"type": "number"}, "fees": {"type": "number"}, "tax": {"type": "number"}, "tip": {"type": "number"},
            "delivery_days": {"type": "number"}, "delivery_date": {"type": "string", "description": "YYYY-MM-DD"},
            "eta_minutes": {"type": "number", "description": "food, groceries, rides"},
            "rating": {"type": "number", "description": "store/seller/product rating (of 5 or 100)"},
            "reviews": {"type": "number"}, "returns": {"type": "boolean"}, "return_days": {"type": "number", "description": "0 = final sale"},
            "warranty": {"type": "boolean"},
            "condition": {"type": "string", "description": "new, open_box, like_new, refurbished, very_good, good, used, fair, for_parts"},
            "distance_km": {"type": "number", "description": "pickup distance (maps distances)"},
            "pickup": {"type": "boolean"}, "account_age_days": {"type": "number"},
            "typical_price": {"type": "number", "description": "its usual price (price history)"},
            "low_price": {"type": "number", "description": "lowest recorded price"}, "was_price": {"type": "number"},
            "notes": {"type": "string", "description": "listing and seller text (red-flag check)"},
        }, "required": ["price"]}},
        "preset": {"type": "string", "enum": list(PRESETS), "description": "Default balanced."},
        "priorities": {"type": "object", "description": "0-5 per criterion, overrides the preset.",
                       "properties": {k: {"type": "number"} for k in ("price", "speed", "reliability", "distance", "condition", "deal")}},
        "budget": {"type": "number", "description": "most the user will pay in total"},
        "need_by": {"type": "string", "description": "YYYY-MM-DD"},
    }, "required": ["options"]},
}


def _check_option_links(opts: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Opens each option's link once (shop_verify, in parallel, ~3-10 s) so the ranking knows dead links, wrong prices and
    out-of-stock pages. Off with VIXI_SHOP_RANK_CHECK=0. Never fails the ranking."""
    if os.environ.get("VIXI_SHOP_RANK_CHECK", "1") == "0":
        return {}
    items = [{"url": str(o["url"]), "price": _num(o.get("price"))} for o in opts if str(o.get("url") or "").startswith("http")]
    if not items:
        return {}
    try:
        from . import shop_verify
        return {r["url"]: r for r in shop_verify.check_many(items[: shop_verify.MAX_URLS])}
    except Exception:  # noqa: BLE001
        return {}


def handle_rank(params: dict[str, Any], **_: Any) -> str:
    p = params or {}
    opts = [o for o in (p.get("options") or []) if isinstance(o, dict)]
    if not opts:
        return _err("invalid", "options is required: a list of {title, source, price, ...}")
    weights = dict(PRESETS.get(str(p.get("preset") or "balanced"), PRESETS["balanced"]))
    for k, v in (p.get("priorities") or {}).items():
        if (k in weights or k == "deal") and _num(v) is not None:
            weights[k] = max(0.0, min(5.0, float(_num(v))))
    need = None
    if p.get("need_by"):
        try:
            need = max(0.0, (time.mktime(time.strptime(str(p["need_by"])[:10], "%Y-%m-%d")) + 86399 - time.time()) / 86400)
        except ValueError:
            return _err("invalid", "need_by must be YYYY-MM-DD")
    links = _check_option_links(opts)
    try:
        res = rank(opts, weights=weights, budget=_num(p.get("budget")), need_by_days=need, links=links)
    except ArgError as e:
        return _err("invalid", str(e))
    return _ok(weights=weights, **res, hint=(
        "Show the top 3 as a table (option, total, arrives or km, why, link) with each option's url as a markdown link "
        "in its row, then 2-3 lines on the pick (why_pick); mention every flag. "
        "Buying: request_payment (leaf payments/pay) once the user has picked."))


# ----------------------------------------------------------------------------------------------------------- deals
DEAL_STATUSES = ("prospect", "messaged", "negotiating", "proof_requested", "proof_received", "agreed", "meetup_set",
                 "bought", "listed", "sold", "dropped")
_deals_lock = threading.Lock()


def _deals_path() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data") / ".hermes-cloud" / "deals.json"


def _load() -> dict[str, Any]:
    try:
        d = json.loads(_deals_path().read_text())
        return d if isinstance(d, dict) and isinstance(d.get("deals"), list) else {"deals": []}
    except (OSError, ValueError):
        return {"deals": []}


def _save(d: dict[str, Any]) -> None:
    path = _deals_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".deals.")
    with os.fdopen(fd, "w") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


_FIELDS = ("kind", "item", "platform", "url", "counterpart", "counterpart_url", "location", "distance_km", "currency",
           "price_asked", "price_target", "price_floor", "price_agreed", "status", "next_step", "next_check_at",
           "meetup", "group", "chat_id")


def _brief(x: dict[str, Any]) -> dict[str, Any]:
    keep = {k: x.get(k) for k in ("id", "kind", "item", "platform", "counterpart", "status", "price_asked", "price_target",
                                  "price_agreed", "currency", "distance_km", "next_step", "next_check_at", "url", "group")}
    last = (x.get("log") or [])[-1:]
    if last:
        keep["last"] = last[0].get("text")
    if x.get("offers"):
        keep["last_offer"] = x["offers"][-1]
    if x.get("proof"):
        keep["proof"] = len(x["proof"])
    return {k: v for k, v in keep.items() if v not in (None, "", [])}


DEALS_SCHEMA = {
    "name": "deals",
    "description": (
        "The user's buying and selling tracker for marketplaces (Facebook Marketplace, Kijiji, Craigslist, eBay, "
        "OfferUp...), cars and homes: one entry per listing or buyer with status, asking/target/floor prices, offers "
        "made by each side, proof the item works, meetup and the next step. Kept across chats and scheduled follow-ups, "
        "so a negotiation can continue later. action: add, update (status, prices, next_step, a log note, an offer, a "
        "proof item), list (filter by kind/status/group), get, remove, summary (the final deals to report)."),
    "parameters": {"type": "object", "properties": {
        "action": {"type": "string", "enum": ["add", "update", "list", "get", "remove", "summary"]},
        "id": {"type": "string"},
        "kind": {"type": "string", "enum": ["buy", "sell"]},
        "item": {"type": "string"}, "platform": {"type": "string"}, "url": {"type": "string"},
        "counterpart": {"type": "string", "description": "seller (buy) or buyer (sell) name as shown"},
        "counterpart_url": {"type": "string", "description": "their profile or the message thread link"},
        "location": {"type": "string"}, "distance_km": {"type": "number"}, "currency": {"type": "string"},
        "price_asked": {"type": "number"}, "price_target": {"type": "number", "description": "what you aim to pay/get"},
        "price_floor": {"type": "number", "description": "sell: the lowest the user accepts; buy: the most they pay"},
        "price_agreed": {"type": "number"},
        "status": {"type": "string", "enum": list(DEAL_STATUSES)},
        "next_step": {"type": "string"}, "next_check_at": {"type": "string", "description": "ISO time to check replies again"},
        "meetup": {"type": "string", "description": "place and time agreed"},
        "group": {"type": "string", "description": "one search or sale, e.g. 'macbook-air-m2' (list/summary filter)"},
        "note": {"type": "string", "description": "update: one log line (what was sent or received)"},
        "offer": {"type": "object", "properties": {"by": {"type": "string", "enum": ["us", "them"]}, "amount": {"type": "number"},
                                                     "text": {"type": "string"}}},
        "proof": {"type": "object", "properties": {"kind": {"type": "string", "description": "video, photo, serial, receipt, battery_health, test_result"},
                                                     "ref": {"type": "string", "description": "file path or link"},
                                                     "verdict": {"type": "string", "description": "what you checked and concluded"}}},
        "status_in": {"type": "array", "items": {"type": "string"}, "description": "list: only these statuses"},
    }, "required": ["action"]},
}


def handle_deals(params: dict[str, Any], **_: Any) -> str:
    p = params or {}
    action = str(p.get("action") or "")
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with _deals_lock:
        d = _load()
        deals: list[dict[str, Any]] = d["deals"]
        find = (lambda i: next((x for x in deals if x.get("id") == i), None))
        if action == "add":
            if not p.get("item"):
                return _err("invalid", "item is required")
            x = {"id": "d_" + uuid.uuid4().hex[:8], "created_at": now, "updated_at": now, "kind": p.get("kind") or "buy",
                 "status": p.get("status") or ("listed" if p.get("kind") == "sell" and not p.get("counterpart") else "prospect"),
                 "log": [], "offers": [], "proof": []}
            for k in _FIELDS:
                if p.get(k) not in (None, "") and k not in ("kind", "status"):
                    x[k] = p[k]
            if x["status"] not in DEAL_STATUSES:
                return _err("invalid", f"status must be one of {', '.join(DEAL_STATUSES)}")
            if p.get("note"):
                x["log"].append({"at": now, "text": str(p["note"])[:1000]})
            deals.append(x)
            if len(deals) > 500:  # keep the newest; closed ones go first
                deals.sort(key=lambda y: (y.get("status") not in ("dropped", "sold", "bought"), y.get("updated_at", "")))
                del deals[: len(deals) - 500]
            _save(d)
            return _ok(added=True, deal=_brief(x))
        if action in ("update", "get", "remove"):
            x = find(str(p.get("id") or ""))
            if not x:
                return _err("not_found", "No deal with that id; deals(action='list') shows them.")
            if action == "get":
                return _ok(deal=x)
            if action == "remove":
                deals.remove(x)
                _save(d)
                return _ok(removed=True, id=x["id"])
            if p.get("status") and p["status"] not in DEAL_STATUSES:
                return _err("invalid", f"status must be one of {', '.join(DEAL_STATUSES)}")
            for k in _FIELDS:
                if k in p and p[k] is not None and k != "kind":
                    x[k] = p[k]
            if p.get("note"):
                x.setdefault("log", []).append({"at": now, "text": str(p["note"])[:1000]})
                x["log"] = x["log"][-60:]
            if isinstance(p.get("offer"), dict) and _num(p["offer"].get("amount")) is not None:
                x.setdefault("offers", []).append({"at": now, "by": p["offer"].get("by") or "us",
                                                   "amount": _num(p["offer"]["amount"]), "text": p["offer"].get("text")})
            if isinstance(p.get("proof"), dict) and (p["proof"].get("ref") or p["proof"].get("verdict")):
                x.setdefault("proof", []).append({"at": now, **{k: v for k, v in p["proof"].items() if v}})
                if x.get("status") in ("proof_requested", "negotiating", "messaged"):
                    x["status"] = "proof_received"
            x["updated_at"] = now
            _save(d)
            return _ok(updated=True, deal=_brief(x))
        if action in ("list", "summary"):
            rows = deals
            if p.get("kind"):
                rows = [x for x in rows if x.get("kind") == p["kind"]]
            if p.get("group"):
                rows = [x for x in rows if x.get("group") == p["group"]]
            if p.get("status_in"):
                rows = [x for x in rows if x.get("status") in set(p["status_in"])]
            elif action == "list":
                rows = [x for x in rows if x.get("status") not in ("dropped",)]
            rows = sorted(rows, key=lambda x: x.get("updated_at", ""), reverse=True)[:100]
            if action == "list":
                due = [x["id"] for x in rows if x.get("next_check_at") and str(x["next_check_at"]) <= now]
                return _ok(deals=[_brief(x) for x in rows], count=len(rows), **({"due_for_check": due} if due else {}))
            done = [x for x in rows if x.get("status") in ("agreed", "meetup_set", "proof_received", "bought", "sold")]
            live = [x for x in rows if x.get("status") in ("messaged", "negotiating", "proof_requested", "prospect", "listed")]
            return _ok(final_deals=[_brief(x) for x in done], still_open=[_brief(x) for x in live], hint=(
                "Report final deals as a table: item, who, agreed price vs asked, proof checked, meetup/next step, link."))
    return _err("invalid", "action must be add, update, list, get, remove or summary")


# ----------------------------------------------------------------------------------------------------------- shop_check
SHOP_CHECK_SCHEMA = {
    "name": "shop_check",
    "description": (
        "Check shopping links before you give them: opens each URL once and says ok, not_found (gone, sold, removed), "
        "blocked (store refused a bot: the user's browser can still open it) or user_browser (Facebook and other signed-in "
        "sites: read those with user_browser_text, never from the cloud); product page or search page; the page's price "
        "and stock; and whether your price is on the page. Run it on every link of a deal answer; replace not_found links "
        "and fix prices that don't match."),
    "parameters": {"type": "object", "properties": {
        "items": {"type": "array", "maxItems": 20, "items": {"type": "object", "properties": {
            "url": {"type": "string"}, "price": {"type": "number", "description": "the price you will quote"},
            "title": {"type": "string"}}, "required": ["url"]}},
    }, "required": ["items"]},
}


def handle_check(params: dict[str, Any], **_: Any) -> str:
    from . import shop_verify
    items = [x if isinstance(x, dict) else {"url": str(x)} for x in ((params or {}).get("items") or [])]
    if not items:
        return _err("invalid", "items is required: [{url, price?, title?}]")
    res = shop_verify.check_many(items)
    counts: dict[str, int] = {}
    for r in res:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    bad_price = [r["url"] for r in res if r.get("price_on_page") is False]
    return _ok(results=res, counts=counts, hint=(
        "Put every link you keep in the answer as a markdown link in its row: ok, blocked ('confirm in your browser') "
        "or user_browser. Replace not_found links. " + (f"Price not found on {len(bad_price)} page(s): re-read the page and quote its real price." if bad_price else "")).strip())


SCHEMAS = {"maps": MAPS_SCHEMA, "shop_rank": SHOP_RANK_SCHEMA, "deals": DEALS_SCHEMA, "shop_check": SHOP_CHECK_SCHEMA}
HANDLERS = {"maps": handle_maps, "shop_rank": handle_rank, "deals": handle_deals, "shop_check": handle_check}
NAMES = tuple(SCHEMAS)


def register(ctx) -> None:
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=HANDLERS[name])
    from . import marketplace
    marketplace.register(ctx)


# ------------------------------------------------------------------------------------------------ Facebook guard
# Facebook (Marketplace included) is read only in the user's own signed-in browser, at a person's pace: its terms forbid
# automated access and the owner's hard limit says so (docs/SHOPPING.md). The deal-finder eval caught Haiku opening
# facebook.com/marketplace in the cloud browser and web_extract anyway (d09/t09, 2026-11-20), so the rule is enforced here,
# for every agent and helper, not only asked for in the skill.
_FB_URL = re.compile(r"(?:https?://|//|\b)(?:[\w-]+\.)*(?:facebook\.com|fb\.com|fb\.me|messenger\.com)(?:[/?#:\"'\s]|$)", re.I)
CLOUD_FETCH_TOOLS = frozenset({"web_extract", "web_fetch", "web_crawl", "browser_exec", "browser_navigate", "browser_open",
                               "browser_click", "browser_type", "terminal", "execute_code", "run_code"})
FB_BLOCK = ("Facebook (Marketplace included) is only read in the user's own signed-in browser: use user_browser_open / "
            "user_browser_text (the Vixi browser extension). If their browser is not connected, say so once with the "
            "reconnect step and continue with Kijiji, Craigslist and eBay. Never open facebook.com from the cloud.")


def pre_tool_call(tool_name: str = "", args: Any = None, **_: Any):
    try:
        if tool_name not in CLOUD_FETCH_TOOLS:
            return None
        blob = args if isinstance(args, str) else json.dumps(args, ensure_ascii=False, default=str)
        if _FB_URL.search(blob or ""):
            return {"action": "block", "message": FB_BLOCK}
    except Exception:  # noqa: BLE001 - never break the gateway
        return None
    return None
