"""Charts from data (matplotlib, Agg): bar / barh / line / area / pie / scatter / histogram → PNG, SVG, PDF or JPEG."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from . import chartspec
from .util import ToolError

TYPES = chartspec.TYPES
FORMATS = {".png": "image/png", ".svg": "image/svg+xml", ".pdf": "application/pdf", ".jpg": "image/jpeg",
           ".jpeg": "image/jpeg"}


def figure(spec: dict[str, Any], width: float = 8, height: float = 4.5):
    """A normalised ChartSpec (``chartspec.normalize``) → a matplotlib Figure. The caller closes it."""
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    ctype = spec["type"]
    labels = list(spec.get("labels") or [])
    series = spec["series"]
    names = [s.get("name") or f"Series {i + 1}" for i, s in enumerate(series)]
    nan = float("nan")
    fig, ax = plt.subplots(figsize=(width, height))
    try:
        if ctype == "pie":
            vals = [v or 0 for v in series[0]["values"]]
            ax.pie(vals, labels=labels[: len(vals)], autopct="%1.0f%%", startangle=90, counterclock=False,
                   wedgeprops={"width": 0.38})
            ax.axis("equal")
        elif ctype == "histogram":
            ax.hist([v for v in series[0]["values"] if v is not None], bins=spec.get("bins") or "auto")
        elif ctype == "scatter":
            for name, s in zip(names, series):
                ax.scatter(s["x"], s["y"], label=name, s=18)
        elif ctype in ("bar", "barh"):
            import numpy as np

            idx = np.arange(len(labels))
            stacked = bool(spec.get("stacked"))
            w = 0.8 if stacked else 0.8 / len(series)
            base = np.zeros(len(labels))
            for k, (name, s) in enumerate(zip(names, series)):
                v = np.array([x if x is not None else 0.0 for x in s["values"]], dtype=float)
                pos = idx if stacked else idx - 0.4 + w * (k + 0.5)
                if ctype == "bar":
                    ax.bar(pos, v, w, bottom=base if stacked else None, label=name)
                else:
                    ax.barh(pos, v, w, left=base if stacked else None, label=name)
                if stacked:
                    base = base + v
            (ax.set_xticks if ctype == "bar" else ax.set_yticks)(idx)
            (ax.set_xticklabels if ctype == "bar" else ax.set_yticklabels)(labels, rotation=30 if ctype == "bar" and len(labels) > 6 else 0)
            if ctype == "barh":
                ax.invert_yaxis()  # first label on top, as in the chat
        else:
            n = len(labels)
            xs = list(range(n))
            below = [0.0] * n
            for name, s in zip(names, series):
                vals = [v if v is not None else nan for v in s["values"]]
                if ctype == "area":
                    if spec.get("stacked"):
                        top = [b + (0.0 if v != v else v) for b, v in zip(below, vals)]
                        ax.fill_between(xs, below, top, alpha=0.35, label=name)
                        ax.plot(xs, top)
                        below = top
                    else:
                        ax.fill_between(xs, vals, alpha=0.35, label=name)
                        ax.plot(xs, vals)
                else:
                    ax.plot(xs, vals, marker="o" if n <= 30 else None, label=name)
            ax.set_xticks(xs)
            ax.set_xticklabels(labels, rotation=30 if n > 6 else 0)
        if spec.get("title"):
            ax.set_title(str(spec["title"])[:200])
        if ctype != "pie":
            if spec.get("x_label"):
                ax.set_xlabel(str(spec["x_label"])[:120])
            if spec.get("y_label"):
                ax.set_ylabel(str(spec["y_label"])[:120])
            ax.grid(axis="y" if ctype != "barh" else "x", alpha=0.3)
        if (len(series) > 1 or spec.get("legend")) and ctype != "pie":
            ax.legend()
        fig.tight_layout()
    except Exception:
        plt.close(fig)
        raise
    return fig


def create_chart(spec: dict[str, Any], out: Path) -> dict[str, Any]:
    """spec: {type, title?, labels?, series: [{name?, values: [..]} | {name?, x: [..], y: [..]}], x_label?, y_label?,
    width?, height? (inches), dpi?, stacked?, legend?}. The same lenient shapes as a ```chart block in the chat are
    accepted (``chartspec.normalize``: rows of label and value, Chart.js datasets, a bare ``values`` list, …)."""
    from matplotlib import pyplot as plt

    if not isinstance(spec, dict):
        raise ToolError("bad_args", "spec must be an object")
    ext = out.suffix.lower()
    if ext not in FORMATS:
        raise ToolError("bad_args", "output must end in .png, .svg, .pdf or .jpg")
    norm, warnings = chartspec.normalize(spec, limits=chartspec.FILE_LIMITS)
    if spec.get("legend"):
        norm["legend"] = True
    w = min(max(float(spec.get("width") or 8), 2), 30)
    h = min(max(float(spec.get("height") or 4.5), 2), 30)
    fig = figure(norm, w, h)
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        dpi = min(max(int(spec.get("dpi") or 150), 50), 400)
        fig.savefig(out, dpi=dpi, format=ext.lstrip(".").replace("jpg", "jpeg"))
    finally:
        plt.close(fig)
    ctype = norm["type"]
    data = norm["series"]
    n = max(len(s.get("values") or s.get("y") or []) for s in data)
    res: dict[str, Any] = {"ok": True, "path": str(out), "mime": FORMATS[ext], "size": out.stat().st_size, "type": ctype,
                           "series": len(data), "points": n}
    if warnings:
        res["warnings"] = warnings
    if ext in (".png", ".jpg", ".jpeg"):
        from PIL import Image

        with Image.open(out) as im:
            res["width"], res["height"] = im.size
    return res


def svg_inline_html(spec: dict[str, Any], width_in: float = 5.6, height_in: float = 3.2) -> str:
    """A data chart for PDF exports: SVG as a data-URI <img> (WeasyPrint draws it as vectors). ``spec`` is normalised."""
    import base64
    import io

    from matplotlib import pyplot as plt

    fig = figure(spec, width_in, height_in)
    try:
        buf = io.BytesIO()
        fig.savefig(buf, format="svg", bbox_inches="tight", metadata={"Date": None})
    finally:
        plt.close(fig)
    uri = "data:image/svg+xml;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    return f'<figure class="graph chart"><img src="{uri}" style="width:{width_in}in"></figure>'
