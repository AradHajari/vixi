"""hermes_files.edu: the client expression grammar mirror, GraphSpec validation, SymPy CAS + quiz key verification,
matplotlib plots, WeasyPrint PDFs with typeset math, audio recaps, and the ``edu`` CLI.

Set HERMES_EDU_EVIDENCE=<dir> to also write the sample PDFs/PNG there for a human to look at."""
from __future__ import annotations

import json
import math
import os
import shutil
import sys
import wave
from pathlib import Path

import pytest

pytest.importorskip("sympy")
pytest.importorskip("matplotlib")

from hermes_files.edu import cas, expr as E, graphspec, mathrender  # noqa: E402
from hermes_files.util import ToolError  # noqa: E402
from conftest import err, needs_weasy, ok  # noqa: E402

sys.path.insert(0, str(Path(__file__).parent / "edu_fixtures"))
import samples as S  # noqa: E402

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


# ---------------------------------------------------------------------- expression grammar (mirror of expr.ts)
@pytest.mark.parametrize("src, scope, want", [
    ("2^3^2", {}, 512), ("-2^2", {}, -4), ("2^-1", {}, 0.5), ("2x+1", {"x": 3}, 7), ("3sin(pi/2)", {}, 3),
    ("(x+1)(x-1)", {"x": 3}, 8), ("sin x cos x", {"x": 0.5}, math.sin(0.5) * math.cos(0.5)), ("|x-5|", {"x": 2}, 3),
    ("sin^2(x)", {"x": 1}, math.sin(1) ** 2), ("log(100)", {}, 2), ("ln(e)", {}, 1), ("log(8, 2)", {}, 3),
    ("(-8)^(1/3)", {}, -2), ("2pi", {}, 2 * math.pi), ("max(1, 4, 2)", {}, 4), ("x²+1", {"x": 2}, 5), ("2e", {}, 2 * math.e),
    ("1.5e3", {}, 1500), ("θ", {"theta": 2}, 2), ("x_1 + 1", {"x_1": 2}, 3), ("sqrt(16)", {}, 4), ("cbrt(27)", {}, 3),
])
def test_expr_evaluates_like_the_client(src, scope, want):
    assert E.evaluate(src, scope) == pytest.approx(want)


@pytest.mark.parametrize("src, msg", [
    ("", "Empty expression"), ("sin(x", 'closing ")"'), ("2 +", "ends too early"), ("x)", 'Unmatched ")"'),
    ("()", "Empty parentheses"), ("log(1,2,3)", "log takes 1 to 2 arguments"), ("3 # 4", 'Unexpected character "#"'),
    ("sin", "sin needs an argument"),
])
def test_expr_errors(src, msg):
    with pytest.raises(E.ExprError) as e:
        E.parse(src)
    assert msg in str(e.value) and "(at position" in str(e.value)


def test_expr_unknown_variables_and_latex():
    with pytest.raises(E.ExprError, match='Unknown variable "q"'):
        E.compile_checked("2x + q", ["x"])
    assert E.latex_to_expr(r"\frac{1}{2}x^{2} + \sqrt[3]{x} - \sin\left(\pi x\right)") == "((1)/(2))x^(2) + ((x)^(1/(3))) - sin ( pi x )"
    assert E.evaluate(E.to_ascii(r"\frac{1}{2}\cdot 4")) == 2
    assert E.variables_of(E.parse("a sin(bx) + c", ["a", "b", "c"])) == ["a", "b", "c", "x"]
    assert E.strip_fn_lhs("f(x) = x^2") == "x^2" and E.strip_polar_lhs("r(theta) = 1") == "1"


def test_expr_to_sympy_is_exact():
    import sympy as sp

    x = sp.Symbol("x")
    assert E.to_sympy(E.parse("0.5x + 1/3")) == sp.Rational(1, 2) * x + sp.Rational(1, 3)
    assert E.to_sympy(E.parse("ln(e) + log(100) + pi")) == 1 + sp.log(100, 10) + sp.pi


# ---------------------------------------------------------------------- GraphSpec
def test_graphspec_validates_and_normalizes():
    spec, warnings = graphspec.validate(S.GRAPH)
    assert spec["version"] == 1 and len(spec["items"]) == 6 and warnings == []
    spec, warnings = graphspec.validate({"items": [{"kind": "fn", "expr": r"y = \frac{x}{2}", "extra": 1}], "foo": 1})
    assert spec["items"][0]["expr"] == "((x)/(2))" and "graph: ignored unknown key 'foo'" in warnings
    assert any("extra" in w for w in warnings)


@pytest.mark.parametrize("data, msg", [
    ({}, "items: expected 1 to 24 items"),
    ({"items": [{"kind": "spline"}]}, "items[0]: unknown kind"),
    ({"items": [{"kind": "fn", "expr": "2x + q"}]}, 'items[0].expr: Unknown variable "q" (use x)'),
    ({"items": [{"kind": "param", "x": "cos(t)", "y": "sin(t)"}]}, "items[0].t: expected [number, number]"),
    ({"x": [5, 1], "items": [{"kind": "vline", "x": 1}]}, "x: the range must go from low to high"),
    ({"items": [{"kind": "fn", "expr": "a x"}], "sliders": [{"name": "a", "min": 2, "max": 1, "value": 1}]}, "min must be less than max"),
    ({"items": [{"kind": "ineq", "expr": "x", "op": "=="}]}, "items[0].op"),
    ({"items": [{"kind": "fn", "expr": "x"}], "sliders": [{"name": "x", "min": 0, "max": 1, "value": 0}]}, "reserved"),
])
def test_graphspec_errors(data, msg):
    with pytest.raises(graphspec.SpecError) as e:
        graphspec.validate(data)
    assert msg in str(e.value)


def test_graph_check_cli_warns_about_empty_curves(tmp_path):
    spec = tmp_path / "g.json"
    spec.write_text(json.dumps({"spec": {"x": [-5, -1], "items": [{"kind": "fn", "expr": "ln(x)"}]}}))
    r = ok("edu", "graph-check", "--spec", spec)
    assert any("undefined everywhere" in w for w in r["warnings"])
    spec.write_text(json.dumps({"spec": {"items": [{"kind": "fn", "expr": "sin(x"}]}}))
    assert "closing" in err("edu", "graph-check", "--spec", spec)["error"]["message"]


# ---------------------------------------------------------------------- CAS
@pytest.mark.parametrize("spec, result", [
    ({"task": "solve", "expr": "x^2 - 5x + 6 = 0"}, "x = 2, x = 3"),
    ({"task": "solve", "expr": "2x + 3 = 7"}, "x = 2"),
    ({"task": "solve", "expr": "x + y = 3; x - y = 1"}, "x = 2, y = 1"),
    ({"task": "solve", "expr": "x^2 + 1 = 0"}, ""),
    ({"task": "diff", "expr": "sin(x^2)"}, "2*x*cos(x^2)"),
    ({"task": "diff", "expr": "x^3", "order": 2}, "6*x"),
    ({"task": "integrate", "expr": "3x^2 + 2x", "lower": "0", "upper": "2"}, "12"),
    ({"task": "integrate", "expr": "1/x"}, "ln(x) + C"),
    ({"task": "integrate", "expr": r"\int_0^3 x^2\,dx"}, "9"),
    ({"task": "limit", "expr": "sin(x)/x", "to": "0"}, "1"),
    ({"task": "limit", "expr": "(1 + 1/n)^n", "to": "oo", "var": "n"}, "e"),
    ({"task": "simplify", "expr": "(x^2 - 1)/(x - 1)"}, "x + 1"),
    ({"task": "factor", "expr": "x^2 - 5x + 6"}, "(x - 3)*(x - 2)"),
    ({"task": "evaluate", "expr": "Matrix([[2, 1], [5, 3]]).det()"}, "1"),
    ({"task": "evaluate", "expr": r"\begin{vmatrix} 2 & 1 \\ 5 & 3 \end{vmatrix}"}, "1"),
    ({"task": "check", "expr": "y = 2x + 1", "other": "2y = 4x + 2"}, "equivalent"),
    ({"task": "check", "expr": "sin(x)^2 + cos(x)^2", "other": "1"}, "equivalent"),
    ({"task": "check", "expr": "x + 1", "other": "x + 2"}, "not equivalent"),
])
def test_cas_tasks(spec, result):
    r = cas.run(spec)
    assert r["ok"] and r["result"] == result, r
    assert r["steps"] and all(set(s) == {"title", "latex"} for s in r["steps"])


def test_cas_quadratic_steps_and_errors():
    r = cas.run({"task": "solve", "expr": "x^2 - 5x + 6 = 0"})
    assert [s["title"] for s in r["steps"]][:4] == ["Move everything to one side", "Quadratic: read off a, b, c",
                                                    "Discriminant", "Quadratic formula"]
    assert r["values"] == [2.0, 3.0]
    with pytest.raises(ToolError, match="task must be"):
        cas.run({"task": "prove", "expr": "x"})
    with pytest.raises(ToolError, match="cannot read"):
        cas.run({"task": "simplify", "expr": "__import__('os')"})
    # TST-SWP-017: a name built from string pieces must not reach sympify() (which evaluates with Python's builtins)
    for evil in ("sympify(\"_\"*2+\"imp\"+\"ort\"+\"_\"*2+\"('math').pi\")", "S('1+1')", "Symbol('x')"):
        with pytest.raises(ToolError, match="cannot read"):
            cas.run({"task": "simplify", "expr": evil})
    assert cas.run({"task": "simplify", "expr": "Matrix([[1, 2], [3, 4]]).det()"})  # real SymPy syntax still works
    with pytest.raises(ToolError, match="limit needs `to`"):
        cas.run({"task": "limit", "expr": "x"})


def test_equivalence_lists_and_equations():
    assert cas.equivalent("x = 2, x = -2", "-2, 2")["equivalent"]
    assert cas.equivalent("2x+2", r"\frac{d}{dx}(x^2 + 2x)")["equivalent"]
    assert not cas.equivalent("x = 2, 3", "2")["equivalent"]
    assert cas.equivalent("sqrt(x^2)", "abs(x)")["equivalent"]


def test_verify_quiz_keys():
    res = cas.verify([
        {"id": "a", "kind": "numeric", "answer": 9, "check_expr": "integrate(x^2, (x, 0, 3))"},
        {"id": "b", "kind": "numeric", "answer": 3.14, "check_expr": "pi", "tolerance": 0.01},
        {"id": "c", "kind": "numeric", "answer": 10, "check_expr": r"\int_0^3 x^2 dx"},
        {"id": "d", "kind": "math", "answer": "2x cos(x^2)", "check_expr": "diff(sin(x^2), x)"},
        {"id": "e", "kind": "math", "answer": "x = 2, x = 3", "check_expr": "solve(x^2 - 5x + 6, x)"},
        {"id": "f", "kind": "math", "answer": r"\int x dx"},
        {"id": "g", "kind": "numeric", "answer": "abc"},
        {"id": "h", "kind": "numeric", "answer": 1, "check_expr": "x + 1"},
        {"id": "i", "kind": "mcq", "answer": "a"},
    ])
    st = {r["id"]: r["status"] for r in res["results"]}
    assert st == {"a": "verified", "b": "verified", "c": "mismatch", "d": "verified", "e": "verified", "f": "invalid",
                  "g": "invalid", "h": "invalid", "i": "skipped"}
    c = next(r for r in res["results"] if r["id"] == "c")
    assert c["computed"] == 9 and "answer 10 but check_expr" in c["message"]
    assert res["problems"] == 4 and res["allVerified"] is False


def test_math_cli(tmp_path):
    spec = tmp_path / "m.json"
    spec.write_text(json.dumps({"task": "integrate", "expr": "x e^x"}))
    r = ok("edu", "math", "--spec", spec)
    assert r["result"] == "(x - 1)*exp(x) + C" and r["result_latex"].endswith("+ C")
    spec.write_text(json.dumps({"task": "solve"}))
    assert err("edu", "math", "--spec", spec)["error"]["code"] == "bad_args"


# ---------------------------------------------------------------------- plots
def test_plot_png_and_svg(tmp_path):
    from hermes_files.edu.plot import render

    r = render(S.GRAPH, "png", tmp_path / "g.png")
    data = (tmp_path / "g.png").read_bytes()
    assert r["ok"] and data[:4] == b"\x89PNG" and r["size"] > 20_000
    from PIL import Image

    w, h = Image.open(tmp_path / "g.png").size
    assert w > 1000 and h > 700
    r = render({"items": [{"kind": "fn", "expr": "tan(x)"}]}, "svg", tmp_path / "t.svg")
    assert (tmp_path / "t.svg").read_text().lstrip().startswith(("<?xml", "<svg"))
    with pytest.raises(ToolError, match="Unknown variable"):
        render({"items": [{"kind": "fn", "expr": "k x"}]}, "png", tmp_path / "x.png")
    spec = tmp_path / "p.json"
    spec.write_text(json.dumps({"spec": S.GRAPH, "format": "png"}))
    assert ok("edu", "plot", "--spec", spec, "--out", tmp_path / "cli.png")["mime"] == "image/png"


# ---------------------------------------------------------------------- math rendering
def test_math_renderer_chain():
    for tex in (r"\frac{a+b}{c}", r"\int_0^1 x^2\,dx", r"\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}",
                r"\sum_{n=1}^{\infty} \frac{1}{n^2}", r"f(x)=\begin{cases} x & x\ge0 \\ -x & x<0 \end{cases}", r"\sqrt[3]{x}"):
        r = mathrender.tex_to_svg(tex)
        assert r and r[4] == "ziamath" and r[1] > 5 and r[2] > 5, tex
    assert mathrender.tex_to_svg(r"\foobar{x}") is None  # unknown macro → monospace fallback, never lost
    html = mathrender.markdown_to_html(r"Price \$5 and $10; area $\pi r^2$ and $$\frac{1}{2}$$ `$code$`")
    assert html.count('class="math ziamath"') == 2 and "&#36;5" in html and "<code>$code$</code>" in html
    assert "$10" in html
    assert 'class="tex-fallback"' in mathrender.markdown_to_html(r"$\foobar{x}$")
    assert mathrender.renderer_stats(S.NOTES_MD)["fallback"] == 1


@pytest.mark.parametrize("ce, tex", [
    ("H2O", r"\mathrm{H}_{2}\mathrm{O}"),
    ("SO4^2-", r"\mathrm{S}\mathrm{O}_{4}^{2-}"),
    ("Fe^{3+}", r"\mathrm{Fe}^{3+}"),
    ("NH4+", r"\mathrm{N}\mathrm{H}_{4}^{+}"),
    ("e-", r"\mathrm{e}^{-}"),
    ("NaCl(aq)", r"\mathrm{Na}\mathrm{Cl}\mathrm{(aq)}"),
    ("2H2 + O2 -> 2H2O", r"2\,\mathrm{H}_{2} + \mathrm{O}_{2} \rightarrow 2\,\mathrm{H}_{2}\mathrm{O}"),
    ("N2 + 3H2 <=> 2NH3", r"\mathrm{N}_{2} + 3\,\mathrm{H}_{2} \rightleftharpoons 2\,\mathrm{N}\mathrm{H}_{3}"),
    ("A <-> B", r"\mathrm{A} \leftrightarrow \mathrm{B}"),
    ("CaCO3 ->[\\Delta] CaO + CO2 ^", r"\mathrm{Ca}\mathrm{C}\mathrm{O}_{3} \overset{\Delta}{\rightarrow} \mathrm{Ca}\mathrm{O} + \mathrm{C}\mathrm{O}_{2} \uparrow"),
    ("Ag+ + Cl- -> AgCl v", r"\mathrm{Ag}^{+} + \mathrm{Cl}^{-} \rightarrow \mathrm{Ag}\mathrm{Cl} \downarrow"),
    ("CuSO4*5H2O", r"\mathrm{Cu}\mathrm{S}\mathrm{O}_{4} \cdot 5\,\mathrm{H}_{2}\mathrm{O}"),
    ("[Cu(NH3)4]^2+", r"[\mathrm{Cu}(\mathrm{N}\mathrm{H}_{3})_{4}]^{2+}"),
    ("1/2O2", r"\tfrac{1}{2}\,\mathrm{O}_{2}"),
])
def test_mhchem_to_tex(ce, tex):
    from hermes_files.edu import chem

    assert chem.ce_to_tex(ce) == tex
    r = mathrender.tex_to_svg(rf"\ce{{{ce}}}")
    assert r and r[4] == "ziamath", ce


def test_mhchem_in_markdown_and_units():
    from hermes_files.edu import chem

    assert chem.pu_to_tex("25 kJ/mol") == r"25\,\mathrm{kJ/mol}"
    assert chem.pu_to_tex("1.5e-3 mol*L^-1") == r"1.5\times 10^{-3}\,\mathrm{mol\cdot{}L^{-1}}"
    assert chem.expand(r"x = \ce{H2O} + \pu{5 g}") == r"x = {\mathrm{H}_{2}\mathrm{O}} + {5\,\mathrm{g}}"
    assert chem.find_macro(r"\ce{a{b}c} d", "ce") == (0, 10, "a{b}c") and chem.find_macro(r"\ce{open", "ce") is None
    html = mathrender.markdown_to_html(r"Water is \ce{H2O}; in math $\ce{2H2 + O2 -> 2H2O}$; heat $\pu{-286 kJ/mol}$.")
    assert html.count('class="math ziamath"') == 3 and "tex-fallback" not in html and "\\ce" not in html.split('alt="')[0]
    assert mathrender.renderer_stats(r"$\ce{H2O}$ and $\foobar{x}$") == {"ziamath": 1, "mathtext": 0, "fallback": 1}


# ---------------------------------------------------------------------- PDFs
def _pdf_text(path: Path) -> str:
    import pymupdf

    with pymupdf.open(str(path)) as d:
        return "\n".join(p.get_text() for p in d)


def _pages(path: Path) -> int:
    import pymupdf

    with pymupdf.open(str(path)) as d:
        return d.page_count


EVIDENCE = os.environ.get("HERMES_EDU_EVIDENCE")


def _out(tmp_path: Path, name: str) -> Path:
    if EVIDENCE:
        Path(EVIDENCE).mkdir(parents=True, exist_ok=True)
        return Path(EVIDENCE) / name
    return tmp_path / name


@needs_weasy
def test_pdf_quiz_with_and_without_key(tmp_path):
    from hermes_files.edu.pdf import export

    plain = export(S.QUIZ, _out(tmp_path, "quiz.pdf"))
    keyed = export({**S.QUIZ, "answer_key": True}, _out(tmp_path, "quiz-with-key.pdf"))
    only = export({**S.QUIZ, "answer_key": "only"}, tmp_path / "key-only.pdf")
    t_plain, t_key = _pdf_text(Path(plain["path"])), _pdf_text(Path(keyed["path"]))
    assert "Derivatives and integrals" in t_plain and "NAME" in t_plain and "9 questions · 16 points" in t_plain
    assert "Answer key" not in t_plain and "Power rule term by term" not in t_plain
    assert "Answer key" in t_key and "Power rule term by term" in t_key and "Source p. 212" in t_key
    key_page = t_key[t_key.index("Answer key"):]
    assert "1/x" not in key_page and "x^-1" not in key_page and "cos(x^2)" not in key_page  # typeset, not raw ascii
    assert keyed["pages"] > plain["pages"]
    assert "Answer key" in _pdf_text(Path(only["path"])) and "NAME" not in _pdf_text(Path(only["path"]))
    assert "Vixi AI" in t_plain and "Hermes" not in t_plain


@pytest.mark.parametrize("src, tex", [
    ("1/x", r"\frac{1}{x}"), ("x^-1", "x^{-1}"), ("e^x", "e^{x}"), ("x^2 + C", "x^{2} + C"),
    ("2x cos(x^2)", r"2 x \cos\left(x^{2}\right)"), ("y = 2x+1", "y = 2 x + 1"), ("sqrt(2)/2", r"\frac{\sqrt{2}}{2}"),
    ("2pi r", r"2 \pi r"), ("2*3", r"2 \cdot 3"), ("a - (b + c)", r"a - \left(b + c\right)"), ("x <= 4", r"x \le 4"),
    ("|x - 1|", r"\left|x - 1\right|"), ("theta/2", r"\frac{\theta}{2}"), ("x_1 + x_2", "x_{1} + x_{2}"),
])
def test_answer_ascii_to_tex_keeps_the_authors_form(src, tex):
    from hermes_files.edu.pdf import ascii_to_tex

    assert ascii_to_tex(src) == tex


@pytest.mark.parametrize("ans, math", [
    ("1/x", True), ("x^-1", True), ("e^x", True), ("y = 2x + 1", True), ("$x^2$", True), (r"\frac{1}{2}", True),
    ("2pi", True), ("mitochondria", False), ("H2O", False), ("T-cell", False), ("self-esteem", False),
    ("Newton's second law", False), ("10", False), ("-3", False), ("5 m/s", False), ("3.5 cm^2", False), (9, False),
    ("x = (", False),
])
def test_answer_html_typesets_only_math(ans, math):
    from hermes_files.edu.pdf import answer_html

    out = answer_html(ans)
    assert ('class="math' in out) is math, out
    if not math:
        assert "<img" not in out and "tex-fallback" not in out


def test_quiz_key_typesets_fill_numeric_and_math_answers():
    from hermes_files.edu.pdf import _key_html

    qs = [{"kind": "fill", "prompt_md": "d/dx ln x = ___", "answer": "1/x", "accept": ["x^-1"]},
          {"kind": "numeric", "prompt_md": "sin(pi/6)", "answer": "1/2", "unit": "m"},
          {"kind": "fill", "prompt_md": "The powerhouse of the cell", "answer": "mitochondria", "accept": ["mitochondrion"]},
          {"kind": "math", "prompt_md": "Differentiate", "answer": "2x cos(x^2)"},
          {"kind": "fill", "prompt_md": "Area", "answer": r"$\pi r^2$"}]
    rows = _key_html(qs).split("<tr>")[1:]
    import re

    text0 = re.sub(r"<img[^>]*>", "", rows[0])
    assert rows[0].count('class="math') == 2 and "1/x" not in text0 and "x^-1" not in text0  # answer + also-list
    assert '\\frac{1}{x}"' in rows[0] and ' x^{-1}"' in rows[0]
    assert 'class="math' in rows[1] and rows[1].rstrip().endswith("</td></tr>") and " m" in rows[1]
    assert 'class="math' not in rows[2] and "mitochondria" in rows[2] and "mitochondrion" in rows[2]
    assert ' 2 x \\cos\\left(x^{2}\\right)"' in rows[3]
    assert 'class="math' in rows[4]


@needs_weasy
def test_pdf_deck_layouts(tmp_path):
    from hermes_files.edu.pdf import export

    cards = export(S.DECK, _out(tmp_path, "deck-cards.pdf"))
    assert cards["pages"] == 4  # 10 cards → 2 sheets of fronts + 2 of backs
    t = " ".join(_pdf_text(Path(cards["path"])).split())
    assert "Where do the light-dependent reactions happen?" in t and "RuBisCO" in t and "[…]" in t
    lst = export({**S.DECK, "layout": "list"}, _out(tmp_path, "deck-list.pdf"))
    assert lst["pages"] == 1 and "Front" in _pdf_text(Path(lst["path"]))


@needs_weasy
def test_pdf_notes_worksheet_lesson_chat(tmp_path):
    from hermes_files.edu.pdf import export

    notes = export({"kind": "notes", "title": "Calculus essentials", "markdown": S.NOTES_MD}, _out(tmp_path, "notes.pdf"))
    t = _pdf_text(Path(notes["path"]))
    assert "Derivative rules" in t and r"\foobar{x}" in t and "Costs $5 and $10" in t and "Derivatives quiz" in t
    assert "tavix-quiz" not in t
    ws = export({**S.WORKSHEET, "answer_key": True}, _out(tmp_path, "worksheet.pdf"))
    assert "Worksheet".upper() in _pdf_text(Path(ws["path"])).upper() and "Answer key" in _pdf_text(Path(ws["path"]))
    lesson = export({"kind": "lesson", "title": "The chain rule", "markdown": S.LESSON_MD}, _out(tmp_path, "lesson.pdf"))
    assert "Exit ticket" in _pdf_text(Path(lesson["path"]))
    chat = export({"kind": "chat", "title": "Chain rule help", "messages": S.CHAT}, _out(tmp_path, "chat.pdf"))
    t = _pdf_text(Path(chat["path"]))
    assert "YOU" in t.upper() and "VIXI" in t.upper() and chat["pages"] == 1
    if EVIDENCE:
        from hermes_files.edu.plot import render

        render(S.GRAPH, "png", Path(EVIDENCE) / "graph.png")


@needs_weasy
def test_pdf_cli_and_errors(tmp_path):
    spec = tmp_path / "s.json"
    spec.write_text(json.dumps({"kind": "quiz", "title": "Empty"}))
    assert "questions are required" in err("edu", "pdf", "--spec", spec, "--out", tmp_path / "x.pdf")["error"]["message"]
    spec.write_text(json.dumps({"kind": "poster"}))
    assert err("edu", "pdf", "--spec", spec, "--out", tmp_path / "x.pdf")["error"]["code"] == "bad_args"
    spec.write_text(json.dumps({"kind": "document", "title": "Doc", "markdown": "# Hi\n\n$x^2$"}))
    r = ok("edu", "pdf", "--spec", spec, "--out", tmp_path / "d.pdf")
    assert r["pages"] == 1 and r["mime"] == "application/pdf"
    assert err("edu", "pdf", "--spec", spec)["error"]["message"] == "edu pdf needs --out"


# ---------------------------------------------------------------------- audio recap
@needs_ffmpeg
def test_audio_recap_two_voices(tmp_path):
    import numpy as np

    from hermes_files.edu import audio

    calls = []

    def synth(text, voice):
        calls.append((text, voice))
        rate = 22050
        t = np.linspace(0, 0.4, int(rate * 0.4), endpoint=False)
        return (np.sin(2 * np.pi * 220 * t) * 8000).astype("<i2").tobytes(), rate
    spec = {"segments": [{"speaker": "A", "text": "Welcome to **Vixi AI** recap!"}, {"speaker": "B", "text": "What is $E=mc^2$?"},
                         {"speaker": "A", "text": "Energy equals mass times c squared."}]}
    r = audio.recap(spec, tmp_path / "r.wav", synth=synth)
    assert r["ok"] and r["segments"] == 3 and r["voices"]["B"].endswith("(pitch-shifted)")
    assert calls[0][0] == "Welcome to Vixi AI recap!" and calls[1][0] == "What is E=mc^2?"
    with wave.open(str(tmp_path / "r.wav")) as wf:
        dur = wf.getnframes() / wf.getframerate()
    assert dur == pytest.approx(r["durationS"], abs=0.05) and dur > 1.2
    r = audio.recap({"text": "Just me."}, tmp_path / "r.mp3", synth=synth)
    assert r["mime"] == "audio/mpeg" and (tmp_path / "r.mp3").stat().st_size > 500
    with pytest.raises(ToolError, match="speaker must be A or B"):
        audio.recap({"segments": [{"speaker": "C", "text": "x"}]}, tmp_path / "x.mp3", synth=synth)
    with pytest.raises(ToolError, match="segments"):
        audio.recap({}, tmp_path / "x.mp3", synth=synth)


@needs_weasy
def test_pdf_export_does_not_fetch_remote_or_local_urls(tmp_path):
    """TST-sw14-w-001: markdown/HTML in the content must not make WeasyPrint reach the network or read local files."""
    import http.server
    from hermes_files.edu.pdf import export
    import threading

    hits: list[str] = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(404)
            self.end_headers()

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    secret = tmp_path / "secret.png"
    secret.write_bytes(b"x")
    try:
        md = (f'![x](http://127.0.0.1:{srv.server_port}/p.png)\n\n<img src="file://{secret}">\n\n'
              f'<div style="background:url(http://127.0.0.1:{srv.server_port}/css.png)">hi</div>')
        export({"kind": "notes", "title": "t", "markdown": md}, _out(tmp_path, "ssrf.pdf"))
    finally:
        srv.shutdown()
    assert hits == []
