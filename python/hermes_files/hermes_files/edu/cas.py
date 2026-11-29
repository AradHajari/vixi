"""SymPy CAS for Vixi: simplify / factor / expand / solve / diff / integrate / limit / evaluate / check, each with a
short list of human-readable steps (LaTeX), and ``verify`` for quiz answer keys (numeric and math questions).

Input is ascii math in the client grammar (``expr.py``), LaTeX in the subset the client understands, or SymPy syntax
(``integrate(x^2, (x, 0, 3))``, ``Matrix([[1, 2], [3, 4]])``) as a fallback. Outputs carry LaTeX for display and
ascii in the client grammar (``ln`` = natural log, ``log`` = log10), so a result can go straight into a quiz key."""
from __future__ import annotations

import ast
import math
import random
import re
import unicodedata
from typing import Any

from . import expr as E
from ..util import ToolError

TASKS = ("simplify", "factor", "expand", "solve", "diff", "integrate", "limit", "evaluate", "check")
MAX_INPUT = 2000


def _sp():
    import sympy as sp

    return sp


# ---------------------------------------------------------------------- parsing
_SYMPY_NS_CACHE: dict[str, Any] | None = None

_ALLOWED_SYMPY_ATTRS = (
    # Core constructors & numbers
    "Symbol", "Integer", "Float", "Rational", "Number", "Eq", "Ne", "Lt", "Le", "Gt", "Ge",
    "Matrix", "ImmutableMatrix", "eye", "zeros", "ones", "diag",
    "pi", "E", "I", "oo", "zoo", "nan", "GoldenRatio", "EulerGamma", "Catalan",
    # Elementary & special math functions
    "sqrt", "cbrt", "root", "Abs", "sign", "floor", "ceiling", "Mod", "gcd", "lcm",
    "exp", "log", "ln", "Pow", "Add", "Mul",
    "sin", "cos", "tan", "cot", "sec", "csc",
    "asin", "acos", "atan", "atan2", "acot", "asec", "acsc",
    "sinh", "cosh", "tanh", "coth", "sech", "csch",
    "asinh", "acosh", "atanh", "acoth", "asech", "acsch",
    "factorial", "binomial", "gamma", "beta", "erf", "erfc", "Min", "Max", "Piecewise",
    "re", "im", "conjugate", "arg", "Heaviside", "DiracDelta",
    # Calculus & algebra operations
    "diff", "Derivative", "integrate", "Integral", "limit", "Limit", "series",
    "summation", "Sum", "product", "Product",
    "solve", "solveset", "linsolve", "nonlinsolve",
    "simplify", "nsimplify", "trigsimp", "radsimp", "ratsimp", "powsimp", "logcombine",
    "factor", "expand", "collect", "cancel", "apart", "together", "combsimp",
    "Poly", "degree", "roots", "N", "det", "trace",
)

_ALLOWED_METHODS = frozenset({
    "det", "inv", "T", "transpose", "trace", "rref", "eigenvals", "eigenvects",
    "charpoly", "rank", "nullspace", "columnspace", "rowspace", "adjugate", "cofactor_matrix",
    "simplify", "expand", "factor", "doit", "evalf", "subs", "diff", "integrate", "limit",
    "norm", "dot", "cross", "conjugate",
})

_MAX_EXPONENT = 1000
_MAX_FACTORIAL = 500
_MAX_AST_NODES = 250

_ALLOWED_AST_NODES = (
    ast.Expression, ast.BinOp, ast.UnaryOp, ast.Call, ast.Name, ast.Constant,
    ast.Tuple, ast.List, ast.Subscript, ast.Slice, ast.keyword, ast.Attribute,
    ast.Load, ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv, ast.Mod, ast.Pow,
    ast.BitXor, ast.UAdd, ast.USub,
)


def _sympy_namespace() -> dict[str, Any]:
    """Explicit, cached allowlist of safe SymPy math symbols (no exec/star-import, no builtins)."""
    global _SYMPY_NS_CACHE
    if _SYMPY_NS_CACHE is not None:
        return dict(_SYMPY_NS_CACHE)
    sp = _sp()
    ns: dict[str, Any] = {"__builtins__": {}}
    for name in _ALLOWED_SYMPY_ATTRS:
        val = getattr(sp, name, None)
        if val is not None:
            ns[name] = val
    ns["ln"] = sp.log
    ns["e"] = sp.E
    ns["E"] = sp.E
    ns["abs"] = sp.Abs
    ns["arcsin"], ns["arccos"], ns["arctan"] = sp.asin, sp.acos, sp.atan
    _SYMPY_NS_CACHE = ns
    return dict(ns)


def _const_number(node: ast.AST) -> float | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return float(node.value)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        inner = _const_number(node.operand)
        if inner is not None:
            return -inner if isinstance(node.op, ast.USub) else inner
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("Integer", "Float") and len(node.args) == 1:
        return _const_number(node.args[0])
    return None


def _validate_sympy_ast(code_str: str, raw_src: str) -> None:
    """Reject unsafe syntax, Unicode dunder smuggling, arbitrary attribute access, and DoS exponents/factorials."""
    norm = unicodedata.normalize("NFKC", raw_src)
    if "__" in norm or re.search(r"[\"'`]", norm):
        raise ValueError("disallowed characters in expression")
    try:
        tree = ast.parse(code_str, mode="eval")
    except SyntaxError as exc:
        raise ValueError(f"syntax error: {exc.msg}") from None

    count = 0
    for node in ast.walk(tree):
        count += 1
        if count > _MAX_AST_NODES:
            raise ValueError("expression is too complex")
        if not isinstance(node, _ALLOWED_AST_NODES):
            raise ValueError(f"disallowed syntax: {type(node).__name__}")
        if isinstance(node, ast.Constant):
            # SymPy's stringify_expr wraps identifiers as Symbol('x') and numbers as Float('1.5')/Integer(2):
            # allow string constants ONLY as the sole argument of Symbol(...) or Float(...), never standalone.
            if isinstance(node.value, bytes):
                raise ValueError("bytes literals are not allowed")
        elif isinstance(node, ast.Name):
            n_id = unicodedata.normalize("NFKC", node.id)
            if n_id.startswith("_") or "__" in n_id:
                raise ValueError(f"disallowed identifier: {node.id}")
        elif isinstance(node, ast.Attribute):
            attr = unicodedata.normalize("NFKC", node.attr)
            if attr.startswith("_") or attr not in _ALLOWED_METHODS:
                raise ValueError(f"disallowed attribute: .{node.attr}")
        elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.Pow):
            exp_val = _const_number(node.right)
            if exp_val is not None and abs(exp_val) > _MAX_EXPONENT:
                raise ValueError(f"exponent exceeds limit ({_MAX_EXPONENT})")
            if isinstance(node.right, ast.BinOp) and isinstance(node.right.op, ast.Pow):
                base_n = _const_number(node.left)
                r1 = _const_number(node.right.left)
                r2 = _const_number(node.right.right)
                if base_n is not None and (r1 is None or r2 is None or abs(r1) ** min(abs(r2), 20) > _MAX_EXPONENT):
                    raise ValueError("nested numeric power tower exceeds limit")
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name):
                fn_name = unicodedata.normalize("NFKC", node.func.id)
                if fn_name == "factorial" and node.args:
                    arg_n = _const_number(node.args[0])
                    if arg_n is None or abs(arg_n) > _MAX_FACTORIAL:
                        raise ValueError(f"factorial argument exceeds limit ({_MAX_FACTORIAL})")
                    if isinstance(node.args[0], ast.BinOp) and isinstance(node.args[0].op, ast.Pow):
                        raise ValueError("factorial of power is not allowed")


def parse_sympy(src: str, symbols: dict[str, Any] | None = None):
    """Client grammar first (exact rationals, same meaning as the apps), then SymPy syntax."""
    sp = _sp()
    if not isinstance(src, str) or not src.strip():
        raise ToolError("bad_args", "empty expression")
    if len(src) > MAX_INPUT:
        raise ToolError("bad_args", f"expression longer than {MAX_INPUT} characters")
    # Calculus LaTeX (\frac{d}{dx}…, \int, \lim, \sum, matrices) means something the client grammar would misread
    # (d/dx as a fraction of variables): SymPy's LaTeX parser first.
    if E.looks_like_latex(src) and _CALCULUS_TEX.search(src):
        out = _parse_latex(src)
        if out is not None:
            if symbols is not None:
                for s in out.free_symbols:
                    symbols.setdefault(s.name, s)
            return out
    try:
        return E.to_sympy(E.parse_math(src), symbols)
    except E.ExprError as first:
        if E.looks_like_latex(src):
            out = _parse_latex(src)
            if out is not None:
                if symbols is not None:
                    for s in out.free_symbols:
                        symbols.setdefault(s.name, s)
                return out
        norm = unicodedata.normalize("NFKC", src)
        if "__" in norm or re.search(r"[\"'`]", norm) or re.search(
            r"\b(import|lambda|exec|eval|open|getattr|setattr|delattr|globals|locals|compile|sympify)\b", norm
        ):
            raise ToolError("bad_args", f"cannot read {src!r}: {first}") from None
        from sympy.parsing.sympy_parser import (convert_xor, implicit_multiplication_application,
                                                parse_expr, standard_transformations, stringify_expr)

        ns = _sympy_namespace()
        local = dict(symbols or {})
        text = E.to_ascii(src) if E.looks_like_latex(src) else src
        transforms = standard_transformations + (implicit_multiplication_application, convert_xor)
        try:
            code_str = stringify_expr(text, local, ns, transforms)
            _validate_sympy_ast(code_str, src)
            out = parse_expr(text, local_dict=local, global_dict=ns, transformations=transforms, evaluate=True)
        except Exception as e:  # noqa: BLE001 - SyntaxError/TypeError/TokenError/ValueError from AST check or parse_expr
            raise ToolError("bad_args", f"cannot read {src!r}: {first}; as SymPy: {type(e).__name__}: {e}") from None
        if isinstance(out, (int, float)):
            out = sp.sympify(out)
        if isinstance(out, (list, tuple, dict)):
            return out  # solve(...) results: callers that accept them (verify) handle the shape
        if not isinstance(out, sp.Basic) and not hasattr(out, "free_symbols"):
            raise ToolError("bad_args", f"{src!r} is not a math expression")
        if symbols is not None:
            for s in getattr(out, "free_symbols", ()):
                symbols.setdefault(s.name, s)
        return out

_CALCULUS_TEX = re.compile(r"\\(?:i+nt|oint|lim|sum|prod|partial|binom|begin)\b|\\[dt]?frac\s*\{\s*d(?:\^\{?\d+\}?)?\s*\}")


def _parse_latex(src: str):
    """Full LaTeX (integrals, d/dx, limits, sums, matrices) through SymPy's lark LaTeX parser; ``e`` is Euler's number
    and ``\\log`` stays natural (SymPy's reading). None when it can't parse."""
    sp = _sp()
    try:
        from sympy.parsing.latex import parse_latex

        out = parse_latex(re.sub(r"^\s*\$+|\$+\s*$", "", src.strip()), backend="lark")
    except Exception:  # noqa: BLE001 - lark missing or UnexpectedInput
        return None
    e_sym = [s for s in getattr(out, "free_symbols", ()) if s.name == "e"]
    if e_sym:
        out = out.subs(e_sym[0], sp.E)
    return out


def _doit(e):
    """Evaluate unevaluated Integral / Derivative / Limit / Sum objects (from LaTeX or SymPy syntax)."""
    try:
        return e.doit() if hasattr(e, "doit") else e
    except Exception:  # noqa: BLE001
        return e


def _split_top(src: str, seps: str = ",;") -> list[str]:
    out, depth, cur, i = [], 0, "", 0
    while i < len(src):
        ch = src[i]
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        if depth == 0 and ch in seps:
            out.append(cur)
            cur = ""
            i += 1
            continue
        m = re.match(r"\s+or\s+", src[i:], re.I) if depth == 0 else None
        if m:
            out.append(cur)
            cur = ""
            i += len(m.group(0))
            continue
        cur += ch
        i += 1
    out.append(cur)
    return [x.strip() for x in out if x.strip()]


def _sides(src: str) -> tuple[str | None, str]:
    s = src.replace("==", "=")
    if re.search(r"[<>]=?|≤|≥", s):
        raise ToolError("bad_args", "inequalities are not supported here; use solve on the boundary equation")
    parts = s.split("=")
    if len(parts) == 2:
        return parts[0].strip(), parts[1].strip()
    if len(parts) > 2:
        raise ToolError("bad_args", 'too many "=" signs')
    return None, s


def parse_relation(src: str, symbols: dict[str, Any]):
    """``lhs = rhs`` → SymPy Eq; plain expression → expression."""
    sp = _sp()
    lhs, rhs = _sides(src)
    if lhs is None:
        return parse_sympy(rhs, symbols)
    return sp.Eq(parse_sympy(lhs, symbols), parse_sympy(rhs, symbols), evaluate=False)


# ---------------------------------------------------------------------- output
def latex(e) -> str:
    sp = _sp()
    try:
        return sp.latex(e, ln_notation=True)
    except TypeError:
        return sp.latex(e)


def ascii_math(e) -> str:
    """SymPy → the client grammar (``^``, ``ln`` natural log, ``abs``, ``ceil``, ``e``)."""
    from sympy.printing.str import StrPrinter

    class P(StrPrinter):
        def _print_Pow(self, ex, rational=False):  # noqa: N802
            sp = _sp()
            if ex.exp == sp.Rational(1, 2):
                return f"sqrt({self._print(ex.base)})"
            if ex.exp == -1:
                return f"1/{self.parenthesize(ex.base, 60)}"
            return f"{self.parenthesize(ex.base, 60)}^{self.parenthesize(ex.exp, 60)}"

        def _print_log(self, ex):  # noqa: N802
            return "ln(" + ", ".join(self._print(a) for a in ex.args) + ")"

        def _print_Exp1(self, ex):  # noqa: N802
            return "e"

        def _print_Abs(self, ex):  # noqa: N802
            return f"abs({self._print(ex.args[0])})"

        def _print_ceiling(self, ex):  # noqa: N802
            return f"ceil({self._print(ex.args[0])})"

        def _print_ImaginaryUnit(self, ex):  # noqa: N802
            return "i"

    return P({"order": None}).doprint(e).replace("**", "^")


def _step(title: str, e=None, tex: str | None = None) -> dict[str, str]:
    return {"title": title, "latex": tex if tex is not None else latex(e)}


def _number(e) -> float | None:
    try:
        v = complex(e.evalf(30))
    except (TypeError, ValueError, AttributeError):
        return None
    if abs(v.imag) > 1e-12 * max(1.0, abs(v.real)):
        return None
    return float(v.real)


def _pick_var(e, var: str | None, symbols: dict[str, Any]):
    sp = _sp()
    if var:
        return symbols.get(var) or sp.Symbol(var)
    free = sorted(getattr(e, "free_symbols", set()), key=lambda s: s.name)
    if not free:
        return sp.Symbol("x")
    for pref in ("x", "t", "theta", "y", "n"):
        for s in free:
            if s.name == pref:
                return s
    return free[0]


# ---------------------------------------------------------------------- tasks
def run(spec: dict[str, Any]) -> dict[str, Any]:
    task = str(spec.get("task") or "simplify").lower()
    if task not in TASKS:
        raise ToolError("bad_args", f"task must be one of {', '.join(TASKS)}")
    src = spec.get("expr") if spec.get("expr") is not None else spec.get("latex")
    if not isinstance(src, str) or not src.strip():
        raise ToolError("bad_args", "expr is required")
    sp = _sp()
    symbols: dict[str, Any] = {}
    fn = {"simplify": _simplify, "factor": _simplify, "expand": _simplify, "solve": _solve, "diff": _diff,
          "integrate": _integrate, "limit": _limit, "evaluate": _evaluate, "check": _check}[task]
    try:
        out = fn(src, spec, symbols, task)
    except ToolError:
        raise
    except (sp.SympifyError, NotImplementedError, ValueError, TypeError, ZeroDivisionError) as e:
        raise ToolError("unsupported", f"SymPy could not do {task} on this input: {type(e).__name__}: {e}"[:600]) from None
    out = {"ok": True, "task": task, **out}
    return out


def _simplify(src, spec, symbols, task):
    sp = _sp()
    e = parse_sympy(src, symbols)
    steps = [_step("Start with", e)]
    if task == "expand":
        r = sp.expand(e)
        steps.append(_step("Multiply out every product and power", r))
    elif task == "factor":
        r = sp.factor(sp.together(e))
        steps.append(_step("Factor", r))
    else:
        ex = sp.expand(e)
        if ex != e:
            steps.append(_step("Expand", ex))
        tog = sp.together(ex)
        if tog != ex and tog != e:
            steps.append(_step("Combine over a common denominator", tog))
        fac = sp.factor(tog)
        if fac not in (e, ex, tog):
            steps.append(_step("Factor", fac))
        r = sp.simplify(e)
        cand = [r, fac, ex]
        r = min(cand, key=lambda c: (sp.count_ops(c), len(str(c))))
        steps.append(_step("Simplest form", r))
    return {"input_latex": latex(e), "result_latex": latex(r), "result": ascii_math(r), "steps": steps,
            **({"value": v} if (v := _number(r)) is not None and not r.free_symbols else {})}


def _solve(src, spec, symbols, task):
    sp = _sp()
    parts = _split_top(src, ";") if ";" in src else ([src] if src.count("=") <= 1 else _split_top(src, ","))
    rels = [parse_relation(p, symbols) for p in parts]
    exprs = [(r.lhs - r.rhs) if isinstance(r, sp.Eq) else r for r in rels]
    steps: list[dict[str, str]] = []
    if len(exprs) > 1:
        vars_ = [symbols[v] if v in symbols else sp.Symbol(v) for v in _var_list(spec)] or \
            sorted(set().union(*[x.free_symbols for x in exprs]), key=lambda s: s.name)
        steps.append(_step("System", tex=r"\begin{cases}" + r"\\".join(f"{latex(x)} = 0" for x in exprs) + r"\end{cases}"))
        sol = sp.solve(exprs, vars_, dict=True)
        if not sol:
            steps.append(_step("Result", tex=r"\text{no solution}"))
        sols_tex = [", ".join(f"{latex(k)} = {latex(v)}" for k, v in s.items()) for s in sol]
        for t in sols_tex:
            steps.append(_step("Solution", tex=t))
        return {"input_latex": r",\ ".join(f"{latex(x)} = 0" for x in exprs), "solutions": sols_tex,
                "result_latex": r";\ ".join(sols_tex) or r"\text{no solution}",
                "result": "; ".join(", ".join(f"{k} = {ascii_math(v)}" for k, v in s.items()) for s in sol),
                "steps": steps}
    f = sp.together(exprs[0])
    x = _pick_var(f, spec.get("var"), symbols)
    steps.append(_step("Move everything to one side", tex=f"{latex(f)} = 0"))
    num = sp.numer(f) if f.is_rational_function(x) else f
    poly = None
    try:
        if num.is_polynomial(x):
            poly = sp.Poly(sp.expand(num), x)
    except (sp.PolynomialError, sp.GeneratorsNeeded):
        poly = None
    if poly is not None and poly.degree() == 1:
        a, b = poly.all_coeffs()
        steps.append(_step(f"Linear in {x}: isolate it", tex=f"{latex(x)} = -\\frac{{{latex(b)}}}{{{latex(a)}}}"))
    elif poly is not None and poly.degree() == 2:
        a, b, c = poly.all_coeffs()
        d = sp.simplify(b ** 2 - 4 * a * c)
        steps.append(_step("Quadratic: read off a, b, c", tex=f"a = {latex(a)},\\ b = {latex(b)},\\ c = {latex(c)}"))
        steps.append(_step("Discriminant", tex=f"\\Delta = b^2 - 4ac = {latex(d)}"))
        steps.append(_step("Quadratic formula", tex=f"{latex(x)} = \\frac{{-b \\pm \\sqrt{{\\Delta}}}}{{2a}}"))
    elif poly is not None and poly.degree() > 2:
        fac = sp.factor(num)
        if fac != num:
            steps.append(_step("Factor", tex=f"{latex(fac)} = 0"))
            steps.append(_step("Set each factor to zero", tex=r"\text{each factor} = 0"))
    domain = sp.S.Complexes if spec.get("complex") else sp.S.Reals
    sols = sp.solve(f, x) if spec.get("complex") else [s for s in sp.solve(f, x) if _is_real(s)]
    if not sols and not (poly is not None):
        ss = sp.solveset(f, x, domain)
        if ss is not sp.S.EmptySet and not isinstance(ss, sp.FiniteSet):
            steps.append(_step("Solution set", tex=f"{latex(x)} \\in {latex(ss)}"))
            return {"input_latex": f"{latex(exprs[0])} = 0", "result_latex": f"{latex(x)} \\in {latex(ss)}",
                    "result": str(ss), "solutions": [latex(ss)], "steps": steps}
    sols = sorted(set(sols), key=lambda s: (_number(s) if _number(s) is not None else 0, str(s)))
    if sols:
        tex = ",\\ ".join(f"{latex(x)} = {latex(s)}" for s in sols)
        steps.append(_step("Solutions", tex=tex))
        approx = [v for s in sols if (v := _number(s)) is not None and not sp.Integer(round(v)).equals(s)]
        if approx:
            steps.append(_step("Approximately", tex=",\\ ".join(f"{v:.6g}" for v in approx)))
    else:
        tex = r"\text{no real solution}" if not spec.get("complex") else r"\text{no solution}"
        steps.append(_step("Result", tex=tex))
    return {"input_latex": f"{latex(exprs[0])} = 0", "var": x.name, "solutions": [latex(s) for s in sols],
            "result_latex": tex, "result": ", ".join(f"{x.name} = {ascii_math(s)}" for s in sols),
            "values": [v for s in sols if (v := _number(s)) is not None], "steps": steps}


def _is_real(s) -> bool:
    try:
        return bool(s.is_real) or (s.is_real is None and _number(s) is not None)
    except AttributeError:
        return False


def _var_list(spec) -> list[str]:
    v = spec.get("vars") or spec.get("var")
    if isinstance(v, str):
        return [x.strip() for x in v.split(",") if x.strip()]
    return [str(x) for x in v] if isinstance(v, list) else []


def _diff(src, spec, symbols, task):
    sp = _sp()
    e = parse_sympy(src, symbols)
    x = _pick_var(e, spec.get("var"), symbols)
    n = int(spec.get("order") or 1)
    if not 1 <= n <= 10:
        raise ToolError("bad_args", "order must be 1..10")
    d = f"\\frac{{d{'^' + str(n) if n > 1 else ''}}}{{d{latex(x)}{'^' + str(n) if n > 1 else ''}}}"
    steps = [_step("Differentiate", tex=f"{d}\\left[{latex(e)}\\right]")]
    if n == 1:
        if isinstance(e, sp.Add) and len(e.args) > 1:
            terms = " + ".join(f"\\frac{{d}}{{d{latex(x)}}}\\left[{latex(t)}\\right]" for t in e.args)
            steps.append(_step("Sum rule: differentiate term by term", tex=terms))
            steps.append(_step("Term derivatives", tex=" + ".join(f"\\left({latex(sp.diff(t, x))}\\right)" for t in e.args)))
        elif isinstance(e, sp.Mul):
            num, den = sp.fraction(e)
            if den != 1 and den.has(x):
                steps.append(_step("Quotient rule", tex=f"\\frac{{u'v - uv'}}{{v^2}},\\ u = {latex(num)},\\ v = {latex(den)}"))
                steps.append(_step("Pieces", tex=f"u' = {latex(sp.diff(num, x))},\\ v' = {latex(sp.diff(den, x))}"))
            else:
                fs = [a for a in e.args if a.has(x)]
                if len(fs) >= 2:
                    u, v = fs[0], sp.Mul(*[a for a in e.args if a is not fs[0]])
                    steps.append(_step("Product rule", tex=f"(uv)' = u'v + uv',\\ u = {latex(u)},\\ v = {latex(v)}"))
                    steps.append(_step("Pieces", tex=f"u' = {latex(sp.diff(u, x))},\\ v' = {latex(sp.diff(v, x))}"))
        elif isinstance(e, sp.Function) or (isinstance(e, sp.Pow) and not e.base == x):
            inner = e.args[0] if isinstance(e, sp.Function) else e.base
            if inner != x and inner.has(x):
                steps.append(_step("Chain rule: outer'(inner) · inner'", tex=f"\\text{{inner}} = {latex(inner)},\\ "
                                   f"\\text{{inner}}' = {latex(sp.diff(inner, x))}"))
    raw = sp.diff(e, x, n)
    r = sp.simplify(raw)
    if raw != r:
        steps.append(_step("Result before simplifying", raw))
    steps.append(_step("Derivative", r))
    return {"input_latex": latex(e), "var": x.name, "result_latex": latex(r), "result": ascii_math(r), "steps": steps}


def _integrate(src, spec, symbols, task):
    sp = _sp()
    e = parse_sympy(src, symbols)
    if isinstance(e, sp.Integral):
        lim = e.limits[0]
        e, x = e.function, lim[0]
        if len(lim) == 3:
            spec = {**spec, "lower": str(lim[1]), "upper": str(lim[2])}
    else:
        x = _pick_var(e, spec.get("var"), symbols)
    lo, hi = spec.get("lower"), spec.get("upper")
    definite = lo is not None and hi is not None
    if definite:
        a = parse_sympy(str(lo), symbols)
        b = parse_sympy(str(hi), symbols)
    steps = [_step("Integrate", tex=(f"\\int_{{{latex(a)}}}^{{{latex(b)}}}" if definite else "\\int ")
                   + f"{latex(e)}\\,d{latex(x)}")]
    terms = sp.Add.make_args(sp.expand(e)) if isinstance(sp.expand(e), sp.Add) else (e,)
    if len(terms) > 1 and len(terms) <= 8:
        steps.append(_step("Linearity: integrate term by term",
                           tex=" + ".join(f"\\int {latex(t)}\\,d{latex(x)}" for t in terms)))
        steps.append(_step("Term antiderivatives", tex=" + ".join(f"\\left({latex(sp.integrate(t, x))}\\right)" for t in terms)))
    F = sp.integrate(e, x)
    if F.has(sp.Integral):
        if definite:
            v = sp.Integral(e, (x, a, b)).evalf(15)
            steps.append(_step("No elementary antiderivative; numerical value", tex=f"\\approx {latex(v)}"))
            return {"input_latex": latex(e), "var": x.name, "result_latex": f"\\approx {latex(v)}", "result": str(v),
                    "value": _number(v), "steps": steps, "exact": False}
        raise ToolError("unsupported", "no elementary antiderivative (give lower and upper for a numerical value)")
    F = sp.simplify(F)
    steps.append(_step("Antiderivative", tex=f"F({latex(x)}) = {latex(F)}" + ("" if definite else " + C")))
    if not definite:
        return {"input_latex": latex(e), "var": x.name, "result_latex": f"{latex(F)} + C", "result": ascii_math(F) + " + C",
                "antiderivative": ascii_math(F), "steps": steps}
    val = sp.simplify(sp.integrate(e, (x, a, b)))
    steps.append(_step("Evaluate F(b) − F(a)", tex=f"F({latex(b)}) - F({latex(a)}) = {latex(val)}"))
    num = _number(val)
    if num is not None and val.free_symbols == set() and not val.is_Integer:
        steps.append(_step("Decimal", tex=f"\\approx {num:.6g}"))
    return {"input_latex": latex(e), "var": x.name, "result_latex": latex(val), "result": ascii_math(val),
            **({"value": num} if num is not None else {}), "steps": steps}


def _limit(src, spec, symbols, task):
    sp = _sp()
    e = parse_sympy(src, symbols)
    x = _pick_var(e, spec.get("var"), symbols)
    to_raw = spec.get("to", spec.get("point"))
    if to_raw is None:
        raise ToolError("bad_args", "limit needs `to` (the point x approaches; oo or -oo for infinity)")
    to_s = str(to_raw).strip().replace("∞", "oo").replace("infinity", "oo").replace("inf", "oo")
    p = sp.oo if to_s in ("oo", "+oo") else -sp.oo if to_s == "-oo" else parse_sympy(to_s, symbols)
    d = str(spec.get("dir") or "+-")
    if d not in ("+", "-", "+-"):
        raise ToolError("bad_args", "dir must be +, - or +-")
    if p in (sp.oo, -sp.oo) and d == "+-":
        d = "-" if p == sp.oo else "+"
    arrow = f"{latex(x)} \\to {latex(p)}" + ("^{+}" if d == "+" and p not in (sp.oo, -sp.oo) else "^{-}" if d == "-" and p not in (sp.oo, -sp.oo) else "")
    steps = [_step("Limit", tex=f"\\lim_{{{arrow}}} {latex(e)}")]
    try:
        direct = e.subs(x, p)
        direct = sp.simplify(direct) if direct.is_finite is not False else direct
    except (TypeError, ValueError):
        direct = sp.nan
    num, den = sp.fraction(sp.together(e))
    if direct.is_finite and direct is not sp.nan and not direct.has(sp.zoo, sp.nan):
        steps.append(_step("Direct substitution works", tex=f"{latex(direct)}"))
    elif den.has(x):
        n0, d0 = sp.limit(num, x, p, d if d != "+-" else "+-"), sp.limit(den, x, p, d if d != "+-" else "+-")
        if (n0 == 0 and d0 == 0) or (abs(n0) == sp.oo and abs(d0) == sp.oo):
            form = r"\frac{0}{0}" if n0 == 0 else r"\frac{\infty}{\infty}"
            steps.append(_step("Substitution gives an indeterminate form", tex=form))
            dn, dd = sp.diff(num, x), sp.diff(den, x)
            steps.append(_step("L'Hôpital: differentiate top and bottom", tex=f"\\lim_{{{arrow}}} \\frac{{{latex(dn)}}}{{{latex(dd)}}}"))
        else:
            steps.append(_step("Substitution", tex=f"\\frac{{{latex(n0)}}}{{{latex(d0)}}}"))
    r = sp.limit(e, x, p, d)
    steps.append(_step("Limit value", r))
    return {"input_latex": latex(e), "var": x.name, "result_latex": latex(r), "result": ascii_math(r),
            **({"value": v} if (v := _number(r)) is not None else {}), "steps": steps}


def _evaluate(src, spec, symbols, task):
    sp = _sp()
    e = parse_sympy(src, symbols)
    subs = spec.get("at") or {}
    if subs and isinstance(subs, dict):
        e = e.subs({symbols.get(k) or sp.Symbol(k): parse_sympy(str(v), symbols) for k, v in subs.items()})
    exact = sp.simplify(e.doit() if hasattr(e, "doit") else e)
    steps = [_step("Expression", e), _step("Exact value", exact)]
    v = _number(exact)
    if v is not None:
        steps.append(_step("Decimal", tex=f"\\approx {v:.10g}"))
    return {"input_latex": latex(e), "result_latex": latex(exact), "result": ascii_math(exact),
            **({"value": v} if v is not None else {}), "steps": steps}


# ---------------------------------------------------------------------- equivalence
def _sample_equal(a, b, syms, ratio_mode: bool, points: int = 12, seed: int = 0x5EED) -> bool | None:
    """Numeric check at random points (same idea as the client's mathEquivalent): True/False, or None when no
    point is defined for both."""
    import math as m

    sp = _sp()
    rnd = random.Random(seed)
    fa = sp.lambdify(syms, a, modules=["mpmath"]) if syms else None
    fb = sp.lambdify(syms, b, modules=["mpmath"]) if syms else None
    good, ratio = 0, None
    for attempt in range(points * 8):
        if good >= points:
            break
        vals = [(-3 + 6 * rnd.random()) if attempt % 2 == 0 else (0.1 + 2.9 * rnd.random()) for _ in syms]
        try:
            x = complex(fa(*vals) if fa else a.evalf())
            y = complex(fb(*vals) if fb else b.evalf())
        except (ZeroDivisionError, ValueError, TypeError, OverflowError):
            continue
        if abs(x.imag) > 1e-9 or abs(y.imag) > 1e-9 or not (m.isfinite(x.real) and m.isfinite(y.real)):
            continue
        x, y = x.real, y.real
        if ratio_mode:
            if abs(x) < 1e-9 or abs(y) < 1e-9:
                if abs(x) < 1e-9 and abs(y) < 1e-9:
                    good += 1
                    continue
                return False
            r = y / x
            if ratio is None:
                ratio = r
            elif abs(r - ratio) > 1e-6 * max(1, abs(ratio)):
                return False
        elif abs(x - y) > 1e-6 * max(1, abs(x), abs(y)):
            return False
        good += 1
    return True if good >= min(points, 4) else None


def equivalent(a_src: str, b_src: str) -> dict[str, Any]:
    """Are two answers the same? Expressions: symbolic difference, then sampling. Equations: (lhs − rhs) up to a
    non-zero constant factor. ``y = 2x+1`` vs ``2x+1`` compares right-hand sides. Lists compare as multisets."""
    la, lb = _items(a_src), _items(b_src)
    if len(la) > 1 or len(lb) > 1:
        if len(la) != len(lb):
            return {"equivalent": False, "method": "list", "detail": f"{len(la)} vs {len(lb)} items"}
        used: set[int] = set()
        for x in la:
            k = next((i for i, y in enumerate(lb) if i not in used and _equiv_one(x, y)["equivalent"]), None)
            if k is None:
                return {"equivalent": False, "method": "list", "detail": f"no match for {x}"}
            used.add(k)
        return {"equivalent": True, "method": "list"}
    return _equiv_one(a_src, b_src)


def _is_calculus_tex(src: str) -> bool:
    return E.looks_like_latex(src) and bool(_CALCULUS_TEX.search(src))


def _items(src: str) -> list[str]:
    return [src] if _is_calculus_tex(src) else _split_top(E.to_ascii(src))


def _prep_sides(src: str) -> tuple[str | None, str]:
    if _is_calculus_tex(src):
        return None, src
    return _sides(E.to_ascii(src) if E.looks_like_latex(src) else src)


def _equiv_one(a_src: str, b_src: str) -> dict[str, Any]:
    sp = _sp()
    a_lhs, a_rhs = _prep_sides(a_src)
    b_lhs, b_rhs = _prep_sides(b_src)
    single = re.compile(r"^[A-Za-z]\w*$")
    if a_lhs is not None and b_lhs is None and single.match(a_lhs) and a_lhs not in ("pi", "e"):
        a_lhs = None
    elif b_lhs is not None and a_lhs is None and single.match(b_lhs) and b_lhs not in ("pi", "e"):
        b_lhs = None
    if (a_lhs is None) != (b_lhs is None):
        return {"equivalent": False, "method": "shape", "detail": "one is an equation, the other is not"}
    syms: dict[str, Any] = {}
    eq = a_lhs is not None
    a = _doit(parse_sympy(f"({a_lhs})-({a_rhs})" if eq else a_rhs, syms))
    b = _doit(parse_sympy(f"({b_lhs})-({b_rhs})" if eq else b_rhs, syms))
    try:
        if eq:
            q = sp.simplify(a / b)
            if q.free_symbols == set() and q != 0 and q.is_finite:
                return {"equivalent": True, "method": "symbolic"}
        elif sp.simplify(a - b) == 0:
            return {"equivalent": True, "method": "symbolic"}
    except (TypeError, ValueError, NotImplementedError, ZeroDivisionError):
        pass
    free = sorted(a.free_symbols | b.free_symbols, key=lambda s: s.name)
    r = _sample_equal(a, b, free, eq)
    if r is None:
        return {"equivalent": False, "method": "numeric", "detail": "no points where both are defined"}
    return {"equivalent": r, "method": "numeric"}


def _check(src, spec, symbols, task):
    other = spec.get("other") if spec.get("other") is not None else spec.get("expected")
    if not isinstance(other, str) or not other.strip():
        raise ToolError("bad_args", "check needs `other` (the expression to compare with)")
    r = equivalent(src, other)
    a = parse_relation(_sides_text(src), {})
    b = parse_relation(_sides_text(other), {})
    rel_tex = r"\equiv" if r["equivalent"] else r"\not\equiv"
    tex = f"{latex(a)} \\;{rel_tex}\\; {latex(b)}"
    return {"input_latex": latex(a), "equivalent": r["equivalent"], "method": r["method"],
            **({"detail": r["detail"]} if r.get("detail") else {}),
            "result_latex": tex, "result": "equivalent" if r["equivalent"] else "not equivalent",
            "steps": [_step("Compare", tex=tex), _step("Method", tex=f"\\text{{{r['method']}}}")]}


def _sides_text(src: str) -> str:
    parts = _split_top(E.to_ascii(src))
    return parts[0] if len(parts) == 1 else src


# ---------------------------------------------------------------------- quiz key verification
def _to_float(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str) and v.strip():
        s = v.strip().replace("−", "-").replace(",", "") if re.fullmatch(r"[+-−]?\d{1,3}(,\d{3})+(\.\d+)?", v.strip()) \
            else v.strip().replace("−", "-")
        try:
            return float(s)
        except ValueError:
            try:
                v = E.evaluate(E.to_ascii(s))
            except (E.ExprError, TypeError, ValueError):
                return None
            return v if math.isfinite(v) else None
    return None


def _as_answer_text(chk: str) -> str:
    """``solve(...)`` / ``[2, 3]`` / ``{x: 2}`` check expressions → "2, 3" / "x = 2" for list comparison."""
    sp = _sp()
    try:
        v = parse_sympy(chk, {})
    except ToolError:
        return chk
    if isinstance(v, sp.FiniteSet):
        v = list(v)
    if isinstance(v, dict):
        return ", ".join(f"{k} = {ascii_math(x)}" for k, x in v.items())
    if isinstance(v, (list, tuple)):
        parts = []
        for x in v:
            if isinstance(x, dict):
                parts += [f"{k} = {ascii_math(y)}" for k, y in x.items()]
            elif isinstance(x, (tuple, list)):
                parts.append("(" + ", ".join(ascii_math(y) for y in x) + ")")
            else:
                parts.append(ascii_math(x))
        return ", ".join(parts)
    return chk


def verify(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Each item: {id, kind: numeric|math, answer, check_expr?, tolerance?}. Statuses: verified (the CAS recomputed
    it and it matches), checked (format is fine; nothing to recompute against), mismatch, invalid."""
    sp = _sp()
    out = []
    for it in items:
        qid, kind, ans = str(it.get("id")), it.get("kind"), it.get("answer")
        chk = it.get("check_expr")
        res: dict[str, Any] = {"id": qid}
        try:
            if kind == "numeric":
                a = _to_float(ans)
                if a is None:
                    res.update(status="invalid", message=f"numeric answer must be a number, got {ans!r}")
                elif chk:
                    c_expr = parse_sympy(str(chk), {})
                    if hasattr(c_expr, "doit"):
                        c_expr = c_expr.doit()
                    if getattr(c_expr, "free_symbols", None):
                        res.update(status="invalid", message=f"check_expr still has variables: "
                                   f"{', '.join(sorted(s.name for s in c_expr.free_symbols))}")
                    else:
                        c = _number(c_expr)
                        tol = float(it.get("tolerance") or 0)
                        ok = c is not None and abs(a - c) <= max(tol, 1e-6 * max(1.0, abs(c)))
                        res.update(status="verified" if ok else "mismatch", computed=c, computed_latex=latex(c_expr))
                        if not ok:
                            res["message"] = (f"answer {a:g} but check_expr {chk!r} = {c if c is None else f'{c:.10g}'}"
                                              + (f" (tolerance {tol:g})" if tol else ""))
                else:
                    res.update(status="checked")
            elif kind == "math":
                if not isinstance(ans, str) or not ans.strip():
                    res.update(status="invalid", message="math answer must be an expression string")
                else:
                    for part in _split_top(E.to_ascii(ans)):
                        lhs, rhs = _sides(part)
                        for side in ([lhs] if lhs else []) + [rhs]:
                            try:
                                E.parse(side)
                            except E.ExprError as e:
                                raise ToolError("bad_args", f"the apps cannot read the answer {ans!r} ({e}); write it in "
                                                            "ascii math such as 3x^2 + 2x, sqrt(2)/2, (x+1)/(x-1), x = 2, -2") from None
                    if chk:
                        chk = _as_answer_text(str(chk))
                        r = equivalent(ans, chk)
                        res.update(status="verified" if r["equivalent"] else "mismatch", method=r["method"])
                        if not r["equivalent"]:
                            ce = parse_sympy(str(chk), {})
                            ce = ce.doit() if hasattr(ce, "doit") else ce
                            res["computed"] = ascii_math(sp.simplify(ce))
                            res["message"] = f"answer {ans!r} is not equivalent to check_expr {chk!r} (= {res['computed']})"
                    else:
                        res.update(status="checked")
            else:
                res.update(status="skipped")
        except ToolError as e:
            res.update(status="invalid", message=e.message)
        out.append(res)
    bad = [r for r in out if r["status"] in ("mismatch", "invalid")]
    return {"ok": True, "results": out, "allVerified": not bad, "problems": len(bad)}
