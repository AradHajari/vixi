"""maps.py additions (dec02): transit legs from Transitous, Google + Apple links on every card, open-now for nearby
places, and the words people use for kinds of places. Offline: the map services are faked."""
import json
from datetime import datetime, timedelta

import pytest

from hermes_cloud.hermes_plugin import maps
from hermes_cloud.hermes_plugin import shopping as sh


def encode(points, precision=7):
    out, plat, plon, f = [], 0, 0, 10 ** precision
    for lat, lon in points:
        for v in (round(lat * f) - plat, round(lon * f) - plon):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plon = round(lat * f), round(lon * f)
    return "".join(out)


A, B, C, D = (43.6452, -79.3806), (43.6455, -79.3810), (43.7249, -79.4477), (43.7253, -79.4524)
TRANSIT = {"itineraries": [{
    "duration": 2760, "startTime": "2026-12-02T18:09:00Z", "endTime": "2026-12-02T18:55:00Z", "transfers": 0,
    "legs": [
        {"mode": "WALK", "duration": 300, "distance": 340.2, "from": {"name": "START", "tz": "America/Toronto"},
         "to": {"name": "UNION STATION"}, "startTime": "2026-12-02T18:09:00Z", "endTime": "2026-12-02T18:14:00Z",
         "legGeometry": {"points": encode([A, B]), "precision": 7}},
        {"mode": "SUBWAY", "duration": 1680, "from": {"name": "UNION STATION", "tz": "America/Toronto"},
         "to": {"name": "Yorkdale Station"}, "startTime": "2026-12-02T18:14:00Z", "endTime": "2026-12-02T18:42:00Z",
         "routeShortName": "1", "routeLongName": "Line 1 (Yonge-University)", "headsign": "Vaughan Metropolitan Centre",
         "agencyName": "TTC", "routeColor": "d5c82b", "routeTextColor": "000000", "intermediateStops": [{}] * 12,
         "legGeometry": {"points": encode([B, C]), "precision": 7}},
        {"mode": "WALK", "duration": 780, "distance": 868, "from": {"name": "Yorkdale Station"}, "to": {"name": "END"},
         "startTime": "2026-12-02T18:42:00Z", "endTime": "2026-12-02T18:55:00Z",
         "legGeometry": {"points": encode([C, D]), "precision": 7}}]}]}


@pytest.fixture
def fake_geo(monkeypatch):
    seen = []

    def get_json(url, *, data=None, nominatim=False):
        seen.append(url + (sh.urllib.parse.unquote_plus(data.decode()) if data else ""))
        if url.startswith(maps.TRANSIT_URL):
            return TRANSIT
        if data is not None:   # Overpass
            return {"elements": [
                {"lat": 43.6460, "lon": -79.3800, "tags": {"name": "Early Bird", "amenity": "cafe", "opening_hours": "Mo-Fr 07:00-15:00; Sa-Su off"}},
                {"lat": 43.6470, "lon": -79.3810, "tags": {"name": "Night Owl", "amenity": "cafe", "opening_hours": "Mo-Su 18:00-02:00"}},
                {"lat": 43.6480, "lon": -79.3820, "tags": {"name": "No Hours Cafe", "amenity": "cafe"}}]}
        raise AssertionError(url)
    monkeypatch.setattr(sh, "_get_json", get_json)
    monkeypatch.setattr(maps, "_local_now", lambda: datetime(2026, 12, 2, 10, 30))   # a Wednesday morning
    return seen


def test_decode_polyline_round_trip():
    assert maps.decode_polyline(encode([A, C])) == [list(A), list(C)]
    assert maps.decode_polyline(encode([A], 5), 5) == [list(A)]


def test_transit_route_gives_legs_times_and_both_links(fake_geo):
    out = json.loads(maps.handle({"action": "route", "origin": "43.6452,-79.3806", "destination": "43.7253,-79.4524", "mode": "transit"}))
    assert out["ok"] and out["duration_min"] == 46 and (out["depart"], out["arrive"]) == ("13:09", "13:55")
    assert out["legs"][1].startswith("13:14 Subway 1 toward Vaughan Metropolitan Centre from Union Station to Yorkdale Station")
    c = out["card"]
    assert c["mode"] == "transit" and c["source"] == "Transitous" and len(c["line"]) >= 4
    sub = c["legs"][1]
    assert (sub["route"], sub["color"], sub["text_color"], sub["stops"], sub["depart"]) == ("1", "#d5c82b", "#000000", 13, "13:14")
    assert c["legs"][0] == {"mode": "walk", "duration_min": 5, "from": "", "to": "Union Station", "depart": "13:09",
                            "arrive": "13:14", "distance_m": 340}
    assert "travelmode=transit" in c["link"] and c["apple_link"].startswith("https://maps.apple.com/?saddr=") and "dirflg=r" in c["apple_link"]


def test_transit_without_a_router_answer_falls_back_to_the_link(fake_geo, monkeypatch):
    monkeypatch.setattr(maps, "transit_route", lambda o, d: None)
    out = json.loads(maps.handle({"action": "route", "origin": "43.6452,-79.3806", "destination": "43.7253,-79.4524", "mode": "transit"}))
    assert out["ok"] and "straight_line_km" in out and "travelmode=transit" in out["link"] and out["card"]["apple_link"]


def test_coffee_shops_near_a_shared_location_open_now(fake_geo):
    out = json.loads(maps.handle({"action": "nearby", "origin": "43.6452,-79.3806", "kind": "coffee shops", "device": True}))
    assert out["ok"] and any('["amenity"="cafe"]' in u for u in fake_geo)
    by = {p["name"]: p for p in out["places"]}
    assert by["Early Bird"]["open_now"] is True and by["Early Bird"]["hours_today"] == "07:00–15:00"
    assert by["Night Owl"]["open_now"] is False and "open_now" not in by["No Hours Cafe"]
    assert all(p["apple_link"].startswith("https://maps.apple.com/?ll=") for p in out["places"])
    c = out["card"]
    assert c["view"] == "places" and "google.com/maps/search/coffee" in c["link"] and "maps.apple.com" in c["apple_link"]


@pytest.mark.parametrize("spec,when,expect", [
    ("24/7", (3, 3), (True, "24/7")),
    ("Mo-Fr 08:00-18:00; Sa 10:00-16:00", (2, 9), (True, "08:00–18:00")),     # Wednesday 09:00
    ("Mo-Fr 08:00-18:00; Sa 10:00-16:00", (6, 12), (False, "closed today")),  # Sunday
    ("Mo-Su 18:00-02:00", (3, 1), (True, "18:00–02:00")),                    # Thursday 01:00, open since Wednesday night
    ("Mo-Fr 08:00-12:00,13:00-17:00", (0, 12, 30), (False, "08:00–12:00, 13:00–17:00")),
    ("Mo-Fr 09:00-17:00; PH off", (0, 10), (None, None)),                       # holidays: not guessed
    ("sunrise-sunset", (0, 10), (None, None)),
])
def test_open_now(spec, when, expect):
    day, hour, minute = (*when, 0)[:3]
    now = datetime(2026, 11, 30, hour, minute) + timedelta(days=day)   # 2026-11-30 is a Monday
    assert now.weekday() == day
    assert maps.open_now(spec, now) == expect


@pytest.mark.parametrize("words,key", [("coffee shops", "cafe"), ("Cafes", "cafe"), ("pharmacies", "pharmacy"),
                                       ("gas station", "gas"), ("restaurants near me", "restaurant"), ("EV charger", "ev_charging"),
                                       ("pizza", "pizza")])
def test_kind_words(words, key):
    assert sh.kind_key(words) == key


def test_apple_links():
    o, d = {"lat": 1.5, "lon": 2.5}, {"lat": 3.5, "lon": 4.5}
    assert maps.apple_link(o, d, "walking") == "https://maps.apple.com/?saddr=1.5%2C2.5&daddr=3.5%2C4.5&dirflg=w"
    assert maps.apple_link(o, name="Café X") == "https://maps.apple.com/?ll=1.5%2C2.5&q=Caf%C3%A9+X"


def test_geocode_retries_looser_spellings_only_when_nothing_matched(monkeypatch):
    asked = []

    def get_json(url, *, data=None, nominatim=False):
        q = sh.urllib.parse.parse_qs(sh.urllib.parse.urlsplit(url).query)["q"][0]
        asked.append(q)
        return [{"lat": "45.5041", "lon": "-73.5873", "name": "Belvédère Kondiaronk", "display_name": "Belvédère Kondiaronk"}] \
            if q == "Kondiaronk, Montreal" else []
    monkeypatch.setattr(sh, "_get_json", get_json)
    assert sh.geocode("Mount Royal Lookout (Kondiaronk), Montreal")[0]["name"] == "Belvédère Kondiaronk"
    assert asked == ["Mount Royal Lookout (Kondiaronk), Montreal", "Kondiaronk, Montreal"]
    assert sh._variants("175 Rue Sainte-Catherine O, Montréal, QC H2X 1Z8") == ["175 Rue Sainte-Catherine Ouest, Montréal"]
    assert sh._variants("Yorkdale Mall, Toronto") == []
