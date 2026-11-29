"""Safe ascii-math expressions (contract §3): a Python mirror of ``packages/client/src/edu/expr.ts``.

Recursive descent, never ``eval``. Same grammar, names, aliases and LaTeX subset as the client, so an expression the
agent validates here parses identically in the web/mobile graph renderer and in the server's answer checker:

    add := mul (± mul)* · mul := unary ((*|/) unary | implicit unary)* · unary := ±unary | pow
    pow := primary (^ unary)?   (right-assoc: 2^3^2 = 2^9, -2^2 = -4, 2^-1 = 0.5)

Nodes are tuples: ("num", v) · ("var", name, pos) · ("neg", a) · ("bin", op, a, b) · ("call", fn, [args], pos).
They compile to numpy-vectorised functions (plots, sampling) or to SymPy (CAS checks).
"""
from __future__ import annotations

import math
import re
from typing import Any, Callable, Iterable, Sequence


class ExprError(ValueError):
    def __init__(self, message: str, pos: int) -> None:
        super().__init__(f"{message} (at position {pos + 1})")
        self.pos = pos


# name -> (min args, max args); implementations live in _np_funcs / _sympy_funcs
FUNCTIONS: dict[str, tuple[int, int]] = {
    "sin": (1, 1), "cos": (1, 1), "tan": (1, 1), "asin": (1, 1), "acos": (1, 1), "atan": (1, 2),
    "sinh": (1, 1), "cosh": (1, 1), "tanh": (1, 1), "exp": (1, 1), "ln": (1, 1), "log": (1, 2),
    "sqrt": (1, 1), "abs": (1, 1), "floor": (1, 1), "ceil": (1, 1), "sign": (1, 1),
    "min": (1, 16), "max": (1, 16), "sec": (1, 1), "csc": (1, 1), "cot": (1, 1), "round": (1, 1), "cbrt": (1, 1),
}
ALIASES = {"arcsin": "asin", "arccos": "acos", "arctan": "atan", "sgn": "sign", "log10": "log"}
CONSTANTS = {"pi": math.pi, "e": math.e, "tau": 2 * math.pi}
GREEK = ["alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "phi", "rho", "sigma", "omega"]
UNICODE = {
    "π": "pi", "θ": "theta", "α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "λ": "lambda", "μ": "mu", "φ": "phi",
    "ρ": "rho", "σ": "sigma", "ω": "omega", "τ": "tau", "·": "*", "×": "*", "⋅": "*", "÷": "/", "−": "-", "–": "-",
    "√": "sqrt", "²": "^2", "³": "^3",
}

_NUM_RE = re.compile(r"(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+(?![\d.]))?")
_ID_RE = re.compile(r"[A-Za-z_][A-Za-z_0-9]*")


def normalize(src: str) -> str:
    return "".join(UNICODE.get(ch, ch) for ch in src).replace("**", "^")


def _split_ident(word: str, pos: int, known: set[str], out: list[tuple]) -> None:
    i = 0
    while i < len(word):
        rest = word[i:]
        m = re.match(r"\d+", rest)
        if m:
            out.append(("num", float(m.group(0)), pos + i))
            i += len(m.group(0))
            continue
        best = ""
        for name in known:
            if len(name) > len(best) and rest.startswith(name):
                best = name
        take = best or rest[0]
        out.append(("id", take, pos + i))
        i += len(take)


def tokenize(src: str, vars: Sequence[str] | None = None) -> list[tuple]:
    known = set(FUNCTIONS) | set(ALIASES) | set(CONSTANTS) | set(GREEK) | set(vars or ())
    out: list[tuple] = []
    i = 0
    while i < len(src):
        ch = src[i]
        if ch.isspace():
            i += 1
            continue
        m = _NUM_RE.match(src, i)
        if m:
            out.append(("num", float(m.group(0)), i))
            i = m.end()
            continue
        m = _ID_RE.match(src, i)
        if m:
            w = m.group(0)
            if w in known or re.fullmatch(r"[A-Za-z]+_[A-Za-z0-9]+", w):
                out.append(("id", w, i))
            else:
                _split_ident(w, i, known, out)
            i = m.end()
            continue
        if ch in "+-*/^(),|[]{}":
            out.append(("op", "(" if ch in "[{" else ")" if ch in "]}" else ch, i))
            i += 1
            continue
        raise ExprError(f'Unexpected character "{ch}"', i)
    out.append(("end", None, len(src)))
    return out


def _tok_text(t: tuple) -> str:
    return "end" if t[0] == "end" else (str(int(t[1])) if t[0] == "num" and float(t[1]).is_integer() else str(t[1]))


class _Parser:
    def __init__(self, toks: list[tuple], vars: Sequence[str] | None) -> None:
        self.toks = toks
        self.i = 0
        self.abs = 0
        self.vars = list(vars) if vars is not None else None

    def peek(self) -> tuple:
        return self.toks[self.i]

    def next(self) -> tuple:
        t = self.toks[self.i]
        self.i += 1
        return t

    def is_op(self, v: str, t: tuple | None = None) -> bool:
        t = t or self.peek()
        return t[0] == "op" and t[1] == v

    def expect(self, v: str, what: str) -> None:
        t = self.peek()
        if not self.is_op(v):
            raise ExprError(f"Missing {what}" if t[0] == "end" else f'Expected {what} but found "{_tok_text(t)}"', t[2])
        self.i += 1

    def parse_all(self):
        if self.peek()[0] == "end":
            raise ExprError("Empty expression", 0)
        n = self.add()
        t = self.peek()
        if t[0] != "end":
            raise ExprError('Unmatched ")"' if self.is_op(")") else f'Unexpected "{_tok_text(t)}"', t[2])
        return n

    def add(self):
        a = self.mul()
        while True:
            t = self.peek()
            if self.is_op("+") or self.is_op("-"):
                self.i += 1
                a = ("bin", t[1], a, self.mul())
            else:
                return a

    def starts_factor(self) -> bool:
        t = self.peek()
        return t[0] in ("num", "id") or self.is_op("(") or (self.is_op("|") and self.abs == 0)

    def mul(self):
        a = self.unary()
        while True:
            if self.is_op("*") or self.is_op("/"):
                op = self.next()[1]
                a = ("bin", op, a, self.unary())
            elif self.starts_factor():
                a = ("bin", "*", a, self.unary())
            else:
                return a

    def unary(self):
        if self.is_op("-"):
            self.i += 1
            return ("neg", self.unary())
        if self.is_op("+"):
            self.i += 1
            return self.unary()
        return self.pow()

    def pow(self):
        base = self.primary()
        if self.is_op("^"):
            self.i += 1
            return ("bin", "^", base, self.unary())
        return base

    def declared(self, name: str) -> bool:
        return bool(self.vars and name in self.vars)

    def primary(self):
        t = self.next()
        if t[0] == "num":
            return ("num", t[1])
        if t[0] == "op" and t[1] == "(":
            if self.is_op(")"):
                raise ExprError("Empty parentheses", self.peek()[2])
            n = self.add()
            self.expect(")", 'closing ")"')
            return n
        if t[0] == "op" and t[1] == "|":
            self.abs += 1
            n = self.add()
            self.abs -= 1
            self.expect("|", 'closing "|"')
            return ("call", "abs", [n], t[2])
        if t[0] == "id":
            name = ALIASES.get(t[1], t[1])
            if name in FUNCTIONS:
                return self.call(name, t[2])
            if name in CONSTANTS and not self.declared(name):
                return ("num", CONSTANTS[name])
            return ("var", name, t[2])
        if t[0] == "end":
            raise ExprError("Expression ends too early", t[2])
        raise ExprError('Unmatched ")"' if t[1] == ")" else f'Expected a number, variable or "(" but found "{t[1]}"', t[2])

    def call(self, fn: str, pos: int):
        lo, hi = FUNCTIONS[fn]
        power = None
        if self.is_op("^"):
            self.i += 1
            power = self.unary()
        if self.is_op("("):
            self.i += 1
            if self.is_op(")"):
                raise ExprError(f"{fn}() needs an argument", self.peek()[2])
            args = [self.add()]
            while self.is_op(","):
                self.i += 1
                args.append(self.add())
            self.expect(")", f'closing ")" for {fn}(')
        else:
            if self.peek()[0] == "end" or not self.starts_factor():
                raise ExprError(f"{fn} needs an argument", self.peek()[2])
            args = [self.pow()]
        if not lo <= len(args) <= hi:
            want = str(lo) if lo == hi else f"{lo} to {hi}"
            raise ExprError(f"{fn} takes {want} argument{'' if hi == 1 else 's'}, got {len(args)}", pos)
        node = ("call", fn, args, pos)
        return ("bin", "^", node, power) if power is not None else node


def parse(src: str, vars: Sequence[str] | None = None):
    return _Parser(tokenize(normalize(src), vars), vars).parse_all()


def _walk(n) -> Iterable[tuple]:
    yield n
    if n[0] == "neg":
        yield from _walk(n[1])
    elif n[0] == "bin":
        yield from _walk(n[2])
        yield from _walk(n[3])
    elif n[0] == "call":
        for a in n[2]:
            yield from _walk(a)


def variables_of(n) -> list[str]:
    return sorted({x[1] for x in _walk(n) if x[0] == "var"})


def check_vars(n, allowed: Sequence[str]) -> None:
    ok = set(allowed)
    for x in _walk(n):
        if x[0] == "var" and x[1] not in ok:
            use = f" (use {', '.join(allowed)})" if allowed else ""
            raise ExprError(f'Unknown variable "{x[1]}"{use}', x[2])


def compile_checked(src: str, vars: Sequence[str]):
    """parse + unknown-variable check (the client's ``compile(src, vars)``)."""
    n = parse(src, vars)
    check_vars(n, vars)
    return n


# ---------------------------------------------------------------------- numeric (numpy) evaluation
def _np_funcs():
    import numpy as np

    def log(x, b=None):
        return np.log10(x) if b is None else np.log(x) / np.log(b)

    def sign(x):
        return np.sign(x)

    return {
        "sin": np.sin, "cos": np.cos, "tan": np.tan, "asin": np.arcsin, "acos": np.arccos,
        "atan": lambda y, x=None: np.arctan(y) if x is None else np.arctan2(y, x),
        "sinh": np.sinh, "cosh": np.cosh, "tanh": np.tanh, "exp": np.exp, "ln": np.log, "log": log,
        "sqrt": np.sqrt, "abs": np.abs, "floor": np.floor, "ceil": np.ceil, "sign": sign,
        "min": lambda *a: np.minimum.reduce(np.broadcast_arrays(*a)), "max": lambda *a: np.maximum.reduce(np.broadcast_arrays(*a)),
        "sec": lambda x: 1 / np.cos(x), "csc": lambda x: 1 / np.sin(x), "cot": lambda x: 1 / np.tan(x),
        "round": lambda x: np.floor(np.asarray(x) + 0.5), "cbrt": np.cbrt,
    }


def _np_power(a, b):
    """Real odd roots like a calculator: (-8)^(1/3) = -2 (mirrors expr.ts ``power``)."""
    import numpy as np

    a = np.asarray(a, dtype=float)
    b = np.asarray(b, dtype=float)
    with np.errstate(all="ignore"):
        r = np.power(a, b)
        bad = np.isnan(r) & (a < 0) & np.isfinite(b)
        if np.any(bad):
            fix = np.full(np.broadcast(a, b).shape, np.nan)
            for q in range(3, 16, 2):
                p = np.round(b * q)
                hit = bad & (np.abs(p / q - b) < 1e-9) & np.isnan(fix)
                if np.any(hit):
                    sgn = np.where(np.mod(p, 2) == 0, 1.0, -1.0)
                    fix = np.where(hit, sgn * np.power(-a, b), fix)
            r = np.where(bad, fix, r)
    return r


def to_numpy(n) -> Callable[[dict[str, Any]], Any]:
    """Compile a node to ``f(scope)`` that works on floats and numpy arrays (NaN outside the domain)."""
    import numpy as np

    funcs = _np_funcs()

    def build(n):
        k = n[0]
        if k == "num":
            v = float(n[1])
            return lambda s: v
        if k == "var":
            name = n[1]
            return lambda s: s.get(name, float("nan"))
        if k == "neg":
            a = build(n[1])
            return lambda s: -np.asarray(a(s), dtype=float)
        if k == "call":
            f = funcs[n[1]]
            args = [build(a) for a in n[2]]
            return lambda s: f(*[np.asarray(a(s), dtype=float) for a in args])
        op, a, b = n[1], build(n[2]), build(n[3])
        if op == "+":
            return lambda s: np.add(a(s), b(s))
        if op == "-":
            return lambda s: np.subtract(a(s), b(s))
        if op == "*":
            return lambda s: np.multiply(a(s), b(s))
        if op == "/":
            return lambda s: np.divide(np.asarray(a(s), dtype=float), b(s))
        return lambda s: _np_power(a(s), b(s))

    f = build(n)

    def run(scope: dict[str, Any] | None = None):
        with np.errstate(all="ignore"):
            return f(scope or {})
    return run


def evaluate(src: str, scope: dict[str, float] | None = None) -> float:
    return float(to_numpy(parse(src))(scope or {}))


# ---------------------------------------------------------------------- SymPy
def to_sympy(n, symbols: dict[str, Any] | None = None):
    """Exact SymPy form: integer-valued literals become Integers and decimals Rationals, so CAS checks are exact."""
    import sympy as sp

    syms = symbols if symbols is not None else {}
    f = {
        "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "asin": sp.asin, "acos": sp.acos,
        "atan": lambda y, x=None: sp.atan(y) if x is None else sp.atan2(y, x),
        "sinh": sp.sinh, "cosh": sp.cosh, "tanh": sp.tanh, "exp": sp.exp, "ln": sp.log,
        "log": lambda x, b=None: sp.log(x, 10) if b is None else sp.log(x, b),
        "sqrt": sp.sqrt, "abs": sp.Abs, "floor": sp.floor, "ceil": sp.ceiling, "sign": sp.sign,
        "min": sp.Min, "max": sp.Max, "sec": sp.sec, "csc": sp.csc, "cot": sp.cot,
        "round": lambda x: sp.floor(x + sp.Rational(1, 2)), "cbrt": lambda x: sp.real_root(x, 3),
    }
    consts = {math.pi: sp.pi, math.e: sp.E, 2 * math.pi: 2 * sp.pi}

    def build(n):
        k = n[0]
        if k == "num":
            v = n[1]
            if v in consts:
                return consts[v]
            if float(v).is_integer():
                return sp.Integer(int(v))
            return sp.Rational(repr(float(v)))
        if k == "var":
            name = n[1]
            if name not in syms:
                syms[name] = sp.Symbol(name)
            return syms[name]
        if k == "neg":
            return -build(n[1])
        if k == "call":
            return f[n[1]](*[build(a) for a in n[2]])
        op, a, b = n[1], build(n[2]), build(n[3])
        return {"+": lambda: a + b, "-": lambda: a - b, "*": lambda: a * b, "/": lambda: a / b, "^": lambda: a ** b}[op]()

    return build(n)


# ---------------------------------------------------------------------- LaTeX -> ascii
LATEX_WORDS = {
    "cdot": "*", "times": "*", "div": "/", "pi": "pi", "theta": "theta", "alpha": "alpha", "beta": "beta", "gamma": "gamma",
    "delta": "delta", "epsilon": "epsilon", "varepsilon": "epsilon", "lambda": "lambda", "mu": "mu", "phi": "phi",
    "varphi": "phi", "rho": "rho", "sigma": "sigma", "omega": "omega", "tau": "tau", "vartheta": "theta",
}
LATEX_FUNCS = set(FUNCTIONS) | set(ALIASES)
LATEX_SPACES = {",", ";", ":", "!", " ", "quad", "qquad", "displaystyle", "textstyle", "left", "right", "big", "Big",
                "bigl", "bigr", "Bigl", "Bigr"}


def latex_to_expr(latex: str) -> str:
    """\\frac{a}{b}, \\sqrt{x}, \\sqrt[n]{x}, x^{2}, \\sin, \\cdot, \\left( \\right), \\pi, \\theta → ascii math.
    Unknown commands pass through so ``parse`` reports a positioned error (mirrors ``latexToExpr``)."""
    s = re.sub(r"\$+", "", latex).strip()
    st = {"i": 0}

    def read_command() -> str:
        st["i"] += 1
        m = re.match(r"(?:[A-Za-z]+|.)", s[st["i"]:], re.S)
        name = m.group(0) if m else ""
        st["i"] += len(name)
        return name

    def read_arg() -> str:
        while st["i"] < len(s) and s[st["i"]] == " ":
            st["i"] += 1
        if st["i"] < len(s) and s[st["i"]] == "{":
            st["i"] += 1
            return seq("}")
        if st["i"] < len(s) and s[st["i"]] == "\\":
            return command(read_command())
        if st["i"] < len(s):
            ch = s[st["i"]]
            st["i"] += 1
            return ch
        return ""

    def command(name: str) -> str:
        if name in ("frac", "dfrac", "tfrac"):
            a = read_arg()
            b = read_arg()
            return f"(({a})/({b}))"
        if name == "sqrt":
            if st["i"] < len(s) and s[st["i"]] == "[":
                st["i"] += 1
                n = seq("]")
                a = read_arg()
                return f"(({a})^(1/({n})))"
            return f"sqrt({read_arg()})"
        if name in ("operatorname", "mathrm", "mathit", "text", "textrm"):
            a = read_arg()
            return "" if name.startswith("text") else f" {a} "
        if name in ("{", "}"):
            return "(" if name == "{" else ")"
        if name == "|":
            return "|"
        if name in LATEX_SPACES:
            return " "
        if name == "log" and st["i"] < len(s) and s[st["i"]] == "_":
            st["i"] += 1
            return f" (1/ln({read_arg()})) ln "
        if name in LATEX_FUNCS:
            return f" {name} "
        if name in LATEX_WORDS:
            return f" {LATEX_WORDS[name]} "
        return "\\" + name

    def seq(close: str) -> str:
        out = ""
        while st["i"] < len(s):
            ch = s[st["i"]]
            if ch == close:
                st["i"] += 1
                return out
            if ch == "\\":
                out += command(read_command())
                continue
            if ch == "{":
                st["i"] += 1
                out += f"({seq('}')})"
                continue
            if ch == "^":
                st["i"] += 1
                out += f"^({read_arg()})"
                continue
            if ch == "_":
                st["i"] += 1
                a = read_arg()
                out += f"_{a}" if re.fullmatch(r"\w+", a) else ""
                continue
            out += ch
            st["i"] += 1
        return out

    return re.sub(r"\s+", " ", seq("\0")).strip()


def looks_like_latex(s: str) -> bool:
    return bool(re.search(r"\\[A-Za-z]|\^\{|_\{|\$", s))


def to_ascii(src: str) -> str:
    return (latex_to_expr(src) if looks_like_latex(src) else src).strip()


def parse_math(src: str, vars: Sequence[str] | None = None):
    return parse(to_ascii(src), vars)


def strip_fn_lhs(expr: str) -> str:
    return re.sub(r"^\s*(?:y|[a-z]\s*\(\s*x\s*\))\s*=\s*", "", expr, flags=re.I)


def strip_polar_lhs(expr: str) -> str:
    return re.sub(r"^\s*r(?:\s*\(\s*(?:theta|t)\s*\))?\s*=\s*", "", expr, flags=re.I)
