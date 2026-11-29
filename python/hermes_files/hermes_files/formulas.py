"""A small, closed spreadsheet formula evaluator, so created workbooks carry the values previews show.

xlsx files store each formula's last result next to the formula. Excel and Numbers recompute on open, but Quick Look,
mobile previews, thumbnails and ``openpyxl(data_only=True)`` only show that stored result. This module computes it for
the common functions with Excel's rules. Anything outside the closed list (unknown or volatile functions, array
formulas, other workbooks, cycles) is left uncomputed and never guessed; the caller can hand those to LibreOffice.
"""

from __future__ import annotations

import math
import re
import sys
import time
from collections.abc import Callable
from decimal import ROUND_DOWN, ROUND_HALF_UP, ROUND_UP, Decimal, InvalidOperation
from typing import Any

MAX_ROWS, MAX_COLS = 1_048_576, 16_384
VOLATILE = frozenset({"NOW", "TODAY", "RAND", "RANDBETWEEN", "RANDARRAY", "OFFSET", "INDIRECT", "CELL", "INFO"})
ERROR_CODES = ("#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A")

Key = tuple[str, int, int]  # (final sheet name, 0-based row, 0-based col)


class ExcelError:
    __slots__ = ("code",)

    def __init__(self, code: str) -> None:
        self.code = code

    def __eq__(self, other: object) -> bool:
        return isinstance(other, ExcelError) and other.code == self.code

    def __hash__(self) -> int:
        return hash(self.code)

    def __repr__(self) -> str:
        return f"ExcelError({self.code!r})"

    def __str__(self) -> str:
        return self.code


DIV0, VALUE, REF, NUM, NA, NAME = (ExcelError(c) for c in ("#DIV/0!", "#VALUE!", "#REF!", "#NUM!", "#N/A", "#NAME?"))


class GiveUp(Exception):
    """This cell cannot be computed here; ``reason`` is one of the REASON_* values or free text."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


REASON_CYCLE = "circular reference"
REASON_VOLATILE = "volatile"
REASON_BUDGET = "time budget"


class _Errored(Exception):
    """Internal: an Excel error value short-circuits the current expression."""

    def __init__(self, err: ExcelError) -> None:
        self.err = err


def is_formula(v: Any) -> bool:
    return isinstance(v, str) and len(v) > 1 and v.startswith("=")


# ---------------------------------------------------------------------------- references

_CELL = r"\$?[A-Za-z]{1,3}\$?\d+"
_COL = r"\$?[A-Za-z]{1,3}"
_ROW = r"\$?\d+"
_PART = rf"(?:{_CELL}|{_COL}|{_ROW})"
REF_RE = re.compile(rf"^(?:(?:'(?P<q>(?:[^']|'')+)'|(?P<s>[^'!]+))!)?(?P<a>{_PART})(?::(?P<b>{_PART}))?$")


def _col_num(letters: str) -> int:
    n = 0
    for ch in letters.upper():
        n = n * 26 + ord(ch) - 64
    return n


def _split_part(p: str) -> tuple[int | None, int | None]:
    """'$B$7' -> (row 6, col 1); 'B' -> (None, 1); '7' -> (6, None). 0-based."""
    p = p.replace("$", "")
    m = re.fullmatch(r"([A-Za-z]*)(\d*)", p)
    assert m
    col = _col_num(m.group(1)) - 1 if m.group(1) else None
    row = int(m.group(2)) - 1 if m.group(2) else None
    if (col is not None and col >= MAX_COLS) or (row is not None and not 0 <= row < MAX_ROWS):
        raise GiveUp(f"reference {p} is out of range")
    return row, col


class Range:
    """A rectangular block of cells on one sheet (inclusive, 0-based)."""

    __slots__ = ("c1", "c2", "ev", "r1", "r2", "sheet")

    def __init__(self, ev: _Evaluator, sheet: str, r1: int, c1: int, r2: int, c2: int) -> None:
        self.ev, self.sheet = ev, sheet
        self.r1, self.c1, self.r2, self.c2 = min(r1, r2), min(c1, c2), max(r1, r2), max(c1, c2)

    @property
    def shape(self) -> tuple[int, int]:
        return self.r2 - self.r1 + 1, self.c2 - self.c1 + 1

    def at(self, i: int, j: int) -> Any:
        return self.ev.cell(self.sheet, self.r1 + i, self.c1 + j)

    def values(self):
        """Row-major, clamped to the sheet's used range (cells beyond it are blank)."""
        used_r, used_c = self.ev.used(self.sheet)
        for r in range(self.r1, min(self.r2, used_r - 1) + 1):
            self.ev.tick()
            for c in range(self.c1, min(self.c2, used_c - 1) + 1):
                yield self.ev.cell(self.sheet, r, c)

    def count_cells(self) -> int:
        h, w = self.shape
        return h * w

    def scalar(self) -> Any:
        if self.shape != (1, 1):
            raise GiveUp("a range used where one value is expected (array formula)")
        return self.at(0, 0)


# ---------------------------------------------------------------------------- parsing

# Binary operators by precedence (Excel: comparison < & < +- < */ < ^; unary minus binds tighter than ^, then %).
_BIN_PREC = {"=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5}
_UNARY_PREC = 6


def parse(formula: str) -> Any:
    """Formula text -> a small AST of tuples. Raises GiveUp for syntax this evaluator does not support."""
    from openpyxl.formula import Tokenizer

    try:
        items = [t for t in Tokenizer(formula).items if t.type != "WHITE-SPACE"]
    except RecursionError:
        raise
    except Exception as e:
        raise GiveUp(f"cannot parse formula ({e})") from e
    p = _Parser(items)
    node = p.expr(0)
    if p.i != len(items):
        raise GiveUp("cannot parse formula")
    return node


class _Parser:
    def __init__(self, items: list) -> None:
        self.items, self.i = items, 0

    def peek(self):
        return self.items[self.i] if self.i < len(self.items) else None

    def take(self):
        t = self.peek()
        if t is None:
            raise GiveUp("cannot parse formula")
        self.i += 1
        return t

    def expr(self, min_prec: int) -> Any:
        left = self.unary()
        while True:
            t = self.peek()
            if t is None or t.type != "OPERATOR-INFIX" or t.value not in _BIN_PREC:
                if t is not None and t.type == "OPERATOR-INFIX":
                    raise GiveUp(f"operator {t.value!r} is not supported")
                return left
            prec = _BIN_PREC[t.value]
            if prec < min_prec:
                return left
            self.i += 1
            right = self.expr(prec + 1)  # all Excel binary operators are left-associative (even ^)
            left = ("bin", t.value, left, right)

    def unary(self) -> Any:
        t = self.peek()
        if t is not None and t.type == "OPERATOR-PREFIX":
            self.i += 1
            node = ("neg", self.unary()) if t.value == "-" else self.unary()
            return self.postfix(node)
        return self.postfix(self.primary())

    def postfix(self, node: Any) -> Any:
        while (t := self.peek()) is not None and t.type == "OPERATOR-POSTFIX" and t.value == "%":
            self.i += 1
            node = ("pct", node)
        return node

    def primary(self) -> Any:
        t = self.take()
        if t.type == "OPERAND":
            if t.subtype == "NUMBER":
                return ("lit", float(t.value) if re.search(r"[.eE]", t.value) else int(t.value))
            if t.subtype == "TEXT":
                return ("lit", t.value[1:-1].replace('""', '"'))
            if t.subtype == "LOGICAL":
                return ("lit", t.value.upper() == "TRUE")
            if t.subtype == "ERROR":
                return ("lit", ExcelError(t.value.upper()))
            if t.subtype == "RANGE":
                return ("ref", _parse_ref(t.value))
            raise GiveUp("cannot parse formula")
        if t.type == "PAREN" and t.subtype == "OPEN":
            node = self.expr(0)
            close = self.take()
            if not (close.type == "PAREN" and close.subtype == "CLOSE"):
                raise GiveUp("cannot parse formula")
            return node
        if t.type == "FUNC" and t.subtype == "OPEN":
            name = t.value[:-1].upper()
            for prefix in ("_XLFN._XLWS.", "_XLFN.", "_XLWS."):
                name = name.removeprefix(prefix)
            if not re.fullmatch(r"[A-Z][A-Z0-9.]*", name):
                raise GiveUp("cannot parse formula")
            args: list[Any] = []
            if (n := self.peek()) is not None and n.type == "FUNC" and n.subtype == "CLOSE":
                self.i += 1
                return ("fn", name, args)
            while True:
                n = self.peek()
                if n is not None and ((n.type == "SEP" and n.subtype == "ARG") or (n.type == "FUNC" and n.subtype == "CLOSE")):
                    args.append(("missing",))
                else:
                    args.append(self.expr(0))
                sep = self.take()
                if sep.type == "SEP" and sep.subtype == "ARG":
                    continue
                if sep.type == "FUNC" and sep.subtype == "CLOSE":
                    return ("fn", name, args)
                raise GiveUp("cannot parse formula")
        raise GiveUp("array constants and other syntax are not supported")


def _parse_ref(text: str) -> tuple[str | None, int | None, int | None, int | None, int | None]:
    """-> (sheet as written or None, r1, c1, r2, c2); None row/col means a whole column/row."""
    m = REF_RE.match(text)
    if not m:
        raise GiveUp(f"named ranges and external references are not supported ({text[:60]})")
    sheet = m.group("q").replace("''", "'") if m.group("q") is not None else m.group("s")
    if sheet is not None and ("[" in sheet or ":" in sheet):
        raise GiveUp("references to other workbooks or 3-D references are not supported")
    a = _split_part(m.group("a"))
    b = _split_part(m.group("b")) if m.group("b") else a
    if (a[0] is None) != (b[0] is None) or (a[1] is None) != (b[1] is None):
        raise GiveUp(f"unsupported reference {text[:60]}")
    if a[0] is None and a[1] is None:
        raise GiveUp(f"unsupported reference {text[:60]}")
    if not m.group("b") and (a[0] is None or a[1] is None):
        raise GiveUp(f"named ranges are not supported ({text[:60]})")
    return sheet, a[0], a[1], b[0], b[1]


# ---------------------------------------------------------------------------- values

def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _raise_err(v: Any) -> Any:
    if isinstance(v, ExcelError):
        raise _Errored(v)
    return v


def to_num(v: Any) -> float | int:
    """Arithmetic coercion: blank -> 0, bool -> 1/0, numeric text -> number, other text -> #VALUE!."""
    _raise_err(v)
    if v is None:
        return 0
    if isinstance(v, bool):
        return int(v)
    if _is_num(v):
        return _check_num(v)
    if isinstance(v, str):
        s = v.strip()
        try:
            if s and re.fullmatch(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?%?", s):
                return _check_num(float(s[:-1]) / 100 if s.endswith("%") else _intify(float(s)))
        except ValueError:
            pass
        if _EXCEL_READS_AS_NUMBER.fullmatch(s):
            # Excel turns '2024-01-15', '10:30 AM', '$1,200' or '15 Jan 2024' into numbers by locale rules we
            # do not copy. Never call that #VALUE! (it is not); leave the cell to LibreOffice or Excel.
            raise GiveUp("text that Excel reads as a date, time or amount")
    raise _Errored(VALUE)


# Text with a digit made only of digits, separators, currency signs, month names and AM/PM: a date, time, amount.
_EXCEL_READS_AS_NUMBER = re.compile(
    r"(?=.*\d)(?:[\d\s,.:/\-+()%$\u20ac\u00a3\u00a5]|[ap]\.?m\.?\b|t(?=\d)|z$"
    r"|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?)+",
    re.IGNORECASE,
)


def to_text(v: Any) -> str:
    _raise_err(v)
    if v is None:
        return ""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if _is_num(v):
        return num_text(v)
    return str(v)


def num_text(v: float) -> str:
    """A number as Excel's General format writes it into text (up to 15 significant digits)."""
    if isinstance(v, int):
        return str(v)
    v = round15(v)
    if isinstance(v, int):
        return str(v)
    s = f"{v:.15g}"
    if "e" in s:
        raise GiveUp("number formatting in text")
    return s


def to_bool(v: Any) -> bool:
    _raise_err(v)
    if v is None:
        return False
    if isinstance(v, bool):
        return v
    if _is_num(v):
        return v != 0
    if isinstance(v, str) and v.upper() in ("TRUE", "FALSE"):
        return v.upper() == "TRUE"
    raise _Errored(VALUE)


def _intify(x: float) -> float | int:
    if isinstance(x, float) and x.is_integer() and abs(x) < 2 ** 53:
        return int(x)
    return x


def round15(x: float) -> float | int:
    """Excel keeps 15 significant digits: 0.1+0.2 is stored as 0.3, 12345678901234567890 as 1.23456789012346E+19."""
    if isinstance(x, int):
        if abs(x) < 10 ** 15:
            return x
        x = _check_num(x if abs(x) > 2 ** 53 else float(x))
    if not math.isfinite(x):
        return x
    if x == 0:
        return 0
    return _intify(float(f"{x:.15g}"))


def _check_num(x: float) -> float | int:
    """A numeric result Excel can hold: exact ints stay ints up to 2**53, beyond that a float; inf -> #NUM!."""
    if isinstance(x, int) and not isinstance(x, bool) and abs(x) > 2 ** 53:
        try:
            x = float(x)
        except OverflowError:
            raise _Errored(NUM) from None
    if isinstance(x, float) and not math.isfinite(x):
        raise _Errored(NUM)
    return x


def _type_rank(v: Any) -> int:
    if _is_num(v):
        return 0
    if isinstance(v, str):
        return 1
    return 2  # bool


def compare(a: Any, b: Any) -> int:
    """Excel ordering: numbers < text < logicals; text is case-insensitive; blank acts as 0, "" or FALSE."""
    _raise_err(a)
    _raise_err(b)
    if a is None and b is None:
        return 0
    if a is None:
        a = 0 if _is_num(b) else "" if isinstance(b, str) else False
    if b is None:
        b = 0 if _is_num(a) else "" if isinstance(a, str) else False
    ra, rb = _type_rank(a), _type_rank(b)
    if ra != rb:
        return -1 if ra < rb else 1
    if ra == 1:
        a, b = a.lower(), b.lower()
    elif ra == 0:
        a, b = round15(a), round15(b)
    return (a > b) - (a < b)


# ---------------------------------------------------------------------------- evaluator

class _Fail:
    __slots__ = ("reason",)

    def __init__(self, reason: str) -> None:
        self.reason = reason


_PENDING = object()


class _Evaluator:
    def __init__(self, sheets: list[tuple[str, list[list[Any]]]], aliases: dict[str, str], budget_s: float) -> None:
        self.grid = {name: rows for name, rows in sheets}
        self.extent = {name: (len(rows), max((len(r) for r in rows), default=0)) for name, rows in sheets}
        self.lookup: dict[str, str] = {}
        for name, _ in sheets:
            self.lookup.setdefault(name.lower(), name)
        for given, final in aliases.items():
            self.lookup.setdefault(given.lower(), final)
        self.memo: dict[Key, Any] = {}
        self.deadline = time.monotonic() + max(budget_s, 0.0)
        self.steps = 0
        self.current_sheet = ""

    def tick(self) -> None:
        """Cheap budget check for long range scans (one big SUM per row must not run for minutes)."""
        self.steps += 1
        if self.steps % 4096 == 0 and time.monotonic() > self.deadline:
            raise GiveUp(REASON_BUDGET)

    def used(self, sheet: str) -> tuple[int, int]:
        return self.extent[sheet]

    def raw(self, sheet: str, r: int, c: int) -> Any:
        rows = self.grid[sheet]
        if r < len(rows) and c < len(rows[r]):
            return rows[r][c]
        return None

    def cell(self, sheet: str, r: int, c: int) -> Any:
        v = self.raw(sheet, r, c)
        if not is_formula(v):
            return v
        return self.formula_value((sheet, r, c))

    def formula_value(self, key: Key) -> Any:
        got = self.memo.get(key, None)
        if got is _PENDING:
            raise GiveUp(REASON_CYCLE)
        if isinstance(got, _Fail):
            raise GiveUp(got.reason)
        if key in self.memo:
            return got
        if time.monotonic() > self.deadline:
            raise GiveUp(REASON_BUDGET)
        self.memo[key] = _PENDING
        outer = self.current_sheet
        self.current_sheet = key[0]
        try:
            v = self.top(parse(self.raw(*key)))
        except GiveUp as e:
            self.memo[key] = _Fail(e.reason)
            raise
        except RecursionError:
            self.memo[key] = _Fail("formula chain too deep")
            raise GiveUp("formula chain too deep") from None
        finally:
            self.current_sheet = outer
        self.memo[key] = v
        return v

    def top(self, node: Any) -> Any:
        try:
            v = self.ev(node)
            if isinstance(v, Range):
                v = v.scalar()
        except _Errored as e:
            return e.err
        if v is None:
            return 0  # a formula pointing at a blank cell shows 0
        if _is_num(v):
            v = _check_num_value(v)
        return v

    # nodes ---------------------------------------------------------------
    def ev(self, node: Any) -> Any:
        kind = node[0]
        if kind == "lit":
            return node[1]
        if kind == "ref":
            return self.ref(node[1])
        if kind == "missing":
            return None
        if kind == "neg":
            return _check_num(-to_num(self.scalar(node[1])))
        if kind == "pct":
            return _check_num(to_num(self.scalar(node[1])) / 100)
        if kind == "bin":
            return self.binary(node[1], node[2], node[3])
        if kind == "fn":
            return self.call(node[1], node[2])
        raise GiveUp("cannot parse formula")

    def scalar(self, node: Any) -> Any:
        v = self.ev(node)
        if isinstance(v, Range):
            v = v.scalar()
        return v

    def ref(self, spec: tuple) -> Range:
        sheet, r1, c1, r2, c2 = spec
        if sheet is None:
            name = self.current_sheet
        else:
            name = self.lookup.get(sheet.lower())
            if name is None:
                raise _Errored(REF)
        used_r, used_c = self.used(name)
        if r1 is None:  # whole column(s)
            r1, r2 = 0, max(used_r - 1, 0)
        if c1 is None:  # whole row(s)
            c1, c2 = 0, max(used_c - 1, 0)
        return Range(self, name, r1, c1, r2, c2)

    def binary(self, op: str, a_node: Any, b_node: Any) -> Any:
        a, b = self.scalar(a_node), self.scalar(b_node)
        if op == "&":
            return to_text(a) + to_text(b)
        if op in ("=", "<>", "<", ">", "<=", ">="):
            c = compare(a, b)
            return {"=": c == 0, "<>": c != 0, "<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0}[op]
        x, y = to_num(a), to_num(b)
        if op == "+":
            return _check_num(x + y)
        if op == "-":
            return _check_num(x - y)
        if op == "*":
            return _check_num(x * y)
        if op == "/":
            if y == 0:
                raise _Errored(DIV0)
            return _check_num(x / y)
        if op == "^":
            return _power(x, y)
        raise GiveUp(f"operator {op} is not supported")

    def call(self, name: str, args: list[Any]) -> Any:
        if name in VOLATILE:
            raise GiveUp(REASON_VOLATILE)
        if name in _LAZY:
            return _LAZY[name](self, args)
        fn = FUNCTIONS.get(name)
        if fn is None:
            raise GiveUp(f"function {name} is not supported here")
        return fn(*[self.ev(a) for a in args])


def _check_num_value(v: float) -> Any:
    try:
        return round15(_check_num(v))
    except _Errored as e:
        return e.err


def _power(x: float, y: float) -> Any:
    if x == 0 and y == 0:
        raise _Errored(NUM)
    if x == 0 and y < 0:
        raise _Errored(DIV0)
    try:
        # Float power: an exact int power such as 2**100000 is huge, slow and not what Excel computes.
        r = float(x) ** float(y)
    except OverflowError:
        raise _Errored(NUM) from None
    if isinstance(r, complex):
        raise _Errored(NUM)
    return _check_num(r)


# ---------------------------------------------------------------------------- functions

def _arg_count(args: tuple, lo: int, hi: int) -> None:
    if not lo <= len(args) <= hi:
        raise GiveUp("wrong number of arguments")


def _sc(v: Any) -> Any:
    """A function argument used as one value."""
    if isinstance(v, Range):
        v = v.scalar()
    return v


def _numbers(args: tuple) -> list[float | int]:
    """Aggregate rule: ranges/references contribute numbers only (text, logicals, blanks skipped; errors propagate);
    direct arguments are coerced (TRUE -> 1, "3" -> 3, "x" -> #VALUE!)."""
    out: list[float | int] = []
    for a in args:
        if isinstance(a, Range):
            for v in a.values():
                _raise_err(v)
                if _is_num(v):
                    out.append(v)
        elif a is None:
            continue
        else:
            out.append(to_num(a))
    return out


def _fsum(nums: list) -> float | int:
    if all(isinstance(n, int) for n in nums):
        return sum(nums)
    return _check_num(math.fsum(nums))


def f_sum(*args: Any) -> Any:
    return _fsum(_numbers(args))


def f_average(*args: Any) -> Any:
    nums = _numbers(args)
    if not nums:
        raise _Errored(DIV0)
    return _fsum(nums) / len(nums)


def f_min(*args: Any) -> Any:
    nums = _numbers(args)
    return min(nums) if nums else 0


def f_max(*args: Any) -> Any:
    nums = _numbers(args)
    return max(nums) if nums else 0


def f_product(*args: Any) -> Any:
    nums = _numbers(args)
    if not nums:
        return 0
    r: float | int = 1
    for n in nums:
        r *= n
    return _check_num(r)


def f_median(*args: Any) -> Any:
    nums = sorted(_numbers(args))
    if not nums:
        raise _Errored(NUM)
    k = len(nums) // 2
    return nums[k] if len(nums) % 2 else (nums[k - 1] + nums[k]) / 2


def f_count(*args: Any) -> Any:
    n = 0
    for a in args:
        if isinstance(a, Range):
            n += sum(1 for v in a.values() if _is_num(v))
        elif a is not None and not isinstance(a, ExcelError):
            try:
                to_num(a)
                n += 1
            except _Errored:
                pass
    return n


def f_counta(*args: Any) -> Any:
    n = 0
    for a in args:
        if isinstance(a, Range):
            n += sum(1 for v in a.values() if v is not None)
        else:
            n += 1
    return n


def f_countblank(rng: Any) -> Any:
    if not isinstance(rng, Range):
        raise GiveUp("COUNTBLANK needs a range")
    filled = sum(1 for v in rng.values() if v is not None and v != "")
    return rng.count_cells() - filled


def _round(x: Any, digits: Any, mode: str) -> Any:
    x, d = to_num(_sc(x)), int(to_num(_sc(digits)))
    try:
        q = Decimal(f"{x:.15g}").scaleb(d).quantize(Decimal(1), rounding=mode).scaleb(-d)
    except InvalidOperation:
        raise _Errored(NUM) from None
    return _intify(float(q))


def f_round(x: Any, digits: Any = 0) -> Any:
    return _round(x, digits, ROUND_HALF_UP)


def f_roundup(x: Any, digits: Any = 0) -> Any:
    return _round(x, digits, ROUND_UP)


def f_rounddown(x: Any, digits: Any = 0) -> Any:
    return _round(x, digits, ROUND_DOWN)


def f_int(x: Any) -> Any:
    return math.floor(to_num(_sc(x)))


def f_abs(x: Any) -> Any:
    return abs(to_num(_sc(x)))


def f_sqrt(x: Any) -> Any:
    v = to_num(_sc(x))
    if v < 0:
        raise _Errored(NUM)
    return math.sqrt(v)


def f_power(x: Any, y: Any) -> Any:
    return _power(to_num(_sc(x)), to_num(_sc(y)))


def f_mod(x: Any, y: Any) -> Any:
    a, b = to_num(_sc(x)), to_num(_sc(y))
    if b == 0:
        raise _Errored(DIV0)
    return a - b * math.floor(a / b)


def f_pi() -> Any:
    return math.pi


def _logicals(args: tuple) -> list[bool]:
    out: list[bool] = []
    for a in args:
        if isinstance(a, Range):
            for v in a.values():
                _raise_err(v)
                if isinstance(v, bool) or _is_num(v):
                    out.append(bool(v))
        elif a is not None:
            out.append(to_bool(a))
    if not out:
        raise _Errored(VALUE)
    return out


def f_and(*args: Any) -> Any:
    return all(_logicals(args))


def f_or(*args: Any) -> Any:
    return any(_logicals(args))


def f_not(x: Any) -> Any:
    return not to_bool(_sc(x))


def f_concat(*args: Any) -> Any:
    parts: list[str] = []
    for a in args:
        if isinstance(a, Range):
            parts.extend(to_text(v) for v in a.values())
        else:
            parts.append(to_text(a))
    return _text_limit("".join(parts))


def f_concatenate(*args: Any) -> Any:
    return _text_limit("".join(to_text(_sc(a)) for a in args))


def _text_limit(s: str) -> str:
    if len(s) > 32767:
        raise _Errored(VALUE)
    return s


def f_len(x: Any) -> Any:
    return len(to_text(_sc(x)))


def f_upper(x: Any) -> Any:
    return to_text(_sc(x)).upper()


def f_lower(x: Any) -> Any:
    return to_text(_sc(x)).lower()


def f_trim(x: Any) -> Any:
    return " ".join(p for p in to_text(_sc(x)).split(" ") if p)


def _count_arg(n: Any, default: int = 1) -> int:
    n = _sc(n)
    k = default if n is None else int(to_num(n))
    if k < 0:
        raise _Errored(VALUE)
    return k


def f_left(text: Any, n: Any = None) -> Any:
    return to_text(_sc(text))[:_count_arg(n)]


def f_right(text: Any, n: Any = None) -> Any:
    s, k = to_text(_sc(text)), _count_arg(n)
    return s[max(0, len(s) - k):] if k else ""


def f_mid(text: Any, start: Any, n: Any) -> Any:
    s, st, k = to_text(_sc(text)), int(to_num(_sc(start))), int(to_num(_sc(n)))
    if st < 1 or k < 0:
        raise _Errored(VALUE)
    return s[st - 1:st - 1 + k]


# criteria (SUMIF/COUNTIF/AVERAGEIF) and exact lookups ----------------------

def _wild(pattern: str) -> re.Pattern[str] | None:
    if not re.search(r"(?<!~)[*?]", pattern) and "~" not in pattern:
        return None
    out, i = [], 0
    while i < len(pattern):
        ch = pattern[i]
        if ch == "~" and i + 1 < len(pattern) and pattern[i + 1] in "*?~":
            out.append(re.escape(pattern[i + 1]))
            i += 2
            continue
        out.append(".*" if ch == "*" else "." if ch == "?" else re.escape(ch))
        i += 1
    return re.compile("".join(out), re.IGNORECASE | re.DOTALL)


def _equals(cell: Any, want: Any) -> bool:
    """Exact-match equality used by lookups and '=' criteria (text is case-insensitive and allows * ? wildcards)."""
    if isinstance(want, str):
        if not isinstance(cell, str):
            return False
        rx = _wild(want)
        return bool(rx.fullmatch(cell)) if rx else cell.lower() == want.lower()
    if isinstance(want, bool) or isinstance(cell, bool):
        return isinstance(want, bool) and isinstance(cell, bool) and want == cell
    if _is_num(want):
        return _is_num(cell) and round15(cell) == round15(want)
    return False


def _crit_equals(cell: Any, want: Any) -> bool:
    """Criteria equality: like _equals, but a number criterion also matches numeric text ("150"), as Excel does."""
    if _equals(cell, want):
        return True
    if _is_num(want) and not isinstance(want, bool) and isinstance(cell, str):
        try:
            return round15(to_num(cell.strip())) == round15(want)
        except _Errored:
            return False
    return False


def _criteria(crit: Any) -> Callable[[Any], bool]:
    crit = _raise_err(_sc(crit))
    if crit is None:
        crit = 0
    if not isinstance(crit, str):
        return lambda v: not isinstance(v, ExcelError) and _crit_equals(v, crit)
    m = re.match(r"^(<=|>=|<>|<|>|=)?(.*)$", crit, re.DOTALL)
    assert m
    op, rest = m.group(1) or "", m.group(2)
    target: Any = rest
    num = None
    try:
        num = to_num(rest) if rest.strip() else None
    except _Errored:
        num = None
    if rest.upper() in ("TRUE", "FALSE"):
        target = rest.upper() == "TRUE"
    elif num is not None:
        target = num
    if op in ("", "="):
        if rest == "":
            return lambda v: v is None or v == "" if op == "=" or crit == "" else False
        return lambda v: not isinstance(v, ExcelError) and _crit_equals(v, target)
    if op == "<>":
        if rest == "":
            return lambda v: v is not None and v != ""
        return lambda v: not (not isinstance(v, ExcelError) and _crit_equals(v, target))

    def ordered(v: Any) -> bool:
        if isinstance(v, ExcelError) or v is None:
            return False
        if _is_num(target) != _is_num(v) or isinstance(v, bool) != isinstance(target, bool):
            return False
        c = compare(v, target)
        return {"<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0}[op]
    return ordered


def _cells(rng: Range) -> list[tuple[int, int, Any]]:
    h, w = rng.shape
    used_r, used_c = rng.ev.used(rng.sheet)
    out = []
    for i in range(min(h, max(used_r - rng.r1, 0))):
        rng.ev.tick()
        for j in range(min(w, max(used_c - rng.c1, 0))):
            out.append((i, j, rng.at(i, j)))
    return out


def _if_family(rng: Any, crit: Any, sum_rng: Any) -> tuple[list[float | int], int]:
    if not isinstance(rng, Range) or (sum_rng is not None and not isinstance(sum_rng, Range)):
        raise GiveUp("criteria functions need ranges")
    test = _criteria(crit)
    target = sum_rng or rng
    nums, matched = [], 0
    for i, j, v in _cells(rng):
        if test(v):
            matched += 1
            t = target.at(i, j) if sum_rng is not None else v
            _raise_err(t)
            if _is_num(t):
                nums.append(t)
    return nums, matched


def f_sumif(rng: Any, crit: Any, sum_rng: Any = None) -> Any:
    return _fsum(_if_family(rng, crit, sum_rng)[0])


def f_averageif(rng: Any, crit: Any, sum_rng: Any = None) -> Any:
    nums = _if_family(rng, crit, sum_rng)[0]
    if not nums:
        raise _Errored(DIV0)
    return _fsum(nums) / len(nums)


def f_countif(rng: Any, crit: Any) -> Any:
    if not isinstance(rng, Range):
        raise GiveUp("COUNTIF needs a range")
    test = _criteria(crit)
    h, w = rng.shape
    hits = sum(1 for _, _, v in _cells(rng) if test(v))
    if test(None):  # blank criteria also match the cells beyond the used range
        hits += h * w - len(_cells(rng))
    return hits


def f_sumproduct(*args: Any) -> Any:
    if not args:
        raise GiveUp("wrong number of arguments")
    shape = None
    cols: list[list[Any]] = []
    for a in args:
        if isinstance(a, Range):
            if shape is not None and a.shape != shape:
                raise _Errored(VALUE)
            shape = a.shape
            h, w = a.shape
            vals: list[Any] = []
            for i in range(h):
                a.ev.tick()
                vals.extend(a.at(i, j) for j in range(w))
            cols.append(vals)
        else:
            if shape not in (None, (1, 1)):
                raise _Errored(VALUE)
            shape = (1, 1)
            cols.append([a])
    total: list[float | int] = []
    for vals in zip(*cols):
        p: float | int = 1
        for v in vals:
            _raise_err(v)
            p *= v if _is_num(v) else 0
        total.append(p)
    return _fsum(total)


def _exact_flag(v: Any) -> bool:
    v = _sc(v)
    return v is not None and not to_bool(v)


def f_vlookup(value: Any, table: Any, col: Any, exact: Any = None) -> Any:
    if not isinstance(table, Range):
        raise GiveUp("VLOOKUP needs a range")
    if not _exact_flag(exact):
        raise GiveUp("approximate VLOOKUP is not supported here")
    want = _raise_err(_sc(value))
    k = int(to_num(_sc(col)))
    h, w = table.shape
    if k < 1:
        raise _Errored(VALUE)
    if k > w:
        raise _Errored(REF)
    used_r = table.ev.used(table.sheet)[0]
    for i in range(min(h, max(used_r - table.r1, 0))):
        table.ev.tick()
        if _equals(table.at(i, 0), want if want is not None else 0):
            v = table.at(i, k - 1)
            return 0 if v is None else v
    raise _Errored(NA)


def f_match(value: Any, rng: Any, mtype: Any = None) -> Any:
    if not isinstance(rng, Range):
        raise GiveUp("MATCH needs a range")
    if mtype is None or to_num(_sc(mtype)) != 0:
        raise GiveUp("only exact MATCH (match_type 0) is supported here")
    h, w = rng.shape
    if h != 1 and w != 1:
        raise _Errored(NA)
    want = _raise_err(_sc(value))
    for n in range(min(max(h, w), max(rng.ev.used(rng.sheet)[0 if w == 1 else 1] - (rng.r1 if w == 1 else rng.c1), 0))):
        rng.ev.tick()
        v = rng.at(n, 0) if w == 1 else rng.at(0, n)
        if _equals(v, want if want is not None else 0):
            return n + 1
    raise _Errored(NA)


def f_index(rng: Any, row: Any, col: Any = None) -> Any:
    if not isinstance(rng, Range):
        raise GiveUp("INDEX needs a range")
    h, w = rng.shape
    r = int(to_num(_sc(row)))
    c = None if col is None else int(to_num(_sc(col)))
    if c is None:
        if h == 1 and w > 1:
            r, c = 1, r
        else:
            c = 1
    if r == 0 or c == 0:
        raise GiveUp("INDEX of a whole row or column is not supported here")
    if not (1 <= r <= h and 1 <= c <= w):
        raise _Errored(REF)
    return rng.at(r - 1, c - 1)


# lazy (short-circuit) functions -------------------------------------------

def _lazy_if(ev: _Evaluator, args: list[Any]) -> Any:
    _arg_count(tuple(args), 1, 3)
    cond = to_bool(ev.scalar(args[0]))
    if cond:
        return ev.scalar(args[1]) if len(args) > 1 and args[1] != ("missing",) else (True if len(args) < 2 else 0)
    if len(args) > 2:
        return 0 if args[2] == ("missing",) else ev.scalar(args[2])
    return False


def _lazy_iferror(ev: _Evaluator, args: list[Any]) -> Any:
    _arg_count(tuple(args), 2, 2)
    try:
        v = ev.scalar(args[0])
    except _Errored:
        return ev.scalar(args[1])
    if isinstance(v, ExcelError):
        return ev.scalar(args[1])
    return v


_LAZY: dict[str, Callable[[_Evaluator, list[Any]], Any]] = {"IF": _lazy_if, "IFERROR": _lazy_iferror}


def _fixed(fn: Callable, lo: int, hi: int) -> Callable:
    def wrapped(*args: Any) -> Any:
        _arg_count(args, lo, hi)
        return fn(*args)
    return wrapped


def _scalars(fn: Callable, lo: int, hi: int) -> Callable:
    """Fixed-arity function whose direct error arguments propagate."""
    def wrapped(*args: Any) -> Any:
        _arg_count(args, lo, hi)
        for a in args:
            if not isinstance(a, Range):
                _raise_err(a)
        return fn(*args)
    return wrapped


FUNCTIONS: dict[str, Callable[..., Any]] = {
    "SUM": f_sum, "AVERAGE": f_average, "MIN": f_min, "MAX": f_max, "COUNT": f_count, "COUNTA": f_counta,
    "COUNTBLANK": _fixed(f_countblank, 1, 1), "PRODUCT": f_product, "MEDIAN": f_median,
    "ROUND": _scalars(f_round, 1, 2), "ROUNDUP": _scalars(f_roundup, 1, 2), "ROUNDDOWN": _scalars(f_rounddown, 1, 2),
    "INT": _scalars(f_int, 1, 1), "ABS": _scalars(f_abs, 1, 1), "SQRT": _scalars(f_sqrt, 1, 1),
    "POWER": _scalars(f_power, 2, 2), "MOD": _scalars(f_mod, 2, 2), "PI": _fixed(f_pi, 0, 0),
    "AND": f_and, "OR": f_or, "NOT": _scalars(f_not, 1, 1),
    "CONCAT": f_concat, "CONCATENATE": f_concatenate, "LEN": _scalars(f_len, 1, 1),
    "UPPER": _scalars(f_upper, 1, 1), "LOWER": _scalars(f_lower, 1, 1), "TRIM": _scalars(f_trim, 1, 1),
    "LEFT": _scalars(f_left, 1, 2), "RIGHT": _scalars(f_right, 1, 2), "MID": _scalars(f_mid, 3, 3),
    "SUMIF": _scalars(f_sumif, 2, 3), "COUNTIF": _scalars(f_countif, 2, 2), "AVERAGEIF": _scalars(f_averageif, 2, 3),
    "SUMPRODUCT": f_sumproduct, "VLOOKUP": _scalars(f_vlookup, 3, 4), "INDEX": _scalars(f_index, 2, 3),
    "MATCH": _scalars(f_match, 2, 3),
}


# ---------------------------------------------------------------------------- API

def evaluate_detailed(sheets: list[tuple[str, list[list[Any]]]], budget_s: float = 5.0,
                      aliases: dict[str, str] | None = None,
                      only: set[str] | None = None) -> tuple[dict[Key, Any], dict[Key, str]]:
    """-> (computed values, reasons for the formula cells left uncomputed).

    ``sheets`` are (final name, rows); ``aliases`` maps a name as the caller wrote it to its final name so references
    written either way resolve. ``only`` limits which sheets' formulas are evaluated (their dependencies still are).
    Values are Python numbers/str/bool or ExcelError; numbers keep 15 significant digits.
    """
    ev = _Evaluator(sheets, aliases or {}, budget_s)
    values: dict[Key, Any] = {}
    failed: dict[Key, str] = {}
    # Each reference hop costs a handful of (pure Python) frames; allow chains of ~1,500 cells, then give up cleanly.
    limit = sys.getrecursionlimit()
    sys.setrecursionlimit(max(limit, 12_000))
    try:
        _evaluate_all(ev, sheets, only, values, failed)
    finally:
        sys.setrecursionlimit(limit)
    return values, failed


def _evaluate_all(ev: _Evaluator, sheets: list[tuple[str, list[list[Any]]]], only: set[str] | None,
                  values: dict[Key, Any], failed: dict[Key, str]) -> None:
    for name, rows in sheets:
        if only is not None and name not in only:
            continue
        for r, row in enumerate(rows):
            for c, v in enumerate(row):
                if not is_formula(v):
                    continue
                key = (name, r, c)
                if time.monotonic() > ev.deadline and key not in ev.memo:
                    failed[key] = REASON_BUDGET
                    continue
                try:
                    values[key] = ev.formula_value(key)
                except GiveUp as e:
                    failed[key] = e.reason


def evaluate(sheets: list[tuple[str, list[list[Any]]]], budget_s: float = 5.0,
             aliases: dict[str, str] | None = None) -> dict[Key, Any]:
    """Each computable formula cell -> its value (number, text, bool or ExcelError). Others are left out."""
    return evaluate_detailed(sheets, budget_s, aliases)[0]
