"""GraphSpec validation (contract §3): a Python mirror of the zod schema in ``packages/protocol/src/edu.ts`` plus the
client's ``parseGraphSpec`` expression checks. ``validate`` returns ``(spec, warnings)`` with LaTeX expressions
normalised to ascii math, or raises ``SpecError`` with a path-qualified, model-friendly message."""
from __future__ import annotations

import math
import re
from typing import Any

from . import expr as E

KINDS = ("fn", "param", "polar", "point", "segment", "vector", "ineq", "vline")
_COLOR_MAX = 32
_LABEL_MAX = 80
_SLIDER_RE = re.compile(r"^[a-zA-Z]\w{0,11}$")


class SpecError(ValueError):
    pass


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _range(v: Any, where: str) -> list[float]:
    if not (isinstance(v, (list, tuple)) and len(v) == 2 and all(_num(x) for x in v)):
        raise SpecError(f"{where}: expected [number, number]")
    return [v[0], v[1]]


def _str(v: Any, where: str, maxlen: int, required: bool = True) -> str | None:
    if v is None and not required:
        return None
    if not isinstance(v, str):
        raise SpecError(f"{where}: expected a string")
    if len(v) > maxlen:
        raise SpecError(f"{where}: at most {maxlen} characters")
    return v


_ALLOWED = {
    "fn": {"kind", "expr", "color", "label", "domain", "dashed"},
    "param": {"kind", "x", "y", "t", "color", "label"},
    "polar": {"kind", "r", "theta", "color", "label"},
    "point": {"kind", "x", "y", "label", "color"},
    "segment": {"kind", "from", "to", "color", "label"},
    "vector": {"kind", "from", "to", "color", "label"},
    "ineq": {"kind", "expr", "op", "color"},
    "vline": {"kind", "x", "color", "label"},
}


def _expr(item: dict[str, Any], key: str, where: str, vars: list[str], strip=None) -> None:
    raw = _str(item.get(key), f"{where}.{key}", 200 if item["kind"] == "point" else 400)
    src = E.to_ascii(raw)
    if strip:
        src = strip(src)
    try:
        E.compile_checked(src, vars)
    except E.ExprError as e:
        raise SpecError(f"{where}.{key}: {e}") from None
    item[key] = src


def validate(data: Any) -> tuple[dict[str, Any], list[str]]:
    if not isinstance(data, dict):
        raise SpecError("graph: expected a JSON object")
    unknown = set(data) - {"version", "title", "x", "y", "grid", "axes", "items", "sliders"}
    warnings: list[str] = [f"graph: ignored unknown key {k!r}" for k in sorted(unknown)]
    spec: dict[str, Any] = {"version": 1}
    if data.get("version", 1) != 1:
        raise SpecError("version: must be 1")
    if data.get("title") is not None:
        spec["title"] = _str(data["title"], "title", 120)
    for k in ("x", "y"):
        if data.get(k) is not None:
            r = _range(data[k], k)
            if not r[0] < r[1]:
                raise SpecError(f"{k}: the range must go from low to high.")
            spec[k] = r
    for k in ("grid", "axes"):
        if data.get(k) is not None:
            if not isinstance(data[k], bool):
                raise SpecError(f"{k}: expected true/false")
            spec[k] = data[k]
    sliders_in = data.get("sliders")
    sliders: list[dict[str, Any]] = []
    if sliders_in is not None:
        if not isinstance(sliders_in, list) or len(sliders_in) > 8:
            raise SpecError("sliders: expected a list of at most 8 sliders")
        for i, s in enumerate(sliders_in):
            w = f"sliders[{i}]"
            if not isinstance(s, dict):
                raise SpecError(f"{w}: expected an object")
            name = s.get("name")
            if not isinstance(name, str) or not _SLIDER_RE.match(name):
                raise SpecError(f"{w}.name: a letter followed by up to 11 letters/digits")
            if name in ("x", "y", "t", "theta", "e", "pi") or name in E.FUNCTIONS:
                raise SpecError(f"{w}.name: {name!r} is reserved")
            for k in ("min", "max", "value"):
                if not _num(s.get(k)):
                    raise SpecError(f"{w}.{k}: expected a number")
            if s.get("step") is not None and not (_num(s["step"]) and s["step"] > 0):
                raise SpecError(f"{w}.step: expected a positive number")
            if s["min"] >= s["max"]:
                raise SpecError(f"slider {name}: min must be less than max.")
            if not s["min"] <= s["value"] <= s["max"]:
                warnings.append(f"slider {name}: value is outside min..max.")
            sliders.append({k: s[k] for k in ("name", "min", "max", "step", "value") if s.get(k) is not None})
        spec["sliders"] = sliders
    names = [s["name"] for s in sliders]
    items_in = data.get("items")
    if not isinstance(items_in, list) or not 1 <= len(items_in) <= 24:
        raise SpecError("items: expected 1 to 24 items")
    items: list[dict[str, Any]] = []
    for i, it in enumerate(items_in):
        w = f"items[{i}]"
        if not isinstance(it, dict):
            raise SpecError(f"{w}: expected an object")
        kind = it.get("kind")
        if kind not in KINDS:
            raise SpecError(f"{w}: unknown kind (use fn, param, polar, point, segment, vector, ineq or vline). For a data "
                            "chart (bars, lines, pie) write a ```chart block instead: {type, labels, series:[{name, values}]}.")
        extra = set(it) - _ALLOWED[kind]
        if extra:
            warnings.append(f"{w}: ignored unknown key(s) {', '.join(sorted(extra))}")
        item = {k: v for k, v in it.items() if k in _ALLOWED[kind]}
        if item.get("color") is not None:
            _str(item["color"], f"{w}.color", _COLOR_MAX)
        if item.get("label") is not None:
            _str(item["label"], f"{w}.label", _LABEL_MAX)
        if kind == "fn":
            _expr(item, "expr", w, ["x", *names], E.strip_fn_lhs)
            if item.get("domain") is not None:
                d = _range(item["domain"], f"{w}.domain")
                if not d[0] < d[1]:
                    raise SpecError(f"{w}.domain: must go from low to high")
                item["domain"] = d
            if item.get("dashed") is not None and not isinstance(item["dashed"], bool):
                raise SpecError(f"{w}.dashed: expected true/false")
        elif kind == "ineq":
            _expr(item, "expr", w, ["x", *names], E.strip_fn_lhs)
            if item.get("op") not in ("<", "<=", ">", ">="):
                raise SpecError(f"{w}.op: one of <, <=, >, >=")
        elif kind == "param":
            _expr(item, "x", w, ["t", *names])
            _expr(item, "y", w, ["t", *names])
            item["t"] = _range(item.get("t"), f"{w}.t")
        elif kind == "polar":
            _expr(item, "r", w, ["theta", "t", *names], E.strip_polar_lhs)
            if item.get("theta") is not None:
                item["theta"] = _range(item["theta"], f"{w}.theta")
        elif kind == "point":
            for k in ("x", "y"):
                v = item.get(k)
                if isinstance(v, str):
                    _expr(item, k, w, names)
                elif not _num(v):
                    raise SpecError(f"{w}.{k}: expected a number or an expression")
        elif kind in ("segment", "vector"):
            item["from"] = _range(item.get("from"), f"{w}.from")
            item["to"] = _range(item.get("to"), f"{w}.to")
        elif kind == "vline":
            if not _num(item.get("x")):
                raise SpecError(f"{w}.x: expected a number")
        items.append(item)
    spec["items"] = items
    return spec, warnings


def slider_scope(spec: dict[str, Any]) -> dict[str, float]:
    return {s["name"]: float(s["value"]) for s in spec.get("sliders") or []}


def sample_warnings(spec: dict[str, Any]) -> list[str]:
    """Curves that are undefined everywhere in the view (a common model slip, e.g. ln(x) on x < 0 only)."""
    import numpy as np

    out: list[str] = []
    scope = slider_scope(spec)
    x0, x1 = spec.get("x") or [-10, 10]
    for i, it in enumerate(spec["items"]):
        if it["kind"] not in ("fn", "ineq"):
            continue
        lo, hi = it.get("domain") or [x0, x1]
        xs = np.linspace(lo, hi, 400)
        ys = np.broadcast_to(E.to_numpy(E.parse(it["expr"], ["x", *scope]))({**scope, "x": xs}), xs.shape)
        if not np.isfinite(ys).any():
            out.append(f"items[{i}]: {it['expr']} is undefined everywhere on x in [{lo}, {hi}]")
        elif spec.get("y"):
            y0, y1 = spec["y"]
            fin = ys[np.isfinite(ys)]
            if fin.size and ((fin < y0).all() or (fin > y1).all()):
                out.append(f"items[{i}]: {it['expr']} stays outside the y range {spec['y']}; widen y")
    return out
