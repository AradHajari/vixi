"""mhchem ``\\ce{…}`` / ``\\pu{…}`` → plain TeX, so the offline math renderers (ziamath, mathtext) can typeset
common chemistry. Neither renderer knows mhchem, so ``mathrender`` expands these macros first.

Covered (the everyday subset of mhchem):
* formulas: ``H2O`` → H₂O, ``(NH4)2SO4``, ``[Cu(NH3)4]^2+``, ``CuSO4*5H2O`` / ``CuSO4.5H2O`` (hydrate dot);
* charges: ``Na+``, ``Cl-``, ``SO4^2-``, ``Fe^{3+}``, ``NH4+``, ``e-``, oxidation states ``Fe^{II}``;
* stoichiometric coefficients ``2H2``, ``1/2O2``, ``0.5 O2``;
* states ``(s) (l) (g) (aq)`` and the gas/precipitate marks ``^`` / ``v`` as separate tokens;
* arrows ``->``, ``<-``, ``<->``, ``<=>``, ``<=>>``, ``<<=>``, with conditions ``->[\\Delta]`` / ``->[{H2O}][{heat}]``;
* ``+`` between species, ``=`` and ``\\pu{25 kJ/mol}`` units.

Anything it can't read is kept as upright text, so a formula is never lost.
"""
from __future__ import annotations

import re

ARROWS = {
    "<=>>": r"\rightleftharpoons", "<<=>": r"\rightleftharpoons", "<=>": r"\rightleftharpoons",
    "<->": r"\leftrightarrow", "->": r"\rightarrow", "<-": r"\leftarrow", "=": "=",
}
_ARROW_RE = re.compile(r"(<=>>|<<=>|<=>|<->|->|<-)(?:\[([^\]]*)\])?(?:\[([^\]]*)\])?")
_STATE_RE = re.compile(r"\((?:s|l|g|aq|cr|sln)\)")
_COEF_RE = re.compile(r"(\d+/\d+|\d*\.\d+|\d+)(?=\s*[A-Z(\[])")
_CHARGE_RE = re.compile(r"\^\{([^{}]*)\}|\^(\d*[+-]+|[IVX]+|\d+)")


def find_macro(text: str, name: str, start: int = 0) -> tuple[int, int, str] | None:
    """(start, end, body) of the next ``\\name{…}`` with balanced braces, or None (also when it never closes)."""
    i = text.find("\\" + name + "{", start)
    while i >= 0 and i > 0 and text[i - 1] == "\\":  # an escaped backslash: not the macro
        i = text.find("\\" + name + "{", i + 1)
    if i < 0:
        return None
    open_at = i + len(name) + 1
    depth = 0
    for j in range(open_at, len(text)):
        if text[j] == "{":
            depth += 1
        elif text[j] == "}":
            depth -= 1
            if depth == 0:
                return i, j + 1, text[open_at + 1:j]
    return None


def expand(tex: str) -> str:
    """Replaces every ``\\ce{…}`` and ``\\pu{…}`` in a TeX string with plain TeX."""
    for name, fn in (("ce", ce_to_tex), ("pu", pu_to_tex)):
        pos = 0
        while (m := find_macro(tex, name, pos)) is not None:
            s, e, body = m
            rep = "{" + fn(body) + "}"
            tex = tex[:s] + rep + tex[e:]
            pos = s + len(rep)
    return tex


def has_macro(tex: str) -> bool:
    return "\\ce{" in tex or "\\pu{" in tex


def pu_to_tex(body: str) -> str:
    """``\\pu{25 kJ/mol}`` → number + upright unit (``.`` or ``*`` between units → a thin dot)."""
    m = re.match(r"\s*([-+]?[\d.,]+(?:\s*[eE][-+]?\d+)?)?\s*(.*)$", body, re.S)
    num, unit = (m.group(1) or "").strip(), (m.group(2) or "").strip()
    out = []
    if num:
        mant, _, exp = num.replace(" ", "").partition("e") if "e" in num.lower() else (num, "", "")
        out.append(mant.replace(",", "{,}") + (rf"\times 10^{{{exp}}}" if exp else ""))
    if unit:
        u = re.sub(r"\s*[.*]\s*", r"\\cdot{}", unit)
        u = re.sub(r"\^(-?\d+)", r"^{\1}", u)
        out.append(r"\,\mathrm{" + u.replace(" ", r"\ ") + "}")
    return "".join(out) or r"\mathrm{" + _text(body) + "}"


def ce_to_tex(body: str) -> str:
    """One ``\\ce{…}`` argument → TeX."""
    body = body.strip()
    out: list[str] = []
    i = 0
    for m in _ARROW_RE.finditer(body):
        out.append(_side(body[i:m.start()]))
        out.append(_arrow(m.group(1), m.group(2), m.group(3)))
        i = m.end()
    out.append(_side(body[i:]))
    return " ".join(x for x in out if x).strip()


def _arrow(op: str, above: str | None, below: str | None) -> str:
    sym = ARROWS[op]
    if above is None and below is None:
        return sym
    def cond(c: str | None) -> str:
        c = (c or "").strip()
        if not c:
            return ""
        if c.startswith("{") and c.endswith("}"):  # mhchem: {…} is a formula
            return ce_to_tex(c[1:-1])
        if c.startswith("$") and c.endswith("$"):
            return c[1:-1]
        return c if c.startswith("\\") else r"\text{" + _text(c) + "}"
    a, b = cond(above), cond(below)
    if b:
        return rf"\underset{{{b}}}{{\overset{{{a}}}{{{sym}}}}}" if a else rf"\underset{{{b}}}{{{sym}}}"
    return rf"\overset{{{a}}}{{{sym}}}"


def _side(text: str) -> str:
    """A reaction side: species separated by ' + ' (a '+' with spaces), '=' or spaces."""
    parts = re.split(r"(\s\+\s|\s=\s)", f" {text.strip()} ")
    out = []
    for p in parts:
        if p in (" + ", " = "):
            out.append(p.strip())
            continue
        for tok in p.split():
            out.append(_token(tok))
    return " ".join(x for x in out if x)


def _token(tok: str) -> str:
    if tok == "^":
        return r"\uparrow"
    if tok == "v":
        return r"\downarrow"
    if tok in ("+", "-"):
        return tok
    if tok.startswith("$") and tok.endswith("$") and len(tok) > 1:
        return tok[1:-1]
    m = _COEF_RE.match(tok)
    coef = ""
    if m and m.end() < len(tok):
        c = m.group(1)
        coef = (rf"\tfrac{{{c.split('/')[0]}}}{{{c.split('/')[1]}}}" if "/" in c else c) + r"\,"
        tok = tok[m.end():].lstrip()
    hydrate = re.split(r"[*·]|(?<=[A-Za-z0-9)\]])\.(?=\d*[A-Z(])", tok)
    return coef + r" \cdot ".join(_formula(h) for h in hydrate if h)


def _formula(s: str) -> str:
    """H2O, SO4^2-, [Cu(NH3)4]^2+, Na+, Fe^{3+}, NaCl(aq), e- → TeX."""
    out: list[str] = []
    i, n = 0, len(s)
    lead = re.match(r"\d+", s)  # hydrate count like the 5 in 5H2O
    if lead and lead.end() < n:
        out.append(lead.group(0) + r"\,")
        i = lead.end()
    while i < n:
        st = _STATE_RE.match(s, i)
        if st:
            out.append(r"\mathrm{" + st.group(0) + "}")
            i = st.end()
            continue
        ch = s[i]
        if ch.isalpha():
            j = i + 1
            if ch.isupper():
                while j < n and s[j].islower():
                    j += 1
            else:
                while j < n and s[j].isalpha():
                    j += 1
            out.append(r"\mathrm{" + s[i:j] + "}")
            i = j
            continue
        if ch.isdigit():
            j = i
            while j < n and s[j].isdigit():
                j += 1
            out.append("_{" + s[i:j] + "}")  # NH4+ → NH₄⁺ (a charge digit needs the caret: SO4^2-)
            i = j
            continue
        if ch == "^":
            m = _CHARGE_RE.match(s, i)
            if m:
                out.append("^{" + (m.group(1) if m.group(1) is not None else m.group(2)) + "}")
                i = m.end()
                continue
            out.append(r"\uparrow")
            i += 1
            continue
        if ch == "_":
            m = re.match(r"_\{([^{}]*)\}|_(\w)", s[i:])
            if m:
                out.append("_{" + (m.group(1) or m.group(2)) + "}")
                i += m.end()
                continue
        if ch in "+-" and re.fullmatch(r"[+-]+", s[i:]):
            out.append("^{" + s[i:] + "}")
            break
        if ch in "()[]":
            out.append(ch)
            i += 1
            continue
        out.append(r"\mathrm{" + _text(ch) + "}")
        i += 1
    return "".join(out)


def _text(s: str) -> str:
    return re.sub(r"([#$%&_{}])", r"\\\1", s).replace("~", r"\textasciitilde ").replace("^", r"\^{}")
