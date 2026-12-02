"""Used listings near the user (docs/SHOPPING.md "Marketplace search"): the ``marketplace_search`` tool.

One call searches Facebook Marketplace, Kijiji, Craigslist and eBay, turns every result page into the same listing shape
(title, price, location, distance, condition, seller, posted, url, image) with deterministic extractors, drops
accessories, "wanted" ads and other noise, compares each price with the local market and the new retail price, and ranks
them with ``shopping.rank`` (scam and over-budget flags included). The answer carries a ``listings`` card for the chat.

Where each page is read:

* Facebook Marketplace and eBay: only in the user's own signed-in browser (the Vixi extension, through browser.py's
  handlers so the purchase guard, tab bookkeeping and Connect / Reconnect cards all apply). One search page per site per
  call, read once like a person would: no scrolling loops, no bulk scraping. Facebook's terms forbid automated access from
  servers and eBay's robots.txt refuses bots on search, so neither is fetched from the cloud.
* Kijiji and Craigslist: their public search page, one GET each from the cloud (shop_verify.fetch: robots.txt honoured).

Reading only: this tool never clicks, types or messages anyone. Stdlib only.
"""
from __future__ import annotations

import html as htmllib
import json
import re
import time
import urllib.parse
from html.parser import HTMLParser
from statistics import median
from typing import Any

from . import shopping as sh

SOURCES = ("facebook", "kijiji", "craigslist", "ebay")
BROWSER_SOURCES = ("facebook", "ebay")
PLATFORM = {"facebook": "facebook_marketplace", "kijiji": "kijiji", "craigslist": "craigslist", "ebay": "ebay"}
MAX_PAGE_CHARS = 200_000
MAX_PAGES = 3
MAX_GEOCODE = 6

# Kijiji location ids (checked 2026-12-02: each page title names the place); the greater areas for the big cities.
KIJIJI = (
    ("gta-greater-toronto-area", 1700272, 43.70, -79.42), ("greater-montreal", 80002, 45.50, -73.57),
    ("greater-vancouver-area", 80003, 49.25, -123.10), ("ottawa", 1700185, 45.42, -75.70), ("calgary", 1700199, 51.05, -114.07),
    ("edmonton", 1700203, 53.55, -113.49), ("winnipeg", 1700192, 49.90, -97.14), ("ville-de-quebec", 1700124, 46.81, -71.21),
    ("hamilton", 80014, 43.26, -79.87), ("mississauga-peel-region", 1700276, 43.59, -79.64),
    ("kitchener-waterloo", 1700212, 43.45, -80.49), ("london", 1700214, 42.98, -81.25), ("city-of-halifax", 1700321, 44.65, -63.57),
    ("victoria-bc", 1700173, 48.43, -123.37),
)
CRAIGSLIST = (
    ("toronto", 43.65, -79.38), ("montreal", 45.50, -73.57), ("vancouver", 49.28, -123.12), ("ottawa", 45.42, -75.70),
    ("calgary", 51.05, -114.07), ("edmonton", 53.55, -113.49), ("winnipeg", 49.90, -97.14), ("quebec", 46.81, -71.21),
    ("hamilton", 43.26, -79.87), ("kitchener", 43.45, -80.49), ("londonon", 42.98, -81.25), ("halifax", 44.65, -63.57),
    ("victoria", 48.43, -123.37), ("newyork", 40.71, -74.00), ("losangeles", 34.05, -118.24), ("chicago", 41.88, -87.63),
    ("sfbay", 37.77, -122.42), ("seattle", 47.61, -122.33), ("boston", 42.36, -71.06), ("washingtondc", 38.90, -77.04),
    ("philadelphia", 39.95, -75.17), ("houston", 29.76, -95.37), ("dallas", 32.78, -96.80), ("austin", 30.27, -97.74),
    ("atlanta", 33.75, -84.39), ("miami", 25.76, -80.19), ("denver", 39.74, -104.99), ("phoenix", 33.45, -112.07),
    ("portland", 45.52, -122.68), ("sandiego", 32.72, -117.16), ("minneapolis", 44.98, -93.27), ("detroit", 42.33, -83.05),
    ("lasvegas", 36.17, -115.14), ("orlando", 28.54, -81.38), ("tampa", 27.95, -82.46), ("stlouis", 38.63, -90.20),
    ("pittsburgh", 40.44, -80.00), ("sacramento", 38.58, -121.49), ("saltlakecity", 40.76, -111.89), ("nashville", 36.16, -86.78),
    ("charlotte", 35.23, -80.84), ("raleigh", 35.78, -78.64), ("kansascity", 39.10, -94.58), ("columbus", 39.96, -83.00),
    ("cleveland", 41.50, -81.69), ("baltimore", 39.29, -76.61), ("sanantonio", 29.42, -98.49), ("neworleans", 29.95, -90.07),
)
# Facebook's city pages; anywhere else the search uses the location set in the user's own Marketplace.
FACEBOOK = (
    ("toronto", 43.65, -79.38), ("montreal", 45.50, -73.57), ("vancouver", 49.28, -123.12), ("calgary", 51.05, -114.07),
    ("edmonton", 53.55, -113.49), ("ottawa", 45.42, -75.70), ("winnipeg", 49.90, -97.14), ("nyc", 40.71, -74.00),
    ("la", 34.05, -118.24), ("chicago", 41.88, -87.63), ("sanfrancisco", 37.77, -122.42), ("seattle", 47.61, -122.33),
    ("boston", 42.36, -71.06), ("houston", 29.76, -95.37), ("dallas", 32.78, -96.80), ("austin", 30.27, -97.74),
    ("atlanta", 33.75, -84.39), ("miami", 25.76, -80.19), ("denver", 39.74, -104.99), ("phoenix", 33.45, -112.07),
    ("philly", 39.95, -75.17), ("sandiego", 32.72, -117.16), ("portland", 45.52, -122.68),
)
NEAR_SITE_KM = 120.0

STOP = {"a", "an", "the", "used", "for", "near", "me", "on", "in", "under", "below", "cheap", "best", "deal", "find", "buy",
        "second", "hand", "secondhand", "with", "and", "or", "of", "to", "my", "facebook", "marketplace", "kijiji",
        "craigslist", "ebay", "good", "condition", "usd", "cad"}
ACCESSORY = re.compile(r"\b(boxes|case|cases|cover|covers|protector|protectors|charger|chargers|cable|cables|box only|empty box|boîte|"
                       r"etui|étui|étuis|coque|skin|skins|holder|mount|stand|adapter|lens|cage|strap|sleeve|wallet|dock|"
                       r"station d'accueil|screen guard|tempered glass|magsafe case|stylus|replacement (?:screen|battery|parts?))\b", re.I)
VARIANT = re.compile(r"\b(pro|plus|max|mini|ultra|lite|fe|xl|slim|digital edition)\b", re.I)
WANTED = re.compile(r"\b(wanted|wtb|iso|looking for|we buy|i buy|buying|cash for|achète|achat|recherche|on achète)\b", re.I)
PARTS = re.compile(r"\b(for parts|parts only|broken|cracked|not working|icloud lock(?:ed)?|activation lock(?:ed)?|blacklist(?:ed)?|"
                   r"bad esn|as[- ]is|pour pi[eè]ces|bris[ée])\b", re.I)
PRICE_LINE = re.compile(r"^(?:(?:[A-Z]{1,3}\s?)?[$€£¥₹]|C\s\$)\s?\d[\d,.\s]*(?:\s?[KkMm])?(?:\s*(?:to|-|–)\s*(?:(?:[A-Z]{1,3}\s?)?[$€£¥])?\s?\d[\d,.]*)?$|"
                        r"^\d[\d\s,.]*\s?(?:\$|€|£|CAD|USD)$|^(?:free|gratuit|gratis)$", re.I)
CITY_LINE = re.compile(r"^[^\d,$][^,$]{1,40},\s?[A-Z]{2}$")
MILEAGE = re.compile(r"^\d[\d,.]*\s?[Kk]?\s?(?:km|miles|mi)$")
BADGES = re.compile(r"^(?:sold|pending|just listed|price dropped|new listing|sponsored|nouveauté|vendu|en attente|"
                    r"shop on ebay|free returns|best offer|or best offer|buy it now|\d+ bids?|top rated plus|"
                    r"\d+ watchers?|brand new|pre-owned|open box|refurbished|parts only|new \(other\)|"
                    r"\d+% off|was:.*|opens in a new window or tab)$", re.I)


# ------------------------------------------------------------------------------------------------------------ tiny DOM
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
SKIP_TEXT = {"script", "style", "noscript", "template", "svg"}


class Node:
    __slots__ = ("tag", "attrs", "kids", "parent")

    def __init__(self, tag: str, attrs: dict[str, str], parent: "Node | None"):
        self.tag, self.attrs, self.kids, self.parent = tag, attrs, [], parent

    def walk(self):
        stack = [self]
        while stack:
            n = stack.pop()
            yield n
            stack.extend(reversed([k for k in n.kids if isinstance(k, Node)]))

    def lines(self) -> list[str]:
        """Visible text pieces in document order (one per text node), struck-through ones marked with a leading '~'."""
        out: list[str] = []

        def rec(n: Node, struck: bool) -> None:
            if n.tag in SKIP_TEXT or n.attrs.get("aria-hidden") == "true" and n.tag != "span":
                return
            s = struck or n.tag in ("s", "del", "strike") or "line-through" in n.attrs.get("style", "")
            for k in n.kids:
                if isinstance(k, Node):
                    rec(k, s)
                else:
                    t = " ".join(k.split())
                    if t:
                        out.append(("~" if s else "") + t)
        rec(self, False)
        return out


class _Builder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = Node("#root", {}, None)
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        n = Node(tag, {k: (v or "") for k, v in attrs}, self.cur)
        self.cur.kids.append(n)
        if tag not in VOID:
            self.cur = n

    def handle_startendtag(self, tag, attrs):
        self.cur.kids.append(Node(tag, {k: (v or "") for k, v in attrs}, self.cur))

    def handle_endtag(self, tag):
        n = self.cur
        while n is not None and n.tag != tag:
            n = n.parent
        if n is not None and n.parent is not None:
            self.cur = n.parent

    def handle_data(self, data):
        if data.strip():
            self.cur.kids.append(data)


def parse_html(text: str) -> Node:
    b = _Builder()
    try:
        b.feed(text or "")
        b.close()
    except Exception:  # noqa: BLE001 - whatever parsed so far is still useful
        pass
    return b.root


def cards(root: Node, item_re: re.Pattern[str]) -> list[dict[str, Any]]:
    """One entry per item linked from the page: the link climbs to the largest element that holds no other item (the
    result card), whose text lines and first image describe it. Works on any markup, obfuscated class names included."""
    ids: dict[int, set[str]] = {}

    def item_ids(n: Node) -> set[str]:
        k = id(n)
        if k not in ids:
            s: set[str] = set()
            if n.tag == "a":
                m = item_re.search(n.attrs.get("href", ""))
                if m:
                    s.add(m.group(1))
            for c in n.kids:
                if isinstance(c, Node):
                    s |= item_ids(c)
            ids[k] = s
        return ids[k]

    item_ids(root)
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for n in root.walk():
        if n.tag != "a":
            continue
        m = item_re.search(n.attrs.get("href", ""))
        if not m or m.group(1) in seen:
            continue
        iid = m.group(1)
        box = n
        while box.parent is not None and item_ids(box.parent) == {iid}:
            box = box.parent
        seen.add(iid)
        img = next((x for x in box.walk() if x.tag == "img" and (x.attrs.get("src") or x.attrs.get("data-src"))), None)
        out.append({"id": iid, "href": n.attrs.get("href", ""), "lines": box.lines(),
                    "image": (img.attrs.get("src") or img.attrs.get("data-src")) if img else None,
                    "alt": img.attrs.get("alt") if img else None})
    return out


# ------------------------------------------------------------------------------------------------------------ helpers
def money(s: Any) -> tuple[float | None, str | None]:
    """'CA$1,250' -> (1250.0, 'CAD'); 'Free' -> (0.0, None); '$450.00 to $500.00' -> the low end."""
    t = str(s or "").strip().lstrip("~")
    if re.fullmatch(r"(?i)free|gratuit|gratis", t):
        return 0.0, None
    cur = None
    if re.search(r"\bCA\s?\$|C\s\$|\bCAD\b", t):
        cur = "CAD"
    elif re.search(r"\bUS\s?\$|\bUSD\b", t):
        cur = "USD"
    elif "€" in t:
        cur = "EUR"
    elif "£" in t:
        cur = "GBP"
    m = re.search(r"\d[\d,.\s]*(?:\s?[KkMm](?![a-z]))?", t)
    if not m:
        return None, cur
    raw = m.group(0).strip()
    mult = 1000 if raw[-1:] in "Kk" else 1_000_000 if raw[-1:] in "Mm" else 1
    from . import shop_verify  # noqa: PLC0415 - its number reader knows 1 299,99 (fr-CA)
    v = shop_verify._num(re.sub(r"[KkMm]$", "", raw).replace(" ", ""))
    return (round(v * mult, 2) if v is not None else None), cur


def condition_of(text: str) -> str | None:
    t = (text or "").lower()
    if PARTS.search(t):
        return "for_parts"
    for pat, c in ((r"used\s*[-–]\s*like new|like[- ]new|comme neuf|mint", "like_new"), (r"used\s*[-–]\s*good", "good"),
                   (r"used\s*[-–]\s*fair", "fair"), (r"open[- ]box", "open_box"), (r"refurb|reconditionn|renewed", "refurbished"),
                   (r"brand new|new in box|\bsealed\b|\bneuf\b|\bnew\b(?! listing)", "new"), (r"pre-owned|\bused\b|usagé|usag", "used")):
        if re.search(pat, t):
            return c
    return None


def tokens(q: str) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9]+", (q or "").lower()) if w not in STOP]


def relevant(title: str, query: str) -> bool:
    t = (title or "").lower()
    flat = re.sub(r"[^a-z0-9]", "", t)
    words = tokens(query)
    if any(w not in t and w not in flat for w in words):
        return False
    qa = query.lower()
    if ACCESSORY.search(t) and not ACCESSORY.search(qa):
        return False
    if re.search(r"\d", qa):   # a model number: "iPhone 15" is not an "iPhone 15 Pro Max" (live audit 2026-12-02)
        extra = set(VARIANT.findall(t)) - set(VARIANT.findall(qa))
        if extra:
            return False
    return not WANTED.search(t)


def _city_line(lines: list[str]) -> str | None:
    return next((x for x in lines if CITY_LINE.match(x.lstrip("~"))), None)


# ------------------------------------------------------------------------------------------------------------ Facebook
FB_ITEM = re.compile(r"/marketplace/item/(\d+)")
FB_GONE = re.compile(r"this (?:page|content) isn'?t available|the link you followed may be broken|ce contenu n'est pas disponible", re.I)
FB_LOGIN = re.compile(r"log in to (?:facebook|continue)|you must log in|see more on facebook|connectez-vous|log into facebook", re.I)


def parse_facebook(page: str, base: str = "https://www.facebook.com") -> list[dict[str, Any]]:
    """A Marketplace search / category page (or its main region) -> listings. Card text: price, an optional struck-through
    old price, the title, 'City, ST', optionally mileage; badges such as 'Sold' or 'Pending'."""
    out = []
    for c in cards(parse_html(page), FB_ITEM):
        lines = [x for x in c["lines"] if x.strip("~ ")]
        prices = [x for x in lines if PRICE_LINE.match(x.lstrip("~"))]
        status = next((x.lower() for x in lines if x.lower() in ("sold", "pending", "vendu", "en attente")), None)
        loc = _city_line(lines)
        rest = [x for x in lines if x not in prices and x != loc and not MILEAGE.match(x) and not BADGES.match(x.lstrip("~"))]
        title = max(rest, key=len) if rest else None
        alt = c.get("alt") or ""
        if not title and alt:
            title = re.sub(r"\s+in\s+[^,]+,\s?[A-Z]{2}$", "", alt)
        if not loc and alt:
            m = re.search(r"\bin\s+([^,]+,\s?[A-Z]{2})$", alt)
            loc = m.group(1) if m else None
        if not title:
            continue
        live = [p for p in prices if not p.startswith("~")]
        price, cur = money(live[0] if live else prices[0] if prices else None)
        was = money(prices[1])[0] if len(prices) > 1 else next((money(p)[0] for p in prices if p.startswith("~")), None)
        out.append({k: v for k, v in {
            "source": "facebook", "id": c["id"], "title": title.lstrip("~"), "price": price, "currency": cur,
            "was_price": was if was and price is not None and was > price else None, "location": loc,
            "mileage": next((x for x in lines if MILEAGE.match(x)), None), "status": status,
            "url": urllib.parse.urljoin(base, f"/marketplace/item/{c['id']}/"), "image": c.get("image"),
            "condition": condition_of(title),
        }.items() if v not in (None, "")})
    return out


def parse_facebook_item(page: str, url: str = "") -> dict[str, Any] | None:
    """One Marketplace listing page -> its details: title, price, 'Listed 3 days ago in City, ST', condition, description,
    seller name and 'Joined Facebook in 2016' (account age)."""
    root = parse_html(page)
    lines = root.lines()
    if not lines:
        return None
    h1 = next((n for n in root.walk() if n.tag in ("h1", "h2") and n.lines()), None)
    title = " ".join(h1.lines()) if h1 else None
    price_line = next((x for x in lines if PRICE_LINE.match(x.lstrip("~")) and not x.startswith("~")), None)
    price, cur = money(price_line)
    out: dict[str, Any] = {"source": "facebook", "title": title, "price": price, "currency": cur}
    m = FB_ITEM.search(url or "")
    if m:
        out.update(id=m.group(1), url=f"https://www.facebook.com/marketplace/item/{m.group(1)}/")
    for i, x in enumerate(lines):
        low = x.lower()
        lm = re.match(r"(?i)listed (.+?) ago(?: in (.+))?$", x)
        if lm and "posted" not in out:
            out["posted"] = lm.group(1) + " ago"
            if lm.group(2):
                out["location"] = lm.group(2).strip()
        if low == "condition" and i + 1 < len(lines):
            out["condition_text"] = lines[i + 1]
        if low in ("seller information", "seller details", "informations sur le vendeur") and i + 1 < len(lines):
            nxt = [y for y in lines[i + 1:i + 4] if y.lower() not in ("seller details", "see details")]
            if nxt:
                out["seller"] = nxt[0]
        jm = re.search(r"(?i)joined facebook in (\d{4})", x)
        if jm:
            out["seller_joined"] = int(jm.group(1))
            out["account_age_days"] = max(0, int((time.time() - time.mktime((int(jm.group(1)), 7, 1, 0, 0, 0, 0, 0, -1))) / 86400))
        if low in ("description", "seller's description", "seller’s description") and i + 1 < len(lines):
            desc = []
            for y in lines[i + 1:i + 8]:
                if y.lower() in ("seller information", "seller details", "informations sur le vendeur"):
                    break
                desc.append(y)
            out["description"] = " ".join(desc)[:600]
    out["condition"] = condition_of(out.get("condition_text") or "") or condition_of(title or "")
    if out.get("title") is None and price is None:
        return None
    return {k: v for k, v in out.items() if v not in (None, "")}


# ------------------------------------------------------------------------------------------------------------ eBay
EBAY_ITEM = re.compile(r"/itm/(?:[^/?#]+/)?(\d{9,})")
EBAY_COND = re.compile(r"^(brand new|new|pre-owned|used|open box|refurbished|certified - refurbished|excellent - refurbished|"
                       r"very good - refurbished|good - refurbished|parts only|for parts or not working|new \(other\))$", re.I)


def parse_ebay(page: str, base: str = "https://www.ebay.com") -> list[dict[str, Any]]:
    out = []
    for c in cards(parse_html(page), EBAY_ITEM):
        lines = [x.lstrip("~") for x in c["lines"]]
        lines = [x for x in lines if x.lower() not in ("new listing", "opens in a new window or tab", "shop on ebay", "sponsored")]
        prices = [x for x in lines if PRICE_LINE.match(x)]
        cond = next((x for x in lines if EBAY_COND.match(x)), None)
        ship = next((x for x in lines if re.search(r"(?i)shipping|delivery|livraison", x)), None)
        loc = next((re.sub(r"(?i)^(from|located in)\s+", "", x) for x in lines if re.match(r"(?i)^(from|located in)\s", x)), None)
        seller = next((x for x in lines if re.search(r"\(\d[\d,.]*\)\s*\d{2,3}(?:\.\d)?%", x)), None)
        rest = [x for x in lines if x not in prices and x != cond and x != ship and not BADGES.match(x) and "%" not in x
                and not re.match(r"(?i)^(from|located in)\s", x)]
        title = max(rest, key=len) if rest else None
        if not title or title.lower() == "shop on ebay":
            continue
        price, cur = money(prices[0] if prices else None)
        ship_cost = 0.0 if ship and re.search(r"(?i)free", ship) else money(ship)[0] if ship else None
        row: dict[str, Any] = {"source": "ebay", "id": c["id"], "title": title, "price": price, "currency": cur,
                               "shipping": ship_cost, "location": loc, "condition": condition_of(cond or title),
                               "url": urllib.parse.urljoin(base, f"/itm/{c['id']}"), "image": c.get("image")}
        if seller:
            sm = re.search(r"^(.*?)\s*\((\d[\d,.]*)\)\s*(\d{2,3}(?:\.\d)?)%", seller)
            if sm:
                row.update(seller=sm.group(1).strip() or None, reviews=sh._num(sm.group(2)), rating=float(sm.group(3)))
        out.append({k: v for k, v in row.items() if v not in (None, "")})
    return out


# ------------------------------------------------------------------------------------------------------------ Kijiji
def parse_kijiji(page: str) -> list[dict[str, Any]]:
    """Kijiji search page: the listings in __NEXT_DATA__ (Apollo state), else its JSON-LD ItemList."""
    out: list[dict[str, Any]] = []
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', page or "", re.S)
    if m:
        try:
            state = json.loads(m.group(1))["props"]["pageProps"].get("__APOLLO_STATE__") or {}
        except (ValueError, KeyError, TypeError):
            state = {}
        for k, v in state.items():
            if not (k.startswith("StandardListing:") or k.startswith("AutosListing:")) or not isinstance(v, dict):
                continue
            pr = v.get("price") or {}
            amount = pr.get("amount")
            loc = v.get("location") or {}
            co = loc.get("coordinates") or {}
            attrs = {a.get("canonicalName"): (a.get("canonicalValues") or [None])[0]
                     for a in ((v.get("attributes") or {}).get("all") or []) if isinstance(a, dict)}
            poster = v.get("posterInfo") or {}
            cond = {"new": "new", "used": "used", "usedlikenew": "like_new", "refurbished": "refurbished",
                    "damaged": "for_parts"}.get(str(attrs.get("condition") or "").lower().replace("-", ""))
            out.append({k2: v2 for k2, v2 in {
                "source": "kijiji", "id": str(v.get("id") or k.split(":")[1]), "title": v.get("title"),
                "price": round(amount / 100, 2) if isinstance(amount, (int, float)) else None, "currency": "CAD",
                "was_price": round(pr["originalAmount"] / 100, 2) if isinstance(pr.get("originalAmount"), (int, float)) else None,
                "location": loc.get("name"), "lat": co.get("latitude"), "lon": co.get("longitude"),
                "posted": (v.get("activationDate") or v.get("sortingDate") or "")[:10] or None, "url": v.get("url"),
                "image": (v.get("imageUrls") or [None])[0], "description": (v.get("description") or "")[:400] or None,
                "condition": cond or condition_of(v.get("title") or ""),
                "seller_kind": {"delr": "dealer", "ownr": "owner"}.get(str(attrs.get("forsaleby"))),
                "promoted": True if v.get("adSource") == "TOP_AD" else None, "verified": poster.get("verified") or None,
            }.items() if v2 not in (None, "")})
        if out:
            return out
    for item in _ld_items(page):
        off = item.get("offers") or {}
        url = item.get("url")
        mm = re.search(r"/(\d{6,})(?:[/?]|$)", url or "")
        out.append({k: v for k, v in {
            "source": "kijiji", "id": mm.group(1) if mm else None, "title": item.get("name"), "price": sh._num(off.get("price")),
            "currency": off.get("priceCurrency") or "CAD", "url": url, "image": item.get("image") if isinstance(item.get("image"), str) else None,
            "description": (item.get("description") or "")[:400] or None, "condition": condition_of(item.get("name") or ""),
        }.items() if v not in (None, "")})
    return out


def _ld_items(page: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for m in re.finditer(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', page or "", re.S):
        try:
            d = json.loads(m.group(1))
        except ValueError:
            continue
        for e in (d.get("itemListElement") or []) if isinstance(d, dict) else []:
            it = e.get("item") if isinstance(e, dict) else None
            if isinstance(it, dict):
                items.append(it)
    return items


# ------------------------------------------------------------------------------------------------------------ Craigslist
def parse_craigslist(page: str) -> list[dict[str, Any]]:
    """Craigslist's no-JS result list (title, link, price, area), with coordinates from its JSON-LD (matched by title)."""
    geo: dict[str, dict[str, Any]] = {}
    for it in _ld_items(page):
        at = ((it.get("offers") or {}).get("availableAtOrFrom") or {})
        g, a = at.get("geo") or {}, at.get("address") or {}
        if it.get("name"):
            geo.setdefault(htmllib.unescape(it["name"]).strip(), {
                "lat": g.get("latitude"), "lon": g.get("longitude"),
                "region": a.get("addressRegion"), "currency": (it.get("offers") or {}).get("priceCurrency"),
                "image": (it.get("image") or [None])[0] if isinstance(it.get("image"), list) else None})
    out = []
    root = parse_html(page)
    for li in root.walk():
        if li.tag != "li" or "cl-static-search-result" not in li.attrs.get("class", "").split():
            continue
        a = next((x for x in li.walk() if x.tag == "a" and x.attrs.get("href")), None)
        if a is None:
            continue
        field = {}
        for n in li.walk():
            cls = n.attrs.get("class", "")
            if cls in ("title", "price", "location"):
                field[cls] = " ".join(n.lines())
        title = field.get("title") or li.attrs.get("title")
        if not title:
            continue
        g = geo.get(title.strip(), {})
        price, cur = money(field.get("price"))
        mm = re.search(r"/([A-Za-z0-9]{10,})(?:\.html)?$", a.attrs["href"])
        out.append({k: v for k, v in {
            "source": "craigslist", "id": mm.group(1) if mm else None, "title": title, "price": price,
            "currency": cur or g.get("currency"), "location": ", ".join(x for x in (field.get("location"), g.get("region")) if x) or None,
            "lat": g.get("lat"), "lon": g.get("lon"), "url": a.attrs["href"], "image": g.get("image"),
            "condition": condition_of(title),
        }.items() if v not in (None, "")})
    return out


# ------------------------------------------------------------------------------------------------------------ URLs
def _nearest(table, lat: float, lon: float, idx: tuple[int, int]) -> tuple[Any, float]:
    best = min(table, key=lambda r: sh.haversine_km((lat, lon), (r[idx[0]], r[idx[1]])))
    return best, sh.haversine_km((lat, lon), (best[idx[0]], best[idx[1]]))


def _int(v: Any) -> int | None:
    n = sh._num(v)
    return int(n) if n is not None else None


def facebook_url(q: str, near: dict[str, Any] | None, *, max_price=None, min_price=None, radius_km=None, city: bool = True) -> str:
    slug = ""
    if near and city:
        row, km = _nearest(FACEBOOK, near["lat"], near["lon"], (1, 2))
        slug = row[0] if km <= 60 else ""
    qs = {"query": q, "exact": "false"}
    if _int(min_price):
        qs["minPrice"] = str(_int(min_price))
    if _int(max_price):
        qs["maxPrice"] = str(_int(max_price))
    if _int(radius_km):
        qs["radius"] = str(_int(radius_km))
    return f"https://www.facebook.com/marketplace/{slug + '/' if slug else ''}search/?{urllib.parse.urlencode(qs)}"


def ebay_url(q: str, country: str | None, *, max_price=None, min_price=None, used: bool = True) -> str:
    host = "www.ebay.ca" if country == "CA" else "www.ebay.com"
    qs: dict[str, str] = {"_nkw": q, "_sop": "15"}   # lowest price + shipping first
    if used:
        qs["LH_ItemCondition"] = "3000"
    if _int(max_price):
        qs["_udhi"] = str(_int(max_price))
    if _int(min_price):
        qs["_udlo"] = str(_int(min_price))
    return f"https://{host}/sch/i.html?{urllib.parse.urlencode(qs)}"


def kijiji_url(q: str, near: dict[str, Any]) -> str | None:
    row, km = _nearest(KIJIJI, near["lat"], near["lon"], (2, 3))
    slug = re.sub(r"[^a-z0-9]+", "-", q.lower()).strip("-")
    if km > NEAR_SITE_KM:   # robots.txt allows path-only search pages; the whole country, filtered by distance below
        return f"https://www.kijiji.ca/b-canada/{slug}/k0l0"
    return f"https://www.kijiji.ca/b-{row[0]}/{slug}/k0l{row[1]}"


def craigslist_url(q: str, near: dict[str, Any], *, max_price=None, min_price=None) -> str | None:
    row, km = _nearest(CRAIGSLIST, near["lat"], near["lon"], (1, 2))
    if km > NEAR_SITE_KM:
        return None
    qs = {"query": q}
    if _int(max_price):
        qs["max_price"] = str(_int(max_price))
    if _int(min_price):
        qs["min_price"] = str(_int(min_price))
    return f"https://{row[0]}.craigslist.org/search/sss?{urllib.parse.urlencode(qs)}"


# ------------------------------------------------------------------------------------------------------------ reading
def _res(raw: Any) -> dict[str, Any]:
    try:
        r = json.loads(raw) if isinstance(raw, str) else raw
    except ValueError:
        return {"ok": False, "error": {"code": "agent_error", "message": str(raw)[:200]}}
    return r if isinstance(r, dict) else {"ok": False, "error": {"code": "agent_error", "message": "no answer"}}


def _payload(r: dict[str, Any]) -> dict[str, Any]:
    v = r.get("result")
    return v if isinstance(v, dict) else r


def read_in_user_browser(url: str, kw: dict[str, Any], ready_selector: str) -> dict[str, Any]:
    """Open ``url`` in a background tab of the user's browser, wait for the results, read the main region's HTML.
    {ok, html, url, title} or the failed result (no_browser / browser_offline carry the Connect / Reconnect card)."""
    from . import browser  # noqa: PLC0415 - pulls in the browser stack; only when a browser source is asked for
    opened = _res(browser.handler("user_browser_open")({"url": url}, **kw))
    if not opened.get("ok"):
        return opened
    tab = _payload(opened).get("tab")
    browser.handler("user_browser_wait")({"tab": tab, "selector": ready_selector, "timeout_ms": 12000}, **kw)
    parts: list[str] = []
    meta: dict[str, Any] = {}
    offset = 0
    for _ in range(MAX_PAGES):
        r = _res(browser.handler("user_browser_dom")({"tab": tab, "selector": '[role="main"]', "mode": "outer_html",
                                                      "max_chars": MAX_PAGE_CHARS, "offset": offset}, **kw))
        if not r.get("ok") and offset == 0:   # no main region on this page: the whole document
            r = _res(browser.handler("user_browser_dom")({"tab": tab, "mode": "source", "max_chars": MAX_PAGE_CHARS}, **kw))
        if not r.get("ok"):
            if not parts:
                return r
            break
        p = _payload(r)
        parts.append(str(p.get("html") or ""))
        meta = {"url": p.get("url") or meta.get("url"), "title": p.get("title") or meta.get("title")}
        if not p.get("truncated") or not p.get("next_offset"):
            break
        offset = int(p["next_offset"])
    return {"ok": True, "html": "".join(parts), "tab": tab, **meta}


def read_public(url: str) -> dict[str, Any]:
    from . import shop_verify  # noqa: PLC0415
    allowed, why = shop_verify.robots_allowed(url)
    if not allowed:
        return {"ok": False, "status": "blocked", "message": why}
    try:
        status, final, _ctype, body = shop_verify.fetch(url)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "status": "error", "message": str(e)[:200]}
    if status in (401, 403, 429, 503) or shop_verify.BLOCK_TEXT.search((body or "")[:20000]) and status != 200:
        return {"ok": False, "status": "blocked", "message": f"the site refused an automated visit ({status})"}
    if status != 200:
        return {"ok": False, "status": "error", "message": f"HTTP {status}"}
    return {"ok": True, "html": body, "url": final}


def search_source(src: str, q: str, near: dict[str, Any] | None, p: dict[str, Any], kw: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """(source status, listings) for one site."""
    if src == "facebook":
        url = facebook_url(q, near, max_price=p.get("max_price"), min_price=p.get("min_price"), radius_km=p.get("radius_km"))
        r = read_in_user_browser(url, kw, 'a[href*="/marketplace/item/"]')
        if r.get("ok") and "/search/" in url and url.count("/") > 5 and FB_GONE.search(r.get("html", "")[:5000] + str(r.get("title"))):
            url = facebook_url(q, near, max_price=p.get("max_price"), min_price=p.get("min_price"), radius_km=p.get("radius_km"), city=False)
            r = read_in_user_browser(url, kw, 'a[href*="/marketplace/item/"]')
        if not r.get("ok"):
            return _browser_status(src, url, r), []
        rows = parse_facebook(r["html"])
        if not rows and FB_LOGIN.search(r["html"][:200000]):
            return {"id": src, "status": "login_required", "url": url,
                    "message": "Facebook is not signed in in the user's browser: they sign in once, then ask again."}, []
        return {"id": src, "status": "ok", "url": url, "read": len(rows)}, rows
    if src == "ebay":
        url = ebay_url(q, (near or {}).get("country_code"), max_price=p.get("max_price"), min_price=p.get("min_price"),
                       used=str(p.get("condition") or "used") != "new")
        r = read_in_user_browser(url, kw, 'a[href*="/itm/"]')
        if not r.get("ok"):
            return _browser_status(src, url, r), []
        rows = parse_ebay(r["html"], "https://" + urllib.parse.urlsplit(url).hostname)
        return {"id": src, "status": "ok", "url": url, "read": len(rows)}, rows
    if near is None:
        return {"id": src, "status": "skipped", "message": "needs the user's city or address"}, []
    if src == "kijiji":
        if (near.get("country_code") or "CA") != "CA":
            return {"id": src, "status": "skipped", "message": "Kijiji is Canada only"}, []
        url = kijiji_url(q, near)
        parse = parse_kijiji
    else:
        url = craigslist_url(q, near, max_price=p.get("max_price"), min_price=p.get("min_price"))
        if not url:
            return {"id": src, "status": "skipped", "message": "no Craigslist site near the user"}, []
        parse = parse_craigslist
    r = read_public(url)
    if not r.get("ok"):
        return {"id": src, "status": r.get("status") or "error", "url": url, "message": r.get("message")}, []
    rows = parse(r["html"])
    return {"id": src, "status": "ok", "url": url, "read": len(rows)}, rows


def _browser_status(src: str, url: str, r: dict[str, Any]) -> dict[str, Any]:
    err = r.get("error") if isinstance(r.get("error"), dict) else {}
    code = err.get("code") or "error"
    out = {"id": src, "status": code if code in ("no_browser", "browser_offline") else "error", "url": url,
           "message": str(err.get("message") or "")[:300]}
    if r.get("connect"):
        out["connect"] = r["connect"]
    return out


# ------------------------------------------------------------------------------------------------------------ the tool
def _place_of(listing: dict[str, Any], origin: dict[str, Any], cache: dict[str, Any], budget: list[int]) -> None:
    if listing.get("lat") is not None and listing.get("lon") is not None:
        listing["distance_km"] = round(sh.haversine_km((origin["lat"], origin["lon"]), (float(listing["lat"]), float(listing["lon"]))), 1)
        return
    loc = str(listing.get("location") or "").strip()
    if not loc or listing.get("source") == "ebay":
        return
    if loc not in cache:
        if budget[0] <= 0:
            return
        budget[0] -= 1
        try:
            found = sh.geocode(loc, near=(origin["lat"], origin["lon"]))
            cache[loc] = found[0] if found else None
        except Exception:  # noqa: BLE001 - a listing without a distance still ranks
            cache[loc] = None
    pt = cache.get(loc)
    if pt:
        listing["distance_km"] = round(sh.haversine_km((origin["lat"], origin["lon"]), (pt["lat"], pt["lon"])), 1)
        listing["distance_approx"] = True   # the listing names a town, not an address


SCHEMA = {
    "name": "marketplace_search",
    "description": (
        "Search used listings near the user on Facebook Marketplace, Kijiji, Craigslist and eBay in one call and get them "
        "ranked: title, price, place, distance, condition, seller, posted, link, plus the local market price, how each "
        "compares with buying new (new_price) and scam flags. Facebook and eBay are read in the user's own signed-in "
        "browser (one search page, nothing clicked or sent); Kijiji and Craigslist from their public pages. Use it for "
        "'find a used X near me / on Marketplace / under $N' and the used lane of a deal hunt. The chat shows a listings card: "
        "reply with the top 3 and why. Read-only: messaging a seller is a separate step the user approves."),
    "parameters": {"type": "object", "properties": {
        "query": {"type": "string", "description": "What to look for, as a person would type it: 'iphone 15', 'road bike 56cm'."},
        "near": {"type": "string", "description": "The user's address, postcode, city or 'lat,lon' (from memory or a shared "
                                                  "location). Empty: the user can share their location."},
        "radius_km": {"type": "number", "description": "Default 40."},
        "max_price": {"type": "number"}, "min_price": {"type": "number"},
        "sources": {"type": "array", "items": {"type": "string", "enum": list(SOURCES)}, "description": "Default all that serve the place."},
        "condition": {"type": "string", "enum": ["any", "used", "new"], "description": "Default any."},
        "new_price": {"type": "number", "description": "The item's price new at a store (web_search it): each listing is compared with it."},
        "new_source": {"type": "string", "description": "Where new_price is from (store name)."},
        "new_url": {"type": "string"},
        "preset": {"type": "string", "enum": list(sh.PRESETS), "description": "Ranking; default cheapest within reach."},
        "limit": {"type": "integer", "description": "Listings to return (default 10, max 25)."},
        "details": {"type": "integer", "description": "Open the top N (max 3) Facebook listings to read condition, description, "
                                                     "seller and account age (default 0; 2-3 before recommending one)."},
    }, "required": ["query"]},
}


RISKY = re.compile(r"deposit|gift card|wire|crypto|zelle|western union|verification code|google voice|under half|out of town|"
                   r"military|pay(?:ment)? before|only ships", re.I)


def _risky(flags: list[str], r: dict[str, Any]) -> bool:
    return r.get("condition") == "for_parts" or any(RISKY.search(f) for f in flags)


def _rank(kept: list[dict[str, Any]], p: dict[str, Any], market: dict[str, Any], new_price: float | None,
          hi: float | None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """shopping.rank over the listings (the local median as the usual price), plus marketplace flags."""
    opts = []
    for r in kept:
        o = {"title": r.get("title"), "source": PLATFORM[r["source"]], "url": r.get("url"), "price": r["price"],
             "currency": r.get("currency"), "shipping": r.get("shipping"), "condition": r.get("condition") or "used",
             "distance_km": r.get("distance_km"), "pickup": r["source"] != "ebay", "rating": r.get("rating"),
             "reviews": r.get("reviews"), "account_age_days": r.get("account_age_days"),
             "notes": " ".join(str(r.get(k) or "") for k in ("description", "title")),
             "typical_price": market.get("median") if market.get("count", 0) >= 3 else None, "was_price": r.get("was_price"),
             "return_days": 30 if r["source"] == "ebay" and (r.get("rating") or 0) >= 98 else None}
        opts.append({k: v for k, v in o.items() if v is not None})
    preset = str(p.get("preset") or "")
    weights = dict(sh.PRESETS[preset]) if preset in sh.PRESETS else {"price": 4, "speed": 0, "reliability": 2, "distance": 2, "condition": 2}
    res = sh.rank(opts, weights=weights, budget=hi)
    # A scam sign or a broken item never tops a clean listing on a marketplace, however cheap (rank only discounts it).
    order = sorted(res["ranked"], key=lambda x: (_risky(x.get("flags") or [], kept[x["index"]]), x["rank"]))
    for n, x in enumerate(order, 1):
        x["rank"] = n
    res["summary"]["why_pick"] = sh._why_pick(order)
    out = []
    for x in order:
        r = kept[x["index"]]
        flags = list(x.get("flags") or [])
        if r.get("condition") == "for_parts":
            flags.insert(0, "for parts, locked or broken: not a working item")
        if new_price and r["price"] >= 0.85 * new_price and r.get("condition") != "new":
            flags.append(f"only {max(0, round((new_price - r['price']) / new_price * 100))}% under the new price {new_price:g} (new has a warranty and returns)")
        if r.get("promoted"):
            flags.append("promoted ad (often a store or reseller)")
        if r.get("outside_radius"):
            flags.append(f"{r['distance_km']:g} km away, past the {p.get('radius_km') or 40:g} km radius")
        out.append({k: v for k, v in {
            "rank": x["rank"], "source": r["source"], "title": r.get("title"), "price": r["price"],
            "currency": r.get("currency"), "shipping": r.get("shipping"), "location": r.get("location"),
            "distance_km": r.get("distance_km"), "distance_approx": r.get("distance_approx"),
            "condition": r.get("condition"), "seller": r.get("seller"), "seller_joined": r.get("seller_joined"),
            "posted": r.get("posted"), "url": r.get("url"), "image": r.get("image"), "score": x.get("score"),
            "deal": x.get("deal"), "vs_new_pct": round((new_price - r["price"]) / new_price * 100) if new_price else None,
            "flags": flags, "_i": x["index"],
        }.items() if v not in (None, "", [])})
    return out, res["summary"]


def handle(params: dict[str, Any] | None, **kw: Any) -> str:
    p = dict(params or {})
    q = " ".join(str(p.get("query") or "").split())[:120]
    if not q:
        return sh._err("invalid", "query is required")
    srcs = [s for s in (p.get("sources") or SOURCES) if s in SOURCES] or list(SOURCES)
    near_spec = str(p.get("near") or "").strip()
    near = None
    if near_spec and near_spec.lower() not in ("here", "me", "near me", "my location", "current location"):
        try:
            near = sh._point(near_spec)
        except sh.ArgError as e:
            return sh._err("invalid", str(e))
        except Exception as e:  # noqa: BLE001 - the map service is down: sites that need no place still answer
            near = None
            p["_near_error"] = str(e)[:200]
        if near is not None and not near.get("country_code"):
            near["country_code"] = _country_of(near)
    elif any(s not in BROWSER_SOURCES for s in srcs):
        from . import maps  # noqa: PLC0415
        return maps._needs_location()

    radius = float(sh._num(p.get("radius_km")) or 40)
    statuses: list[dict[str, Any]] = []
    rows: list[dict[str, Any]] = []
    for s in srcs:   # one page per site, one after another: a person's pace on the user's own browser
        st, found = search_source(s, q, near, p, kw)
        statuses.append(st)
        rows += found

    lo, hi = sh._num(p.get("min_price")), sh._num(p.get("max_price"))
    kept, dropped = [], {"not_matching": 0, "sold": 0, "price": 0, "far": 0}
    for r in rows:
        if r.get("price") is None:
            continue
        if not relevant(r.get("title") or "", q):
            dropped["not_matching"] += 1
            continue
        if r.get("status") in ("sold", "pending", "vendu", "en attente"):
            dropped["sold"] += 1
            continue
        if (hi is not None and r["price"] > hi) or (lo is not None and r["price"] < lo):
            dropped["price"] += 1
            continue
        if p.get("condition") == "new" and r.get("condition") not in (None, "new", "open_box"):
            continue
        if p.get("condition") == "used" and r.get("condition") == "new":
            continue
        kept.append(r)

    if near is not None:
        cache: dict[str, Any] = {}
        budget = [MAX_GEOCODE]
        for r in kept:
            _place_of(r, near, cache, budget)
        far = [r for r in kept if r.get("distance_km") is not None and r["distance_km"] > radius and r["source"] != "ebay"]
        kept = [r for r in kept if r not in far]
        if len(kept) < 3:   # too little inside the radius: the nearest ones just past it, said so, beat an empty answer
            extra = sorted(far, key=lambda r: r["distance_km"])[: 3 - len(kept)]
            for r in extra:
                r["outside_radius"] = True
            kept += extra
            far = [r for r in far if r not in extra]
        dropped["far"] = len(far)

    seen: set[str] = set()
    uniq = []
    for r in kept:   # one ad cross-posted twice on a site counts once
        key = (r["source"], (r.get("title") or "").lower()[:60], r["price"])
        if key not in seen:
            seen.add(key)
            uniq.append(r)
    kept = uniq

    working = [r["price"] for r in kept if r.get("condition") != "for_parts" and r["price"] > 0]
    market = {"count": len(kept)}
    if working:
        market.update(median=round(median(working), 2), low=min(working), high=max(working))
    cur = next((r.get("currency") for r in kept if r.get("currency")), None) or ("CAD" if (near or {}).get("country_code") == "CA" else None)
    if cur:
        market["currency"] = cur
    new_price = sh._num(p.get("new_price"))
    if new_price:
        market.update(new_price=new_price, new_source=p.get("new_source"), new_url=p.get("new_url"))

    n_details = max(0, min(int(sh._num(p.get("details")) or 0), 3))
    if n_details and kept:
        first = _rank(kept, p, market, new_price, hi)[0]
        fb_top = [x for x in first if x["source"] == "facebook"][:n_details]
        for x in fb_top:   # one listing page at a time, read only
            r = kept[x["_i"]]
            got = read_in_user_browser(r["url"], kw, "h1")
            d = parse_facebook_item(got.get("html", ""), r["url"]) if got.get("ok") else None
            if d:
                for k in ("posted", "seller", "seller_joined", "account_age_days", "description"):
                    if d.get(k) is not None:
                        r[k] = d[k]
                if d.get("condition"):
                    r["condition"] = d["condition"]

    ranked, summary = _rank(kept, p, market, new_price, hi) if kept else ([], {})
    for x in ranked:
        x.pop("_i", None)

    limit = max(1, min(int(sh._num(p.get("limit")) or 10), 25))
    top = ranked[:limit]
    connect = next((s.pop("connect") for s in statuses if s.get("connect")), None)
    out: dict[str, Any] = {
        "query": q, "near": (near or {}).get("address"), "radius_km": radius, "sources": statuses, "market": market,
        "listings": top, "more": max(0, len(ranked) - limit), "dropped": {k: v for k, v in dropped.items() if v},
        "card": {"kind": "listings", "query": q, "near": (near or {}).get("address"), "market": market,
                 "listings": [{k: v for k, v in x.items() if k not in ("image", "score")} for x in top[:8]],
                 "sources": [{k: s.get(k) for k in ("id", "status", "url", "read") if s.get(k) is not None} for s in statuses]},
    }
    if summary.get("why_pick"):
        out["why_pick"] = summary["why_pick"]
    hints = ["Reply with the top 3 (title, price, distance, condition, why) as markdown links to each listing's url and the flags; "
             "the card shows the list. Compare with new_price when given. Messaging a seller is a separate step the user approves."]
    off = [s for s in statuses if s["status"] in ("no_browser", "browser_offline")]
    if off:
        names = " and ".join("Facebook Marketplace" if s["id"] == "facebook" else "eBay" for s in off)
        hints.append(f"{names} need the user's own browser, which is {'not connected' if off[0]['status'] == 'no_browser' else 'offline right now'}: "
                     "say so in one line (the chat shows the Connect button) and give the other sites' results.")
    if any(s["status"] == "login_required" for s in statuses):
        hints.append("Facebook is signed out in their browser: ask them to sign in to Facebook there once.")
    if p.get("_near_error"):
        hints.append("The map service did not answer, so distances are missing.")
    out["hint"] = " ".join(hints)
    if connect:
        out["connect"] = connect
    return sh._ok(**out)


def _country_of(pt: dict[str, Any]) -> str | None:
    lat, lon = pt["lat"], pt["lon"]
    if 41.6 <= lat <= 83.5 and -141.1 <= lon <= -52.6:   # Canada's populated band sits north of the US border cities
        row, km = _nearest(KIJIJI, lat, lon, (2, 3))
        return "CA" if km <= 400 or lat >= 49.1 else "US"
    if 24.0 <= lat <= 49.5 and -125.0 <= lon <= -66.9:
        return "US"
    return None


def register(ctx) -> None:
    ctx.register_tool(name="marketplace_search", toolset=sh.TOOLSET, schema=SCHEMA, handler=handle)
