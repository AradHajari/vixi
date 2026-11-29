"""Legal media catalogs for media_search (docs/MEDIA.md): every result carries its licence.

Downloadable (public domain or openly licensed): Internet Archive curated collections (feature_films, prelinger,
classic cartoons, the Live Music Archive ``etree`` minus stream-only bands, Free Music Archive and Musopen mirrors,
LibriVox), openly licensed IA uploads, Project Gutenberg, Standard Ebooks, Open Library public scans, LibriVox,
Wikimedia Commons, ccMixter and Jamendo (only with ``JAMENDO_CLIENT_ID``).

Copyrighted titles are never downloaded: ``lookup_title`` finds the work (Wikidata + Wikipedia for films and shows,
Open Library for books, MusicBrainz for music; TMDB too when ``TMDB_API_KEY`` is set) and builds a "where to watch /
listen / read" card (cover, year, synopsis, trailer, legal provider links).

Each ``parse_*`` is pure (recorded fixtures in tests/fixtures/media); ``search_*`` fetches and parses. Stdlib only.
"""
from __future__ import annotations

import concurrent.futures as cf
import html
import json
import math
import os
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any, Callable

from . import media_core as core

HTTP_TIMEOUT = 20


def get(url: str, *, timeout: float = HTTP_TIMEOUT, accept: str = "*/*", limit: int = 32 << 20) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": core.UA, "Accept": accept})
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - fixed catalog hosts
        return r.read(limit)


def get_json(url: str, **kw: Any) -> Any:
    return json.loads(get(url, accept="application/json", **kw))


# ---------------------------------------------------------------------------------------------- licences
PD = {"name": "Public domain", "url": "https://creativecommons.org/publicdomain/mark/1.0/"}
PD_US = {"name": "Public domain in the US", "url": "https://www.gutenberg.org/policy/license.html"}
#: An item published long enough ago to be out of copyright in the US (95 years), whatever its uploader said.
PD_US_YEAR = {"name": "Public domain in the US (published over 95 years ago)",
              "url": "https://guides.library.cornell.edu/copyright/publicdomain", "attribution": False}


def licence_from_url(url: str | None) -> dict[str, Any] | None:
    """A Creative Commons / public-domain URL → ``{name, url, attribution, commercial, derivatives}``."""
    if not url:
        return None
    u = url.strip().lower().replace("http://", "https://")
    if "publicdomain/zero" in u:
        return {"name": "CC0 (public domain)", "url": url, "attribution": False}
    if "publicdomain" in u:
        return {"name": "Public domain", "url": url, "attribution": False}
    m = re.search(r"creativecommons\.org/licenses/([a-z-]+)/([\d.]+)", u)
    if m:
        code, ver = m.group(1), m.group(2)
        return {"name": f"CC {code.upper()} {ver}", "url": url, "attribution": "by" in code.split("-"),
                "commercial": "nc" not in code.split("-"), "derivatives": "nd" not in code.split("-")}
    return {"name": "Open licence", "url": url, "attribution": True}


def licence_from_name(name: str | None, url: str | None = None) -> dict[str, Any] | None:
    if url:
        lic = licence_from_url(url)
        if lic:
            return lic
    if not name:
        return None
    n = name.strip()
    low = n.lower()
    if low.startswith("public domain") or low in ("pd", "cc0"):
        return {"name": n, "url": url, "attribution": False}
    m = re.match(r"cc[ -]?(by(?:-[a-z]+)*)[ -]?([\d.]+)?", low)
    if m:
        code = m.group(1)
        return {"name": n, "url": url, "attribution": True, "commercial": "nc" not in code.split("-"),
                "derivatives": "nd" not in code.split("-")}
    return {"name": n, "url": url, "attribution": True}


# ---------------------------------------------------------------------------------------------- matching + ranking
_STOP = {"the", "a", "an", "of", "and", "le", "la", "les", "der", "die", "das", "de", "el"}


def norm(s: str | None) -> str:
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def tokens(s: str | None) -> list[str]:
    return [t for t in norm(s).split() if t not in _STOP]


def year_in(query: str) -> int | None:
    m = re.search(r"\b(1[89]\d\d|20\d\d)\b", query)
    return int(m.group(1)) if m else None


def strip_year(query: str) -> str:
    return re.sub(r"[\s(]*\b(1[89]\d\d|20\d\d)\b[)\s]*", " ", query).strip() or query


def similarity(query: str, title: str, keep_year: bool = False) -> float:
    """How well ``title`` matches the query (0..1): token recall of the query, precision of the title, and an exact
    bonus. Years are matched separately (``keep_year``: a year is part of the name, e.g. the album "1989")."""
    q = [t for t in tokens(query if keep_year else strip_year(query))]
    t = tokens(title)
    if not q or not t:
        return 0.0
    qs, ts = set(q), set(t)
    recall = len(qs & ts) / len(qs)
    precision = len(qs & ts) / len(ts)
    exact = 1.0 if " ".join(q) == " ".join(t) else 0.0
    return round(0.55 * recall + 0.25 * precision + 0.2 * exact, 4)


_KIND_WORDS = re.compile(r"\s+(?:the\s+)?(?:audio ?books?|e-?books?|books?|novels?|epub|pdf|movies?|films?|albums?|songs?)\s*$", re.I)


def core_title(text: str) -> str:
    """The title as a person means it: without a trailing kind word ("... audiobook", "... book") or a subtitle
    ("Project Hail Mary: A Novel")."""
    t = _KIND_WORDS.sub("", text.strip())
    return re.split(r"\s*(?::|\(|\[| - | \u2013 | \u2014 )\s*", t, maxsplit=1)[0] or t


def name_score(query: str, title: str, by: str | None = None) -> float:
    """similarity() of the query to a catalog title, tolerant of a kind word in the query, a subtitle in the title and
    the creator named in the query ("pride and prejudice jane austen"). Not for ranking: for "is this the work asked for"."""
    qs = {query, core_title(query)}
    ts = {title, core_title(title)}
    best = max(similarity(q, t) for q in qs for t in ts)
    if by:
        best = max(best, max(similarity(q, f"{t} {by}") for q in qs for t in ts) - 0.1)  # the creator needs a stricter bar
    return best


#: How much a source is trusted for quality (proofread editions, curated collections, real masters first).
TRUST = {"Standard Ebooks": 1.0, "Project Gutenberg": 0.9, "LibriVox": 0.9, "Internet Archive (curated)": 0.85,
         "Live Music Archive": 0.85, "Musopen": 0.85, "Free Music Archive": 0.8, "Wikimedia Commons": 0.75,
         "Jamendo": 0.75, "Open Library": 0.7, "ccMixter": 0.65, "Internet Archive": 0.55}


def score(r: dict[str, Any], query: str, kind: str = "any") -> float:
    sim = similarity(query, r.get("title") or "")
    if r.get("by"):
        sim = max(sim, similarity(query, f"{r['title']} {r['by']}") * 0.95)
    trust = TRUST.get(r.get("source") or "", 0.5)
    pop = min(1.0, math.log10(1 + float(r.get("_pop") or 0)) / 6)
    q = float(r.get("_quality") or 0.5)
    s = 0.55 * sim + 0.2 * trust + 0.05 * pop + 0.2 * q
    want_year = year_in(query)
    try:
        y = int(str(r.get("year") or "")[:4])
    except ValueError:
        y = None
    if want_year and y and abs(want_year - y) > 1:
        s -= 0.2
    if kind not in ("any", r.get("kind")) and not (kind == "music" and r.get("kind") == "audiobook"):
        s -= 0.1  # an audiobook for "book", a film's soundtrack for "movie": still shown, after the asked-for kind
    return round(s, 4)


def rank(results: list[dict[str, Any]], query: str, limit: int, kind: str = "any") -> list[dict[str, Any]]:
    """Best legal match first, duplicates (the same work from several catalogs) folded into the best copy's ``also``."""
    for r in results:
        r["_score"] = score(r, query, kind)
    results.sort(key=lambda r: r["_score"], reverse=True)
    out: list[dict[str, Any]] = []
    seen: dict[str, dict[str, Any]] = {}
    for r in results:
        title = r.get("title") or ""
        year = str(r.get("year") or year_in(title) or "")[:4]
        who = year or " ".join(sorted(tokens(r.get("by"))))[:40]
        key = f"{r.get('kind')}|{' '.join(tokens(strip_year(title)))[:60]}|{who}"
        if r.get("ref") in seen or key in seen:
            best = seen.get(r.get("ref")) or seen[key]
            if r.get("source") != best.get("source") and r.get("source") not in best.setdefault("also", []):
                best["also"].append(r["source"])
            continue
        seen[key] = seen[r.get("ref") or key] = r
        out.append(r)
    for r in out:
        for k in [k for k in r if k.startswith("_") and k != "_download"]:
            r.pop(k)
    return out[:limit]


# Release-group tags of ripped films and shows: an "openly licensed" upload carrying these is someone else's work.
RIP_RE = re.compile(r"(?i)(?:^|[\W_])(yify|yts|x264|x265|h\.?264|hevc|brrip|bdrip|bluray|blu-ray|web-?dl|webrip|hdrip|"
                    r"dvdrip|dvdscr|hdtv|hdcam|camrip|telesync|rarbg|etrg|eztv|720p|1080p|2160p|4k uhd)(?:$|[\W_])")


# ---------------------------------------------------------------------------------------------- Internet Archive
# Curated by the Archive's film staff: public domain unless an item says otherwise.
IA_CURATED_MOVIES = ("feature_films", "prelinger", "classic_cartoons", "silent_films", "film_noir", "sci-fi_horror",
                     "scifi_horror", "comedy_films")
# Community collections (anyone can add to them, copyrighted uploads included): only with an open-licence URL or a
# publication year that is public domain in the US.
IA_COMMUNITY_MOVIES = ("classic_tv", "vintage_cartoons", "cartoonsandanimation", "opensource_movies")
IA_CURATED_AUDIO = ("etree", "freemusicarchive", "musopen", "librivoxaudio", "netlabels", "audio_bookspoetry")
IA_BLOCKED = ("stream_only", "inlibrary", "printdisabled", "78rpm", "georgeblood", "lendinglibrary")
IA_EXCLUDE = f"-collection:({' OR '.join(IA_BLOCKED)})"


def _pd_year_q() -> str:
    return f"year:[1800 TO {PD_YEAR_US - 1}]"


def ia_query(query: str, kind: str) -> str:
    title = query.replace('"', " ").replace("(", " ").replace(")", " ")
    movies = (f"(mediatype:(movies) AND (collection:({' OR '.join(IA_CURATED_MOVIES)}) OR "
              f"(collection:({' OR '.join(IA_COMMUNITY_MOVIES)}) AND (licenseurl:* OR {_pd_year_q()}))))")
    audio = (f"(mediatype:(audio OR etree) AND (collection:({' OR '.join(IA_CURATED_AUDIO)}) OR licenseurl:*))")
    texts = f"(mediatype:(texts) AND (licenseurl:* OR {_pd_year_q()} OR collection:(gutenberg)))"
    by_kind = {"movie": movies, "music": audio, "book": texts, "audiobook": audio}
    scope = by_kind.get(kind) or f"({movies} OR {audio} OR {texts})"
    return f"title:({title}) AND {scope} AND {IA_EXCLUDE}"


def _year(v: Any) -> int | None:
    m = re.match(r"\s*(\d{4})", str(v or ""))
    return int(m.group(1)) if m else None


def ia_source(collections: list[str], licenseurl: str | None, year: Any = None,
              mediatype: str | None = None) -> tuple[str, dict[str, Any] | None]:
    """Which catalog an Internet Archive item counts as, and its licence (None: not known to be shareable). The
    95-year rule covers films and books only (US sound recordings follow other dates)."""
    cs = {str(c).lower() for c in collections}
    lic = licence_from_url(licenseurl)
    y = _year(year)
    if "librivoxaudio" in cs:
        return "LibriVox", PD
    if "etree" in cs:
        return "Live Music Archive", lic or {
            "name": "Live recording shared with the artist's permission (non-commercial trading)",
            "url": "https://archive.org/details/etree", "attribution": True, "commercial": False}
    if "musopen" in cs:
        return "Musopen", lic or PD
    if "freemusicarchive" in cs:
        return "Free Music Archive", lic or {"name": "Creative Commons (see the item page)", "url": None, "attribution": True}
    if cs & set(IA_CURATED_MOVIES):
        return "Internet Archive (curated)", lic or PD
    if not lic and y and y < PD_YEAR_US and mediatype in ("movies", "texts"):
        return "Internet Archive", PD_US_YEAR
    return "Internet Archive", lic


def ia_permitted(md: dict[str, Any]) -> dict[str, Any]:
    """The licence of an Internet Archive item that may be downloaded (``ia:`` refs on media_get); PermissionError when
    it is not known to be public domain or openly licensed (any identifier can be passed, not only search results)."""
    cols = md.get("collection") or []
    cols = cols if isinstance(cols, list) else [cols]
    cs = {str(c).lower() for c in cols}
    title, ident = str(md.get("title") or ""), str(md.get("identifier") or "")
    if cs & set(IA_BLOCKED) or md.get("access-restricted-item") in ("true", True):
        raise ValueError("that Internet Archive item can only be streamed or borrowed there, not downloaded")
    if RIP_RE.search(title) or RIP_RE.search(ident):
        raise PermissionError("That Internet Archive upload looks like a copy of a commercial release, so Vixi won't "
                              "download it. media_search shows where to get it legally.")
    year = md.get("year") or md.get("date")
    _, lic = ia_source(cols, md.get("licenseurl"), year, md.get("mediatype"))
    if lic:
        return lic
    if md.get("mediatype") == "texts" and ("gutenberg" in cs or str(md.get("possible-copyright-status") or "").upper()
                                            in ("NOT_IN_COPYRIGHT", "PUBLIC DOMAIN", "PUBLIC_DOMAIN")):
        return PD_US
    raise PermissionError("That Internet Archive item has no public-domain or open licence, so Vixi won't download it. "
                          "Use a media_search result, or show where to get it legally.")


def parse_archive(data: dict[str, Any], query: str) -> list[dict[str, Any]]:
    out = []
    for d in (data.get("response") or {}).get("docs") or []:
        ident = d.get("identifier")
        title = str(d.get("title") or ident or "")
        if not ident:
            continue
        if "trailer" in title.lower() and "trailer" not in query.lower():
            continue
        if RIP_RE.search(title) or RIP_RE.search(ident):
            continue
        cols = d.get("collection") or []
        cols = cols if isinstance(cols, list) else [cols]
        source, lic = ia_source(cols, d.get("licenseurl"), d.get("year"), d.get("mediatype"))
        if not lic and d.get("mediatype") == "texts" and "gutenberg" in {str(c).lower() for c in cols}:
            lic = PD_US
        if not lic:
            continue
        creator = d.get("creator")
        kind = {"movies": "movie", "audio": "music", "etree": "music", "texts": "book"}.get(d.get("mediatype"), "other")
        if source == "LibriVox":
            kind = "audiobook"
        fmts = [str(f).lower() for f in (d.get("format") or [])] if isinstance(d.get("format"), list) else []
        quality = 0.5 + (0.2 if any("mpeg4" in f or "h.264" in f for f in fmts) else 0) + (0.1 if any("flac" in f for f in fmts) else 0)
        out.append({
            "ref": f"ia:{ident}", "source": source, "title": title[:200], "kind": kind, "year": d.get("year"),
            "by": (creator[0] if isinstance(creator, list) and creator else creator),
            "size": core.human(d.get("item_size")) if d.get("item_size") else None,
            "popularity": f"{d.get('downloads') or 0} downloads", "license": lic,
            "page": f"https://archive.org/details/{ident}", "_pop": d.get("downloads") or 0, "_quality": quality,
        })
    return out


def search_archive(query: str, kind: str, limit: int) -> list[dict[str, Any]]:
    params = [("q", ia_query(strip_year(query), kind)), ("rows", str(limit)), ("page", "1"), ("output", "json"),
              ("sort[]", "downloads desc")]
    params += [("fl[]", f) for f in ("identifier", "title", "mediatype", "year", "downloads", "item_size", "creator",
                                    "licenseurl", "collection", "format")]
    return parse_archive(get_json("https://archive.org/advancedsearch.php?" + urllib.parse.urlencode(params)), query)


# ---------------------------------------------------------------------------------------------- Gutenberg
def parse_gutenberg(data: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    out = []
    for b in (data.get("results") or [])[:limit]:
        fm = b.get("formats") or {}
        if not any(k.startswith(("application/epub", "text/plain", "application/pdf")) for k in fm):
            continue
        if b.get("copyright") is True:
            continue
        authors = ", ".join(a.get("name", "") for a in b.get("authors") or [])
        out.append({
            "ref": f"gb:{b.get('id')}", "source": "Project Gutenberg", "title": str(b.get("title") or "")[:200],
            "kind": "book", "by": authors or None, "popularity": f"{b.get('download_count') or 0} downloads",
            "license": PD_US, "page": f"https://www.gutenberg.org/ebooks/{b.get('id')}", "format": "EPUB",
            "_pop": b.get("download_count") or 0, "_quality": 0.7,
        })
    return out


def parse_ia_gutenberg(data: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    """Gutenberg books from the Internet Archive's ``gutenberg`` collection (identifiers end in ``<book id>gut``)."""
    out, seen = [], set()
    for d in (data.get("response") or {}).get("docs") or []:
        m = re.search(r"(\d+)gut$", str(d.get("identifier") or ""))
        if not m or int(m.group(1)) in seen:
            continue
        book = int(m.group(1))
        seen.add(book)
        creator = d.get("creator")
        out.append({
            "ref": f"gb:{book}", "source": "Project Gutenberg", "title": str(d.get("title") or "")[:200], "kind": "book",
            "by": (creator[0] if isinstance(creator, list) and creator else creator) or None,
            "popularity": f"{d.get('downloads') or 0} downloads", "license": PD_US,
            "page": f"https://www.gutenberg.org/ebooks/{book}", "format": "EPUB",
            "_pop": d.get("downloads") or 0, "_quality": 0.7,
        })
    return out[:limit]


def _ia_collection_search(query: str, collection: str, limit: int) -> dict[str, Any]:
    title = strip_year(query).replace('"', " ").replace("(", " ").replace(")", " ")
    params = [("q", f"title:({title}) AND collection:({collection})"), ("rows", str(limit)), ("output", "json"),
              ("sort[]", "downloads desc")] + [("fl[]", f) for f in ("identifier", "title", "creator", "downloads", "year")]
    return get_json("https://archive.org/advancedsearch.php?" + urllib.parse.urlencode(params), timeout=15)


def _first_of(primary: Callable[[], list[dict[str, Any]]], fallback: Callable[[], list[dict[str, Any]]],
              wait_s: float) -> list[dict[str, Any]]:
    """``primary`` when it answers within ``wait_s`` with results, else ``fallback`` (both start at once)."""
    pool = cf.ThreadPoolExecutor(max_workers=2)
    try:
        p, f = pool.submit(primary), pool.submit(fallback)
        try:
            res = p.result(timeout=wait_s)
            if res:
                return res
        except Exception:  # noqa: BLE001 - slow or down: the fallback answers
            pass
        return f.result(timeout=20)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


def search_gutenberg(query: str, limit: int) -> list[dict[str, Any]]:
    # gutendex often takes 15-30 s and gutenberg.org answers 503 to servers: the Archive's mirror of the catalogue
    # answers when gutendex is slow.
    return _first_of(
        lambda: parse_gutenberg(get_json("https://gutendex.com/books/?" + urllib.parse.urlencode({"search": query}), timeout=12), limit),
        lambda: parse_ia_gutenberg(_ia_collection_search(query, "gutenberg", limit * 2), limit), 12)


# ---------------------------------------------------------------------------------------------- Standard Ebooks
_ATOM = {"a": "http://www.w3.org/2005/Atom"}
SE_LICENCE = {"name": "Public domain in the US (CC0 edition)", "url": "https://standardebooks.org/about#copyright", "attribution": False}


def parse_standard_ebooks(raw: bytes, limit: int) -> list[dict[str, Any]]:
    root = ET.fromstring(raw)
    out = []
    for e in root.findall("a:entry", _ATOM):
        url = (e.findtext("a:id", default="", namespaces=_ATOM) or "").strip()
        m = re.match(r"https://standardebooks\.org/ebooks/([\w\-]+(?:/[\w\-]+)+)$", url)
        if not m:
            continue
        epub = None
        for ln in e.findall("a:link", _ATOM):
            if ln.get("type") == "application/epub+zip" and "acquisition" in (ln.get("rel") or ""):
                epub = epub or {"href": ln.get("href"), "length": ln.get("length")}
                if "Recommended" in (ln.get("title") or ""):
                    epub = {"href": ln.get("href"), "length": ln.get("length")}
        if not epub:
            continue
        author = e.findtext("a:author/a:name", default="", namespaces=_ATOM)
        issued = e.findtext("{http://purl.org/dc/elements/1.1/}issued", default="")
        out.append({
            "ref": f"se:{m.group(1)}", "source": "Standard Ebooks", "title": (e.findtext("a:title", default="", namespaces=_ATOM) or "")[:200],
            "kind": "book", "by": author or None, "year": None, "format": "EPUB",
            "size": core.human(int(epub["length"])) if str(epub.get("length") or "").isdigit() else None,
            "license": SE_LICENCE,
            "page": url, "edition_issued": issued[:10] or None, "_quality": 1.0,
        })
    return out[: max(limit, 25)]  # the feed's own order is loose: ranking happens later


def search_standard_ebooks(query: str, limit: int) -> list[dict[str, Any]]:
    raw = get("https://standardebooks.org/feeds/opds/all?" + urllib.parse.urlencode({"query": query}),
              accept="application/atom+xml")
    return parse_standard_ebooks(raw, limit)


def standard_ebooks_epub(slug: str) -> str:
    if not re.fullmatch(r"[\w\-]+(?:/[\w\-]+)+", slug):
        raise ValueError("unknown Standard Ebooks book")
    parts = slug.split("/")
    return f"https://standardebooks.org/ebooks/{slug}/downloads/{'_'.join(parts)}.epub?source=download"


# ---------------------------------------------------------------------------------------------- Open Library
def parse_openlibrary(data: dict[str, Any], limit: int) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Public scans (downloadable, via their Internet Archive item) and borrowable / in-copyright works (for the
    where-to-read card)."""
    public, other = [], []
    for d in (data.get("docs") or [])[: limit * 2]:
        authors = d.get("author_name") or []
        base = {"title": str(d.get("title") or "")[:200], "by": authors[0] if authors else None,
                "year": d.get("first_publish_year"), "key": d.get("key"), "cover_i": d.get("cover_i"),
                "access": d.get("ebook_access"), "lending": d.get("lending_identifier_s") or d.get("lending_edition_s")}
        ia = d.get("ia") or []
        if d.get("ebook_access") == "public" and ia and d.get("public_scan_b") is not False:
            public.append({"ref": f"ia:{ia[0]}", "source": "Open Library", "kind": "book", "license": PD,
                           "page": f"https://openlibrary.org{d.get('key')}", "format": "scan (PDF/EPUB)",
                           "title": base["title"], "by": base["by"], "year": base["year"], "_quality": 0.4})
        else:
            other.append(base)
    return public[:limit], other


def search_openlibrary(query: str, limit: int) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    fields = "key,title,author_name,first_publish_year,ia,ebook_access,public_scan_b,cover_i,lending_edition_s,lending_identifier_s"
    url = "https://openlibrary.org/search.json?" + urllib.parse.urlencode({"q": query, "fields": fields, "limit": str(limit * 2)})
    return parse_openlibrary(get_json(url, timeout=25), limit)


# ---------------------------------------------------------------------------------------------- LibriVox
def parse_librivox(data: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    out = []
    for b in (data.get("books") or [])[:limit]:
        m = re.search(r"archive\.org/details/([\w.\-]+)", b.get("url_iarchive") or "")
        if not m:
            continue
        authors = ", ".join(f"{a.get('first_name', '')} {a.get('last_name', '')}".strip() for a in b.get("authors") or [])
        secs = int(b.get("totaltimesecs") or 0)
        out.append({
            "ref": f"ia:{m.group(1)}", "source": "LibriVox", "title": str(b.get("title") or "")[:200], "kind": "audiobook",
            "by": authors or None, "year": b.get("copyright_year"), "language": b.get("language"),
            "length": f"{secs // 3600} h {secs % 3600 // 60} min" if secs else b.get("totaltime"),
            "license": PD, "page": b.get("url_librivox"), "_quality": 0.8,
        })
    return out


def parse_ia_librivox(data: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    out = []
    for d in ((data.get("response") or {}).get("docs") or [])[:limit]:
        creator = d.get("creator")
        out.append({"ref": f"ia:{d['identifier']}", "source": "LibriVox", "title": str(d.get("title") or "")[:200],
                    "kind": "audiobook", "by": (creator[0] if isinstance(creator, list) and creator else creator) or None,
                    "license": PD, "page": f"https://archive.org/details/{d['identifier']}",
                    "_pop": d.get("downloads") or 0, "_quality": 0.8})
    return out


def search_librivox(query: str, limit: int) -> list[dict[str, Any]]:
    url = "https://librivox.org/api/feed/audiobooks/?" + urllib.parse.urlencode(
        {"title": "^" + strip_year(query), "format": "json", "extended": "1", "limit": str(limit)})

    def api() -> list[dict[str, Any]]:
        try:
            return parse_librivox(get_json(url, timeout=12), limit)
        except urllib.error.HTTPError as exc:  # 404 = no match
            if exc.code == 404:
                return []
            raise
    # The API matches title prefixes only ("Sherlock Holmes" misses "The Adventures of Sherlock Holmes") and is slow:
    # the Archive's librivoxaudio collection (every LibriVox book lives there) answers otherwise.
    return _first_of(api, lambda: parse_ia_librivox(_ia_collection_search(query, "librivoxaudio", limit), limit), 12)


# ---------------------------------------------------------------------------------------------- ccMixter
def parse_ccmixter(data: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    out = []
    for u in data[: limit * 2]:
        files = [f for f in u.get("files") or [] if (f.get("file_format_info") or {}).get("media-type") == "audio"
                 and str(f.get("download_url") or "").startswith("https://")]
        if not files:
            continue
        f = next((x for x in files if (x.get("file_format_info") or {}).get("default-ext") == "mp3"), files[0])
        lic = licence_from_name(u.get("license_name"), u.get("license_url"))
        if not lic:
            continue
        artist = u.get("user_real_name") or u.get("user_name")
        out.append({
            "ref": None, "source": "ccMixter", "title": str(u.get("upload_name") or "")[:200], "kind": "music",
            "by": artist, "size": core.human(f.get("file_rawsize")) if f.get("file_rawsize") else None,
            "license": lic, "page": u.get("file_page_url"),
            "attribution": f"\"{u.get('upload_name')}\" by {artist} (ccMixter), {lic['name']}" + (f" {lic['url']}" if lic.get("url") else ""),
            "_pop": u.get("upload_num_scores") or 0, "_quality": 0.5,
            # ccMixter answers 403 to a download without its own page as Referer (hotlink guard).
            "_download": {"urls": [f["download_url"]], "out": f.get("file_name") or "track.mp3",
                          "size": f.get("file_rawsize"), "referer": u.get("file_page_url")},
        })
    return out[:limit]


def search_ccmixter(query: str, limit: int) -> list[dict[str, Any]]:
    # f=js, not f=json: the json format echoes the whole body in an X-JSON header (over http.client's 64 KB line cap).
    url = "https://ccmixter.org/api/query?" + urllib.parse.urlencode({"f": "js", "search": query, "limit": str(limit * 2), "sort": "rank"})
    return parse_ccmixter(get_json(url, timeout=25), limit)


# ---------------------------------------------------------------------------------------------- Wikimedia Commons
def _strip_html(s: str | None) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def parse_commons(data: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    out = []
    pages = sorted(((data.get("query") or {}).get("pages") or {}).values(), key=lambda p: p.get("index", 0))
    for p in pages:
        info = (p.get("imageinfo") or [{}])[0]
        meta = info.get("extmetadata") or {}
        mime = str(info.get("mime") or "")
        # MIDI is a score, not a recording: no browser or phone plays it.
        kind = None if "midi" in mime else "movie" if mime.startswith("video/") else "music" if mime.startswith("audio/") else None
        url = str(info.get("url") or "").split("?")[0]
        if not kind or not url.startswith("https://upload.wikimedia.org/"):
            continue
        lic = licence_from_name((meta.get("LicenseShortName") or {}).get("value"), (meta.get("LicenseUrl") or {}).get("value"))
        if not lic:
            continue
        artist = _strip_html((meta.get("Artist") or {}).get("value"))[:120] or None
        name = str(p.get("title") or "").removeprefix("File:")
        title = (meta.get("ObjectName") or {}).get("value") or name.rsplit(".", 1)[0]
        size = info.get("size")
        out.append({
            "ref": None, "source": "Wikimedia Commons", "title": _strip_html(title)[:200], "kind": kind, "by": artist,
            "year": (re.search(r"\b(1[89]\d\d|20\d\d)\b", _strip_html((meta.get("DateTimeOriginal") or {}).get("value"))) or [None])[0],
            "size": core.human(size) if size else None,
            "length": f"{int(info['duration']) // 60} min" if info.get("duration") else None,
            "license": lic, "page": info.get("descriptionurl"),
            "attribution": f"{_strip_html(title)}" + (f" by {artist}" if artist else "") + f", Wikimedia Commons, {lic['name']}",
            "_quality": 0.6 + (0.2 if (info.get("height") or 0) >= 720 else 0),
            "_download": {"commons": name, "urls": [url], "out": name, "size": size},
        })
    return out[:limit]


def search_commons(query: str, kind: str, limit: int) -> list[dict[str, Any]]:
    ft = {"movie": "filetype:video", "music": "filetype:audio"}.get(kind, "filetype:video|audio")
    params = {"action": "query", "format": "json", "generator": "search", "gsrnamespace": "6",
              "gsrsearch": f"{query} {ft}", "gsrlimit": str(limit), "prop": "imageinfo",
              "iiprop": "url|size|mime|extmetadata", "iiextmetadatafilter": "LicenseShortName|LicenseUrl|Artist|ObjectName|DateTimeOriginal"}
    return parse_commons(get_json("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(params)), limit)


def commons_best_url(name: str, original: str, size: int | None) -> tuple[str, int | None]:
    """A big Commons video: its 1080p/720p VP9 derivative instead of a multi-GB original."""
    if not size or size < 1500 * core.MiB or core.ext_of(name) not in ("webm", "ogv", "mpg", "mpeg"):
        return original, size
    try:
        data = get_json("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(
            {"action": "query", "format": "json", "titles": f"File:{name}", "prop": "videoinfo", "viprop": "derivatives"}))
        derivs = [x for p in data["query"]["pages"].values() for x in p["videoinfo"][0]["derivatives"]]
    except Exception:  # noqa: BLE001
        return original, size
    for key in ("1080p.vp9.webm", "720p.vp9.webm", "480p.vp9.webm"):
        for x in derivs:
            if x.get("transcodekey") == key and str(x.get("src", "")).startswith("https://upload.wikimedia.org/"):
                return x["src"], None
    return original, size


# ---------------------------------------------------------------------------------------------- Jamendo (key)
def parse_jamendo(data: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    out = []
    for t in (data.get("results") or [])[:limit]:
        audio = t.get("audiodownload") if t.get("audiodownload_allowed", True) else None
        if not audio or not str(audio).startswith("https://"):
            continue
        lic = licence_from_url(t.get("license_ccurl"))
        if not lic:
            continue
        out.append({
            "ref": None, "source": "Jamendo", "title": str(t.get("name") or "")[:200], "kind": "music",
            "by": t.get("artist_name"), "year": str(t.get("releasedate") or "")[:4] or None, "license": lic,
            "page": t.get("shareurl"), "length": f"{int(t.get('duration') or 0) // 60}:{int(t.get('duration') or 0) % 60:02d}",
            "attribution": f"\"{t.get('name')}\" by {t.get('artist_name')} (Jamendo), {lic['name']}",
            "_quality": 0.6, "_download": {"urls": [audio], "out": f"{t.get('artist_name')} - {t.get('name')}.mp3"},
        })
    return out


def search_jamendo(query: str, limit: int, client_id: str) -> list[dict[str, Any]]:
    params = {"client_id": client_id, "format": "json", "limit": str(limit), "search": query, "audiodlformat": "mp32",
              "include": "licenses"}
    return parse_jamendo(get_json("https://api.jamendo.com/v3.0/tracks/?" + urllib.parse.urlencode(params)), limit)


# ---------------------------------------------------------------------------------------------- copyrighted titles
PD_YEAR_US = time.gmtime().tm_year - 95  # US: works published before this year are public domain
FILM_WORDS = ("film", "movie", "television series", "tv series", "miniseries", "animated series", "documentary")
Q_PUBLIC_DOMAIN = "Q19652"
Q_US = "Q30"


def _claims(e: dict[str, Any], prop: str) -> list[Any]:
    out = []
    for c in (e.get("claims") or {}).get(prop) or []:
        v = ((c.get("mainsnak") or {}).get("datavalue") or {}).get("value")
        if v is not None and c.get("rank") != "deprecated":
            out.append(v)
    return out


def pick_wikidata(search: dict[str, Any], query: str) -> str | None:
    best, best_s = None, 0.0
    for x in search.get("search") or []:
        desc = str(x.get("description") or "").lower()
        if not any(w in desc for w in FILM_WORDS):
            continue
        s = similarity(query, x.get("label") or "")
        y = year_in(query)
        if y and str(y) in desc:
            s += 0.2
        if s > best_s:
            best, best_s = x.get("id"), s
    return best if best_s >= 0.6 else None


def parse_wikidata_film(e: dict[str, Any]) -> dict[str, Any]:
    years = sorted(int(str(v.get("time", "+0"))[1:5]) for v in _claims(e, "P577") if isinstance(v, dict) and v.get("time"))
    year = years[0] if years else None
    pd = bool(year and year < PD_YEAR_US)
    for c in (e.get("claims") or {}).get("P6216") or []:
        v = ((c.get("mainsnak") or {}).get("datavalue") or {}).get("value") or {}
        quals = [q.get("datavalue", {}).get("value", {}).get("id") for q in (c.get("qualifiers") or {}).get("P1001", [])]
        if v.get("id") == Q_PUBLIC_DOMAIN and (not quals or Q_US in quals):
            pd = True
    yt = [v for v in _claims(e, "P1651") if isinstance(v, str) and re.fullmatch(r"[\w-]{11}", v)]
    labels = e.get("labels") or {}
    enwiki = ((e.get("sitelinks") or {}).get("enwiki") or {}).get("title")
    # Many items now carry their name only as the language-neutral "mul" label.
    label = (labels.get("en") or labels.get("mul") or {}).get("value") or (re.sub(r" \((?:\d{4} )?film\)$", "", enwiki) if enwiki else None)
    return {"title": label, "year": year, "public_domain": pd, "youtube": yt[0] if yt else None,
            "imdb": (_claims(e, "P345") or [None])[0], "tmdb": (_claims(e, "P4947") or [None])[0],
            "enwiki": ((e.get("sitelinks") or {}).get("enwiki") or {}).get("title"),
            "description": ((e.get("descriptions") or {}).get("en") or {}).get("value")}


def parse_wikipedia_summary(d: dict[str, Any]) -> dict[str, Any]:
    img = (d.get("originalimage") or d.get("thumbnail") or {}).get("source")
    return {"synopsis": d.get("extract"), "image": img, "page": ((d.get("content_urls") or {}).get("desktop") or {}).get("page")}


def lookup_film(query: str) -> dict[str, Any] | None:
    q = strip_year(query)
    search = get_json("https://www.wikidata.org/w/api.php?" + urllib.parse.urlencode(
        {"action": "wbsearchentities", "search": q, "language": "en", "type": "item", "limit": "7", "format": "json"}))
    qid = pick_wikidata(search, query)
    if not qid:
        return None
    ent = get_json("https://www.wikidata.org/w/api.php?" + urllib.parse.urlencode(
        {"action": "wbgetentities", "ids": qid, "props": "claims|sitelinks|labels|descriptions", "languages": "en|mul",
         "sitefilter": "enwiki", "format": "json"}))["entities"][qid]
    film = parse_wikidata_film(ent)
    film["kind"] = "movie"
    if film.get("enwiki"):
        try:
            film.update({k: v for k, v in parse_wikipedia_summary(get_json(
                "https://en.wikipedia.org/api/rest_v1/page/summary/" + urllib.parse.quote(film["enwiki"].replace(" ", "_")))).items() if v})
        except Exception:  # noqa: BLE001 - the card works without a synopsis
            pass
    key = os.environ.get("TMDB_API_KEY", "").strip()
    if key and film.get("tmdb"):
        try:
            film.update(tmdb_details(str(film["tmdb"]), key))
        except Exception:  # noqa: BLE001
            pass
    return film


def tmdb_details(tmdb_id: str, key: str, region: str = "US") -> dict[str, Any]:
    base = f"https://api.themoviedb.org/3/movie/{urllib.parse.quote(tmdb_id)}"
    d = get_json(f"{base}?" + urllib.parse.urlencode({"api_key": key, "append_to_response": "videos,watch/providers"}))
    out: dict[str, Any] = {}
    if d.get("poster_path"):
        out["image"] = f"https://image.tmdb.org/t/p/w500{d['poster_path']}"
    if d.get("overview"):
        out["synopsis"] = d["overview"]
    for v in (d.get("videos") or {}).get("results") or []:
        if v.get("site") == "YouTube" and v.get("type") == "Trailer" and re.fullmatch(r"[\w-]{11}", str(v.get("key"))):
            out["youtube"] = v["key"]
            break
    prov = ((d.get("watch/providers") or {}).get("results") or {}).get(region) or {}
    if prov.get("link"):
        out["providers"] = [{"name": p.get("provider_name"), "type": t} for t in ("flatrate", "free", "ads", "rent", "buy")
                            for p in prov.get(t) or []][:8]
        out["justwatch"] = prov["link"]
    return out


def lookup_book(other: list[dict[str, Any]], query: str) -> dict[str, Any] | None:
    def score(b: dict[str, Any]) -> float:
        return max(similarity(query, f"{b['title']} {b.get('by') or ''}"), name_score(query, b["title"], b.get("by")))
    best = max(other, key=score, default=None)
    if not best or score(best) < 0.55:
        return None
    year = best.get("year")
    return {"kind": "book", "title": best["title"], "by": best.get("by"), "year": year,
            "public_domain": bool(year and year < PD_YEAR_US and best.get("access") in ("public",)),
            "image": f"https://covers.openlibrary.org/b/id/{best['cover_i']}-L.jpg" if best.get("cover_i") else None,
            "page": f"https://openlibrary.org{best['key']}" if best.get("key") else None,
            "borrowable": best.get("access") == "borrowable"}


def parse_musicbrainz(data: dict[str, Any], query: str) -> dict[str, Any] | None:
    best, best_s = None, 0.0
    for rg in data.get("release-groups") or []:
        artist = " ".join(a.get("name", "") for a in rg.get("artist-credit") or [] if isinstance(a, dict))
        s = max(similarity(query, rg.get("title") or "", True), similarity(query, f"{rg.get('title')} {artist}", True))
        if int(rg.get("score") or 0) >= 80 and s > best_s:
            best, best_s = (rg, artist), s
    if not best or best_s < 0.6:
        return None
    rg, artist = best
    return {"kind": "music", "title": rg.get("title"), "by": artist or None,
            "year": str(rg.get("first-release-date") or "")[:4] or None, "type": rg.get("primary-type"),
            "image": f"https://coverartarchive.org/release-group/{rg['id']}/front-500", "public_domain": False,
            "page": f"https://musicbrainz.org/release-group/{rg['id']}"}


def lookup_music(query: str) -> dict[str, Any] | None:
    # The year stays: album titles are often one ("1989", "1999", "2112").
    url = "https://musicbrainz.org/ws/2/release-group/?" + urllib.parse.urlencode({"query": query, "fmt": "json", "limit": "5"})
    return parse_musicbrainz(get_json(url, timeout=15), query)


def provider_links(meta: dict[str, Any]) -> list[dict[str, str]]:
    """Legal places to watch / listen / read (search deep links; no account or key needed)."""
    t = " ".join(str(x) for x in (meta.get("title"), meta.get("year") if meta.get("kind") == "movie" else meta.get("by")) if x)
    q = urllib.parse.quote(t)
    qp = urllib.parse.quote_plus(t)
    kind = meta.get("kind")
    if kind == "movie":
        links = [{"name": "JustWatch (where it streams)", "url": meta.get("justwatch") or f"https://www.justwatch.com/us/search?q={qp}"},
                 {"name": "Apple TV", "url": f"https://tv.apple.com/search?term={qp}"},
                 {"name": "Prime Video", "url": f"https://www.amazon.com/s?k={qp}&i=instant-video"},
                 {"name": "Kanopy (free with a library card)", "url": f"https://www.kanopy.com/en/search?query={q}"},
                 {"name": "Hoopla (free with a library card)", "url": f"https://www.hoopladigital.com/search?q={qp}"}]
    elif kind == "music":
        links = [{"name": "Spotify", "url": f"https://open.spotify.com/search/{q}"},
                 {"name": "Apple Music", "url": f"https://music.apple.com/us/search?term={qp}"},
                 {"name": "YouTube Music", "url": f"https://music.youtube.com/search?q={qp}"},
                 {"name": "Bandcamp", "url": f"https://bandcamp.com/search?q={qp}"}]
    else:
        links = []
        if meta.get("borrowable") and meta.get("page"):
            links.append({"name": "Borrow free from Open Library", "url": meta["page"]})
        links += [{"name": "Libby / OverDrive (free with a library card)", "url": f"https://www.overdrive.com/search?q={qp}"},
                  {"name": "Google Play Books", "url": f"https://play.google.com/store/search?q={qp}&c=books"},
                  {"name": "Apple Books", "url": f"https://books.apple.com/us/search?term={qp}"},
                  {"name": "Bookshop.org", "url": f"https://bookshop.org/search?keywords={qp}"}]
    return links


def build_card(meta: dict[str, Any]) -> dict[str, Any]:
    kind = meta.get("kind") or "movie"
    t = " ".join(str(x) for x in (meta.get("title"), meta.get("year")) if x)
    trailer = None
    if meta.get("youtube"):
        trailer = {"youtube": meta["youtube"], "url": f"https://www.youtube.com/watch?v={meta['youtube']}"}
    elif kind == "movie":
        trailer = {"url": f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(t + ' trailer')}"}
    return {"kind": kind, "title": meta.get("title"), "year": meta.get("year"), "by": meta.get("by"),
            "synopsis": (meta.get("synopsis") or meta.get("description") or "")[:900] or None,
            "image": meta.get("image"), "trailer": trailer, "links": provider_links(meta),
            "providers": meta.get("providers"), "page": meta.get("page"), "imdb": meta.get("imdb"),
            "verb": {"movie": "watch", "music": "listen"}.get(kind, "read")}


SearchFn = Callable[[], list[dict[str, Any]]]
