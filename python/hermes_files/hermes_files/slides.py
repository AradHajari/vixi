"""Presentations: PPTX (python-pptx: per-slide text, tables, notes), PPT/ODP/Keynote via LibreOffice -> PPTX."""

from __future__ import annotations

from pathlib import Path

from .core import Result, zip_guard
from .sniff import Detected
from .util import ToolError, libreoffice_convert, md_table, tmp_dir


def _shape_lines(shape, out: list[str], depth: int = 0) -> None:
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    try:
        st = shape.shape_type
    except Exception:
        st = None
    if st == MSO_SHAPE_TYPE.GROUP:
        for s in shape.shapes:
            _shape_lines(s, out, depth)
        return
    if getattr(shape, "has_table", False) and shape.has_table:
        rows = [[c.text.strip() for c in r.cells][:30] for r in list(shape.table.rows)[:100]]
        if rows:
            out.append(md_table(rows))
        return
    if getattr(shape, "has_chart", False) and shape.has_chart:
        try:
            ch = shape.chart
            title = ch.chart_title.text_frame.text if ch.has_title else ""
            series = [s.name for p in ch.plots for s in p.series][:10]
            out.append(f"[chart{': ' + title if title else ''}; series: {', '.join(map(str, series))}]")
        except Exception:
            out.append("[chart]")
        return
    if st == MSO_SHAPE_TYPE.PICTURE:
        alt = ""
        try:
            alt = shape._element.nvPicPr.cNvPr.get("descr") or ""
        except Exception:
            pass
        out.append(f"[image{': ' + alt if alt else ''}]")
        return
    if getattr(shape, "has_text_frame", False) and shape.has_text_frame:
        for p in shape.text_frame.paragraphs:
            t = (p.text or "").replace("\x0b", " ").strip()
            if t:
                out.append("  " * (p.level or 0) + "- " + t)


def _pptx(path: Path, res: Result) -> None:
    from pptx import Presentation

    zip_guard(path)
    try:
        prs = Presentation(str(path))
    except Exception as e:
        raise ToolError("corrupt", f"cannot read PPTX: {e}") from e
    cp = prs.core_properties
    for key in ("title", "author", "subject"):
        v = getattr(cp, key, None)
        if v:
            res.meta[key] = str(v)[:300]
    try:
        res.meta["slideSize"] = {"widthIn": round(prs.slide_width / 914400, 2), "heightIn": round(prs.slide_height / 914400, 2)}
    except Exception:
        pass
    slides = list(prs.slides)
    res.meta["slides"] = len(slides)
    res.meta["pages"] = len(slides)
    from .util import parse_pages

    for i in parse_pages(res.opts.pages, len(slides)):
        s = slides[i]
        title = ""
        try:
            if s.shapes.title is not None:
                title = s.shapes.title.text.strip()
        except Exception:
            pass
        lines: list[str] = []
        for shape in s.shapes:
            try:
                if s.shapes.title is not None and shape.shape_id == s.shapes.title.shape_id:
                    continue
            except Exception:
                pass
            try:
                _shape_lines(shape, lines)
            except Exception:
                continue
        notes = ""
        try:
            if s.has_notes_slide:
                notes = s.notes_slide.notes_text_frame.text.strip()
        except Exception:
            pass
        block = f"--- slide {i + 1} ---\n" + (f"# {title}\n" if title else "") + "\n".join(lines)
        if notes:
            block += f"\nNotes: {notes}"
        if not res.add(block):
            res.note(f"text truncated at slide {i + 1}; use --pages to read further")
            break


def inspect_presentation(path: Path, det: Detected, res: Result) -> None:
    if det.fmt == "pptx":
        _pptx(path, res)
    elif det.fmt in ("ppt", "odp", "key"):
        conv = libreoffice_convert(path, "pptx", tmp_dir("lo-pptx"), timeout=max(30, min(120, res.opts.time_left() - 20)))
        _pptx(conv, res)
    else:
        raise ToolError("unsupported", f"unsupported presentation format {det.fmt}")
    if res.opts.render:
        from .documents import render_via_pdf

        render_via_pdf(path, res, label="slide")
