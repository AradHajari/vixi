"""file_convert keeps what the source holds: xlsx formulas become values (QA-105), pdf -> docx gives real paragraphs (QA-106)."""

from __future__ import annotations

import csv
import zipfile

from conftest import needs_lo, ok


def _formula_sheet(path):
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["Month", "Region", "Units", "Price", "Revenue"])
    for i, m in enumerate(["Jan", "Feb", "Mar"], start=2):
        ws.append([m, "North", 100 + i, 9.5, f"=C{i}*D{i}"])
    ws.append(["Total", None, "=SUM(C2:C4)", None, "=SUM(E2:E4)"])
    wb.save(path)  # openpyxl writes no cached results


@needs_lo
def test_xlsx_to_csv_recalculates_formulas_and_keeps_integers(tmp_path):
    src = tmp_path / "q1.xlsx"
    _formula_sheet(src)
    out = tmp_path / "q1.csv"
    ok("convert", src, "--to", "csv", "--out", out)
    rows = list(csv.reader(out.open()))
    assert rows[0] == ["Month", "Region", "Units", "Price", "Revenue"]
    assert rows[1] == ["Jan", "North", "102", "9.5", "969.0"]
    assert rows[4][2] == "309"  # integer stays an integer, SUM computed
    assert rows[1][4] == "969.0" and rows[4][4] == "2935.5"


def _text_pdf(path):
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page()
    y = 72
    for line in ["Vendor Contract", "This agreement is made between the parties named below.", "It continues on this line."]:
        page.insert_text((72, y), line, fontsize=12)
        y += 20 if line != "Vendor Contract" else 40
    doc.save(path)


def test_pdf_to_docx_has_editable_paragraphs(tmp_path):
    import docx

    src = tmp_path / "c.pdf"
    _text_pdf(src)
    out = tmp_path / "c.docx"
    ok("convert", src, "--to", "docx", "--out", out)
    paras = [p.text for p in docx.Document(str(out)).paragraphs if p.text.strip()]
    assert "Vendor Contract" in paras[0]
    assert any("agreement is made between" in p for p in paras)
    assert b"txbxContent" not in zipfile.ZipFile(out).read("word/document.xml")


def test_xlsx_to_csv_stray_formula_not_header(tmp_path):
    import openpyxl
    from hermes_files.convert import _read_table  # noqa: F401
    import pandas as pd
    from hermes_files.convert import _with_header

    df = pd.DataFrame([["=SUM(A2:A3)", None, None], [1, "x", None], [2, "y", 5]])
    out = _with_header(df)
    assert list(out.columns) == ["A", "B", "C"] and len(out) == 3
    hdr = pd.DataFrame([["name", "qty", None], ["a", 1, None], [None, None, "=1+1"]])
    out = _with_header(hdr)
    assert list(out.columns) == ["name", "qty", "C"] and len(out) == 2
