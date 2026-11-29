"""Data charts: the Python chartspec mirror of the client normaliser (shared fixture), the matplotlib figure, and
```chart fences in PDF exports."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from hermes_files import chartspec
from hermes_files.util import ToolError

FIXTURE = Path(__file__).resolve().parents[3] / "packages/protocol/src/fixtures/chart-normalize.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))
B6 = {"type": "bar", "title": "City Populations",
      "items": [{"label": "Toronto", "value": 2794356}, {"label": "Montreal", "value": 1762949}]}


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_normalize_matches_client_fixture(case):
    expect = case["expect"]
    if expect is None:
        assert chartspec.normalize_or_none(case["input"]) is None
        assert not chartspec.looks_like_chart(case["input"])
    elif not expect["ok"]:
        with pytest.raises(ToolError) as e:
            chartspec.normalize(case["input"])
        assert e.value.message == expect["error"]
    else:
        spec, warnings = chartspec.normalize(case["input"])
        assert spec == expect["spec"]
        assert warnings == expect["warnings"]


def test_not_a_chart_and_empty_charts():
    with pytest.raises(ToolError, match="needs labels and series"):
        chartspec.normalize({"items": [{"kind": "fn", "expr": "x"}]})
    with pytest.raises(ToolError, match="at least one number"):
        chartspec.normalize({"values": ["x"]})


def test_figure_draws_b6():
    pytest.importorskip("matplotlib")
    from matplotlib import pyplot as plt

    from hermes_files import charts

    fig = charts.figure(chartspec.normalize(B6)[0], 5, 3)
    try:
        assert fig.axes and len(fig.axes[0].patches) == 2
    finally:
        plt.close(fig)


def test_pdf_markdown_draws_chart_fences():
    pytest.importorskip("markdown")
    pytest.importorskip("matplotlib")
    from hermes_files.edu import mathrender, pdf

    html = mathrender.markdown_to_html("Populations:\n\n```chart\n" + json.dumps(B6) + "\n```\n", visual_renderer=pdf._visual)
    assert "<figure" in html and "image/svg+xml" in html
    # Chart data in a ```graph fence prints as a chart too; a broken chart prints its code with a note.
    assert "<figure" in mathrender.markdown_to_html("```graph\n" + json.dumps({"graph": B6}) + "\n```", visual_renderer=pdf._visual)
    bad = mathrender.markdown_to_html('```chart\n{"type": "pie", "values": [1, -1]}\n```', visual_renderer=pdf._visual)
    assert "Chart not drawn: series[0].values: pie values must not be negative" in bad
    # A math graph that forgot `kind` keeps the graph error (as in the apps), not the chart one.
    no_kind = mathrender.markdown_to_html('```graph\n{"items": [{"expr": "sin(x)"}]}\n```', visual_renderer=pdf._visual)
    assert "<figure" not in no_kind and "labels and series" not in no_kind


def test_says_chart():
    assert chartspec.says_chart({"type": "pie", "items": [{"label": "a", "value": -1}]})
    assert chartspec.says_chart({"graph": {"series": []}})
    assert not chartspec.says_chart({"items": [{"expr": "sin(x)"}]})
    assert not chartspec.says_chart({"items": [{"type": "fn", "expr": "x"}]})


def test_chart_create_keeps_file_limits(tmp_path):
    """Files are not cut to the chat limits: a year of daily values draws every day, 20 series are fine, and a pie
    keeps all its slices."""
    year = {"type": "line", "values": list(range(365))}
    spec, warnings = chartspec.normalize(year, limits=chartspec.FILE_LIMITS)
    assert len(spec["labels"]) == 365 and len(spec["series"][0]["values"]) == 365 and warnings == []
    many = {"labels": ["a"], "series": [{"name": str(i), "values": [i + 1]} for i in range(20)]}
    assert len(chartspec.normalize(many, limits=chartspec.FILE_LIMITS)[0]["series"]) == 20
    pie = {"type": "pie", "values": [1] * 30}
    assert len(chartspec.normalize(pie, limits=chartspec.FILE_LIMITS)[0]["labels"]) == 30
    # The chat limits still cut (and say so).
    spec, warnings = chartspec.normalize(year)
    assert len(spec["labels"]) == 100 and warnings == ["Only the first 100 values are shown."]

    pytest.importorskip("matplotlib")
    from hermes_files import charts

    out = charts.create_chart(year, tmp_path / "year.png")
    assert (tmp_path / "year.png").stat().st_size > 0 and out


def test_chartjs_and_bare_data_unwrap():
    from hermes_files.chartspec import looks_like_chart, normalize_or_none
    cj = {"type": "bar", "data": {"labels": ["a", "b"], "datasets": [{"label": "s", "data": [1, 2]}]}}
    assert looks_like_chart(cj)
    assert normalize_or_none(cj)[0]["series"] == [{"name": "s", "values": [1, 2]}]
    assert normalize_or_none({"type": "bar", "labels": ["a", "b"], "data": [1, 2]})[0]["series"] == [{"values": [1, 2]}]
