"""Fixtures are generated programmatically (no binary blobs in git)."""

from __future__ import annotations

import gzip
import bz2
import io
import json
import lzma
import os
import shutil
import sqlite3
import struct
import subprocess
import sys
import tarfile
import zipfile
import zlib
from email.message import EmailMessage
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def have(tool: str) -> bool:
    return shutil.which(tool) is not None


HAVE_LO = have("soffice") or have("libreoffice")
HAVE_PANDOC = have("pandoc")
HAVE_TESS = have("tesseract")
HAVE_FFMPEG = have("ffmpeg") and have("ffprobe")
HAVE_RSVG = have("rsvg-convert")
needs_lo = pytest.mark.skipif(not HAVE_LO, reason="LibreOffice not installed")
needs_pandoc = pytest.mark.skipif(not HAVE_PANDOC, reason="pandoc not installed")
needs_tess = pytest.mark.skipif(not HAVE_TESS, reason="tesseract not installed")
needs_ffmpeg = pytest.mark.skipif(not HAVE_FFMPEG, reason="ffmpeg not installed")
needs_rsvg = pytest.mark.skipif(not HAVE_RSVG, reason="rsvg-convert not installed")
HAVE_WEASY = True
try:
    import weasyprint  # noqa: F401 - loads Pango/GObject: an OSError on a host without them, not an ImportError
except Exception:  # noqa: BLE001
    HAVE_WEASY = False
needs_weasy = pytest.mark.skipif(not HAVE_WEASY, reason="WeasyPrint/Pango not available")

# The Python deps live only in requirements.lock (pyproject has dependencies = [] for the image build): without them
# every fixture died with ModuleNotFoundError (55 failed / 189 errors). Say how to run instead.
_LOCK_HINT = "uv run --extra test --with-requirements requirements.lock pytest"
_STDLIB_ONLY = {"test_server.py"}


def pytest_collection_modifyitems(config, items):
    import importlib.util
    missing = [m for m in ("PIL", "pymupdf", "openpyxl") if importlib.util.find_spec(m) is None]
    if missing and any(Path(str(i.fspath)).name not in _STDLIB_ONLY for i in items):
        pytest.exit(f"hermes_files test deps missing ({', '.join(missing)}): run `{_LOCK_HINT}` "
                    "(or install requirements.lock into the venv)", returncode=4)


def hf(*args: str, timeout: float = 600, check_json: bool = True, env: dict | None = None) -> dict:
    """Run the CLI exactly like the plugin does; assert a single JSON object on stdout."""
    e = dict(os.environ)
    e.update(env or {})
    cp = subprocess.run([sys.executable, "-m", "hermes_files", *map(str, args)], capture_output=True, timeout=timeout,
                        env=e, cwd=str(ROOT))
    out = cp.stdout.decode("utf-8")
    lines = [ln for ln in out.splitlines() if ln.strip()]
    assert len(lines) == 1, f"expected one JSON line, got {out!r}\nstderr: {cp.stderr.decode()[-2000:]}"
    data = json.loads(lines[0])
    assert data["ok"] == (cp.returncode == 0), (data, cp.stderr.decode()[-2000:])
    if not data["ok"]:
        assert set(data["error"]) == {"code", "message"}
    return data


def ok(*args: str, **kw) -> dict:
    d = hf(*args, **kw)
    assert d["ok"], d
    return d


def err(*args: str, **kw) -> dict:
    d = hf(*args, **kw)
    assert not d["ok"], d
    return d


def soffice_convert(src: Path, fmt: str, out_dir: Path) -> Path:
    from hermes_files.util import libreoffice_convert

    return libreoffice_convert(src, fmt, out_dir, timeout=180)


# ---------------------------------------------------------------- generators

def _font_path() -> Path:
    import matplotlib

    return Path(matplotlib.get_data_path()) / "fonts" / "ttf" / "DejaVuSans.ttf"


def make_text_image(text: str, size=(1400, 500), font_size=64):
    from PIL import Image, ImageDraw, ImageFont

    img = Image.new("RGB", size, "white")
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype(str(_font_path()), font_size)
    y = 40
    for line in text.split("\n"):
        d.text((40, y), line, fill="black", font=f)
        y += int(font_size * 1.4)
    return img


def gen_images(d: Path) -> dict[str, Path]:
    from PIL import Image

    out = {}
    base = Image.new("RGB", (320, 200), (30, 120, 200))
    for x in range(0, 320, 20):
        for y in range(0, 200, 20):
            if (x + y) // 20 % 2:
                base.putpixel((x, y), (255, 255, 0))
    exif = Image.Exif()
    exif[0x010F] = "HermesCam"
    exif[0x0110] = "Model X"
    p = d / "photo.jpg"
    base.save(p, "JPEG", exif=exif.tobytes())
    out["jpg"] = p
    for fmt, ext in (("PNG", "png"), ("BMP", "bmp"), ("TIFF", "tiff"), ("WEBP", "webp")):
        p = d / f"img.{ext}"
        base.save(p, fmt)
        out[ext] = p
    rgba = base.convert("RGBA")
    rgba.putalpha(128)
    rgba.save(d / "alpha.png")
    out["alpha_png"] = d / "alpha.png"
    frames = [Image.new("RGB", (64, 64), c) for c in ("red", "green", "blue")]
    frames[0].save(d / "anim.gif", save_all=True, append_images=frames[1:], duration=100, loop=0)
    out["gif"] = d / "anim.gif"
    base.save(d / "icon.ico", sizes=[(16, 16), (32, 32), (64, 64)])
    out["ico"] = d / "icon.ico"
    try:
        import pillow_heif

        pillow_heif.register_heif_opener()
        base.save(d / "photo.heic", "HEIF", quality=80)
        out["heic"] = d / "photo.heic"
    except Exception:
        pass
    try:
        base.save(d / "photo.avif", "AVIF", quality=60)
        out["avif"] = d / "photo.avif"
    except Exception:
        pass
    (d / "drawing.svg").write_text(
        '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120">'
        '<title>Hermes logo</title><rect width="200" height="120" fill="#36c"/>'
        '<text x="20" y="70" font-size="30" fill="white">Hermes</text></svg>', encoding="utf-8")
    out["svg"] = d / "drawing.svg"
    # Decompression bomb: valid PNG header claiming 100000 x 100000 pixels, tiny body.
    def chunk(t: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + t + data + struct.pack(">I", zlib.crc32(t + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", 100000, 100000, 8, 0, 0, 0, 0)
    bomb = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"\x00" * 1000)) + chunk(b"IEND", b"")
    (d / "bomb.png").write_bytes(bomb)
    out["bomb_png"] = d / "bomb.png"
    return out


def gen_pdfs(d: Path) -> dict[str, Path]:
    import pymupdf

    out = {}
    doc = pymupdf.open()
    for i in range(3):
        page = doc.new_page()
        page.insert_text((72, 72), f"Quarterly report page {i + 1}", fontsize=18)
        page.insert_text((72, 110), "Revenue grew strongly in the northern region.", fontsize=11)
    doc.set_metadata({"title": "Quarterly Report", "author": "Hermes Tests"})
    doc.save(d / "report.pdf")
    out["pdf"] = d / "report.pdf"
    # Scanned: a page that is only an image of text.
    img = make_text_image("INVOICE NUMBER 4471\nTOTAL DUE 99 EUR")
    buf = io.BytesIO()
    img.save(buf, "PNG")
    doc = pymupdf.open()
    page = doc.new_page(width=img.width * 0.5, height=img.height * 0.5)
    page.insert_image(page.rect, stream=buf.getvalue())
    doc.save(d / "scanned.pdf")
    out["scanned"] = d / "scanned.pdf"
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 72), "secret")
    doc.save(d / "locked.pdf", encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="pw", owner_pw="owner")
    out["locked"] = d / "locked.pdf"
    (d / "corrupt.pdf").write_bytes(b"%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >>\ngarbage garbage\n%%EOF")
    out["corrupt"] = d / "corrupt.pdf"
    return out


def gen_office(d: Path, images: dict[str, Path]) -> dict[str, Path]:
    import docx
    from docx.shared import Inches
    from openpyxl import Workbook
    from pptx import Presentation
    from pptx.util import Inches as PI

    out = {}
    doc = docx.Document()
    doc.core_properties.title = "Project Plan"
    doc.add_heading("Project Plan", 0)
    doc.add_heading("Goals", level=1)
    doc.add_paragraph("Ship the files feature to every client.")
    doc.add_paragraph("Upload any file", style="List Bullet")
    doc.add_paragraph("Download outputs", style="List Bullet")
    t = doc.add_table(rows=3, cols=2)
    for r, (a, b) in enumerate([("Milestone", "Date"), ("Alpha", "2026-11-01"), ("Beta", "2026-12-01")]):
        t.cell(r, 0).text, t.cell(r, 1).text = a, b
    doc.add_picture(str(images["png"]), width=Inches(2))
    doc.save(d / "plan.docx")
    out["docx"] = d / "plan.docx"

    (d / "memo.rtf").write_text(r"{\rtf1\ansi{\fonttbl\f0\fswiss Helvetica;}\f0\pard Memo about the {\b budget} review.\par}",
                                encoding="ascii")
    out["rtf"] = d / "memo.rtf"

    from odf.opendocument import OpenDocumentText
    from odf.text import H, P

    odt = OpenDocumentText()
    odt.text.addElement(H(outlinelevel=1, text="Minutes"))
    odt.text.addElement(P(text="The committee approved the proposal."))
    odt.save(str(d / "minutes.odt"))
    out["odt"] = d / "minutes.odt"

    from ebooklib import epub

    book = epub.EpubBook()
    book.set_identifier("id123")
    book.set_title("Tiny Book")
    book.set_language("en")
    book.add_author("A. Writer")
    ch = epub.EpubHtml(title="Chapter 1", file_name="c1.xhtml", lang="en")
    ch.content = "<html><body><h1>Chapter One</h1><p>It was a quiet morning in the harbour.</p></body></html>"
    book.add_item(ch)
    book.toc = (ch,)
    book.add_item(epub.EpubNcx())
    book.add_item(epub.EpubNav())
    book.spine = ["nav", ch]
    epub.write_epub(str(d / "book.epub"), book)
    out["epub"] = d / "book.epub"

    wb = Workbook()
    ws = wb.active
    ws.title = "Sales"
    ws.append(["Region", "Q1", "Q2"])
    ws.append(["North", 10, 20])
    ws.append(["South", 5, 7])
    ws.append(["Total", "=SUM(B2:B3)", "=SUM(C2:C3)"])
    wb.create_sheet("Notes").append(["hello sheet two"])
    wb.save(d / "sales.xlsx")
    out["xlsx"] = d / "sales.xlsx"

    (d / "people.csv").write_text("name,age,city\nAda,36,London\nLinus,28,Helsinki\n", encoding="utf-8")
    out["csv"] = d / "people.csv"
    (d / "people.tsv").write_text("name\tage\nAda\t36\n", encoding="utf-8")
    out["tsv"] = d / "people.tsv"
    (d / "latin1.csv").write_bytes("nom,ville\nJosé,Málaga\nZoë,Köln\n".encode("latin-1"))
    out["csv_latin1"] = d / "latin1.csv"

    import pandas as pd

    pd.DataFrame({"item": ["apple", "pear"], "qty": [3, 4]}).to_excel(d / "stock.ods", engine="odf", index=False)
    out["ods"] = d / "stock.ods"

    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[1])
    s.shapes.title.text = "Launch Plan"
    s.placeholders[1].text = "Beta in November"
    s.notes_slide.notes_text_frame.text = "Mention the waitlist"
    s2 = prs.slides.add_slide(prs.slide_layouts[5])
    s2.shapes.title.text = "Numbers"
    tbl = s2.shapes.add_table(2, 2, PI(1), PI(2), PI(4), PI(1)).table
    tbl.cell(0, 0).text, tbl.cell(0, 1).text, tbl.cell(1, 0).text, tbl.cell(1, 1).text = "Users", "Growth", "1200", "15%"
    prs.save(d / "deck.pptx")
    out["pptx"] = d / "deck.pptx"

    # Apple Pages-like container (IWA body we cannot parse + an embedded preview).
    buf = io.BytesIO()
    from PIL import Image

    Image.new("RGB", (100, 140), "white").save(buf, "JPEG")
    with zipfile.ZipFile(d / "letter.pages", "w") as z:
        z.writestr("Index/Document.iwa", b"\x00\x01\x02 not parseable")
        z.writestr("preview.jpg", buf.getvalue())
    out["pages"] = d / "letter.pages"

    if HAVE_LO:
        for src, fmt, key in ((out["docx"], "doc", "doc"), (out["xlsx"], "xls", "xls"), (out["pptx"], "ppt", "ppt"),
                              (out["pptx"], "odp", "odp")):
            try:
                out[key] = soffice_convert(src, fmt, d)
            except Exception:
                pass
    return out


def gen_text(d: Path) -> dict[str, Path]:
    out = {}
    files = {
        "notes.txt": "Plain notes: buy milk.\nSecond line.\n",
        "readme.md": "# Title\n\nSome **markdown** text.\n",
        "script.py": "def add(a, b):\n    return a + b\n",
        "data.json": json.dumps({"users": [{"name": "Ada"}], "count": 1}),
        "config.yaml": "server:\n  port: 8080\n",
        "feed.xml": "<?xml version='1.0'?><feed><entry>Item one</entry></feed>",
        "page.html": "<!DOCTYPE html><html><head><title>Docs</title><script>alert(1)</script></head><body>"
                     "<h1>Welcome</h1><p>Read the <a href='https://example.com'>guide</a>.</p>"
                     "<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></body></html>",
        "nb.ipynb": json.dumps({"cells": [{"cell_type": "markdown", "source": ["# Analysis"]},
                                          {"cell_type": "code", "source": ["print(42)"],
                                           "outputs": [{"output_type": "stream", "text": ["42\n"]}]}],
                                "metadata": {}, "nbformat": 4, "nbformat_minor": 5}),
    }
    for name, content in files.items():
        (d / name).write_text(content, encoding="utf-8")
        out[name] = d / name
    (d / "legacy.txt").write_bytes("Café crème à la française – déjà vu\n".encode("cp1252") + b"\x81\x8d more\n")
    out["legacy.txt"] = d / "legacy.txt"
    (d / "empty.bin").write_bytes(b"")
    out["empty"] = d / "empty.bin"
    blob = bytes(range(256)) * 40 + b"\x00\x00HERMES_MARKER_STRING\x00" + os.urandom(2048)
    (d / "mystery.dat").write_bytes(b"\x13\x37\xbe\xef" + blob)
    out["binary"] = d / "mystery.dat"
    con = sqlite3.connect(d / "app.sqlite")
    con.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, avatar BLOB)")
    con.executemany("INSERT INTO users (name, avatar) VALUES (?, ?)", [("ada", b"\x00" * 10), ("bob", None)])
    con.commit()
    con.close()
    out["sqlite"] = d / "app.sqlite"
    msg = EmailMessage()
    msg["From"] = "Ada <ada@example.com>"
    msg["To"] = "bob@example.com"
    msg["Subject"] = "Quarterly numbers"
    msg["Date"] = "Thu, 15 Oct 2026 10:00:00 +0000"
    msg.set_content("Hi Bob,\nthe numbers are attached.\n")
    msg.add_attachment(b"a,b\n1,2\n", maintype="text", subtype="csv", filename="numbers.csv")
    (d / "mail.eml").write_bytes(bytes(msg))
    out["eml"] = d / "mail.eml"
    return out


def gen_media(d: Path) -> dict[str, Path]:
    out = {}
    if not HAVE_FFMPEG:
        return out
    ff = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y"]
    subprocess.run(ff + ["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-ac", "1", str(d / "tone.wav")], check=True)
    out["wav"] = d / "tone.wav"
    subprocess.run(ff + ["-i", str(d / "tone.wav"), "-c:a", "flac", str(d / "tone.flac")], check=True)
    out["flac"] = d / "tone.flac"
    r = subprocess.run(ff + ["-i", str(d / "tone.wav"), "-c:a", "libmp3lame", str(d / "tone.mp3")])
    if r.returncode == 0:
        out["mp3"] = d / "tone.mp3"
    r = subprocess.run(ff + ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=4", "-f", "lavfi",
                             "-i", "sine=frequency=300:duration=4", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                             "-c:a", "aac", str(d / "clip.mp4")])
    if r.returncode != 0:
        subprocess.run(ff + ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=4", "-f", "lavfi",
                             "-i", "sine=frequency=300:duration=4", "-shortest", "-c:v", "mpeg4", "-c:a", "aac",
                             str(d / "clip.mp4")], check=True)
    out["mp4"] = d / "clip.mp4"
    (d / "broken.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42" + os.urandom(4000))
    out["broken_mp4"] = d / "broken.mp4"
    tts = shutil.which("espeak-ng") or shutil.which("espeak")
    if tts:
        text = ("Hello, this is a test of the Hermes transcription pipeline. The weather in Paris is sunny today, "
                "and the meeting starts at ten o'clock.")
        subprocess.run([tts, "-v", "en-us", "-s", "150", "-w", str(d / "speech.wav"), text], check=True)
        out["speech"] = d / "speech.wav"
        # ~60 s of speech for the CPU-time measurement.
        # ~60 s of varied speech (a sentence repeated 8x trips Whisper's compression-ratio retries and is not
        # representative of real audio).
        long_text = text + (
            " We will review the quarterly numbers, discuss the hiring plan for the next two months, and agree on "
            "the launch date for the new mobile application. Please send your comments before Friday afternoon so "
            "that the team has enough time to prepare the final slides. After the meeting, lunch will be served in "
            "the main hall on the second floor. The marketing group asked for a short demo of the new search "
            "feature, which now understands spreadsheets, scanned invoices and recorded voice notes. Finance "
            "expects the budget review to finish by the end of November, and the legal team is still checking the "
            "new privacy policy. Remember that the office will be closed on the first Monday of December. Thank "
            "you all for joining, and see you next week.")
        subprocess.run([tts, "-v", "en-us", "-s", "150", "-w", str(d / "speech60.wav"), long_text], check=True)
        out["speech60"] = d / "speech60.wav"
    return out


def gen_archives(d: Path, src: dict[str, Path]) -> dict[str, Path]:
    out = {}
    with zipfile.ZipFile(d / "bundle.zip", "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("docs/readme.txt", "inside the zip")
        z.writestr("docs/", "")
        z.write(src["notes.txt"], "notes.txt")
    out["zip"] = d / "bundle.zip"
    with tarfile.open(d / "bundle.tar.gz", "w:gz") as t:
        t.add(src["notes.txt"], "notes.txt")
        t.add(src["readme.md"], "sub/readme.md")
    out["tgz"] = d / "bundle.tar.gz"
    import py7zr

    with py7zr.SevenZipFile(d / "bundle.7z", "w") as z:
        z.write(src["notes.txt"], "notes.txt")
    out["7z"] = d / "bundle.7z"
    (d / "single.txt.gz").write_bytes(gzip.compress(b"gzip body\n"))
    out["gz"] = d / "single.txt.gz"
    (d / "single.txt.bz2").write_bytes(bz2.compress(b"bz2 body\n"))
    out["bz2"] = d / "single.txt.bz2"
    (d / "single.txt.xz").write_bytes(lzma.compress(b"xz body\n"))
    out["xz"] = d / "single.txt.xz"
    # Hostile: zip-slip + absolute path + a symlink entry.
    with zipfile.ZipFile(d / "slip.zip", "w") as z:
        z.writestr("../../evil.txt", "escape")
        z.writestr("/abs/evil.txt", "absolute")
        z.writestr("ok/fine.txt", "fine")
        info = zipfile.ZipInfo("link")
        info.external_attr = (0o120777 << 16)
        z.writestr(info, "/etc/passwd")
    out["slip_zip"] = d / "slip.zip"
    # Zip bomb: 64 MiB of zeros per entry, a few KB on disk.
    with zipfile.ZipFile(d / "bomb.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for i in range(4):
            z.writestr(f"zeros{i}.bin", b"\x00" * (64 * 1024 * 1024))
    out["bomb_zip"] = d / "bomb.zip"
    with tarfile.open(d / "evil.tar", "w") as t:
        ti = tarfile.TarInfo("../outside.txt")
        data = b"nope"
        ti.size = len(data)
        t.addfile(ti, io.BytesIO(data))
        ln = tarfile.TarInfo("passwd-link")
        ln.type = tarfile.SYMTYPE
        ln.linkname = "/etc/passwd"
        t.addfile(ln)
        ok_ = tarfile.TarInfo("good.txt")
        ok_.size = 2
        t.addfile(ok_, io.BytesIO(b"hi"))
    out["evil_tar"] = d / "evil.tar"
    return out


def gen_models(d: Path) -> dict[str, Path]:
    import trimesh

    out = {}
    box = trimesh.creation.box(extents=(2, 3, 4))
    for ext in ("stl", "obj", "ply", "off", "glb", "3mf", "dae"):
        p = d / f"box.{ext}"
        try:
            data = box.export(file_type=ext)
            p.write_bytes(data if isinstance(data, bytes) else data.encode())
            out[ext] = p
        except Exception:
            pass
    files = box.export(file_type="gltf")
    gdir = d / "gltf"
    gdir.mkdir()
    for name, data in files.items():
        (gdir / name).write_bytes(data)
    out["gltf"] = gdir / "model.gltf"
    (d / "garbage.stl").write_bytes(b"solid x\nthis is not an stl\nendsolid\n")
    out["bad_stl"] = d / "garbage.stl"
    return out


def gen_fonts(d: Path) -> dict[str, Path]:
    from fontTools.ttLib import TTFont

    out = {}
    src = _font_path()
    shutil.copy(src, d / "DejaVuSans.ttf")
    out["ttf"] = d / "DejaVuSans.ttf"
    for flavor in ("woff", "woff2"):
        f = TTFont(str(src))
        f.flavor = flavor
        f.save(str(d / f"DejaVuSans.{flavor}"))
        out[flavor] = d / f"DejaVuSans.{flavor}"
    return out


@pytest.fixture(scope="session")
def fx(tmp_path_factory) -> dict[str, Path]:
    os.environ.setdefault("HERMES_FILES_TMP", str(tmp_path_factory.mktemp("hf-tmp")))
    d = tmp_path_factory.mktemp("fixtures")
    out: dict[str, Path] = {}
    imgs = gen_images(d)
    out.update({f"image_{k}": v for k, v in imgs.items()})
    out.update(gen_pdfs(d))
    out.update(gen_office(d, imgs))
    out.update(gen_text(d))
    out.update(gen_media(d))
    out.update(gen_archives(d, out))
    out.update({f"model_{k}": v for k, v in gen_models(d).items()})
    out.update({f"font_{k}": v for k, v in gen_fonts(d).items()})
    return out
