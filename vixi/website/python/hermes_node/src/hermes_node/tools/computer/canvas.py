"""Generic canvas helpers (any app that draws on a surface): a stroke along points, colours read back from the picture, a score against a
reference image. Positions are picture pixels of the latest window picture, or fractions 0..1 of it with `units: "canvas"`.
App-specific drawing (Freeform's shape picker, inspectors, swatches) is deliberately not here: the agent uses the app's own menus and
buttons, and `read_pixels` / `compare_to_reference` / the changed-picture check keep it honest."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any

from hermes_node.tools import ToolError
from hermes_node.tools.computer import compare
from hermes_node.tools.computer.constants import MAX_STROKE_POINTS
from hermes_node.tools.computer.view import image_changed, refused_as


def needs_front(res: Any) -> bool:
    from hermes_node.tools.computer.actions import needs_front as nf      # (actions imports this module)
    return nf(res)

FG = {"delivery_mode": "foreground"}      # the last resort: real mouse input, only inside the desk's hand-off (Actions.fg)
SETTLE_S, MIN_CHANGE = 0.5, 0.0005


class Canvas:
    def __init__(self, acts: Any):
        self.acts, self.mem, self.call = acts, acts.mem, acts.call

    async def _read(self, pid: Any, wid: Any) -> dict[str, Any]:
        st = await self.acts._read(pid, wid)
        if not st:
            raise ToolError("window_unreadable", "the window cannot be read right now (another Space, or still opening): call "
                                                 "list_windows and get_window_state, or focus_window")
        return st

    async def _picture(self, pid: Any, wid: Any) -> str | None:
        await self._read(pid, wid)
        return self.mem.last_shot.get((str(pid), str(wid)))

    def size_px(self) -> tuple[float, float]:
        g = self.mem.geom
        return g["w"] * g["scale"], g["h"] * g["scale"]

    def px(self, x: float, y: float) -> tuple[float, float]:
        """A screen point -> picture pixels of the window picture."""
        g = self.mem.geom
        return (x - g["x"]) * g["scale"], (y - g["y"]) * g["scale"]

    @staticmethod
    def units(args: dict[str, Any], *values: Any) -> str:
        """"canvas" (fractions of the picture) or "px". Without `units`, numbers that are all within 0..1 are fractions."""
        u = args.get("units")
        if u in ("canvas", "px"):
            return u
        flat = [c for v in values if v for c in (v if isinstance(v[0], (int, float)) else [x for p in v for x in p])]
        return "px" if flat and any(c > 1.0 for c in flat) else "canvas"

    def pt(self, p: Any, units: str) -> list[float]:
        if units == "px":
            return [float(p[0]), float(p[1])]
        w, h = self.size_px()
        if not (0 <= p[0] <= 1 and 0 <= p[1] <= 1):
            raise ToolError("invalid_args", f"canvas fractions are 0..1 (got {p}); use units \"px\" for pixels")
        return [p[0] * w, p[1] * h]

    async def stroke(self, args: dict[str, Any]) -> dict[str, Any]:
        """A line on a canvas by dragging through the points (background drags; foreground only through the hand-off), checked against the
        picture."""
        pid, wid, pts = args.get("pid"), args.get("window_id"), args.get("points")
        if not (isinstance(pts, list) and 2 <= len(pts) <= MAX_STROKE_POINTS and all(
                isinstance(p, (list, tuple)) and len(p) == 2 and all(isinstance(v, (int, float)) for v in p) for p in pts)):
            raise ToolError("invalid_args", f"stroke needs points: 2 to {MAX_STROKE_POINTS} [x, y] pairs in picture pixels")
        await self._read(pid, wid)
        before = self.mem.last_shot.get((str(pid), str(wid)))
        units = self.units(args, pts)
        pts = [self.pt(p, units) for p in pts]
        total = args.get("duration_ms")
        each = int(min(max(total, 0), 10000) / (len(pts) - 1)) if isinstance(total, (int, float)) and not isinstance(total, bool) else 350
        mod = {"modifier": args["modifier"]} if isinstance(args.get("modifier"), list) and args["modifier"] else {}
        segs = [{"pid": pid, "window_id": wid, "from_x": a[0], "from_y": a[1], "to_x": b[0], "to_y": b[1], "duration_ms": each, "steps": 12, **mod}
                for a, b in zip(pts, pts[1:])]
        route = "bg" if self.acts.on_host else "fg"
        # Background drags first (cua-driver >= 0.43 posts them to the window without the real cursor); the first refusal that only
        # wants the front sends the remaining segments as foreground drags inside one hand-off.
        for i, seg in enumerate(segs):
            # Vixi's own desktop: real mouse input from the start (nobody is using it, and it is what every canvas takes)
            res = await self.call("drag", seg, 20.0) if self.acts.on_host else {"refusal": {"code": "background_unavailable"}}
            if needs_front(res):
                route = "fg"
                async with self.acts.fg("canvas_stroke", pid, wid):
                    for rest in segs[i:]:
                        res = await self.call("drag", {**rest, **FG}, 20.0)
                        if isinstance(res, dict) and refused_as(res, ""):
                            return res
                break
            if isinstance(res, dict) and refused_as(res, ""):
                return res
        await asyncio.sleep(SETTLE_S)
        await self._read(pid, wid)
        frac = image_changed(before, self.mem.last_shot.get((str(pid), str(wid))))
        if frac is not None and frac < MIN_CHANGE:
            raise ToolError("no_visible_change", "the stroke left the canvas unchanged. The app may be in another mode (press Escape), the "
                                                 "window may be behind another window, or the position is outside the surface.")
        return {"ok": True, "points": len(pts), "lane": route}

    async def read_pixels(self, args: dict[str, Any]) -> dict[str, Any]:
        """The colours of the picture at `points` ([[x, y]]) or averaged over `region` ([x, y, w, h]), read from a fresh picture."""
        pid, wid = args.get("pid"), args.get("window_id")
        shot = await self._picture(pid, wid)
        if not shot:
            raise ToolError("no_picture", "the window gave no picture to read")
        units = self.units(args, args.get("points"), [args["region"][:2], args["region"][2:]] if args.get("region") else None)
        pw, ph = self.size_px()
        pts = [self.pt(p, units) for p in args.get("points") or []] or None
        reg = None
        if args.get("region"):
            x, y, w, h = args["region"]
            reg = [x * pw, y * ph, w * pw, h * ph] if units == "canvas" else [x, y, w, h]
        if pts is None and reg is None:
            raise ToolError("invalid_args", "give points [[x, y], ...] or region [x, y, w, h]")
        try:
            return compare.read_pixels(shot, points=pts, region=reg, scale=1.0)
        except compare.Unsupported as e:
            raise ToolError("unsupported", str(e)) from e

    async def compare_to_reference(self, args: dict[str, Any]) -> dict[str, Any]:
        """Score the window picture against a reference image file (`reference`: a path): similarity 0..100, the regions that differ most with
        a hint each, the dominant colours of both, and a side-by-side picture (reference left, window right)."""
        pid, wid = args.get("pid"), args.get("window_id")
        ref = os.path.expanduser(str(args.get("reference") or ""))
        if not ref or not Path(ref).is_file():
            raise ToolError("not_found", f"reference image not found: {ref or '(none given)'}. Pass reference: a file path")
        shot = await self._picture(pid, wid)
        if not shot:
            raise ToolError("no_picture", "the window gave no picture to compare")
        try:
            r = compare.compare_images(shot, ref)
            both = compare.side_by_side(shot, ref)
        except compare.Unsupported as e:
            raise ToolError("unsupported", str(e)) from e
        return {"ok": True, "similarity": r["similarity"], "text": r["text"], "worst": r["worst"], "canvas_colours": r["canvas_colours"],
                "reference_colours": r["reference_colours"], "screenshot_png_b64": both["data"], "layout": both["layout"]}
