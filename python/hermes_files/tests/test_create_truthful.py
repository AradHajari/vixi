"""document_create / spreadsheet_create make what was asked and report what a viewer will see (QA BUG-BFM-4/6)."""

from __future__ import annotations

import json
import re
import zipfile

import pytest
from conftest import HAVE_LO, err, needs_lo, needs_pandoc, ok

G2_SLIDES = ("# Mercury\n\n- Closest planet to the Sun\n\n---\n\n# Venus\n\n- Hottest planet\n\n---\n\n"
             "# Earth\n\n- The only known planet with life\n")
PLANETS = [["Planet", "Distance from Sun (million km)"], ["Mercury", 57.9], ["Venus", 108.2], ["Earth", 149.6],
           ["Total", "=SUM(B2:B4)"]]


def _doc(tmp_path, fmt, markdown, title=None):
    spec = tmp_path / "doc.json"
    spec.write_text(json.dumps({"title": title, "markdown": markdown}))
    out = tmp_path / f"out.{fmt}"
    return ok("create-document", "--format", fmt, "--spec", spec, "--out", out), out


def _sheet(tmp_path, sheets, fmt="xlsx"):
    spec = tmp_path / "sheet.json"
    spec.write_text(json.dumps({"sheets": sheets}))
    out = tmp_path / f"out.{fmt}"
    return ok("create-spreadsheet", "--spec", spec, "--out", out, "--format", fmt), out


# ---------------------------------------------------------------- documents

def test_pptx_title_does_not_add_slide(tmp_path):
    from pptx import Presentation

    d, out = _doc(tmp_path, "pptx", G2_SLIDES, title="Inner Planets")
    assert d["slides"] == 3
    assert d["slide_titles"] == ["Mercury", "Venus", "Earth"]
    prs = Presentation(str(out))
    assert len(prs.slides) == 3
    assert prs.core_properties.title == "Inner Planets"


def test_pptx_cover_is_opt_in_and_never_with_h1(tmp_path):
    from pptx import Presentation

    # default: no automatic cover, exactly the slides written
    d, _ = _doc(tmp_path, "pptx", "- one\n- two\n", title="Inner Planets")
    assert d["slides"] == 1

    # title_slide true adds the cover for no-H1 markdown
    (tmp_path / "c").mkdir()
    spec = tmp_path / "c" / "doc.json"
    spec.write_text(json.dumps({"title": "Inner Planets", "markdown": "- one\n- two\n", "title_slide": True}))
    out = tmp_path / "c" / "out.pptx"
    d = ok("create-document", "--format", "pptx", "--spec", spec, "--out", out)
    assert d["slides"] == 2 and d["slide_titles"][0] == "Inner Planets"

    # an explicit H1 cover section is written as asked, not duplicated by the title
    (tmp_path / "b").mkdir()
    d, out = _doc(tmp_path / "b", "pptx", "# Inner Planets\n\n---\n\n" + G2_SLIDES, title="Inner Planets")
    assert d["slides"] == 4 and d["slide_titles"] == ["Inner Planets", "Mercury", "Venus", "Earth"]
    assert len(Presentation(str(out)).slides) == 4


def test_heading_inside_code_is_not_h1(tmp_path):
    d, out = _doc(tmp_path, "md", "```sh\n# install\nmake\n```\n", title="Setup")
    assert out.read_text().startswith("# Setup\n")
    assert d["outline"] == ["Setup"]


def test_html_outline_and_empty_deck(tmp_path):
    d, _ = _doc(tmp_path, "html", "# Intro\n\ntext\n\n## Detail\n\n# End\n", title="Report")
    assert d["outline"] == ["Intro", "Detail", "End"]
    (tmp_path / "e").mkdir()
    d, _ = _doc(tmp_path / "e", "pptx", "")
    assert d["slides"] == 1


@needs_pandoc
def test_docx_title_once(tmp_path):
    import docx

    d, out = _doc(tmp_path, "docx", "# Inner Planets\n\nMercury, Venus and Earth.\n", title="Inner Planets")
    doc = docx.Document(str(out))
    assert sum(p.text.count("Inner Planets") for p in doc.paragraphs) == 1
    assert doc.core_properties.title == "Inner Planets"
    assert d["outline"] == ["Inner Planets"]


def _epub_headings(out):
    """-> (names of the content pages, every h1 text in them, the dc:title metadata) of an EPUB."""
    with zipfile.ZipFile(out) as z:
        names = z.namelist()
        pages = [n for n in names if n.endswith(".xhtml") and not n.endswith("nav.xhtml")]
        h1s = [re.sub(r"<[^>]+>", "", h) for n in pages
               for h in re.findall(r"<h1[^>]*>.*?</h1>", z.read(n).decode(), re.S)]
        opf = next(z.read(n).decode() for n in names if n.endswith("content.opf"))
    return pages, h1s, re.findall(r"<dc:title[^>]*>([^<]*)</dc:title>", opf)


@needs_pandoc
def test_epub_title_once(tmp_path):
    """The title shows once: no generated title page repeating the chapter heading (QA F4 / 3.3c)."""
    d, out = _doc(tmp_path, "epub", "# Planets Report\n\nIntro.\n\n## Mercury\n\nHot.\n", title="Planets Report")
    pages, h1s, meta = _epub_headings(out)
    assert not any(n.endswith("title_page.xhtml") for n in pages)
    assert h1s == ["Planets Report"]
    assert meta == ["Planets Report"]  # EPUB still carries the title as metadata
    assert d["outline"] == ["Planets Report", "Mercury"]


@needs_pandoc
def test_epub_title_without_heading_shown_once(tmp_path):
    d, out = _doc(tmp_path, "epub", "Intro text.\n\n## Mercury\n\nHot.\n", title="Planets Report")
    pages, h1s, meta = _epub_headings(out)
    assert not any(n.endswith("title_page.xhtml") for n in pages)
    assert h1s == ["Planets Report"] and meta == ["Planets Report"]
    assert d["outline"] == ["Planets Report", "Mercury"]


# ---------------------------------------------------------------- spreadsheets

def test_xlsx_formula_values_cached(tmp_path):
    import openpyxl

    d, out = _sheet(tmp_path, [{"name": "Planets", "rows": PLANETS}])
    assert openpyxl.load_workbook(out, data_only=True)["Planets"]["B5"].value == 315.7
    assert openpyxl.load_workbook(out)["Planets"]["B5"].value == "=SUM(B2:B4)"
    assert d["formulas"][0] == {"cell": "Planets!B5", "formula": "=SUM(B2:B4)", "value": 315.7}
    assert d["formulas_total"] == 1
    assert d["sheet_info"] == [{"name": "Planets", "rows": 5, "cols": 2, "charts": 0}]
    assert "notes" not in d


def test_xlsx_formula_errors_listed(tmp_path):
    """A formula that evaluates to an Excel error is reported under `formula_errors` (QA F4 / 3.4b)."""
    rows = PLANETS + [["x", "=1/0"], ["y", "=Missing!A1"]]
    for fmt in ("xlsx", "csv"):
        (tmp_path / fmt).mkdir()
        d, _ = _sheet(tmp_path / fmt, [{"name": "Planets", "rows": rows}], fmt=fmt)
        assert d["formula_errors"] == [
            {"sheet": "Planets", "cell": "B6", "formula": "=1/0", "error": "#DIV/0!"},
            {"sheet": "Planets", "cell": "B7", "formula": "=Missing!A1", "error": "#REF!"}]
        assert any("Planets!B6" in n and "#DIV/0!" in n for n in d["notes"])
        assert d["formulas_total"] == 3


def test_xlsx_formula_errors_absent_when_clean(tmp_path):
    d, _ = _sheet(tmp_path, [{"name": "Planets", "rows": PLANETS}])
    assert "formula_errors" not in d


def test_xlsx_formula_errors_capped(tmp_path):
    rows = [["n"]] + [["=1/0"] for _ in range(30)]
    d, _ = _sheet(tmp_path, [{"name": "S", "rows": rows}])
    assert [e["cell"] for e in d["formula_errors"]] == [f"A{n}" for n in range(2, 22)]
    assert d["formulas_total"] == 30


@pytest.mark.parametrize("formula,want", [
    ("=0.1+0.2", 0.3),
    ("=AVERAGE(B2:B4)", 105.233333333333),
    ("=ROUND(B5/3,1)", 105.2),
    ('=IF(B2>100,"far","near")', "near"),
    ('=VLOOKUP("Venus",A2:B4,2,FALSE)', 108.2),
    ("=Other!A1*2", 10),
    ("='Q1/Q2'!A1+1", 8),
    ("=1/0", "#DIV/0!"),
    ('=A1+"x"', "#VALUE!"),
    ("=Missing!A1", "#REF!"),
    ("=COUNTIF(B2:B4,\">100\")", 2),
    ('=ROUND(SUM(Planets!B2:B4)/3,1)&" km"', "105.2 km"),
    ("=B2>B3", False),
    ('=RIGHT("abc",5)', "abc"),
    ('=RIGHT("abc",2)', "bc"),
    ("=2^10", 1024),
    ("=2^100000", "#NUM!"),
    ("=10^400", "#NUM!"),
    ("=12345678901234567890", 1.23456789012346e19),
    ("=1234567890123456", 1234567890123460),
    ("=2^60*2^60", 1.32922799578492e36),
])
def test_xlsx_formula_semantics(tmp_path, formula, want):
    import openpyxl

    rows = PLANETS + [["x", formula]]
    d, out = _sheet(tmp_path, [{"name": "Planets", "rows": rows}, {"name": "Other", "rows": [[5]], "header": False},
                               {"name": "Q1/Q2", "rows": [[7]], "header": False}])
    got = {f["cell"]: f["value"] for f in d["formulas"]}
    assert got["Planets!B6"] == want
    if isinstance(want, str) and want.startswith("#"):
        assert any("Planets!B6" in n and want in n for n in d["notes"])
    if not (isinstance(want, str) and want.startswith("#")):
        assert openpyxl.load_workbook(out, data_only=True)["Planets"]["B6"].value == want


def test_xlsx_cycle_and_volatile_left_uncomputed(tmp_path):
    import openpyxl

    d, out = _sheet(tmp_path, [{"name": "S", "header": False, "rows": [["=B1", "=A1"], ["=TODAY()", "=A2+1"]]}])
    got = {f["cell"]: f["value"] for f in d["formulas"]}
    assert got == {"S!A2": None, "S!B2": None, "S!A1": None, "S!B1": None}
    notes = " | ".join(d["notes"])
    assert "S!A1 (=B1) is part of a circular reference" in notes
    assert "S!A2 (=TODAY()) changes over time" in notes
    assert openpyxl.load_workbook(out, data_only=True)["S"]["A2"].value in (None, "")


@pytest.mark.skipif(HAVE_LO, reason="LibreOffice fills this cell (see the needs_lo test)")
def test_xlsx_unknown_function_noted(tmp_path):
    d, _ = _sheet(tmp_path, [{"name": "S", "header": False, "rows": [[1, "=XIRR(A1:A2,A1:A2)"]]}])
    assert "S!B1 (=XIRR(A1:A2,A1:A2)) could not be computed here" in " | ".join(d["notes"])


@pytest.mark.skipif(HAVE_LO, reason="LibreOffice computes these cells")
def test_dates_and_amounts_in_text_are_not_value_errors(tmp_path):
    """JSON has no dates: '2024-01-15' or '$1,200' in a cell are numbers to Excel, so never report #VALUE! for them."""
    rows = [["2024-01-01", "2024-01-15", "=B1-A1"], ["10:30", "$1,200", "=A2+B2"], ["15 Jan 2024", "1,200", "=A3*B3"],
            ["n/a", "12 apples", "=A4*2"], ["=B4+1", None, None]]
    d, _ = _sheet(tmp_path, [{"name": "S", "header": False, "rows": rows}])
    got = {f["cell"]: f["value"] for f in d["formulas"]}
    assert got["S!C1"] is None and got["S!C2"] is None and got["S!C3"] is None
    assert got["S!C4"] == "#VALUE!" and got["S!A5"] == "#VALUE!"
    notes = " | ".join(d["notes"])
    assert "S!C1 (=B1-A1)" in notes and "could not be computed here" in notes
    assert "S!C1 =B1-A1 gives #VALUE!" not in notes


def test_csv_keeps_cells_as_given(tmp_path):
    """CSV has no 32,767-character or 16,384-column limit and formula text may hold any character."""
    long = "x" * 40000
    rows = [[long] + list(range(16400)), ['="a\u0001"&"b"']]
    d, out = _sheet(tmp_path, [{"name": "S", "header": False, "rows": rows}], fmt="csv")
    first, second = out.read_text().split("\n")[:2]
    assert first.startswith(long + ",0,") and first.endswith(",16399")
    assert second == "a\u0001b"
    assert d["sheet_info"][0]["cols"] == 16401


def test_csv_writes_values(tmp_path):
    rows = [["Item", "Cost"], ["Rent", 1200], ["Food", 400.5], ["Total", "=SUM(B2:B3)"], ["Odd", "=XIRR(B2:B3,B2:B3)"]]
    d, out = _sheet(tmp_path, [{"name": "Budget", "rows": rows}], fmt="csv")
    lines = out.read_text().splitlines()
    assert lines[3] == "Total,1600.5"
    assert lines[4] == "Odd,\"=XIRR(B2:B3,B2:B3)\""
    assert d["formulas"][0]["value"] is None and d["formulas"][1] == {"cell": "Budget!B4", "formula": "=SUM(B2:B3)",
                                                                      "value": 1600.5}
    assert "1 formula could not be computed and is saved as text" in d["notes"]


def test_xlsx_chart_and_styles_survive_rewrite(tmp_path):
    import openpyxl

    rows = PLANETS
    d, out = _sheet(tmp_path, [{"name": "Planets", "rows": rows, "freeze": "A2", "number_formats": {"B": "0.0"},
                                "col_widths": {"A": 18},
                                "charts": [{"type": "bar", "title": "Distance", "data": "B2:B4", "categories": "A2:A4",
                                            "anchor": "D2"}]}])
    ws = openpyxl.load_workbook(out)["Planets"]
    assert ws["A1"].font.bold and ws.freeze_panes == "A2" and ws["B3"].number_format == "0.0"
    assert ws.column_dimensions["A"].width >= 18 and len(ws._charts) == 1
    assert d["sheet_info"][0]["charts"] == 1


@needs_lo
def test_xlsx_libreoffice_fills_unknown_function(tmp_path):
    import openpyxl

    rows = [["Flow", "Date"], [-1000, 45000], [1100, 45365], ["=XIRR(A2:A3,B2:B3)", "=A4*100"]]
    d, out = _sheet(tmp_path, [{"name": "S", "rows": rows}])
    ws = openpyxl.load_workbook(out, data_only=True)["S"]
    assert ws["A4"].value == pytest.approx(0.1, abs=0.01)
    assert ws["B4"].value == pytest.approx(10, abs=1)
    assert not any("could not be computed" in n for n in d.get("notes", []))


def test_xlsx_control_characters_stay_valid_xml(tmp_path):
    """Text from PDFs carries \\x0c/\\x0b; formula results must be escaped like plain strings, not written raw."""
    import openpyxl

    rows = [["x\u0003"], ['=A1&"y"'], ["page\x0cbreak"], ['=A3&"_x0041_"']]
    d, out = _sheet(tmp_path, [{"name": "S\x0b1", "header": False, "rows": rows}])
    assert d["sheets"] == ["S1"]
    wb = openpyxl.load_workbook(out, data_only=True)  # raised ParseError (not well-formed) before
    ws = wb["S1"]
    # openpyxl shows Excel's _xHHHH_ escapes as written; Excel and Numbers decode them.
    assert ws["A1"].value == "x_x0003_" and ws["A2"].value == "x_x0003_y"
    assert ws["A4"].value == "page_x000C_break_x005F_x0041_"
    assert d["formulas"][0]["value"] == "page\x0cbreak_x0041_"
    with zipfile.ZipFile(out) as z:
        assert not any(re.search(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]", z.read(n)) for n in z.namelist())


def test_formula_with_control_characters_rejected(tmp_path):
    spec = tmp_path / "sheet.json"
    spec.write_text(json.dumps({"sheets": [{"name": "S", "rows": [['="a\u0001"']]}]}))
    e = err("create-spreadsheet", "--spec", spec, "--out", tmp_path / "o.xlsx", "--format", "xlsx")
    assert e["error"]["code"] == "bad_args" and "control characters" in e["error"]["message"]


def test_info_counts_sheets(tmp_path):
    _, out = _sheet(tmp_path, [{"name": "A", "rows": [[1]]}, {"name": "B", "rows": [[2]]}, {"name": "C", "rows": []}])
    assert ok("info", out)["pages"] == 3


def test_ods_sheet_count_streams_split_tags(tmp_path):
    from hermes_files.ops import _sheet_count

    body = b"<office:spreadsheet>" + b"".join(
        b"<table:table table:name='T%d'><table:table-row/></table:table>" % i + b" " * (1 << 19) for i in range(5))
    p = tmp_path / "x.ods"
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("content.xml", body + b"</office:spreadsheet>")
    assert _sheet_count(p, "ods") == 5


@needs_lo
def test_ods_reports_libreoffice_values(tmp_path):
    rows = [["Flow", "Date"], [-1000, 45000], [1100, 45365], ["=XIRR(A2:A3,B2:B3)", "=SUM(A2:A3)"]]
    d, out = _sheet(tmp_path, [{"name": "S", "rows": rows}], fmt="ods")
    got = {f["cell"]: f["value"] for f in d["formulas"]}
    assert got["S!A4"] == pytest.approx(0.1, abs=0.01) and got["S!B4"] == 100
    assert not any("could not be computed" in n for n in d.get("notes", []))
    assert ok("info", out)["pages"] == 1


# ------------------------------------------------ empty-string cells are blank (verifier regression)

BLANKS = [["Item", "Qty", "Price", "Total"], ["A", 2, "", "=B2*C2"], ["B", "", 5, "=B3*C3"],
          ["Sum", "", "", "=SUM(D2:D3)"], ["N", "=COUNTA(B2:C3)", "=C2", ""]]


def test_empty_string_cell_is_blank_in_xlsx(tmp_path):
    import openpyxl

    d, out = _sheet(tmp_path, [{"name": "S", "rows": BLANKS}])
    got = {f["cell"]: f["value"] for f in d["formulas"]}
    assert got["S!D2"] == 0 and got["S!D3"] == 0 and got["S!D4"] == 0
    assert got["S!B5"] == 2 and got["S!C5"] == 0
    assert not any("#VALUE!" in n for n in d.get("notes", []))
    ws = openpyxl.load_workbook(out, data_only=True)["S"]
    assert ws["D2"].value == 0 and ws["D4"].value == 0 and ws["C2"].value is None
    assert "#VALUE!" not in zipfile.ZipFile(out).read("xl/worksheets/sheet1.xml").decode()


def test_empty_string_cell_is_blank_in_csv(tmp_path):
    d, out = _sheet(tmp_path, [{"name": "S", "rows": BLANKS}], fmt="csv")
    text = out.read_text()
    assert "#VALUE!" not in text
    assert text.splitlines()[1] == "A,2,,0"


def test_sumif_matches_numbers_stored_as_text(tmp_path):
    rows = [["k", "v"], ["150", 10], [150, 5], ["abc", 7], ["=SUMIF(A2:A4,\"150\",B2:B4)", "=COUNTIF(A2:A4,150)"]]
    d, _ = _sheet(tmp_path, [{"name": "S", "rows": rows}])
    got = {f["cell"]: f["value"] for f in d["formulas"]}
    assert got["S!A5"] == 15 and got["S!B5"] == 2
