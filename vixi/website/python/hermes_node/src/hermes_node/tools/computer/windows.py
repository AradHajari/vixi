"""A window listing made useful: noise out, every window classified (document / sheet / panel / popover) and marked when a sheet blocks it.

The driver lists every window of an app, including leftover documents and tiny off-screen strips (33 px tall, 64x64). A Save As sheet is
a window of its own, on top of a document window of the same app: keys sent to the app then go to the wrong one. Knowing which window is
the sheet, and which is blocked by it, is what lets every action name the window it means."""

from __future__ import annotations

from typing import Any

MIN_SIDE = 80       # smaller than this is a strip or a helper, never something to act in


def _b(w: dict[str, Any]) -> tuple[float, float, float, float] | None:
    b = w.get("bounds") if isinstance(w.get("bounds"), dict) else {}
    vals = (b.get("x", 0), b.get("y", 0), b.get("width", b.get("w")), b.get("height", b.get("h")))
    return tuple(float(v) for v in vals) if all(isinstance(v, (int, float)) for v in vals) else None  # type: ignore[return-value]


def is_noise(w: dict[str, Any]) -> bool:
    b = _b(w)
    return b is not None and (b[2] < MIN_SIDE or b[3] < MIN_SIDE)


def _inside(inner: tuple[float, float, float, float], outer: tuple[float, float, float, float]) -> bool:
    tol = 8
    return (inner[0] >= outer[0] - tol and inner[1] >= outer[1] - tol and inner[0] + inner[2] <= outer[0] + outer[2] + tol
            and inner[1] + inner[3] <= outer[1] + outer[3] + tol)


def classify(windows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The usable windows of ONE app, each with `kind`: "document", or "panel" for a window lying inside another on-screen window of the
    app (a popover, a colour panel, a sheet; `over` names the window it lies on). Whether such a window is a sheet that BLOCKS its
    parent is for the parent's tree to say (an AXSheet), not its geometry: Freeform's shape picker has the same shape as a Save sheet."""
    wins = [w for w in windows if isinstance(w, dict) and w.get("window_id") is not None and not is_noise(w)]
    shown = [w for w in wins if w.get("is_on_screen")]
    out = []
    for w in wins:
        b = _b(w)
        rec = {"window_id": w["window_id"], "title": w.get("title") or "", "kind": "document",
               "on_screen": bool(w.get("is_on_screen")), "on_current_space": w.get("on_current_space") is not False,
               "size": [round(b[2]), round(b[3])] if b else None}
        parents = [p for p in shown if p is not w and (pb := _b(p)) and b and _inside(b, pb) and pb[2] * pb[3] > b[2] * b[3]]
        if rec["on_screen"] and parents and b:
            rec["kind"] = "panel"
            rec["over"] = min(parents, key=lambda p: _b(p)[2] * _b(p)[3])["window_id"]       # type: ignore[index]
        out.append(rec)
    return out
