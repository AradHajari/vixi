"""Word-processor documents: DOCX (python-docx), ODT (content.xml), DOC/RTF/Pages (LibreOffice -> DOCX), EPUB."""

from __future__ import annotations

import re
import zipfile
from pathlib import Path
from typing import Any

from .core import Result, zip_guard
from .sniff import Detected
from .util import ToolError, libreoffice_convert, md_table, pil, tmp_dir

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


# ---------------------------------------------------------------- DOCX

def _docx_text(path: Path, res: Result) -> None:
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    zip_guard(path)
    try:
        d = docx.Document(str(path))
    except Exception as e:
        raise ToolError("corrupt", f"cannot read DOCX: {e}") from e
    cp = d.core_properties
    for key in ("title", "author", "subject", "keywords", "last_modified_by", "category"):
        v = getattr(cp, key, None)
        if v:
            res.meta[_camel(key)] = str(v)[:300]
    for key in ("created", "modified"):
        v = getattr(cp, key, None)
        if v:
            res.meta[key] = v.isoformat()
    app = _ooxml_app_props(path)
    if app.get("Pages"):
        res.meta["pages"] = int(app["Pages"])
    if app.get("Words"):
        res.meta["words"] = int(app["Words"])
    n_tables = 0
    body = d.element.body
    for child in body.iterchildren():
        if child.tag == _W + "p":
            p = Paragraph(child, d)
            line = _para_md(p)
            if line is not None and not res.add(line):
                break
        elif child.tag == _W + "tbl":
            n_tables += 1
            t = Table(child, d)
            rows = []
            for r in t.rows[:300]:
                try:
                    rows.append([c.text.strip() for c in r.cells][:40])
                except Exception:
                    continue
            if rows and not res.add("\n" + md_table(rows) + "\n"):
                break
    res.meta["tables"] = n_tables
    try:
        res.meta["images"] = len(d.inline_shapes)
    except Exception:
        pass
    try:
        hdr = " / ".join(p.text.strip() for s in d.sections[:1] for p in s.header.paragraphs if p.text.strip())
        if hdr:
            res.meta["header"] = hdr[:300]
    except Exception:
        pass


def _para_md(p) -> str | None:
    text = p.text.strip()
    if not text:
        return None
    style = (p.style.name if p.style is not None else "") or ""
    m = re.match(r"Heading (\d)", style)
    if m:
        return "\n" + "#" * min(int(m.group(1)), 6) + " " + text
    if style == "Title":
        return "\n# " + text
    if style == "Subtitle":
        return "_" + text + "_"
    is_list = "List" in style or p._p.pPr is not None and p._p.pPr.numPr is not None
    if is_list:
        lvl = 0
        try:
            lvl = int(p._p.pPr.numPr.ilvl.val) if p._p.pPr.numPr.ilvl is not None else 0
        except Exception:
            pass
        return "  " * lvl + "- " + text
    return text


def _camel(s: str) -> str:
    a, *b = s.split("_")
    return a + "".join(x.title() for x in b)


def _ooxml_app_props(path: Path) -> dict[str, str]:
    try:
        from defusedxml import ElementTree as ET

        with zipfile.ZipFile(path) as z:
            data = z.read("docProps/app.xml")[:200_000]
        root = ET.fromstring(data)
        return {el.tag.split("}")[-1]: (el.text or "") for el in root}
    except Exception:
        return {}


# ---------------------------------------------------------------- ODT

_ODF = {
    "text": "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
    "table": "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
    "office": "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
    "dc": "http://purl.org/dc/elements/1.1/",
    "meta": "urn:oasis:names:tc:opendocument:xmlns:meta:1.0",
    "draw": "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0",
}


def _safe_xml(data: bytes):
    from lxml import etree

    parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=False, load_dtd=False)
    return etree.fromstring(data, parser)


def _odf_text(el) -> str:
    t = _ODF["text"]
    out: list[str] = []

    def walk(e):
        if e.text:
            out.append(e.text)
        for c in e:
            tag = c.tag
            if tag == f"{{{t}}}s":
                out.append(" " * int(c.get(f"{{{t}}}c", "1")))
            elif tag == f"{{{t}}}tab":
                out.append("\t")
            elif tag == f"{{{t}}}line-break":
                out.append("\n")
            elif tag in (f"{{{t}}}note",):
                pass
            else:
                walk(c)
            if c.tail:
                out.append(c.tail)

    walk(el)
    return "".join(out).strip()


def _odt_text(path: Path, res: Result) -> None:
    zip_guard(path)
    try:
        with zipfile.ZipFile(path) as z:
            content = z.read("content.xml")
            meta = z.read("meta.xml") if "meta.xml" in z.namelist() else b""
    except (KeyError, zipfile.BadZipFile) as e:
        raise ToolError("corrupt", f"cannot read ODF document: {e}") from e
    try:
        root = _safe_xml(content)
    except Exception as e:
        raise ToolError("corrupt", f"bad content.xml: {e}") from e
    if meta:
        try:
            m = _safe_xml(meta)
            for key, xp in (("title", "dc:title"), ("author", "dc:creator"), ("created", "meta:creation-date"),
                            ("modified", "dc:date")):
                v = m.find(".//" + xp, _ODF)
                if v is not None and v.text:
                    res.meta[key] = v.text[:300]
            stat = m.find(".//meta:document-statistic", _ODF)
            if stat is not None:
                for k, attr in (("pages", "page-count"), ("words", "word-count"), ("tables", "table-count")):
                    v = stat.get(f"{{{_ODF['meta']}}}{attr}")
                    if v and v.isdigit():
                        res.meta[k] = int(v)
        except Exception:
            pass
    body = root.find(".//office:body/office:text", _ODF)
    if body is None:
        return
    t, tb = _ODF["text"], _ODF["table"]

    def emit(el, depth: int = 0) -> bool:
        for c in el:
            tag = c.tag
            if tag == f"{{{t}}}h":
                lvl = int(c.get(f"{{{t}}}outline-level", "1") or 1)
                if not res.add("\n" + "#" * min(lvl, 6) + " " + _odf_text(c)):
                    return False
            elif tag == f"{{{t}}}p":
                s = _odf_text(c)
                if s and not res.add(s):
                    return False
            elif tag == f"{{{t}}}list":
                for item in c.findall(f"{{{t}}}list-item"):
                    for sub in item:
                        if sub.tag == f"{{{t}}}list":
                            if not emit([sub], depth + 1):
                                return False
                        else:
                            s = _odf_text(sub)
                            if s and not res.add("  " * depth + "- " + s):
                                return False
            elif tag == f"{{{tb}}}table":
                rows = []
                for tr in c.iter(f"{{{tb}}}table-row"):
                    rows.append([_odf_text(cell) for cell in tr if cell.tag == f"{{{tb}}}table-cell"][:40])
                    if len(rows) >= 300:
                        break
                if rows and not res.add("\n" + md_table(rows) + "\n"):
                    return False
            elif tag in (f"{{{t}}}section", f"{{{t}}}soft-page-break") or tag.endswith("}index-body"):
                if not emit(c, depth):
                    return False
        return True

    emit(body)


# ---------------------------------------------------------------- EPUB

def _epub_text(path: Path, res: Result) -> None:
    import warnings

    zip_guard(path)
    try:
        import ebooklib
        from ebooklib import epub

        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            book = epub.read_epub(str(path), options={"ignore_ncx": True})
    except Exception as e:
        raise ToolError("corrupt", f"cannot read EPUB: {e}") from e
    from .htmltext import html_to_text

    for key, ns, name in (("title", "DC", "title"), ("author", "DC", "creator"), ("language", "DC", "language"),
                          ("publisher", "DC", "publisher")):
        try:
            v = book.get_metadata(ns, name)
            if v:
                res.meta[key] = str(v[0][0])[:300]
        except Exception:
            pass
    chapters = 0
    for item_id, _linear in book.spine:
        item = book.get_item_with_id(item_id)
        if item is None or item.get_type() != ebooklib.ITEM_DOCUMENT:
            continue
        chapters += 1
        text, _ = html_to_text(item.get_content())
        if text and not res.add(f"--- section {chapters} ---\n{text}"):
            break
    res.meta["sections"] = chapters
    covers = [i for i in book.get_items() if i.get_type() in (ebooklib.ITEM_COVER,)]
    if covers and res.opts.render:
        _image_from_bytes(covers[0].get_content(), res, "cover")


def _image_from_bytes(data: bytes, res: Result, caption: str) -> None:
    import io

    Image = pil()
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
        res.add_image(img, caption)
    except Exception:
        pass


# ---------------------------------------------------------------- Pages (Apple iWork)

def _iwork_preview(path: Path, res: Result) -> bool:
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            for cand in ("preview.jpg", "QuickLook/Thumbnail.jpg", "preview-web.jpg", "QuickLook/Preview.pdf"):
                if cand in names and z.getinfo(cand).file_size < 30_000_000:
                    data = z.read(cand)
                    if cand.endswith(".pdf"):
                        p = tmp_dir("iwork") / "preview.pdf"
                        p.write_bytes(data)
                        from .pdf import first_page_image

                        res.add_image(first_page_image(p, 1568), "embedded preview")
                    else:
                        _image_from_bytes(data, res, "embedded preview (first page)")
                    return True
    except Exception:
        pass
    return False


# ---------------------------------------------------------------- dispatcher

def to_pdf(path: Path, timeout: float = 120) -> Path:
    return libreoffice_convert(path, "pdf", tmp_dir("lo-pdf"), timeout=timeout)


def render_via_pdf(path: Path, res: Result, label: str = "page") -> None:
    from .pdf import open_pdf, render_page
    from .util import parse_pages

    if res.images_left <= 0:
        return
    try:
        pdf = to_pdf(path, timeout=max(30, min(120, res.opts.time_left() - 10)))
    except ToolError as e:
        res.note(f"render unavailable: {e.message}")
        return
    doc = open_pdf(pdf)
    try:
        res.meta.setdefault("pages", doc.page_count)
        for i in parse_pages(res.opts.pages, doc.page_count):
            if res.images_left <= 0:
                res.note(f"rendered {len(res.images)} {label}s (limit {res.opts.max_images})")
                break
            res.add_image(render_page(doc[i]), f"{label} {i + 1}", stem=f"{label}-{i + 1:04d}")
    finally:
        doc.close()


def inspect_document(path: Path, det: Detected, res: Result) -> None:
    fmt = det.fmt
    if fmt == "docx":
        _docx_text(path, res)
    elif fmt == "odt":
        _odt_text(path, res)
    elif fmt == "epub":
        _epub_text(path, res)
        return
    elif fmt in ("doc", "rtf", "pages"):
        try:
            conv = libreoffice_convert(path, "docx", tmp_dir("lo-docx"), timeout=max(30, min(120, res.opts.time_left() - 20)))
            _docx_text(conv, res)
        except ToolError as e:
            if fmt == "pages":
                res.note("Apple Pages text could not be extracted (" + e.message + "); showing the embedded preview")
                if not _iwork_preview(path, res):
                    raise ToolError("unsupported", "cannot read this Pages document (no preview inside)") from e
                return
            raise
        if fmt == "pages" and not "".join(res.parts).strip():
            _iwork_preview(path, res)
    if res.opts.render:
        render_via_pdf(path, res)


def docx_meta_pages(path: Path) -> int | None:
    v = _ooxml_app_props(path).get("Pages")
    return int(v) if v and v.isdigit() else None


__all__ = ["inspect_document", "render_via_pdf", "to_pdf", "docx_meta_pages", "Any"]
