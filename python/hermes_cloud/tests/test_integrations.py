"""weather.py and maps.py with recorded MET Norway / OSRM answers and a fake geocoder (no network)."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import maps, shopping, weather

FIX = Path(__file__).parent / "fixtures" / "integrations"
MET = json.loads((FIX / "met_toronto.json").read_text())
OSRM = json.loads((FIX / "osrm_union_cn.json").read_text())
PLACES = {
    "toronto": {"name": "Toronto", "address": "Toronto, Ontario, Canada", "lat": 43.6535, "lon": -79.3839, "city": "Toronto", "country_code": "CA"},
    "austin, tx": {"name": "Austin", "address": "Austin, Travis County, Texas, United States", "lat": 30.2649, "lon": -97.7474, "country_code": "US"},
    "union station, toronto": {"name": "Union Station", "address": "Union Station, 140 Bay Street, Toronto, Canada", "lat": 43.64471, "lon": -79.38013},
    "cn tower, toronto": {"name": "CN Tower", "address": "CN Tower, 290 Bremner Boulevard, Toronto, Canada", "lat": 43.64256, "lon": -79.38709},
    "ottawa": {"name": "Ottawa", "address": "Ottawa, Ontario, Canada", "lat": 45.4209, "lon": -75.6901, "country_code": "CA"},
}


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    calls = {"met": 0, "osrm": [], "geocode": []}

    def geocode(q, *, limit=1, country=None, near=None):
        calls["geocode"].append((q, near))
        p = PLACES.get(q.strip().lower())
        if p and near and shopping.haversine_km(near, (p["lat"], p["lon"])) > shopping.NEAR_MAX_KM:
            return []
        return [dict(p)] if p else []

    def fetch(url):
        calls["met"] += 1
        return MET, 600.0

    def get_json(url, *, data=None, nominatim=False):
        if "/reverse?" in url:
            return {"address": {"city": "Toronto", "state": "Ontario", "country": "Canada", "country_code": "ca"}}
        calls["osrm"].append(url)
        return OSRM

    monkeypatch.setattr(shopping, "geocode", geocode)
    monkeypatch.setattr(shopping, "_get_json", get_json)
    monkeypatch.setattr(weather, "_fetch", fetch)
    monkeypatch.setattr(weather, "_now", lambda: datetime(2026, 11, 19, 20, 30, tzinfo=timezone.utc))
    monkeypatch.setattr(weather, "user_tz", lambda: "America/Toronto")
    monkeypatch.setenv("VIXI_WEATHER_PROVIDER", "metno")
    weather._cache.clear()
    return calls


def j(s: str) -> dict:
    return json.loads(s)


# ------------------------------------------------------------------------------------------------------------ weather
def test_weather_city_metric_shape_and_card(offline):
    out = j(weather.handle({"location": "Toronto"}))
    assert out["ok"] and out["card"] == {"kind": "weather"}
    assert out["location"]["name"].startswith("Toronto") and out["location"]["source"] == "query"
    assert out["units"] == {"temp": "°C", "wind": "km/h", "precip": "mm"}
    cur = out["current"]
    assert cur["temp"] == 13 and cur["icon"] in weather._TEXT and cur["condition"]
    assert cur["wind_dir"] in weather._COMPASS and isinstance(cur["wind"], int)
    assert len(out["hourly"]) == 24 and all("temp" in h and "icon" in h for h in out["hourly"])
    days = out["daily"]
    assert 5 <= len(days) <= 7 and days[0]["date"] == "2026-11-19"
    assert all(d["hi"] >= d["lo"] for d in days)
    assert out["source"]["name"] == "MET Norway" and out["source"]["license"] == "CC BY 4.0"


def test_weather_imperial_in_the_us_and_override(offline):
    us = j(weather.handle({"location": "Austin, TX"}))
    assert us["units"]["temp"] == "°F"
    assert us["current"]["temp"] == round(13.1 * 9 / 5 + 32)
    metric = j(weather.handle({"location": "Austin, TX", "units": "metric"}))
    assert metric["units"]["temp"] == "°C"


def test_weather_without_a_place_uses_the_time_zone_city_and_says_so(offline):
    out = j(weather.handle({}))
    assert out["ok"] and out["location"]["source"] == "timezone" and out["location"]["approximate"]
    assert out["card"]["ask_location"] is True and "time-zone" in out["note"]


def test_weather_without_any_place_asks(offline, monkeypatch):
    monkeypatch.setattr(weather, "user_tz", lambda: "UTC")
    out = j(weather.handle({"location": "here"}))
    assert out["needs_location"] and out["card"] == {"kind": "location_ask", "purpose": "weather"}
    assert offline["met"] == 0


def test_weather_device_coordinates_reverse_named(offline):
    out = j(weather.handle({"location": "43.6532,-79.3832", "device": True}))
    assert out["location"]["source"] == "device" and out["location"]["name"].startswith("Toronto")
    assert "times" not in out  # the user's own zone, not solar time


def test_weather_focus_day_and_out_of_range(offline):
    out = j(weather.handle({"location": "Toronto", "date": "2026-11-21"}))
    assert out["focus"]["date"] == "2026-11-21" and out["card"]["date"] == "2026-11-21"
    far = j(weather.handle({"location": "Toronto", "date": "2026-12-25"}))
    assert far["ok"] is False and far["error"]["code"] == "out_of_range"
    bad = j(weather.handle({"location": "Toronto", "date": "saturday"}))
    assert bad["error"]["code"] == "invalid"


def test_weather_caches_per_point(offline):
    weather.handle({"location": "Toronto"})
    weather.handle({"location": "Toronto", "days": 3})
    assert offline["met"] == 1


def test_weather_unknown_place(offline):
    out = j(weather.handle({"location": "Atlantisville"}))
    assert out["ok"] is False and out["error"]["code"] == "invalid"


@pytest.mark.parametrize("sym,icon", [("lightrain_day", "rain"), ("heavyrainshowers_night", "showers"), ("clearsky_day", "clear"),
                                      ("fair_night", "partly"), ("lightssleetshowersandthunder_day", "thunder"), ("fog", "fog"),
                                      ("heavysnow", "snow"), ("cloudy", "cloudy")])
def test_met_symbols(sym, icon):
    assert weather.met_icon(sym)[0] == icon


def test_wmo_codes_and_feels_like():
    assert weather.wmo_icon(0)[0] == "clear" and weather.wmo_icon(95)[0] == "thunder" and weather.wmo_icon(63)[0] == "rain"
    assert weather.feels_like(-5, 80, 8) < -10          # wind chill
    assert weather.feels_like(32, 70, 1) > 36           # heat index
    assert weather.tz_city("America/Argentina/Buenos_Aires") == "Buenos Aires" and weather.tz_city("UTC") is None


# --------------------------------------------------------------------------------------------------------------- maps
def test_maps_schema_extends_shopping():
    acts = maps.SCHEMA["parameters"]["properties"]["action"]["enum"]
    assert set(shopping.MAPS_SCHEMA["parameters"]["properties"]["action"]["enum"]) <= set(acts) and "directions" in acts
    assert "directions" not in shopping.MAPS_SCHEMA["parameters"]["properties"]["action"]["enum"]  # shopping's copy untouched


def test_directions_steps_line_and_card(offline):
    out = j(maps.handle({"action": "directions", "origin": "Union Station, Toronto", "destination": "CN Tower, Toronto", "mode": "driving"}))
    assert out["ok"] and out["steps"] and out["steps"][0]["text"].startswith("Head")
    assert out["steps"][-1]["text"].startswith("Arrive")
    c = out["card"]
    assert c["kind"] == "map" and c["view"] == "route" and [m["role"] for m in c["markers"]] == ["origin", "destination"]
    assert 2 <= len(c["line"]) <= maps.MAX_LINE_POINTS and c["summary"]["duration_min"] == out["duration_min"]
    s, w, n, e = c["bbox"]
    assert s <= n and w <= e
    assert "steps=true" in offline["osrm"][-1]


def test_route_has_line_but_no_steps(offline):
    out = j(maps.handle({"action": "route", "origin": "Union Station, Toronto", "destination": "CN Tower, Toronto"}))
    assert "steps" not in out and out["card"]["line"] and "steps=true" not in offline["osrm"][-1]


def test_route_to_another_city_is_not_dropped_by_the_near_filter(offline):
    out = j(maps.handle({"action": "route", "origin": "Toronto", "destination": "Ottawa"}))
    assert out["ok"], out
    # the near search was tried first, then the plain one
    assert [n is not None for q, n in offline["geocode"] if q == "Ottawa"] == [True, False]


def test_here_without_a_place_asks_for_location(offline):
    for p in ({"action": "route", "origin": "here", "destination": "CN Tower, Toronto"},
              {"action": "nearby", "kind": "pharmacy"}, {"action": "directions", "origin": "", "destination": "x"}):
        out = j(maps.handle(p))
        assert out["needs_location"] and out["card"]["kind"] == "location_ask"
    assert not offline["osrm"]


def test_router_down_gives_straight_line_with_card(offline, monkeypatch):
    def down(url, *, data=None, nominatim=False):
        raise shopping.urllib.error.URLError("down")
    monkeypatch.setattr(shopping, "_get_json", down)
    out = j(maps.handle({"action": "route", "origin": "Union Station, Toronto", "destination": "CN Tower, Toronto"}))
    assert out["ok"] and out["estimated"] and "straight_line_km" in out["card"]["summary"] and "line" not in out["card"]


def test_geocode_gets_a_places_card(offline):
    out = j(maps.handle({"action": "geocode", "query": "CN Tower, Toronto"}))
    assert out["card"]["view"] == "places" and out["card"]["markers"][0]["label"] == "CN Tower"


def test_simplify_keeps_ends_and_caps():
    pts = [[43 + i * 1e-4, -79 + ((i % 7) - 3) * 1e-4] for i in range(1000)]
    s = maps.simplify(pts, 50)
    assert len(s) <= 50 and s[0] == [round(pts[0][0], 5), round(pts[0][1], 5)] and s[-1] == [round(pts[-1][0], 5), round(pts[-1][1], 5)]


def test_register_replaces_shopping_maps_in_the_same_toolset():
    reg = []

    class Ctx:
        def register_tool(self, **kw):
            reg.append(kw)
    shopping.register(Ctx())
    maps.register(Ctx())
    weather.register(Ctx())
    names = [r["name"] for r in reg]
    assert names.count("maps") == 2 and reg[names.index("maps", names.index("maps") + 1)]["handler"] is maps.handle
    assert {r["toolset"] for r in reg if r["name"] in ("maps", "weather")} == {"hermes_cloud"}


# ----------------------------------------------------------------------------------------- real zones, not solar time
@pytest.mark.parametrize("lat,lon,cc,zone", [
    (40.4168, -3.7038, "ES", "Europe/Madrid"),   # solar time said UTC+0; real is +1/+2
    (19.0760, 72.8777, "IN", "Asia/Kolkata"),    # +5:30, not +5
    (28.1, -15.4, "ES", "Atlantic/Canary"),
    (39.74, -104.99, "US", "America/Denver"),
    (-31.95, 115.86, "AU", "Australia/Perth"),
    (48.85, 2.35, None, "Europe/Paris"),
])
def test_tz_at_uses_the_country_zone(lat, lon, cc, zone):
    assert weather.tz_at(lat, lon, cc) == zone


def test_weather_named_place_uses_its_zone_not_solar_time(offline):
    out = json.loads(weather.handle({"location": "Toronto"}))
    assert out["ok"] and out.get("timezone") == "America/Toronto" and "times" not in out


def test_weather_without_zone_table_falls_back_to_solar(offline, monkeypatch):
    monkeypatch.setattr(weather, "_zones", [])
    out = json.loads(weather.handle({"location": "Toronto"}))
    assert out["times"] == "local solar time (± 1 h)"


# --------------------------------------------------------------------------------- OSM calls go through control (geo.py)
def test_geo_split_maps_urls_to_services():
    from hermes_cloud.hermes_plugin import geo
    assert geo.split(f"{shopping.NOMINATIM}/search?q=x&format=jsonv2") == ("nominatim", "search", "q=x&format=jsonv2")
    assert geo.split(f"{shopping.OSRM['walking']}/1,2;3,4?steps=true") == ("osrm-walking", "1,2;3,4", "steps=true")
    assert geo.split(shopping.OVERPASS) == ("overpass", "", "")
    assert geo.split("https://example.com/x") is None


def test_geo_routes_through_the_agent_socket_and_falls_back(monkeypatch, tmp_path):
    from hermes_cloud.hermes_plugin import client, geo
    sock = tmp_path / "agent.sock"; sock.write_text("")  # noqa: E702
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(sock))
    monkeypatch.delenv("VIXI_GEO_DIRECT", raising=False)
    monkeypatch.setattr(geo, "_missing", [False])
    sent, direct = [], []

    def call(method, path, body=None, timeout=30.0):
        sent.append((method, path, body))
        return 200, {"data": [{"lat": "1", "lon": "2"}], "cached": False}
    monkeypatch.setattr(client, "call", call)
    d = lambda url, data=None, nominatim=False: direct.append(url) or ["direct"]  # noqa: E731
    out = geo.fetch(f"{shopping.NOMINATIM}/search?q=toronto", None, d, True)
    assert out == [{"lat": "1", "lon": "2"}] and not direct
    assert sent[0][:2] == ("POST", "/geo/fetch") and sent[0][2]["service"] == "nominatim" and sent[0][2]["path"] == "search"
    geo.fetch(shopping.OVERPASS, b"data=x", d, False)
    assert sent[-1][2]["data"] == "data=x"
    assert geo.fetch("https://example.com/other", None, d, False) == ["direct"]  # unknown host: direct as before

    monkeypatch.setattr(client, "call", lambda *a, **k: (404, {"error": {"code": "not_found"}}))
    assert geo.fetch(f"{shopping.NOMINATIM}/search?q=a", None, d, True) == ["direct"]  # older control
    assert geo._missing[0] is True

    monkeypatch.setattr(geo, "_missing", [False])
    monkeypatch.setattr(client, "call", lambda *a, **k: (503, {"error": {"code": "busy", "message": "busy"}}))
    import urllib.error
    with pytest.raises(urllib.error.URLError):
        geo.fetch(f"{shopping.NOMINATIM}/search?q=b", None, d, True)


def test_geo_direct_without_socket(monkeypatch, tmp_path):
    from hermes_cloud.hermes_plugin import geo
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(tmp_path / "none.sock"))
    assert geo.via_control() is False


def test_maps_and_weather_register_independently(monkeypatch):
    """A maps import failure must not drop weather (separate try blocks in __init__)."""
    import inspect
    from hermes_cloud import hermes_plugin
    src = inspect.getsource(hermes_plugin)
    assert "from . import maps; maps.register(ctx)" in src and "from . import weather; weather.register(ctx)" in src
    assert "from . import maps, weather" not in src


# ------------------------------------------------------------------------------- shared device positions stay one-time
def test_memory_write_with_device_coordinates_is_blocked():
    from hermes_cloud.hermes_plugin import location_guard as g
    blocked = g.pre_tool_call("memory", args={"action": "add", "target": "user", "content": "User is at 43.653, -79.383"})
    assert blocked and blocked["action"] == "block"
    assert g.pre_tool_call("memory", args={"action": "add", "content": "User lives in Toronto"}) is None
    assert g.pre_tool_call("memory", args={"action": "remove", "old_text": "43.653, -79.383"}) is None  # removing is fine
    assert g.pre_tool_call("memory", args={"action": "add", "content": "Has 3, 4 kids"}) is None
    assert g.pre_tool_call("weather", args={"location": "43.653,-79.383"}) is None


def test_steps_carry_message_keys_for_the_card_only(offline):
    out = json.loads(maps.handle({"action": "directions", "origin": "Union Station, Toronto", "destination": "CN Tower, Toronto", "mode": "walking"}))
    assert out["ok"] and all("m" not in s for s in out["steps"])  # the model reads English text, no extra tokens
    card = out["card"]["steps"]
    assert card[0]["m"] == {"k": "departOn", "road": "Bay Street", "dir": "s"}
    assert card[-1]["m"] == {"k": "arriveRight"}
    assert {"k": "turnOnto", "road": "York Street", "turn": "right"} in [s["m"] for s in card]
