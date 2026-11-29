import json
import os
import shutil
import time
import zipfile
from pathlib import Path

import pytest

from conftest import (HAVE_FFMPEG, HAVE_LO, HAVE_PANDOC, err, make_text_image, needs_ffmpeg, needs_lo, needs_pandoc,
                      needs_rsvg, needs_weasy, ok)


# ---------------------------------------------------------------- thumb

@pytest.mark.parametrize("key", ["image_jpg", "image_heic", "image_avif", "image_svg", "image_alpha_png", "pdf", "docx",
                                 "pptx", "xlsx", "mp4", "model_stl", "model_glb", "font_woff2"])
def test_thumb(fx, key, tmp_path):
    if key not in fx:
        pytest.skip("fixture unavailable")
    if key in ("docx", "pptx", "xlsx") and not HAVE_LO or key == "mp4" and not HAVE_FFMPEG:
        pytest.skip("tool missing")
    if key == "image_svg" and not shutil.which("rsvg-convert"):
        pytest.skip("rsvg missing")
    out = tmp_path / "t.webp"
    d = ok("thumb", fx[key], out, "--size", "256")
    assert out.read_bytes()[8:12] == b"WEBP"
    assert max(d["width"], d["height"]) <= 256 and min(d["width"], d["height"]) > 0


@pytest.mark.parametrize("key", ["notes.txt", "zip", "sqlite", "binary"])
def test_thumb_unsupported(fx, key, tmp_path):
    assert err("thumb", fx[key], tmp_path / "t.webp")["error"]["code"] == "no_thumbnail"


# ---------------------------------------------------------------- convert

def _info(p):
    return ok("info", p)


@pytest.mark.parametrize("key,to,kind", [
    ("image_png", "jpg", "image"), ("image_png", "webp", "image"), ("image_jpg", "gif", "image"),
    ("image_jpg", "bmp", "image"), ("image_jpg", "tiff", "image"), ("image_png", "ico", "image"),
    ("image_png", "pdf", "pdf"), ("image_heic", "png", "image"), ("image_avif", "png", "image"),
    ("image_png", "avif", "image"), ("image_png", "heic", "image"), ("image_svg", "png", "image"),
    ("image_alpha_png", "jpg", "image"),
])
def test_convert_images(fx, key, to, kind, tmp_path):
    if key not in fx:
        pytest.skip("fixture unavailable")
    if key == "image_svg" and not shutil.which("rsvg-convert"):
        pytest.skip("rsvg missing")
    d = ok("convert", fx[key], "--to", to, "--out", tmp_path / f"out.{to}")
    assert _info(d["path"])["kind"] == kind


def test_convert_pdf_pages_text(fx, tmp_path):
    d = ok("convert", fx["pdf"], "--to", "png", "--out", tmp_path / "pages.png")
    assert d["mime"] == "application/zip" and d["pages"] == 3
    with zipfile.ZipFile(d["path"]) as z:
        assert len(z.namelist()) == 3
    d = ok("convert", fx["pdf"], "--to", "txt", "--out", tmp_path / "r.txt")
    assert "Quarterly report page 3" in Path(d["path"]).read_text()
    d = ok("convert", fx["scanned"], "--to", "jpg", "--out", tmp_path / "s.jpg")
    assert d["mime"] == "image/jpeg"


@needs_lo
def test_convert_office(fx, tmp_path):
    d = ok("convert", fx["docx"], "--to", "pdf", "--out", tmp_path / "plan.pdf")
    assert "Ship the files feature" in ok("inspect", d["path"], "--out-dir", tmp_path)["text"]
    d = ok("convert", fx["pdf"], "--to", "docx", "--out", tmp_path / "r.docx")
    assert _info(d["path"])["kind"] == "document"
    d = ok("convert", fx["xlsx"], "--to", "ods", "--out", tmp_path / "s.ods")
    assert _info(d["path"])["mime"] == "application/vnd.oasis.opendocument.spreadsheet"
    d = ok("convert", fx["pptx"], "--to", "pdf", "--out", tmp_path / "deck.pdf")
    assert _info(d["path"])["pages"] == 2
    d = ok("convert", fx["odt"], "--to", "docx", "--out", tmp_path / "m.docx")
    assert "Minutes" in ok("inspect", d["path"], "--out-dir", tmp_path)["text"]
    d = ok("convert", fx["rtf"], "--to", "txt", "--out", tmp_path / "memo.txt")
    assert "budget" in Path(d["path"]).read_text(encoding="utf-8")


def test_convert_tables(fx, tmp_path):
    d = ok("convert", fx["csv"], "--to", "xlsx", "--out", tmp_path / "p.xlsx")
    d2 = ok("convert", d["path"], "--to", "json", "--out", tmp_path / "p.json")
    data = json.loads(Path(d2["path"]).read_text())
    assert data[0]["name"] == "Ada"
    d3 = ok("convert", d2["path"], "--to", "csv", "--out", tmp_path / "back.csv")
    assert "Linus" in Path(d3["path"]).read_text()
    d4 = ok("convert", fx["xlsx"], "--to", "json", "--out", tmp_path / "s.json")
    assert set(json.loads(Path(d4["path"]).read_text())) == {"Sales", "Notes"}
    d5 = ok("convert", fx["ods"], "--to", "csv", "--out", tmp_path / "stock.csv")
    assert "apple" in Path(d5["path"]).read_text()
    if HAVE_LO:
        d6 = ok("convert", fx["csv"], "--to", "ods", "--out", tmp_path / "p.ods")
        assert _info(d6["path"])["kind"] == "spreadsheet"


@needs_pandoc
@pytest.mark.parametrize("to", ["docx", "pdf", "epub", "html", "odt"])
def test_convert_markdown(fx, to, tmp_path):
    if to == "odt" and not HAVE_LO:
        pytest.skip("LibreOffice missing")
    d = ok("convert", fx["readme.md"], "--to", to, "--out", tmp_path / f"readme.{to}")
    i = ok("inspect", d["path"], "--out-dir", tmp_path)
    assert "markdown" in i["text"].lower() or to == "html"


@needs_weasy
def test_convert_html_to_pdf(fx, tmp_path):
    d = ok("convert", fx["page.html"], "--to", "pdf", "--out", tmp_path / "page.pdf")
    assert "Welcome" in ok("inspect", d["path"], "--out-dir", tmp_path)["text"]


@needs_pandoc
def test_convert_epub_html_md(fx, tmp_path):
    d = ok("convert", fx["epub"], "--to", "md", "--out", tmp_path / "b.md")
    assert "quiet morning" in Path(d["path"]).read_text()
    d = ok("convert", fx["page.html"], "--to", "docx", "--out", tmp_path / "p.docx")
    assert "Welcome" in ok("inspect", d["path"], "--out-dir", tmp_path)["text"]


@needs_ffmpeg
@pytest.mark.parametrize("key,to,kind", [("wav", "mp3", "audio"), ("wav", "ogg", "audio"), ("wav", "flac", "audio"),
                                         ("wav", "m4a", "audio"), ("mp4", "webm", "video"), ("mp4", "gif", "image"),
                                         ("mp4", "mp3", "audio"), ("mp4", "jpg", "image")])
def test_convert_media(fx, key, to, kind, tmp_path):
    d = ok("convert", fx[key], "--to", to, "--out", tmp_path / f"o.{to}")
    assert _info(d["path"])["kind"] == kind


@pytest.mark.parametrize("to", ["obj", "glb", "ply", "off", "stl", "3mf", "png"])
def test_convert_mesh(fx, to, tmp_path):
    src = fx["model_obj"] if to == "stl" else fx["model_stl"]
    d = ok("convert", src, "--to", to, "--out", tmp_path / f"m.{to}")
    i = _info(d["path"])
    assert i["kind"] == ("image" if to == "png" else "model3d")


def test_convert_font(fx, tmp_path):
    d = ok("convert", fx["font_ttf"], "--to", "woff2", "--out", tmp_path / "f.woff2")
    assert _info(d["path"])["mime"] == "font/woff2"
    d = ok("convert", d["path"], "--to", "ttf", "--out", tmp_path / "f.ttf")
    assert _info(d["path"])["mime"] == "font/ttf"


def test_convert_errors(fx, tmp_path):
    assert err("convert", fx["zip"], "--to", "pdf")["error"]["code"] == "unsupported"
    assert err("convert", fx["empty"], "--to", "pdf")["error"]["code"] == "unsupported"
    assert err("convert", fx["image_png"], "--to", "png", "--out", fx["image_png"])["error"]["code"] == "bad_args"
    assert err("convert", fx["image_bomb_png"], "--to", "jpg", "--out", tmp_path / "x.jpg")["error"]["code"] == "too_large"


# ---------------------------------------------------------------- create-document

@pytest.fixture()
def doc_spec(fx, tmp_path):
    chart = tmp_path / "assets" / "chart.png"
    chart.parent.mkdir()
    make_text_image("CHART", size=(600, 300)).save(chart)
    shutil.copy(fx["image_heic"] if "image_heic" in fx else fx["image_png"], tmp_path / "assets" / "photo.heic")
    md = (
        "# Annual Report\n\nIntro paragraph with **bold** text.\n\n"
        "![Relative chart](chart.png)\n\n"
        f"![Absolute photo]({tmp_path / 'assets' / 'photo.heic'})\n\n"
        "![Remote](https://example.com/x.png)\n\n"
        "| Region | Sales |\n|---|---|\n| North | 10 |\n| South | 5 |\n\n"
        "\\pagebreak\n\n"
        "# Second Section\n\n- point one\n- point two\n\n```python\nprint('hi')\n```\n"
    )
    spec = tmp_path / "spec.json"
    spec.write_text(json.dumps({"title": "Annual Report", "markdown": md, "images_base_dir": str(chart.parent)}))
    return spec


@needs_weasy
def test_create_pdf(doc_spec, tmp_path):
    import pymupdf

    out = tmp_path / "r.pdf"
    d = ok("create-document", "--format", "pdf", "--spec", doc_spec, "--out", out)
    assert d["mime"] == "application/pdf" and d["pages"] >= 2
    assert any("downloads are disabled" in n for n in d["notes"])
    with pymupdf.open(out) as doc:
        assert sum(len(p.get_images()) for p in doc) >= 2, "local images are embedded"
        text = "".join(p.get_text() for p in doc)
        assert "North" in text and "Second Section" in text
        assert "Second Section" in doc[doc.page_count - 1].get_text()  # after the page break


@needs_pandoc
def test_create_docx(doc_spec, tmp_path):
    import docx

    out = tmp_path / "r.docx"
    ok("create-document", "--format", "docx", "--spec", doc_spec, "--out", out)
    d = docx.Document(str(out))
    assert len(d.inline_shapes) >= 2 and len(d.tables) == 1
    assert 'w:type="page"' in d.element.xml


@needs_pandoc
@pytest.mark.parametrize("fmt", ["epub", "odt"])
def test_create_epub_odt(doc_spec, fmt, tmp_path):
    if fmt == "odt" and not HAVE_LO:
        pytest.skip("LibreOffice missing")
    out = tmp_path / f"r.{fmt}"
    ok("create-document", "--format", fmt, "--spec", doc_spec, "--out", out)
    i = ok("inspect", out, "--out-dir", tmp_path)
    assert "Second Section" in i["text"]
    with zipfile.ZipFile(out) as z:
        assert any(n.lower().endswith((".png", ".jpg", ".jpeg")) for n in z.namelist())


def test_create_html_md_pptx(doc_spec, tmp_path):
    out = tmp_path / "r.html"
    ok("create-document", "--format", "html", "--spec", doc_spec, "--out", out)
    html = out.read_text()
    assert html.count("data:image/") >= 2 and "<table>" in html
    out = tmp_path / "r.md"
    ok("create-document", "--format", "md", "--spec", doc_spec, "--out", out)
    assert "\\pagebreak" in out.read_text()
    out = tmp_path / "r.pptx"
    ok("create-document", "--format", "pptx", "--spec", doc_spec, "--out", out)
    from pptx import Presentation

    prs = Presentation(str(out))
    titles = [s.shapes.title.text for s in prs.slides if s.shapes.title is not None]
    # `title` matches the Markdown's own '# ' heading, so it is metadata only: no duplicate cover slide.
    assert titles[:2] == ["Annual Report", "Second Section"]
    assert any(sh.shape_type == 13 for s in prs.slides for sh in s.shapes)  # picture


def test_create_document_bad_spec(tmp_path):
    spec = tmp_path / "s.json"
    spec.write_text("{nope")
    assert err("create-document", "--format", "pdf", "--spec", spec, "--out", tmp_path / "x.pdf")["error"]["code"] == "bad_args"
    spec.write_text(json.dumps({"title": "x"}))
    assert err("create-document", "--format", "pdf", "--spec", spec, "--out", tmp_path / "x.pdf")["error"]["code"] == "bad_args"


# ---------------------------------------------------------------- create-spreadsheet

SHEET_SPEC = {"sheets": [{
    "name": "Budget", "rows": [["Item", "Cost"], ["Rent", 1200], ["Food", 400.5], ["Total", "=SUM(B2:B3)"]],
    "col_widths": [20, 12], "freeze": "A2", "number_formats": {"B": "0.00"},
    "charts": [{"type": "bar", "title": "Costs", "data": "B2:B3", "categories": "A2:A3", "anchor": "D2"},
               {"type": "pie", "title": "Share", "data": "B2:B3", "categories": "A2:A3", "anchor": "D20"}]},
    {"name": "Notes", "rows": [["free text"]], "header": False}]}


def test_create_xlsx(tmp_path):
    import openpyxl

    spec = tmp_path / "s.json"
    spec.write_text(json.dumps(SHEET_SPEC))
    out = tmp_path / "b.xlsx"
    d = ok("create-spreadsheet", "--spec", spec, "--out", out)
    assert d["sheets"] == ["Budget", "Notes"]
    wb = openpyxl.load_workbook(out)
    ws = wb["Budget"]
    assert ws["B4"].value == "=SUM(B2:B3)" and ws.freeze_panes == "A2"
    assert ws["B2"].number_format == "0.00" and ws["A1"].font.bold
    assert len(ws._charts) == 2
    assert d["formulas"][0] == {"cell": "Budget!B4", "formula": "=SUM(B2:B3)", "value": 1600.5}
    i = ok("inspect", out, "--out-dir", tmp_path)
    assert "=SUM(B2:B3) → 1600.5" in i["text"]


@needs_lo
def test_create_ods_formulas_evaluated(tmp_path):
    spec = tmp_path / "s.json"
    spec.write_text(json.dumps(SHEET_SPEC))
    out = tmp_path / "b.ods"
    ok("create-spreadsheet", "--spec", spec, "--out", out, "--format", "ods")
    i = ok("inspect", out, "--out-dir", tmp_path)
    assert "=SUM(B2:B3) → 1600.5" in i["text"], i["text"]


def test_create_csv_and_errors(tmp_path):
    spec = tmp_path / "s.json"
    spec.write_text(json.dumps(SHEET_SPEC))
    out = tmp_path / "b.csv"
    d = ok("create-spreadsheet", "--spec", spec, "--out", out, "--format", "csv")
    assert out.read_text().startswith("Item,Cost") and d["notes"]
    spec.write_text(json.dumps({"sheets": [{"name": "x", "rows": [[1]], "charts": [{"type": "radar", "data": "A1:A1"}]}]}))
    assert err("create-spreadsheet", "--spec", spec, "--out", tmp_path / "e.xlsx")["error"]["code"] == "bad_args"
    spec.write_text(json.dumps({"sheets": []}))
    assert err("create-spreadsheet", "--spec", spec, "--out", tmp_path / "e.xlsx")["error"]["code"] == "bad_args"


# ---------------------------------------------------------------- archive

@pytest.mark.parametrize("name", ["out.zip", "out.tar.gz", "out.7z"])
def test_archive_roundtrip(fx, name, tmp_path):
    src = tmp_path / "src"
    (src / "deep").mkdir(parents=True)
    (src / "a.txt").write_text("alpha")
    (src / "deep" / "b.txt").write_text("beta")
    os.symlink("/etc/passwd", src / "link")
    out = tmp_path / name
    d = ok("archive", "create", "--out", out, src, fx["notes.txt"])
    assert d["files"] == 3, "symlinks are not archived"
    names = {e["name"] for e in ok("archive", "list", out)["entries"]}
    assert {"src/a.txt", "src/deep/b.txt", "notes.txt"} <= names
    x = ok("archive", "extract", out, "--out", tmp_path / "x")
    assert (tmp_path / "x" / "src" / "deep" / "b.txt").read_text() == "beta"
    assert x["fileCount"] == 3


@pytest.mark.parametrize("key", ["zip", "tgz", "7z", "gz", "bz2", "xz"])
def test_archive_extract_kinds(fx, key, tmp_path):
    d = ok("archive", "extract", fx[key], "--out", tmp_path / "x")
    assert d["fileCount"] >= 1


def test_zip_slip_and_symlinks(fx, tmp_path):
    target = tmp_path / "deep" / "x"
    d = ok("archive", "extract", fx["slip_zip"], "--out", target)
    assert d["files"] == ["ok/fine.txt"]
    assert not (tmp_path / "evil.txt").exists() and not (tmp_path / "deep" / "evil.txt").exists()
    assert not (target / "link").exists()
    assert len(d["skipped"]) == 3
    d = ok("archive", "extract", fx["evil_tar"], "--out", tmp_path / "t")
    assert d["files"] == ["good.txt"] and not (tmp_path / "outside.txt").exists()
    assert not (tmp_path / "t" / "passwd-link").exists()


def test_zip_bomb_capped(fx, tmp_path):
    e = err("archive", "extract", fx["bomb_zip"], "--out", tmp_path / "b", "--max-bytes", str(10 * 1024 * 1024))
    assert e["error"]["code"] == "too_large"
    total = sum(p.stat().st_size for p in (tmp_path / "b").rglob("*") if p.is_file())
    assert total <= 10 * 1024 * 1024
    i = ok("inspect", fx["bomb_zip"], "--out-dir", tmp_path)
    assert i["meta"]["totalUncompressed"] == 4 * 64 * 1024 * 1024


def test_archive_errors(fx, tmp_path):
    assert err("archive", "create", "--out", tmp_path / "x.rar", fx["notes.txt"])["error"]["code"] == "bad_args"
    assert err("archive", "extract", fx["pdf"], "--out", tmp_path / "x")["error"]["code"] == "unsupported"
    assert err("archive", "create", "--out", tmp_path / "x.zip", tmp_path / "missing")["error"]["code"] == "not_found"


def test_render3d(fx, tmp_path):
    d = ok("render3d", fx["model_glb"], tmp_path / "v.png", "--views", "4", "--size", "400")
    assert (d["width"], d["height"]) == (800, 800)
    assert err("render3d", fx["pdf"], tmp_path / "v.png")["error"]["code"] == "unsupported"


# ---------------------------------------------------------------- speech

def _stt_available():
    from hermes_files.media import whisper_available

    return whisper_available()


def _tts_available():
    from hermes_files.tts import available_voices

    return bool(available_voices())


@needs_ffmpeg
def test_transcribe_silence_is_empty(fx, tmp_path):
    if not _stt_available():
        pytest.skip("no whisper model")
    d = ok("transcribe", fx["wav"])
    assert d["text"] == "" and d["segments"] == [] and d["durationS"] > 2
    i = ok("inspect", fx["wav"], "--out-dir", tmp_path)
    assert "no speech" in i["text"]


@needs_ffmpeg
def test_transcribe_speech(fx, tmp_path):
    if not _stt_available() or "speech" not in fx:
        pytest.skip("no whisper model or no TTS for a fixture")
    d = ok("transcribe", fx["speech"], "--language", "en")
    t = d["text"].lower()
    assert "paris" in t and "weather" in t, d
    assert d["segments"][0]["start"] >= 0 and d["language"] == "en"
    i = ok("inspect", fx["speech"], "--out-dir", tmp_path)
    assert i["meta"]["transcript_language"] == "en" and "[00:0" in i["text"]


@needs_ffmpeg
def test_transcribe_video_and_cpu_time(fx, tmp_path, record_property):
    if not _stt_available() or "speech60" not in fx:
        pytest.skip("no whisper model or no TTS")
    v = tmp_path / "talk.mp4"
    import subprocess

    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=160x120:r=5",
                    "-i", str(fx["speech60"]), "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    str(v)], check=True)
    t0 = time.monotonic()
    d = ok("--timeout", "1500", "transcribe", v, timeout=1600)
    wall = time.monotonic() - t0
    print(f"\nSTT-BENCH audio={d['durationS']}s cpu={d['cpuS']}s wall_transcribe={d['wallS']}s wall_cli={wall:.1f}s")
    record_property("stt_cpu_s", d["cpuS"])
    assert "paris" in d["text"].lower() and "budget" in d["text"].lower() and d["durationS"] > 40


@needs_ffmpeg
@pytest.mark.parametrize("ext", ["mp3", "wav", "ogg", "m4a"])
def test_speak(ext, tmp_path):
    if not _tts_available():
        pytest.skip("no piper voice")
    txt = tmp_path / "t.txt"
    txt.write_text("Good morning. This is Hermes speaking! " * 3 + "\n\nA second paragraph follows here.")
    d = ok("speak", "--text-file", txt, "--out", tmp_path / f"s.{ext}")
    assert d["durationS"] > 3 and ok("info", d["path"])["kind"] == "audio"
    if ext == "wav" and _stt_available():
        tr = ok("transcribe", d["path"])
        assert "morning" in tr["text"].lower()


def test_speak_errors(tmp_path):
    txt = tmp_path / "t.txt"
    txt.write_text("hello")
    assert err("speak", "--text-file", txt, "--out", tmp_path / "x.xyz")["error"]["code"] == "bad_args"
    assert err("speak", "--text-file", tmp_path / "missing", "--out", tmp_path / "x.mp3")["error"]["code"] == "not_found"
    if _tts_available():
        assert err("speak", "--text-file", txt, "--voice", "xx_NOPE", "--out", tmp_path / "x.mp3")["error"]["code"] == "unsupported"


def test_sentence_chunks():
    from hermes_files.tts import sentence_chunks

    text = "One. Two! " * 200 + "\n\n" + "x" * 1500
    chunks = sentence_chunks(text, 300)
    assert all(len(c) <= 300 for c in chunks)
    assert "".join(chunks).replace(" ", "").count("One.") == 200


@pytest.mark.parametrize("ctype,ext", [("bar", "png"), ("line", "svg"), ("pie", "pdf"), ("barh", "jpg"), ("area", "png")])
def test_create_chart(tmp_path, ctype, ext):
    spec = tmp_path / "c.json"
    spec.write_text(json.dumps({"type": ctype, "title": "Sales", "labels": ["Q1", "Q2", "Q3"],
                                "series": [{"name": "North", "values": [10, 20, 15]}, {"name": "South", "values": [5, 25, 30]}],
                                "x_label": "Quarter", "y_label": "Units"}))
    out = tmp_path / f"chart.{ext}"
    d = ok("create-chart", "--spec", spec, "--out", out)
    assert d["path"] == str(out) and out.stat().st_size > 1000 and d["series"] == (1 if ctype == "pie" else 2)  # a pie draws one series
    head = out.read_bytes()[:8]
    assert {"png": head.startswith(b"\x89PNG"), "jpg": head.startswith(b"\xff\xd8"), "pdf": head.startswith(b"%PDF"),
            "svg": b"<svg" in out.read_bytes()[:2000]}[ext]


def test_create_chart_scatter_and_errors(tmp_path):
    spec = tmp_path / "c.json"
    spec.write_text(json.dumps({"type": "scatter", "series": [{"name": "pts", "x": [1, 2, 3], "y": [3, 1, 2]}]}))
    assert ok("create-chart", "--spec", spec, "--out", tmp_path / "s.png")["width"] > 100
    # An unknown type draws as a bar chart with a warning (same rules as a ```chart block in the chat).
    spec.write_text(json.dumps({"type": "radar", "values": [1]}))
    assert ok("create-chart", "--spec", spec, "--out", tmp_path / "r.png")["warnings"] == ['Unknown chart type "radar", drawn as a bar chart.']
    for bad in ({"type": "bar", "series": []}, {"type": "bar", "values": ["x"]}, {"type": "pie", "values": [1, -1]}):
        spec.write_text(json.dumps(bad))
        assert err("create-chart", "--spec", spec, "--out", tmp_path / "e.png")["error"]["code"] == "bad_args"
    spec.write_text(json.dumps({"values": [1, 2]}))
    assert err("create-chart", "--spec", spec, "--out", tmp_path / "e.gif")["error"]["code"] == "bad_args"
