"""ChartSpec normalisation: the Python mirror of ``normalizeChart`` in ``packages/client/src/edu/chart.ts``.

The chat (```chart fences), live-card graph nodes, ``chart_create`` files and PDF exports all take the same lenient
shapes models write (rows of label and value, Chart.js datasets, bare values, series maps, numbers in strings) and
turn them into one ChartSpec: ``{version, type, title?, labels?, series: [{name?, values?|x?, y?, color?}], x_label?,
y_label?, stacked?}``. ``packages/protocol/src/fixtures/chart-normalize.json`` is the parity guard for the two
implementations: change a rule here and there together, with a fixture case.
"""
from __future__ import annotations

import math
import re
from typing import Any

from .util import ToolError

TYPES = ("bar", "barh", "line", "area", "pie", "scatter", "histogram")
# Chat limits (CHART_LIMITS in packages/protocol/src/chart.ts): what a ```chart card and a PDF figure can show well.
LIMITS = {"series": 8, "labels": 100, "values": 500, "points": 2000, "pie_slices": 12}
# chart_create files keep their own, higher limits (a PNG of 365 daily values draws every day; no "Other" slice).
FILE_LIMITS = {"series": 20, "labels": 5000, "values": 5000, "points": 5000, "pie_slices": 5000}
TYPE_ALIASES = {
    "column": "bar", "vertical_bar": "bar", "horizontal_bar": "barh", "hbar": "barh", "horizontalbar": "barh",
    "doughnut": "pie", "donut": "pie", "points": "scatter", "lines": "line", "spline": "line",
    "hist": "histogram", "distribution": "histogram",
}
_WRAPPER_KEYS = ("graph", "chart", "spec", "data")
_ROW_KEYS = ("items", "data", "rows", "bars", "points")
_LABEL_KEYS = ("label", "name", "category", "x")
_VALUE_KEYS = ("value", "y", "count", "amount", "total")
_TYPE_KEYS = ("type", "kind", "chart", "chartType")
_NUM_RE = re.compile(r"^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$", re.I)
_STRIP_RE = re.compile(r"[\s  ,]")
_CURRENCY_RE = re.compile(r"^([-+]?)[$€£¥₹]")
_INDEX_KEY_RE = re.compile(r"^(?:0|[1-9]\d*)$")
NOT_A_CHART = "This chart needs labels and series (or rows of label and value)."


def _is_obj(v: Any) -> bool:
    return isinstance(v, dict)


def _is_rows(v: Any) -> bool:
    return isinstance(v, list) and len(v) > 0 and all(isinstance(x, dict) for x in v)


def _js_keys(d: dict) -> list[str]:
    """Object key order as JavaScript enumerates it: integer-like keys ascending first, then insertion order."""
    idx = sorted((k for k in d if _INDEX_KEY_RE.match(k) and int(k) < 2**32 - 1), key=int)
    return idx + [k for k in d if k not in idx]


def _js_str(v: Any) -> str:
    """``String(v ?? "")`` as JavaScript prints it."""
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer() and abs(v) < 1e21:
        return str(int(v))
    return str(v)


def _clip(s: str, n: int) -> str:
    return s[: n - 1] + "…" if len(s) > n else s


def _where(path: list) -> str:
    out = ""
    for p in path:
        out = f"{out}[{p}]" if isinstance(p, int) else (f"{out}.{p}" if out else p)
    return out or "chart"


_CHART_INNER_KEYS = ("labels", "datasets", "series", "values", "x", "y", "items", "rows", "bars", "points")


def _unwrap(data: Any) -> Any:
    """Mirror of ``unwrapChart``: one ``{graph|chart|spec|data: {...}}`` level, the Chart.js ``{type, data: {labels,
    datasets}}`` config (inner merged into outer) and ``{type, labels, data: [1, 2]}`` (bare numbers are the values)."""
    if not _is_obj(data):
        return data
    if len(data) == 1:
        (k, v), = data.items()
        if k in _WRAPPER_KEYS and _is_obj(v):
            return v
    inner = data.get("data")
    if _is_obj(inner) and any(k in inner for k in _CHART_INNER_KEYS):
        return {**{k: v for k, v in data.items() if k != "data"}, **inner}
    if (isinstance(inner, list) and inner and all(not isinstance(v, (dict, list)) for v in inner)
            and not any(k in data for k in ("values", "series", "datasets"))
            and (_known_type(_raw_type(data)) is not None or "labels" in data)):
        return {**{k: v for k, v in data.items() if k != "data"}, "values": inner}
    return data


def _raw_type(d: dict) -> str | None:
    for k in _TYPE_KEYS:
        v = d.get(k)
        if isinstance(v, str) and v:
            return re.sub(r"[\s-]+", "_", v.strip().lower())
    return None


def _known_type(t: str | None) -> str | None:
    if t is None:
        return None
    return t if t in TYPES else TYPE_ALIASES.get(t)


def _rows_of(d: dict) -> list[dict] | None:
    for k in _ROW_KEYS:
        if _is_rows(d.get(k)):
            return d[k]
    return None


def looks_like_chart(data: Any) -> bool:
    """True when the data is chart-shaped and not a math graph (no item has a graph ``kind``)."""
    d = _unwrap(data)
    if not _is_obj(d):
        return False
    rows = _rows_of(d)
    if rows and any("kind" in r for r in rows):
        return False
    if isinstance(d.get("items"), list) and any(_is_obj(it) and "kind" in it for it in d["items"]):
        return False
    if rows:
        return True
    if isinstance(d.get("series"), (list, dict)) or isinstance(d.get("datasets"), list) or isinstance(d.get("values"), list):
        return True
    if "items" not in d and isinstance(d.get("x"), list) and isinstance(d.get("y"), list) and d["x"]:
        return True
    return _known_type(_raw_type(d)) is not None



def says_chart(data: Any) -> bool:
    """A body that names a chart (a chart type, series, datasets, labels or values): when it can be drawn neither as a
    chart nor as a graph, its chart error is the one to show (mirror of ``saysChart`` in ``edu/blocks.ts``)."""
    d = _unwrap(data)
    if not _is_obj(d):
        return False
    return _known_type(_raw_type(d)) is not None or any(k in d for k in ("series", "datasets", "labels", "values"))

class _Text:
    seen = False


def _num(v: Any, text: _Text) -> float | int | None | bool:
    """A number, None (an explicit gap), or False when the value is not a number."""
    if isinstance(v, bool):
        return False
    if isinstance(v, (int, float)):
        return v if math.isfinite(v) else False
    if v is None:
        return None
    if not isinstance(v, str):
        return False
    s = _CURRENCY_RE.sub(r"\1", _STRIP_RE.sub("", v.strip()))
    if s.endswith("%"):
        s = s[:-1]
    f = float(s) if _NUM_RE.match(s) else math.nan
    if not math.isfinite(f):
        return False
    text.seen = True
    return int(f) if f.is_integer() and abs(f) < 2**53 else f


def _is_num(v: Any) -> bool:
    return v is not None and v is not False


def normalize_or_none(data: Any, other_label: str = "Other",
                      limits: dict[str, int] = LIMITS) -> tuple[dict[str, Any], list[str]] | None:
    """Like ``normalize`` but returns None when the data is not chart-shaped at all."""
    if not looks_like_chart(data):
        return None
    d = _unwrap(data)
    warnings: list[str] = []
    text = _Text()
    t0 = _raw_type(d)
    ctype = _known_type(t0) or "bar"
    if t0 is not None and not _known_type(t0):
        warnings.append(f'Unknown chart type "{t0}", drawn as a bar chart.')

    labels = [_js_str(x) for x in d["labels"]] if isinstance(d.get("labels"), list) else None
    raw: list[dict[str, Any]] = []
    rows = _rows_of(d)
    series_in = d.get("series")
    if isinstance(series_in, list):
        if all(not _is_obj(v) for v in series_in):
            raw = [{"name": d.get("name"), "values": series_in}]
        else:
            raw = [{"name": s.get("name") if s.get("name") is not None else s.get("label"),
                    "values": s.get("values") if s.get("values") is not None else s.get("data"),
                    "x": s.get("x"), "y": s.get("y"), "color": s.get("color")} for s in series_in if _is_obj(s)]
    elif _is_obj(series_in):
        raw = [{"name": k, "values": series_in[k] if isinstance(series_in[k], list) else []} for k in _js_keys(series_in)]
    elif isinstance(d.get("datasets"), list):
        raw = [{"name": s.get("label") if s.get("label") is not None else s.get("name"),
                "values": s.get("data") if s.get("data") is not None else s.get("values"),
                "color": s.get("borderColor") if isinstance(s.get("borderColor"), str) else None}
               for s in d["datasets"] if _is_obj(s)]
    elif isinstance(d.get("values"), list):
        raw = [{"name": d.get("name"), "values": d["values"]}]
    elif isinstance(d.get("x"), list) and isinstance(d.get("y"), list) and not rows and t0 is None:
        ctype = "scatter"
        raw = [{"name": d.get("name"), "x": d["x"], "y": d["y"]}]
    elif rows:
        def label_key(r: dict) -> str | None:
            k = next((k for k in _LABEL_KEYS if k in r and (ctype != "scatter" or k != "x")), None)
            if k is not None:
                return k
            # No label key: the row's first text field that is not a number ({city: "Toronto", pop: "2,794,356"}).
            return next((k for k in _js_keys(r) if k not in _VALUE_KEYS and isinstance(r[k], str) and r[k].strip()
                         and _num(r[k], _Text()) is False), None)

        def row_label(r: dict, i: int) -> str:
            k = label_key(r)
            return _js_str(r[k]) if k else str(i + 1)

        if ctype == "scatter":
            raw = [{"name": d.get("name"), "x": [r.get("x") for r in rows], "y": [r.get("y") for r in rows]}]
        elif any(any(k in r for k in _VALUE_KEYS) for r in rows):
            labels = [row_label(r, i) for i, r in enumerate(rows)]
            vals = []
            for r in rows:
                k = next((vk for vk in _VALUE_KEYS if vk in r), None)
                vals.append(r[k] if k else None)
            raw = [{"name": d.get("name"), "values": vals}]
        else:
            labels = [row_label(r, i) for i, r in enumerate(rows)]
            keys: list[str] = []
            for r in rows:
                lk = label_key(r)
                for k in _js_keys(r):
                    if k == lk or k in keys:
                        continue
                    v = r[k]
                    if (isinstance(v, (int, float)) and not isinstance(v, bool)) or (isinstance(v, str) and _is_num(_num(v, _Text()))):
                        keys.append(k)
            raw = [{"name": k, "values": [r.get(k) for r in rows]} for k in keys]
    if not raw:
        raise ToolError("bad_args", f"series: {NOT_A_CHART}")

    if len(raw) > limits["series"]:
        warnings.append(f"Only the first {limits['series']} series are shown.")
        raw = raw[: limits["series"]]
    if ctype == "pie" and len(raw) > 1:
        warnings.append("A pie chart shows one series; the others were left out.")
        raw = raw[:1]
    if ctype == "histogram":
        raw = raw[:1]

    gaps: list[str] = []
    series: list[dict[str, Any]] = []
    for i, s in enumerate(raw):
        out: dict[str, Any] = {}
        if s.get("name") is not None and s.get("name") != "":
            out["name"] = _clip(_js_str(s["name"]), 80)
        if ctype == "scatter":
            xr = s.get("x") if isinstance(s.get("x"), list) else []
            yr = s.get("y") if isinstance(s.get("y"), list) else []
            xs: list = []
            ys: list = []
            dropped = 0
            for j in range(min(len(xr), len(yr))):
                x, y = _num(xr[j], text), _num(yr[j], text)
                if not _is_num(x) or not _is_num(y):
                    dropped += 1
                    continue
                xs.append(x)
                ys.append(y)
            if dropped:
                warnings.append(f"{_where(['series', i])}: {dropped} point(s) without numbers were left out.")
            if len(xs) > limits["points"]:
                warnings.append(f"Only the first {limits['points']} points are shown.")
            out["x"] = xs[: limits["points"]]
            out["y"] = ys[: limits["points"]]
        else:
            vals_in = s.get("values") if isinstance(s.get("values"), list) else []
            vals = []
            for j, v in enumerate(vals_in):
                n = _num(v, text)
                if n is False:
                    gaps.append(labels[j] if labels is not None and j < len(labels) else str(j + 1))
                    vals.append(None)
                else:
                    vals.append(n)
            out["values"] = vals
        if isinstance(s.get("color"), str) and len(s["color"]) <= 32:
            out["color"] = s["color"]
        series.append(out)
    if text.seen:
        warnings.append("Values were written as text.")
    if gaps:
        warnings.append(f"Not a number, left as a gap: {', '.join(gaps[:5])}{'…' if len(gaps) > 5 else ''}.")

    if ctype == "histogram":
        # Raw numbers of one series: no labels, gaps dropped.
        vals = [v for v in (series[0].get("values") or []) if v is not None]
        if len(vals) > limits["values"]:
            warnings.append(f"Only the first {limits['values']} values are shown.")
        series[0]["values"] = vals[: limits["values"]]
        labels = None
    elif ctype != "scatter":
        n = max([len(labels or [])] + [len(s["values"]) for s in series])
        ls = list(labels or [])
        ls += [str(i + 1) for i in range(len(ls), n)]
        if n > limits["labels"]:
            warnings.append(f"Only the first {limits['labels']} values are shown.")
            n = limits["labels"]
        labels = [_clip(x, 60) for x in ls[:n]]
        for s in series:
            s["values"] = (s["values"] + [None] * max(0, n - len(s["values"])))[:n]
        if ctype == "pie" and n > limits["pie_slices"]:
            keep = limits["pie_slices"] - 1
            vals = series[0]["values"]
            rest = sum(v or 0 for v in vals[keep:])
            series[0]["values"] = vals[:keep] + [rest]
            labels = labels[:keep] + [_clip(other_label, 60)]
            warnings.append(f"Slices past {keep} were merged into one.")

    spec: dict[str, Any] = {"version": 1, "type": ctype}

    def text_field(key: str, aliases: tuple[str, ...], limit: int) -> None:
        for a in (key, *aliases):
            v = d.get(a)
            if isinstance(v, str) and v.strip():
                spec[key] = _clip(v.strip(), limit)
                return

    text_field("title", (), 120)
    if ctype not in ("scatter", "histogram"):
        spec["labels"] = labels
    spec["series"] = series
    text_field("x_label", ("xLabel", "x_axis", "xAxisLabel"), 80)
    text_field("y_label", ("yLabel", "y_axis", "yAxisLabel"), 80)
    if isinstance(d.get("stacked"), bool):
        spec["stacked"] = d["stacked"]
    text_field("unit", ("units",), 16)
    text_field("caption", ("source", "note"), 200)
    if ctype == "histogram":
        for k in ("bins", "bin_count", "binCount"):
            b = d.get(k)
            if isinstance(b, (int, float)) and not isinstance(b, bool) and b >= 2:
                spec["bins"] = min(30, int(b + 0.5))
                break
    _validate(spec)
    return spec, warnings


def _validate(spec: dict[str, Any]) -> None:
    """The checks of the zod ChartSpec refinement, with the same messages."""
    for i, s in enumerate(spec["series"]):
        if spec["type"] == "scatter":
            nx, ny = len(s.get("x") or []), len(s.get("y") or [])
            if not nx or nx != ny:
                raise ToolError("bad_args", f"{_where(['series', i])}: a scatter series needs x and y lists of the same length")
        elif not s.get("values"):
            raise ToolError("bad_args", f"{_where(['series', i, 'values'])}: values must be a non-empty list of numbers")
    if spec["type"] != "scatter" and all(not any(v is not None for v in (s.get("values") or [])) for s in spec["series"]):
        raise ToolError("bad_args", "series: the chart needs at least one number")
    if spec["type"] == "pie":
        vals = spec["series"][0].get("values") or []
        if any(v is not None and v < 0 for v in vals):
            raise ToolError("bad_args", "series[0].values: pie values must not be negative")
        if not any(v is not None and v > 0 for v in vals):
            raise ToolError("bad_args", "series[0].values: a pie needs at least one value above 0")


def normalize(data: Any, other_label: str = "Other",
              limits: dict[str, int] = LIMITS) -> tuple[dict[str, Any], list[str]]:
    """Lenient chart input → ``(ChartSpec dict, warnings)``. Raises ``ToolError("bad_args", …)`` when it can't be drawn.
    ``limits`` defaults to the chat limits; ``chart_create`` passes ``FILE_LIMITS``."""
    r = normalize_or_none(data, other_label, limits)
    if r is None:
        raise ToolError("bad_args", NOT_A_CHART)
    return r
