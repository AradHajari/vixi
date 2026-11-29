"""convert PATH --to FMT: office<->pdf, md/html->docs, pdf->images/text/docx, images, tables, media, meshes, fonts."""

from __future__ import annotations

import json
import shutil
import zipfile
from pathlib import Path
from typing import Any

from .ops import check_input
from .sniff import FORMATS, Detected, detect
from .util import FF_IN, ToolError, jail_root, libreoffice_convert, local_fetcher, read_text, run, tmp_dir

ALIASES = {"jpeg": "jpg", "tif": "tiff", "htm": "html", "markdown": "md", "text": "txt", "yml": "yaml",
           "gltf-binary": "glb", "oga": "ogg", "mpeg4": "mp4", "heif": "heic"}
RASTER_OUT = {"png", "jpg", "webp", "gif", "bmp", "tiff", "ico", "pdf", "avif", "heic"}
OFFICE_IN = {"docx", "doc", "odt", "rtf", "pages", "xlsx", "xlsm", "xls", "ods", "numbers", "pptx", "ppt", "odp", "key"}
LO_OUT = {"pdf", "docx", "odt", "rtf", "txt", "html", "doc", "xlsx", "ods", "xls", "csv", "pptx", "odp", "ppt", "png"}
AUDIO_OUT = {"mp3", "wav", "m4a", "ogg", "flac", "opus", "aac"}
VIDEO_OUT = {"mp4", "webm", "gif", "mov", "mkv"}
MESH_OUT = {"stl", "obj", "glb", "ply", "off", "3mf"}
FONT_OUT = {"ttf", "otf", "woff", "woff2"}
TABLE_OUT = {"csv", "tsv", "xlsx", "json", "ods"}
DOC_FROM_MD = {"docx", "pdf", "epub", "odt", "html", "md", "pptx"}

MIME_EXTRA = {"jpg": "image/jpeg", "txt": "text/plain", "md": "text/markdown", "zip": "application/zip",
              "m4a": "audio/mp4", "mp3": "audio/mpeg", "opus": "audio/ogg", "aac": "audio/aac",
              "doc": "application/msword", "ppt": "application/vnd.ms-powerpoint", "xls": "application/vnd.ms-excel",
              "rtf": "application/rtf", "html": "text/html", "json": "application/json", "csv": "text/csv",
              "tsv": "text/tab-separated-values", "gif": "image/gif", "pdf": "application/pdf"}


def mime_for(ext: str) -> str:
    if ext in MIME_EXTRA:
        return MIME_EXTRA[ext]
    if ext in FORMATS:
        return FORMATS[ext][1]
    return "application/octet-stream"


def convert(path: str, to: str, out: str | None, max_pages: int | None = None) -> dict[str, Any]:
    p = check_input(path)
    if p.stat().st_size == 0:
        raise ToolError("unsupported", "cannot convert an empty file")
    det = detect(p)
    to = ALIASES.get(to.lower().lstrip("."), to.lower().lstrip("."))
    if out:
        outp = Path(out)
        if outp.is_dir():
            outp = outp / f"{p.stem}.{to}"
    else:
        outp = tmp_dir("convert") / f"{p.stem}.{to}"
    outp.parent.mkdir(parents=True, exist_ok=True)
    if outp.resolve() == p.resolve():
        raise ToolError("bad_args", "output would overwrite the input")
    extra: dict[str, Any] = {}
    fmt, kind = det.fmt, det.kind

    if kind == "image" and to in RASTER_OUT:
        _image(p, det, to, outp)
    elif fmt == "pdf" and to in ("png", "jpg"):
        outp, extra = _pdf_images(p, to, outp)
    elif fmt == "pdf" and to in ("txt", "md"):
        from .pdf import pdf_to_text

        outp.write_text(pdf_to_text(p), encoding="utf-8")
    elif fmt == "pdf" and to == "docx":
        extra = _pdf_to_docx(p, outp)
    elif fmt == "pdf" and to in ("odt", "rtf"):
        _lo(p, to, outp, infilter="writer_pdf_import")
    elif fmt in ("csv", "tsv", "json", "ndjson", "xlsx", "xlsm", "xls", "ods") and to in ("csv", "tsv", "json", "xlsx") \
            and not (fmt == to):
        extra = _table(p, det, to, outp)
    elif fmt in ("csv", "tsv", "json") and to == "ods":
        tmp = tmp_dir("conv") / f"{p.stem}.xlsx"
        _table(p, det, "xlsx", tmp)
        _lo(tmp, "ods", outp)
    elif fmt in CALC_IN and to == "pdf" and max_pages and max_pages > 0:
        # A preview of a big workbook: Calc prints every row of every sheet (thousands of pages, minutes of work), so only
        # the first pages are exported. The full file is still there to download.
        extra = _calc_pdf_head(p, outp, max_pages)
    elif fmt in OFFICE_IN and to in LO_OUT and to != fmt:
        _lo(p, to, outp)
    elif fmt in ("markdown", "txt", "html", "rst") and to in DOC_FROM_MD | {"md"} and to != fmt:
        extra = _from_text(p, det, to, outp)
    elif fmt == "epub" and to in ("docx", "html", "md", "txt", "odt", "pdf"):
        extra = _from_epub(p, to, outp)
    elif kind in ("audio", "video") and (to in AUDIO_OUT or (kind == "video" and to in VIDEO_OUT)):
        _ffmpeg(p, kind, to, outp)
    elif kind == "video" and to in ("png", "jpg"):
        from .media import media_meta, video_frame

        m = media_meta(p)
        img = video_frame(p, (m.get("durationS") or 0) * 0.1, max_edge=4096)
        img.convert("RGB").save(outp, "JPEG" if to == "jpg" else "PNG")
    elif kind == "model3d" and to in MESH_OUT:
        from .mesh import convert_mesh

        convert_mesh(p, det, to, outp)
    elif kind == "model3d" and to == "png":
        from .mesh import render3d

        render3d(p, det, outp, views=4)
    elif kind == "font" and to in FONT_OUT:
        _font(p, to, outp)
    else:
        raise ToolError("unsupported", f"cannot convert {fmt} ({kind}) to {to}")
    if not outp.exists() or outp.stat().st_size == 0:
        raise ToolError("tool_failed", "conversion produced no output")
    ext = outp.suffix.lower().lstrip(".")
    res = {"ok": True, "path": str(outp), "mime": mime_for(ALIASES.get(ext, ext)), "size": outp.stat().st_size}
    res.update(extra)
    return res


CALC_IN = {"xlsx", "xlsm", "xls", "ods"}


def _calc_pdf_head(p: Path, outp: Path, max_pages: int) -> dict[str, Any]:
    """Calc -> PDF of the first ``max_pages`` pages (LibreOffice's ``PageRange`` export option). If this LibreOffice does not
    take the option, the whole workbook is exported as before. ``pagesLimited`` tells the caller the cap was asked for."""
    opts = json.dumps({"PageRange": {"type": "string", "value": f"1-{int(max_pages)}"}}, separators=(",", ":"))
    work = tmp_dir("conv")
    try:
        try:
            res = libreoffice_convert(p, f"pdf:calc_pdf_Export:{opts}", work, timeout=180)
        except ToolError:
            res = libreoffice_convert(p, "pdf", work, timeout=180)
            shutil.move(str(res), outp)
            return {"pagesLimited": False}
        shutil.move(str(res), outp)
        return {"pagesLimited": True, "maxPages": int(max_pages)}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _lo(p: Path, to: str, outp: Path, infilter: str | None = None) -> None:
    filt = {"txt": "txt:Text (encoded):UTF8", "csv": "csv:Text - txt - csv (StarCalc):44,34,76,1",
            "html": "html"}.get(to, to)
    work = tmp_dir("conv")
    try:
        res = libreoffice_convert(p, filt, work, timeout=180, infilter=infilter)
        shutil.move(str(res), outp)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _image(p: Path, det: Detected, to: str, outp: Path) -> None:
    from .images import _register_heif, open_image
    from .util import _flatten

    img = open_image(p, det, max_edge=8192)
    if to in ("jpg", "pdf", "bmp"):
        img = _flatten(img)
        if img.mode != "RGB":
            img = img.convert("RGB")
    elif img.mode not in ("RGB", "RGBA", "L", "LA", "P"):
        img = img.convert("RGBA")
    try:
        if to == "jpg":
            img.save(outp, "JPEG", quality=92, optimize=True)
        elif to == "ico":
            ico = img.convert("RGBA")
            sizes = [s for s in (16, 24, 32, 48, 64, 128, 256) if s <= max(ico.size)] or [16]
            ico.save(outp, "ICO", sizes=[(s, s) for s in sizes])
        elif to == "heic":
            _register_heif()
            img.save(outp, "HEIF", quality=90)
        elif to == "gif":
            img.convert("RGBA" if "A" in img.mode else "RGB").save(outp, "GIF")
        else:
            img.save(outp, {"png": "PNG", "webp": "WEBP", "bmp": "BMP", "tiff": "TIFF", "pdf": "PDF",
                            "avif": "AVIF"}[to], **({"quality": 90} if to in ("webp", "avif") else {}))
    except (KeyError, OSError, ValueError) as e:
        raise ToolError("tool_failed", f"cannot write {to}: {e}") from e


def _pdf_images(p: Path, to: str, outp: Path) -> tuple[Path, dict[str, Any]]:
    from .pdf import render_pages

    work = tmp_dir("pdfimg")
    pages = render_pages(p, work, to)
    if len(pages) == 1:
        shutil.move(str(pages[0]), outp)
        return outp, {"pages": 1}
    zpath = outp.with_suffix(".zip")
    with zipfile.ZipFile(zpath, "w", compression=zipfile.ZIP_STORED) as z:
        for pg in pages:
            z.write(pg, pg.name)
    shutil.rmtree(work, ignore_errors=True)
    from .pdf import page_count

    total = page_count(p) or len(pages)
    extra: dict[str, Any] = {"pages": len(pages), "zipped": True}
    if total > len(pages):
        extra["notes"] = [f"only the first {len(pages)} of {total} pages were rendered"]
    return zpath, extra


def _read_table(p: Path, det: Detected):
    import pandas as pd

    fmt = det.fmt
    if fmt in ("csv", "tsv"):
        text, _, _ = read_text(p, 200 * 1024 * 1024)
        import io

        sep = "\t" if fmt == "tsv" else None
        df = pd.read_csv(io.StringIO(text), sep=sep, engine="python", dtype=str, keep_default_na=False)
        return {p.stem[:31] or "Sheet1": df}
    if fmt in ("json", "ndjson"):
        if p.stat().st_size > 200 * 1024 * 1024:
            raise ToolError("too_large", "JSON larger than 200 MB")
        if fmt == "ndjson":
            return {"Sheet1": pd.read_json(p, lines=True)}
        with open(p, "rb") as f:
            data = json.loads(f.read())
        if isinstance(data, dict) and data and all(isinstance(v, list) for v in data.values()):
            return {str(k)[:31]: pd.json_normalize(v) if v and isinstance(v[0], dict) else pd.DataFrame(v)
                    for k, v in data.items()}
        if isinstance(data, list):
            return {"Sheet1": pd.json_normalize(data) if data and isinstance(data[0], dict) else pd.DataFrame(data)}
        if isinstance(data, dict):
            return {"Sheet1": pd.json_normalize(data)}
        raise ToolError("unsupported", "JSON must be a list of records or {sheet: [records]}")
    if fmt in ("xlsx", "xlsm", "xls", "ods"):
        from .core import zip_guard

        if fmt != "xls":
            zip_guard(p)
        engine = {"ods": "odf", "xls": "xlrd"}.get(fmt, "openpyxl")
        src = _with_formula_values(p, fmt)
        try:
            raw = pd.read_excel(src, sheet_name=None, engine=engine, header=None)
        finally:
            if src != p:
                shutil.rmtree(src.parent, ignore_errors=True)
        return {k: _whole_numbers(_with_header(df)) for k, df in raw.items()}
    raise ToolError("unsupported", f"not tabular: {fmt}")


def _with_formula_values(p: Path, fmt: str) -> Path:
    """The workbook to read values from. Sheets written by scripts (openpyxl) hold formulas with no stored result, which
    pandas reads as blank; let LibreOffice recompute them first. Falls back to the original when it is unavailable."""
    if fmt not in ("xlsx", "xlsm"):
        return p
    try:
        with zipfile.ZipFile(p) as z:
            has_formula = any(n.startswith("xl/worksheets/") and b"<f" in z.read(n) for n in z.namelist() if n.endswith(".xml"))
    except zipfile.BadZipFile:
        return p
    if not has_formula:
        return p
    work = tmp_dir("recalc")
    try:
        return libreoffice_convert(p, "xlsx", work, timeout=120, recalc=True)
    except ToolError:
        shutil.rmtree(work, ignore_errors=True)
        return p


def _col_letter(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def _with_header(df):
    """A sheet read with header=None. Row 1 is the header only when it looks like one (two or more cells, all text,
    no repeats); otherwise every row is data and columns are named by their sheet letters, so a stray formula cell
    never becomes a column name. Header-less columns beyond the header block get their letter, never 'Unnamed'."""
    import pandas as pd

    if df.empty:
        return df
    df = df.reset_index(drop=True)
    first = df.iloc[0]
    vals = [v for v in first if not pd.isna(v)]
    is_header = (len(vals) >= 2 and all(isinstance(v, str) and not v.startswith("=") for v in vals)
                 and len({str(v) for v in vals}) == len(vals))
    letters = [_col_letter(i) for i in range(df.shape[1])]
    if not is_header:
        df.columns = letters
        return df
    names = []
    for i, v in enumerate(first):
        n = letters[i] if pd.isna(v) else str(v)
        names.append(n if n not in names else f"{n}.{i}")
    out = df.iloc[1:].reset_index(drop=True)
    out.columns = names
    return out.infer_objects()


def _whole_numbers(df):
    """A column of whole numbers stays integers (pandas widens it to float as soon as one cell is blank)."""
    import pandas as pd

    for c in df.columns:
        s = df[c]
        if pd.api.types.is_float_dtype(s):
            nn = s.dropna()
            if len(nn) and ((nn % 1 == 0) & nn.abs().lt(2**53)).all():
                df[c] = s.astype("Int64")
    return df


def _pdf_to_docx(p: Path, outp: Path) -> dict[str, Any]:
    """Editable Word: the PDF's text as real paragraphs (one per text block, a page break between pages), not the
    positioned text boxes LibreOffice's PDF import makes. A PDF with no text layer (a scan) keeps the import."""
    import re

    import docx

    from .pdf import open_pdf

    doc = open_pdf(p)
    try:
        pages = []
        for i in range(doc.page_count):
            blocks = [re.sub(r"\s*\n\s*", " ", b[4]).strip() for b in doc[i].get_text("blocks", sort=True) if b[6] == 0]
            pages.append([b for b in blocks if b])
    finally:
        doc.close()
    if not any(pages):
        _lo(p, "docx", outp, infilter="writer_pdf_import")
        return {"notes": ["the PDF has no text layer (a scan); layout is approximate, run OCR for editable text"]}
    d = docx.Document()
    for n, blocks in enumerate(pages):
        if n:
            d.add_page_break()
        for b in blocks:
            d.add_paragraph(re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", b))
    d.save(str(outp))
    return {"pages": len(pages), "notes": ["text and paragraphs only; images and exact page layout are not carried over"]}


def _table(p: Path, det: Detected, to: str, outp: Path) -> dict[str, Any]:
    sheets = _read_table(p, det)
    extra: dict[str, Any] = {"sheets": list(sheets)}
    if to in ("csv", "tsv"):
        name, df = next(iter(sheets.items()))
        df.to_csv(outp, index=False, sep="\t" if to == "tsv" else ",")
        if len(sheets) > 1:
            extra["notes"] = [f"{to.upper()} holds one sheet; wrote '{name}'"]
    elif to == "json":
        def records(df):
            return json.loads(df.to_json(orient="records", date_format="iso", force_ascii=False))
        data = records(next(iter(sheets.values()))) if len(sheets) == 1 else {k: records(v) for k, v in sheets.items()}
        outp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    elif to == "xlsx":
        import pandas as pd

        with pd.ExcelWriter(outp, engine="openpyxl") as w:
            for name, df in sheets.items():
                df.to_excel(w, sheet_name=str(name)[:31] or "Sheet1", index=False)
    return extra


def _from_text(p: Path, det: Detected, to: str, outp: Path) -> dict[str, Any]:
    from .create import create_document

    text, _, truncated = read_text(p, 20 * 1024 * 1024)
    if det.fmt == "html":
        if to == "pdf":
            from weasyprint import HTML

            HTML(string=text, base_url=str(p.parent), url_fetcher=local_fetcher(10)).write_pdf(str(outp))
            return {}
        # HTML -> Markdown via pandoc, then the regular Markdown pipeline (keeps images local-only).
        md = run(["pandoc", "--from", "html", "--to", "markdown-raw_html-native_divs-native_spans", "--wrap=none"], 120,
                 input=text.encode("utf-8"), tool="pandoc").stdout.decode("utf-8", "replace")
        if to == "md":
            outp.write_text(md, encoding="utf-8")
            return {}
        text = md
    elif det.fmt == "rst":
        text = run(["pandoc", "--from", "rst", "--to", "markdown", "--wrap=none"], 120, input=text.encode("utf-8"),
                   tool="pandoc").stdout.decode("utf-8", "replace")
    r = create_document(to, {"markdown": text, "images_base_dir": str(p.parent)}, outp)
    extra = {k: v for k, v in r.items() if k in ("pages", "notes")}
    if truncated:
        extra.setdefault("notes", []).append("input truncated to 20 MB")
    return extra


def _from_epub(p: Path, to: str, outp: Path) -> dict[str, Any]:
    from .core import zip_guard

    zip_guard(p)
    work = tmp_dir("epub")
    try:
        if to in ("docx", "odt", "html"):
            target = {"html": "html5"}.get(to, to)
            args = ["--standalone", "--embed-resources"] if to == "html" else []
            from .create import run_pandoc

            # Jailed (the files service): the book's media is unpacked so it survives the checked two-step run.
            read = ["--from", "epub"] + ([f"--extract-media={work / 'media'}"] if jail_root() else [])
            run_pandoc(read, ["--to", target, *args, "--resource-path", str(work), "--output", str(outp)], p, work,
                       roots=[work], raw_html=False)
            return {}
        md = run(["pandoc", "--from", "epub", "--to", "markdown" if to != "txt" else "plain", "--wrap=none",
                  f"--extract-media={work / 'media'}", str(p)], 180, cwd=work, tool="pandoc").stdout.decode("utf-8", "replace")
        if to in ("md", "txt"):
            outp.write_text(md, encoding="utf-8")
            return {}
        from .create import create_document

        r = create_document("pdf", {"markdown": md, "images_base_dir": str(work)}, outp)
        return {k: v for k, v in r.items() if k in ("pages", "notes")}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _ffmpeg(p: Path, kind: str, to: str, outp: Path) -> None:
    base = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *FF_IN, "-i", str(p)]
    even = "scale=trunc(iw/2)*2:trunc(ih/2)*2"
    args = {
        "mp3": ["-vn", "-c:a", "libmp3lame", "-q:a", "2"],
        "wav": ["-vn", "-c:a", "pcm_s16le"],
        "m4a": ["-vn", "-c:a", "aac", "-b:a", "192k"],
        "aac": ["-vn", "-c:a", "aac", "-b:a", "192k"],
        "ogg": ["-vn", "-c:a", "libvorbis", "-q:a", "5"],
        "opus": ["-vn", "-c:a", "libopus", "-b:a", "96k"],
        "flac": ["-vn", "-c:a", "flac"],
        "mp4": ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-vf", even,
                "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"],
        "mov": ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-vf", even,
                "-c:a", "aac", "-b:a", "160k"],
        "mkv": ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac"],
        "webm": ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-deadline", "realtime", "-cpu-used", "8",
                 "-row-mt", "1", "-c:a", "libopus", "-b:a", "96k"],
        "gif": ["-t", "60", "-an", "-vf", "fps=10,scale='min(480,iw)':-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse"],
    }[to]
    try:
        run(base + args + [str(outp)], 900, tool="ffmpeg")
    except ToolError as e:
        fallback = {"ogg": ["-vn", "-c:a", "libopus", "-b:a", "128k"], "mp3": None, "webm": None}.get(to)
        if e.code == "tool_failed" and fallback:
            run(base + fallback + [str(outp)], 900, tool="ffmpeg")
        else:
            raise


def _font(p: Path, to: str, outp: Path) -> None:
    from fontTools.ttLib import TTFont

    try:
        f = TTFont(str(p), fontNumber=0)
        f.flavor = {"woff": "woff", "woff2": "woff2"}.get(to)
        if to == "otf" and "CFF " not in f and "CFF2" not in f:
            raise ToolError("unsupported", "TrueType outlines cannot become CFF/OTF; use ttf")
        if to == "ttf" and "glyf" not in f:
            raise ToolError("unsupported", "CFF outlines cannot become TrueType; use otf")
        f.save(str(outp))
    except ToolError:
        raise
    except Exception as e:
        raise ToolError("tool_failed", f"font conversion failed: {e}") from e
