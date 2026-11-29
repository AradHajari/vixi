"""Edit an existing Word, PowerPoint or Excel file in place, keeping its formatting (``edit-office``).

``create-document`` / ``create-spreadsheet`` make new files from Markdown or rows; this changes a file the user already
has: replace text, add or remove paragraphs, table rows, slides, rows and sheets, set cells. Everything the operations
do not touch stays as it was (python-docx and python-pptx edit the package's XML in place; openpyxl keeps cell styles,
merged cells, widths and charts it can read).

Spec: ``{"operations": [{"op": ..., ...}, ...], "allow_loss"?: bool}``, applied in order to one in-memory copy; the file is written once at
the end, so a bad operation leaves the original untouched. Numbers are 1-based, the way people count: slide 3,
paragraph 2, table 1, row 5 (Excel rows), column 2.

Word (.docx):   replace {find, replace, match_case?}; set_cell {table, row, col, text}; insert_paragraph {text, before |
                after: paragraph number, or anchor: text of a paragraph; style?}; append_paragraph {text, style?};
                delete_paragraph {paragraph | containing}; add_table_row {table, values, after?}; delete_table_row
                {table, row}
PowerPoint:     replace {find, replace, match_case?, notes?}; add_slide {title?, bullets?, layout?, after?, notes?};
                duplicate_slide {slide, after?}; delete_slide {slide}; move_slide {slide, to}; set_notes {slide, text}
Excel (.xlsx):  set_cells {sheet?, cells: {"B2": 5, "C9": "=SUM(C2:C8)"}}; append_rows {sheet?, rows}; insert_rows
                {sheet?, before, rows? | count?}; delete_rows {sheet?, row, count?}; add_sheet {name, rows?, after?};
                delete_sheet {sheet}; rename_sheet {sheet, name}; replace {find, replace, sheet?, match_case?}

Excel row inserts and deletes shift every reference to the moved rows: formulas on every sheet (a reference into
deleted rows becomes #REF!), merged cells, row heights, freeze panes, the autofilter, data validation and conditional
formatting ranges. Formula results are computed and stored (the same evaluator as create-spreadsheet, LibreOffice for
the rest), so previews show them; the result lists the formulas the edit wrote with their values.
"""
from __future__ import annotations

import copy
import os
import re
import shutil
import zipfile
from pathlib import Path
from typing import Any, Callable

from .ops import check_input
from .util import ToolError, tmp_dir

MAX_OPS = 200
MIME = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
}
LEGACY = {".doc": "docx", ".ppt": "pptx", ".xls": "xlsx", ".odt": "docx", ".odp": "pptx", ".ods": "xlsx", ".rtf": "docx"}


def _need(op: dict[str, Any], key: str, kind: type | tuple = str) -> Any:
    v = op.get(key)
    if v is None or (kind is str and not isinstance(v, str)) or (kind is not str and not isinstance(v, kind)):
        raise ToolError("bad_args", f"{op.get('op')}: {key} is required")
    return v


def _num(op: dict[str, Any], key: str, lo: int, hi: int, what: str) -> int:
    v = op.get(key)
    if isinstance(v, bool) or not isinstance(v, int):
        raise ToolError("bad_args", f"{op.get('op')}: {key} must be a {what} number (1 to {hi})")
    if not lo <= v <= hi:
        raise ToolError("bad_args", f"{op.get('op')}: {what} {v} does not exist (there are {hi})")
    return v


def _text_count(haystack: str, needle: str, match_case: bool) -> int:
    return haystack.count(needle) if match_case else haystack.lower().count(needle.lower())


# ---------------------------------------------------------------------------- run-preserving replace (docx + pptx)
def replace_in_runs(runs: list[Any], find: str, repl: str, match_case: bool = True) -> int:
    """Replace ``find`` in a paragraph's runs. A match inside one run keeps that run's formatting; a match across runs
    takes the formatting of the run it starts in (the other runs lose only the matched characters)."""
    if not find:
        return 0
    flags = 0 if match_case else re.IGNORECASE
    pat = re.compile(re.escape(find), flags)
    n = 0
    for r in runs:  # whole matches inside one run: formatting untouched
        t = r.text or ""
        if pat.search(t):
            new, k = pat.subn(lambda _m: repl, t)
            r.text, n = new, n + k
    while True:
        texts = [r.text or "" for r in runs]
        full = "".join(texts)
        m = pat.search(full)
        if not m:
            return n
        start, end, pos, first = m.start(), m.end(), 0, True
        for r, t in zip(runs, texts):
            a, b = pos, pos + len(t)
            pos = b
            if b <= start or a >= end:
                continue
            cs, ce = max(start, a) - a, min(end, b) - a
            r.text = t[:cs] + (repl if first else "") + t[ce:]
            first = False
        n += 1


# ---------------------------------------------------------------------------- Word
def _docx_paragraphs_everywhere(doc) -> list[Any]:
    out: list[Any] = []

    def container(c) -> None:
        out.extend(c.paragraphs)
        for t in c.tables:
            for row in t.rows:
                for cell in row.cells:
                    container(cell)

    container(doc)
    seen: set[int] = set()
    for s in doc.sections:
        for part in (s.header, s.footer, s.first_page_header, s.first_page_footer, s.even_page_header, s.even_page_footer):
            if part is not None and not part.is_linked_to_previous and id(part._element) not in seen:
                seen.add(id(part._element))
                container(part)
    # a merged table cell appears once per grid position: count each paragraph once
    uniq, ids = [], set()
    for p in out:
        if id(p._p) not in ids:
            ids.add(id(p._p))
            uniq.append(p)
    return uniq


def _docx_insert_after(anchor, text: str, style: str | None):
    from docx.text.paragraph import Paragraph

    new = copy.deepcopy(anchor._p)
    for child in list(new):
        if child.tag != new.tag.replace("}p", "}pPr"):  # keep paragraph properties (style, spacing, numbering)
            new.remove(child)
    anchor._p.addnext(new)
    para = Paragraph(new, anchor._parent)
    run = para.add_run(text)
    if anchor.runs:  # the anchor's first run formatting (font, size, colour)
        rpr = anchor.runs[0]._r.rPr
        if rpr is not None:
            run._r.insert(0, copy.deepcopy(rpr))
    if style:
        para.style = style
    return para


def _docx_style(doc, style: Any) -> str | None:
    if style is None:
        return None
    if not isinstance(style, str) or style not in [s.name for s in doc.styles]:
        raise ToolError("bad_args", f"style {style!r} is not in this document (e.g. Normal, Heading 1, List Bullet)")
    return style


def _docx_table(doc, op: dict[str, Any]):
    t = _num(op, "table", 1, len(doc.tables), "table")
    return doc.tables[t - 1]


def _edit_docx(path: Path, ops: list[dict[str, Any]], out: Path) -> dict[str, Any]:
    from docx import Document

    doc = Document(str(path))
    applied: list[dict[str, Any]] = []
    for op in ops:
        kind = op.get("op")
        if kind == "replace":
            find, repl = _need(op, "find"), op.get("replace", "")
            if not isinstance(repl, str):
                raise ToolError("bad_args", "replace: replace must be text")
            mc = op.get("match_case", True) is not False
            n = sum(replace_in_runs(p.runs, find, repl, mc) for p in _docx_paragraphs_everywhere(doc))
            applied.append({"op": kind, "find": find, "replaced": n})
        elif kind == "set_cell":
            table = _docx_table(doc, op)
            r = _num(op, "row", 1, len(table.rows), "row")
            c = _num(op, "col", 1, len(table.columns), "column")
            cell = table.cell(r - 1, c - 1)
            text = str(_need(op, "text", (str, int, float)))
            paras = cell.paragraphs
            if paras and paras[0].runs:  # keep the cell's first run formatting
                first = paras[0].runs[0]
                first.text = text
                for extra in paras[0].runs[1:]:
                    extra._r.getparent().remove(extra._r)
                for p in paras[1:]:
                    p._p.getparent().remove(p._p)
            else:
                cell.text = text
            applied.append({"op": kind, "table": op["table"], "row": r, "col": c})
        elif kind in ("insert_paragraph", "append_paragraph"):
            text = _need(op, "text")
            style = _docx_style(doc, op.get("style"))
            body = doc.paragraphs
            if kind == "append_paragraph" or not body:
                para = doc.add_paragraph(text, style=style)
                applied.append({"op": kind, "paragraph": len(doc.paragraphs)})
                continue
            if isinstance(op.get("anchor"), str) and op["anchor"]:
                idx = next((i for i, p in enumerate(body) if op["anchor"] in p.text), None)
                if idx is None:
                    raise ToolError("bad_args", f"insert_paragraph: no paragraph contains {op['anchor']!r}")
                after = op.get("position", "after") != "before"
            elif op.get("after") is not None:
                idx, after = _num(op, "after", 1, len(body), "paragraph") - 1, True
            else:
                idx, after = _num(op, "before", 1, len(body), "paragraph") - 1, False
            if after:
                para = _docx_insert_after(body[idx], text, style)
            else:
                para = body[idx].insert_paragraph_before(text, style=style)
            number = next(i for i, p in enumerate(doc.paragraphs, 1) if p._p is para._p)
            applied.append({"op": kind, "paragraph": number})
        elif kind == "delete_paragraph":
            body = doc.paragraphs
            if isinstance(op.get("containing"), str) and op["containing"]:
                hits = [p for p in body if op["containing"] in p.text]
            else:
                hits = [body[_num(op, "paragraph", 1, len(body), "paragraph") - 1]]
            for p in hits:
                p._p.getparent().remove(p._p)
            applied.append({"op": kind, "deleted": len(hits)})
        elif kind == "add_table_row":
            table = _docx_table(doc, op)
            values = _need(op, "values", list)
            after = _num(op, "after", 1, len(table.rows), "row") if op.get("after") is not None else len(table.rows)
            src = table.rows[after - 1]._tr
            tr = copy.deepcopy(src)  # same cell formatting as the row it follows
            src.addnext(tr)
            from docx.table import _Row

            row = _Row(tr, table)
            for i, cell in enumerate(row.cells):
                val = "" if i >= len(values) or values[i] is None else str(values[i])
                paras = cell.paragraphs
                runs = paras[0].runs if paras else []
                if runs:
                    runs[0].text = val
                    for extra in runs[1:]:
                        extra._r.getparent().remove(extra._r)
                    for p in paras[1:]:
                        p._p.getparent().remove(p._p)
                else:
                    cell.text = val
            applied.append({"op": kind, "table": op["table"], "row": after + 1})
        elif kind == "delete_table_row":
            table = _docx_table(doc, op)
            r = _num(op, "row", 1, len(table.rows), "row")
            tr = table.rows[r - 1]._tr
            tr.getparent().remove(tr)
            applied.append({"op": kind, "table": op["table"], "row": r})
        else:
            raise ToolError("bad_args", f"unknown Word operation {kind!r} (replace, set_cell, insert_paragraph, "
                                        "append_paragraph, delete_paragraph, add_table_row, delete_table_row)")
    doc.save(str(out))
    heads = [p.text.strip()[:80] for p in doc.paragraphs if p.style is not None and p.style.name.lower().startswith(("heading", "title")) and p.text.strip()]
    return {"applied": applied, "paragraphs": len(doc.paragraphs), "tables": len(doc.tables), "outline": heads[:30]}


# ---------------------------------------------------------------------------- PowerPoint
def _pptx_frames(shapes) -> list[Any]:
    out = []
    for sh in shapes:
        if sh.shape_type == 6 and hasattr(sh, "shapes"):  # group
            out += _pptx_frames(sh.shapes)
        if getattr(sh, "has_text_frame", False) and sh.has_text_frame:
            out.append(sh.text_frame)
        if getattr(sh, "has_table", False) and sh.has_table:
            for row in sh.table.rows:
                for cell in row.cells:
                    out.append(cell.text_frame)
    return out


def _slide_title(slide) -> str:
    t = slide.shapes.title
    if t is not None and t.has_text_frame and t.text_frame.text.strip():
        return t.text_frame.text.strip()[:100]
    for f in _pptx_frames(slide.shapes):
        if f.text.strip():
            return f.text.strip().splitlines()[0][:100]
    return ""


def _pptx_move(prs, old_index: int, new_index: int) -> None:
    ids = prs.slides._sldIdLst
    el = list(ids)[old_index]
    ids.remove(el)
    ids.insert(new_index, el)


def _pptx_layout(prs, layout: Any):
    layouts = list(prs.slide_layouts)
    if isinstance(layout, int) and not isinstance(layout, bool):
        if not 1 <= layout <= len(layouts):
            raise ToolError("bad_args", f"add_slide: layout {layout} does not exist (there are {len(layouts)})")
        return layouts[layout - 1]
    if isinstance(layout, str) and layout:
        hit = next((lo for lo in layouts if lo.name.lower() == layout.lower()), None)
        if hit is None:
            raise ToolError("bad_args", f"add_slide: no layout named {layout!r} (have: {', '.join(lo.name for lo in layouts)})")
        return hit
    for name in ("Title and Content", "Title, Content", "Title Only"):
        hit = next((lo for lo in layouts if lo.name == name), None)
        if hit is not None:
            return hit
    return layouts[1] if len(layouts) > 1 else layouts[0]


def _pptx_set_notes(slide, text: str) -> None:
    slide.notes_slide.notes_text_frame.text = text


def _pptx_duplicate(prs, index: int):
    """A copy of slide ``index`` (0-based) at the end: same layout, shapes, pictures and charts (relationships copied)."""
    src = prs.slides[index]
    dst = prs.slides.add_slide(src.slide_layout)
    for ph in list(dst.placeholders):
        ph._element.getparent().remove(ph._element)
    rid_map: dict[str, str] = {}
    for rid, rel in src.part.rels.items():
        if rel.reltype.endswith("/notesSlide") or rel.reltype.endswith("/slideLayout"):
            continue
        rid_map[rid] = dst.part.relate_to(rel.target_ref, rel.reltype, is_external=True) if rel.is_external \
            else dst.part.relate_to(rel.target_part, rel.reltype)
    for el in src.shapes._spTree.iterchildren():
        if el.tag.endswith(("}nvGrpSpPr", "}grpSpPr")):
            continue
        new = copy.deepcopy(el)
        for node in new.iter():
            for attr, val in list(node.attrib.items()):
                if attr.startswith("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}") and val in rid_map:
                    node.set(attr, rid_map[val])
        dst.shapes._spTree.append(new)
    if src.has_notes_slide:
        _pptx_set_notes(dst, src.notes_slide.notes_text_frame.text)
    return dst


def _edit_pptx(path: Path, ops: list[dict[str, Any]], out: Path) -> dict[str, Any]:
    from pptx import Presentation

    prs = Presentation(str(path))
    applied: list[dict[str, Any]] = []

    def count() -> int:
        return len(prs.slides._sldIdLst)

    for op in ops:
        kind = op.get("op")
        if kind == "replace":
            find, repl = _need(op, "find"), op.get("replace", "")
            if not isinstance(repl, str):
                raise ToolError("bad_args", "replace: replace must be text")
            mc = op.get("match_case", True) is not False
            n = 0
            for slide in prs.slides:
                frames = _pptx_frames(slide.shapes)
                if op.get("notes") and slide.has_notes_slide:
                    frames.append(slide.notes_slide.notes_text_frame)
                for f in frames:
                    for p in f.paragraphs:
                        n += replace_in_runs(p.runs, find, repl, mc)
            applied.append({"op": kind, "find": find, "replaced": n})
        elif kind == "add_slide":
            layout = _pptx_layout(prs, op.get("layout"))
            after = _num(op, "after", 0, count(), "slide") if op.get("after") is not None else count()
            slide = prs.slides.add_slide(layout)
            title = op.get("title")
            if isinstance(title, str) and slide.shapes.title is not None:
                slide.shapes.title.text_frame.text = title
            bullets = op.get("bullets") or []
            if bullets:
                body = next((ph for ph in slide.placeholders if ph.placeholder_format.idx != 0 and ph.has_text_frame), None)
                if body is None:
                    raise ToolError("bad_args", f"add_slide: layout {layout.name!r} has no body box for bullets")
                tf = body.text_frame
                tf.text = str(bullets[0])
                for b in bullets[1:]:
                    tf.add_paragraph().text = str(b)
            if isinstance(op.get("notes"), str):
                _pptx_set_notes(slide, op["notes"])
            _pptx_move(prs, count() - 1, after)
            applied.append({"op": kind, "slide": after + 1, "layout": layout.name})
        elif kind == "duplicate_slide":
            s = _num(op, "slide", 1, count(), "slide")
            after = _num(op, "after", 0, count(), "slide") if op.get("after") is not None else s
            _pptx_duplicate(prs, s - 1)
            _pptx_move(prs, count() - 1, after)
            applied.append({"op": kind, "slide": after + 1})
        elif kind == "delete_slide":
            s = _num(op, "slide", 1, count(), "slide")
            ids = prs.slides._sldIdLst
            el = list(ids)[s - 1]
            prs.part.drop_rel(el.rId)
            ids.remove(el)
            applied.append({"op": kind, "slide": s})
        elif kind == "move_slide":
            s = _num(op, "slide", 1, count(), "slide")
            to = _num(op, "to", 1, count(), "slide")
            _pptx_move(prs, s - 1, to - 1)
            applied.append({"op": kind, "slide": s, "to": to})
        elif kind == "set_notes":
            s = _num(op, "slide", 1, count(), "slide")
            _pptx_set_notes(prs.slides[s - 1], str(_need(op, "text")))
            applied.append({"op": kind, "slide": s})
        else:
            raise ToolError("bad_args", f"unknown PowerPoint operation {kind!r} (replace, add_slide, duplicate_slide, "
                                        "delete_slide, move_slide, set_notes)")
    _pptx_renumber(prs)
    prs.save(str(out))
    return {"applied": applied, "slides": count(), "slide_titles": [_slide_title(s) for s in prs.slides]}


def _pptx_renumber(prs) -> None:
    """Slide (and notes) part names in deck order. python-pptx names a new slide after the slide count, which repeats
    an existing name once a slide was deleted, and a package with two parts of one name does not open."""
    from pptx.opc.packuri import PackURI

    for i, slide in enumerate(prs.slides, 1):
        slide.part.partname = PackURI(f"/ppt/slides/slide{i}.xml")
        if slide.has_notes_slide:
            slide.notes_slide.part.partname = PackURI(f"/ppt/notesSlides/notesSlide{i}.xml")


# ---------------------------------------------------------------------------- Excel: reference-aware row shifts
_SHEET = r"(?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.]*)!"
_CELL_REF = re.compile(rf"(?<![\w$.:!])(?P<sheet>{_SHEET})?(?P<a>\$?[A-Za-z]{{1,3}}\$?\d{{1,7}})"
                       r"(?::(?P<b>\$?[A-Za-z]{1,3}\$?\d{1,7}))?(?![\w(])")
_ROW_RANGE = re.compile(rf"(?<![\w$.:!])(?P<sheet>{_SHEET})?(?P<a>\$?\d{{1,7}}):(?P<b>\$?\d{{1,7}})(?![\w(])")
_LITERAL = re.compile(r'"(?:[^"]|"")*"|\[[^\[\]]*\]')
_COORD = re.compile(r"^(\$?[A-Za-z]{1,3})(\$?)(\d+)$")


class RowShift:
    """Insert (``n`` > 0) or delete (``n`` < 0) rows at ``at`` (1-based) on sheet ``sheet``."""

    def __init__(self, sheet: str, at: int, n: int) -> None:
        self.sheet, self.at, self.n = sheet, at, n

    def row(self, r: int) -> int | None:
        if self.n > 0:
            return r + self.n if r >= self.at else r
        gone = -self.n
        if r < self.at:
            return r
        return None if r < self.at + gone else r - gone

    def span(self, a: int, b: int) -> tuple[int, int] | None:
        if self.n > 0:
            return (self.row(a), self.row(b))  # type: ignore[return-value]
        gone, end = -self.n, self.at - self.n
        na = a if a < self.at else (a - gone if a >= end else self.at)
        nb = b if b < self.at else (b - gone if b >= end else self.at - 1)
        return None if na > nb else (na, nb)

    def _targets(self, prefix: str, home: str) -> bool:
        name = prefix[:-1] if prefix else home
        if name.startswith("'"):
            name = name[1:-1].replace("''", "'")
        return name.lower() == self.sheet.lower()

    def _cell(self, m: re.Match, home: str) -> str:
        prefix = m.group("sheet") or ""
        if not self._targets(prefix, home):
            return m.group(0)
        a, b = _COORD.match(m.group("a")), (_COORD.match(m.group("b")) if m.group("b") else None)
        if b is None:
            r = self.row(int(a.group(3)))
            return prefix + ("#REF!" if r is None else f"{a.group(1)}{a.group(2)}{r}")
        sp = self.span(int(a.group(3)), int(b.group(3)))
        if sp is None:
            return prefix + "#REF!"
        return f"{prefix}{a.group(1)}{a.group(2)}{sp[0]}:{b.group(1)}{b.group(2)}{sp[1]}"

    def _rows(self, m: re.Match, home: str) -> str:
        prefix = m.group("sheet") or ""
        if not self._targets(prefix, home):
            return m.group(0)
        a, b = m.group("a"), m.group("b")
        sp = self.span(int(a.lstrip("$")), int(b.lstrip("$")))
        if sp is None:
            return prefix + "#REF!"
        return f"{prefix}{'$' if a.startswith('$') else ''}{sp[0]}:{'$' if b.startswith('$') else ''}{sp[1]}"

    def formula(self, text: str, home: str) -> str:
        out, pos = [], 0
        for lit in _LITERAL.finditer(text):
            out.append(self._segment(text[pos:lit.start()], home))
            out.append(lit.group(0))
            pos = lit.end()
        out.append(self._segment(text[pos:], home))
        return "".join(out)

    def _segment(self, s: str, home: str) -> str:
        s = _ROW_RANGE.sub(lambda m: self._rows(m, home), s)
        return _CELL_REF.sub(lambda m: self._cell(m, home), s)

    def ranges(self, sqref: str) -> str | None:
        """A space-separated list of ranges on this sheet (merged cells, validation, filters); None when all deleted."""
        parts = [self._cell(m, self.sheet) for m in _CELL_REF.finditer(str(sqref))]
        kept = [p for p in parts if "#REF!" not in p]
        return " ".join(kept) or None


def _apply_row_shift(wb, ws, shift: RowShift) -> int:
    """Move the cells and rewrite every reference to them. -> how many formulas changed."""
    from openpyxl.worksheet.cell_range import CellRange

    merged = [str(r) for r in ws.merged_cells.ranges]
    for r in merged:
        ws.unmerge_cells(r)
    heights = {i: d.height for i, d in ws.row_dimensions.items() if d.height is not None}
    if shift.n > 0:
        ws.insert_rows(shift.at, shift.n)
    else:
        ws.delete_rows(shift.at, -shift.n)
    changed = 0
    for sheet in wb.worksheets:
        for row in sheet.iter_rows():
            for cell in row:
                v = cell.value
                if isinstance(v, str) and v.startswith("="):
                    new = shift.formula(v, sheet.title)
                    if new != v:
                        cell.value, changed = new, changed + 1
    for r in merged:
        new = shift.ranges(r)
        if new and CellRange(new).size["rows"] * CellRange(new).size["columns"] > 1:
            ws.merge_cells(new)
    for i in list(ws.row_dimensions):
        ws.row_dimensions[i].height = None
    for i, h in heights.items():
        ni = shift.row(i)
        if ni is not None:
            ws.row_dimensions[ni].height = h
    if ws.freeze_panes:
        m = _COORD.match(ws.freeze_panes)
        if m:
            r = shift.row(int(m.group(3))) or shift.at
            ws.freeze_panes = f"{m.group(1)}{r}"
    if ws.auto_filter and ws.auto_filter.ref:
        ws.auto_filter.ref = shift.ranges(ws.auto_filter.ref)
    for dv in list(ws.data_validations.dataValidation):
        new = shift.ranges(str(dv.sqref))
        if new is None:
            ws.data_validations.dataValidation.remove(dv)
        else:
            dv.sqref = new
    cf = ws.conditional_formatting
    rules = [(str(rng.sqref), rng.rules) for rng in cf]
    if rules:
        from openpyxl.formatting.formatting import ConditionalFormattingList

        ws.conditional_formatting = ConditionalFormattingList()
        for sq, rs in rules:
            new = shift.ranges(sq)
            if new:
                for rule in rs:
                    ws.conditional_formatting.add(new, rule)
    for dn in list(wb.defined_names.values()) if hasattr(wb.defined_names, "values") else []:
        if dn.attr_text and "!" in dn.attr_text:
            dn.attr_text = shift.formula(dn.attr_text, "")
    return changed


def _copy_row_style(ws, src_row: int, dst_row: int, width: int) -> None:
    for c in range(1, width + 1):
        s, d = ws.cell(src_row, c), ws.cell(dst_row, c)
        if s.has_style:
            d._style = copy.copy(s._style)


def _cell_value(v: Any) -> Any:
    if v is None or isinstance(v, (bool, int, float, str)):
        return v
    raise ToolError("bad_args", f"cell values are numbers, text, true/false or null (got {type(v).__name__})")


# ---------------------------------------------------------------------------- Excel
def _edit_xlsx(path: Path, ops: list[dict[str, Any]], out: Path) -> dict[str, Any]:
    import openpyxl
    from openpyxl.utils.cell import coordinate_from_string

    vba = path.suffix.lower() == ".xlsm"
    wb = openpyxl.load_workbook(str(path), keep_vba=vba, rich_text=True)
    applied: list[dict[str, Any]] = []
    touched: list[tuple[Any, str]] = []  # (worksheet, coordinate) of formulas this edit wrote (titles may change later)

    def sheet(op: dict[str, Any], key: str = "sheet"):
        name = op.get(key)
        if name is None:
            return wb.active
        if not isinstance(name, str) or name not in wb.sheetnames:
            raise ToolError("bad_args", f"{op.get('op')}: no sheet {name!r} (sheets: {', '.join(wb.sheetnames)})")
        return wb[name]

    def write_row(ws, r: int, values: list[Any]) -> None:
        for c, v in enumerate(values, 1):
            ws.cell(r, c).value = _cell_value(v)
            if isinstance(v, str) and v.startswith("="):
                touched.append((ws, ws.cell(r, c).coordinate))

    for op in ops:
        kind = op.get("op")
        if kind == "set_cells":
            ws = sheet(op)
            cells = _need(op, "cells", dict)
            for ref, v in cells.items():
                try:
                    coordinate_from_string(str(ref))
                except ValueError:
                    raise ToolError("bad_args", f"set_cells: {ref!r} is not a cell like B2") from None
                ws[str(ref).upper()].value = _cell_value(v)
                if isinstance(v, str) and v.startswith("="):
                    touched.append((ws, str(ref).upper()))
            applied.append({"op": kind, "sheet": ws.title, "cells": len(cells)})
        elif kind == "append_rows":
            ws = sheet(op)
            rows = _need(op, "rows", list)
            last = ws.max_row if any(c.value is not None for c in ws[ws.max_row]) else ws.max_row - 1
            width = max([ws.max_column] + [len(r) for r in rows if isinstance(r, list)])
            for i, row in enumerate(rows, 1):
                if not isinstance(row, list):
                    raise ToolError("bad_args", "append_rows: rows is a list of lists")
                if last >= 1:
                    _copy_row_style(ws, last, last + i, width)
                write_row(ws, last + i, row)
            applied.append({"op": kind, "sheet": ws.title, "rows": len(rows), "first_row": last + 1})
        elif kind == "insert_rows":
            ws = sheet(op)
            at = _num(op, "before", 1, max(ws.max_row, 1) + 1, "row")
            rows = op.get("rows")
            n = len(rows) if isinstance(rows, list) and rows else op.get("count", 1)
            if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= 10_000:
                raise ToolError("bad_args", "insert_rows: count is 1 to 10000")
            changed = _apply_row_shift(wb, ws, RowShift(ws.title, at, n))
            style_src = at + n if at + n <= ws.max_row else at - 1
            for i in range(n):
                if style_src >= 1:
                    _copy_row_style(ws, style_src, at + i, ws.max_column)
                if isinstance(rows, list) and i < len(rows):
                    if not isinstance(rows[i], list):
                        raise ToolError("bad_args", "insert_rows: rows is a list of lists")
                    write_row(ws, at + i, rows[i])
            applied.append({"op": kind, "sheet": ws.title, "before": at, "rows": n, "formulas_updated": changed})
        elif kind == "delete_rows":
            ws = sheet(op)
            r = _num(op, "row", 1, max(ws.max_row, 1), "row")
            n = op.get("count", 1)
            if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= ws.max_row - r + 1:
                raise ToolError("bad_args", f"delete_rows: count is 1 to {ws.max_row - r + 1}")
            changed = _apply_row_shift(wb, ws, RowShift(ws.title, r, -n))
            applied.append({"op": kind, "sheet": ws.title, "row": r, "rows": n, "formulas_updated": changed})
        elif kind == "add_sheet":
            name = _need(op, "name")
            if name in wb.sheetnames or not 0 < len(name) <= 31 or any(ch in name for ch in "[]:*?/\\"):
                raise ToolError("bad_args", f"add_sheet: {name!r} is taken or not a valid sheet name (31 chars, no []:*?/\\)")
            after = wb.sheetnames.index(sheet(op, "after").title) + 1 if op.get("after") is not None else len(wb.sheetnames)
            ws = wb.create_sheet(name, after)
            for i, row in enumerate(op.get("rows") or [], 1):
                if not isinstance(row, list):
                    raise ToolError("bad_args", "add_sheet: rows is a list of lists")
                write_row(ws, i, row)
            applied.append({"op": kind, "sheet": name})
        elif kind == "delete_sheet":
            ws = sheet(op)
            if op.get("sheet") is None:
                raise ToolError("bad_args", "delete_sheet: sheet is required")
            if len(wb.sheetnames) == 1:
                raise ToolError("bad_args", "delete_sheet: a workbook needs at least one sheet")
            wb.remove(ws)
            applied.append({"op": kind, "sheet": op["sheet"]})
        elif kind == "rename_sheet":
            ws = sheet(op)
            if op.get("sheet") is None:
                raise ToolError("bad_args", "rename_sheet: sheet is required")
            old, new = ws.title, _need(op, "name")
            if new in wb.sheetnames or not 0 < len(new) <= 31 or any(ch in new for ch in "[]:*?/\\"):
                raise ToolError("bad_args", f"rename_sheet: {new!r} is taken or not a valid sheet name")
            ws.title = new
            q_old = re.compile(r"(?<![\w.])(?:'" + re.escape(old.replace("'", "''")) + r"'|" + re.escape(old) + r")!")
            q_new = (f"'{new.replace(chr(39), chr(39) * 2)}'" if re.search(r"[^A-Za-z0-9_.]", new) else new) + "!"
            fixed = 0
            for s in wb.worksheets:
                for row in s.iter_rows():
                    for cell in row:
                        if isinstance(cell.value, str) and cell.value.startswith("="):
                            nv = q_old.sub(lambda _m: q_new, cell.value)
                            if nv != cell.value:
                                cell.value, fixed = nv, fixed + 1
            applied.append({"op": kind, "sheet": old, "name": new, "formulas_updated": fixed})
        elif kind == "replace":
            find, repl = _need(op, "find"), op.get("replace", "")
            if not isinstance(repl, str):
                raise ToolError("bad_args", "replace: replace must be text")
            flags = 0 if op.get("match_case", True) is not False else re.IGNORECASE
            pat = re.compile(re.escape(find), flags)
            n = 0
            for ws in ([sheet(op)] if op.get("sheet") is not None else wb.worksheets):
                for row in ws.iter_rows():
                    for cell in row:
                        if isinstance(cell.value, str) and not cell.value.startswith("=") and pat.search(cell.value):
                            cell.value, k = pat.subn(lambda _m: repl, cell.value)
                            n += k
            applied.append({"op": kind, "find": find, "replaced": n})
        else:
            raise ToolError("bad_args", f"unknown Excel operation {kind!r} (set_cells, append_rows, insert_rows, "
                                        "delete_rows, add_sheet, delete_sheet, rename_sheet, replace)")
    wb.save(str(out))
    report = _store_formula_results(out, wb, [(ws.title, coord) for ws, coord in touched if ws in wb.worksheets])
    info = [{"name": ws.title, "rows": ws.max_row, "cols": ws.max_column} for ws in wb.worksheets]
    return {"applied": applied, "sheets": wb.sheetnames, "sheet_info": info, **report}


# ---------------------------------------------------------------------------- Excel: stored formula results
def _store_formula_results(out: Path, wb, touched: list[tuple[str, str]]) -> dict[str, Any]:
    """Compute every formula (our evaluator, then LibreOffice for what it cannot) and store each result in the saved
    file, as Excel does, so previews and thumbnails show values. -> the formulas this edit wrote, with their values."""
    from openpyxl.utils.cell import coordinate_from_string, column_index_from_string

    from .create import _lo_recalc
    from .formulas import REASON_CYCLE, REASON_VOLATILE, ExcelError, evaluate_detailed

    sheets = []
    for ws in wb.worksheets:
        rows = [[v if isinstance(v, (str, int, float, bool)) or v is None else None for v in r]
                for r in ws.iter_rows(values_only=True)]
        sheets.append((ws.title, rows))
    if not any(isinstance(v, str) and v.startswith("=") for _, rows in sheets for r in rows for v in r):
        return {}
    values, failed = evaluate_detailed(sheets, budget_s=10.0)
    retry = {k for k, why in failed.items() if why not in (REASON_CYCLE, REASON_VOLATILE)}
    if retry:
        found = _lo_recalc(out, retry)
        values.update(found)
        for k in found:
            failed.pop(k, None)
    _write_cached(out, [ws.title for ws in wb.worksheets], values)

    def show(v: Any) -> Any:
        return v.code if isinstance(v, ExcelError) else v

    listed = []
    for name, coord in dict.fromkeys(touched):
        col, row = coordinate_from_string(coord)
        key = (name, row - 1, column_index_from_string(col) - 1)
        formula = wb[name][coord].value if name in wb.sheetnames else None
        if isinstance(formula, str) and formula.startswith("="):
            listed.append({"cell": f"{name}!{coord}", "formula": formula,
                           "value": show(values[key]) if key in values else None})
    report: dict[str, Any] = {}
    if listed:
        report["formulas"] = listed[:50]
    errors = [f"{n}!{coord}" for (n, r, c), v in values.items() if isinstance(v, ExcelError)
              for coord in [f"{_col(c)}{r + 1}"]]
    if errors:
        report["formula_errors"] = errors[:20]
    if failed:
        report["notes"] = [f"{len(failed)} formula(s) could not be computed here; Excel and Numbers compute them on open"]
    return report


def _col(c: int) -> str:
    from openpyxl.utils.cell import get_column_letter

    return get_column_letter(c + 1)


def _write_cached(out: Path, names: list[str], values: dict[tuple[str, int, int], Any]) -> None:
    """Put each computed formula result in the saved workbook's sheet XML (``<v>`` beside ``<f>``)."""
    from lxml import etree

    from .formulas import ExcelError

    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "p": "http://schemas.openxmlformats.org/package/2006/relationships"}
    m = "{%s}" % ns["m"]
    with zipfile.ZipFile(out) as z:
        book = etree.fromstring(z.read("xl/workbook.xml"))
        rels = etree.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        targets = {r.get("Id"): r.get("Target") for r in rels.findall("p:Relationship", ns)}
        by_part: dict[str, str] = {}
        for s in book.findall("m:sheets/m:sheet", ns):
            t = targets.get(s.get("{%s}id" % ns["r"]), "")
            by_part[t.lstrip("/") if t.startswith("/") else "xl/" + t] = s.get("name")
        rewritten: dict[str, bytes] = {}
        for part, name in by_part.items():
            if part not in z.namelist():
                continue
            root = etree.fromstring(z.read(part))
            dirty = False
            for c in root.iter(m + "c"):
                f = c.find(m + "f")
                if f is None or f.get("t") == "array":
                    continue
                ref = c.get("r") or ""
                mm = _COORD.match(ref)
                if not mm:
                    continue
                from openpyxl.utils.cell import column_index_from_string

                key = (name, int(mm.group(3)) - 1, column_index_from_string(mm.group(1).lstrip("$")) - 1)
                if key not in values:
                    continue
                v = values[key]
                old = c.find(m + "v")
                if old is not None:
                    c.remove(old)
                el = etree.SubElement(c, m + "v")
                if isinstance(v, ExcelError):
                    c.set("t", "e")
                    el.text = v.code
                elif isinstance(v, bool):
                    c.set("t", "b")
                    el.text = "1" if v else "0"
                elif isinstance(v, (int, float)):
                    c.attrib.pop("t", None)
                    el.text = repr(v) if isinstance(v, float) else str(v)
                else:
                    c.set("t", "str")
                    el.text = str(v)
                dirty = True
            if dirty:
                rewritten[part] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
        if not rewritten:
            return
        tmp = out.with_name(f".{out.name}.cached")
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as w:
            for info in z.infolist():
                w.writestr(info, rewritten.get(info.filename, z.read(info.filename)))
    os.replace(tmp, out)


# ---------------------------------------------------------------------------- what the original had that a save drops
_KEPT_PARTS = (("xl/charts/", "chart"), ("xl/drawings/", "drawing"), ("xl/media/", "image"), ("xl/pivotTables/", "pivot table"),
               ("xl/slicers/", "slicer"), ("xl/vbaProject.bin", "macro"))


def _lost_parts(before: Path, after: Path) -> list[str]:
    """Excel parts openpyxl cannot carry over (shapes, pivot tables, slicers...): named so the user hears about it."""
    def counts(p: Path) -> dict[str, int]:
        with zipfile.ZipFile(p) as z:
            names = z.namelist()
        return {label: sum(1 for n in names if n.startswith(prefix) and not n.endswith("/") and "_rels" not in n)
                for prefix, label in _KEPT_PARTS}

    a, b = counts(before), counts(after)
    return [f"{a[k] - b.get(k, 0)} {k}(s)" for k in a if a[k] > b.get(k, 0)]


# ---------------------------------------------------------------------------- entry point
EDITORS: dict[str, Callable[[Path, list[dict[str, Any]], Path], dict[str, Any]]] = {
    ".docx": _edit_docx, ".pptx": _edit_pptx, ".xlsx": _edit_xlsx, ".xlsm": _edit_xlsx}


def edit_office(path: str, spec: dict[str, Any], out: Path) -> dict[str, Any]:
    src = check_input(path)
    ext = src.suffix.lower()
    if ext in LEGACY:
        raise ToolError("unsupported", f"{ext} files cannot be edited in place: convert it to {LEGACY[ext]} first "
                                       f"(file_convert to={LEGACY[ext]}), then edit that copy")
    if ext not in EDITORS:
        raise ToolError("unsupported", "edit-office edits .docx, .pptx and .xlsx files")
    ops = spec.get("operations")
    if not isinstance(ops, list) or not ops or not all(isinstance(o, dict) for o in ops):
        raise ToolError("bad_args", "operations must be a non-empty list of {op: ...} objects")
    if len(ops) > MAX_OPS:
        raise ToolError("bad_args", f"at most {MAX_OPS} operations per call")
    if not zipfile.is_zipfile(src):
        raise ToolError("corrupt", f"{src.name} is not a valid {ext[1:]} file (it may be password-protected)")
    out = Path(out)
    if out.suffix.lower() != ext and not (ext == ".xlsm" and out.suffix.lower() == ".xlsx"):
        raise ToolError("bad_args", f"the output keeps the input's format: name it .{ext[1:]}")
    work = tmp_dir("office-edit")
    try:
        tmp = work / f"edited{ext}"
        try:
            result = EDITORS[ext](src, ops, tmp)
        except ToolError:
            raise
        except (KeyError, ValueError, zipfile.BadZipFile) as e:
            raise ToolError("corrupt", f"could not edit {src.name}: {e}"[:300]) from e
        notes = list(result.pop("notes", []) or [])
        if ext in (".xlsx", ".xlsm"):
            lost = _lost_parts(src, tmp)
            if lost and spec.get("allow_loss") is not True:
                raise ToolError("unsupported", "editing this workbook would drop " + ", ".join(lost) + " that this editor "
                                "cannot keep; nothing was changed. Tell the user, and only if they accept, retry with "
                                "allow_loss: true and a new output file so the original stays intact.")
            if lost:
                notes.append("Dropped from the edited copy: " + ", ".join(lost) + ".")
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(tmp), str(out))
    finally:
        shutil.rmtree(work, ignore_errors=True)
    res: dict[str, Any] = {"ok": True, "path": str(out), "mime": MIME[ext], "size": out.stat().st_size, **result}
    if notes:
        res["notes"] = notes
    return res
