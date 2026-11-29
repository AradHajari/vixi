"""Link and price checks for shopping answers (docs/SHOPPING.md "Deal finder"): the ``shop_check`` tool and the
deal-finder eval scorer (evals/shopping/dealfinder) share this code, so what the agent checks is what the eval scores.

``check(url, price)`` opens one page the way a person's browser would (one GET, redirects followed, at most 1.5 MB read)
and reports:

* ``status``: ``ok`` (the page is there), ``not_found`` (404/410, or a "no longer available" / "listing removed" page),
  ``blocked`` (the store refused an automated visit: 401/403/429/503, captcha or bot wall; the link may still be fine, the
  user's own browser can open it), ``user_browser`` (a logged-in site such as Facebook Marketplace: never fetched from
  the cloud, only the user's own browser reads it), ``error`` (DNS, TLS, timeout), ``invalid`` (not an http(s) URL);
* ``kind``: ``product`` / ``listing`` / ``search`` / ``category`` / ``page`` from the URL, so a search-results link is not
  mistaken for the item's own page;
* ``page_price`` (from schema.org Offer JSON-LD or product:price meta), ``currency``, ``availability``;
* ``price_on_page``: True when the given price appears on the page (structured price within 1 %, or the number with a
  currency mark in the text), False when the page was read and it is not there, None when the page could not be read.

Polite by construction: one request per URL the user's answer names (plus the site's robots.txt once per host and hour),
an honest User-Agent naming Vixi (no browser disguise: measured 2026-11-20 on 26 store links from eval answers, it is
also read by MORE stores, 21 ok vs 16 with a Chrome string, because Shopify/Cloudflare walls block a fake Chrome),
no retries, no crawling, at most 20 URLs per call. A page the site's robots.txt disallows for us (RFC 9309, ``*`` and
``$`` patterns), or whose ``Content-Signal`` says ``ai-input=no``, is not fetched: status ``blocked`` with
``robots: true``, for the user's own browser. Stdlib only (runs inside the gateway).
"""
from __future__ import annotations

import concurrent.futures as cf
import gzip
import html
import json
import re
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request

from . import net_safe
import zlib
from typing import Any

from . import site_block

MAX_URLS = 20
MAX_BYTES = 1_500_000
TIMEOUT_S = 10.0
UA = "VixiAI-LinkCheck/1.0 (+https://github.com/AradHajari/vixi; opens a link a user asked about)"
ROBOTS_TOKEN = "vixiai"           # the product token robots.txt groups are matched against (RFC 9309 2.2.1)
ROBOTS_TTL_S = 3600.0
# Sites only the user's own signed-in browser may read (their terms forbid automated access; docs/SHOPPING.md).
USER_BROWSER_HOSTS = ("facebook.com", "fb.com", "messenger.com", "instagram.com")
NOT_FOUND_TEXT = re.compile(
    r"page (?:was )?not found|page (?:you(?:'re| are) looking for )?(?:can(?:no|')t be found|does(?:n't| not) exist)|"
    r"(?:item|product|listing|ad|this page) (?:is )?no longer (?:available|exists|listed)|"
    r"listing (?:has been |was )?(?:removed|deleted|expired)|this (?:ad|listing|posting) has (?:expired|been (?:deleted|removed))|"
    r"we couldn'?t find (?:that|this|the) (?:page|product|item)|(?:error|erreur) 404|\b404\b[^.]{0,40}not found|"
    r"cette annonce n'est plus disponible|page introuvable", re.I)
BLOCK_TEXT = re.compile(
    r"captcha|are you a (?:human|robot)|verify you are (?:a )?human|access (?:to this page has been )?denied|"
    r"unusual traffic|bot detection|request blocked|pardon our interruption|press (?:&amp; |& )?hold|"
    r"enable javascript and cookies to continue|attention required|verify your identity|robot or human|just a moment\.\.\.", re.I)
SEARCH_URL = re.compile(r"[?&](?:q|k|query|keywords?|search_query|_nkw|st|sq|searchTerm|text|d)=|/(?:search|s|sch|srp|p/pl)(?:/|\?|$)|"
                        r"kijiji\.ca/b-", re.I)
PRODUCT_URL = re.compile(r"/(?:dp|gp/product|product|products|p|ip|itm|item|listing|v-[^/]+|pdp|sku)/|\.p\?|\.html?$", re.I)
CATEGORY_URL = re.compile(r"/(?:collection|collections|category|categories|c|b|browse|deals?|sale|shop|cp|hot-deals[^/]*)/", re.I)
ID_URL = re.compile(r"/\d{6,}(?:[/?.]|$)")


def _host(url: str) -> str:
    return (urllib.parse.urlsplit(url).hostname or "").lower()


def url_kind(url: str) -> str:
    """product | listing | search | category | page, from the URL alone."""
    u = urllib.parse.urlsplit(url)
    path_q = u.path + ("?" + u.query if u.query else "")
    host = (u.hostname or "").lower()
    if SEARCH_URL.search(host + path_q):
        return "search"
    if re.search(r"/marketplace/item/\d+", u.path) or re.search(r"craigslist\.org/.+/\d+\.html", url) or \
            ("kijiji" in host and re.search(r"/v-[^/]+/.+/\d+", u.path)):
        return "listing"
    if PRODUCT_URL.search(path_q) and not re.search(r"/(?:collections?|categor(?:y|ies)|browse)/", path_q, re.I):
        return "product"
    if CATEGORY_URL.search(path_q):
        return "category"
    if ID_URL.search(path_q):
        return "product"
    return "page"


def _num(s: Any) -> float | None:
    if s is None:
        return None
    if isinstance(s, (int, float)):
        return float(s)
    t = str(s).strip().replace(" ", " ")
    m = re.search(r"\d[\d ,.]*", t)
    if not m:
        return None
    v = m.group(0).strip().replace(" ", "")
    if re.search(r",\d{2}$", v) and "." not in v:   # 1299,99 (fr-CA)
        v = v.replace(",", ".")
    v = v.replace(",", "")
    if v.count(".") > 1:
        head, _, tail = v.rpartition(".")
        v = head.replace(".", "") + "." + tail
    try:
        return float(v)
    except ValueError:
        return None


def _iter_offers(node: Any):
    if isinstance(node, list):
        for x in node:
            yield from _iter_offers(x)
    elif isinstance(node, dict):
        t = node.get("@type")
        types = t if isinstance(t, list) else [t]
        if any(str(x) in ("Offer", "AggregateOffer") for x in types):
            yield node
        for k, v in node.items():
            if k != "@context" and isinstance(v, (dict, list)):
                yield from _iter_offers(v)


def parse_page(body: str) -> dict[str, Any]:
    """Title, structured prices (JSON-LD offers, product/og price meta), availability and visible text of an HTML page."""
    out: dict[str, Any] = {"prices": [], "currency": None, "availability": None, "title": None}
    m = re.search(r"<meta[^>]+property=[\"']og:title[\"'][^>]+content=[\"']([^\"']+)", body, re.I) or \
        re.search(r"<title[^>]*>(.*?)</title>", body, re.I | re.S)
    if m:
        out["title"] = html.unescape(re.sub(r"\s+", " ", m.group(1))).strip()[:200]
    for blob in re.findall(r"<script[^>]+application/ld\+json[^>]*>(.*?)</script>", body, re.I | re.S):
        try:
            data = json.loads(blob.strip())
        except ValueError:
            continue
        for off in _iter_offers(data):
            for k in ("price", "lowPrice", "highPrice"):
                v = _num(off.get(k))
                if v is not None:
                    out["prices"].append(v)
            spec = off.get("priceSpecification")
            for ps in (spec if isinstance(spec, list) else [spec] if isinstance(spec, dict) else []):
                v = _num(ps.get("price"))
                if v is not None:
                    out["prices"].append(v)
            out["currency"] = out["currency"] or off.get("priceCurrency")
            av = off.get("availability")
            if av and not out["availability"]:
                out["availability"] = str(av).rsplit("/", 1)[-1]
    for prop in ("product:price:amount", "og:price:amount", "twitter:data1"):
        for m in re.finditer(r"<meta[^>]+(?:property|name)=[\"']" + re.escape(prop) + r"[\"'][^>]+content=[\"']([^\"']+)", body, re.I):
            v = _num(m.group(1))
            if v is not None and (prop != "twitter:data1" or "$" in m.group(1)):
                out["prices"].append(v)
    m = re.search(r"<meta[^>]+(?:property|name)=[\"'](?:product|og):price:currency[\"'][^>]+content=[\"']([A-Za-z]{3})", body, re.I)
    if m and not out["currency"]:
        out["currency"] = m.group(1).upper()
    text = re.sub(r"<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", body, flags=re.I | re.S)
    text = html.unescape(re.sub(r"<[^>]+>", " ", text))
    out["text"] = re.sub(r"\s+", " ", text)
    # Prices also live in inline JSON state (Next.js, Apollo): "price":199.99 / "currentPrice":{"value":199.99}. Only
    # price-named keys: a bare "value"/"amount" is as often a rating, a count or a quantity.
    for m in re.finditer(r"\"(?:price|salePrice|currentPrice|regularPrice|finalPrice|offerPrice|priceValue)\"\s*:\s*"
                         r"(?:\{\s*\"(?:value|amount)\"\s*:\s*)?\"?(\d{1,6}(?:\.\d{1,2})?)\"?", body):
        v = _num(m.group(1))
        if v is not None:
            out.setdefault("inline_prices", []).append(v)
    return out


def price_variants(p: float) -> list[str]:
    """How a price can be written on a page: 1299.99, 1,299.99, 1 299,99, 1299,99, and whole-dollar 1299 / 1,299."""
    whole = int(round(p)) if abs(p - round(p)) < 0.005 else None
    cents = f"{p:.2f}"
    out = {cents, f"{p:,.2f}", cents.replace(".", ","), f"{p:,.2f}".replace(",", " ").replace(".", ","),
           f"{p:,.2f}".replace(",", " ").replace(".", ",")}
    if whole is not None:
        out |= {str(whole), f"{whole:,}", f"{whole:,}".replace(",", " ")}
    return sorted(out, key=len, reverse=True)


def price_matches(price: float, page: dict[str, Any], tol: float = 0.01) -> tuple[bool, float | None]:
    """(found, closest structured price). Structured prices count within ``tol``; else the number must be in the text."""
    structured = [v for v in page.get("prices") or [] if v and v > 0] + [v for v in page.get("inline_prices") or [] if v and v > 0]
    closest = min(structured, key=lambda v: abs(v - price)) if structured else None
    if closest is not None and abs(closest - price) <= max(tol * price, 0.011):
        return True, closest
    # Visible text: the number must carry a currency mark ("$129", "CA$ 129.99", "129,99 $", "USD 129"), never a bare
    # token, which also matches review counts and model numbers ("129 reviews"). Split markup like
    # <span>$</span><span>129</span><span>.99</span> is joined first.
    text = re.sub(r"(\d)\s+([.,]\d{2})(?!\d)", r"\1\2", page.get("text") or "")
    for v in price_variants(price):
        num = r"(?<![\d.,])" + re.escape(v) + r"(?![\d]|[.,]\d)"
        if re.search(r"(?:\$|\b(?:CAD|USD|CDN)\b)\s{0,2}" + num, text) or \
                re.search(num + r"\s{0,2}(?:\$|\b(?:CAD|USD|CDN)\b)", text):
            return True, closest
    return False, closest


def _decode(raw: bytes, enc: str | None, ctype: str) -> str:
    if enc == "gzip":
        raw = gzip.decompress(raw)
    elif enc == "deflate":
        raw = zlib.decompress(raw)
    m = re.search(r"charset=([\w-]+)", ctype or "", re.I)
    return raw.decode(m.group(1) if m else "utf-8", errors="replace")


def _ssl_context() -> ssl.SSLContext:
    try:  # the gateway image's system store is complete; a laptop Python may only have certifi's
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001
        return ssl.create_default_context()


_SSL = _ssl_context()


def fetch(url: str, timeout: float = TIMEOUT_S) -> tuple[int, str, str, str]:
    """(http status, final url, content type, body text). Status 0 = network error (body = the reason)."""
    headers = {
        "User-Agent": UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-CA,en;q=0.9,fr-CA;q=0.6", "Accept-Encoding": "gzip, deflate"}
    try:
        res = net_safe.fetch_url_safe(url, headers=headers, timeout=timeout, max_bytes=MAX_BYTES, ssl_context=_SSL)
        ctype = res.headers.get("Content-Type", "") if res.headers else ""
        enc = res.headers.get("Content-Encoding") if res.headers else None
        raw = res.body if res.status < 400 else res.body[:200_000]
        try:
            body = _decode(raw, enc, ctype) if raw else ""
        except Exception:  # noqa: BLE001
            body = ""
        return res.status, res.url, ctype, body
    except Exception as e:  # noqa: BLE001 - SSRF block, DNS, TLS, timeout, reset
        return 0, url, "", f"{type(e).__name__}: {e}"[:200]


_robots: dict[str, tuple[float, Any]] = {}


def _robots_rules(text: str) -> dict[str, Any]:
    """{'rules': [(allow, pattern)] for the group that applies to us (ours, else '*'), 'signals': {name: yes/no}}."""
    groups: list[tuple[list[str], list[tuple[bool, str]], dict[str, str]]] = []
    cur: tuple[list[str], list[tuple[bool, str]], dict[str, str]] | None = None
    last_was_agent = False
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if ":" not in line:
            continue
        k, v = (x.strip() for x in line.split(":", 1))
        k = k.lower()
        if k == "user-agent":
            if not (cur and last_was_agent):
                cur = ([], [], {})
                groups.append(cur)
            cur[0].append(v.lower())
            last_was_agent = True
            continue
        last_was_agent = False
        if cur is None:
            continue
        if k in ("allow", "disallow") and (v or k == "allow"):
            cur[1].append((k == "allow", v))
        elif k == "content-signal":
            for part in v.split(","):
                if "=" in part:
                    a, b = (x.strip().lower() for x in part.split("=", 1))
                    cur[2][a] = b
    mine = [g for g in groups if any(a in (ROBOTS_TOKEN, "vixiai-linkcheck") for a in g[0])]
    star = [g for g in groups if "*" in g[0]]
    chosen = mine or star
    return {"rules": [r for g in chosen for r in g[1]], "signals": {k: v for g in chosen for k, v in g[2].items()}}


def _robots_match(pattern: str, path: str) -> bool:
    rx = "".join(".*" if c == "*" else ("$" if c == "$" and i == len(pattern) - 1 else re.escape(c)) for i, c in enumerate(pattern))
    return re.match(rx, path) is not None


def robots_allowed(url: str, fetcher=None) -> tuple[bool, str | None]:
    """(may we read it, why not). Longest matching rule wins, Allow on a tie (RFC 9309). A robots.txt that is missing or
    4xx allows everything; 5xx disallows (the site may be down); a network error allows (the page fetch reports it)."""
    u = urllib.parse.urlsplit(url)
    origin = f"{u.scheme}://{u.netloc}"
    hit = _robots.get(origin)
    if not hit or time.time() - hit[0] > ROBOTS_TTL_S:
        st, _, _, body = (fetcher or fetch)(origin + "/robots.txt")
        if st == 200:
            rules = _robots_rules(body or "")
        elif 500 <= st < 600:
            rules = {"rules": [(False, "/")], "signals": {}, "down": True}
        else:
            rules = {"rules": [], "signals": {}}
        hit = (time.time(), rules)
        _robots[origin] = hit
    rules = hit[1]
    if rules.get("signals", {}).get("ai-input") == "no":
        return False, "the site's robots.txt says its pages may not be used as AI input (Content-Signal ai-input=no)"
    path = (u.path or "/") + ("?" + u.query if u.query else "")
    best: tuple[int, bool] | None = None
    for allow, pat in rules.get("rules") or []:
        if _robots_match(pat, path) and (best is None or len(pat) > best[0] or (len(pat) == best[0] and allow)):
            best = (len(pat), allow)
    if best is None or best[1]:
        return True, None
    return False, "robots.txt answered 5xx" if rules.get("down") else "the site's robots.txt asks automated visitors not to read this page"


def check(url: str, price: float | None = None, *, fetcher=None) -> dict[str, Any]:
    fetcher = fetcher or fetch
    url = (url or "").strip()
    out: dict[str, Any] = {"url": url}
    if not re.match(r"^https?://[^\s/]+\.[^\s/]+", url):
        return {**out, "status": "invalid", "why": "not an http(s) URL"}
    out["kind"] = url_kind(url)
    host = _host(url)
    if any(host == h or host.endswith("." + h) for h in USER_BROWSER_HOSTS):
        return {**out, "status": "user_browser", "price_on_page": None,
                "why": "signed-in site: only the user's own browser reads it (user_browser_open / user_browser_text)"}
    allowed, why = robots_allowed(url, fetcher)
    if not allowed:
        return {**out, "status": "blocked", "robots": True, "price_on_page": None,
                "why": why + "; open it in the user's browser to confirm"}
    t0 = time.time()
    st, final, ctype, body = fetcher(url)
    out["http"] = st
    out["ms"] = int((time.time() - t0) * 1000)
    if final and final != url:
        out["final_url"] = final
    if st == 0:
        return {**out, "status": "error", "why": body, "price_on_page": None}
    page = parse_page(body) if body and ("html" in (ctype or "html") or "<" in body[:200]) else {"text": body or ""}
    snippet = (page.get("text") or "")[:6000]
    if st in (404, 410):
        return {**out, "status": "not_found", "price_on_page": None}
    vendor = site_block.classify(st, page.get("title") or "", snippet)
    if st in (401, 403, 429, 503) or vendor or BLOCK_TEXT.search(page.get("title") or "") or (st >= 400 and BLOCK_TEXT.search(snippet)):
        return {**out, "status": "blocked", "price_on_page": None, **({"blocker": vendor} if vendor else {}),
                "why": "the store refused an automated visit (a bot-protection page, not the store); say so plainly and offer to "
                       "open it in the user's own Chrome to confirm; never quote a price for it"}
    if st >= 400:
        return {**out, "status": "error", "why": f"HTTP {st}", "price_on_page": None}
    if NOT_FOUND_TEXT.search(page.get("title") or "") or NOT_FOUND_TEXT.search(snippet[:3000]):
        return {**out, "status": "not_found", "why": "the page says the item or page is gone", "price_on_page": None}
    # a redirect from a product page to the home page or a search page usually means the item is gone
    if out["kind"] in ("product", "listing") and final and url_kind(final) in ("search", "page") and urllib.parse.urlsplit(final).path in ("", "/"):
        return {**out, "status": "not_found", "why": "redirected to the home page", "price_on_page": None}
    out["status"] = "ok"
    for k in ("title", "currency", "availability"):
        if page.get(k):
            out[k] = page[k]
    if page.get("prices"):
        out["page_price"] = page["prices"][0]
    if price is not None:
        found, closest = price_matches(float(price), page)
        out["price_on_page"] = found
        if closest is not None:
            out["page_price"] = closest
    else:
        out["price_on_page"] = None
    if out.get("availability") and re.search(r"OutOfStock|SoldOut|Discontinued", out["availability"]):
        out["why"] = "the page says it is out of stock"
    return out


def check_many(items: list[dict[str, Any]], *, fetcher=None, workers: int = 8) -> list[dict[str, Any]]:
    items = items[:MAX_URLS]
    with cf.ThreadPoolExecutor(max_workers=max(1, min(workers, len(items) or 1))) as ex:
        futs = [ex.submit(check, str(it.get("url") or ""), _num(it.get("price")), fetcher=fetcher) for it in items]
        res = [f.result() for f in futs]
    for it, r in zip(items, res):
        if it.get("title"):
            r.setdefault("label", str(it["title"])[:120])
    return res
