"""edit-office: change an existing docx / pptx / xlsx in place and keep its formatting (office_edit.py)."""

from __future__ import annotations

import json
import zipfile

import pytest
from conftest import HAVE_LO, err, needs_lo, ok, soffice_convert

docx = pytest.importorskip("docx")
pptx = pytest.importorskip("pptx")
openpyxl = pytest.importorskip("openpyxl")


def _edit(tmp_path, src, ops, out=None, **extra):
    spec = tmp_path / "ops.json"
    spec.write_text(json.dumps({"operations": ops, **extra}))
    return ok("edit-office", src, "--spec", spec, "--out", out or src)


# ---------------------------------------------------------------------------- Word
def _word(tmp_path):
    from docx.shared import Pt, RGBColor

    d = docx.Document()
    d.add_heading("Quarterly report", level=1)
    p = d.add_paragraph()
    r = p.add_run("Revenue grew in ")
    r.bold = True
    r.font.size = Pt(14)
    r2 = p.add_run("Q3 2025")
    r2.font.color.rgb = RGBColor(0xC0, 0x00, 0x00)
    d.add_paragraph("Second paragraph stays.")
    t = d.add_table(rows=2, cols=2)
    t.cell(0, 0).text, t.cell(0, 1).text = "Item", "Cost"
    t.cell(1, 0).text, t.cell(1, 1).text = "Rent", "1000"
    t.cell(1, 1).paragraphs[0].runs[0].italic = True
    d.sections[0].footer.paragraphs[0].text = "Draft Q3 2025"
    src = tmp_path / "report.docx"
    d.save(src)
    return src


def test_docx_replace_keeps_run_formatting_everywhere(tmp_path):
    src = _word(tmp_path)
    res = _edit(tmp_path, src, [{"op": "replace", "find": "Q3 2025", "replace": "Q4 2025"},
                                {"op": "replace", "find": "grew in Q4", "replace": "rose in Q4"}])
    assert res["applied"][0]["replaced"] == 2 and res["applied"][1]["replaced"] == 1
    d = docx.Document(src)
    p = d.paragraphs[1]
    assert p.text == "Revenue rose in Q4 2025"
    assert p.runs[0].bold and p.runs[0].font.size.pt == 14       # the run where the cross-run match started
    assert any(r.font.color.rgb is not None for r in p.runs)      # the coloured run is still coloured
    assert d.sections[0].footer.paragraphs[0].text == "Draft Q4 2025"
    assert res["outline"] == ["Quarterly report"] and res["tables"] == 1


def test_docx_paragraphs_and_table_rows(tmp_path):
    src = _word(tmp_path)
    out = tmp_path / "v2.docx"
    res = _edit(tmp_path, src, [
        {"op": "insert_paragraph", "after": 2, "text": "Inserted after the revenue line."},
        {"op": "insert_paragraph", "anchor": "Second paragraph", "position": "before", "text": "Before the second."},
        {"op": "delete_paragraph", "containing": "stays"},
        {"op": "append_paragraph", "text": "The end.", "style": "Heading 2"},
        {"op": "set_cell", "table": 1, "row": 2, "col": 2, "text": "1200"},
        {"op": "add_table_row", "table": 1, "values": ["Power", "150"]},
        {"op": "delete_table_row", "table": 1, "row": 1},
    ], out=out)
    assert [a["op"] for a in res["applied"]][:3] == ["insert_paragraph", "insert_paragraph", "delete_paragraph"]
    d = docx.Document(out)
    texts = [p.text for p in d.paragraphs]
    assert texts[2] == "Inserted after the revenue line." and "Before the second." in texts
    assert "Second paragraph stays." not in texts and texts[-1] == "The end." and d.paragraphs[-1].style.name == "Heading 2"
    t = d.tables[0]
    assert [[c.text for c in r.cells] for r in t.rows] == [["Rent", "1200"], ["Power", "150"]]
    assert t.cell(0, 1).paragraphs[0].runs[0].italic          # the cell kept its formatting
    assert t.cell(1, 1).paragraphs[0].runs[0].italic          # the new row copied it
    assert docx.Document(src).paragraphs[2].text == "Second paragraph stays."   # original untouched


def test_docx_bad_operation_changes_nothing(tmp_path):
    src = _word(tmp_path)
    before = src.read_bytes()
    spec = tmp_path / "ops.json"
    spec.write_text(json.dumps({"operations": [{"op": "replace", "find": "Q3", "replace": "Q4"},
                                               {"op": "set_cell", "table": 4, "row": 1, "col": 1, "text": "x"}]}))
    e = err("edit-office", src, "--spec", spec, "--out", src)
    assert e["error"]["code"] == "bad_args" and "table 4 does not exist" in e["error"]["message"]
    assert src.read_bytes() == before


# ---------------------------------------------------------------------------- PowerPoint
def _deck(tmp_path):
    prs = pptx.Presentation()
    for title, bullet in (("Intro", "Hello Acme"), ("Plan", "Ship in Q3"), ("Thanks", "Questions?")):
        s = prs.slides.add_slide(prs.slide_layouts[1])
        s.shapes.title.text = title
        s.placeholders[1].text_frame.text = bullet
        s.placeholders[1].text_frame.paragraphs[0].runs[0].font.bold = True
    src = tmp_path / "deck.pptx"
    prs.save(src)
    return src


def test_pptx_replace_add_move_delete_duplicate(tmp_path):
    src = _deck(tmp_path)
    res = _edit(tmp_path, src, [
        {"op": "replace", "find": "Acme", "replace": "Globex"},
        {"op": "add_slide", "title": "Budget", "bullets": ["Rent", "Staff"], "after": 2, "notes": "Keep it short"},
        {"op": "duplicate_slide", "slide": 1},
        {"op": "delete_slide", "slide": 5},
        {"op": "move_slide", "slide": 4, "to": 1},
        {"op": "set_notes", "slide": 1, "text": "Opening"},
    ])
    assert res["applied"][0]["replaced"] == 1
    assert res["slides"] == 4 and res["slide_titles"] == ["Budget", "Intro", "Intro", "Plan"]
    prs = pptx.Presentation(src)
    first = prs.slides[0]
    assert [p.text for p in first.placeholders[1].text_frame.paragraphs] == ["Rent", "Staff"]
    assert first.notes_slide.notes_text_frame.text == "Opening"
    body = prs.slides[1].placeholders[1].text_frame.paragraphs[0]
    assert body.text == "Hello Globex" and body.runs[0].font.bold  # formatting kept
    assert prs.slides[2].shapes.title.text == "Intro"              # the duplicate
    with zipfile.ZipFile(src) as z:                                # every part name once (a deck with two opens nowhere)
        names = z.namelist()
    assert len(names) == len(set(names))
    assert sorted(n for n in names if n.startswith("ppt/slides/slide")) == [f"ppt/slides/slide{i}.xml" for i in range(1, 5)]


def test_pptx_errors(tmp_path):
    src = _deck(tmp_path)
    spec = tmp_path / "ops.json"
    spec.write_text(json.dumps({"operations": [{"op": "delete_slide", "slide": 9}]}))
    assert "slide 9 does not exist" in err("edit-office", src, "--spec", spec, "--out", src)["error"]["message"]
    spec.write_text(json.dumps({"operations": [{"op": "add_slide", "layout": "Nope"}]}))
    assert "no layout named" in err("edit-office", src, "--spec", spec, "--out", src)["error"]["message"]


# ---------------------------------------------------------------------------- Excel
def _book(tmp_path):
    from openpyxl.styles import Font, PatternFill

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Data"
    ws.append(["Item", "Cost"])
    for row in (["Rent", 1000], ["Power", 150], ["Water", 50]):
        ws.append(row)
    ws.append(["Total", "=SUM(B2:B4)"])
    ws["A1"].font = Font(bold=True)
    for r in range(2, 5):
        ws.cell(r, 2).fill = PatternFill("solid", fgColor="FFFF00")
        ws.cell(r, 2).number_format = "#,##0.00"
    ws.merge_cells("D2:E3")
    ws.freeze_panes = "A2"
    ws.row_dimensions[3].height = 30
    s2 = wb.create_sheet("Summary")
    s2["A1"], s2["B1"] = "Grand total", "=Data!B5*2"
    s2["A2"], s2["B2"] = "Power", "='Data'!B3"
    src = tmp_path / "book.xlsx"
    wb.save(src)
    return src


def _cached(path, sheet, cell):
    return openpyxl.load_workbook(path, data_only=True)[sheet][cell].value


def test_xlsx_insert_delete_rows_shift_every_reference(tmp_path):
    src = _book(tmp_path)
    res = _edit(tmp_path, src, [
        {"op": "insert_rows", "sheet": "Data", "before": 3, "rows": [["Gas", 80]]},
        {"op": "delete_rows", "sheet": "Data", "row": 5},       # Water (now row 5)
        {"op": "append_rows", "sheet": "Data", "rows": [["Note", "checked"]]},
    ])
    assert res["applied"][0]["formulas_updated"] >= 2
    wb = openpyxl.load_workbook(src)
    ws = wb["Data"]
    assert [ws.cell(r, 1).value for r in range(1, 7)] == ["Item", "Rent", "Gas", "Power", "Total", "Note"]
    assert ws["B5"].value == "=SUM(B2:B4)"                       # grew with the insert, shrank with the delete
    assert wb["Summary"]["B1"].value == "=Data!B5*2" and wb["Summary"]["B2"].value == "='Data'!B4"
    assert ws["B3"].fill.fgColor.rgb.endswith("FFFF00") and ws["B3"].number_format == "#,##0.00"  # new row styled
    assert "D2:E4" in [str(r) for r in ws.merged_cells.ranges]   # merge spanning the insert grew
    assert ws.row_dimensions[4].height == 30                      # Power's height moved with it
    assert ws.freeze_panes == "A2"
    # results are stored, so previews show them
    assert _cached(src, "Data", "B5") == 1230 and _cached(src, "Summary", "B1") == 2460 and _cached(src, "Summary", "B2") == 150


def test_xlsx_delete_referenced_row_gives_ref_error(tmp_path):
    src = _book(tmp_path)
    res = _edit(tmp_path, src, [{"op": "delete_rows", "sheet": "Data", "row": 3}])
    wb = openpyxl.load_workbook(src)
    assert wb["Summary"]["B2"].value == "='Data'!#REF!"
    assert wb["Data"]["B4"].value == "=SUM(B2:B3)"
    if HAVE_LO:     # the #REF! is reported from LibreOffice's recalculation; without it nothing is recalculated
        assert "Summary!B2" in res.get("formula_errors", [])


def test_xlsx_cells_sheets_and_replace(tmp_path):
    src = _book(tmp_path)
    out = tmp_path / "v2.xlsx"
    res = _edit(tmp_path, src, [
        {"op": "set_cells", "sheet": "Data", "cells": {"B2": 1100, "C5": "=B5/4"}},
        {"op": "rename_sheet", "sheet": "Data", "name": "Costs 2025"},
        {"op": "add_sheet", "name": "Notes", "rows": [["Owner", "Dana"]], "after": "Costs 2025"},
        {"op": "replace", "find": "Rent", "replace": "Office rent"},
        {"op": "delete_sheet", "sheet": "Notes"},
    ], out=out)
    assert res["sheets"] == ["Costs 2025", "Summary"]
    assert res["formulas"] == [{"cell": "Costs 2025!C5", "formula": "=B5/4", "value": 325}]
    wb = openpyxl.load_workbook(out)
    assert wb["Summary"]["B1"].value == "='Costs 2025'!B5*2" and wb["Summary"]["B2"].value == "='Costs 2025'!B3"
    assert wb["Costs 2025"]["A2"].value == "Office rent" and wb["Costs 2025"]["B2"].fill.fgColor.rgb.endswith("FFFF00")
    assert _cached(out, "Costs 2025", "B5") == 1300 and _cached(out, "Costs 2025", "C5") == 325
    assert _cached(out, "Summary", "B1") == 2600


def test_xlsx_refuses_to_drop_what_it_cannot_keep(tmp_path):
    src = _book(tmp_path)
    # a pivot-table part openpyxl does not carry over
    with zipfile.ZipFile(src, "a") as z:
        z.writestr("xl/pivotTables/pivotTable1.xml", "<pivotTableDefinition/>")
    before = src.read_bytes()
    spec = tmp_path / "ops.json"
    spec.write_text(json.dumps({"operations": [{"op": "set_cells", "cells": {"B2": 1}}]}))
    e = err("edit-office", src, "--spec", spec, "--out", src)
    assert e["error"]["code"] == "unsupported" and "pivot table" in e["error"]["message"]
    assert src.read_bytes() == before
    out = tmp_path / "copy.xlsx"
    res = _edit(tmp_path, src, [{"op": "set_cells", "cells": {"B2": 1}}], out=out, allow_loss=True)
    assert any("pivot table" in n for n in res["notes"])


def test_legacy_and_unknown_formats(tmp_path):
    old = tmp_path / "old.doc"
    old.write_bytes(b"\xd0\xcf\x11\xe0" + b"\0" * 100)
    spec = tmp_path / "ops.json"
    spec.write_text(json.dumps({"operations": [{"op": "replace", "find": "a", "replace": "b"}]}))
    e = err("edit-office", old, "--spec", spec, "--out", tmp_path / "x.doc")
    assert e["error"]["code"] == "unsupported" and "convert it to docx" in e["error"]["message"]
    src = _word(tmp_path)
    assert err("edit-office", src, "--spec", spec, "--out", tmp_path / "x.pdf")["error"]["code"] == "bad_args"


@needs_lo
def test_edited_files_open_in_libreoffice(tmp_path):
    """The structural edits (new rows, duplicated and deleted slides, shifted rows) leave packages an office app opens."""
    files = []
    for make, ops in ((_word, [{"op": "add_table_row", "table": 1, "values": ["Power", "150"]},
                               {"op": "insert_paragraph", "after": 1, "text": "New"}]),
                      (_deck, [{"op": "duplicate_slide", "slide": 2}, {"op": "delete_slide", "slide": 1},
                               {"op": "add_slide", "title": "New", "bullets": ["a"]}]),
                      (_book, [{"op": "insert_rows", "sheet": "Data", "before": 3, "rows": [["Gas", 80]]}])):
        d = tmp_path / make.__name__
        d.mkdir()
        src = make(d)
        _edit(d, src, ops)
        files.append(src)
    for f in files:
        assert soffice_convert(f, "pdf", tmp_path / "pdf").stat().st_size > 1000
