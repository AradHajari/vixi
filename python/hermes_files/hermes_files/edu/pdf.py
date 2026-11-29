"""Printable PDFs for Vixi AI study objects (WeasyPrint): quiz / test (with or without answer key, name box), deck
(cut-out card grid for double-sided printing, or a two-column list), notes, worksheet, lesson plan, chat transcript
and generic documents. Markdown everywhere, math typeset by ``mathrender`` and ```graph blocks drawn by ``plot``.

Spec (JSON)::

    {kind, title, subtitle?, brand? ("Vixi AI"), answer_key? (bool), name_box? (bool), layout? ("cards"|"list"),
     instructions_md?, meta? {class, teacher, due, time_limit_min, date, set},
     questions? [QuizQuestion], cards? [CardInput], markdown?, messages? [{role, content, at?}]}
"""
from __future__ import annotations

import html
import logging
import re
from datetime import date
from pathlib import Path
from typing import Any

from .mathrender import inline_md, markdown_to_html
from ..util import ToolError

KINDS = ("quiz", "test", "deck", "notes", "worksheet", "lesson", "chat", "document")
LETTERS = "ABCDEFGHIJKL"

CSS = r"""
@page { size: Letter; margin: 0.7in 0.75in 0.8in 0.75in;
  @bottom-left { content: var(--foot); font: 8.5pt var(--sans); color: #6b7280; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8.5pt var(--sans); color: #6b7280; } }
@page cards { margin: 0.45in; @bottom-left { content: none; } @bottom-right { content: none; } }
:root { --sans: "Inter", "Helvetica Neue", "Helvetica", "DejaVu Sans", "Liberation Sans", Arial, sans-serif;
  --serif: "Source Serif 4", "Georgia", "DejaVu Serif", "Liberation Serif", serif; --ink: #111827; --muted: #6b7280;
  --line: #d1d5db; --accent: #4f46e5; --soft: #eef2ff; }
html { font: 11pt/1.5 var(--sans); color: var(--ink); }
body { margin: 0; }
h1 { font-size: 20pt; line-height: 1.2; margin: 0 0 2pt; letter-spacing: -0.01em; }
h2 { font-size: 14pt; margin: 18pt 0 6pt; break-after: avoid; }
h3 { font-size: 12pt; margin: 14pt 0 4pt; break-after: avoid; }
p { margin: 0 0 7pt; } ul, ol { margin: 0 0 8pt; padding-left: 18pt; } li { margin: 2pt 0; }
table { border-collapse: collapse; width: 100%; margin: 6pt 0 10pt; font-size: 10pt; }
th, td { border: 0.6pt solid var(--line); padding: 4pt 6pt; vertical-align: top; text-align: left; }
th { background: #f9fafb; }
blockquote { margin: 6pt 0; padding: 4pt 10pt; border-left: 3pt solid var(--line); color: #374151; }
pre.code { background: #f6f7f9; border: 0.6pt solid #e5e7eb; border-radius: 4pt; padding: 6pt 8pt; font-size: 9pt;
  white-space: pre-wrap; } code { font-family: "DejaVu Sans Mono", Menlo, monospace; font-size: 9.5pt; }
code.tex-fallback { background: #fff7ed; border: 0.6pt solid #fed7aa; border-radius: 3pt; padding: 0 3pt; }
code.tex-fallback.display { display: block; text-align: center; padding: 4pt; margin: 6pt 0; }
img.math { display: inline; } .math-display { text-align: center; margin: 6pt 0 8pt; }
figure.graph { margin: 8pt 0; text-align: center; break-inside: avoid; }
table.header { width: 100%; border: none; border-bottom: 1.6pt solid var(--ink); margin: 0 0 10pt; }
table.header td { border: none; padding: 0 0 6pt; vertical-align: bottom; } table.header td.b { text-align: right; width: 1.2in; }
.header .sub { color: var(--muted); font-size: 10pt; margin-top: 2pt; }
.brand { font-weight: 700; color: var(--accent); font-size: 10pt; letter-spacing: 0.04em; text-transform: uppercase; }
.kindtag { display: inline-block; font-size: 8pt; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--accent); background: var(--soft); border-radius: 3pt; padding: 1pt 5pt; margin-bottom: 4pt; }
table.namebox { width: 100%; border: none; margin: 2pt 0 12pt; border-collapse: separate; border-spacing: 12pt 0; }
table.namebox td { border: none; border-bottom: 0.9pt solid var(--ink); padding: 0 0 16pt; color: var(--muted); font-size: 7.5pt;
  text-transform: uppercase; letter-spacing: 0.06em; } table.namebox td.wide { width: 40%; }
.meta { color: var(--muted); font-size: 9.5pt; margin: -4pt 0 10pt; }
.instructions { background: #f9fafb; border: 0.6pt solid #e5e7eb; border-radius: 4pt; padding: 6pt 9pt; margin-bottom: 12pt;
  font-size: 10pt; }
table.q { break-inside: avoid; width: 100%; border: none; margin: 0 0 12pt; font-size: 11pt; }
table.q td { border: none; padding: 0; vertical-align: top; }
table.q td.num { font-weight: 700; width: 22pt; } table.q td.pts { color: var(--muted); font-size: 9pt; white-space: nowrap;
  width: 40pt; text-align: right; }
.q .prompt p:last-child { margin-bottom: 4pt; }
.choices { list-style: none; padding: 0; margin: 2pt 0 0; }
.choices li { margin: 4pt 0; }
.bubble { display: inline-block; width: 9pt; height: 9pt; border: 0.9pt solid var(--ink); border-radius: 50%;
  vertical-align: -1.5pt; margin-right: 6pt; } .bubble.box { border-radius: 1.5pt; }
.bubble.on { background: var(--ink); }
.letter { font-weight: 600; display: inline-block; min-width: 13pt; }
.lines div { border-bottom: 0.6pt solid #9ca3af; height: 20pt; }
.blank { display: inline-block; min-width: 1.6in; border-bottom: 0.9pt solid var(--ink); }
.workspace { border: 0.6pt dashed #cbd5e1; border-radius: 4pt; margin-top: 4pt; }
.unit { color: var(--muted); font-size: 9.5pt; margin-left: 4pt; }
.key { page-break-before: always; }
table.keyt { border: none; } table.keyt td { border: none; border-bottom: 0.6pt solid #e5e7eb; padding: 5pt 4pt; }
table.keyt tr { break-inside: avoid; } table.keyt td.num { width: 22pt; }
.key .ans { font-weight: 600; } .key .expl { color: #374151; font-size: 9.5pt; margin-top: 2pt; }
.key .src { color: var(--muted); font-size: 8.5pt; }
.ok { color: #15803d; }
/* deck: cut-out cards (8 per page, backs mirrored for long-edge duplex) */
.sheet { page: cards; display: grid; grid-template-columns: 1fr 1fr; grid-auto-rows: 2.45in; gap: 0; break-after: page; }
.sheet:last-child { break-after: auto; }
.card { border: 0.8pt dashed #9ca3af; padding: 22pt 16pt 12pt; text-align: center; font-size: 12pt;
  position: relative; overflow: hidden; }
.card .side { position: absolute; top: 5pt; left: 7pt; font-size: 7pt; color: #9ca3af; text-transform: uppercase;
  letter-spacing: 0.08em; } .card .n { position: absolute; top: 5pt; right: 7pt; font-size: 7pt; color: #9ca3af; }
.card > div { position: absolute; left: 16pt; right: 16pt; top: 50%; transform: translateY(-50%); }
.card.back { background: #fafafa; font-size: 11pt; } .card.empty { border-color: transparent; }
.cardlist td.f { width: 42%; font-weight: 600; } .cardlist td.i { width: 4%; color: var(--muted); }
/* chat */
.msg { margin: 0 0 10pt; break-inside: avoid; } .msg .who { font-size: 8.5pt; font-weight: 700; color: var(--muted);
  text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 2pt; }
.msg.user .bubble-t { background: var(--soft); border-radius: 6pt; padding: 6pt 9pt 1pt; }
.msg.assistant .bubble-t { padding: 0 2pt; }
.note { color: #b45309; font-size: 9pt; }
"""


def _e(s: Any) -> str:
    return html.escape(str(s if s is not None else ""))


def _visual(lang: str, body: str) -> str:
    """A ```graph or ```chart fence → an SVG figure. A ```graph fence holding chart data prints as a chart, as in the
    apps (chartspec.looks_like_chart)."""
    import json
    import re as _re

    from .. import charts, chartspec
    from .plot import svg_inline_html

    data = json.loads(_re.sub(r",\s*([}\]])", r"\1", body.strip()))
    if lang == "chart":
        return charts.svg_inline_html(chartspec.normalize(data)[0])
    if chartspec.looks_like_chart(data):
        try:
            return charts.svg_inline_html(chartspec.normalize(data)[0])
        except ToolError:
            # Neither a drawable chart nor (maybe) a graph: the graph error is the useful one unless it says "chart".
            if chartspec.says_chart(data):
                raise
    return svg_inline_html(data)


def md(text: Any) -> str:
    return markdown_to_html(str(text or ""), visual_renderer=_visual)


def imd(text: Any) -> str:
    return inline_md(str(text or ""))


def _header(spec: dict[str, Any], tag: str) -> str:
    sub = spec.get("subtitle")
    brand = spec.get("brand") or "Vixi AI"
    meta = spec.get("meta") or {}
    bits = []
    for k, label in (("class", "Class"), ("teacher", "Teacher"), ("set", "Study set"), ("due", "Due"),
                     ("time_limit_min", "Time"), ("date", "Date")):
        v = meta.get(k)
        if v:
            bits.append(f"{label}: {_e(v)}{' min' if k == 'time_limit_min' else ''}")
    return (f'<table class="header"><tr><td><div class="kindtag">{_e(tag)}</div><h1>{_e(spec.get("title") or tag)}</h1>'
            + (f'<div class="sub">{_e(sub)}</div>' if sub else "") + f'</td><td class="b"><span class="brand">{_e(brand)}</span></td></tr></table>'
            + (f'<div class="meta">{" · ".join(bits)}</div>' if bits else ""))


def _namebox(spec: dict[str, Any], default: bool) -> str:
    if not spec.get("name_box", default):
        return ""
    return ('<table class="namebox"><tr><td class="wide">Name</td><td>Date</td><td>Period / Class</td><td>Score</td></tr></table>')


# ---------------------------------------------------------------------- quiz / test / worksheet questions
def _answer_text(q: dict[str, Any]) -> str:
    kind, ans = q.get("kind"), q.get("answer")
    choices = {c.get("id"): c.get("md", "") for c in q.get("choices") or [] if isinstance(c, dict)}
    if kind in ("mcq",) and ans is not None:
        i = list(choices).index(ans) if ans in choices else -1
        return f"{LETTERS[i] + '. ' if 0 <= i < len(LETTERS) else ''}{imd(choices.get(ans, ans))}"
    if kind in ("multi", "order") and isinstance(ans, list):
        ids = list(choices)
        parts = []
        for a in ans:
            i = ids.index(a) if a in ids else -1
            parts.append(f"{LETTERS[i] if 0 <= i < len(LETTERS) else _e(a)}")
        return (" → " if kind == "order" else ", ").join(parts)
    if kind == "truefalse":
        return "True" if ans in (True, "true", "True") else "False"
    if kind == "short":
        return md(q.get("expected_md") or ans or "")
    if kind == "math" and isinstance(ans, str):
        return answer_html(ans, always_math=True)
    if kind == "numeric":
        unit = f" {_e(q.get('unit'))}" if q.get("unit") else ""
        tol = f" (± {q['tolerance']:g})" if isinstance(q.get("tolerance"), (int, float)) and q.get("tolerance") else ""
        return f"{answer_html(ans)}{unit}{tol}"
    if kind == "fill":
        acc = q.get("accept") or []
        return answer_html(ans) + (f' <span class="src">(also: {", ".join(answer_html(a) for a in acc)})</span>' if acc else "")
    return _e(ans)


# ---------------------------------------------------------------------- answers as math
# Answer keys typeset an answer the way the prompt is typeset when it is math: Markdown with $…$, bare LaTeX, or an
# ascii expression ("1/x", "x^-1", "2x cos(x^2)", "y = 2x + 1"). Plain words ("mitochondria", "H2O", "Newton") stay
# text. Ascii goes through the apps' expression grammar (expr.py) and a form-preserving printer, not SymPy, so the key
# shows what the teacher wrote (x^-1 stays x^{-1}, x^2 + C keeps its order).
_TEX_FUNCS = {"sin", "cos", "tan", "sinh", "cosh", "tanh", "ln", "log", "exp", "sec", "csc", "cot", "min", "max"}
_TEX_NAMED = {"asin": r"\arcsin", "acos": r"\arccos", "atan": r"\arctan"}
_REL_RE = re.compile(r"(<=|>=|==|!=|≤|≥|≠|=|<|>)")
_REL_TEX = {"<=": r"\le", ">=": r"\ge", "≤": r"\le", "≥": r"\ge", "==": "=", "!=": r"\ne", "≠": r"\ne", "=": "=", "<": "<", ">": ">"}
_MATH_CHARS = re.compile(r"[\w\s.+\-*/^()=<>≤≥≠,|!πθαβγδλμφρσωτ√²³·×−]+")
_MATH_SIGNAL = re.compile(r"[+\-*/^=<>≤≥≠√²³·×−|]|\b(?:sqrt|cbrt|sin|cos|tan|ln|log|exp|abs)\s*\(|^\s*pi\s*$|\d\s*pi\b|π")

_QUANTITY = re.compile(r"\s*-?\d+(?:\.\d+)?\s+[A-Za-zµΩ°][A-Za-z/^\d·*]*\s*")


def _looks_ascii_math(s: str) -> bool:
    from . import expr as E

    if not _MATH_CHARS.fullmatch(s) or not _MATH_SIGNAL.search(s) or re.fullmatch(r"\s*-?\d+(?:\.\d+)?\s*", s):
        return False
    if _QUANTITY.fullmatch(s):  # "5 m/s", "3.5 cm^2": a number with a unit reads better as text
        return False
    known = set(E.FUNCTIONS) | set(E.ALIASES) | set(E.CONSTANTS) | set(E.GREEK) | {"or", "and"}
    return all(w in known for w in re.findall(r"[A-Za-z]{3,}", s))  # prose (self-esteem, T-cell) stays text


def ascii_to_tex(src: str) -> str | None:
    """Ascii math → LaTeX in the author's form; None when it does not parse."""
    from . import expr as E
    from .cas import _split_top

    try:
        items = []
        for item in _split_top(src):
            parts = _REL_RE.split(item)
            sides = [_tex_node(E.parse(p.strip())) if i % 2 == 0 else _REL_TEX[p] for i, p in enumerate(parts)]
            items.append(" ".join(sides))
        return r",\ ".join(items) if items else None
    except Exception:  # noqa: BLE001 - ExprError / odd input: the caller prints text
        return None


def _tex_num(v: float) -> str:
    import math

    named = {math.pi: r"\pi", math.e: "e", 2 * math.pi: r"\tau"}
    if v in named:
        return named[v]
    return str(int(v)) if float(v).is_integer() else repr(float(v))


def _tex_node(n) -> str:  # noqa: C901 - one case per node kind
    from . import expr as E

    k = n[0]
    if k == "num":
        return _tex_num(n[1])
    if k == "var":
        name = n[1]
        base, _, sub = name.partition("_")
        b = "\\" + base if base in E.GREEK else base if len(base) == 1 else r"\mathit{" + base + "}"
        return b + (f"_{{{sub}}}" if sub else "")
    additive = lambda m: m[0] == "bin" and m[1] in "+-"  # noqa: E731
    wrap = lambda m: rf"\left({_tex_node(m)}\right)"  # noqa: E731
    if k == "neg":
        return "-" + (wrap(n[1]) if additive(n[1]) else _tex_node(n[1]))
    if k == "call":
        fn, args = n[1], n[2]
        a = [_tex_node(x) for x in args]
        if fn == "sqrt":
            return rf"\sqrt{{{a[0]}}}"
        if fn == "cbrt":
            return rf"\sqrt[3]{{{a[0]}}}"
        if fn == "abs":
            return rf"\left|{a[0]}\right|"
        if fn in ("floor", "ceil"):
            l, r = (r"\lfloor", r"\rfloor") if fn == "floor" else (r"\lceil", r"\rceil")
            return rf"\left{l}{a[0]}\right{r}"
        if fn == "log" and len(a) == 2:
            return rf"\log_{{{a[1]}}}\left({a[0]}\right)"
        head = _TEX_NAMED.get(fn) or ("\\" + fn if fn in _TEX_FUNCS else r"\operatorname{" + fn + "}")
        return rf"{head}\left({', '.join(a)}\right)"
    op, a, b = n[1], n[2], n[3]
    if op in "+-":
        rhs = wrap(b) if additive(b) or b[0] == "neg" else _tex_node(b)
        return f"{_tex_node(a)} {op} {rhs}"
    if op == "/":
        return rf"\frac{{{_tex_node(a)}}}{{{_tex_node(b)}}}"
    if op == "*":
        left = wrap(a) if additive(a) else _tex_node(a)
        right = wrap(b) if additive(b) or b[0] == "neg" else _tex_node(b)
        digits = lambda m: m[0] == "num" and _tex_num(m[1])[0].isdigit()  # noqa: E731 - 2·3, not 2·π
        numeric_join = digits(b) or (b[0] == "bin" and b[1] == "^" and digits(b[2]))
        return f"{left} \\cdot {right}" if numeric_join else f"{left} {right}"
    # ^
    base = _tex_node(a) if a[0] == "var" or (a[0] == "num" and a[1] >= 0) else wrap(a)
    return f"{base}^{{{_tex_node(b)}}}"


def answer_html(ans: Any, always_math: bool = False) -> str:
    """One answer for the key: typeset when it is math (same renderer as prompts), escaped text otherwise."""
    from . import expr as E
    from .mathrender import math_html

    if not isinstance(ans, str):
        return _e(ans)
    s = ans.strip()
    if "$" in s:
        return imd(s)
    # \displaystyle: a key's 1/x reads as a full-size fraction, not the tiny inline one
    if E.looks_like_latex(s):
        return math_html(r"\displaystyle " + s)
    if always_math or _looks_ascii_math(s):
        tex = ascii_to_tex(s)
        if tex:
            return math_html(r"\displaystyle " + tex)
    return _e(s)


def _question_html(n: int, q: dict[str, Any], key_inline: bool) -> str:
    kind = q.get("kind")
    pts = q.get("points", 1)
    body = f'<div class="prompt">{md(q.get("prompt_md"))}</div>'
    choices = [c for c in q.get("choices") or [] if isinstance(c, dict)]
    ans = q.get("answer")
    if kind in ("mcq", "multi") and choices:
        shape = "bubble" if kind == "mcq" else "bubble box"
        items = []
        for i, c in enumerate(choices):
            on = key_inline and ((kind == "mcq" and c.get("id") == ans) or (kind == "multi" and isinstance(ans, list) and c.get("id") in ans))
            items.append(f'<li><span class="{shape}{" on" if on else ""}"></span><span class="letter">{LETTERS[i]}.</span>'
                         f'<span>{imd(c.get("md"))}</span></li>')
        if kind == "multi":
            body += '<div class="meta">Select all that apply.</div>'
        body += f'<ul class="choices">{"".join(items)}</ul>'
    elif kind == "truefalse":
        t = key_inline and ans in (True, "true", "True")
        f = key_inline and ans in (False, "false", "False")
        body += (f'<ul class="choices"><li><span class="bubble{" on" if t else ""}"></span><span>True</span></li>'
                 f'<li><span class="bubble{" on" if f else ""}"></span><span>False</span></li></ul>')
    elif kind == "order" and choices:
        body += '<div class="meta">Number the items in order.</div><ul class="choices">' + "".join(
            f'<li><span class="blank" style="min-width:0.35in;margin-right:8pt"></span><span>{imd(c.get("md"))}</span></li>' for c in choices) + "</ul>"
    elif kind == "fill":
        if "___" not in str(q.get("prompt_md") or ""):
            body += '<div>Answer: <span class="blank"></span></div>'
    elif kind == "numeric":
        unit = f'<span class="unit">{_e(q.get("unit"))}</span>' if q.get("unit") else ""
        body += f'<div>Answer: <span class="blank"></span>{unit}</div><div class="workspace" style="height:0.9in"></div>'
    elif kind == "math":
        body += '<div class="workspace" style="height:1.5in"></div><div>Answer: <span class="blank" style="min-width:2.4in"></span></div>'
    elif kind == "short":
        n_lines = 6 if (q.get("points") or 1) >= 4 else 4
        body += '<div class="lines">' + "<div></div>" * n_lines + "</div>"
    else:  # assignment questions (written work)
        h = q.get("space_in") or (2.4 if (q.get("points") or 1) >= 4 else 1.4)
        body += f'<div class="workspace" style="height:{float(h):.2f}in"></div>'
    if key_inline and kind not in ("mcq", "multi", "truefalse"):
        body += f'<div class="ok"><b>Answer:</b> {_answer_text(q)}</div>'
    label = q.get("label") or n
    pts_txt = f'({pts:g} pt{"s" if pts != 1 else ""})' if isinstance(pts, (int, float)) else ""
    return (f'<table class="q"><tr><td class="num">{_e(label)}.</td><td class="body">{body}</td>'
            f'<td class="pts">{pts_txt}</td></tr></table>')


def _key_html(questions: list[dict[str, Any]]) -> str:
    rows = []
    for n, q in enumerate(questions, 1):
        expl = q.get("explanation_md")
        src = q.get("source") or {}
        src_txt = ""
        if isinstance(src, dict) and (src.get("page") or src.get("quote")):
            src_txt = f'<div class="src">Source{" p. " + str(src["page"]) if src.get("page") else ""}' \
                      f'{": “" + _e(src["quote"]) + "”" if src.get("quote") else ""}</div>'
        rows.append(f'<tr><td class="num"><b>{_e(q.get("label") or n)}.</b></td><td>'
                    f'<div class="ans">{_answer_text(q) if q.get("answer") is not None or q.get("expected_md") else "—"}</div>'
                    + (f'<div class="expl">{md(expl)}</div>' if expl else "") + src_txt + "</td></tr>")
    total = sum(float(q.get("points") or 0) for q in questions)
    return f'<section class="key"><h2>Answer key</h2><div class="meta">{len(questions)} questions · {total:g} points</div><table class="keyt">{"".join(rows)}</table></section>'


def _quiz(spec: dict[str, Any], tag: str) -> str:
    qs = [q for q in spec.get("questions") or [] if isinstance(q, dict)]
    if not qs:
        raise ToolError("bad_args", "questions are required for a quiz/test PDF")
    key = spec.get("answer_key") is True
    key_only = spec.get("answer_key") == "only"
    out = [_header(spec, tag)]
    if key_only:
        return "".join(out) + _key_html(qs).replace('class="key"', 'class="key" style="page-break-before:auto"')
    out.append(_namebox(spec, True))
    if spec.get("instructions_md"):
        out.append(f'<div class="instructions">{md(spec["instructions_md"])}</div>')
    total = sum(float(q.get("points") or 0) for q in qs)
    out.append(f'<div class="meta">{len(qs)} questions · {total:g} points</div>')
    out += [_question_html(n, q, key_inline=False) for n, q in enumerate(qs, 1)]
    if key:
        out.append(_key_html(qs))
    return "".join(out)


# ---------------------------------------------------------------------- deck
def _deck(spec: dict[str, Any]) -> str:
    cards = [c for c in spec.get("cards") or [] if isinstance(c, dict)]
    if not cards:
        raise ToolError("bad_args", "cards are required for a deck PDF")
    if (spec.get("layout") or "cards") == "list":
        rows = "".join(f'<tr><td class="i">{i}</td><td class="f">{imd(_front(c))}</td><td>{imd(_back(c))}</td></tr>'
                       for i, c in enumerate(cards, 1))
        return (_header(spec, "Flashcards") + f'<div class="meta">{len(cards)} cards</div>'
                f'<table class="cardlist"><thead><tr><th></th><th>Front</th><th>Back</th></tr></thead><tbody>{rows}</tbody></table>')
    per = 8
    sheets = []
    for start in range(0, len(cards), per):
        chunk = cards[start:start + per]
        chunk += [None] * (per - len(chunk))
        fronts = "".join(f'<div class="card"><span class="side">Front</span><span class="n">{start + i + 1}</span>'
                         f'<div>{imd(_front(c))}</div></div>' if c else '<div class="card empty"></div>'
                         for i, c in enumerate(chunk))
        # backs: swap the two columns of each row so they line up with the fronts when printed double-sided
        mirrored = []
        for r in range(0, per, 2):
            mirrored += [(r + 1, chunk[r + 1]), (r, chunk[r])]
        backs = "".join(f'<div class="card back"><span class="side">Back</span><span class="n">{start + i + 1}</span>'
                        f'<div>{imd(_back(c))}</div></div>' if c else '<div class="card back empty"></div>'
                        for i, c in mirrored)
        sheets.append(f'<div class="sheet">{fronts}</div><div class="sheet">{backs}</div>')
    return "".join(sheets)


def _front(c: dict[str, Any]) -> str:
    import re

    f = str(c.get("front_md") or "")
    if c.get("kind") == "cloze":
        f = re.sub(r"\{\{c\d+::(.*?)(?:::(.*?))?\}\}", lambda m: "[" + (m.group(2) or "…") + "]", f)
    if c.get("kind") == "mcq" and c.get("choices"):
        f += "\n\n" + "\n".join(f"{LETTERS[i]}. {ch.get('md', '')}" for i, ch in enumerate(c["choices"]) if isinstance(ch, dict))
    return f


def _back(c: dict[str, Any]) -> str:
    import re

    if c.get("kind") == "cloze" and not str(c.get("back_md") or "").strip():
        return re.sub(r"\{\{c\d+::(.*?)(?:::(.*?))?\}\}", r"**\1**", str(c.get("front_md") or ""))
    return str(c.get("back_md") or "")


# ---------------------------------------------------------------------- text kinds
def _doc(spec: dict[str, Any], tag: str, name_box: bool) -> str:
    if not str(spec.get("markdown") or "").strip() and not spec.get("questions"):
        raise ToolError("bad_args", "markdown is required")
    out = [_header(spec, tag), _namebox(spec, name_box)]
    if spec.get("instructions_md"):
        out.append(f'<div class="instructions">{md(spec["instructions_md"])}</div>')
    if spec.get("markdown"):
        out.append(md(spec["markdown"]))
    qs = [q for q in spec.get("questions") or [] if isinstance(q, dict)]
    if qs:
        out += [_question_html(n, q, key_inline=False) for n, q in enumerate(qs, 1)]
        if spec.get("answer_key") is True:
            out.append(_key_html(qs))
    return "".join(out)


def _chat(spec: dict[str, Any]) -> str:
    msgs = [m for m in spec.get("messages") or [] if isinstance(m, dict) and str(m.get("content") or "").strip()]
    if not msgs and spec.get("markdown"):
        return _doc(spec, "Chat", False)
    if not msgs:
        raise ToolError("bad_args", "messages (or markdown) are required for a chat PDF")
    out = [_header({**spec, "title": spec.get("title") or "Conversation with Vixi"}, "Chat")]
    for m in msgs:
        role = "user" if m.get("role") == "user" else "assistant"
        who = spec.get("user_label") or "You" if role == "user" else "Vixi"
        at = f' · {_e(m["at"])}' if m.get("at") else ""
        out.append(f'<div class="msg {role}"><div class="who">{_e(who)}{at}</div><div class="bubble-t">{md(m["content"])}</div></div>')
    return "".join(out)


def _resolve_vars(css: str) -> str:
    """Inline the :root custom properties (page margin boxes don't inherit them in every WeasyPrint version)."""
    import re

    root = re.search(r":root\s*\{(.*?)\}", css, re.S)
    if not root:
        return css
    values = dict(re.findall(r"(--[\w-]+)\s*:\s*([^;]+);", root.group(1)))
    for _ in range(3):
        css = re.sub(r"var\((--[\w-]+)\)", lambda m: values.get(m.group(1), m.group(0)), css)
    return css


def build_html(spec: dict[str, Any]) -> str:
    kind = spec.get("kind")
    if kind not in KINDS:
        raise ToolError("bad_args", f"kind must be one of {', '.join(KINDS)}")
    if kind in ("quiz", "test"):
        body = _quiz(spec, "Practice test" if kind == "test" else "Quiz")
    elif kind == "deck":
        body = _deck(spec)
    elif kind == "worksheet":
        body = _doc(spec, "Worksheet", True)
    elif kind == "notes":
        body = _doc(spec, "Notes", False)
    elif kind == "lesson":
        body = _doc(spec, "Lesson plan", False)
    elif kind == "chat":
        body = _chat(spec)
    else:
        body = _doc(spec, spec.get("tag") or "Document", bool(spec.get("name_box")))
    foot = f'"{(spec.get("brand") or "Vixi AI")} · {(spec.get("title") or "").replace(chr(34), "")[:80]}"'
    css = _resolve_vars(CSS.replace("var(--foot)", foot))
    return (f'<!doctype html><html lang="{_e(spec.get("lang") or "en")}"><head><meta charset="utf-8">'
            f'<title>{_e(spec.get("title") or kind)}</title><style>{css}</style></head><body>{body}</body></html>')


def export(spec: dict[str, Any], out: Path) -> dict[str, Any]:
    from weasyprint import HTML
    from weasyprint.urls import URLFetcher

    if out.suffix.lower() not in (".pdf", ".html"):
        raise ToolError("bad_args", "output must end in .pdf or .html")
    doc_html = build_html(spec)
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.suffix.lower() == ".html":
        out.write_text(doc_html, encoding="utf-8")
        return {"ok": True, "path": str(out), "mime": "text/html", "size": out.stat().st_size}
    logging.getLogger("weasyprint").setLevel(logging.ERROR)
    logging.getLogger("fontTools").setLevel(logging.ERROR)
    # Content is model/student-authored: only inline data: images (the math renderer's) may load, never http(s) or file.
    doc = HTML(string=doc_html, base_url=str(out.parent), url_fetcher=URLFetcher(allowed_protocols={"data"})).render()
    doc.metadata.title = str(spec.get("title") or spec.get("kind"))
    doc.metadata.authors = [str(spec.get("brand") or "Vixi AI")]
    doc.metadata.created = date.today().isoformat()
    doc.write_pdf(str(out))
    return {"ok": True, "path": str(out), "mime": "application/pdf", "size": out.stat().st_size, "pages": len(doc.pages)}
