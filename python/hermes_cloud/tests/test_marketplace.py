"""marketplace.py: the listing extractors on synthetic pages shaped like each site (tests/fixtures/marketplace, written by
hand, no real user data) and the marketplace_search tool with the user's browser and the public sites faked."""
import json
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import marketplace as m
from hermes_cloud.hermes_plugin import shopping as sh

FX = Path(__file__).parent / "fixtures" / "marketplace"


def page(name: str) -> str:
    return (FX / f"{name}.html").read_text()


def test_facebook_search_cards_from_obfuscated_markup():
    rows = {r["id"]: r for r in m.parse_facebook(page("facebook_search"))}
    assert len(rows) == 9
    a = rows["1000000000000001"]
    assert (a["title"], a["price"], a["currency"], a["was_price"], a["location"]) == (
        "iPhone 15 128GB Unlocked - Black", 450.0, "CAD", 520.0, "Toronto, ON")
    assert a["url"] == "https://www.facebook.com/marketplace/item/1000000000000001/"
    assert a["image"].endswith("/1000000000000001.jpg")
    assert rows["1000000000000003"]["condition"] == "for_parts"
    assert rows["1000000000000005"]["status"] == "pending" and rows["1000000000000008"]["status"] == "sold"


def test_facebook_listing_page_details():
    d = m.parse_facebook_item(page("facebook_item"), "https://www.facebook.com/marketplace/item/1000000000000001/?ref=search")
    assert d["title"] == "iPhone 15 128GB Unlocked - Black" and d["price"] == 450.0
    assert d["posted"] == "3 days ago" and d["location"] == "Toronto, ON"
    assert d["condition"] == "like_new" and d["seller"] == "Jordan Example" and d["seller_joined"] == 2014
    assert "battery health 92%" in d["description"] and "Seller" not in d["description"]
    assert d["url"] == "https://www.facebook.com/marketplace/item/1000000000000001/"


def test_ebay_cards_seller_shipping_condition():
    rows = m.parse_ebay(page("ebay_search"), "https://www.ebay.ca")
    assert [r["id"] for r in rows] == ["296000000001", "296000000002", "296000000003"]   # the "Shop on eBay" ghost is skipped
    a = rows[0]
    assert (a["price"], a["currency"], a["shipping"], a["condition"], a["seller"], a["reviews"], a["rating"]) == (
        489.99, "CAD", 15.0, "used", "phonedepot_ca", 2431.0, 99.6)
    assert rows[1]["condition"] == "refurbished" and rows[1]["shipping"] == 0.0
    assert a["url"] == "https://www.ebay.ca/itm/296000000001"


def test_kijiji_next_data_and_craigslist_static_list():
    k = {r["id"]: r for r in m.parse_kijiji(page("kijiji_search"))}
    assert k["1746000002"]["price"] == 430.0 and k["1746000002"]["lat"] == 43.70 and k["1746000002"]["condition"] == "used"
    assert k["1746000003"]["was_price"] == 500.0 and k["1746000001"]["promoted"] is True
    c = m.parse_craigslist(page("craigslist_search"))
    assert [r["price"] for r in c] == [420.0, 500.0, 520.0]
    assert c[0]["location"] == "Etobicoke, ON" and c[0]["lat"] == 43.62 and c[0]["id"] == "7900000001"


@pytest.mark.parametrize("text,value,cur", [("CA$1,250", 1250.0, "CAD"), ("$450", 450.0, None), ("Free", 0.0, None),
                                            ("C $489.99", 489.99, "CAD"), ("US$12K", 12000.0, "USD"), ("1 299,99 $", 1299.99, None)])
def test_money(text, value, cur):
    assert m.money(text) == (value, cur)


@pytest.mark.parametrize("title,ok", [("iPhone 15 128GB", True), ("iphone15 128gb", True), ("iPhone 14 128GB", False),
                                      ("iPhone 15 case Otterbox", False), ("WANTED: iPhone 15", False),
                                      ("INSTANT CASH FOR IPHONE 15", False), ("Étui iPhone 15", False), ("Apple iPhone 11, iPhone 15, and iPhone SE boxes", False),
                                      ("Apple iPhone 15 Pro Max, iPhone 15 Pro, iPhone 15 Plus", False), ("iPhone 15 Pro 256", False)])
def test_relevance(title, ok):
    assert m.relevant(title, "used iphone 15") is ok


def test_variant_only_matters_with_a_model_number():
    assert m.relevant("iPhone 15 Pro 256GB", "iphone 15 pro") and m.relevant("MacBook Pro 14", "macbook")


def test_urls_per_site():
    tor = {"lat": 43.65, "lon": -79.38, "country_code": "CA"}
    assert m.facebook_url("iphone 15", tor, max_price=500, radius_km=40) == \
        "https://www.facebook.com/marketplace/toronto/search/?query=iphone+15&exact=false&maxPrice=500&radius=40"
    assert m.facebook_url("iphone 15", {"lat": 10.0, "lon": 10.0}).startswith("https://www.facebook.com/marketplace/search/?")
    assert m.kijiji_url("iPhone 15", tor) == "https://www.kijiji.ca/b-gta-greater-toronto-area/iphone-15/k0l1700272"
    assert m.craigslist_url("iphone 15", tor, max_price=500) == "https://toronto.craigslist.org/search/sss?query=iphone+15&max_price=500"
    assert m.craigslist_url("x", {"lat": 64.8, "lon": -147.7}) is None
    assert m.ebay_url("iphone 15", "CA", max_price=500).startswith("https://www.ebay.ca/sch/i.html?_nkw=iphone+15")


@pytest.fixture
def fake_world(monkeypatch):
    """The user's browser serves the Facebook / eBay fixtures; Kijiji and Craigslist answer from theirs; places are fixed."""
    calls = {"browser": [], "public": []}
    places = {"Toronto, ON": (43.65, -79.38), "Mississauga, ON": (43.59, -79.64), "Brampton, ON": (43.73, -79.76),
              "Vaughan, ON": (43.84, -79.50), "Oakville, ON": (43.45, -79.68), "Hamilton, ON": (43.26, -79.87)}

    def point(spec, near=None):
        if str(spec).startswith("M5V"):
            return {"address": "M5V 3L9, Toronto, Ontario, Canada", "lat": 43.6426, "lon": -79.3871, "country_code": "CA"}
        raise sh.ArgError("nowhere")

    def geocode(q, near=None, **_):
        return [{"lat": places[q][0], "lon": places[q][1], "address": q}] if q in places else []

    def in_browser(url, kw, ready):
        calls["browser"].append(url)
        if "facebook.com/marketplace/item/" in url:
            return {"ok": True, "html": page("facebook_item")}
        if "facebook.com" in url:
            return {"ok": True, "html": page("facebook_search")}
        return {"ok": True, "html": page("ebay_search")}

    def public(url):
        calls["public"].append(url)
        return {"ok": True, "html": page("kijiji_search" if "kijiji" in url else "craigslist_search"), "url": url}

    monkeypatch.setattr(sh, "_point", point)
    monkeypatch.setattr(sh, "geocode", geocode)
    monkeypatch.setattr(m, "read_in_user_browser", in_browser)
    monkeypatch.setattr(m, "read_public", public)
    return calls


def test_search_all_sources_filters_ranks_and_cards(fake_world):
    out = json.loads(m.handle({"query": "iphone 15", "near": "M5V 3L9", "max_price": 500, "new_price": 1029,
                               "new_source": "Apple"}))
    assert out["ok"], out
    assert [s["status"] for s in out["sources"]] == ["ok", "ok", "ok", "ok"]
    titles = [x["title"] for x in out["listings"]]
    # accessories, wanted ads, sold / pending, other models, over budget and far away (Ottawa) are gone
    for gone in ("iPhone 15 case Otterbox", "WANTED: iPhone 15 any condition", "iPhone 15 128 GB green", "iPhone 14 128GB",
                 "iPhone 15 Plus 256GB", "iPhone 15 256GB pink like new", "iPhone 15 128gb"):
        assert gone not in titles
    assert out["dropped"]["not_matching"] >= 4 and out["dropped"]["sold"] == 2 and out["dropped"]["far"] == 1
    by = {x["title"]: x for x in out["listings"]}
    deposit = by["iPhone 15 brand new sealed, must pay deposit via e-transfer first"]
    assert any("deposit" in f for f in deposit["flags"]) and any("half" in f for f in deposit["flags"])
    assert any("for parts" in f for f in by["iPhone 15 icloud locked for parts"]["flags"])
    assert out["listings"][0]["title"] not in ("iPhone 15 brand new sealed, must pay deposit via e-transfer first",
                                               "iPhone 15 icloud locked for parts")
    fb = by["Apple iPhone 15 128gb blue, battery 91%"]
    assert fb["distance_km"] == pytest.approx(21.4, abs=1) and fb["distance_approx"] is True and fb["vs_new_pct"] == 63
    assert by["iPhone 15 128GB unlocked"]["source"] in ("kijiji", "craigslist")
    assert out["market"]["median"] and out["market"]["new_price"] == 1029 and out["market"]["currency"] == "CAD"
    card = out["card"]
    assert card["kind"] == "listings" and len(card["listings"]) <= 8 and "image" not in card["listings"][0]
    assert {s["id"] for s in card["sources"]} == {"facebook", "kijiji", "craigslist", "ebay"}
    assert "why_pick" in out
    assert all("facebook.com" not in u for u in fake_world["public"])   # never fetched from the cloud


def test_nearest_past_the_radius_when_too_few_inside(fake_world):
    out = json.loads(m.handle({"query": "iphone 15", "near": "M5V 3L9", "max_price": 500, "radius_km": 7, "sources": ["kijiji"]}))
    assert [x["title"] for x in out["listings"]][:1] == ["iPhone 15 128GB unlocked"]
    far = [x for x in out["listings"] if any("past the 7 km radius" in f for f in x.get("flags", []))]
    assert far and far[0]["title"] == "Iphone 15 - mint, with box"


def test_details_reads_top_facebook_listing_pages(fake_world):
    out = json.loads(m.handle({"query": "iphone 15", "near": "M5V 3L9", "max_price": 500, "sources": ["facebook"], "details": 2}))
    assert len([u for u in fake_world["browser"] if "/marketplace/item/" in u]) == 2
    assert any(x.get("seller") == "Jordan Example" for x in out["listings"])


def test_no_browser_says_so_with_connect_card_and_keeps_public_results(fake_world, monkeypatch):
    def offline(url, kw, ready):
        return {"ok": False, "error": {"code": "no_browser", "message": "no browser"}, "connect": {"id": "chrome", "need": "connect"}}
    monkeypatch.setattr(m, "read_in_user_browser", offline)
    out = json.loads(m.handle({"query": "iphone 15", "near": "M5V 3L9", "max_price": 500}))
    st = {s["id"]: s["status"] for s in out["sources"]}
    assert st == {"facebook": "no_browser", "kijiji": "ok", "craigslist": "ok", "ebay": "no_browser"}
    assert out["connect"]["id"] == "chrome" and "not connected" in out["hint"]
    assert out["listings"] and all(x["source"] in ("kijiji", "craigslist") for x in out["listings"])


def test_without_a_place_asks_for_location(fake_world):
    out = json.loads(m.handle({"query": "iphone 15"}))
    assert out["needs_location"] is True and out["card"]["kind"] == "location_ask"
    only_fb = json.loads(m.handle({"query": "iphone 15", "sources": ["facebook"]}))   # Facebook uses the user's own Marketplace place
    assert only_fb["ok"] and only_fb["listings"]


def test_facebook_signed_out(fake_world, monkeypatch):
    monkeypatch.setattr(m, "read_in_user_browser", lambda url, kw, ready: {"ok": True, "html": "<div role=main>Log in to Facebook to continue</div>"})
    out = json.loads(m.handle({"query": "iphone 15", "sources": ["facebook"]}))
    assert out["sources"][0]["status"] == "login_required" and "sign in" in out["hint"]


def test_reads_go_through_the_browser_handlers(monkeypatch):
    """open -> wait -> dom of the main region, paged; through browser.handler so its guards and cards apply."""
    from hermes_cloud.hermes_plugin import browser
    seen = []

    def handler(name):
        def h(params, **kw):
            seen.append((name, params))
            if name == "user_browser_open":
                return json.dumps({"ok": True, "result": {"tab": "7"}})
            if name == "user_browser_dom":
                off = params.get("offset", 0)
                return json.dumps({"ok": True, "result": {"html": "A" if off == 0 else "B", "truncated": off == 0,
                                                          "next_offset": 5, "url": "u", "title": "t"}})
            return json.dumps({"ok": True})
        return h
    monkeypatch.setattr(browser, "handler", handler)
    r = m.read_in_user_browser("https://www.facebook.com/marketplace/search/?query=x", {"session_id": "s"}, "a")
    assert r["ok"] and r["html"] == "AB" and r["tab"] == "7"
    assert [n for n, _ in seen] == ["user_browser_open", "user_browser_wait", "user_browser_dom", "user_browser_dom"]
    assert seen[2][1]["selector"] == '[role="main"]'


def test_marketplace_search_is_registered_with_shopping():
    tools = {}

    class Ctx:
        def register_tool(self, name, toolset, schema, handler):
            tools[name] = (toolset, schema)
    sh.register(Ctx())
    assert tools["marketplace_search"][0] == sh.TOOLSET and tools["marketplace_search"][1]["name"] == "marketplace_search"
