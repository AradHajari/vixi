"""Media finder: find a movie, music, audiobook or book that may legally be downloaded, fetch it on the user's Vixi and
give it to them as a playable card; for copyrighted titles, a "where to watch / listen / read" card instead.

Tools (toolset hermes_cloud_media, docs/MEDIA.md):
- ``media_search(query, kind?, source?, limit?)``: legal catalogs (media_sources.py: Internet Archive curated and openly
  licensed collections, Gutenberg, Standard Ebooks, Open Library public scans, LibriVox, Wikimedia Commons, ccMixter,
  Jamendo with a key), ranked best legal match first, each with its licence. A copyrighted title gets
  ``where_to`` (a ``hermes-title:`` card) and no download. Staging only: the owner's Torznab indexer when configured.
- ``media_get(ref, wait_s?)``: background download with aria2 into ``$HERMES_HOME/media/jobs/<job>/dl``. Large Internet
  Archive items come from the item's own torrent (archive.org web seeds) with an HTTP fallback. Returns at once with a
  live ``hermes-download:`` card (progress, cancel, a player once enough is buffered) that turns into the file cards.
  Staging only: a magnet / http(s) / .torrent link the user gives.
- ``media_status(job, wait_s?)``, ``media_cancel(job)``, ``media_list()``.

Gate (media_core.mode): ``legal`` on production (legal catalogs only), ``full`` on staging, ``VIXI_MEDIA=0`` off.
Stdlib only; every failure is a model-visible ``{ok: false, error}``.
"""
from __future__ import annotations

import concurrent.futures as cf
import hashlib
import ipaddress
import json
import logging
import os
import re
import secrets
import shutil
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from . import client
from . import media_core as core
from . import media_sources as src

log = logging.getLogger(__name__)

TOOLSET = "hermes_cloud_media"
MAX_REFS = 500
WAIT_MAX_S = 300  # upstream cuts a tool call at 420 s
KIND_CAT = {"movie": "2000", "music": "3000", "book": "7000", "audiobook": "3030"}
LEGAL_PREFIXES = ("ia:", "gb:", "se:", "cc:", "wc:", "jm:")
MAX_POSTER_BYTES = 3 * 1024 * 1024
#: Downloads running (or converting) at once on one Vixi: each is an aria2 or ffmpeg with its own disk and CPU budget.
MAX_ACTIVE_JOBS = 3
# Back-compat names (tests, other modules).
MAX_JOB_BYTES = core.MAX_JOB_BYTES
VIDEO_EXT, AUDIO_EXT, BOOK_EXT, SUB_EXT = core.VIDEO_EXT, core.AUDIO_EXT, core.BOOK_EXT, core.SUB_EXT
parse_progress = core.parse_progress


def enabled() -> bool:
    return core.mode() != "off"


def home() -> Path:
    return core.home()


def media_root() -> Path:
    return core.media_root()


def jobs_root() -> Path:
    return core.jobs_root()


def _err(code: str, message: str, **extra: Any) -> str:
    return json.dumps({"ok": False, "error": {"code": code, "message": message}, **extra})


_human = core.human
_ext = core.ext_of
_get = src.get
_get_json = src.get_json


# ---------------------------------------------------------------------------------------------- refs
def _refs_path() -> Path:
    return media_root() / "refs.json"


def _remember_ref(entry: dict[str, Any], prefix: str = "tz:") -> str:
    key = entry.get("link") or json.dumps(entry.get("urls") or entry, sort_keys=True)
    ref = prefix + hashlib.sha1(key.encode()).hexdigest()[:12]
    p = _refs_path()
    try:
        refs = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        refs = {}
    refs[ref] = entry
    if len(refs) > MAX_REFS:
        refs = dict(list(refs.items())[-MAX_REFS:])
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(refs), encoding="utf-8")
    os.replace(tmp, p)
    return ref


def _lookup_ref(ref: str) -> dict[str, Any] | None:
    try:
        return json.loads(_refs_path().read_text(encoding="utf-8")).get(ref)
    except (OSError, ValueError):
        return None


# ---------------------------------------------------------------------------------------------- Torznab (owner, staging)
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a: Any, **k: Any) -> None:  # noqa: D401
        return None


def _fetch_torrent_link(url: str, dest: Path) -> str:
    """A Torznab download link: a .torrent body (saved to ``dest``, its path returned) or a redirect to a magnet."""
    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(url, headers={"User-Agent": core.UA})
    try:
        with opener.open(req, timeout=src.HTTP_TIMEOUT) as r:
            body = r.read(16 << 20)
    except urllib.error.HTTPError as exc:
        loc = exc.headers.get("Location") if exc.headers else None
        if exc.code in (301, 302, 303, 307, 308) and loc:
            if loc.startswith("magnet:"):
                return loc
            return _fetch_torrent_link(urllib.parse.urljoin(url, loc), dest)
        raise
    if body[:1] != b"d":
        raise ValueError("the indexer link did not return a torrent file")
    dest.write_bytes(body)
    return str(dest)


def _torznab_config() -> dict[str, str] | None:
    url = os.environ.get("VIXI_TORZNAB_URL", "").strip()
    key = os.environ.get("VIXI_TORZNAB_KEY", "").strip()
    if not url:
        try:
            cfg = json.loads((media_root() / "torznab.json").read_text(encoding="utf-8"))
            url, key = str(cfg.get("url") or "").strip(), str(cfg.get("apikey") or "").strip()
        except (OSError, ValueError, AttributeError):
            return None
    return {"url": url, "apikey": key} if url.startswith(("http://", "https://")) else None


def search_torznab(query: str, kind: str, limit: int, cfg: dict[str, str]) -> list[dict[str, Any]]:
    params = {"t": "search", "q": query, "limit": str(limit)}
    if cfg.get("apikey"):
        params["apikey"] = cfg["apikey"]
    if kind in KIND_CAT:
        params["cat"] = KIND_CAT[kind]
    sep = "&" if "?" in cfg["url"] else "?"
    root = ET.fromstring(_get(cfg["url"] + sep + urllib.parse.urlencode(params), timeout=30))
    ns = {"tz": "http://torznab.com/schemas/2015/feed"}
    out = []
    for it in root.iter("item"):
        attrs = {a.get("name"): a.get("value") for a in it.findall("tz:attr", ns)}
        link = attrs.get("magneturl") or (it.findtext("link") or "").strip()
        enc = it.find("enclosure")
        if not link and enc is not None:
            link = enc.get("url") or ""
        if not link:
            continue
        size = it.findtext("size") or (enc.get("length") if enc is not None else None) or attrs.get("size")
        seeders = attrs.get("seeders")
        out.append({
            "ref": _remember_ref({"type": "link", "link": link, "title": it.findtext("title") or "",
                                  "size": int(size) if str(size or "").isdigit() else None}),
            "source": (it.findtext("jackettindexer") or it.findtext("prowlarrindexer") or "indexer").strip(),
            "title": (it.findtext("title") or "")[:200], "kind": kind if kind in KIND_CAT else "other",
            "size": _human(int(size)) if str(size or "").isdigit() else None,
            "popularity": f"{seeders} seeders" if seeders is not None else None,
            "license": {"name": "unknown (owner's indexer)", "url": None},
            "_seeders": int(seeders) if str(seeders or "").isdigit() else -1,
        })
    out.sort(key=lambda r: r.pop("_seeders"), reverse=True)
    for r in out:
        r.pop("_seeders", None)
    return out[:limit]


# ---------------------------------------------------------------------------------------------- resolve a ref → downloads
def _ia_files(ident: str) -> tuple[list[dict[str, Any]], str, str, list[dict[str, Any]], dict[str, Any]]:
    """Best files of an archive.org item (one video, mp4 first; an album's tracks; or one book file), the item's
    file list (for its ``_archive.torrent``) and its licence. Any identifier can arrive as ``ia:…``, so the item itself
    must be public domain or openly licensed (media_sources.ia_permitted), not only search results."""
    meta = _get_json(f"https://archive.org/metadata/{urllib.parse.quote(ident)}", timeout=30)
    files = meta.get("files") or []
    if not files:
        raise ValueError("that Internet Archive item does not exist or is not available")
    md = {"identifier": ident, **(meta.get("metadata") or {})}
    licence = src.ia_permitted(md)
    mediatype = md.get("mediatype") or ""
    title = str(md.get("title") or ident)
    server_base = f"https://archive.org/download/{urllib.parse.quote(ident)}/"

    def entry(f: dict[str, Any]) -> dict[str, Any]:
        name = f["name"]
        return {"name": name, "url": server_base + urllib.parse.quote(name), "out": _safe_out(name.replace("/", "_")),
                "size": int(f["size"]) if str(f.get("size") or "").isdigit() else None}

    usable = [f for f in files if f.get("name") and not str(f.get("format", "")).lower().startswith(("metadata", "item tile", "archive bittorrent", "thumbnail"))
              and f.get("private") != "true" and ".thumbs/" not in f["name"]]
    by_ext: dict[str, list[dict[str, Any]]] = {}
    for f in usable:
        by_ext.setdefault(_ext(f["name"]), []).append(f)
    size_of = lambda f: int(f.get("size") or 0)  # noqa: E731
    if mediatype == "movies" or any(e in by_ext for e in ("mp4", "mkv", "webm")):
        for exts in (("mp4", "m4v"), ("webm",), ("mkv", "mov", "ogv", "avi", "mpg", "mpeg")):
            cands = [f for e in exts for f in by_ext.get(e, [])]
            if cands:
                return [entry(max(cands, key=size_of))], title, "movie", files, licence
    if mediatype in ("audio", "etree") or any(e in by_ext for e in ("mp3", "flac")):
        for exts in (("mp3",), ("m4a", "ogg", "opus"), ("flac",)):
            cands = sorted((f for e in exts for f in by_ext.get(e, [])), key=lambda f: (str(f.get("track") or "").zfill(4), f["name"]))
            # One encoding per track: IA keeps the upload plus VBR / 64kb derivatives of every song.
            best: dict[str, dict[str, Any]] = {}
            rank = lambda f: (str(f.get("format", "")).upper() == "VBR MP3", f.get("source") == "original", size_of(f))  # noqa: E731
            for f in cands:
                stem = re.sub(r"_(vbr|64kb|128kb|256kb|320kb)$", "", f["name"].rsplit(".", 1)[0], flags=re.I)
                if stem not in best or rank(f) > rank(best[stem]):
                    best[stem] = f
            cands = [f for f in cands if f in best.values()]
            if cands:
                return [entry(f) for f in cands[:core.MAX_AUDIO_TRACKS]], title, "music", files, licence
    for exts in (("epub",), ("pdf",), ("mobi", "azw3", "djvu", "cbz"), ("txt",)):
        cands = [f for e in exts for f in by_ext.get(e, [])]
        if cands:
            return [entry(max(cands, key=size_of))], title, "book", files, licence
    raise ValueError("that Internet Archive item has no downloadable movie, audio or book file")


def ia_torrent_plan(ident: str, chosen: list[dict[str, Any]], torrent: bytes) -> dict[str, Any]:
    """aria2 options for the item's own torrent: the chosen files' 1-based indices, their paths and the stream record."""
    lay = core.torrent_layout(torrent)
    index = {f["path"].split("/", 1)[1] if "/" in f["path"] else f["path"]: (i + 1, f) for i, f in enumerate(lay["files"])}
    sel, want = [], []
    for c in chosen:
        hit = index.get(c["name"])
        if not hit:
            raise ValueError(f"{c['name']} is not in the item's torrent (it may be out of date)")
        sel.append(hit[0])
        want.append(hit[1]["path"])
    stream = core.stream_entry(lay, want[0]) if core.ext_of(want[0]) in (core.VIDEO_EXT | core.AUDIO_EXT) else None
    return {"select": ",".join(str(i) for i in sel), "want": want, "stream": stream, "webseeds": lay["webseeds"]}


def _ia_attribution(title: str, licence: dict[str, Any], ident: str) -> str | None:
    """The credit line a CC BY item asks for (title, item page, licence)."""
    if not licence.get("attribution"):
        return None
    return f"\"{title}\" (https://archive.org/details/{ident}), {licence['name']}" + (f" {licence['url']}" if licence.get("url") else "")


# Same bytes on these two for pg<id>.epub (the illustrated -images-3 copies differ between mirrors and are ~40x bigger).
GB_MIRRORS = ("https://aleph.pglaf.org", "https://gutenberg.pglaf.org")


def _gb_files(book_id: str) -> tuple[list[dict[str, Any]], str, str]:
    """A Gutenberg EPUB from the PGLAF mirrors (www.gutenberg.org often answers 503 to servers); tab-separated URIs are
    mirrors of one file for aria2, tried in turn."""
    if not book_id.isdigit():
        raise ValueError("unknown Gutenberg book")
    title = f"gutenberg-{book_id}"
    try:
        title = str(_get_json(f"https://gutendex.com/books/{book_id}/", timeout=10).get("title") or title)
    except Exception:  # noqa: BLE001 - the title is only the file name
        pass
    safe = re.sub(r"[^\w\- ]+", "", title)[:80].strip() or f"gutenberg-{book_id}"
    uris = "\t".join(f"{m}/cache/epub/{book_id}/pg{book_id}.epub" for m in GB_MIRRORS)
    return [{"url": uris, "out": f"{safe}.epub", "size": None}], title, "book"


def _safe_out(name: str) -> str:
    """A file name for aria2's ``out=``: no separators and no control characters (a newline would start a new option
    line in aria2's input file, e.g. ``dir=``)."""
    return re.sub(r"[/\\\x00-\x1f\x7f]+", "_", name).strip(". ")[:180] or "download"


def _input_url(url: str) -> str:
    """A URL for aria2's input file: no whitespace or control characters (they would split or add option lines).
    Tabs are aria2's own separator between mirrors of one file."""
    if not url or re.search(r"[\x00-\x08\x0a-\x20\x7f]", url):
        raise ValueError("that download link is malformed")
    return url


def _public_url(url: str) -> str:
    """A user-supplied http(s) URL whose host resolves only to public addresses: never this instance, its sidecars,
    the cloud metadata service or a private network (SSRF). aria2 follows redirects itself, so this guards the
    first hop only; the download still runs as the user, on their own Vixi."""
    u = urllib.parse.urlparse(url)
    host = u.hostname or ""
    if u.scheme not in ("http", "https") or not host or u.username or u.password:
        raise ValueError("pass a plain http(s) link")
    try:
        port = u.port or (443 if u.scheme == "https" else 80)
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, ValueError, UnicodeError) as exc:
        raise ValueError(f"could not resolve {host}") from exc
    for info in infos:
        ip = ipaddress.ip_address(str(info[4][0]).split("%", 1)[0])
        if not ip.is_global or ip.is_multicast:
            raise PermissionError("That link points at a private or local address; only public links can be downloaded.")
    return _input_url(url)


def _http_stream(out: str, size: int | None, kind: str) -> dict[str, Any] | None:
    if kind == "book" or core.ext_of(out) not in (core.VIDEO_EXT | core.AUDIO_EXT):
        return None
    return {"path": out, "length": size or 0, "offset": 0, "control": out + ".aria2"}


def resolve(target: str, d: Path, mode: str) -> dict[str, Any]:
    """What to download for ``target``: ``{title, kind, size, legal, source, license, plan, want, stream, fallback}``."""
    if target.startswith(LEGAL_PREFIXES):
        return _resolve_legal(target, d)
    if not target.startswith(("tz:", "magnet:?", "http://", "https://")):
        raise ValueError("pass a ref from media_search" + (", a magnet link or an http(s) link" if mode == "full" else ""))
    if mode != "full":
        raise PermissionError("On this Vixi I can only download public-domain and openly licensed media from the catalogs "
                              "media_search uses; links and magnets you give me are not supported here.")
    if target.startswith("tz:"):
        entry = _lookup_ref(target)
        if not entry:
            raise ValueError("that result expired: search again")
        link = entry["link"]
        uri = link if link.startswith("magnet:") else _fetch_torrent_link(link, d / "meta.torrent")
        return {"title": entry.get("title") or target, "kind": "other", "size": entry.get("size"), "legal": False,
                "source": "indexer", "plan": {"uris": [uri]}}
    if target.startswith("magnet:?"):
        _input_url(target)
        dn = urllib.parse.parse_qs(target[8:]).get("dn")
        return {"title": dn[0] if dn else "magnet download", "kind": "other", "size": None, "legal": False,
                "source": "your link", "plan": {"uris": [target]}}
    if target.startswith(("http://", "https://")):
        target = _public_url(target)
        title = urllib.parse.unquote(urllib.parse.urlparse(target).path.rsplit("/", 1)[-1]) or target
        out = _safe_out(title)
        kind = "movie" if core.ext_of(out) in core.VIDEO_EXT else "music" if core.ext_of(out) in core.AUDIO_EXT else "other"
        return {"title": title, "kind": kind, "size": None, "legal": False, "source": "your link",
                "plan": {"uris": [target]}, "stream": None if out.endswith(".torrent") else _http_stream(out, None, kind)}
    raise ValueError("pass a ref from media_search" + (", a magnet link or an http(s) link" if mode == "full" else ""))


def _resolve_legal(target: str, d: Path) -> dict[str, Any]:
    if target.startswith("ia:"):
        ident = target[3:]
        files, title, kind, all_files, licence = _ia_files(ident)
        lines: list[str] = []
        for f in files:
            lines += [f["url"], f"  out={f['out']}"]
        size = sum(f["size"] or 0 for f in files) or None
        stream = _http_stream(files[0]["out"], files[0]["size"], kind)
        res = {"title": title, "kind": kind, "size": size, "legal": True, "source": "Internet Archive",
               "license": licence, "attribution": _ia_attribution(title, licence, ident), "plan": {"input": lines}, "want": [f["out"] for f in files], "stream": stream}
        tname = f"{ident}_archive.torrent"
        if size and size >= core.TORRENT_MIN_BYTES and any(f.get("name") == tname for f in all_files):
            try:
                raw = _get(f"https://archive.org/download/{urllib.parse.quote(ident)}/{urllib.parse.quote(tname)}", timeout=30, limit=16 << 20)
                raw = core.ia_torrent_webseed(raw)
                tp = ia_torrent_plan(ident, files, raw)
                (d / "item.torrent").write_bytes(raw)
                res.update(plan={"torrent": str(d / "item.torrent"), "select": tp["select"]}, want=tp["want"],
                           stream=tp["stream"], fallback=lines, fallback_stream=stream, fallback_want=res["want"])
            except Exception as exc:  # noqa: BLE001 - the torrent is an optimisation: plain HTTP works
                log.info("media: no torrent for %s: %s", ident, exc)
        return res
    if target.startswith("gb:"):
        files, title, kind = _gb_files(target[3:])
        lines = []
        for f in files:  # Gutenberg answers 503 to parallel range requests: one connection
            lines += [f["url"], f"  out={f['out']}", "  split=1", "  max-connection-per-server=1"]
        return {"title": title, "kind": kind, "size": None, "legal": True, "source": "Project Gutenberg",
                "license": src.PD_US, "plan": {"input": lines}, "want": [files[0]["out"]]}
    if target.startswith("se:"):
        slug = target[3:]
        url = src.standard_ebooks_epub(slug)
        out = _safe_out(slug.replace("/", "_") + ".epub")
        return {"title": slug.split("/")[-1].replace("-", " ").title(), "kind": "book", "size": None, "legal": True,
                "source": "Standard Ebooks", "license": src.SE_LICENCE, "plan": {"input": [url, f"  out={out}", "  split=1"]}, "want": [out]}
    entry = _lookup_ref(target)
    if not entry or entry.get("type") != "legal":
        raise ValueError("that result expired: search again")
    urls = [_input_url(str(u)) for u in entry.get("urls") or [] if str(u).startswith("https://")]
    if not urls:
        raise ValueError("that result has no download link")
    size = entry.get("size")
    if entry.get("commons"):
        best, size = src.commons_best_url(entry["commons"], urls[0], size)
        urls = [best]
    out = _safe_out(entry.get("out") or urls[0].rsplit("/", 1)[-1])
    if core.ext_of(urls[0]) != core.ext_of(out) and core.ext_of(urls[0]) in (core.VIDEO_EXT | core.AUDIO_EXT):
        out = f"{out.rsplit('.', 1)[0]}.{core.ext_of(urls[0])}"
    kind = entry.get("kind") or "other"
    lines = [urls[0], f"  out={out}"]
    if str(entry.get("referer") or "").startswith("https://"):
        lines.append(f"  referer={_input_url(entry['referer'])}")
    return {"title": entry.get("title") or out, "kind": kind, "size": size, "legal": True, "source": entry.get("source"),
            "license": entry.get("license"), "attribution": entry.get("attribution"),
            "plan": {"input": lines}, "want": [out], "stream": _http_stream(out, size, kind)}


# ---------------------------------------------------------------------------------------------- jobs
def start_job(target: str, *, session_id: str | None) -> dict[str, Any]:
    """Resolve ``target`` (a search ref, or on staging a magnet / URL) and start aria2 in the background."""
    core.sweep()
    if _active_jobs() >= MAX_ACTIVE_JOBS:
        raise ValueError(f"{MAX_ACTIVE_JOBS} downloads are already running on this Vixi; wait for one to finish or "
                         "cancel one (media_list, media_cancel)")
    job_id = "m_" + secrets.token_hex(5)
    d = jobs_root() / job_id
    (d / "dl").mkdir(parents=True)
    try:
        r = resolve(target, d, core.mode())
        size = r.get("size")
        if size and size > core.MAX_JOB_BYTES:
            raise ValueError(f"that is {_human(size)}; the limit is {_human(core.MAX_JOB_BYTES)}")
        if size and size > core.free_bytes() - core.KEEP_FREE_BYTES:
            raise ValueError(f"not enough free space on your Vixi for {_human(size)} "
                             f"({_human(max(0, core.free_bytes() - core.KEEP_FREE_BYTES))} available)")
        job = {"id": job_id, "target": target[:200], "title": r["title"], "kind": r["kind"], "size": size,
               "created": time.time(), "session": session_id, "state": "downloading", "legal": bool(r.get("legal")),
               "source": r.get("source"), "license": r.get("license"), "attribution": r.get("attribution"),
               "want": r.get("want"), "stream": r.get("stream"), "fallback": r.get("fallback"),
               "fallback_stream": r.get("fallback_stream")}
        if r.get("fallback_want"):
            job["fallback_want"] = r["fallback_want"]
        core.start_aria2(d, job, r["plan"])
    except Exception:
        shutil.rmtree(d, ignore_errors=True)
        raise
    core.write_job(d, job)
    return job


def _active_jobs() -> int:
    n = 0
    root = jobs_root()
    for d in root.iterdir() if root.is_dir() else []:
        try:
            job = core.read_job(d)
        except (OSError, ValueError):
            continue
        if (d / core.CANCEL_MARK).exists():
            continue
        # A process that died without anyone polling the job must not hold a slot.
        if job.get("state") == "downloading" and core.alive(job.get("pid")) and core.exit_code(d, "exit") is None:
            n += 1
        elif job.get("state") == "converting" and core.alive((job.get("convert") or {}).get("pid")):
            n += 1
    return n


def _share(path: Path, session: str | None) -> dict[str, Any]:
    body: dict[str, Any] = {"path": str(path), "media": True}
    if session:
        body["sessionId"] = session
    status, res = client.call("POST", "/files/share", body, timeout=300)
    if status != 200 or not isinstance(res, dict):
        err = (res or {}).get("error") if isinstance(res, dict) else None
        return {"ok": False, "name": path.name, "error": err or {"code": f"http_{status}", "message": "share failed"}}
    return {"ok": True, "id": res.get("id"), "name": res.get("name"), "kind": res.get("kind"), "size": res.get("size"),
            "mime": res.get("mime"), "markdown": res.get("markdown")}


def job_status(job_id: str, wait_s: float = 0) -> dict[str, Any]:
    d = core.job_dir(job_id)
    deadline = time.monotonic() + max(0.0, min(float(wait_s or 0), WAIT_MAX_S))
    while True:
        job = core.advance(d, _share)
        if job.get("state") in ("done", "failed", "cancelled") or time.monotonic() >= deadline:
            return job
        time.sleep(2)


def card_markdown(job: dict[str, Any]) -> str:
    label = str(job.get("title") or "download").replace("[", "(").replace("]", ")")[:120]
    return f"[{label}](hermes-download:{job['id']})"


def _present(job: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {"ok": job.get("state") != "failed", "job": job["id"], "title": job.get("title"),
                           "state": job.get("state")}
    if job.get("license"):
        out["license"] = job["license"]
    if job.get("attribution"):
        out["attribution"] = job["attribution"]
    if job.get("state") in ("downloading", "converting", "sharing"):
        p = job.get("progress") or {}
        if job.get("state") == "converting":
            out["progress"] = f"converting so it plays everywhere ({(job.get('convert') or {}).get('pct') or 0}%)"
        elif p.get("fetching_metadata"):
            out["progress"] = f"finding peers and fetching the torrent's file list ({p.get('peers', 0)} peers)"
        elif p.get("total"):
            pct = 100 * p["done"] / p["total"]
            out["progress"] = (f"{pct:.0f}% of {_human(p['total'])} at {_human(p.get('speed'))}/s"
                               + (f", about {p['eta']} left" if p.get("eta") else "")
                               + (f", {p.get('peers')} peers" if p.get("peers") else ""))
        else:
            out["progress"] = "starting"
        if job.get("fell_back"):
            out["progress"] += " (the torrent stalled, switched to a direct download)"
        out["markdown"] = card_markdown(job)
        out["note"] = ("Put `markdown` in your reply now: the user gets a live card with progress, a Cancel button and a "
                       "player as soon as enough is buffered; it turns into the file card(s) by itself when done. Do not "
                       "call media_status again unless the user asks you to wait for it.")
    elif job.get("state") == "done":
        files = job.get("files") or []
        out["files"] = [{k: f.get(k) for k in ("ok", "id", "name", "kind", "markdown")} for f in files]
        out["markdown"] = "\n\n".join(f["markdown"] for f in files if f.get("ok") and f.get("markdown"))
        note = "Put the markdown in your reply so the user gets the file card(s); audio and video play inline, books open in the reader."
        if (job.get("remux") or {}).get("action") in ("remux", "transcode") and job.get("converted"):
            note += f" It was converted so every device plays it ({job['remux']['reason']})."
        elif job.get("convert_note"):
            note += f" Note: {job['convert_note']}."
        if job.get("attribution"):
            note += f" Credit it as the licence asks: {job['attribution']}"
        out["note"] = note
    elif job.get("state") == "failed":
        out["error"] = {"code": "download_failed", "message": job.get("error") or "the download failed"}
    return out


# ---------------------------------------------------------------------------------------------- where to watch cards
def save_card(card: dict[str, Any]) -> str:
    cid = "w_" + secrets.token_hex(5)
    root = core.cards_root()
    root.mkdir(parents=True, exist_ok=True)
    img = card.get("image")
    if isinstance(img, str) and img.startswith("https://"):
        try:
            req = urllib.request.Request(img, headers={"User-Agent": core.UA, "Accept": "image/*"})
            with urllib.request.urlopen(req, timeout=10) as r:  # noqa: S310 - catalog image hosts
                ctype = r.headers.get("content-type", "").split(";")[0].strip()
                body = r.read(MAX_POSTER_BYTES + 1)
            if ctype in ("image/jpeg", "image/png", "image/webp", "image/gif") and len(body) <= MAX_POSTER_BYTES:
                (root / f"{cid}.img").write_bytes(body)
                card["imageType"] = ctype
        except Exception:  # noqa: BLE001 - no poster: the card still works
            pass
    card["hasImage"] = (root / f"{cid}.img").exists()
    card["id"] = cid
    tmp = root / f"{cid}.json.tmp"
    tmp.write_text(json.dumps(card), encoding="utf-8")
    os.replace(tmp, root / f"{cid}.json")
    return cid


# ---------------------------------------------------------------------------------------------- tools
SEARCH_SCHEMA = {
    "name": "media_search",
    "description": (
        "Find a movie, film, show, song, album, audiobook or book. Searches catalogs of media that may legally be "
        "downloaded (public domain and Creative Commons: Internet Archive films, cartoons and live concerts, Free Music "
        "Archive, Musopen, LibriVox audiobooks, Project Gutenberg, Standard Ebooks, Open Library, Wikimedia Commons, "
        "ccMixter) and shows each result's licence; pass a result's `ref` to media_get. For a copyrighted title it "
        "returns `where_to` instead: a card with the poster/cover, year, synopsis, trailer and legal places to watch, "
        "listen or read it (never download those)."),
    "parameters": {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Title, artist or author (add the year to narrow it)."},
            "kind": {"type": "string", "enum": ["movie", "music", "audiobook", "book", "any"], "description": "Default any."},
            "source": {"type": "string", "enum": ["all", "archive", "gutenberg", "standardebooks", "openlibrary", "librivox",
                                                  "commons", "ccmixter", "jamendo", "indexer"],
                       "description": "Default all (every catalog that fits the kind)."},
            "limit": {"type": "integer", "minimum": 1, "maximum": 25, "description": "Results to return (default 8)."},
        },
        "required": ["query"],
    },
}

GET_SCHEMA = {
    "name": "media_get",
    "description": (
        "Download a media_search result (its `ref`) on the user's Vixi in the background. Returns at once with `markdown`: "
        "a live card to put in your reply (progress, Cancel, a player as soon as enough is buffered) that turns into the "
        "file card(s) when done (a movie's main video, an album's tracks, a book's EPUB/PDF; converted so every device "
        "plays it). Waits up to wait_s first, so a small file may already be done."),
    "parameters": {
        "type": "object",
        "properties": {
            "ref": {"type": "string", "description": "A media_search ref (ia:…, gb:…, se:…, cc:…, wc:…)."},
            "wait_s": {"type": "integer", "minimum": 0, "maximum": WAIT_MAX_S, "description": "How long to wait now (default 20)."},
        },
        "required": ["ref"],
    },
}

STATUS_SCHEMA = {
    "name": "media_status",
    "description": "Progress of a media_get download, waiting up to wait_s; once finished it returns the file cards' markdown.",
    "parameters": {
        "type": "object",
        "properties": {
            "job": {"type": "string", "description": "The job id from media_get (m_…)."},
            "wait_s": {"type": "integer", "minimum": 0, "maximum": WAIT_MAX_S, "description": "Default 120."},
        },
        "required": ["job"],
    },
}

CANCEL_SCHEMA = {
    "name": "media_cancel",
    "description": "Stop a media_get download and delete what it downloaded so far.",
    "parameters": {"type": "object", "properties": {"job": {"type": "string"}}, "required": ["job"]},
}

LIST_SCHEMA = {
    "name": "media_list",
    "description": "The media downloads of the last 3 days with their state (downloading, converting, done, failed).",
    "parameters": {"type": "object", "properties": {}},
}


def _full_schemas() -> None:
    """Staging (full mode): the user's own magnet / URL and the owner's indexer are accepted too."""
    if "magnet" in GET_SCHEMA["description"]:
        return
    GET_SCHEMA["description"] += " On this Vixi a magnet link or a direct/.torrent URL the user gives also works as `ref`."
    GET_SCHEMA["parameters"]["properties"]["ref"]["description"] += " Or a magnet: link / http(s) URL the user gave."


def _sources_for(kind: str, source: str, mode: str) -> dict[str, Any]:
    want = (lambda name: source in ("all", name))
    kinds = {
        "archive": ("movie", "music", "audiobook", "book", "any"), "gutenberg": ("book", "any"),
        "standardebooks": ("book", "any"), "openlibrary": ("book", "any"), "librivox": ("audiobook", "book", "any"),
        "commons": ("movie", "music", "any"), "ccmixter": ("music", "any"), "jamendo": ("music", "any"),
    }
    return {name: True for name, ks in kinds.items() if want(name) and kind in ks
            and (name != "jamendo" or os.environ.get("JAMENDO_CLIENT_ID", "").strip())}


def search_all(query: str, kind: str, source: str, limit: int, mode: str) -> dict[str, Any]:
    """Every fitting catalog in parallel plus the title lookup; ranked, deduped, copyright-checked."""
    srcs = _sources_for(kind, source, mode)
    per = min(25, max(limit, 6))
    fns: dict[str, Any] = {}
    if "archive" in srcs:
        fns["Internet Archive"] = lambda: src.search_archive(query, kind, per)
    if "gutenberg" in srcs:
        fns["Project Gutenberg"] = lambda: src.search_gutenberg(query, per)
    if "standardebooks" in srcs:
        fns["Standard Ebooks"] = lambda: src.search_standard_ebooks(query, per)
    if "openlibrary" in srcs:
        fns["Open Library"] = lambda: src.search_openlibrary(query, per)
    if "librivox" in srcs:
        fns["LibriVox"] = lambda: src.search_librivox(query, per)
    if "commons" in srcs:
        fns["Wikimedia Commons"] = lambda: src.search_commons(query, kind, per)
    if "ccmixter" in srcs:
        fns["ccMixter"] = lambda: src.search_ccmixter(query, per)
    if "jamendo" in srcs:
        fns["Jamendo"] = lambda: src.search_jamendo(query, per, os.environ["JAMENDO_CLIENT_ID"].strip())
    tz = _torznab_config() if mode == "full" else None
    if tz and source in ("all", "indexer"):
        fns["indexer"] = lambda: search_torznab(query, kind, limit, tz)
    if source in ("all",) and kind in ("movie", "any"):
        fns["_film"] = lambda: src.lookup_film(query)
    if source in ("all",) and kind in ("music",):
        fns["_music"] = lambda: src.lookup_music(query)
    if source in ("all",) and kind == "audiobook" and "openlibrary" not in srcs:
        # audiobooks had no title lookup at all: an uncurated upload of a copyrighted audiobook was offered as legal and
        # no where-to card came (F8 reachability eval: "The Fellowship of the Ring audiobook"). Same lookup as a book's.
        fns["_book"] = lambda: src.search_openlibrary(query, per)[1]

    results: list[dict[str, Any]] = []
    indexer: list[dict[str, Any]] = []
    errors: dict[str, str] = {}
    book_other: list[dict[str, Any]] = []
    film = music = None
    lookup_failed = False  # the title lookup (Wikidata, MusicBrainz) errored or timed out: copyright is unknown
    pool = cf.ThreadPoolExecutor(max_workers=max(1, len(fns)))
    futs = {pool.submit(fn): name for name, fn in fns.items()}
    # One slow catalog must not hold the answer: the pool is not waited for.
    try:
        for fut in cf.as_completed(futs, timeout=25):
            name = futs[fut]
            try:
                res = fut.result()
            except Exception as exc:  # noqa: BLE001
                if not name.startswith("_"):
                    errors[name] = str(exc)[:200]
                else:
                    lookup_failed = True
                continue
            if name == "_film":
                film = res
            elif name == "_music":
                music = res
            elif name == "_book":
                book_other = res
            elif name == "Open Library":
                results += res[0]
                book_other = res[1]
            elif name == "indexer":
                indexer = res
            else:
                results += res
    except cf.TimeoutError:
        for fut, name in futs.items():
            if not fut.done() and not name.startswith("_"):
                errors[name] = "timed out"
            elif not fut.done():
                lookup_failed = True
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    meta = film if kind in ("movie", "any") else music if kind == "music" else None
    if meta is None and kind in ("book", "any", "audiobook") and book_other:
        meta = src.lookup_book(book_other, query)
    # The book lookup rides on the Open Library search: when that catalog failed, a book's copyright is unknown too.
    lookup_failed = lookup_failed or (kind in ("book", "any") and "Open Library" in errors)
    ranked = src.rank(results, query, max(limit * 2, limit), kind=kind)
    withheld = 0
    if meta is None and lookup_failed:
        # M1 (docs/benchmarks/answers/F8.md): copyright detection used to fail OPEN, so a 2026 re-upload of a copyrighted work
        # claiming "CC BY-SA" was offered whenever the title lookup was down or slow. With no answer about the work, an
        # uncurated Archive upload is only offered when it is old enough to be public domain by age; curated collections,
        # Gutenberg, Commons and the other catalogs are unaffected.
        keep = [r for r in ranked if not _uncurated_recent(r)]
        withheld = len(ranked) - len(keep)
        ranked = keep
    in_copyright = bool(meta and not meta.get("public_domain") and meta.get("title")
                        and _names_work(query, meta))
    if in_copyright:
        # Archive uploads of the copyrighted work itself are left out, whatever licence they claim and whichever
        # collection they sit in: an uncurated upload of that title, or any copy from the work's year. (A different
        # work with the same title, e.g. the 1922 Nosferatu next to the 2024 one, stays.)
        ranked = [r for r in ranked if not _copy_of(r, meta)]
    # A curated hit that is the work: the query may carry the creator too ("Pride and Prejudice Jane Austen"), which used
    # to drop the similarity under the bar, so an old edition's recent year in the Open Library record put a where-to card
    # on a public-domain novel next to its Standard Ebooks copy (F8 reachability eval, rmf).
    strong = [r for r in ranked if r["source"] != "Internet Archive"
              and max(src.similarity(query, r["title"]),
                      src.name_score(query, r["title"], r.get("by")) if r.get("kind") in ("book", "audiobook") else 0.0) >= 0.85]
    copyrighted = in_copyright and not strong
    # Loose matches only add noise ("Harris matrix planning" for "the matrix").
    ranked = [r for r in ranked if src.similarity(query, f"{r['title']} {r.get('by') or ''}") >= (0.5 if copyrighted else 0.3)]
    if copyrighted:
        indexer = []  # a copyrighted title gets the where-to card only, never torrents (content policy, docs/MEDIA.md)
    final = []
    for r in ranked[:limit]:
        dl = r.pop("_download", None)
        if r.get("ref") is None and dl:
            prefix = {"ccMixter": "cc:", "Wikimedia Commons": "wc:", "Jamendo": "jm:"}.get(r["source"], "cc:")
            r["ref"] = _remember_ref({"type": "legal", "title": r["title"], "kind": r["kind"], "source": r["source"],
                                      "license": r.get("license"), "attribution": r.get("attribution"), **dl}, prefix)
        if r.get("ref"):
            final.append(r)
    out: dict[str, Any] = {"ok": True, "query": query, "results": final + indexer[:limit], "count": len(final) + len(indexer[:limit])}
    if errors:
        out["source_errors"] = errors
    if withheld:
        out["withheld"] = withheld
    if copyrighted and meta:
        card = src.build_card(meta)
        cid = save_card(card)
        label = " ".join(str(x) for x in (card.get("title"), f"({card['year']})" if card.get("year") else None) if x)
        out["where_to"] = {"card": cid, "markdown": f"[{label.replace('[', '(').replace(']', ')')}](hermes-title:{cid})",
                           "title": card.get("title"), "year": card.get("year"), "links": card["links"],
                           "trailer": (card.get("trailer") or {}).get("url")}
        out["copyrighted"] = True
        out["note"] = (f"\"{card.get('title')}\" is copyrighted: do not download it or look for copies elsewhere. Put "
                       f"where_to.markdown in your reply (a card with the {card['verb']}ing options, trailer and synopsis) "
                       "and offer any public-domain or openly licensed results below as alternatives.")
    elif final:
        out["note"] = ("Show the best matches (title, year, size, source, licence). Call media_get with the chosen ref. "
                       "Mention the licence; CC BY results need the attribution shown when the user shares them.")
    else:
        out["note"] = "Nothing legal to download matched. Try another spelling, fewer words, or a different kind."
    if withheld:
        out["note"] += (f" The copyright lookup for this title was unavailable, so {withheld} recent Internet Archive upload"
                        f"{'s' if withheld != 1 else ''} whose licence is only the uploader's claim "
                        f"{'were' if withheld != 1 else 'was'} left out: say so and offer to try again in a moment.")
    return out


def _uncurated_recent(r: dict[str, Any]) -> bool:
    """An uncurated Internet Archive upload that is not provably public domain by age: its licence is only the uploader's claim."""
    if r.get("source") != "Internet Archive":
        return False
    y = src._year(r.get("year")) or src.year_in(str(r.get("title") or ""))
    return not (y and y < src.PD_YEAR_US)


def _names_work(query: str, meta: dict[str, Any]) -> bool:
    """The query names the work ``meta`` describes (an album also by "<title> <artist>", year kept: "1989")."""
    if src.similarity(query, str(meta["title"])) >= 0.75:
        return True
    t = str(meta["title"])
    if meta.get("kind") == "music":
        return max(src.similarity(query, t, True), src.similarity(query, f"{t} {meta.get('by') or ''}", True)) >= 0.75
    # a book or film asked with its creator ("project hail mary andy weir"), a kind word ("... audiobook") or a catalog
    # subtitle ("Project Hail Mary: A Novel"): without this the work was not recognised as in copyright, so its card was
    # missing and recent uploads of it were not filtered
    return meta.get("kind") == "book" and src.name_score(query, t, meta.get("by")) >= 0.75


def _copy_of(r: dict[str, Any], meta: dict[str, Any]) -> bool:
    """An Internet Archive result that is (a copy of) the copyrighted work ``meta`` describes."""
    if not str(r.get("source") or "").startswith("Internet Archive"):
        return False
    title = src.strip_year(str(r.get("title") or ""))
    y = src._year(r.get("year")) or src.year_in(str(r.get("title") or ""))
    if r["source"] == "Internet Archive":
        # An uncurated upload that names the work ("… PDF", "TV PROMO 1- …", a 2026 "CC BY-SA" re-upload) is a copy
        # whatever year or licence it claims; only an upload old enough to be public domain by age is another work.
        wt = set(src.tokens(src.strip_year(str(meta["title"]))))
        named = bool(wt) and wt <= set(src.tokens(title))
        if named or src.similarity(str(meta["title"]), title) >= 0.8:
            return not (y and y < src.PD_YEAR_US)
        return False
    if src.similarity(str(meta["title"]), title) < 0.8:
        return False
    my = src._year(meta.get("year"))
    if y and my:
        return abs(y - my) <= 1
    return r["source"] == "Internet Archive"  # no year to tell them apart: curated copies stay, uploads go


def handle_search(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    query = str(params.get("query") or "").strip()[:200]
    if not query:
        return _err("invalid", "query is required")
    kind = params.get("kind") if params.get("kind") in ("movie", "music", "audiobook", "book") else "any"
    allowed = ("archive", "gutenberg", "standardebooks", "openlibrary", "librivox", "commons", "ccmixter", "jamendo", "indexer")
    source = params.get("source") if params.get("source") in allowed else "all"
    mode = core.mode()
    if source == "indexer" and (mode != "full" or not _torznab_config()):
        return _err("not_configured", "No torrent indexer is set up on this Vixi.")
    try:
        limit = max(1, min(25, int(params.get("limit") or 8)))
    except (TypeError, ValueError):
        limit = 8
    try:
        return json.dumps(search_all(query, kind, source, limit, mode))
    except Exception as exc:  # noqa: BLE001
        log.warning("media_search failed", exc_info=True)
        return _err("failed", str(exc)[:300])


def handle_get(params: dict[str, Any], **kwargs: Any) -> str:
    target = str(params.get("ref") or "").strip()
    if not target:
        return _err("invalid", "ref is required")
    try:
        wait = max(0, min(WAIT_MAX_S, int(params.get("wait_s", 20))))
    except (TypeError, ValueError):
        wait = 20
    session = str(kwargs.get("session_id"))[:200] if kwargs.get("session_id") else None
    try:
        job = start_job(target, session_id=session)
    except PermissionError as exc:
        return _err("not_allowed", str(exc))
    except ValueError as exc:
        return _err("invalid", str(exc))
    except urllib.error.URLError as exc:
        return _err("source_unavailable", f"could not reach the source: {exc}")
    except Exception as exc:  # noqa: BLE001
        log.warning("media_get failed", exc_info=True)
        return _err("failed", str(exc)[:300])
    try:
        return json.dumps(_present(job_status(job["id"], wait)))
    except client.AgentUnavailable as exc:
        return _err("agent_unavailable", str(exc), job=job["id"])


def handle_status(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    try:
        wait = max(0, min(WAIT_MAX_S, int(params.get("wait_s", 120))))
    except (TypeError, ValueError):
        wait = 120
    try:
        return json.dumps(_present(job_status(str(params.get("job") or ""), wait)))
    except ValueError as exc:
        return _err("not_found", str(exc))
    except client.AgentUnavailable as exc:
        return _err("agent_unavailable", str(exc))


def handle_cancel(params: dict[str, Any], **kwargs: Any) -> str:
    del kwargs
    try:
        d = core.job_dir(str(params.get("job") or ""))
    except ValueError as exc:
        return _err("not_found", str(exc))
    job = core.cancel(d)
    if job.get("state") == "done":
        return json.dumps({"ok": True, "job": job["id"], "state": "done",
                           "note": "It had already finished; the files are in the chat and the Files page (delete them there)."})
    return json.dumps({"ok": True, "job": job["id"], "state": "cancelled"})


def handle_list(params: dict[str, Any], **kwargs: Any) -> str:
    del params, kwargs
    core.sweep()
    rows = []
    root = jobs_root()
    for d in sorted(root.iterdir() if root.is_dir() else [], key=lambda p: p.stat().st_mtime, reverse=True)[:30]:
        try:
            job = core.read_job(d)
            if job.get("state") in ("downloading", "converting", "sharing"):
                job = core.advance(d, _share)
        except (OSError, ValueError):
            continue
        p = _present(job)
        rows.append({k: p[k] for k in ("job", "title", "state", "progress", "error") if k in p})
    return json.dumps({"ok": True, "downloads": rows})


TOOLS = (
    ("media_search", SEARCH_SCHEMA, handle_search),
    ("media_get", GET_SCHEMA, handle_get),
    ("media_status", STATUS_SCHEMA, handle_status),
    ("media_cancel", CANCEL_SCHEMA, handle_cancel),
    ("media_list", LIST_SCHEMA, handle_list),
)


def register(ctx: Any) -> bool:
    mode = core.mode()
    if mode == "off":
        return False
    if mode == "full":
        _full_schemas()
    for name, schema, handler in TOOLS:
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler)
    try:
        from . import tool_deadline
        for name in ("media_get", "media_status"):
            tool_deadline.extend(ctx, name, WAIT_MAX_S + 90)
    except Exception:  # noqa: BLE001
        pass
    return True
