"""Validation, math/chem normalization, and shared schemas for hermes_plugin/edu.py (PY-20)."""
from __future__ import annotations

import json
import math
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from . import edu_client, files
from .edu_client import EduError

QUESTION_KINDS = ("mcq", "multi", "truefalse", "fill", "numeric", "math", "short", "order")
CARD_KINDS = ("basic", "cloze", "mcq", "image")
LEVELS = ("middle", "high", "college", "grad", "pro")
ACTIVITIES = ("notes", "cards", "quiz", "test", "tutor")
UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
LINK_KINDS = {"quiz", "deck", "notes", "test", "plan", "set", "assignment", "batch"}
# Every result that hands back card markdown starts its `next` with this (fix spec edu-agent-cards A4): a link on its own
# line becomes the card exactly there; an inline link still gets its card after the paragraph.
CARD = "Put `markdown` on its own line in your reply (it becomes a live card there); don't repeat what the card shows."


class Invalid(ValueError):
    """A validation problem the model can fix; the message names the field."""


# ---------------------------------------------------------------------- small helpers
def _ok(**kw: Any) -> str:
    return edu_client.dumps({"ok": True, **kw})


def _err(code: str, message: str, **extra: Any) -> str:
    return edu_client.dumps({"ok": False, "error": {"code": code, "message": message, **extra}})


def _str(v: Any, where: str, maxlen: int, *, required: bool = False) -> str | None:
    if v is None or (isinstance(v, str) and not v.strip() and not required):
        if required:
            raise Invalid(f"{where} is required")
        return None
    if not isinstance(v, str):
        raise Invalid(f"{where} must be a string")
    if required and not v.strip():
        raise Invalid(f"{where} is required")
    if len(v) > maxlen:
        raise Invalid(f"{where} is longer than {maxlen} characters")
    return v


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _id(v: Any) -> str | None:
    return v.strip() if isinstance(v, str) and v.strip() else None


def link(kind: str, oid: str, title: str) -> str:
    label = re.sub(r"[\[\]\n]+", " ", title or kind).strip() or kind
    return f"[{label}](tavix-{kind}:{oid})"


def _card_md(res: dict[str, Any], kind: str, title: str) -> str:
    md = res.get("cardMarkdown")
    if isinstance(md, str) and f"tavix-{kind}:" in md:
        return md
    return link(kind, str(res.get("id")), title)


def _math_balanced(text: str, where: str) -> list[str]:
    """Warnings for LaTeX that will not render: unbalanced $$ / $ / braces / environments."""
    warn: list[str] = []
    t = re.sub(r"\\\$", "", text or "")
    t = re.sub(r"```.*?```|`[^`]*`", "", t, flags=re.S)
    if t.count("$$") % 2:
        warn.append(f"{where}: unbalanced $$ (display math)")
    if (t.replace("$$", "").count("$")) % 2:
        warn.append(f"{where}: odd number of $ (inline math); escape a literal dollar as \\$")
    depth = 0
    for ch in re.sub(r"\\[{}]", "", t):
        depth += ch == "{"
        depth -= ch == "}"
        if depth < 0:
            break
    if depth:
        warn.append(f"{where}: unbalanced braces in LaTeX")
    for env in set(re.findall(r"\\begin\{(\w+\*?)\}", t)):
        if t.count(f"\\begin{{{env}}}") != t.count(f"\\end{{{env}}}"):
            warn.append(f"{where}: \\begin{{{env}}} without a matching \\end")
    return warn


_ELEMENTS = frozenset("""
H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo
Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl
Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og
""".split())
_CHEM_SUB = r"(?:_(\d+)|_\{(\d+)\})?"
_CHEM_GROUP = re.compile(r"([A-Z][a-z]?)" + _CHEM_SUB + r"|\(((?:[A-Z][a-z]?(?:_\d+|_\{\d+\})?)+)\)" + _CHEM_SUB)
_CHEM_CHARGE = re.compile(r"\^(?:\{(\d*[+-])\}|([+-]))")
_CHEM_STATE = re.compile(r"\s*(?:_?\{?\\(?:text|mathrm)\{\s*\((aq|s|l|g)\)\s*\}\}?|\((aq|s|l|g)\))")
_CHEM_SEP = re.compile(r"\s*(\\longrightarrow|\\rightleftharpoons|\\rightarrow|\\to(?![a-zA-Z])|->|=|\+)\s*")
_CHEM_ARROWS = {r"\longrightarrow": "->", r"\rightarrow": "->", r"\to": "->", "->": "->", r"\rightleftharpoons": "<=>", "=": "="}
_MATH_SPAN = re.compile(r"(?<!\\)\$\$(.+?)(?<!\\)\$\$|(?<!\\)\$([^$\n]+?)(?<!\\)\$", re.S)


def _chem_species(t: str, i: int) -> tuple[str, int, int, bool, bool] | None:
    """One species at t[i:] → (mhchem text, end, element groups, has a chemistry marker, looks like a product of
    variables), or None. Markers are subscripts, charges and states; a leading coefficient is not one (2BC is maths).
    "Variable-like" is ≥ 2 one-letter groups all with the same subscript (P_2V_2), which reads as physics."""
    out, groups, marker, subs, short = "", 0, False, [], True
    m = re.match(r"(\d+)\s*", t[i:])
    if m:
        out, i = m.group(1), i + m.end()
    while i < len(t):
        g = _CHEM_GROUP.match(t, i)
        if not g:
            break
        if g.group(1):
            syms, sub = [g.group(1)], g.group(2) or g.group(3)
            out += g.group(1)
        else:
            inner = g.group(4)
            syms, sub = re.findall(r"[A-Z][a-z]?", inner), g.group(5) or g.group(6)
            for n in re.findall(r"_\{?(\d+)\}?", inner):
                if int(n) < 2:
                    return None
            marker, short = marker or "_" in inner, False
            out += "(" + re.sub(r"_\{?(\d+)\}?", r"\1", inner) + ")"
        if any(x not in _ELEMENTS for x in syms):
            return None
        if sub is not None:
            if int(sub) < 2:
                return None
            out += sub
            marker = True
        subs.append(sub)
        short = short and len(syms[0]) == 1 and len(syms) == 1
        groups += 1
        i = g.end()
    if not groups:
        return None
    c = _CHEM_CHARGE.match(t, i)
    if c:
        out += "^{" + (c.group(1) or c.group(2)) + "}"
        i, marker = c.end(), True
    st = _CHEM_STATE.match(t, i)
    if st:
        out += "(" + (st.group(1) or st.group(2)) + ")"
        i, marker = st.end(), True
    varlike = groups >= 2 and short and subs[0] is not None and len(set(subs)) == 1 and not c and not st
    return out, i, groups, marker, varlike


def _chem_expr(body: str) -> str | None:
    """`6CO_2 + 6H_2O \\rightarrow …` written as math variables → the mhchem body, or None when it isn't chemistry.
    Narrow on purpose: every capital is an element, subscripts are ≥ 2, at least one species has two or more element
    groups, and there is either a reaction arrow with a `+` or a marker, or a marker (subscript, charge, state; never a
    bare coefficient) without one. So maths like P_1V_1 = P_2V_2, P_2V_2, S_2 = S_3, S_2 \to S_3, V \to W, H \to K,
    2BC, 3BC + 2CB, P = IV or H_0 is never touched."""
    t = re.sub(r"\\[,;:! ]|~", " ", body).strip()
    if not t or not re.match(r"[\d(A-Z]", t):
        return None
    parts, i, arrow, plus, multi, marker, varlike = [], 0, False, False, False, False, False
    while True:
        sp = _chem_species(t, i)
        if not sp:
            return None
        text, i, groups, mk, vl = sp
        parts.append(text)
        multi, marker, varlike = multi or groups >= 2, marker or mk, varlike or vl
        if i >= len(t):
            break
        sep = _CHEM_SEP.match(t, i)
        if not sep or sep.end() >= len(t):
            return None
        op = sep.group(1)
        if op == "+":
            parts.append("+")
            plus = True
        else:
            parts.append(_CHEM_ARROWS[op])
            arrow = arrow or op != "="
        i = sep.end()
    if not multi or (not arrow and varlike):
        return None
    if not (marker or (arrow and plus)):
        return None
    return " ".join(parts)


def _chem_upright(md: str, where: str = "") -> tuple[str, list[str]]:
    """Rewrites `$…$` / `$$…$$` spans (outside code) that are wholly a chemical formula or equation written as math
    variables (italic C·O) to mhchem `\\ce{…}`, so they print upright. Display fields only, never answers (CAS)."""
    warns: list[str] = []
    if not md or "$" not in md:
        return md, warns

    def fix(m: re.Match[str]) -> str:
        dbl = m.group(1) is not None
        body = m.group(1) if dbl else m.group(2)
        if "\\ce{" in body or "\\pu{" in body:
            return m.group(0)
        ce = _chem_expr(body)
        if ce is None:
            return m.group(0)
        warns.append(f"{where + ': ' if where else ''}wrote {body.strip()} as \\ce{{{ce}}}; use \\ce{{}} for chemistry")
        d = "$$" if dbl else "$"
        return f"{d}\\ce{{{ce}}}{d}"

    parts = re.split(r"(```.*?```|`[^`\n]*`)", md, flags=re.S)
    return "".join(p if k % 2 else _MATH_SPAN.sub(fix, p) for k, p in enumerate(parts)), warns


_QUESTION_PREFIX = re.compile(r"^(?:q(?:u(?:estion)?)?\.?|#)\s*[.:)\-]?\s*(?=\d)", re.I)


def _question_label(raw: str) -> str:
    """Bare question label ("Q1" / "Question 2a" / "#3" → "1" / "2a" / "3"); mirrors questionLabel in
    packages/protocol/src/edu.ts. The app adds its own localized prefix."""
    s = (raw or "").strip()
    return _QUESTION_PREFIX.sub("", s) or s


def _source(v: Any, where: str) -> dict[str, Any] | None:
    if v is None:
        return None
    if not isinstance(v, dict) or not _id(v.get("sourceId") or v.get("source_id")):
        raise Invalid(f"{where} must be {{sourceId, page?, quote?}}")
    out: dict[str, Any] = {"sourceId": _id(v.get("sourceId") or v.get("source_id"))}
    if v.get("page") is not None:
        if not isinstance(v["page"], int) or isinstance(v["page"], bool) or v["page"] < 0:
            raise Invalid(f"{where}.page must be a page number")
        out["page"] = v["page"]
    q = _str(v.get("quote"), f"{where}.quote", 500)
    if q:
        out["quote"] = q
    return out


def _tmp_json(data: Any) -> str:
    with tempfile.NamedTemporaryFile("w", suffix=".json", dir=files._tmp_root(), delete=False, encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False)
    return fh.name


def toolkit(op: str, spec: dict[str, Any], out: Path | None = None, timeout: float = 300) -> dict[str, Any]:
    """``hermes-files edu <op> --spec … [--out …]``."""
    path = _tmp_json(spec)
    try:
        args = ["edu", op, "--spec", path] + (["--out", str(out)] if out else [])
        return files.run_toolkit(args, timeout=timeout)
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def share(path: str, title: str | None, session_id: Any) -> dict[str, Any]:
    params: dict[str, Any] = {"path": path}
    if title:
        params["title"] = title
    res = json.loads(files.handle_share(params, session_id=session_id))
    return res


def _out_path(stem: str, ext: str) -> Path:
    return files._default_out(None, ext, files._slug(stem) or "tavix")


def _cl() -> Any:
    return edu_client.get()


def _guarded(fn: Callable[..., str]) -> Callable[..., str]:
    def handler(params: Any, **kwargs: Any) -> str:
        try:
            return fn(params if isinstance(params, dict) else {}, **kwargs)
        except Invalid as e:
            return _err("invalid", str(e))
        except EduError as e:
            return edu_client.dumps(e.to_dict())
    handler.__name__ = getattr(fn, "__name__", "handler")
    return handler


# ---------------------------------------------------------------------- shared JSON schema fragments
_MD = ("Markdown; math in LaTeX: $…$ inline, $$…$$ display (never Unicode-art math). Chemistry with mhchem: "
       "$\\ce{6CO2 + 6H2O -> C6H12O6 + 6O2}$, never CO_2 as math variables.")
SOURCE_SCHEMA = {
    "type": "object", "description": "Where this came from (a passage returned by study_search).",
    "properties": {"sourceId": {"type": "string"}, "page": {"type": "integer", "minimum": 0},
                   "quote": {"type": "string", "maxLength": 500, "description": "Short verbatim quote."}},
    "required": ["sourceId"],
}
# no `required` here: the bridge rejects a whole quiz for one choice written {text_md}/{text} (owner-style runs 2026-11-23:
# three failed make_quiz calls in a row); _choices accepts those aliases and names what is still missing.
CHOICE_SCHEMA = {"type": "object", "properties": {"id": {"type": "string", "maxLength": 16, "description": "Short id: a, b, c…"},
                                                  "md": {"type": "string", "maxLength": 2000}}}
QUESTION_SCHEMA = {
    "type": "object",
    "description": (
        "One quiz question (protocol QuizQuestion). Per kind: mcq → choices (2-6) + answer = the correct choice id; "
        "multi → choices + answer = list of correct ids; truefalse → answer true/false; fill → answer string (+ accept "
        "variants), put ___ in the prompt where the blank goes; numeric → answer number (+ tolerance, unit) and "
        "check_expr; math → answer = expression in ascii math the apps can parse (3x^2 + 2x, sqrt(2)/2, (x+1)/(x-1), "
        "'x = 2, x = -2' for several roots) and check_expr; short → expected_md (+ rubric_md), graded by a model; "
        "order → choices listed in any order + answer = ids in the correct order."),
    "properties": {
        "id": {"type": "string", "maxLength": 40, "description": "Optional; q1, q2… by default."},
        "kind": {"type": "string", "enum": list(QUESTION_KINDS)},
        "prompt_md": {"type": "string", "maxLength": 8000, "description": "The question (required). " + _MD},
        "points": {"type": "number", "minimum": 0, "description": "Default 1."},
        "topic": {"type": "string", "maxLength": 120, "description": "Topic key for mastery tracking, e.g. 'chain rule'."},
        "choices": {"type": "array", "items": CHOICE_SCHEMA, "maxItems": 12},
        "answer": {"description": "The key (see kinds). Stripped before students see the quiz.",
                   "anyOf": [{"type": "string"}, {"type": "number"}, {"type": "boolean"},
                             {"type": "array", "items": {"type": "string"}}]},
        "check_expr": {"type": "string", "description": (
            "numeric/math only: an independent expression SymPy evaluates to confirm the key, e.g. "
            "'integrate(x^2, (x, 0, 3))', 'diff(sin(x^2), x)', '\\\\int_0^3 x^2 dx', 'solve(x^2-5x+6, x)' → write "
            "the roots as '2, 3'. A mismatch is reported back and nothing is saved.")},
        "tolerance": {"type": "number", "minimum": 0, "description": "numeric: accepted absolute error."},
        "unit": {"type": "string", "maxLength": 24},
        "accept": {"type": "array", "items": {"type": "string", "maxLength": 200}, "maxItems": 20},
        "expected_md": {"type": "string", "maxLength": 4000, "description": "short: model answer."},
        "rubric_md": {"type": "string", "maxLength": 4000, "description": "short: what earns credit."},
        "explanation_md": {"type": "string", "maxLength": 8000, "description": "Shown after answering. " + _MD},
        "source": SOURCE_SCHEMA,
        "difficulty": {"type": "integer", "enum": [1, 2, 3]},
    },
    # Nothing is a hard schema requirement: upstream's tool_call validates deferred calls locally and would reject a whole
    # quiz for one item that says `question` instead of `prompt_md` or leaves out `kind`. The handler accepts those
    # aliases, infers the kind from the shape, and still names a missing field precisely (fix spec edu-agent-cards C3).
}
CARD_SCHEMA = {
    "type": "object",
    "description": ("One flashcard. basic: front_md question/term, back_md answer. cloze: front_md with "
                    "{{c1::hidden text}} (back_md optional). mcq: front_md + choices, back_md names the answer."),
    "properties": {
        "kind": {"type": "string", "enum": list(CARD_KINDS)},
        "front_md": {"type": "string", "maxLength": 4000, "description": "Required."},
        "back_md": {"type": "string", "maxLength": 8000, "description": "Required except for cloze."},
        "choices": {"type": "array", "items": CHOICE_SCHEMA, "maxItems": 8},
        "tags": {"type": "array", "items": {"type": "string", "maxLength": 60}, "maxItems": 20},
        "source": SOURCE_SCHEMA,
    },
    "required": [],
}
PLAN_ITEM_SCHEMA = {
    "type": "object",
    "properties": {
        "title": {"type": "string", "maxLength": 200},
        "activity": {"type": "string", "enum": list(ACTIVITIES)},
        "minutes": {"type": "integer", "minimum": 5, "maximum": 480},
        "at": {"type": "string", "description": "ISO date or date-time (user's timezone offset), e.g. 2026-10-20T17:00:00-04:00."},
        "topicKeys": {"type": "array", "items": {"type": "string"}},
        "ref": {"type": "string", "description": "Optional tavix id of the deck/quiz/notes to use."},
    },
    "required": ["title", "activity", "minutes"],
}
ASSIGNMENT_Q_SCHEMA = {
    "type": "object",
    "properties": {
        "id": {"type": "string", "maxLength": 40}, "label": {"type": "string", "maxLength": 40,
                                                               "description": "Bare question number as printed: 1, 2a, 3(ii). No 'Q' prefix (the app adds it)."},
        "prompt_md": {"type": "string", "maxLength": 8000}, "points": {"type": "number", "minimum": 0},
        "expected_md": {"type": "string", "maxLength": 8000, "description": "Expected answer / worked solution (teacher only)."},
        "topic": {"type": "string", "maxLength": 120},
    },
    "required": ["prompt_md", "points"],
}
RUBRIC_SCHEMA = {
    "type": "object",
    "description": ("A rubric item for one question. Deduction-style: the question starts at full points and items take "
                    "points off (points < 0). Credit-style: starts at 0 and items add points (points > 0)."),
    "properties": {
        "question_id": {"type": "string"}, "label": {"type": "string", "maxLength": 200},
        "points": {"type": "number"}, "kind": {"type": "string", "enum": ["deduction", "credit"]},
        "description": {"type": "string", "maxLength": 2000},
    },
    "required": ["question_id", "label", "points", "kind"],
}
GRAPH_SPEC_SCHEMA = {
    "type": "object",
    "description": (
        "GraphSpec v1. Expressions are ascii math: + - * / ^, implicit multiplication (2x, 3sin(x)), pi, e, "
        "sin cos tan asin acos atan sinh cosh tanh exp ln (natural) log (base 10) sqrt abs floor ceil sign min max; "
        "slider names may appear in any expression."),
    "properties": {
        "version": {"type": "integer", "enum": [1]},
        "title": {"type": "string", "maxLength": 120},
        "x": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2, "description": "[xmin, xmax], default [-10, 10]"},
        "y": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2, "description": "[ymin, ymax], default auto"},
        "grid": {"type": "boolean"}, "axes": {"type": "boolean"},
        "items": {"type": "array", "minItems": 1, "maxItems": 24, "items": {
            "type": "object",
            "description": (
                "kind fn {expr in x, domain?, dashed?} · param {x, y in t, t:[t0,t1]} · polar {r in theta, theta?} · "
                "point {x, y numbers or expressions} · segment|vector {from:[x,y], to:[x,y]} · "
                "ineq {expr in x, op <,<=,>,>=} shades y op expr · vline {x}. All take color? and label?. Not for data "
                "charts (bars, lines, pies of values): write a ```chart block (see craft/formatting)."),
            # kind is NOT required or enum-checked here: a bridge-side schema reject cost two wasted calls on every plot
            # of sin(x) (owner chats, 2026-11-23: items[1] missing kind, then kind "function"). _norm_graph_spec fixes
            # the usual slips (type/function/curve, a missing kind) and the card's own validator names what is left.
            "properties": {"kind": {"type": "string", "description": "fn, param, polar, point, segment, vector, ineq or vline"}}}},
        "sliders": {"type": "array", "maxItems": 8, "items": {"type": "object", "properties": {
            "name": {"type": "string"}, "min": {"type": "number"}, "max": {"type": "number"},
            "step": {"type": "number"}, "value": {"type": "number"}}, "required": ["name", "min", "max", "value"]}},
    },
    "required": ["items"],
}


# ---------------------------------------------------------------------- validation (mirrors packages/protocol/src/edu.ts)
def _choices(v: Any, where: str, lo: int = 2) -> list[dict[str, str]]:
    if not isinstance(v, list) or len(v) < lo:
        raise Invalid(f"{where} needs at least {lo} choices")
    if len(v) > 12:
        raise Invalid(f"{where}: at most 12 choices")
    out, seen = [], set()
    for i, c in enumerate(v):
        if isinstance(c, str):
            c = {"id": "abcdefghijkl"[i], "md": c}
        if not isinstance(c, dict):
            raise Invalid(f"{where}[{i}] must be {{id, md}}")
        c = dict(c)
        _alias(c, "md", "text_md", "text", "label", "value", "option", "content")
        c.setdefault("id", "abcdefghijkl"[i])
        cid = _str(c.get("id"), f"{where}[{i}].id", 16, required=True)
        if cid in seen:
            raise Invalid(f"{where}: duplicate choice id {cid!r}")
        seen.add(cid)
        out.append({"id": cid, "md": _str(c.get("md"), f"{where}[{i}].md", 2000, required=True)})
    return out


def _choice_id(choices: list[dict[str, str]], v: Any) -> str | None:
    if isinstance(v, int) and not isinstance(v, bool) and 0 <= v < len(choices):
        return choices[v]["id"]   # a position (0-based), how models often write the key
    if not isinstance(v, str):
        return None
    for c in choices:
        if c["id"] == v:
            return c["id"]
    for c in choices:
        if c["id"].lower() == v.strip().lower() or c["md"].strip().lower() == v.strip().lower():
            return c["id"]
    return None


def _alias(d: dict[str, Any], canonical: str, *names: str, where: str = "") -> list[str]:
    """Fills a missing/empty ``canonical`` field from the first non-empty near-miss name (popped) and returns a warning
    so the model learns the real field name. ``d`` is changed in place."""
    cur = d.get(canonical)
    if cur is not None and not (isinstance(cur, str) and not cur.strip()):
        return []
    for n in names:
        v = d.get(n)
        if v is None or (isinstance(v, str) and not v.strip()):
            continue
        d[canonical] = d.pop(n)
        return [f"{where}: used {n} for {canonical}" if where else f"used {n} for {canonical}"]
    return []


def validate_question(q: Any, n: int) -> tuple[dict[str, Any], str | None, list[str]]:
    """→ (protocol QuizQuestion, check_expr, warnings)."""
    w = f"questions[{n}]"
    if not isinstance(q, dict):
        raise Invalid(f"{w} must be an object")
    q = dict(q)
    aliased = (_alias(q, "prompt_md", "prompt", "question", "text", where=w)
               + _alias(q, "explanation_md", "explanation", where=w) + _alias(q, "expected_md", "expected", where=w))
    aliased += _alias(q, "choices", "options", "answers", where=w)
    kind = q.get("kind")
    if kind not in QUESTION_KINDS:
        if kind in (None, "") or str(kind).lower().replace("-", "").replace("_", "") in ("multiplechoice", "multichoice", "choice"):
            kind = ("multi" if isinstance(q.get("answer"), list) else "mcq") if q.get("choices") else \
                   "truefalse" if isinstance(q.get("answer"), bool) else "short" if q.get("expected_md") else kind
        if kind == "mcq" and isinstance(q.get("answer"), list):
            kind = "multi"
        if kind not in QUESTION_KINDS:
            raise Invalid(f"{w}.kind must be one of {', '.join(QUESTION_KINDS)}")
        q["kind"] = kind
    out: dict[str, Any] = {"id": _str(q.get("id"), f"{w}.id", 40) or f"q{n + 1}", "kind": kind,
                           "prompt_md": _str(q.get("prompt_md"), f"{w}.prompt_md", 8000, required=True)}
    pts = q.get("points", 1)
    if not _num(pts) or pts < 0:
        raise Invalid(f"{w}.points must be a number ≥ 0")
    out["points"] = pts
    for k, lim in (("topic", 120), ("unit", 24), ("expected_md", 4000), ("rubric_md", 4000), ("explanation_md", 8000)):
        v = _str(q.get(k), f"{w}.{k}", lim)
        if v:
            out[k] = v
    if q.get("difficulty") is not None:
        if q["difficulty"] not in (1, 2, 3):
            raise Invalid(f"{w}.difficulty must be 1, 2 or 3")
        out["difficulty"] = q["difficulty"]
    src = _source(q.get("source"), f"{w}.source")
    if src:
        out["source"] = src
    ans = q.get("answer")
    warns = aliased + _math_balanced(out["prompt_md"], f"{w}.prompt_md") + _math_balanced(out.get("explanation_md", ""), f"{w}.explanation_md")
    if kind in ("mcq", "multi", "order"):
        out["choices"] = _choices(q.get("choices"), f"{w}.choices")
    if kind == "mcq":
        cid = _choice_id(out["choices"], ans)
        if cid is None:
            raise Invalid(f"{w}.answer must be the id of the correct choice ({', '.join(c['id'] for c in out['choices'])})")
        out["answer"] = cid
    elif kind == "multi":
        if isinstance(ans, str):
            ans = [a for a in re.split(r"\s*,\s*", ans) if a]
        if not isinstance(ans, list) or not ans:
            raise Invalid(f"{w}.answer must list the correct choice ids")
        ids = [_choice_id(out["choices"], a) for a in ans]
        if None in ids:
            raise Invalid(f"{w}.answer has ids that are not choices")
        out["answer"] = list(dict.fromkeys(ids))
    elif kind == "order":
        ids = [c["id"] for c in out["choices"]]
        if ans is None:
            ans = ids
        if not isinstance(ans, list) or sorted(_choice_id(out["choices"], a) or "?" for a in ans) != sorted(ids):
            raise Invalid(f"{w}.answer must list every choice id exactly once, in the correct order")
        out["answer"] = [_choice_id(out["choices"], a) for a in ans]
    elif kind == "truefalse":
        if isinstance(ans, str) and ans.strip().lower() in ("true", "false"):
            ans = ans.strip().lower() == "true"
        if not isinstance(ans, bool):
            raise Invalid(f"{w}.answer must be true or false")
        out["answer"] = ans
    elif kind == "fill":
        if not isinstance(ans, str) or not ans.strip():
            raise Invalid(f"{w}.answer must be the expected text")
        out["answer"] = ans.strip()[:2000]
        acc = q.get("accept")
        if acc is not None:
            if not isinstance(acc, list) or len(acc) > 20 or not all(isinstance(a, str) and len(a) <= 200 for a in acc):
                raise Invalid(f"{w}.accept must be up to 20 strings")
            out["accept"] = acc
    elif kind == "numeric":
        if isinstance(ans, str):
            try:
                ans = float(ans.replace(",", "")) if not re.search(r"[a-zA-Z/^(]", ans) else ans
            except ValueError:
                pass
        if not _num(ans) and not (isinstance(ans, str) and ans.strip()):
            raise Invalid(f"{w}.answer must be a number")
        out["answer"] = int(ans) if _num(ans) and float(ans).is_integer() and abs(ans) < 1e15 else ans
        tol = q.get("tolerance")
        if tol is not None:
            if not _num(tol) or tol < 0:
                raise Invalid(f"{w}.tolerance must be a number ≥ 0")
            out["tolerance"] = tol
    elif kind == "math":
        if not isinstance(ans, str) or not ans.strip():
            raise Invalid(f"{w}.answer must be an expression string")
        out["answer"] = ans.strip()
    elif kind == "short":
        if not out.get("expected_md"):
            if isinstance(ans, str) and ans.strip():
                out["expected_md"] = ans.strip()[:4000]
            else:
                raise Invalid(f"{w}: short questions need expected_md (a model answer)")
    # Display fields only: chemistry typed as math variables prints upright as \ce{}. Answers stay as written (CAS).
    for k in ("prompt_md", "explanation_md"):
        if out.get(k):
            out[k], cw = _chem_upright(out[k], f"{w}.{k}")
            warns += cw
    for j, c in enumerate(out.get("choices") or []):
        c["md"], cw = _chem_upright(c["md"], f"{w}.choices[{j}].md")
        warns += cw
    chk = q.get("check_expr")
    chk = chk.strip() if isinstance(chk, str) and chk.strip() and kind in ("numeric", "math") else None
    if kind in ("numeric", "math") and not chk:
        warns.append(f"{w}: no check_expr, so the key was format-checked but not recomputed")
    if not out.get("explanation_md") and kind != "short":
        warns.append(f"{w}: add explanation_md so students learn from mistakes")
    return out, chk, warns


def validate_card(c: Any, n: int, warnings: list[str] | None = None) -> dict[str, Any]:
    """→ protocol card. Near-miss field names (front/back/question/answer…) are accepted; a note is appended to
    ``warnings`` when given."""
    w = f"cards[{n}]"
    if not isinstance(c, dict):
        raise Invalid(f"{w} must be an object")
    c = dict(c)
    aliased = (_alias(c, "front_md", "front", "question", "term", "prompt", where=w)
               + _alias(c, "back_md", "back", "answer", "definition", where=w))
    if warnings is not None:
        warnings.extend(aliased)
    kind = c.get("kind") or "basic"
    if kind not in CARD_KINDS:
        raise Invalid(f"{w}.kind must be one of {', '.join(CARD_KINDS)}")
    out: dict[str, Any] = {"kind": kind, "front_md": _str(c.get("front_md"), f"{w}.front_md", 4000, required=True),
                           "back_md": _str(c.get("back_md"), f"{w}.back_md", 8000) or ""}
    if kind == "cloze":
        if not re.search(r"\{\{c\d+::.+?\}\}", out["front_md"]):
            raise Invalid(f"{w}: cloze cards hide text as {{{{c1::text}}}} in front_md")
    elif not out["back_md"].strip():
        raise Invalid(f"{w}.back_md is required")
    if kind == "mcq":
        out["choices"] = _choices(c.get("choices"), f"{w}.choices")
    tags = c.get("tags")
    if tags is not None:
        if not isinstance(tags, list) or len(tags) > 20 or not all(isinstance(t, str) and len(t) <= 60 for t in tags):
            raise Invalid(f"{w}.tags must be up to 20 short strings")
        out["tags"] = tags
    src = _source(c.get("source"), f"{w}.source")
    if src:
        out["source"] = src
    return out


def _iso(v: Any, where: str) -> str:
    if not isinstance(v, str) or not v.strip():
        raise Invalid(f"{where} must be an ISO date or date-time")
    s = v.strip()
    try:
        datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        raise Invalid(f"{where} {s!r} is not an ISO date or date-time (e.g. 2026-10-20 or 2026-10-20T17:00:00-04:00)") from None
    return s


def _iso_dt(v: Any, where: str) -> str:
    """Control wants a full date-time with offset: a date becomes midnight UTC, a naive time is read as UTC."""
    s = _iso(v, where)
    if "T" not in s and " " not in s:
        return s + "T00:00:00Z"
    d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d.isoformat() if d.tzinfo else d.replace(tzinfo=timezone.utc).isoformat()


def _dt(s: str) -> datetime:
    d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)

