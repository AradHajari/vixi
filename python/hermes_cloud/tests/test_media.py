"""Media finder (docs/MEDIA.md): catalog parsers on recorded fixtures (tests/fixtures/media), ranking and copyright
handling, the gate, the Internet Archive torrent plan, aria2's control file and the streaming window, the remux
decision, the job state machine and the files sidecar's media routes (Range / 206 on a growing file)."""
from __future__ import annotations

import asyncio
import json
import os
import struct
from pathlib import Path

import pytest

from hermes_cloud.files import FileStore
from hermes_cloud.hermes_plugin import media, media_core as core, media_sources as src

FX = Path(__file__).parent / "fixtures" / "media"


def fx(name: str):
    raw = (FX / name).read_bytes()
    return json.loads(raw) if name.endswith(".json") else raw


@pytest.fixture
def home(tmp_path, monkeypatch):
    h = tmp_path / "data"
    (h / "workspaces").mkdir(parents=True)
    monkeypatch.setenv("HERMES_HOME", str(h))
    return h


# ---------------------------------------------------------------------------------------------- source parsers
def test_archive_curated_and_licensed_results_with_licence():
    res = src.parse_archive(fx("ia_search_nosferatu.json"), "nosferatu")
    assert [r["ref"] for r in res][:2] == ["ia:Nosferatu_most_complete_version_93_mins.", "ia:Nosferatu_DVD_quality"]
    first = res[0]
    assert first["source"] == "Internet Archive (curated)" and first["license"]["name"] == "Public domain"
    assert first["kind"] == "movie" and first["year"] == 1922
    cc0 = next(r for r in res if r["ref"] == "ia:Nosferatu1922")
    assert cc0["source"] == "Internet Archive" and cc0["license"]["name"].startswith("CC0")


def test_archive_drops_rips_even_when_marked_public_domain():
    res = src.parse_archive(fx("ia_search_matrix.json"), "the matrix")
    titles = [r["title"] for r in res]
    assert not any("YIFY" in t for t in titles)  # "The. Matrix. Reloaded. 2003.1080p. Br Rip.x 264. YIFY" with a PD mark
    five = next(r for r in res if r["title"] == "The Five Minute Matrix")
    assert five["license"]["name"] == "CC BY-NC 2.5" and five["license"]["attribution"] and not five["license"]["commercial"]


def test_archive_etree_excludes_stream_only_in_the_query_and_labels_the_live_music_archive():
    q = src.ia_query("grateful dead 1977", "music")
    assert "stream_only" in q and "etree" in q and "78rpm" in q
    data = fx("ia_search_etree.json")
    for d in data["response"]["docs"]:
        d["collection"] = [c for c in d["collection"] if c != "stream_only"]  # a taper-friendly band
    res = src.parse_archive(data, "grateful dead")
    assert res and all(r["source"] == "Live Music Archive" and r["kind"] == "music" for r in res)
    assert res[0]["license"]["commercial"] is False


def test_gutenberg_parser():
    res = src.parse_gutenberg(fx("gutendex_pride.json"), 3)
    assert res[0] == {**res[0], "ref": "gb:1342", "source": "Project Gutenberg", "kind": "book", "by": "Austen, Jane"}
    assert res[0]["license"]["name"] == "Public domain in the US"


def test_standard_ebooks_parser_picks_the_recommended_epub():
    res = src.parse_standard_ebooks(fx("standardebooks_pride.xml"), 10)
    pp = next(r for r in res if r["title"] == "Pride and Prejudice")
    assert pp["ref"] == "se:jane-austen/pride-and-prejudice" and pp["by"] == "Jane Austen" and pp["size"] == "812 KB"
    assert src.standard_ebooks_epub("jane-austen/pride-and-prejudice").endswith("/jane-austen_pride-and-prejudice.epub?source=download")
    with pytest.raises(ValueError):
        src.standard_ebooks_epub("../../etc")


def test_openlibrary_public_scans_and_borrowable_works():
    public, other = src.parse_openlibrary(fx("openlibrary.json"), 5)
    assert public[0]["ref"] == "ia:bwb_KS-179-237" and public[0]["source"] == "Open Library"
    data = {"docs": [{"key": "/works/OL1W", "title": "Dune", "author_name": ["Frank Herbert"], "first_publish_year": 1965,
                      "ebook_access": "borrowable", "ia": ["dune0000herb"], "cover_i": 123}]}
    public, other = src.parse_openlibrary(data, 5)
    assert public == [] and other[0]["access"] == "borrowable"
    card_meta = src.lookup_book(other, "dune frank herbert")
    assert card_meta and not card_meta["public_domain"] and card_meta["borrowable"]
    links = src.build_card(card_meta)["links"]
    assert links[0] == {"name": "Borrow free from Open Library", "url": "https://openlibrary.org/works/OL1W"}


def test_librivox_parser_points_at_the_archive_item():
    res = src.parse_librivox(fx("librivox.json"), 5)
    assert res[0]["ref"] == "ia:pride_and_prejudice_librivox" and res[0]["kind"] == "audiobook"
    assert res[0]["by"] == "Jane Austen" and res[0]["length"] == "13 h 6 min" and res[0]["license"]["name"] == "Public domain"


def test_ccmixter_parser_keeps_licence_and_attribution():
    res = src.parse_ccmixter(fx("ccmixter_piano.json"), 2)
    r = res[0]
    assert r["source"] == "ccMixter" and r["license"]["name"] == "CC BY-NC 3.0" and r["license"]["commercial"] is False
    assert r["attribution"].startswith('"Clouds" by Radioontheshelf (ccMixter)')
    assert r["_download"]["urls"] == ["https://ccmixter.org/content/Radioontheshelf/Radioontheshelf_-_Clouds.mp3"]


def test_commons_parser():
    res = src.parse_commons(fx("commons_nosferatu.json"), 3)
    r = res[0]
    assert r["kind"] == "movie" and r["title"] == "Nosferatu (1922)" and r["year"] == "1922"
    assert r["license"]["name"].lower().startswith("public domain") and "Murnau" in (r["by"] or "")
    assert r["_download"]["commons"] == "Nosferatu (1922).webm" and r["_download"]["urls"][0].startswith("https://upload.wikimedia.org/")


def test_jamendo_parser_needs_https_and_a_cc_licence():
    data = {"results": [
        {"name": "Song", "artist_name": "Band", "audiodownload": "https://prod-1.storage.jamendo.com/download/track/1/mp32/",
         "audiodownload_allowed": True, "license_ccurl": "http://creativecommons.org/licenses/by-sa/3.0/", "releasedate": "2012-01-02",
         "duration": 185, "shareurl": "https://www.jamendo.com/track/1"},
        {"name": "No download", "artist_name": "X", "audiodownload": "", "license_ccurl": "http://creativecommons.org/licenses/by/3.0/"},
    ]}
    res = src.parse_jamendo(data, 5)
    assert len(res) == 1 and res[0]["license"]["name"] == "CC BY-SA 3.0" and res[0]["length"] == "3:05"


def test_wikidata_film_copyright_and_trailer():
    ents = fx("wikidata_entities.json")["entities"]
    matrix = src.parse_wikidata_film(ents["Q83495"])
    assert matrix["year"] == 1999 and not matrix["public_domain"] and matrix["youtube"] == "_XrKhqC5rQQ"
    assert matrix["imdb"] == "tt0133093" and matrix["tmdb"] == "603"
    nosf = src.parse_wikidata_film(ents["Q151895"])
    assert nosf["year"] == 1922 and nosf["public_domain"]  # published before 1931: public domain in the US
    assert src.pick_wikidata(fx("wikidata_search_matrix.json"), "The Matrix") == "Q83495"
    assert src.pick_wikidata(fx("wikidata_search_matrix.json"), "matrix 1999") == "Q83495"
    s = src.parse_wikipedia_summary(fx("wikipedia_summary_matrix.json"))
    assert s["synopsis"].startswith("The Matrix is a 1999") and s["image"].startswith("https://upload.wikimedia.org/")


def test_musicbrainz_parser_and_card():
    data = {"release-groups": [
        {"id": "9162580e-5df4-32de-80cc-f45a8d8a9b1d", "score": 100, "title": "Abbey Road", "first-release-date": "1969-09-26",
         "primary-type": "Album", "artist-credit": [{"name": "The Beatles"}]},
        {"id": "x", "score": 60, "title": "Abbey Road Live", "artist-credit": [{"name": "Tribute"}]}]}
    meta = src.parse_musicbrainz(data, "abbey road beatles")
    assert meta["title"] == "Abbey Road" and meta["year"] == "1969" and meta["image"].endswith("/front-500")
    card = src.build_card(meta)
    assert card["verb"] == "listen" and [link["name"] for link in card["links"]][:2] == ["Spotify", "Apple Music"]
    assert card["trailer"] is None


def test_licences():
    assert src.licence_from_url("http://creativecommons.org/licenses/by-nc-nd/4.0/") == {
        "name": "CC BY-NC-ND 4.0", "url": "http://creativecommons.org/licenses/by-nc-nd/4.0/", "attribution": True,
        "commercial": False, "derivatives": False}
    assert src.licence_from_url("https://creativecommons.org/publicdomain/zero/1.0/")["attribution"] is False
    assert src.licence_from_name("CC BY-SA 4.0")["attribution"] is True
    assert src.licence_from_url(None) is None


# ---------------------------------------------------------------------------------------------- ranking
def test_rank_best_legal_match_first_and_dedupes_across_catalogs():
    rows = [
        {"ref": "ia:scan", "source": "Open Library", "title": "Pride and prejudice", "kind": "book", "by": "Jane Austen", "_quality": 0.4},
        {"ref": "gb:1342", "source": "Project Gutenberg", "title": "Pride and Prejudice", "kind": "book", "by": "Austen, Jane", "_pop": 90000},
        {"ref": "se:jane-austen/pride-and-prejudice", "source": "Standard Ebooks", "title": "Pride and Prejudice", "kind": "book",
         "by": "Jane Austen", "_quality": 1.0},
        {"ref": "gb:999", "source": "Project Gutenberg", "title": "Pride and Prejudice: a study guide", "kind": "book", "by": "Someone"},
    ]
    out = src.rank(rows, "pride and prejudice", 5)
    assert out[0]["source"] == "Standard Ebooks"
    assert set(out[0]["also"]) >= {"Open Library"}
    assert not any(k.startswith("_") and k != "_download" for r in out for k in r)


def test_rank_year_in_query_prefers_that_year():
    rows = [{"ref": "ia:a", "source": "Internet Archive (curated)", "title": "Nosferatu", "kind": "movie", "year": "1979"},
            {"ref": "ia:b", "source": "Internet Archive (curated)", "title": "Nosferatu", "kind": "movie", "year": "1922"}]
    assert src.rank(rows, "nosferatu 1922", 2)[0]["ref"] == "ia:b"


# ---------------------------------------------------------------------------------------------- gate
@pytest.mark.parametrize("env,api,expected", [
    ({}, "https://api.vixi.example", "legal"),
    ({}, "https://api-staging.vixi.example", "full"),
    ({"VIXI_MEDIA": "0"}, "https://api-staging.vixi.example", "off"),
    ({"VIXI_MEDIA": "legal"}, "https://api-staging.vixi.example", "legal"),
    ({"VIXI_MEDIA": "1"}, "https://api.vixi.example", "full"),
])
def test_mode_gate(monkeypatch, env, api, expected):
    monkeypatch.delenv("VIXI_MEDIA", raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("HERMES_API_URL", api)
    assert core.mode() == expected


def test_legal_mode_refuses_user_links_and_full_mode_accepts_them(home, monkeypatch):
    monkeypatch.setattr(media.socket, "getaddrinfo", lambda host, port, **kw: [(2, 1, 6, "", ("93.184.216.34", port))])
    d = home / "media" / "jobs" / "m_0000000000"
    d.mkdir(parents=True)
    for target in ("magnet:?xt=urn:btih:abc&dn=x", "https://example.com/film.mkv", "tz:abcdef"):
        with pytest.raises(PermissionError):
            media.resolve(target, d, "legal")
    r = media.resolve("https://example.com/a%20film.mp4", d, "full")
    assert r["title"] == "a film.mp4" and not r["legal"] and r["stream"]["control"] == "a film.mp4.aria2"
    with pytest.raises(ValueError):
        media.resolve("nonsense", d, "legal")


def test_register_by_mode(monkeypatch):
    class Ctx:
        def __init__(self):
            self.tools = {}

        def register_tool(self, name, toolset, schema, handler):
            self.tools[name] = schema
    monkeypatch.setenv("VIXI_MEDIA", "0")
    assert media.register(Ctx()) is False
    monkeypatch.setenv("VIXI_MEDIA", "legal")
    ctx = Ctx()
    assert media.register(ctx) and set(ctx.tools) == {"media_search", "media_get", "media_status", "media_cancel", "media_list"}
    assert "magnet" not in ctx.tools["media_get"]["description"]


# ---------------------------------------------------------------------------------------------- torrents
def test_bdecode_and_ia_torrent_plan():
    raw = fx("ia_nosferatu_archive.torrent")
    lay = core.torrent_layout(raw)
    assert lay["name"] == "Nosferatu_most_complete_version_93_mins." and lay["piece_length"] == 1048576
    assert lay["webseeds"][0] == "https://archive.org/download/"
    meta = fx("ia_metadata_nosferatu.json")
    mp4 = next(f for f in meta["files"] if f["name"].endswith("_512kb.mp4"))
    plan = media.ia_torrent_plan(lay["name"], [{"name": mp4["name"]}], raw)
    idx = int(plan["select"])
    f = lay["files"][idx - 1]
    assert f["path"] == f"{lay['name']}/{mp4['name']}" and f["length"] == int(mp4["size"])
    assert plan["want"] == [f["path"]]
    st = plan["stream"]
    assert st["offset"] == f["offset"] and st["control"] == lay["name"] + ".aria2" and st["length"] == f["length"]
    with pytest.raises(ValueError):
        media.ia_torrent_plan(lay["name"], [{"name": "missing.mp4"}], raw)
    with pytest.raises(ValueError):
        core.bdecode(b"d3:fooi1e")


def test_ia_resolve_prefers_the_torrent_for_big_items_with_http_fallback(home, monkeypatch):
    meta = fx("ia_metadata_nosferatu.json")
    torrent = fx("ia_nosferatu_archive.torrent")
    ident = "Nosferatu_most_complete_version_93_mins."

    def fake_get(url, **kw):
        assert url.endswith("_archive.torrent")
        return torrent
    monkeypatch.setattr(media, "_get_json", lambda url, **kw: meta)
    monkeypatch.setattr(media, "_get", fake_get)
    d = home / "media" / "jobs" / "m_0000000001"
    d.mkdir(parents=True)
    r = media.resolve(f"ia:{ident}", d, "legal")
    assert r["legal"] and r["kind"] == "movie" and r["plan"]["torrent"].endswith("item.torrent")
    assert r["want"][0].endswith("_512kb.mp4") and r["fallback"][0].startswith("https://archive.org/download/")
    assert r["fallback_stream"]["offset"] == 0
    monkeypatch.setattr(core, "TORRENT_MIN_BYTES", 10 ** 12)
    r = media.resolve(f"ia:{ident}", d, "legal")
    assert "input" in r["plan"] and "fallback" not in r


def test_ia_refuses_stream_only_items(monkeypatch, home):
    monkeypatch.setattr(media, "_get_json", lambda url, **kw: {"files": [{"name": "a.mp3"}],
                                                               "metadata": {"mediatype": "etree", "collection": ["etree", "stream_only"]}})
    with pytest.raises(ValueError, match="streamed or borrowed"):
        media._ia_files("gd77")


# ---------------------------------------------------------------------------------------------- control file + window
def test_control_file_roundtrip_and_window():
    raw = core.build_control(1024, 10 * 1024, [0, 1, 2, 5], infohash=b"x" * 20)
    c = core.parse_control(raw)
    assert c["piece_length"] == 1024 and c["total"] == 10 * 1024
    w = core.Window(Path("f"), 10 * 1024, piece_length=1024, bitfield=c["bitfield"])
    assert w.has(0, 3 * 1024) and not w.has(0, 3 * 1024 + 1) and w.has(5 * 1024, 6 * 1024)
    assert w.contiguous(0) == 3 * 1024 and w.contiguous(5 * 1024) == 6 * 1024 and w.contiguous(4 * 1024) == 4 * 1024
    assert w.fraction() == 0.4
    # A file inside a torrent: offset 1500 bytes into the piece space.
    w2 = core.Window(Path("f"), 2048, offset=1500, piece_length=1024, bitfield=c["bitfield"])
    assert w2.has(0, 3072 - 1500) and not w2.has(0, 3072 - 1500 + 1)  # file bytes [0, 1572) = pieces 1-2; then piece 3
    assert w2.contiguous(0) == 1572
    assert core.parse_control(b"\x00\x02rest") is None
    assert core.Window(Path("f"), 10, complete=True).has(0, 10)


def test_mp4_moov_position():
    ftyp = struct.pack(">I4s", 16, b"ftyp") + b"isom\0\0\0\0"
    moov = struct.pack(">I4s", 16, b"moov") + b"\0" * 8
    mdat = struct.pack(">I4s", 1000, b"mdat")
    assert core.mp4_moov(ftyp + moov + mdat, 2000) == (True, None)
    assert core.mp4_moov(ftyp + mdat, 2000) == (False, 1016)
    assert core.mp4_moov(b"", 10) == (None, None)


# ---------------------------------------------------------------------------------------------- remux decision
PROBE_MKV = """Input #0, matroska,webm, from 'film.mkv':
  Duration: 01:32:10.04, start: 0.000000, bitrate: 2203 kb/s
  Stream #0:0(eng): Video: h264 (High), yuv420p(progressive), 1920x1080, 23.98 fps
  Stream #0:1(eng): Audio: ac3, 48000 Hz, 5.1(side), fltp, 384 kb/s
  Stream #0:2(eng): Subtitle: subrip
"""


def test_parse_probe():
    p = core.parse_probe(PROBE_MKV)
    assert p == {"video": "h264", "audio": "ac3", "duration": 5530.04}
    cover = "  Duration: 00:03:00.00\n  Stream #0:0: Audio: mp3, 44100 Hz\n  Stream #0:1: Video: mjpeg (Baseline), 500x500\n"
    assert core.parse_probe(cover)["video"] is None


@pytest.mark.parametrize("name,info,kind,action,out_ext", [
    ("film.mp4", {"video": "h264", "audio": "aac", "duration": 100}, "video", "keep", None),
    ("film.mkv", {"video": "h264", "audio": "ac3", "duration": 5530}, "video", "remux", "mp4"),
    ("film.mkv", {"video": "hevc", "audio": "aac", "duration": 5530}, "video", "remux", "mp4"),
    ("film.avi", {"video": "mpeg4", "audio": "mp3", "duration": 5530}, "video", "transcode", "mp4"),
    ("long.webm", {"video": "vp9", "audio": "opus", "duration": 5518}, "video", "keep", None),
    ("short.webm", {"video": "vp9", "audio": "opus", "duration": 300}, "video", "transcode", "mp4"),
    ("old.ogv", {"video": "theora", "audio": "vorbis", "duration": 600}, "video", "transcode", "mp4"),
    ("huge.mkv", {"video": "mpeg2video", "audio": "ac3", "duration": 5 * 3600}, "video", "keep", None),
    ("song.mp3", {"video": None, "audio": "mp3", "duration": 200}, "audio", "keep", None),
    ("song.flac", {"video": None, "audio": "flac", "duration": 200}, "audio", "keep", None),
    ("song.ogg", {"video": None, "audio": "vorbis", "duration": 200}, "audio", "transcode", "m4a"),
    ("song.opus", {"video": None, "audio": "opus", "duration": 200}, "audio", "transcode", "m4a"),
])
def test_plan_remux(name, info, kind, action, out_ext):
    plan = core.plan_remux(name, info, kind)
    assert plan["action"] == action
    if out_ext:
        assert plan["out_ext"] == out_ext and "+faststart" in plan["args"] or out_ext == "mp3"
    if action == "remux" and info["video"] == "hevc":
        assert "hvc1" in plan["args"]
    if action == "remux" and info["audio"] == "ac3":
        assert plan["args"][plan["args"].index("-c:a") + 1] == "aac"


# ---------------------------------------------------------------------------------------------- job state machine
def _job(home: Path, jid: str = "m_00000000aa", **extra) -> Path:
    d = home / "media" / "jobs" / jid
    (d / "dl").mkdir(parents=True)
    core.write_job(d, {"id": jid, "title": "Film", "kind": "movie", "state": "downloading", "pid": None, "created": 0,
                       "session": "s1", **extra})
    return d


def test_advance_hands_over_the_wanted_files(home):
    d = _job(home, want=["Film/film.mp4"])
    (d / "dl" / "Film").mkdir()
    (d / "dl" / "Film" / "film.mp4").write_bytes(b"x" * 100)
    (d / "dl" / "Film" / "other.ogv").write_bytes(b"y" * 1000)  # a neighbour aria2 touched at a piece boundary
    (d / "exit").write_text("0\n")
    shared = []
    job = core.advance(d, lambda p, s: shared.append((p.name, s)) or {"ok": True, "id": "f_x", "name": p.name})
    assert job["state"] == "done" and shared == [("film.mp4", "s1")] and not (d / "dl").exists()


def test_advance_falls_back_to_http_when_the_torrent_fails(home, monkeypatch):
    started = []
    monkeypatch.setattr(core, "start_aria2", lambda d, job, plan: started.append(plan) or job.update(pid=1, via="http"))
    d = _job(home, via="torrent", fallback=["https://archive.org/download/x/film.mp4", "  out=film.mp4"],
             fallback_stream={"path": "film.mp4", "length": 10, "offset": 0, "control": "film.mp4.aria2"},
             fallback_want=["film.mp4"], want=["x/film.mp4"])
    (d / "exit").write_text("7\n")
    job = core.advance(d, None)
    assert job["state"] == "downloading" and started == [{"input": ["https://archive.org/download/x/film.mp4", "  out=film.mp4"]}]
    assert job["want"] == ["film.mp4"] and job["stream"]["path"] == "film.mp4" and job["fell_back"] and job["fallback"] is None


def test_advance_failure_without_fallback(home):
    d = _job(home, via="http")
    (d / "exit").write_text("3\n")
    job = core.advance(d, None)
    assert job["state"] == "failed" and "404" in job["error"]


def test_advance_converts_an_mkv_then_hands_over_the_mp4(home, monkeypatch):
    d = _job(home)
    (d / "dl" / "film.mkv").write_bytes(b"m" * 50)
    (d / "exit").write_text("0\n")
    monkeypatch.setattr(core, "probe", lambda p: core.parse_probe(PROBE_MKV))
    monkeypatch.setattr(core, "ffmpeg_path", lambda: "/bin/ffmpeg")
    spawned = []
    monkeypatch.setattr(core, "spawn", lambda d, cmd, log, exit_file, **kw: spawned.append(cmd) or 4242)
    monkeypatch.setattr(core, "alive", lambda pid: True)
    job = core.advance(d, None)
    assert job["state"] == "converting" and spawned[0][-1].endswith("film.play.mp4") and "copy" in spawned[0]
    (d / "dl" / "film.play.mp4").write_bytes(b"p" * 40)
    (d / "convert.exit").write_text("0\n")
    names = []
    job = core.advance(d, lambda p, s: names.append(p.name) or {"ok": True, "name": p.name})
    assert job["state"] == "done" and names == ["film.play.mp4"] and job["converted"] == "film.play.mp4"


def test_cancel_stops_and_deletes(home, monkeypatch):
    d = _job(home)
    (d / "dl" / "part").write_bytes(b"1")
    monkeypatch.setattr(core, "stop_pid", lambda pid: None)
    assert core.cancel(d)["state"] == "cancelled" and not (d / "dl").exists()


def test_ia_refs_are_checked_against_the_item_licence_at_download(monkeypatch, home):
    """Any identifier can be passed as ia:…, so the item itself must be curated, openly licensed or old enough."""
    def meta_with(**md):
        monkeypatch.setattr(media, "_get_json", lambda url, **kw: {"files": [{"name": "film.mp4", "size": "10"}],
                                                                   "metadata": {"mediatype": "movies", **md}})
    meta_with(collection=["opensource_movies", "community"], title="The Matrix")
    with pytest.raises(PermissionError):
        media._ia_files("the-matrix")
    meta_with(collection=["classic_tv"], title="Some 1990s sitcom", year="1994")
    with pytest.raises(PermissionError):
        media._ia_files("sitcom")
    meta_with(collection=["opensource_movies"], title="Movie.2019.1080p.WEB-DL.x264",
              licenseurl="http://creativecommons.org/publicdomain/mark/1.0/")
    with pytest.raises(PermissionError, match="commercial release"):
        media._ia_files("rip")
    meta_with(collection=["classic_tv"], title="An old serial", year="1925")
    assert media._ia_files("serial")[4]["name"].startswith("Public domain")
    meta_with(collection=["opensource_movies"], title="My short", licenseurl="https://creativecommons.org/licenses/by/4.0/")
    files, title, kind, _, lic = media._ia_files("short")
    assert kind == "movie" and lic["name"] == "CC BY 4.0" and lic["attribution"]
    meta_with(collection=["SciFi_Horror", "feature_films"], title="Nosferatu")
    assert media._ia_files("nosf")[4]["name"] == "Public domain"
    monkeypatch.setattr(media, "_get_json", lambda url, **kw: {"files": [{"name": "a.mp3", "size": "10"}],
                                                               "metadata": {"mediatype": "audio", "collection": ["opensource_audio"], "year": "1925"}})
    with pytest.raises(PermissionError):  # the 95-year rule is for films and books, not sound recordings
        media._ia_files("old78")


def test_ia_job_carries_licence_and_credit(monkeypatch, home):
    monkeypatch.setattr(media, "_get_json", lambda url, **kw: {
        "files": [{"name": "short.mp4", "size": "10"}],
        "metadata": {"mediatype": "movies", "collection": ["opensource_movies"], "title": "My short",
                     "licenseurl": "https://creativecommons.org/licenses/by/4.0/"}})
    d = home / "media" / "jobs" / "m_00000000aa"
    d.mkdir(parents=True)
    r = media.resolve("ia:short", d, "legal")
    assert r["license"]["name"] == "CC BY 4.0" and "archive.org/details/short" in r["attribution"]
    assert core.public_status(d, {"id": "m_00000000aa", "state": "failed", "attribution": r["attribution"]})["attribution"]


def test_archive_community_collections_need_a_licence_or_an_old_year():
    q = src.ia_query("popeye", "movie")
    assert "classic_tv" in q and f"year:[1800 TO {src.PD_YEAR_US - 1}]" in q
    data = {"response": {"docs": [
        {"identifier": "new", "title": "Popeye", "mediatype": "movies", "year": "1980", "collection": ["cartoonsandanimation"]},
        {"identifier": "old", "title": "Popeye", "mediatype": "movies", "year": "1929", "collection": ["cartoonsandanimation"]},
    ]}}
    assert [r["ref"] for r in src.parse_archive(data, "popeye")] == ["ia:old"]


def test_search_drops_a_curated_copy_of_a_copyrighted_film_and_keeps_the_card(home, monkeypatch):
    """A copy filed in a curated collection must neither be offered nor suppress the where-to-watch card."""
    data = {"response": {"docs": [{"identifier": "matrix99", "title": "The Matrix (1999)", "mediatype": "movies",
                                   "year": "1999", "collection": ["feature_films"]}]}}
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: src.parse_archive(data, q))
    monkeypatch.setattr(src, "search_commons", lambda q, k, n: [])
    film = {**src.parse_wikidata_film(fx("wikidata_entities.json")["entities"]["Q83495"]), "kind": "movie", "title": "The Matrix", "image": None}
    monkeypatch.setattr(src, "lookup_film", lambda q: film)
    monkeypatch.setattr(media, "_torznab_config", lambda: {"url": "https://indexer.example/api", "apikey": ""})
    monkeypatch.setattr(media, "search_torznab", lambda *a: [{"ref": "tz:1", "source": "indexer", "title": "The Matrix", "kind": "movie"}])
    out = media.search_all("the matrix", "movie", "all", 8, "full")
    assert out["copyrighted"] and out["where_to"]
    assert not any(r["ref"] in ("ia:matrix99", "tz:1") for r in out["results"])


# ---------------------------------------------------------------------------------------------- media_search
def test_search_copyrighted_title_returns_a_where_to_watch_card(home, monkeypatch):
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: src.parse_archive(fx("ia_search_matrix.json"), q))
    monkeypatch.setattr(src, "search_commons", lambda q, k, n: [])
    ents = fx("wikidata_entities.json")["entities"]
    film = {**src.parse_wikidata_film(ents["Q83495"]), "kind": "movie", "title": "The Matrix",
            **src.parse_wikipedia_summary(fx("wikipedia_summary_matrix.json")), "image": None}
    monkeypatch.setattr(src, "lookup_film", lambda q: film)
    out = media.search_all("the matrix", "movie", "all", 8, "legal")
    assert out["copyrighted"] and out["where_to"]["markdown"].startswith("[The Matrix (1999)](hermes-title:w_")
    assert "do not download" in out["note"]
    cid = out["where_to"]["card"]
    card = json.loads((home / "media" / "cards" / f"{cid}.json").read_text())
    assert card["trailer"]["youtube"] == "_XrKhqC5rQQ" and card["synopsis"].startswith("The Matrix is a 1999")
    assert card["links"][0]["url"].startswith("https://www.justwatch.com/")
    assert not any("Matrix Reloaded" in r["title"] for r in out["results"])


def test_search_public_domain_film_gives_downloads_and_no_card(home, monkeypatch):
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: src.parse_archive(fx("ia_search_nosferatu.json"), q))
    monkeypatch.setattr(src, "search_commons", lambda q, k, n: src.parse_commons(fx("commons_nosferatu.json"), n))
    nosf = {**src.parse_wikidata_film(fx("wikidata_entities.json")["entities"]["Q151895"]), "kind": "movie"}
    monkeypatch.setattr(src, "lookup_film", lambda q: nosf)
    out = media.search_all("nosferatu 1922", "movie", "all", 5, "legal")
    assert "where_to" not in out and out["results"][0]["ref"].startswith(("ia:", "wc:"))
    assert all(r.get("license") for r in out["results"])
    # The same film on Commons folds into the best copy ("also"); alone, it gets a stored legal ref.
    folded = [r for r in out["results"] if r.get("also")]
    assert folded and {folded[0]["source"], *folded[0]["also"]} >= {"Wikimedia Commons", "Internet Archive"}
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: [])
    out = media.search_all("nosferatu 1922", "movie", "all", 5, "legal")
    wc = [r for r in out["results"] if r["ref"].startswith("wc:")]
    assert wc and media._lookup_ref(wc[0]["ref"])["type"] == "legal" and media._lookup_ref(wc[0]["ref"])["commons"]


def test_search_withholds_recent_uncurated_uploads_when_the_copyright_lookup_is_down(home, monkeypatch):
    """M1 (F8): the lookup failing used to fail OPEN: a 2026 'CC BY-SA' re-upload of Harry Potter was offered as legal."""
    data = {"response": {"docs": [
        {"identifier": "tome-hp", "title": "Harry Potter and the Philosopher's Stone", "mediatype": "texts", "year": "2026",
         "licenseurl": "https://creativecommons.org/licenses/by-sa/4.0/", "collection": ["opensource"]},
        {"identifier": "hp-old", "title": "Harry Potter and the Philosopher's Stone", "mediatype": "texts", "year": "1890",
         "collection": ["opensource"]}]}}
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: src.parse_archive(data, q))
    monkeypatch.setattr(src, "search_gutenberg", lambda q, n: [])
    monkeypatch.setattr(src, "search_standard_ebooks", lambda q, n: [])
    monkeypatch.setattr(src, "search_librivox", lambda q, n: [])
    monkeypatch.setattr(src, "search_openlibrary", lambda q, n: (_ for _ in ()).throw(OSError("connection reset")))
    down = media.search_all("harry potter and the philosopher's stone", "book", "all", 8, "legal")
    refs = [r["ref"] for r in down["results"]]
    assert "ia:tome-hp" not in refs and "ia:hp-old" in refs  # age-based public domain stays
    assert down["withheld"] == 1 and "lookup" in down["note"]
    # With the lookup answering (nothing found for the work) the behaviour is unchanged: the upload is still listed.
    monkeypatch.setattr(src, "search_openlibrary", lambda q, n: ([], []))
    up = media.search_all("harry potter and the philosopher's stone", "book", "all", 8, "legal")
    assert "ia:tome-hp" in [r["ref"] for r in up["results"]] and "withheld" not in up


def test_search_withholds_recent_uncurated_uploads_when_the_film_lookup_times_out(home, monkeypatch):
    data = {"response": {"docs": [{"identifier": "dune24", "title": "Dune Part Two", "mediatype": "movies", "year": "2024",
                                   "licenseurl": "https://creativecommons.org/licenses/by/4.0/", "collection": ["opensource_movies"]}]}}
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: src.parse_archive(data, q))
    monkeypatch.setattr(src, "search_commons", lambda q, k, n: [])
    def broken(q):
        raise OSError("wikidata down")
    monkeypatch.setattr(src, "lookup_film", broken)
    out = media.search_all("dune part two", "movie", "all", 5, "legal")
    assert not any(r["ref"] == "ia:dune24" for r in out["results"]) and out["withheld"] == 1


def test_search_tolerates_a_failing_catalog(home, monkeypatch):
    def boom(*a):
        raise OSError("down")
    monkeypatch.setattr(src, "search_gutenberg", boom)
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: [])
    monkeypatch.setattr(src, "search_standard_ebooks", lambda q, n: src.parse_standard_ebooks(fx("standardebooks_pride.xml"), n))
    monkeypatch.setattr(src, "search_openlibrary", lambda q, n: src.parse_openlibrary(fx("openlibrary.json"), n))
    monkeypatch.setattr(src, "search_librivox", lambda q, n: src.parse_librivox(fx("librivox.json"), n))
    out = media.search_all("pride and prejudice", "book", "all", 5, "legal")
    assert out["source_errors"] == {"Project Gutenberg": "down"}
    assert out["results"][0]["source"] == "Standard Ebooks" and "where_to" not in out


# ---------------------------------------------------------------------------------------------- sidecar routes
async def call(store, method, path, headers=None):
    status, hdrs, out = await store.handle(method, path, headers or {}, b"")
    if out is not None and not isinstance(out, (bytes, bytearray)):
        out = b"".join([c async for c in out])
    return status, hdrs, out


@pytest.fixture
def store(home):
    return FileStore(home, min_free=0)


def _stream_job(home: Path, size: int, have: list[int], piece: int = 1024, name: str = "film.mp4", **extra) -> Path:
    d = _job(home, stream={"path": name, "length": size, "offset": 0, "control": name + ".aria2"}, pid=os.getpid(), **extra)
    data = bytes(i % 251 for i in range(size))
    with open(d / "dl" / name, "wb") as fh:  # sparse like aria2 with --file-allocation=none: only finished pieces written
        for i in have:
            fh.seek(i * piece)
            fh.write(data[i * piece:(i + 1) * piece])
    (d / "dl" / (name + ".aria2")).write_bytes(core.build_control(piece, size, have))
    return d


async def test_stream_range_206_on_a_growing_file(store, home):
    size = 8 * 1024
    data = bytes(i % 251 for i in range(size))
    d = _stream_job(home, size, [0, 1, 2])
    st, h, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa/stream", {"range": "bytes=0-1"})
    assert st == 206 and body == data[:2] and h["content-range"] == f"bytes 0-1/{size}" and h["content-type"] == "video/mp4"
    assert h["accept-ranges"] == "bytes" and h["content-length"] == "2"
    st, h, _ = await call(store, "HEAD", "/hermes-cloud/files/media/m_00000000aa/stream", {"range": "bytes=1024-"})
    assert st == 206 and h["content-range"] == f"bytes 1024-{size - 1}/{size}"
    st, h, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa/stream", {"range": f"bytes={size}-"})
    assert st == 416 and h["content-range"] == f"bytes */{size}"

    # Bytes 3072.. are not there yet: the body waits for them, then carries on as pieces land.
    async def grow():
        await asyncio.sleep(0.3)
        with open(d / "dl" / "film.mp4", "r+b") as fh:
            fh.seek(3072)
            fh.write(data[3072:])
        (d / "dl" / "film.mp4.aria2").write_bytes(core.build_control(1024, size, list(range(8))))
    task = asyncio.create_task(grow())
    st, h, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa/stream", {"range": "bytes=2048-"})
    await task
    assert st == 206 and body == data[2048:] and h["content-range"] == f"bytes 2048-{size - 1}/{size}"


async def test_stream_open_range_is_capped_while_downloading(store, home, monkeypatch):
    import hermes_cloud.files as files_mod
    monkeypatch.setattr(files_mod, "MEDIA_STREAM_WINDOW", 2048)
    _stream_job(home, 8 * 1024, list(range(8)))
    st, h, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa/stream", {"range": "bytes=1000-"})
    assert st == 206 and h["content-range"] == "bytes 1000-3047/8192" and len(body) == 2048


async def test_stream_buffering_503_when_the_first_bytes_are_missing(store, home, monkeypatch):
    import hermes_cloud.files as files_mod
    monkeypatch.setattr(files_mod, "MEDIA_FIRST_BYTES_S", 0.2)
    _stream_job(home, 8 * 1024, [0])
    st, h, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa/stream", {"range": "bytes=4096-"})
    assert st == 503 and h["retry-after"] == "2" and json.loads(body)["error"]["code"] == "buffering"


async def test_stream_finished_download_and_done_job(store, home):
    d = _stream_job(home, 4096, [0, 1, 2, 3])
    (d / "dl" / "film.mp4.aria2").unlink()
    (d / "exit").write_text("0\n")
    st, h, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa/stream", {"range": "bytes=-100"})
    assert st == 206 and h["content-range"] == "bytes 3996-4095/4096" and len(body) == 100
    job = core.read_job(d)
    job.update(state="done", files=[{"ok": True, "id": "f_aaaaaaaaaaaaaaaaaaaa", "name": "film.mp4", "kind": "video"}])
    core.write_job(d, job)
    st, _, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa/stream", {"range": "bytes=0-"})
    assert st == 409 and json.loads(body)["files"][0]["id"] == "f_aaaaaaaaaaaaaaaaaaaa"


async def test_media_status_route_reports_stream_readiness_and_hands_over(store, home, monkeypatch):
    d = _stream_job(home, 8 * 1024 * 1024, list(range(5)), piece=1024 * 1024, name="film.webm", source="Wikimedia Commons")
    st, _, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa")
    s = json.loads(body)
    assert st == 200 and s["state"] == "downloading" and s["stream"]["playable"] and s["stream"]["ready"]
    assert s["stream"]["buffered"] == 5 * 1024 * 1024 and s["stream"]["mime"] == "video/webm"
    # Finished (a long WebM is kept as it is): the sidecar hands it over itself and lists the stored file.
    with open(d / "dl" / "film.webm", "r+b") as fh:
        fh.truncate(8 * 1024 * 1024)
    (d / "dl" / "film.webm.aria2").unlink()
    (d / "exit").write_text("0\n")
    monkeypatch.setattr(core, "probe", lambda p: {"video": "vp9", "audio": "opus", "duration": 5000})
    st, _, body = await call(store, "GET", "/hermes-cloud/files/media/m_00000000aa")
    s = json.loads(body)
    assert st == 200 and s["state"] == "done" and s["files"][0]["kind"] == "video" and s["files"][0]["id"].startswith("f_")
    st, _, _ = await call(store, "GET", f"/hermes-cloud/files/{s['files'][0]['id']}", {"range": "bytes=0-9"})
    assert st == 206


async def test_media_cancel_and_card_routes(store, home, monkeypatch):
    monkeypatch.setattr(core, "stop_pid", lambda pid: None)
    _job(home)
    st, _, body = await call(store, "DELETE", "/hermes-cloud/files/media/m_00000000aa")
    assert st == 200 and json.loads(body)["state"] == "cancelled"
    st, _, _ = await call(store, "GET", "/hermes-cloud/files/media/m_zzzz")
    assert st == 404
    root = home / "media" / "cards"
    root.mkdir(parents=True)
    (root / "w_0123456789.json").write_text(json.dumps({"id": "w_0123456789", "title": "The Matrix", "imageType": "image/png"}))
    (root / "w_0123456789.img").write_bytes(b"\x89PNG")
    st, _, body = await call(store, "GET", "/hermes-cloud/files/media/w_0123456789")
    assert st == 200 and json.loads(body)["title"] == "The Matrix"
    st, h, body = await call(store, "GET", "/hermes-cloud/files/media/w_0123456789/image")
    assert st == 200 and h["content-type"] == "image/png" and body == b"\x89PNG"
    st, _, _ = await call(store, "GET", "/hermes-cloud/files/media/w_0123456789/image", {"if-none-match": h["etag"]})
    assert st == 304


# ---------------------------------------------------------------------------------------------- review: limits, paths, SSRF
def _torrent(info: bytes) -> bytes:
    return b"d4:info" + info + b"e"


@pytest.mark.parametrize("info", [
    b"d4:name2:..12:piece lengthi16384e6:lengthi1ee",
    b"d4:name4:film12:piece lengthi16384e5:filesld6:lengthi1e4:pathl2:..6:passwdeeee",
    b"d4:name4:film12:piece lengthi16384e5:filesld6:lengthi1e4:pathl7:a/b.mkveeee",
    b"d4:name4:film12:piece lengthi16384e5:filesld6:lengthi1e4:pathleeee",
])
def test_torrent_with_an_unsafe_path_is_refused(info):
    with pytest.raises(ValueError, match="unsafe"):
        core.torrent_layout(_torrent(info))


def test_window_and_pick_files_stay_inside_the_download_folder(home):
    d = _job(home, stream={"path": "../job.json", "length": 10, "offset": 0, "control": "../job.json.aria2"})
    assert core.window(d, core.read_job(d)) is None
    assert core.inside(d, "a/../../x") is None and core.inside(d, "/etc/passwd") is None and core.inside(d, "a/b") == d / "a" / "b"
    (d / "dl" / "ok.mp4").write_bytes(b"1")
    assert core.pick_files(d / "dl", "movie", ["../job.json"]) == [d / "dl" / "ok.mp4"]


def test_window_learns_an_unknown_http_length_from_the_control_file(home):
    d = _job(home, stream={"path": "a.mp4", "length": 0, "offset": 0, "control": "a.mp4.aria2"})
    (d / "dl" / "a.mp4").write_bytes(b"x" * 2048)
    (d / "dl" / "a.mp4.aria2").write_bytes(core.build_control(1024, 4096, [0, 1]))
    win = core.window(d, core.read_job(d))
    assert win.length == 4096 and win.has(0, 2048) and not win.has(2048, 2049)


def test_watchdog_limit_fails_the_job_without_the_http_fallback(home, monkeypatch):
    started = []
    monkeypatch.setattr(core, "start_aria2", lambda d, job, plan: started.append(plan))
    d = _job(home, via="torrent", fallback=["https://archive.org/download/x/a.mp4", "  out=a.mp4"])
    (d / "dl" / "part").write_bytes(b"1")
    (d / "limit").write_text("size\n")
    (d / "exit").write_text("143\n")
    job = core.advance(d, None)
    assert job["state"] == "failed" and "limit" in job["error"] and not started and not (d / "dl").exists()


def test_watchdog_stops_a_process_over_its_time_limit(home, monkeypatch):
    import time as _t
    monkeypatch.setenv("VIXI_MEDIA_WATCH_S", "0.2")
    d = _job(home)
    pid = core.spawn(d, ["sleep", "30"], log="x.log", exit_file="exit", max_s=0)
    deadline = _t.monotonic() + 15
    while core.exit_code(d, "exit") is None and _t.monotonic() < deadline:
        _t.sleep(0.1)
    core.stop_pid(pid, 1.0)
    assert core.exit_code(d, "exit") not in (None, "0") and core.limit_error(d) and "hour limit" in core.limit_error(d)


def test_stop_pid_kills_a_group_that_ignores_sigterm(home):
    import subprocess as sp
    import time as _t
    p = sp.Popen(["/bin/sh", "-c", "trap '' TERM; sleep 30 & wait"], start_new_session=True)
    _t.sleep(0.2)
    t0 = _t.monotonic()
    core.stop_pid(p.pid, 0.5)
    p.wait(timeout=5)
    assert _t.monotonic() - t0 < 5 and p.returncode != 0


def test_cancel_while_another_step_holds_the_lock_ends_cancelled(home, monkeypatch):
    monkeypatch.setattr(core, "stop_pid", lambda pid: None)
    d = _job(home)
    (d / "dl" / "part").write_bytes(b"1")
    (d / "exit").write_text("0\n")

    def share(path, session):  # the hand-over runs (holding the lock) while the user presses Cancel
        (d / core.CANCEL_MARK).write_text("1")
        return {"ok": False, "name": path.name, "error": {"code": "x", "message": "x"}}
    job = core.advance(d, share)
    assert job["state"] == "cancelled" and core.read_job(d)["state"] == "cancelled" and not (d / "dl").exists()


def test_user_links_to_private_addresses_are_refused(home, monkeypatch):
    d = home / "media" / "jobs" / "m_0000000000"
    d.mkdir(parents=True)
    for ip in ("127.0.0.1", "169.254.169.254", "10.0.0.5", "::1", "fd00::1"):
        monkeypatch.setattr(media.socket, "getaddrinfo", lambda host, port, _ip=ip, **kw: [(2, 1, 6, "", (_ip, port))])
        with pytest.raises(PermissionError, match="private or local"):
            media.resolve("http://internal.example/film.mp4", d, "full")
    with pytest.raises(ValueError):
        media.resolve("http://user:pw@example.com/a.mp4", d, "full")


def test_aria2_input_lines_cannot_be_injected():
    assert "\n" not in media._safe_out("a.mp4\n  dir=/opt/data") and media._safe_out("..") == "download"
    with pytest.raises(ValueError):
        media._input_url("https://example.com/a.mp4\n  dir=/")
    assert media._input_url("https://a.example/x.epub\thttps://b.example/x.epub")


def test_active_job_cap(home, monkeypatch):
    monkeypatch.setattr(core, "alive", lambda pid: True)
    for i in range(media.MAX_ACTIVE_JOBS):
        _job(home, jid=f"m_00000000b{i}", pid=123)
    with pytest.raises(ValueError, match="already running"):
        media.start_job("ia:anything", session_id=None)


# ---------------------------------------------------------------------------------------------- local e2e fixes (2026-11-18)
def test_uncurated_uploads_naming_a_copyrighted_work_are_dropped_whatever_year_or_licence():
    meta = {"title": "Harry Potter and the Philosopher's Stone", "year": 2013, "kind": "book"}
    ia = lambda title, year=None: {"source": "Internet Archive", "title": title, "year": year}  # noqa: E731
    assert media._copy_of(ia("Harry Potter and the Philosopher's Stone", 2026), meta)  # "CC BY-SA" re-upload
    assert media._copy_of(ia("Harry Potter And The Philosopher's Stone PDF", 2000), meta)
    assert media._copy_of({"source": "Internet Archive", "title": "TV PROMO 1- DUNE PART TWO"}, {"title": "Dune: Part Two", "year": 2024})
    assert not media._copy_of(ia("Nosferatu", 1922), {"title": "Nosferatu", "year": 2024})  # public domain by age
    assert not media._copy_of(ia("A History of Wizards", 2010), meta)
    curated = {"source": "Internet Archive (curated)", "title": "Nosferatu", "year": 1922}
    assert not media._copy_of(curated, {"title": "Nosferatu", "year": 2024})


def test_an_album_query_with_its_artist_names_the_work():
    assert media._names_work("Abbey Road Beatles", {"kind": "music", "title": "Abbey Road", "by": "The Beatles"})
    assert media._names_work("Taylor Swift 1989", {"kind": "music", "title": "1989", "by": "Taylor Swift"})
    assert not media._names_work("Moonlight Sonata", {"kind": "music", "title": "Moonlight", "by": "Someone"})


def test_commons_midi_is_not_offered():
    page = lambda n, mime: {"index": n, "title": f"File:x{n}", "imageinfo": [{  # noqa: E731
        "mime": mime, "url": f"https://upload.wikimedia.org/x{n}", "size": 1000,
        "extmetadata": {"LicenseShortName": {"value": "Public domain"}}}]}
    res = src.parse_commons({"query": {"pages": {"1": page(1, "audio/midi"), "2": page(2, "audio/ogg")}}}, 5)
    assert [r["_download"]["urls"][0] for r in res] == ["https://upload.wikimedia.org/x2"]


def test_gutenberg_from_the_archive_mirror_when_gutendex_is_slow(monkeypatch):
    docs = {"response": {"docs": [{"identifier": "prideandprejudic01342gut", "title": "Pride and Prejudice", "creator": "Austen, Jane"},
                                  {"identifier": "prideandprejudic01342gut", "title": "dup"},
                                  {"identifier": "somethingelse", "title": "not gutenberg"}]}}
    res = src.parse_ia_gutenberg(docs, 5)
    assert [(r["ref"], r["source"], r["by"]) for r in res] == [("gb:1342", "Project Gutenberg", "Austen, Jane")]

    def slow(*a, **k):
        raise TimeoutError("gutendex timed out")
    monkeypatch.setattr(src, "get_json", lambda url, **k: slow() if "gutendex" in url else docs)
    assert [r["ref"] for r in src.search_gutenberg("pride and prejudice", 5)] == ["gb:1342"]


def test_librivox_falls_back_to_the_archive_collection(monkeypatch):
    import urllib.error
    docs = {"response": {"docs": [{"identifier": "adventures_holmes", "title": "The Adventures of Sherlock Holmes", "downloads": 9}]}}

    def get_json(url, **k):
        if "librivox.org" in url:
            raise urllib.error.HTTPError(url, 404, "no match", None, None)
        assert "librivoxaudio" in urllib.parse.unquote_plus(url)
        return docs
    import urllib.parse
    monkeypatch.setattr(src, "get_json", get_json)
    res = src.search_librivox("Sherlock Holmes", 5)
    assert [(r["ref"], r["source"], r["kind"]) for r in res] == [("ia:adventures_holmes", "LibriVox", "audiobook")]


def test_ccmixter_downloads_send_the_track_page_as_referer(home):
    ref = media._remember_ref({"type": "legal", "title": "t", "kind": "music", "source": "ccMixter",
                               "urls": ["https://ccmixter.org/content/a/a_-_t.mp3"], "out": "a_-_t.mp3",
                               "referer": "https://ccmixter.org/files/a/1"}, "cc:")
    r = media.resolve(ref, home, "legal")
    assert r["plan"]["input"] == ["https://ccmixter.org/content/a/a_-_t.mp3", "  out=a_-_t.mp3", "  referer=https://ccmixter.org/files/a/1"]
    lic = src.parse_ccmixter([{"upload_name": "t", "user_name": "a", "license_name": "Attribution (3.0)",
                               "license_url": "http://creativecommons.org/licenses/by/3.0/", "file_page_url": "https://ccmixter.org/files/a/1",
                               "files": [{"download_url": "https://ccmixter.org/content/a/a_-_t.mp3", "file_name": "a_-_t.mp3",
                                          "file_format_info": {"media-type": "audio", "default-ext": "mp3"}}]}], 5)
    assert lic and lic[0]["_download"]["referer"] == "https://ccmixter.org/files/a/1"


def test_ia_torrent_webseed_keeps_the_info_hash_and_drops_stale_datanodes():
    import hashlib
    info = b"d6:lengthi5e4:name3:abc12:piece lengthi16384e6:pieces20:" + b"x" * 20 + b"e"
    raw = (b"d" + core.bencode(b"announce") + core.bencode(b"http://bt1.archive.org:6969/announce") + b"4:info" + info
           + core.bencode(b"url-list") + core.bencode([b"http://archive.org/download/", b"http://ia700302.us.archive.org/10/items"]) + b"e")
    new = core.ia_torrent_webseed(raw)
    assert info in new and core.bdecode(new)[b"url-list"] == [b"https://archive.org/download/"]
    assert core.torrent_layout(new)["webseeds"] == ["https://archive.org/download/"]
    assert hashlib.sha1(info).digest() == hashlib.sha1(core.bencode(core.bdecode(new)[b"info"])).digest()
    assert core.bdecode(core.ia_torrent_webseed(new)) == core.bdecode(new)
    with pytest.raises(ValueError):
        core.ia_torrent_webseed(b"l1:ae")


def test_handover_waits_for_an_unreachable_files_service_instead_of_failing(home):
    d = _job(home, want=["film.mp4"])
    (d / "dl" / "film.mp4").write_bytes(b"x" * 100)
    (d / "exit").write_text("0\n")

    def down(p, s):
        raise ConnectionError("hermes-cloud-agent unreachable")
    job = core.advance(d, down)
    assert job["state"] == "sharing" and (d / "dl" / "film.mp4").is_file()
    job = core.advance(d, lambda p, s: {"ok": True, "id": "f_1", "name": p.name})
    assert job["state"] == "done" and job["files"][0]["id"] == "f_1" and "share_retry_since" not in job


def test_handover_gives_up_after_the_retry_window(home, monkeypatch):
    d = _job(home, want=["film.mp4"])
    (d / "dl" / "film.mp4").write_bytes(b"x" * 100)
    (d / "exit").write_text("0\n")
    monkeypatch.setattr(core, "SHARE_RETRY_S", 0)

    def down(p, s):
        raise ConnectionError("unreachable")
    assert core.advance(d, down)["state"] == "failed"


def test_search_with_the_author_in_the_query_keeps_a_public_domain_novel_downloadable(home, monkeypatch):
    """F8 reachability eval: "Pride and Prejudice Jane Austen" got a where-to card (an OL record of a 2018 edition) next
    to its Standard Ebooks copy, and the model answered with the card instead of the download."""
    se = {"ref": "se:jane-austen/pride-and-prejudice", "source": "Standard Ebooks", "title": "Pride and Prejudice",
          "kind": "book", "by": "Jane Austen", "year": None, "format": "EPUB", "size": "812 KB",
          "license": {"name": "Public domain in the US (CC0 edition)"}}
    ol_edition = {"title": "Pride and Prejudice", "by": "Jane Austen", "year": 2018, "access": "borrowable", "key": "/works/OL1W"}
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: [])
    monkeypatch.setattr(src, "search_gutenberg", lambda q, n: [])
    monkeypatch.setattr(src, "search_librivox", lambda q, n: [])
    monkeypatch.setattr(src, "search_standard_ebooks", lambda q, n: [dict(se)])
    monkeypatch.setattr(src, "search_openlibrary", lambda q, n: ([], [ol_edition]))
    out = media.search_all("pride and prejudice jane austen", "book", "all", 8, "legal")
    assert "where_to" not in out and not out.get("copyrighted")
    assert [r["ref"] for r in out["results"]] == ["se:jane-austen/pride-and-prejudice"]
    # A copyrighted novel with the author in the query still gets its card (nothing curated matches it).
    ol_hp = {"title": "Project Hail Mary", "by": "Andy Weir", "year": 2021, "access": "borrowable", "key": "/works/OL2W"}
    monkeypatch.setattr(src, "search_standard_ebooks", lambda q, n: [])
    monkeypatch.setattr(src, "search_openlibrary", lambda q, n: ([], [ol_hp]))
    out = media.search_all("project hail mary andy weir", "book", "all", 8, "legal")
    assert out["copyrighted"] and out["where_to"]


def test_name_score_tolerates_a_kind_word_a_subtitle_and_the_creator():
    assert src.core_title("The Fellowship of the Ring audiobook") == "The Fellowship of the Ring"
    assert src.core_title("Project Hail Mary: A Novel") == "Project Hail Mary"
    assert src.name_score("project hail mary book", "Project Hail Mary: A Novel") >= 0.95
    assert src.name_score("project hail mary andy weir", "Project Hail Mary", "Andy Weir") >= 0.75
    assert src.name_score("hail mary", "Project Hail Mary: A Novel") < 0.75   # a fragment is not the work
    assert src.name_score("dune", "Dune Messiah") < 0.75


def test_search_card_for_a_copyrighted_book_asked_with_a_kind_word_and_a_subtitled_catalog_title(home, monkeypatch):
    ol = {"title": "Project Hail Mary: A Novel", "by": None, "year": 2021, "access": "no_ebook", "key": "/works/OL3W"}
    for fn in ("search_archive", "search_gutenberg", "search_librivox", "search_standard_ebooks"):
        monkeypatch.setattr(src, fn, (lambda q, k, n: []) if fn == "search_archive" else (lambda q, n: []))
    monkeypatch.setattr(src, "search_openlibrary", lambda q, n: ([], [ol]))
    out = media.search_all("project hail mary book", "book", "all", 8, "legal")
    assert out["copyrighted"] and out["where_to"]["title"].startswith("Project Hail Mary")


def test_audiobook_search_has_the_title_lookup_too(home, monkeypatch):
    """F8 reachability eval: audiobooks had no copyright lookup, so a copyrighted audiobook got no where-to card and an
    uncurated upload of it was offered."""
    data = {"response": {"docs": [{"identifier": "lotr-ab", "title": "The Fellowship Of The Ring Audiobbook", "mediatype": "audio",
                                   "year": "2019", "licenseurl": "https://creativecommons.org/licenses/by/4.0/", "collection": ["opensource_audio"]}]}}
    ol = {"title": "The Fellowship of the Ring", "by": "J.R.R. Tolkien", "year": 1954, "access": "no_ebook", "key": "/works/OL4W"}
    monkeypatch.setattr(src, "search_archive", lambda q, k, n: src.parse_archive(data, q))
    monkeypatch.setattr(src, "search_librivox", lambda q, n: [])
    monkeypatch.setattr(src, "search_openlibrary", lambda q, n: ([], [ol]))
    out = media.search_all("the fellowship of the ring audiobook", "audiobook", "all", 8, "legal")
    assert out["copyrighted"] and out["where_to"]["title"] == "The Fellowship of the Ring"
    assert not any(r["ref"] == "ia:lotr-ab" for r in out["results"])
    # the lookup failing is not a licence: the recent uncurated upload is withheld
    monkeypatch.setattr(src, "search_openlibrary", lambda q, n: (_ for _ in ()).throw(OSError("down")))
    down = media.search_all("the fellowship of the ring audiobook", "audiobook", "all", 8, "legal")
    assert not any(r["ref"] == "ia:lotr-ab" for r in down["results"]) and down.get("withheld") == 1
