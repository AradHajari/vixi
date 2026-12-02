"""shopping.py: shop_rank scoring and flags, the deals tracker, maps with a fake map service."""
from __future__ import annotations

import json
import time

import pytest

from hermes_cloud.hermes_plugin import shopping


def j(s: str) -> dict:
    return json.loads(s)


# ------------------------------------------------------------------------------------------------ shop_rank
OPTS = [
    {"title": "AirPods Pro 2", "source": "amazon", "price": 299.99, "shipping": 0, "delivery_days": 1, "rating": 4.7, "reviews": 52000, "returns": True},
    {"title": "AirPods Pro 2", "source": "walmart", "price": 289.00, "shipping": 0, "delivery_days": 4, "rating": 4.5, "reviews": 900},
    {"title": "AirPods Pro 2", "source": "bestbuy", "price": 329.99, "delivery_days": 0, "pickup": True, "rating": 4.6, "reviews": 4000, "returns": True},
    {"title": "AirPods Pro 2 sealed", "source": "facebook marketplace", "price": 120, "distance_km": 18, "condition": "new",
     "reviews": 0, "notes": "need a deposit by e-transfer first, I'm out of town"},
]


def test_rank_balanced_prefers_cheap_fast_reliable_and_flags_the_scam():
    out = j(shopping.handle_rank({"options": OPTS}))
    assert out["ok"]
    ranked = out["ranked"]
    assert [r["rank"] for r in ranked] == [1, 2, 3, 4]
    assert ranked[0]["source"] in ("amazon", "walmart")
    scam = next(r for r in ranked if r["source"] == "facebook marketplace")
    assert scam["rank"] == 4
    assert any("deposit" in f for f in scam["flags"]) and any("half" in f for f in scam["flags"])
    assert any("no ratings" in f for f in scam["flags"])
    assert out["summary"]["lowest_total"] == 120


def test_rank_fastest_preset_and_budget_and_need_by():
    out = j(shopping.handle_rank({"options": OPTS[:3], "preset": "fastest"}))
    assert out["ranked"][0]["source"] == "bestbuy"
    out = j(shopping.handle_rank({"options": OPTS[:3], "budget": 300, "priorities": {"price": 5, "speed": 0}}))
    best = next(r for r in out["ranked"] if r["source"] == "bestbuy")
    assert any("over budget" in f for f in best["flags"])
    need = time.strftime("%Y-%m-%d", time.localtime(time.time() + 2 * 86400))
    out = j(shopping.handle_rank({"options": OPTS[:3], "need_by": need}))
    walmart = next(r for r in out["ranked"] if r["source"] == "walmart")
    assert any("after the date" in f for f in walmart["flags"])


def test_rank_totals_include_fees_and_is_deterministic():
    opts = [{"source": "ubereats", "price": 20, "delivery_fee": 3.99, "service_fee": 2.5, "tip": 3, "eta_minutes": 35},
            {"source": "doordash", "price": 21, "delivery_fee": 0, "service_fee": 2, "tip": 3, "eta_minutes": 45}]
    a = j(shopping.handle_rank({"options": opts}))
    b = j(shopping.handle_rank({"options": opts}))
    assert a["ranked"] == b["ranked"]
    totals = {r["source"]: r["total"] for r in a["ranked"]}
    assert totals == {"ubereats": 29.49, "doordash": 26.0}
    assert {r["arrives"] for r in a["ranked"]} == {"35 min", "45 min"}


def test_rank_needs_prices():
    assert j(shopping.handle_rank({"options": [{"title": "x"}]}))["error"]["code"] == "invalid"
    assert j(shopping.handle_rank({}))["error"]["code"] == "invalid"


# ------------------------------------------------------------------------------------------------ deals
def test_deals_lifecycle(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    a = j(shopping.handle_deals({"action": "add", "kind": "buy", "item": "MacBook Air M2", "platform": "facebook_marketplace",
                                 "counterpart": "Sam", "price_asked": 900, "price_target": 750, "group": "mba"}))
    assert a["ok"] and a["deal"]["status"] == "prospect"
    did = a["deal"]["id"]
    u = j(shopping.handle_deals({"action": "update", "id": did, "status": "proof_requested", "note": "Asked for a video of it booting",
                                 "offer": {"by": "us", "amount": 720}}))
    assert u["deal"]["last_offer"]["amount"] == 720 and u["deal"]["last"].startswith("Asked")
    u = j(shopping.handle_deals({"action": "update", "id": did, "proof": {"kind": "video", "ref": "/tmp/v.mp4", "verdict": "boots, battery 91%"}}))
    assert u["deal"]["status"] == "proof_received"
    j(shopping.handle_deals({"action": "update", "id": did, "status": "agreed", "price_agreed": 780, "meetup": "Sat 2pm, police station lobby"}))
    j(shopping.handle_deals({"action": "add", "kind": "buy", "item": "MacBook Air M2", "counterpart": "Lee", "group": "mba", "status": "messaged"}))
    s = j(shopping.handle_deals({"action": "summary", "group": "mba"}))
    assert [d["counterpart"] for d in s["final_deals"]] == ["Sam"] and [d["counterpart"] for d in s["still_open"]] == ["Lee"]
    # persisted
    assert (tmp_path / ".hermes-cloud" / "deals.json").exists()
    assert j(shopping.handle_deals({"action": "get", "id": did}))["deal"]["price_agreed"] == 780
    assert j(shopping.handle_deals({"action": "remove", "id": did}))["removed"]
    assert j(shopping.handle_deals({"action": "get", "id": did}))["error"]["code"] == "not_found"
    assert j(shopping.handle_deals({"action": "update", "id": "x", "status": "nope"}))["ok"] is False


def test_deals_sell_starts_listed(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    a = j(shopping.handle_deals({"action": "add", "kind": "sell", "item": "Dell XPS 13", "price_asked": 700, "price_floor": 600}))
    assert a["deal"]["status"] == "listed"


# ------------------------------------------------------------------------------------------------ maps
@pytest.fixture
def fake_map(monkeypatch):
    calls = []
    places = {"home": ("43.6426", "-79.3871"), "airport": ("43.6777", "-79.6248"), "far": ("43.70", "-79.40")}

    def get_json(url, *, data=None, nominatim=False):
        calls.append(url)
        if "nominatim" in url:
            for k, (lat, lon) in places.items():
                if f"q={k}" in url:
                    return [{"lat": lat, "lon": lon, "display_name": f"{k} addr", "name": k, "address": {"city": "Toronto"}}]
            return []
        if "/table/" in url:
            return {"durations": [[0, 1890, 900]], "distances": [[0, 33029, 7568]]}
        if "/route/" in url:
            return {"code": "Ok", "routes": [{"distance": 33029.4, "duration": 1892.8}]}
        raise AssertionError(url)

    monkeypatch.setattr(shopping, "_get_json", get_json)
    return calls


def test_maps_route_geocode_distances(fake_map):
    r = j(shopping.handle_maps({"action": "route", "origin": "home", "destination": "airport"}))
    assert r["ok"] and r["distance_km"] == 33.0 and r["duration_min"] == 32 and "google.com/maps/dir" in r["link"]
    g = j(shopping.handle_maps({"action": "geocode", "query": "home"}))
    assert g["places"][0]["lat"] == 43.6426
    d = j(shopping.handle_maps({"action": "distances", "origin": "home", "destinations": ["airport", "far", "nowhere"]}))
    assert [x["query"] for x in d["results"]] == ["far", "airport"] and d["not_found"] == ["nowhere"]
    assert j(shopping.handle_maps({"action": "geocode", "query": "nowhere"}))["error"]["code"] == "not_found"


def test_maps_latlon_needs_no_lookup_and_transit_gives_link(fake_map):
    r = j(shopping.handle_maps({"action": "route", "origin": "43.6426,-79.3871", "destination": "43.6777,-79.6248", "mode": "transit"}))
    assert r["ok"] and "travelmode=transit" in r["link"] and r["straight_line_km"] > 15
    assert not any("nominatim" in c for c in fake_map)


def test_maps_router_down_falls_back_to_straight_line(monkeypatch):
    def boom(url, **_):
        raise TimeoutError("down")
    monkeypatch.setattr(shopping, "_get_json", boom)
    r = j(shopping.handle_maps({"action": "route", "origin": "43.6426,-79.3871", "destination": "43.6777,-79.6248"}))
    assert r["ok"] and r["estimated"] and r["straight_line_km"] > 15


def test_tools_are_registered():
    names = []

    class Ctx:
        def register_tool(self, name, toolset, schema, handler):
            names.append(name)
            assert schema["name"] == name and callable(handler)

    shopping.register(Ctx())
    assert names == ["maps", "shop_rank", "deals", "shop_check", "marketplace_search"]


def test_store_accounts_route_to_the_browser_and_shopping_leaves():
    from hermes_cloud.hermes_plugin import connectors, prompt
    rows = [{"id": "amazon", "name": "Amazon", "kind": "site_account", "state": "connected", "account": "a@b.c", "configured": True},
            {"id": "ubereats", "name": "Uber Eats", "kind": "site_account", "state": "connected", "configured": True},
            {"id": "facebook_marketplace", "name": "Facebook Marketplace", "kind": "site_account", "state": "connected", "configured": True},
            {"id": "notion", "name": "Notion", "kind": "oauth", "state": "connected", "configured": True}]
    out = connectors.listing(fetch=lambda: rows, fetch_browsers=lambda: [])
    by = {r["id"]: r for r in out["connected"]}
    assert "connected_api" not in by["amazon"]["tool"].replace("never connected_api", "")
    assert by["amazon"]["setup_guide"] == "shopping/find-best"
    assert by["ubereats"]["setup_guide"] == "shopping/delivery"
    assert by["facebook_marketplace"]["setup_guide"] == "shopping/marketplace-buy"
    assert by["notion"]["tool"].startswith("connected_api")
    line = prompt._line(rows[0])
    assert "connected_api" not in line and "browser" in line and "shopping/find-best" in line


def test_geocode_canadian_postcodes_and_far_namesakes(monkeypatch):
    """Montreal 3D-printer test (2026-11-09): 'H2T' geocoded to Illinois; full postcodes need countrycodes=ca."""
    from hermes_cloud.hermes_plugin import shopping as s
    seen = []

    def fake(url, **kw):
        seen.append(url)
        if "Illinois" in url or "Springfield" in url:
            return [{"lat": "39.78", "lon": "-89.65", "display_name": "Springfield, Illinois"},
                    {"lat": "45.52", "lon": "-73.59", "display_name": "Springfield Park, Montreal"}]
        return [{"lat": "45.5257", "lon": "-73.5977", "display_name": "H2T 1S6, Le Plateau-Mont-Royal, Montreal"}]
    monkeypatch.setattr(s, "_get_json", fake)
    with pytest.raises(s.ArgError, match="neighbourhood"):
        s.geocode("H2T")
    assert s.geocode("h2t 1s6")[0]["lat"] == 45.5257 and "countrycodes=ca" in seen[-1]
    near = s.geocode("Springfield", near=(45.5244, -73.5817))  # Mont-Royal metro
    assert [p["address"] for p in near] == ["Springfield Park, Montreal"]


# ------------------------------------------------------------------------------------------------ deal finder (F1)
def test_rank_price_history_turns_into_a_deal_verdict_and_counts():
    opts = [
        {"title": "MX Keys S combo", "source": "amazon", "price": 139.99, "typical_price": 179.99, "low_price": 139.99,
         "rating": 4.6, "reviews": 3000, "return_days": 30, "delivery_days": 2},
        {"title": "MX Keys S combo", "source": "bestbuy", "price": 139.99, "typical_price": 139.99, "was_price": 199.99,
         "rating": 4.6, "reviews": 3000, "return_days": 15, "delivery_days": 2},
    ]
    out = j(shopping.handle_rank({"options": opts}))
    a, b = out["ranked"]
    assert a["source"] == "amazon"   # same price, but a real deal and a longer return window
    assert a["deal"].startswith("lowest recorded price") and a["returns"] == "30-day returns"
    assert "normal price" in b["deal"] and any("inflated" in f for f in b["flags"])
    assert "breakdown" in a and "deal" in a["breakdown"]
    assert "amazon" in out["summary"]["why_pick"] and "30-day returns" in out["summary"]["why_pick"]


def test_rank_without_history_is_unchanged_and_final_sale_hurts():
    base = j(shopping.handle_rank({"options": OPTS}))
    assert all("deal" not in r["breakdown"] for r in base["ranked"])
    opts = [{"source": "ebay", "price": 50, "rating": 4.8, "reviews": 500, "return_days": 0},
            {"source": "ebay", "price": 50, "rating": 4.8, "reviews": 500, "return_days": 30}]
    out = j(shopping.handle_rank({"options": opts}))
    assert out["ranked"][0]["index"] == 1 and out["ranked"][1]["returns"] == "final sale"


PAGE_OK = ('<html><head><title>Logitech MX Keys S Combo | Best Buy Canada</title>'
           '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"MX Keys S",'
           '"offers":{"@type":"Offer","price":"139.99","priceCurrency":"CAD","availability":"https://schema.org/InStock"}}</script>'
           '</head><body><h1>MX Keys S</h1><span>$139.99</span></body></html>')


def _fake(pages):
    def fetch(url, timeout=10):
        st, body = pages.get(url, (0, "URLError: no route"))
        return st, url, "text/html", body
    return fetch


def test_shop_check_statuses_kinds_and_prices():
    from hermes_cloud.hermes_plugin import shop_verify as sv
    pages = {
        "https://www.bestbuy.ca/en-ca/product/logitech-mx-keys-s/17141580": (200, PAGE_OK),
        "https://www.kijiji.ca/v-keyboard/ville-de-montreal/mx-keys/1700000001": (200, "<title>Kijiji</title><p>This ad is no longer available.</p>"),
        "https://www.amazon.ca/dp/B0C5XX": (503, "<title>Sorry! Something went wrong</title> Enter the characters you see below captcha"),
        "https://www.canadacomputers.com/en/search?s=mx+keys": (200, "<title>Search</title><div>MX Keys S 129,99 $</div>" + "x" * 4000),
        "https://www.walmart.ca/en/ip/mx-keys/6000201": (404, ""),
    }
    f = _fake(pages)
    r = sv.check("https://www.bestbuy.ca/en-ca/product/logitech-mx-keys-s/17141580", 139.99, fetcher=f)
    assert r["status"] == "ok" and r["kind"] == "product" and r["price_on_page"] is True and r["availability"] == "InStock"
    assert sv.check("https://www.bestbuy.ca/en-ca/product/logitech-mx-keys-s/17141580", 99.99, fetcher=f)["price_on_page"] is False
    assert sv.check("https://www.kijiji.ca/v-keyboard/ville-de-montreal/mx-keys/1700000001", 80, fetcher=f)["status"] == "not_found"
    assert sv.check("https://www.amazon.ca/dp/B0C5XX", fetcher=f)["status"] == "blocked"
    s = sv.check("https://www.canadacomputers.com/en/search?s=mx+keys", 129.99, fetcher=f)
    assert s["kind"] == "search" and s["price_on_page"] is True          # fr-CA "129,99 $"
    assert sv.check("https://www.walmart.ca/en/ip/mx-keys/6000201", fetcher=f)["status"] == "not_found"
    fb = sv.check("https://www.facebook.com/marketplace/item/123456789/", 60, fetcher=f)
    assert fb["status"] == "user_browser" and fb["kind"] == "listing"     # never fetched from the cloud
    assert sv.check("bestbuy.ca/x", fetcher=f)["status"] == "invalid"
    assert sv.check("https://nowhere.example/p/1", fetcher=f)["status"] == "error"


def test_shop_check_tool_counts_and_hint(monkeypatch):
    from hermes_cloud.hermes_plugin import shop_verify as sv
    monkeypatch.setattr(sv, "fetch", _fake({"https://www.bestbuy.ca/en-ca/product/x/1234567": (200, PAGE_OK)}))
    out = j(shopping.handle_check({"items": [{"url": "https://www.bestbuy.ca/en-ca/product/x/1234567", "price": 149.99},
                                             {"url": "https://www.facebook.com/marketplace/item/1/"}]}))
    assert out["ok"] and out["counts"] == {"ok": 1, "user_browser": 1}
    assert "Price not found on 1 page" in out["hint"]
    assert not j(shopping.handle_check({}))["ok"]


def test_price_variants_and_numbers():
    from hermes_cloud.hermes_plugin import shop_verify as sv
    assert {"1,299.99", "1299.99", "1299,99"} <= set(sv.price_variants(1299.99))
    assert "1,299" in sv.price_variants(1299.0)
    assert sv._num("1 299,99 $") == 1299.99 and sv._num("$1,299.99") == 1299.99 and sv._num("CA$49") == 49.0


def test_rank_checks_option_links(monkeypatch):
    from hermes_cloud.hermes_plugin import shop_verify as sv
    monkeypatch.setattr(sv, "fetch", _fake({
        "https://www.canadacomputers.com/en/product/mk270/1234567": (200, PAGE_OK),
        "https://www.kijiji.ca/v-keyboard/ville-de-montreal/combo/1700000009": (200, "<p>This ad is no longer available.</p>"),
    }))
    opts = [{"title": "combo", "source": "kijiji", "price": 20, "condition": "good", "url": "https://www.kijiji.ca/v-keyboard/ville-de-montreal/combo/1700000009"},
            {"title": "MX Keys S", "source": "canadacomputers", "price": 129.99, "rating": 4.6, "reviews": 900,
             "url": "https://www.canadacomputers.com/en/product/mk270/1234567"},
            {"title": "combo", "source": "amazon", "price": 99.99, "rating": 4.6, "reviews": 900}]
    out = j(shopping.handle_rank({"options": opts}))
    by = {r["source"]: r for r in out["ranked"]}
    assert by["kijiji"]["link"] == "not_found" and any("dead" in f for f in by["kijiji"]["flags"])
    assert by["canadacomputers"]["link"] == "ok" and any("shows 139.99, not 129.99" in f for f in by["canadacomputers"]["flags"])
    assert "link" not in by["amazon"]
    monkeypatch.setenv("VIXI_SHOP_RANK_CHECK", "0")
    out = j(shopping.handle_rank({"options": opts}))
    assert all("link" not in r for r in out["ranked"])


def test_price_match_needs_a_currency_mark():
    """A bare number elsewhere on the page (a review count, a model number) is not the price (verifier repro P7)."""
    from hermes_cloud.hermes_plugin import shop_verify as sv
    page = sv.parse_page("<title>Mouse</title><p>Price $199.99 - 129 reviews - model 129-B</p>"
                         '<script>window.s={"rating":{"value":129},"amount":129}</script>')
    assert sv.price_matches(129, page)[0] is False
    assert sv.price_matches(199.99, page)[0] is True
    split = sv.parse_page("<p><span>$</span><span>129</span><span>.99</span></p>")
    assert sv.price_matches(129.99, split)[0] is True
    assert sv.price_matches(129.99, sv.parse_page("<p>129,99 $</p>"))[0] is True
    assert sv.price_matches(54.99, sv.parse_page('<script>{"currentPrice":{"value":54.99}}</script>'))[0] is True


def test_robots_and_content_signal_are_honoured():
    from hermes_cloud.hermes_plugin import shop_verify as sv
    sv._robots.clear()
    robots = {
        "https://shop.example/robots.txt": (200, "User-agent: *\nDisallow: /search\nDisallow: /*?q=\nAllow: /search/ok$\n"),
        "https://ai.example/robots.txt": (200, "User-agent: *\nContent-Signal: search=yes, ai-input=no\nAllow: /\n"),
        "https://mine.example/robots.txt": (200, "User-agent: *\nAllow: /\n\nUser-agent: VixiAI\nDisallow: /p/\n"),
        "https://down.example/robots.txt": (503, ""),
        "https://shop.example/p/1": (200, "<p>$10.00</p>"),
        "https://shop.example/search/ok": (200, "<p>$10.00</p>"),
    }
    f = _fake(robots)
    assert sv.check("https://shop.example/p/1", 10, fetcher=f)["price_on_page"] is True
    r = sv.check("https://shop.example/search?x=1", fetcher=f)
    assert r["status"] == "blocked" and r["robots"] is True
    assert sv.check("https://shop.example/p/1?q=mouse", fetcher=f)["robots"] is True
    assert sv.check("https://shop.example/search/ok", fetcher=f)["status"] == "ok"            # longer Allow wins
    assert sv.check("https://ai.example/p/1", fetcher=f)["robots"] is True                    # ai-input=no
    assert sv.check("https://mine.example/p/1", fetcher=f)["robots"] is True                  # our own group wins over *
    assert sv.check("https://down.example/p/1", fetcher=f)["robots"] is True                  # 5xx: assume disallowed
    assert "Mozilla" not in sv.UA and "VixiAI" in sv.UA                                       # no browser disguise
    sv._robots.clear()


def test_facebook_never_fetched_from_the_cloud():
    """d09/t09 caught browser_exec and web_extract on facebook.com/marketplace: the hook blocks every cloud fetch of it."""
    fb = "https://www.facebook.com/marketplace/montreal/search?query=mixer"
    for tool, args in (("browser_exec", {"code": f'new_tab("{fb}")'}), ("web_extract", {"urls": ["https://kijiji.ca/b-x", fb]}),
                       ("terminal", {"command": "curl -s https://m.facebook.com/marketplace/item/1/"}),
                       ("browser_navigate", {"url": "fb.com/marketplace"})):
        out = shopping.pre_tool_call(tool, args)
        assert out and out["action"] == "block" and "user_browser_open" in out["message"], tool
    assert shopping.pre_tool_call("user_browser_open", {"url": fb}) is None            # the user's own browser: allowed
    assert shopping.pre_tool_call("web_search", {"query": "facebook marketplace mixer laval"}) is None
    assert shopping.pre_tool_call("web_extract", {"urls": ["https://www.kijiji.ca/v-mixer/laval/1700000001"]}) is None
    assert shopping.pre_tool_call("web_extract", {"urls": ["https://notfacebook.com.example.org/x"]}) is None


def test_facebook_guard_is_registered():
    from hermes_cloud import hermes_plugin as hp
    hooks = []
    class Ctx:
        def register_hook(self, name, fn, *a, **k):
            hooks.append((name, getattr(fn, "__module__", ""), getattr(fn, "__name__", "")))
        def __getattr__(self, _):
            return lambda *a, **k: None
    try:
        hp.register(Ctx())
    except Exception:  # noqa: BLE001 - other registrations may need a real context; ours runs early
        pass
    assert ("pre_tool_call", "hermes_cloud.hermes_plugin.shopping", "pre_tool_call") in hooks
