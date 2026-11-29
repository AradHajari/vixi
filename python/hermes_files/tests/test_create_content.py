"""QA repro: decks have exactly the requested slides, a docx never shows its title twice, xlsx formulas carry cached values."""

import shutil
import zipfile

import pytest

from hermes_files.create import create_document, create_spreadsheet

SECTIONS = "## Alpha\n- a\n\n---\n\n## Beta\n- b\n\n---\n\n## Gamma\n- c\n"


def _titles(path):
    from pptx import Presentation

    return [s.shapes.title.text for s in Presentation(str(path)).slides]


def test_three_slide_deck_has_exactly_three_slides(tmp_path):
    res = create_document("pptx", {"title": "Quarterly Review", "markdown": SECTIONS}, tmp_path / "d.pptx")
    assert res["slides"] == 3 and res["slide_titles"] == ["Alpha", "Beta", "Gamma"]
    assert _titles(tmp_path / "d.pptx") == ["Alpha", "Beta", "Gamma"]


def test_title_slide_is_opt_in(tmp_path):
    res = create_document("pptx", {"title": "Quarterly Review", "markdown": SECTIONS, "title_slide": True}, tmp_path / "d.pptx")
    assert res["slides"] == 4 and res["slide_titles"][0] == "Quarterly Review"
    # a Markdown '# ' heading already is the title: no second cover
    res = create_document("pptx", {"title": "T", "markdown": "# T\n\n---\n\n# Two\n- x\n", "title_slide": True}, tmp_path / "e.pptx")
    assert res["slide_titles"] == ["T", "Two"]


@pytest.mark.skipif(not shutil.which("pandoc"), reason="pandoc missing")
@pytest.mark.parametrize("md", ["# Report\n\nBody\n", "Body only\n"])
def test_docx_title_once(tmp_path, md):
    import docx

    out = tmp_path / "r.docx"
    res = create_document("docx", {"title": "Report", "markdown": md}, out)
    texts = [p.text for p in docx.Document(str(out)).paragraphs]
    assert texts.count("Report") == 1
    assert res["outline"][0] == "Report" and res["outline"].count("Report") == 1


def test_xlsx_formulas_cache_values_and_report(tmp_path):
    spec = {"sheets": [{"name": "S", "rows": [["a", "b"], [1, 2], [3, 4], ["=SUM(A2:A3)", "=B2*B3"]]}]}
    res = create_spreadsheet(spec, tmp_path / "w.xlsx")
    import openpyxl

    ws = openpyxl.load_workbook(str(tmp_path / "w.xlsx"), data_only=True)["S"]
    assert ws["A4"].value == 4 and ws["B4"].value == 8
    assert res["formulas"] and {f["value"] for f in res["formulas"]} >= {4, 8}
    assert res["sheet_info"][0]["name"] == "S" if "sheet_info" in res else True
