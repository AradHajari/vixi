"""GraphSpec → static PNG/SVG with matplotlib (the `plot` tool and graphs inside PDF exports). Same semantics as the
interactive chat graph: sliders take their ``value``, ``fn`` is y = f(x), ``ineq`` shades y op f(x), polar uses
``theta`` (or ``t``) over [0, 2π] by default."""
from __future__ import annotations

import io
import math
from pathlib import Path
from typing import Any

from . import expr as E
from .graphspec import slider_scope, validate
from ..util import ToolError

PALETTE = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#db2777", "#4b5563"]
_NAMED = {"blue": "#2563eb", "red": "#dc2626", "green": "#16a34a", "purple": "#9333ea", "orange": "#ea580c",
          "teal": "#0891b2", "pink": "#db2777", "gray": "#4b5563", "grey": "#4b5563", "black": "#111827"}


def _color(c: Any, i: int) -> str:
    if isinstance(c, str) and c.strip():
        c = c.strip()
        if c.lower() in _NAMED:
            return _NAMED[c.lower()]
        from matplotlib.colors import is_color_like

        if is_color_like(c):
            return c
    return PALETTE[i % len(PALETTE)]


def _breaks(xs, ys, y_span: float):
    """NaN at jumps (tan, 1/x) so asymptotes are not drawn as vertical lines."""
    import numpy as np

    ys = np.array(ys, dtype=float)
    dy = np.abs(np.diff(ys))
    jump = np.where(dy > max(y_span, 1e-9) * 0.8)[0]
    ys[jump + 1] = np.nan
    return xs, ys


def figure(spec: dict[str, Any], width: float = 6.4, height: float = 4.8):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    scope = slider_scope(spec)
    names = list(scope)
    x0, x1 = spec.get("x") or [-10, 10]
    fig, ax = plt.subplots(figsize=(width, height), dpi=100)
    samples: list[Any] = []
    drawn: list[tuple[str, Any]] = []
    pending_fill: list[tuple[int, dict[str, Any]]] = []
    for i, it in enumerate(spec["items"]):
        kind = it["kind"]
        color = _color(it.get("color"), i)
        if kind == "fn":
            lo, hi = it.get("domain") or [x0, x1]
            lo, hi = max(lo, x0), min(hi, x1)
            xs = np.linspace(lo, hi, 2000)
            ys = np.broadcast_to(E.to_numpy(E.parse(it["expr"], ["x", *names]))({**scope, "x": xs}), xs.shape).astype(float)
            ys[~np.isfinite(ys)] = np.nan
            samples.append(ys)
            drawn.append(("fn", (xs, ys, color, it)))
        elif kind == "param":
            t = np.linspace(it["t"][0], it["t"][1], 2000)
            f = {**scope, "t": t}
            px = np.broadcast_to(E.to_numpy(E.parse(it["x"], ["t", *names]))(f), t.shape)
            py = np.broadcast_to(E.to_numpy(E.parse(it["y"], ["t", *names]))(f), t.shape)
            samples.append(py)
            ax.plot(px, py, color=color, lw=2, label=it.get("label"))
        elif kind == "polar":
            th0, th1 = it.get("theta") or [0, 2 * math.pi]
            th = np.linspace(th0, th1, 2000)
            r = np.broadcast_to(E.to_numpy(E.parse(it["r"], ["theta", "t", *names]))({**scope, "theta": th, "t": th}), th.shape)
            px, py = r * np.cos(th), r * np.sin(th)
            samples.append(py)
            ax.plot(px, py, color=color, lw=2, label=it.get("label"))
        elif kind == "point":
            px = it["x"] if not isinstance(it["x"], str) else float(E.to_numpy(E.parse(it["x"], names))(scope))
            py = it["y"] if not isinstance(it["y"], str) else float(E.to_numpy(E.parse(it["y"], names))(scope))
            samples.append(np.array([py]))
            ax.plot([px], [py], "o", color=color, ms=6, zorder=5)
            if it.get("label"):
                ax.annotate(it["label"], (px, py), textcoords="offset points", xytext=(6, 6), fontsize=10, color=color)
        elif kind in ("segment", "vector"):
            (ax0, ay0), (bx, by) = it["from"], it["to"]
            samples.append(np.array([ay0, by]))
            if kind == "segment":
                ax.plot([ax0, bx], [ay0, by], color=color, lw=2, label=it.get("label"))
            else:
                ax.annotate("", xy=(bx, by), xytext=(ax0, ay0),
                            arrowprops={"arrowstyle": "-|>", "color": color, "lw": 2, "mutation_scale": 14})
                if it.get("label"):
                    ax.annotate(it["label"], ((ax0 + bx) / 2, (ay0 + by) / 2), textcoords="offset points",
                                xytext=(6, 6), fontsize=10, color=color)
        elif kind == "ineq":
            pending_fill.append((i, it))
        elif kind == "vline":
            ax.axvline(it["x"], color=color, lw=1.5, ls="--", label=it.get("label"))
    # y view: explicit, or robust auto-range from the finite samples
    if spec.get("y"):
        y0, y1 = spec["y"]
    else:
        fin = np.concatenate([np.asarray(s, dtype=float).ravel() for s in samples]) if samples else np.array([])
        fin = fin[np.isfinite(fin)]
        if fin.size:
            lo, hi = np.percentile(fin, [2, 98]) if fin.size > 20 else (fin.min(), fin.max())
            if hi - lo < 1e-9:
                lo, hi = lo - 1, hi + 1
            pad = (hi - lo) * 0.12
            y0, y1 = float(lo - pad), float(hi + pad)
        else:
            y0, y1 = -10.0, 10.0
    span = y1 - y0
    for kind, payload in drawn:
        xs, ys, color, it = payload
        xs, ys = _breaks(xs, ys, span)
        ax.plot(xs, ys, color=color, lw=2, ls="--" if it.get("dashed") else "-", label=it.get("label") or None)
    for i, it in pending_fill:
        color = _color(it.get("color"), i)
        xs = np.linspace(x0, x1, 2000)
        ys = np.broadcast_to(E.to_numpy(E.parse(it["expr"], ["x", *names]))({**scope, "x": xs}), xs.shape).astype(float)
        strict = it["op"] in ("<", ">")
        above = it["op"] in (">", ">=")
        ok = np.isfinite(ys)
        yc = np.clip(ys, y0, y1)
        if above:
            ax.fill_between(xs, yc, y1, where=ok, color=color, alpha=0.18, lw=0)
        else:
            ax.fill_between(xs, y0, yc, where=ok, color=color, alpha=0.18, lw=0)
        bx, by = _breaks(xs, np.where(ok, ys, np.nan), span)
        ax.plot(bx, by, color=color, lw=1.6, ls="--" if strict else "-")
    ax.set_xlim(x0, x1)
    ax.set_ylim(y0, y1)
    if spec.get("grid", True):
        ax.grid(True, color="#e5e7eb", lw=0.8)
        ax.set_axisbelow(True)
    if spec.get("axes", True):
        for side in ("top", "right"):
            ax.spines[side].set_visible(False)
        if x0 < 0 < x1:
            ax.spines["left"].set_position(("data", 0))
        if y0 < 0 < y1:
            ax.spines["bottom"].set_position(("data", 0))
        for side in ("left", "bottom"):
            ax.spines[side].set_color("#374151")
    else:
        ax.set_axis_off()
    ax.tick_params(labelsize=9, colors="#374151")
    if spec.get("title"):
        ax.set_title(spec["title"], fontsize=12, color="#111827", pad=10)
    handles, labels = ax.get_legend_handles_labels()
    if any(labels):
        ax.legend(frameon=False, fontsize=9, loc="best")
    fig.tight_layout()
    return fig


def render(spec_in: dict[str, Any], fmt: str = "png", out: Path | None = None, width: float = 6.4,
           height: float = 4.8, dpi: int = 200) -> dict[str, Any] | bytes:
    """Validate + draw. With ``out`` writes the file and returns ``{ok, path, format, warnings}``, else the bytes."""
    import matplotlib.pyplot as plt

    from .graphspec import SpecError

    if fmt not in ("png", "svg"):
        raise ToolError("bad_args", "format must be png or svg")
    try:
        spec, warnings = validate(spec_in)
    except SpecError as e:
        raise ToolError("bad_args", str(e)) from None
    width = max(2.0, min(float(width), 16.0))
    height = max(2.0, min(float(height), 16.0))
    fig = figure(spec, width, height)
    buf = io.BytesIO()
    fig.savefig(buf, format=fmt, dpi=dpi if fmt == "png" else 100, bbox_inches="tight",
                metadata={"Date": None} if fmt == "svg" else None)
    plt.close(fig)
    data = buf.getvalue()
    if out is None:
        return data
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    return {"ok": True, "path": str(out), "format": fmt, "size": len(data),
            "mime": "image/png" if fmt == "png" else "image/svg+xml", "warnings": warnings}


def svg_inline_html(spec: dict[str, Any], width_in: float = 5.6, height_in: float = 3.6) -> str:
    """A graph for PDF exports: SVG as a data-URI <img> (WeasyPrint draws it as vectors)."""
    import base64

    data = render(spec, "svg", None, width_in, height_in)
    uri = "data:image/svg+xml;base64," + base64.b64encode(data).decode("ascii")
    return f'<figure class="graph"><img src="{uri}" style="width:{width_in}in"></figure>'
