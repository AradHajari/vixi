"""Weather (docs/INTEGRATIONS.md §1): the ``weather`` tool, current conditions, the next 24 hours and up to 9 days.

Source: MET Norway Locationforecast 2.0 (``api.met.no``), free and keyless, open data under CC BY 4.0, which allows
commercial use with credit (every answer carries ``source``; the chat card shows it). Their terms: an identifying
User-Agent, coordinates with at most 4 decimals, and no repeat request before the ``Expires`` header (we cache per
rounded point until then, at least 10 minutes). Open-Meteo is wired as an alternative (``VIXI_WEATHER_PROVIDER=open-meteo``
plus ``VIXI_OPEN_METEO_KEY`` for its paid commercial API): its free API is non-commercial only, so it is never the
default (docs/benchmarks/answers/F5.md).

Where: ``location`` (a city, an address, a postcode or ``lat,lon``; the user's device position arrives as ``lat,lon`` after
they tap "Use my location" on the card). Without one, the user's time-zone city is used and marked approximate, and the
card offers "Use my location" (consent stays with the user: the device shares its position only on that tap).
Geocoding reuses the shopping ``maps`` client (Nominatim, 1 request/s, cached).

Stdlib only; never raises into the gateway.
"""
from __future__ import annotations

import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Any

TOOLSET = "hermes_cloud"
UA = "VixiAI/1.0 (+https://github.com/AradHajari/vixi) weather"
MET_URL = os.environ.get("VIXI_MET_URL", "https://api.met.no/weatherapi/locationforecast/2.0/complete")
OPEN_METEO_URL = os.environ.get("VIXI_OPEN_METEO_URL", "https://api.open-meteo.com/v1/forecast")
HTTP_TIMEOUT_S = 10.0
MIN_CACHE_S = 600.0
MAX_DAYS = {"metno": 9, "open-meteo": 16}
IMPERIAL = {"US", "LR", "MM", "PR", "GU", "VI", "AS", "MP", "BS", "BZ", "KY", "PW", "FM", "MH"}

_cache: dict[str, tuple[float, Any]] = {}
_lock = threading.Lock()


class ArgError(ValueError):
    pass


def _ok(**kw: Any) -> str:
    return json.dumps({"ok": True, **kw}, ensure_ascii=False)


def _err(code: str, message: str, **kw: Any) -> str:
    return json.dumps({"ok": False, "error": {"code": code, "message": message, **kw}}, ensure_ascii=False)


# ------------------------------------------------------------------------------------------------------------- HTTP
def _fetch(url: str) -> tuple[Any, float]:
    """(json, seconds it may be cached). Tests replace this."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as r:  # noqa: S310 - fixed https hosts above
        body = json.loads(r.read().decode("utf-8"))
        ttl = MIN_CACHE_S
        exp = r.headers.get("Expires")
        if exp:
            try:
                from email.utils import parsedate_to_datetime  # noqa: PLC0415
                ttl = max(MIN_CACHE_S, parsedate_to_datetime(exp).timestamp() - time.time())
            except Exception:  # noqa: BLE001
                pass
    return body, ttl


def _get(url: str) -> Any:
    now = time.time()
    with _lock:
        hit = _cache.get(url)
        if hit and hit[0] > now:
            return hit[1]
    body, ttl = _fetch(url)
    with _lock:
        _cache[url] = (now + ttl, body)
        if len(_cache) > 300:
            for k in sorted(_cache, key=lambda k: _cache[k][0])[:60]:
                _cache.pop(k, None)
    return body


# --------------------------------------------------------------------------------------------------------- location
_LATLON = re.compile(r"^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$")
_HERE = {"here", "me", "my location", "current location", "near me", "where i am", "home"}


def _maps():
    from . import shopping  # noqa: PLC0415 - one polite Nominatim client for the whole plugin
    return shopping


def _short_name(p: dict[str, Any]) -> str:
    parts = [x.strip() for x in str(p.get("address") or "").split(",") if x.strip()]
    name = p.get("name") or (parts[0] if parts else "")
    city = p.get("city")
    out = [name] if name else []
    if city and city != name:
        out.append(city)
    if len(parts) > 1 and parts[-1] not in out:
        out.append(parts[-1])  # the country
    return ", ".join(out[:3]) or f"{p.get('lat')},{p.get('lon')}"


def tz_city(tz: str | None) -> str | None:
    """'America/Argentina/Buenos_Aires' -> 'Buenos Aires'; None for UTC / Etc zones."""
    if not tz or "/" not in tz or tz.startswith(("Etc/", "SystemV/")):
        return None
    return tz.rsplit("/", 1)[-1].replace("_", " ")


def user_tz() -> str:
    try:
        from . import time_common  # noqa: PLC0415
        return time_common.tz_name()
    except Exception:  # noqa: BLE001
        return "UTC"


def reverse(lat: float, lon: float) -> dict[str, Any]:
    """Name + country for a device position (Nominatim reverse, rounded to ~100 m so the cache helps and less is sent)."""
    sh = _maps()
    q = urllib.parse.urlencode({"lat": f"{lat:.3f}", "lon": f"{lon:.3f}", "format": "jsonv2", "zoom": 10, "addressdetails": 1})
    try:
        r = sh._get_json(f"{sh.NOMINATIM}/reverse?{q}", nominatim=True) or {}
    except Exception:  # noqa: BLE001 - the forecast still works without a name
        return {}
    a = r.get("address") or {}
    name = a.get("city") or a.get("town") or a.get("village") or a.get("suburb") or a.get("county") or r.get("name")
    return {k: v for k, v in {"name": ", ".join(x for x in (name, a.get("state"), a.get("country")) if x) or None,
                              "country_code": (a.get("country_code") or "").upper() or None}.items() if v}


def resolve(location: Any, *, device: bool = False) -> dict[str, Any]:
    """{name, lat, lon, country_code?, source: query|device|timezone, approximate?}."""
    s = str(location or "").strip()
    if s.lower() in _HERE:
        s = ""
    if s:
        m = _LATLON.match(s)
        if m:
            lat, lon = float(m.group(1)), float(m.group(2))
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ArgError("lat,lon is out of range")
            rev = reverse(lat, lon)
            return {"name": f"{lat:.3f}, {lon:.3f}", **rev, "lat": round(lat, 4), "lon": round(lon, 4),
                    "source": "device" if device else "coordinates"}
        found = _maps().geocode(s)
        if not found:
            raise ArgError(f"could not find '{s}' on the map; give the city and country, or a postcode")
        p = found[0]
        return {"name": _short_name(p), "lat": round(p["lat"], 4), "lon": round(p["lon"], 4),
                "country_code": p.get("country_code"), "source": "query"}
    tz = user_tz()
    city = tz_city(tz)
    if not city:
        raise LookupError("no location")
    found = _maps().geocode(city)
    if not found:
        raise LookupError("no location")
    p = found[0]
    return {"name": _short_name(p), "lat": round(p["lat"], 4), "lon": round(p["lon"], 4), "country_code": p.get("country_code"),
            "source": "timezone", "approximate": True, "tz": tz}


# ---------------------------------------------------------------------------------------------------- conditions
# One icon family for every provider (the chat cards draw these): clear partly cloudy fog drizzle rain showers sleet snow thunder
_MET_WORDS = [  # checked in order on the symbol without _day/_night
    ("thunder", "thunder"), ("sleet", "sleet"), ("snowshowers", "snow"), ("snow", "snow"), ("rainshowers", "showers"),
    ("drizzle", "drizzle"), ("rain", "rain"), ("fog", "fog"), ("partlycloudy", "partly"), ("fair", "partly"),
    ("cloudy", "cloudy"), ("clearsky", "clear"),
]
_TEXT = {"clear": "Clear", "partly": "Partly cloudy", "cloudy": "Cloudy", "fog": "Fog", "drizzle": "Drizzle", "rain": "Rain",
         "showers": "Showers", "sleet": "Sleet", "snow": "Snow", "thunder": "Thunderstorms"}
_SEVERITY = ["clear", "partly", "cloudy", "fog", "drizzle", "showers", "rain", "sleet", "snow", "thunder"]


def met_icon(symbol: str | None) -> tuple[str, str] | None:
    """('rain', 'Light rain') from MET's symbol_code ('lightrain_day'); None when there is none."""
    if not symbol:
        return None
    base = re.sub(r"_(day|night|polartwilight)$", "", symbol)
    icon = next((ic for w, ic in _MET_WORDS if w in base), "cloudy")
    text = _TEXT[icon]
    if base.startswith("light") and icon not in ("thunder",):
        text = "Light " + text.lower()
    elif base.startswith("heavy") and icon not in ("thunder",):
        text = "Heavy " + text.lower()
    if icon == "thunder" and "snow" in base:
        text = "Snow and thunder"
    if base == "fair":
        text = "Mostly clear"
    return icon, text


def wmo_icon(code: int | None) -> tuple[str, str] | None:
    if code is None:
        return None
    c = int(code)
    table = [((0,), "clear", "Clear"), ((1,), "partly", "Mostly clear"), ((2,), "partly", "Partly cloudy"), ((3,), "cloudy", "Cloudy"),
             ((45, 48), "fog", "Fog"), ((51, 53, 55, 56, 57), "drizzle", "Drizzle"), ((61, 63, 65), "rain", "Rain"),
             ((66, 67), "sleet", "Freezing rain"), ((71, 73, 75, 77), "snow", "Snow"), ((80, 81, 82), "showers", "Showers"),
             ((85, 86), "snow", "Snow showers"), ((95, 96, 99), "thunder", "Thunderstorms")]
    for codes, icon, text in table:
        if c in codes:
            if c in (61, 51, 71, 80) and icon != "showers":
                text = "Light " + text.lower()
            if c in (65, 55, 75, 82):
                text = "Heavy " + text.lower()
            return icon, text
    return "cloudy", "Cloudy"


_COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]


def is_day(symbol: str | None, local_hour: int) -> bool:
    """MET's _day/_night suffix when the symbol has one (polar day/night included), else 06:00-18:00 local."""
    s = str(symbol or "")
    if s.endswith("_night"):
        return False
    if s.endswith(("_day", "_polartwilight")):
        return True
    return 6 <= local_hour < 18


def compass(deg: float | None) -> str | None:
    return None if deg is None else _COMPASS[int(((float(deg) % 360) + 22.5) // 45) % 8]


def feels_like(t_c: float, rh: float | None, wind_ms: float | None) -> float:
    """Wind chill below 10 °C with wind, the heat index above 27 °C, else the air temperature (°C)."""
    v = (wind_ms or 0) * 3.6
    if t_c <= 10 and v > 4.8:
        return 13.12 + 0.6215 * t_c - 11.37 * v ** 0.16 + 0.3965 * t_c * v ** 0.16
    if t_c >= 27 and rh is not None:
        f = t_c * 9 / 5 + 32
        hi = (-42.379 + 2.04901523 * f + 10.14333127 * rh - .22475541 * f * rh - .00683783 * f * f - .05481717 * rh * rh
              + .00122874 * f * f * rh + .00085282 * f * rh * rh - .00000199 * f * f * rh * rh)
        return (hi - 32) * 5 / 9
    return t_c


# ------------------------------------------------------------------------------------------------------- providers
def _now() -> datetime:
    return datetime.now(timezone.utc)


def _met(lat: float, lon: float, offset_h: float, days: int) -> dict[str, Any]:
    j = _get(f"{MET_URL}?lat={lat:.4f}&lon={lon:.4f}")
    series = ((j or {}).get("properties") or {}).get("timeseries") or []
    if not series:
        raise RuntimeError("empty forecast")
    off = timedelta(hours=offset_h)

    def local(ts: str) -> datetime:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")) + off

    now_utc = _now()
    rows = [r for r in series if datetime.fromisoformat(r["time"].replace("Z", "+00:00")) >= now_utc - timedelta(minutes=59)] or series
    first = rows[0]
    inst = first["data"]["instant"]["details"]
    nxt = first["data"].get("next_1_hours") or first["data"].get("next_6_hours") or {}
    ic = met_icon((nxt.get("summary") or {}).get("symbol_code")) or ("cloudy", "Cloudy")
    t = inst.get("air_temperature")
    cur = {"time": local(first["time"]).strftime("%Y-%m-%dT%H:%M"), "temp_c": t,
           "feels_c": inst.get("apparent_air_temperature") if inst.get("apparent_air_temperature") is not None
           else (round(feels_like(t, inst.get("relative_humidity"), inst.get("wind_speed")), 1) if t is not None else None),
           "humidity": inst.get("relative_humidity"), "wind_ms": inst.get("wind_speed"), "wind_dir": compass(inst.get("wind_from_direction")),
           "gust_ms": inst.get("wind_speed_of_gust"), "precip_mm": (nxt.get("details") or {}).get("precipitation_amount"),
           "uv": inst.get("ultraviolet_index_clear_sky"), "icon": ic[0], "condition": ic[1],
           "is_day": is_day((nxt.get("summary") or {}).get("symbol_code"), local(first["time"]).hour)}
    hourly = []
    for r in rows[:24]:
        n1 = r["data"].get("next_1_hours")
        if not n1:
            break
        h_ic = met_icon((n1.get("summary") or {}).get("symbol_code")) or ("cloudy", "Cloudy")
        hourly.append({"time": local(r["time"]).strftime("%Y-%m-%dT%H:%M"), "temp_c": r["data"]["instant"]["details"].get("air_temperature"),
                       "icon": h_ic[0], "precip_mm": (n1.get("details") or {}).get("precipitation_amount"),
                       "is_day": is_day((n1.get("summary") or {}).get("symbol_code"), local(r["time"]).hour)})
    by_day: dict[str, dict[str, Any]] = {}
    covered_until: dict[str, datetime] = {}
    for r in series:
        lt = local(r["time"])
        d = by_day.setdefault(lt.date().isoformat(), {"temps": [], "icons": [], "precip": 0.0, "uv": None, "hours": 0})
        det = r["data"]["instant"]["details"]
        if det.get("air_temperature") is not None:
            d["temps"].append(det["air_temperature"])
        if det.get("ultraviolet_index_clear_sky") is not None:
            d["uv"] = max(d["uv"] or 0, det["ultraviolet_index_clear_sky"])
        for span_key, hours in (("next_1_hours", 1), ("next_6_hours", 6)):
            span = r["data"].get(span_key)
            if not span:
                continue
            day_key = lt.date().isoformat()
            if covered_until.get(day_key) and lt < covered_until[day_key]:
                break  # this window is already counted (1-hour steps, then 6-hour steps)
            det2 = span.get("details") or {}
            d["precip"] += float(det2.get("precipitation_amount") or 0)
            for k in ("air_temperature_max", "air_temperature_min"):
                if det2.get(k) is not None:
                    d["temps"].append(det2[k])
            s_ic = met_icon((span.get("summary") or {}).get("symbol_code"))
            if s_ic and 6 <= lt.hour <= 20:
                d["icons"].extend([s_ic] * hours)
            covered_until[day_key] = lt + timedelta(hours=hours)
            break
    daily = []
    today = (now_utc + off).date().isoformat()
    for day, d in sorted(by_day.items()):
        if day < today or not d["temps"]:
            continue
        icons = d["icons"] or [("cloudy", "Cloudy")]
        common = Counter(i[0] for i in icons).most_common()
        top = common[0][0]
        wet = [i for i, n in common if _SEVERITY.index(i) >= _SEVERITY.index("drizzle") and n >= 2]
        pick = max(wet, key=_SEVERITY.index) if wet else top
        text = next(t for i, t in icons if i == pick)
        daily.append({"date": day, "hi_c": max(d["temps"]), "lo_c": min(d["temps"]), "icon": pick, "condition": text,
                      "precip_mm": round(d["precip"], 1), "uv": d["uv"]})
    return {"current": cur, "hourly": hourly, "daily": daily[:days],
            "source": {"name": "MET Norway", "license": "CC BY 4.0", "url": "https://api.met.no"}}


def _open_meteo(lat: float, lon: float, days: int) -> dict[str, Any]:
    q = {"latitude": f"{lat:.4f}", "longitude": f"{lon:.4f}", "timezone": "auto", "forecast_days": days,
         "current": "temperature_2m,apparent_temperature,relative_humidity_2m,is_day,precipitation,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m",
         "hourly": "temperature_2m,weather_code,precipitation,precipitation_probability,is_day",
         "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,uv_index_max,sunrise,sunset",
         "wind_speed_unit": "ms"}
    base = OPEN_METEO_URL
    key = os.environ.get("VIXI_OPEN_METEO_KEY")
    if key:
        q["apikey"] = key
        base = base.replace("://api.", "://customer-api.")
    j = _get(f"{base}?{urllib.parse.urlencode(q)}")
    c = j["current"]
    ic = wmo_icon(c.get("weather_code")) or ("cloudy", "Cloudy")
    cur = {"time": c["time"], "temp_c": c.get("temperature_2m"), "feels_c": c.get("apparent_temperature"),
           "humidity": c.get("relative_humidity_2m"), "wind_ms": c.get("wind_speed_10m"), "wind_dir": compass(c.get("wind_direction_10m")),
           "gust_ms": c.get("wind_gusts_10m"), "precip_mm": c.get("precipitation"), "icon": ic[0], "condition": ic[1],
           "is_day": bool(c.get("is_day", 1))}
    h = j.get("hourly") or {}
    start = next((i for i, tm in enumerate(h.get("time") or []) if tm >= c["time"][:13]), 0)
    hourly = [{"time": h["time"][i], "temp_c": h["temperature_2m"][i], "icon": (wmo_icon(h["weather_code"][i]) or ("cloudy", ""))[0],
               "precip_mm": h["precipitation"][i], "precip_prob": h["precipitation_probability"][i], "is_day": bool(h["is_day"][i])}
              for i in range(start, min(start + 24, len(h.get("time") or [])))]
    d = j.get("daily") or {}
    daily = []
    for i, day in enumerate(d.get("time") or []):
        di = wmo_icon(d["weather_code"][i]) or ("cloudy", "Cloudy")
        daily.append({"date": day, "hi_c": d["temperature_2m_max"][i], "lo_c": d["temperature_2m_min"][i], "icon": di[0], "condition": di[1],
                      "precip_mm": d["precipitation_sum"][i], "precip_prob": d["precipitation_probability_max"][i],
                      "uv": d["uv_index_max"][i], "sunrise": (d.get("sunrise") or [None])[i], "sunset": (d.get("sunset") or [None])[i]})
    return {"current": cur, "hourly": hourly, "daily": daily, "utc_offset_s": j.get("utc_offset_seconds"), "tz": j.get("timezone"),
            "source": {"name": "Open-Meteo", "license": "CC BY 4.0", "url": "https://open-meteo.com"}}


def provider() -> str:
    p = os.environ.get("VIXI_WEATHER_PROVIDER", "metno").strip().lower()
    return p if p in MAX_DAYS else "metno"


# ---------------------------------------------------------------------------------------------------------- units
def _units(choice: str | None, country: str | None) -> str:
    c = (choice or "auto").lower()
    if c in ("imperial", "us", "f", "fahrenheit"):
        return "imperial"
    if c in ("metric", "si", "c", "celsius"):
        return "metric"
    return "imperial" if (country or "").upper() in IMPERIAL else "metric"


def _convert(out: dict[str, Any], system: str) -> dict[str, Any]:
    imp = system == "imperial"

    def temp(v):
        return None if v is None else round(v * 9 / 5 + 32) if imp else round(v)

    def wind(v):
        return None if v is None else round(v * 2.23694) if imp else round(v * 3.6)

    def rain(v):
        return None if v is None else round(v / 25.4, 2) if imp else round(v, 1)

    def conv(row: dict[str, Any]) -> dict[str, Any]:
        r = {}
        for k, v in row.items():
            if k.endswith("_c"):
                r[k[:-2]] = temp(v)
            elif k.endswith("_ms"):
                r[k[:-3]] = wind(v)
            elif k == "precip_mm":
                r["precip"] = rain(v)
            elif k in ("humidity", "uv") and v is not None:
                r[k] = round(v)
            else:
                r[k] = v
        return {k: v for k, v in r.items() if v is not None}

    return {"units": {"temp": "°F" if imp else "°C", "wind": "mph" if imp else "km/h", "precip": "in" if imp else "mm"},
            "current": conv(out["current"]), "hourly": [conv(h) for h in out["hourly"]], "daily": [conv(d) for d in out["daily"]]}


# ------------------------------------------------------------------------------------------------------------ tool
SCHEMA = {
    "name": "weather",
    "description": (
        "Weather now, the next 24 hours and the daily forecast (up to 9 days) for a place: a city, address, postcode or "
        "'lat,lon'. Leave location empty for the user's own place: the tool then uses their time-zone city (approximate) and "
        "the card lets them share their device location. Use for 'weather', 'will it rain', 'do I need a jacket', 'is it "
        "nice on Saturday', trip and outfit planning. Free source (MET Norway); say the place and the source's numbers, "
        "never invent conditions."),
    "parameters": {"type": "object", "properties": {
        "location": {"type": "string", "description": "Place name with country/region, address, postcode or 'lat,lon'. Empty = the user's place."},
        "date": {"type": "string", "description": "Focus day YYYY-MM-DD (today .. +8 days), e.g. for 'Saturday'. Default today."},
        "days": {"type": "integer", "minimum": 1, "maximum": 9, "description": "Days of forecast to return (default 7)."},
        "units": {"type": "string", "enum": ["auto", "metric", "imperial"], "description": "Default auto (°F in the US, else °C)."},
        "device": {"type": "boolean", "description": "True when location is the 'lat,lon' the user shared from their device."},
    }},
}


_ZONE_TABS = ("/usr/share/zoneinfo/zone1970.tab", "/usr/share/zoneinfo/zone.tab")
_zones: list[tuple[set[str], float, float, str]] | None = None


def _dms(s: str, deg_digits: int) -> float:
    """ISO 6709 '+DDMM[SS]' / '+DDDMM[SS]' from zone.tab to degrees."""
    sign = -1.0 if s[0] == "-" else 1.0
    d, rest = s[1:1 + deg_digits], s[1 + deg_digits:]
    m, sec = rest[:2], rest[2:4] or "0"
    return sign * (int(d) + int(m) / 60 + int(sec) / 3600)


def _load_zones() -> list[tuple[set[str], float, float, str]]:
    """The IANA zone table (system tzdata): one row per zone with its countries and principal city's position."""
    global _zones
    if _zones is not None:
        return _zones
    rows: list[tuple[set[str], float, float, str]] = []
    for path in _ZONE_TABS:
        try:
            with open(path, encoding="utf-8") as f:
                for line in f:
                    if line.startswith("#") or not line.strip():
                        continue
                    cols = line.rstrip("\n").split("\t")
                    if len(cols) < 3:
                        continue
                    m = re.match(r"([+-]\d{4,6})([+-]\d{5,7})$", cols[1])
                    if not m:
                        continue
                    la, lo = m.group(1), m.group(2)
                    rows.append((set(cols[0].split(",")), _dms(la, 2), _dms(lo, 3), cols[2]))
        except OSError:
            continue
        if rows:
            break
    _zones = rows
    return rows


def tz_at(lat: float, lon: float, country: str | None = None) -> str | None:
    """IANA zone for a position: the zone of the nearest principal city in the same country (zone1970.tab).

    Exact for one-zone countries (most of the world: Madrid +2 in summer, Mumbai +5:30, Urumqi on Beijing time) and
    close for multi-zone ones near a border. Without a country it takes the nearest zone city within ~1500 km."""
    zones = _load_zones()
    if not zones:
        return None
    cc = (country or "").upper()
    cand = [z for z in zones if cc and cc in z[0]] or ([] if cc and any(cc in z[0] for z in zones) else zones)

    def dist(z: tuple[set[str], float, float, str]) -> float:
        p1, p2 = math.radians(lat), math.radians(z[1])
        dl = math.radians(z[2] - lon)
        c = math.sin(p1) * math.sin(p2) + math.cos(p1) * math.cos(p2) * math.cos(dl)
        return 6371.0 * math.acos(max(-1.0, min(1.0, c)))
    best = min(cand, key=dist)
    if not cc and dist(best) > 1500:
        return None
    return best[3]


def _zone_offset(tz: str | None) -> float | None:
    if not tz:
        return None
    try:
        from zoneinfo import ZoneInfo  # noqa: PLC0415
        off = datetime.now(ZoneInfo(tz)).utcoffset()
        return None if off is None else off.total_seconds() / 3600
    except Exception:  # noqa: BLE001
        return None


def place_tz(loc: dict[str, Any]) -> str | None:
    """The zone used for a place's hours: the user's zone for their own (time-zone) place, else the zone at the position."""
    if loc.get("tz"):
        return loc["tz"]
    found = tz_at(float(loc["lat"]), float(loc["lon"]), loc.get("country_code"))
    if found:
        return found
    if loc.get("source") == "device":
        return user_tz()  # a device position with no zone table: the user's own zone is the best guess
    return None


def _offset_hours(loc: dict[str, Any]) -> float:
    """Local-time offset: the place's IANA zone (see place_tz); solar time from the longitude only without tz data."""
    off = _zone_offset(place_tz(loc))
    return off if off is not None else round(float(loc["lon"]) / 15)


def forecast(loc: dict[str, Any], *, days: int = 7, units: str | None = None) -> dict[str, Any]:
    prov = provider()
    days = max(1, min(int(days or 7), MAX_DAYS[prov]))
    if prov == "open-meteo":
        raw = _open_meteo(loc["lat"], loc["lon"], days)
        approx_times = False
    else:
        zone = place_tz(loc)
        raw = _met(loc["lat"], loc["lon"], _offset_hours(loc), days)
        approx_times = _zone_offset(zone) is None
    conv = _convert(raw, _units(units, loc.get("country_code")))
    out = {"location": {k: v for k, v in loc.items() if k != "tz"}, **conv, "source": raw["source"]}
    if approx_times:
        out["times"] = "local solar time (± 1 h)"
    elif prov != "open-meteo" and zone:
        out["timezone"] = zone
    return out


def handle(params: dict[str, Any] | None, **_: Any) -> str:
    p = params or {}
    try:
        try:
            loc = resolve(p.get("location"), device=p.get("device") is True)
        except LookupError:
            return _ok(needs_location=True, card={"kind": "location_ask", "purpose": "weather"},
                       note=("No place known for the user. Ask which city (or remember their city from memory and call again). "
                             "The card also lets them share their device location."))
        out = forecast(loc, days=int(p.get("days") or 7), units=p.get("units"))
        date = str(p.get("date") or "").strip()
        if date:
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", date):
                raise ArgError("date must be YYYY-MM-DD")
            day = next((d for d in out["daily"] if d["date"] == date), None)
            if day is None:
                last = out["daily"][-1]["date"] if out["daily"] else "?"
                return _err("out_of_range", f"No forecast for {date}: it covers {out['daily'][0]['date'] if out['daily'] else '?'} to {last}. "
                            "Forecasts beyond about 9 days are not reliable; say so, or give typical weather for that season.")
            out["focus"] = day
        card: dict[str, Any] = {"kind": "weather"}
        if date:
            card["date"] = date
        if out["location"].get("approximate"):
            card["ask_location"] = True
            out["note"] = (f"Approximate: {out['location']['name']} is the user's time-zone city. Say so in a few words; the card "
                           "offers 'Use my location'.")
        return _ok(**out, card=card)
    except ArgError as e:
        return _err("invalid", str(e))
    except (urllib.error.URLError, TimeoutError, RuntimeError, KeyError, ValueError) as e:
        return _err("weather_unavailable", f"The weather service did not answer ({type(e).__name__}). Try again in a minute.")


def register(ctx) -> None:
    try:  # OSM calls share control's rate limit + cache (geo.py)
        from . import geo; geo.install()  # noqa: E702
    except Exception:  # noqa: BLE001
        pass
    ctx.register_tool(name="weather", toolset=TOOLSET, schema=SCHEMA, handler=handle)
