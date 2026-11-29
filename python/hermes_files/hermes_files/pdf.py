"""PDF: per-page text with markers, metadata, tables, page renders, OCR for scanned pages (tesseract)."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from .core import Result
from .util import MODEL_MAX_EDGE, ToolError, md_table, parse_pages, pil, run, tmp_dir, which

OCR_MAX_PAGES = 10
TABLE_MAX_PAGES = 20


def open_pdf(path: Path):
    import pymupdf

    pymupdf.TOOLS.mupdf_display_errors(False)
    pymupdf.TOOLS.mupdf_display_warnings(False)
    try:
        doc = pymupdf.open(str(path), filetype="pdf")
    except Exception as e:
        raise ToolError("corrupt", f"cannot open PDF: {e}") from e
    if doc.needs_pass and not doc.authenticate(""):
        doc.close()
        raise ToolError("encrypted", "PDF is password-protected")
    if doc.page_count == 0:
        doc.close()
        raise ToolError("corrupt", "PDF has no pages")
    return doc


def page_count(path: Path) -> int | None:
    try:
        import pymupdf

        pymupdf.TOOLS.mupdf_display_errors(False)
        with pymupdf.open(str(path), filetype="pdf") as doc:
            return doc.page_count
    except Exception:
        return None


def render_page(page, max_edge: int = MODEL_MAX_EDGE, dpi_cap: int = 200):
    import pymupdf

    Image = pil()
    r = page.rect
    longest = max(r.width, r.height) or 1
    zoom = min(max_edge / longest, dpi_cap / 72)
    zoom = max(zoom, 0.05)
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False, colorspace=pymupdf.csRGB)
    return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)


def ocr_image(img, timeout: float = 60) -> str:
    if not which("tesseract"):
        raise ToolError("tool_missing", "tesseract is not installed")
    d = tmp_dir("ocr")
    p = d / "page.png"
    img.save(p, "PNG")
    cp = run(["tesseract", str(p), "stdout", "-l", "eng", "--psm", "3"], timeout, tool="tesseract")
    return cp.stdout.decode("utf-8", "replace").strip()


def _meta(doc) -> dict[str, Any]:
    m = {k: v for k, v in (doc.metadata or {}).items() if v and k != "format"}
    out: dict[str, Any] = {"pages": doc.page_count}
    for k in ("title", "author", "subject", "keywords", "creator", "producer", "creationDate", "modDate"):
        if m.get(k):
            out[k] = str(m[k])[:300]
    if (doc.metadata or {}).get("format"):
        out["version"] = doc.metadata["format"]
    out["encrypted"] = bool(doc.is_encrypted)
    try:
        r = doc[0].rect
        out["pageSize"] = {"widthPt": round(r.width, 1), "heightPt": round(r.height, 1)}
    except Exception:
        pass
    try:
        toc = doc.get_toc(simple=True)[:60]
        if toc:
            out["outline"] = [{"level": lvl, "title": str(t)[:200], "page": p} for lvl, t, p in toc]
    except Exception:
        pass
    try:
        out["isForm"] = bool(doc.is_form_pdf)
    except Exception:
        pass
    return out


def inspect_pdf(path: Path, res: Result) -> None:
    doc = open_pdf(path)
    try:
        _inspect(doc, res)
    finally:
        doc.close()


def _inspect(doc, res: Result) -> None:
    opts = res.opts
    res.meta.update(_meta(doc))
    idx = parse_pages(opts.pages, doc.page_count)
    if not idx:
        raise ToolError("bad_args", f"--pages selects nothing (document has {doc.page_count} pages)")
    embedded: list[dict[str, Any]] = []
    ocr_done = 0
    scanned: list[int] = []
    last_page = None
    for n, i in enumerate(idx):
        if opts.time_left() < 10:
            res.note(f"time budget reached at page {i + 1}; use --pages to continue")
            break
        try:
            page = doc[i]
            text = page.get_text("text", sort=True).strip()
        except Exception as e:
            res.add(f"--- page {i + 1} ---\n[unreadable page: {e}]")
            continue
        try:
            imgs = page.get_images(full=True)
        except Exception:
            imgs = []
        for im in imgs[:20]:
            if len(embedded) < 100:
                embedded.append({"page": i + 1, "width": im[2], "height": im[3]})
        body = text
        is_scanned = len(text) < 40 and (imgs or _has_drawings(page))
        if is_scanned:
            scanned.append(i)
            if opts.ocr and ocr_done < OCR_MAX_PAGES and opts.time_left() > 70:
                try:
                    img = render_page(page, max_edge=3000, dpi_cap=300)
                    ocr = ocr_image(img, timeout=min(60, opts.time_left() - 5))
                    ocr_done += 1
                    body = (text + "\n" if text else "") + ("[OCR]\n" + ocr if ocr else "[OCR found no text]")
                except ToolError as e:
                    res.note(f"OCR unavailable for page {i + 1}: {e.message}")
            elif opts.ocr:
                res.note(f"OCR limited to {OCR_MAX_PAGES} pages per call; use --pages for more")
        if n < TABLE_MAX_PAGES and text and opts.time_left() > 30:
            tables = _tables(page)
            if tables:
                body += "\n\n" + "\n\n".join(tables)
        last_page = i + 1
        if not res.add(f"--- page {i + 1} ---\n{body}"):
            res.note(f"text truncated at page {i + 1} of {doc.page_count}; use --pages {i + 2}-{doc.page_count} for the rest")
            break
    if embedded:
        res.meta["embeddedImages"] = len(embedded)
    if scanned:
        res.meta["scannedPages"] = [p + 1 for p in scanned[:100]]
    # Page renders: explicitly requested, or pages with little/no text layer.
    to_render = [i for i in idx if last_page is None or i + 1 <= last_page] if opts.render else scanned
    for i in to_render:
        if res.images_left <= 0 or opts.time_left() < 10:
            if to_render:
                res.note(f"rendered {len(res.images)} page images (limit {opts.max_images}); use --pages/--max-images for others")
            break
        try:
            res.add_image(render_page(doc[i]), f"page {i + 1}", stem=f"page-{i + 1:04d}")
        except Exception as e:
            res.note(f"could not render page {i + 1}: {e}")


def _has_drawings(page) -> bool:
    try:
        return len(page.get_drawings()) > 20
    except Exception:
        return False


def _tables(page) -> list[str]:
    out: list[str] = []
    t0 = time.monotonic()
    try:
        found = page.find_tables()
    except Exception:
        return out
    for k, t in enumerate(found.tables[:5]):
        try:
            rows = t.extract()
        except Exception:
            continue
        if not rows or len(rows) < 2 or max(len(r) for r in rows) < 2:
            continue
        rows = [[("" if c is None else str(c).strip()) for c in r] for r in rows[:100]]
        out.append(f"Table {k + 1}:\n" + md_table(rows))
        if time.monotonic() - t0 > 5:
            break
    return out


def pdf_to_text(path: Path) -> str:
    doc = open_pdf(path)
    try:
        return "\n\n".join(f"--- page {i + 1} ---\n" + doc[i].get_text("text", sort=True).strip()
                           for i in range(doc.page_count))
    finally:
        doc.close()


def render_pages(path: Path, out_dir: Path, fmt: str, max_pages: int = 200, max_edge: int = 2000) -> list[Path]:
    doc = open_pdf(path)
    paths: list[Path] = []
    try:
        for i in range(min(doc.page_count, max_pages)):
            img = render_page(doc[i], max_edge=max_edge, dpi_cap=200)
            p = out_dir / f"{path.stem}-page-{i + 1:03d}.{fmt}"
            if fmt == "jpg":
                img.save(p, "JPEG", quality=90)
            else:
                img.save(p, "PNG")
            paths.append(p)
    finally:
        doc.close()
    return paths


def first_page_image(path: Path, max_edge: int):
    doc = open_pdf(path)
    try:
        return render_page(doc[0], max_edge=max_edge)
    finally:
        doc.close()
