import hashlib
from pathlib import Path

import pytest

from conftest import HAVE_FFMPEG, HAVE_LO, HAVE_RSVG, HAVE_TESS, err, needs_ffmpeg, needs_lo, needs_tess, ok

# key, kind, mime prefix, text that inspect must find (None = skip), expect >=1 image, needs
CASES = [
    ("image_jpg", "image", "image/jpeg", None, True, None),
    ("image_png", "image", "image/png", None, True, None),
    ("image_alpha_png", "image", "image/png", None, True, None),
    ("image_bmp", "image", "image/bmp", None, True, None),
    ("image_tiff", "image", "image/tiff", None, True, None),
    ("image_webp", "image", "image/webp", None, True, None),
    ("image_gif", "image", "image/gif", None, True, None),
    ("image_ico", "image", "image/vnd.microsoft.icon", None, True, None),
    ("image_heic", "image", "image/heic", None, True, None),
    ("image_avif", "image", "image/avif", None, True, None),
    ("image_svg", "image", "image/svg+xml", "Hermes", True, "rsvg"),
    ("pdf", "pdf", "application/pdf", "Quarterly report page 2", False, None),
    ("docx", "document", "application/vnd.openxmlformats-officedocument.wordprocessingml", "| Alpha | 2026-11-01 |", False, None),
    ("doc", "document", "application/msword", "Ship the files feature", False, "lo"),
    ("odt", "document", "application/vnd.oasis.opendocument.text", "# Minutes", False, None),
    ("rtf", "document", "application/rtf", "budget", False, "lo"),
    ("epub", "document", "application/epub+zip", "quiet morning", False, None),
    ("xlsx", "spreadsheet", "application/vnd.openxmlformats-officedocument.spreadsheetml", "| 4 | Total | =SUM(B2:B3) | =SUM(C2:C3) |", False, None),
    ("xls", "spreadsheet", "application/vnd.ms-excel", "North", False, "lo"),
    ("ods", "spreadsheet", "application/vnd.oasis.opendocument.spreadsheet", "apple", False, None),
    ("csv", "spreadsheet", "text/csv", "Linus", False, None),
    ("tsv", "spreadsheet", "text/tab-separated-values", "Ada", False, None),
    ("csv_latin1", "spreadsheet", "text/csv", "Málaga", False, None),
    ("pptx", "presentation", "application/vnd.openxmlformats-officedocument.presentationml", "Mention the waitlist", False, None),
    ("ppt", "presentation", "application/vnd.ms-powerpoint", "Launch Plan", False, "lo"),
    ("odp", "presentation", "application/vnd.oasis.opendocument.presentation", "Launch Plan", False, "lo"),
    ("notes.txt", "text", "text/plain", "buy milk", False, None),
    ("readme.md", "text", "text/markdown", "**markdown**", False, None),
    ("script.py", "code", "text/x-python", "def add", False, None),
    ("data.json", "data", "application/json", '"Ada"', False, None),
    ("config.yaml", "data", "application/yaml", "port: 8080", False, None),
    ("feed.xml", "data", "application/xml", "Item one", False, None),
    ("page.html", "text", "text/html", "# Welcome", False, None),
    ("nb.ipynb", "code", "application/x-ipynb+json", "print(42)", False, None),
    ("legacy.txt", "text", "text/plain", "Café crème", False, None),
    ("eml", "document", "message/rfc822", "numbers are attached", False, None),
    ("sqlite", "data", "application/vnd.sqlite3", "Table users (2 rows)", False, None),
    ("binary", "other", "application/octet-stream", "HERMES_MARKER_STRING", False, None),
    ("wav", "audio", "audio/wav", None, False, "ffmpeg"),
    ("flac", "audio", "audio/flac", None, False, "ffmpeg"),
    ("mp3", "audio", "audio/mpeg", None, False, "ffmpeg"),
    ("mp4", "video", "video/mp4", None, True, "ffmpeg"),
    ("zip", "archive", "application/zip", "docs/readme.txt", False, None),
    ("tgz", "archive", "application/gzip", "sub/readme.md", False, None),
    ("7z", "archive", "application/x-7z-compressed", "notes.txt", False, None),
    ("gz", "archive", "application/gzip", "single.txt", False, None),
    ("bz2", "archive", "application/x-bzip2", "single.txt", False, None),
    ("xz", "archive", "application/x-xz", "single.txt", False, None),
    ("model_stl", "model3d", "model/stl", "8 vertices, 12 faces", True, None),
    ("model_obj", "model3d", "model/obj", "12 faces", True, None),
    ("model_ply", "model3d", "model/ply", "12 faces", True, None),
    ("model_off", "model3d", "model/off", "12 faces", True, None),
    ("model_glb", "model3d", "model/gltf-binary", "12 faces", True, None),
    ("model_gltf", "model3d", "model/gltf+json", "12 faces", True, None),
    ("model_3mf", "model3d", "model/3mf", "12 faces", True, None),
    ("model_dae", "model3d", "model/vnd.collada+xml", "12 faces", True, None),
    ("font_ttf", "font", "font/ttf", "DejaVu Sans", True, None),
    ("font_woff", "font", "font/woff", "DejaVu Sans", True, None),
    ("font_woff2", "font", "font/woff2", "DejaVu Sans", True, None),
]


def _skip(fx, key, needs):
    if key not in fx:
        pytest.skip(f"fixture {key} not available here")
    if needs == "lo" and not HAVE_LO or needs == "ffmpeg" and not HAVE_FFMPEG or needs == "rsvg" and not HAVE_RSVG:
        pytest.skip(f"{needs} missing")


@pytest.mark.parametrize("key,kind,mime,text,want_img,needs", CASES, ids=[c[0] for c in CASES])
def test_info(fx, key, kind, mime, text, want_img, needs):
    _skip(fx, key, None if needs in ("lo", "rsvg") else needs)
    p = fx[key]
    d = ok("info", p)
    assert d["kind"] == kind, d
    assert d["mime"].startswith(mime), d
    assert d["size"] == p.stat().st_size
    assert d["sha256"] == hashlib.sha256(p.read_bytes()).hexdigest()
    if kind == "image" and key != "image_svg":
        assert d["width"] > 0 and d["height"] > 0
    if key == "image_svg":
        assert (d["width"], d["height"]) == (200, 120)
    if key == "pdf":
        assert d["pages"] == 3
    if kind in ("audio", "video"):
        assert d["durationS"] > 2


@pytest.mark.parametrize("key,kind,mime,text,want_img,needs", CASES, ids=[c[0] for c in CASES])
def test_inspect(fx, key, kind, mime, text, want_img, needs, tmp_path):
    _skip(fx, key, needs)
    d = ok("inspect", fx[key], "--out-dir", tmp_path)
    assert d["kind"] == kind
    assert set(d) >= {"ok", "kind", "mime", "size", "meta", "text", "truncated", "images", "notes"}
    if text:
        assert text in d["text"], d["text"][:3000]
    if want_img:
        assert d["images"], d
    for im in d["images"]:
        p = Path(im["path"])
        assert p.exists() and p.parent == tmp_path
        assert max(im["width"], im["height"]) <= 1568
        assert p.stat().st_size <= 3.5 * 1024 * 1024
        assert p.suffix in (".png", ".jpg")


def test_inspect_exif_and_animation(fx, tmp_path):
    d = ok("inspect", fx["image_jpg"], "--out-dir", tmp_path)
    assert d["meta"]["exif"]["make"] == "HermesCam"
    d = ok("inspect", fx["image_gif"], "--out-dir", tmp_path)
    assert any("3 frames" in n for n in d["notes"])


def test_inspect_pdf_render_pages_and_meta(fx, tmp_path):
    d = ok("inspect", fx["pdf"], "--pages", "2-3", "--render", "--out-dir", tmp_path)
    assert "--- page 2 ---" in d["text"] and "--- page 1 ---" not in d["text"]
    assert [im["caption"] for im in d["images"]] == ["page 2", "page 3"]
    assert d["meta"]["title"] == "Quarterly Report" and d["meta"]["pages"] == 3


def test_inspect_pdf_max_chars_truncates(fx, tmp_path):
    d = ok("inspect", fx["pdf"], "--max-chars", "1000", "--out-dir", tmp_path)
    assert len(d["text"]) <= 1000


@needs_tess
def test_inspect_scanned_pdf_ocr(fx, tmp_path):
    d = ok("inspect", fx["scanned"], "--out-dir", tmp_path)
    assert "[OCR]" in d["text"] and "4471" in d["text"], d["text"]
    assert d["meta"]["scannedPages"] == [1]
    assert d["images"], "scanned pages are rendered for the model"


@needs_lo
@pytest.mark.parametrize("key,label", [("docx", "page 1"), ("pptx", "slide 1"), ("xlsx", "page 1")])
def test_inspect_render_office(fx, key, label, tmp_path):
    d = ok("inspect", fx[key], "--render", "--max-images", "2", "--out-dir", tmp_path)
    assert d["images"] and d["images"][0]["caption"] == label


def test_inspect_pages_preview_fallback(fx, tmp_path):
    d = ok("inspect", fx["pages"], "--out-dir", tmp_path)
    assert d["kind"] == "document" and d["images"]
    assert any("preview" in n for n in d["notes"])


@needs_ffmpeg
def test_inspect_video_frames_and_meta(fx, tmp_path):
    d = ok("inspect", fx["mp4"], "--max-images", "3", "--out-dir", tmp_path)
    assert len(d["images"]) == 3
    assert d["meta"]["width"] == 320 and d["meta"]["video"]["codec"]
    assert d["meta"]["audio"]["codec"] == "aac"


def test_inspect_model_stats(fx, tmp_path):
    d = ok("inspect", fx["model_stl"], "--out-dir", tmp_path)
    m = d["meta"]
    assert m["watertight"] is True and abs(m["volume"] - 24) < 1e-6
    assert sorted(m["extents"]) == [2, 3, 4]
    assert len(d["images"]) == 4


def test_inspect_email_attachments(fx, tmp_path):
    d = ok("inspect", fx["eml"], "--out-dir", tmp_path)
    assert d["meta"]["headers"]["Subject"] == "Quarterly numbers"
    assert d["meta"]["attachments"][0]["name"] == "numbers.csv"


def test_inspect_html_drops_scripts(fx, tmp_path):
    d = ok("inspect", fx["page.html"], "--out-dir", tmp_path)
    assert "alert" not in d["text"] and d["meta"]["title"] == "Docs"
    assert "| 1 | 2 |" in d["text"]


# ---------------------------------------------------------------- hostile inputs

def test_empty_file(fx, tmp_path):
    d = ok("info", fx["empty"])
    assert d["size"] == 0 and d["kind"] == "other"
    d = ok("inspect", fx["empty"], "--out-dir", tmp_path)
    assert d["text"] == "" and any("empty" in n for n in d["notes"])
    assert err("thumb", fx["empty"], tmp_path / "t.webp")["error"]["code"] == "no_thumbnail"


def test_corrupt_pdf(fx, tmp_path):
    d = ok("info", fx["corrupt"])
    assert d["kind"] == "pdf"
    e = err("inspect", fx["corrupt"], "--out-dir", tmp_path)
    assert e["error"]["code"] == "corrupt"


def test_encrypted_pdf(fx, tmp_path):
    assert err("inspect", fx["locked"], "--out-dir", tmp_path)["error"]["code"] == "encrypted"


def test_decompression_bomb_image(fx, tmp_path):
    d = ok("info", fx["image_bomb_png"])
    assert d["width"] == 100000
    assert err("inspect", fx["image_bomb_png"], "--out-dir", tmp_path)["error"]["code"] == "too_large"
    assert err("thumb", fx["image_bomb_png"], tmp_path / "t.webp")["error"]["code"] == "no_thumbnail"


def test_non_utf8_text(fx, tmp_path):
    d = ok("inspect", fx["legacy.txt"], "--out-dir", tmp_path)
    assert d["meta"]["encoding"] != "utf-8"


def test_garbage_with_office_extension(tmp_path):
    p = tmp_path / "fake.docx"
    p.write_bytes(b"PK\x03\x04" + b"\x00" * 200)
    d = ok("info", p)
    assert d["kind"] in ("archive", "document")
    e = err("inspect", p, "--out-dir", tmp_path)
    assert e["error"]["code"] in ("corrupt", "unsupported")


def test_bad_stl_and_broken_video(fx, tmp_path):
    assert err("inspect", fx["model_bad_stl"], "--out-dir", tmp_path)["error"]["code"] in ("corrupt", "unsupported")
    if "broken_mp4" in fx and HAVE_FFMPEG:
        assert err("inspect", fx["broken_mp4"], "--out-dir", tmp_path)["error"]["code"] == "corrupt"


def test_missing_and_directory(tmp_path):
    assert err("info", tmp_path / "nope")["error"]["code"] == "not_found"
    assert err("inspect", tmp_path)["error"]["code"] == "bad_args"
    assert err("inspect")["error"]["code"] == "bad_args"


def test_bad_pages_arg(fx, tmp_path):
    assert err("inspect", fx["pdf"], "--pages", "x-y", "--out-dir", tmp_path)["error"]["code"] == "bad_args"
    assert err("inspect", fx["pdf"], "--pages", "50-60", "--out-dir", tmp_path)["error"]["code"] == "bad_args"


@needs_ffmpeg
def test_global_timeout_kills_subprocess(tmp_path):
    import subprocess

    src = tmp_path / "long.mp4"
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc=size=1280x720:rate=30:duration=40", "-c:v", "libx264", "-preset", "ultrafast",
                    "-pix_fmt", "yuv420p", str(src)], check=True)
    e = err("--timeout", "2", "convert", src, "--to", "webm", "--out", tmp_path / "o.webm")
    assert e["error"]["code"] == "timeout"


def test_archive_inspect_shows_small_text_members(tmp_path):
    import io
    import tarfile
    import zipfile
    z = tmp_path / "bundle.zip"
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("readme.txt", "The vault number is 8812.")
        zf.writestr("data/values.json", '{"a": 1}')
        zf.writestr("big.txt", "x" * 200_000)  # over the per-member cap: listed, not shown
        zf.writestr("blob.bin", b"\0\1\2" * 10)
    d = ok("inspect", z, "--out-dir", tmp_path)
    assert "--- readme.txt ---\nThe vault number is 8812." in d["text"]
    assert "--- data/values.json ---" in d["text"] and "--- big.txt ---" not in d["text"]
    assert "--- blob.bin ---" not in d["text"] and "big.txt" in d["text"]
    t = tmp_path / "b.tar.gz"
    with tarfile.open(t, "w:gz") as tf:
        data = b"hello from tar"
        ti = tarfile.TarInfo("notes/hi.md")
        ti.size = len(data)
        tf.addfile(ti, io.BytesIO(data))
    assert "--- notes/hi.md ---\nhello from tar" in ok("inspect", t, "--out-dir", tmp_path)["text"]
