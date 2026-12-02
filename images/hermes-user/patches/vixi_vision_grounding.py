"""Grounding-faithful images for vision_analyze (Vixi p54, renumbered from p41 on lane/bench-cu; bench R3-1,
docs/benchmarks/screenspot-pro/LOG.md on that lane).

OFF BY DEFAULT. Nothing here runs unless the gateway starts with ``VIXI_VISION_GROUNDING=1`` (``enabled()``, read once
when tools/vision_tools.py is imported). With the flag off, p54 leaves vision_analyze exactly as upstream: no
re-render, no crop padding, no schema text, no ``sweep`` parameter (docs/benchmarks/UNSHIPPED-REVIEW.md on
lane/unshipped-review: zero accuracy gain, efficiency gain only on screenshots).

Upstream sizes a vision_analyze image for the history budget only: it HALVES the image until it fits 1568 px and
256 KB, so a 3840x2160 screen reaches the model at 960x540 (4x smaller) and 2560x1440 at 1280x720; a region crop comes
back at its native size (a 30x80 px icon stays 30x80) and the note mixes three coordinate frames (the crop, the
downscaled view, the original). A model that found the right area then clicks one small icon away.

This module renders the view the model sees instead:
  * scale by a total-pixel budget (~1.19 MP / 1568 px, what Claude itself downsamples to) with a ROUND factor in
    quarter steps instead of powers of two: 3840x2160 -> 1396x785 (1/2.75), 2160x1440 -> 1234x823 (1/1.75);
  * a region crop is padded 10% (a target on the crop edge is not cut off) and, when its long side is under 1024 px,
    enlarged with Lanczos to ~1280 px by a whole or half factor (at most 8x);
  * the content sits at the view's top-left (view px = (original - origin) x scale exactly); rulers in light strips
    below and to the right (no screenshot pixel is covered) are labelled in ORIGINAL-screenshot pixels;
  * one note: every coordinate is ORIGINAL pixels (crop origin added) plus the exact map, e.g.
    "ORIGINAL x = 1000 + view_x / 8".
v1 (rulers on all four sides, content offset by the strips, arbitrary float scale, "no math needed") measured WORSE on
the dev split (-7.6 pts on the first 119 paired rows): Haiku interpolates rulers less precisely than it multiplies.
Fail-soft: any problem (no Pillow, unreadable image) returns None and the caller keeps upstream behaviour.

R4-2 (bench round 4, same LOG) adds, all general to every vision_analyze call:
  * ``begin()`` runs in the tool handler: a relative image path resolves against the session's terminal cwd (the
    agent's workspace), not the gateway process cwd ("media file not found: 'screen.png'" in 8% of SSP dev rows);
  * an image the agent made itself (a file in a scratch/temp dir, or one written after a larger image was first
    analysed in the same task) is labelled in pixels of THIS file, never as ORIGINAL screenshot pixels;
  * ``sweep``: named edge strips (top 8%, bottom 12%, left/right 6%) cut into segments shown at >= 1:1 with their own
    ORIGINAL-pixel rulers, and grid tiles (~1280x720 each); the first overview of a screen over 2000 px wide lists
    them, so 15-25 px toolbar icons that shrink to ~7 px in the overview are always one call away;
  * a short fixed guidance block for the tool description (GUIDANCE: act on the actionable control).
"""
from __future__ import annotations

import base64
import contextvars
import math
import os
import re
import threading
import time
from io import BytesIO
from typing import Any, Optional

PIXEL_BUDGET = 1_188_000      # whole view, rulers included (Claude downsamples past ~1.19 MP, e.g. 1456x816, or 1568 px)
MAX_LONG_EDGE = 1568
CROP_MIN_LONG = 1024          # crops smaller than this are enlarged ...
CROP_TARGET_LONG = 1280       # ... to about this long side
CROP_MAX_UPSCALE = 8.0
CROP_PAD = 0.10
MIN_LABEL_GAP = 48            # view px between labelled ticks
MIN_TICK_GAP = 12             # view px between minor ticks
_STEPS = (1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000)
_BG, _TICK, _TEXT = (244, 244, 244), (120, 120, 120), (30, 30, 30)
_SEP = (60, 60, 60)
SWEEP_MIN_WIDTH = 2000        # screens wider than this get the sweep hint on their overview
EDGE_FRACTIONS = {"top": 0.08, "bottom": 0.12, "left": 0.06, "right": 0.06}
TILE_TARGET = (1400, 800)     # grid tiles are at most about this size (3840x2160 -> 3x3 of 1280x720)
_UP_SCALES = (3.0, 2.5, 2.0, 1.5, 1.0)
_TILE_RE = re.compile(r"^r(\d+)c(\d+)$")

GUIDANCE = (
    "The target is the element that performs the action (the button, toggle icon, expand chevron, slider or field "
    "itself), not its text label, header or decoration; prefer the main button over its dropdown arrow. If a popup "
    "or picker is already open, act inside it. Before settling on a low-confidence pick, inspect every toolbar strip "
    "and screen edge (sweep). Change an answer only when a new view covers the old point and shows it is wrong.")

_FLAG_ENV = "VIXI_VISION_GROUNDING"
_ON = ("1", "true", "yes", "on")

# Flag-on additions to VISION_ANALYZE_SCHEMA (extend_schema); appended to upstream's own text.
DESCRIPTION_NOTE = (" The image comes back with edge rulers labelled in ORIGINAL-image pixels, and every coordinate in "
                    "the result is ORIGINAL pixels (crop origin already added); a file you made yourself is labelled "
                    "in its own pixels. ")
REGION_NOTE = " The crop is padded 10% and small crops are enlarged."
SWEEP_PARAM = {
    "type": "string",
    "description": (
        "Optional, for a large screen: 'top', 'bottom', 'left' or 'right' shows that whole edge strip (top 8%, "
        "bottom 12%, sides 6%) at full size in stacked segments with ORIGINAL-pixel rulers; 'r<row>c<col>' shows "
        "one grid tile. Use instead of region."),
}


def enabled(environ: Optional[dict] = None) -> bool:
    """True only when ``VIXI_VISION_GROUNDING`` is 1/true/yes/on. Default (unset, empty, anything else): OFF."""
    env = os.environ if environ is None else environ
    return str(env.get(_FLAG_ENV, "")).strip().lower() in _ON


def extend_schema(schema: dict) -> dict:
    """Flag on only: add the coordinate-frame note + GUIDANCE to the description, the padding note to ``region`` and
    the ``sweep`` parameter (same text and key order as the lane's p41). Idempotent; returns ``schema``."""
    props = schema["parameters"]["properties"]
    if "sweep" in props:
        return schema
    schema["description"] = schema["description"] + DESCRIPTION_NOTE + GUIDANCE
    props["region"]["description"] = props["region"]["description"] + REGION_NOTE
    props["sweep"] = dict(SWEEP_PARAM)
    return schema


# Per-call options set by begin() in the handler; read in the coroutine (not in executor threads) via options().
_OPTS: contextvars.ContextVar[Optional[dict]] = contextvars.ContextVar("vixi_vision_opts", default=None)
# task key -> [(first_seen_wallclock, width, height, realpath)] of images analysed in that task (derived-file test)
_SEEN: dict[str, list[tuple[float, int, int, str]]] = {}
_SEEN_LOCK = threading.Lock()
_SEEN_MAX_TASKS = 256


def options() -> dict:
    """Options of the current vision_analyze call (empty outside one)."""
    return dict(_OPTS.get() or {})


def _is_local_ref(s: str) -> bool:
    return not (s.startswith(("data:", "http://", "https://")) or (re.match(r"^[A-Za-z][A-Za-z0-9+.\-]*://", s)
                                                                    and not s.lower().startswith("file://")))


def _workspace_roots(task_id: Optional[str]) -> list[str]:
    """Anchors for a relative path: the session's recorded terminal cwd / workspace root, then $TERMINAL_CWD."""
    roots: list[str] = []
    try:
        from terminal_backends.workspace_paths import _authoritative_workspace_root
        r = _authoritative_workspace_root(task_id or "default")
        if r:
            roots.append(str(r))
    except Exception:
        pass
    env = os.environ.get("TERMINAL_CWD", "").strip()
    if env and os.path.isabs(os.path.expanduser(env)):
        roots.append(os.path.expanduser(env))
    return [r for i, r in enumerate(roots) if r not in roots[:i]]


def resolve_image_url(image_url: Any, task_id: Optional[str] = None) -> Any:
    """A relative local path becomes absolute under the agent's workspace when the file exists there; anything else
    (URLs, data:, absolute paths, a miss) is returned unchanged so upstream reports its own error."""
    if not isinstance(image_url, str) or not image_url.strip():
        return image_url
    s = image_url.strip()
    if not _is_local_ref(s):
        return image_url
    candidate = s[len("file://"):] if s.lower().startswith("file://") else s
    candidate = os.path.expanduser(candidate)
    if os.path.isabs(candidate):
        return image_url
    for root in _workspace_roots(task_id):
        full = os.path.normpath(os.path.join(root, candidate))
        if os.path.isfile(full):
            return full
    return image_url


def _image_size(path: str) -> Optional[tuple[int, int]]:
    try:
        from PIL import Image
        with Image.open(path) as im:
            return im.size
    except Exception:
        return None


def _scratch_roots() -> list[str]:
    """The agent's own scratch dir ($HERMES_HOME/cache/scratch). /tmp is NOT one: tools and users drop originals
    there too; a crop written to /tmp is caught by the mtime rule in is_derived()."""
    home = os.environ.get("HERMES_HOME", "").strip()
    roots = [os.path.join(home, "cache", "scratch")] if home else []
    out = []
    for r in roots:
        try:
            out.append(os.path.realpath(r))
        except Exception:
            pass
    return out


def is_derived(real: str, size: tuple[int, int], task_key: str, now: Optional[float] = None) -> bool:
    """True for an image the agent made itself: it lives in a scratch/temp dir, or it was written after a LARGER image
    was first analysed in this task (a crop or zoom of it). Records the image for later calls."""
    now = time.time() if now is None else now
    try:
        mtime = os.path.getmtime(real)
    except OSError:
        mtime = 0.0
    derived = any(real == r or real.startswith(r.rstrip(os.sep) + os.sep) for r in _scratch_roots())
    with _SEEN_LOCK:
        seen = _SEEN.setdefault(task_key, [])
        if not derived:
            derived = any(p != real and w * h > size[0] * size[1] and t <= mtime for t, w, h, p in seen)
        if not any(p == real for _, _, _, p in seen):
            seen.append((now, size[0], size[1], real))
        while len(_SEEN) > _SEEN_MAX_TASKS:
            _SEEN.pop(next(iter(_SEEN)))
    return derived


def grid_shape(w: int, h: int) -> tuple[int, int]:
    """(columns, rows) of the sweep tile grid: tiles of at most about TILE_TARGET."""
    return max(1, math.ceil(w / TILE_TARGET[0])), max(1, math.ceil(h / TILE_TARGET[1]))


def sweep_region(which: str, w: int, h: int) -> Optional[list[int]]:
    """ORIGINAL-pixel box of a sweep name ('top', 'bottom', 'left', 'right', or a grid tile 'r<row>c<col>', 1-based),
    or None when the name is not valid for this image."""
    which = (which or "").strip().lower()
    if which in EDGE_FRACTIONS:
        f = EDGE_FRACTIONS[which]
        if which == "top":
            return [0, 0, w, max(1, round(h * f))]
        if which == "bottom":
            return [0, h - max(1, round(h * f)), w, h]
        if which == "left":
            return [0, 0, max(1, round(w * f)), h]
        return [w - max(1, round(w * f)), 0, w, h]
    m = _TILE_RE.match(which)
    if not m:
        return None
    cols, rows = grid_shape(w, h)
    r, c = int(m.group(1)), int(m.group(2))
    if not (1 <= r <= rows and 1 <= c <= cols):
        return None
    x0, x1 = round((c - 1) * w / cols), round(c * w / cols)
    y0, y1 = round((r - 1) * h / rows), round(r * h / rows)
    return [x0, y0, x1, y1]


def sweep_hint(w: int, h: int) -> str:
    """The overview's pointer to the edge strips and tiles of a large screen."""
    t, b = sweep_region("top", w, h), sweep_region("bottom", w, h)
    lft, rgt = sweep_region("left", w, h), sweep_region("right", w, h)
    cols, rows = grid_shape(w, h)
    tw, th = round(w / cols), round(h / rows)
    return (f" Large screen: toolbar icons shrink to a few pixels in this overview. Before settling on a "
            f"low-confidence pick, call again with sweep= one of 'top' (y 0-{t[3]}), 'bottom' (y {b[1]}-{h}), "
            f"'left' (x 0-{lft[2]}), 'right' (x {rgt[0]}-{w}) to see that whole edge strip at full size, or a grid "
            f"tile 'r1c1'..'r{rows}c{cols}' (each about {tw}x{th}, row-major from the top-left).")


def begin(image_url: Any, region: Any, sweep: Any, task_id: Optional[str]) -> tuple[Any, Any, Optional[str]]:
    """Handler entry for one vision_analyze call: (image_url, region, error). Resolves a relative path, turns a
    ``sweep`` name into its crop region, decides the coordinate label, and stores the call's options for render()."""
    opts: dict = {}
    try:
        image_url = resolve_image_url(image_url, task_id)
        local = None
        if isinstance(image_url, str) and _is_local_ref(image_url.strip()):
            c = image_url.strip()
            c = os.path.expanduser(c[len("file://"):] if c.lower().startswith("file://") else c)
            if os.path.isabs(c) and os.path.isfile(c):
                local = os.path.realpath(c)
        size = _image_size(local) if local else None
        if local and size:
            opts["file_size"] = size
            opts["derived"] = is_derived(local, size, str(task_id or "default"))
        if sweep not in (None, ""):
            if not size:
                _OPTS.set(opts)
                return image_url, region, ("sweep needs a local image file; pass a region [x1, y1, x2, y2] instead.")
            box = sweep_region(str(sweep), *size)
            if box is None:
                cols, rows = grid_shape(*size)
                _OPTS.set(opts)
                return image_url, region, (f"Unknown sweep {sweep!r}: use 'top', 'bottom', 'left', 'right' or a "
                                           f"grid tile 'r1c1'..'r{rows}c{cols}' for this {size[0]}x{size[1]} image.")
            opts["sweep"] = str(sweep).strip().lower()
            region = box
    except Exception:
        pass
    _OPTS.set(opts)
    return image_url, region, None


def pad_region(region: Any, pad: float = CROP_PAD) -> Any:
    """[x1, y1, x2, y2] grown by ``pad`` of its size on every side (at least 2 px); the crop clamps to the image.
    Anything that is not four ordered numbers is returned unchanged so the crop reports its own error.
    A sweep strip/tile is cropped exactly (its edges are the screen's or the grid's)."""
    if (_OPTS.get() or {}).get("sweep"):
        return region
    if not (isinstance(region, (list, tuple)) and len(region) == 4
            and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in region)):
        return region
    x1, y1, x2, y2 = (int(v) for v in region)
    if x2 <= x1 or y2 <= y1:
        return region
    dx, dy = max(2, round((x2 - x1) * pad)), max(2, round((y2 - y1) * pad))
    return [x1 - dx, y1 - dy, x2 + dx, y2 + dy]


def view_scale(w: int, h: int, cropped: bool, extra: tuple[int, int] = (0, 0)) -> float:
    """Content scale. Small crops: enlarge by a whole or half factor (<= 8x) to ~1280 px. Otherwise shrink by a round
    factor 1/F (F a multiple of 0.25: 2.75, 2, 1.75, 1.25 ...) so the whole view, ruler strips ``extra`` included,
    fits the pixel budget and long-edge cap; F stays easy to multiply by."""
    long_side = max(w, h, 1)

    def fits(sc: float) -> bool:
        tw, th = round(w * sc) + extra[0], round(h * sc) + extra[1]
        return tw * th <= PIXEL_BUDGET and max(tw, th) <= MAX_LONG_EDGE
    if cropped and long_side < CROP_MIN_LONG:
        up = max(1.0, math.floor(min(CROP_MAX_UPSCALE, CROP_TARGET_LONG / long_side) * 2) / 2)
        while up > 1.0 and not fits(up):
            up -= 0.5
        if fits(up):
            return up
    f = 1.0
    while not fits(1.0 / f) and f < 64:
        f += 0.25
    return 1.0 / f


def ruler_steps(scale: float) -> tuple[int, int]:
    """(label step, tick step) in ORIGINAL pixels: the smallest round step whose labels sit >= MIN_LABEL_GAP apart."""
    step = next((s for s in _STEPS if s * scale >= MIN_LABEL_GAP), _STEPS[-1])
    minor = next((m for m in _STEPS if step % m == 0 and m * scale >= MIN_TICK_GAP), step)
    return step, minor


def _font(Image_mod: Any, size: int) -> Any:
    from PIL import ImageFont
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1: fixed bitmap font
        return ImageFont.load_default()


def _text_size(draw: Any, text: str, font: Any) -> tuple[int, int]:
    x0, y0, x1, y1 = draw.textbbox((0, 0), text, font=font)
    return x1 - x0, y1 - y0


def _with_rulers(img: Any, ox: int, oy: int, w: int, h: int, scale: float, margins: tuple[int, int],
                 font: Any) -> tuple[Any, int, int]:
    """Content pasted at (0, 0) of the view (so view px = (original - origin) x scale exactly); x ruler in a strip
    BELOW, y ruler in a strip to the RIGHT, both labelled in ORIGINAL pixels. No screenshot pixel is covered."""
    from PIL import Image, ImageDraw
    right, bottom = margins
    cw, ch = img.size
    canvas = Image.new("RGB", (cw + right, ch + bottom), _BG)
    canvas.paste(img, (0, 0))
    d = ImageDraw.Draw(canvas)
    step, minor = ruler_steps(scale)
    d.line((0, ch, cw, ch), fill=_TICK)
    d.line((cw, 0, cw, ch), fill=_TICK)
    first = -(-ox // minor) * minor
    for X in range(first, ox + w + 1, minor):           # x ruler, bottom strip
        px = round((X - ox) * scale)
        major = X % step == 0
        d.line((px, ch, px, ch + (7 if major else 3)), fill=_TICK)
        if major:
            x0, y0, x1, y1 = d.textbbox((0, 0), str(X), font=font)
            tx = min(max(px - (x1 - x0) // 2 - x0, 0), canvas.width - (x1 - x0) - x0)
            d.text((tx, ch + 8 - y0), str(X), fill=_TEXT, font=font)
    first = -(-oy // minor) * minor
    for Y in range(first, oy + h + 1, minor):           # y ruler, right strip
        py = round((Y - oy) * scale)
        major = Y % step == 0
        d.line((cw, py, cw + (7 if major else 3), py), fill=_TICK)
        if major:
            x0, y0, x1, y1 = d.textbbox((0, 0), str(Y), font=font)
            ty = min(max(py - (y1 - y0) // 2 - y0, -y0), canvas.height - y1)
            d.text((cw + 9 - x0, ty), str(Y), fill=_TEXT, font=font)
    return canvas, step, minor


def _fmt(v: float) -> str:
    return f"{v:.2f}".rstrip("0").rstrip(".")


def note(info: dict) -> str:
    """The one coordinate statement every result carries: ORIGINAL pixels, and the exact linear map from this view."""
    x0, y0, x1, y1 = info["region"]
    sc = info["scale"]
    crop = " (crop origin already added)" if info["cropped"] else ""
    if sc < 1.0:
        size, op = f"shown at 1/{_fmt(1.0 / sc)} size", f"* {_fmt(1.0 / sc)}"
    elif sc > 1.0:
        size, op = f"enlarged {_fmt(sc)}x", f"/ {_fmt(sc)}"
    else:
        size, op = "shown at full size", ""

    def term(o: int, a: str) -> str:
        return (f"{o} + " if o else "") + f"view_{a}" + (f" {op}" if op else "")
    if info.get("derived"):
        fw, fh = info.get("file_size") or (x1 - x0, y1 - y0)
        how = (f"file x = {term(x0, 'x')}, file y = {term(y0, 'y')}" if (op or x0 or y0)
               else "view pixels are file pixels")
        return (f"Coordinates are pixels of THIS file ({fw}x{fh}){crop}, an image you created: they are NOT the "
                f"original screenshot's pixels, so add the offset and undo the scale you used to make it. This view "
                f"shows file x {x0}-{x1}, y {y0}-{y1}, {size}, top-left at the view's top-left: {how}. The rulers "
                f"below and to the right are labelled in pixels of this file (label every {info['step']} px, tick "
                f"every {info['minor']} px).")
    how = (f"ORIGINAL x = {term(x0, 'x')}, ORIGINAL y = {term(y0, 'y')}" if (op or x0 or y0)
           else "view pixels are ORIGINAL pixels")
    text = (f"Coordinates are ORIGINAL screenshot pixels{crop}. This view shows ORIGINAL x {x0}-{x1}, y {y0}-{y1}, "
            f"{size}, with the image's top-left corner at the view's top-left: {how}. The rulers below and to the "
            f"right of the image are labelled in ORIGINAL pixels (label every {info['step']} px, tick every "
            f"{info['minor']} px).")
    if not info["cropped"] and (x1 - x0) > SWEEP_MIN_WIDTH:
        text += sweep_hint(x1 - x0, y1 - y0)
    return text


def sweep_note(which: str, info: dict) -> str:
    """Note for an edge strip shown as stacked segments, each with its own ORIGINAL-pixel rulers."""
    x0, y0, x1, y1 = info["region"]
    segs = info["segments"]
    sc = info["scale"]
    zoom = "full size (1:1)" if sc == 1.0 else (f"enlarged {_fmt(sc)}x" if sc > 1 else f"1/{_fmt(1 / sc)} size")
    lay = "stacked top to bottom" if which in ("top", "bottom") else "placed left to right"
    mp = "view x inside the segment" + ("" if sc == 1.0 else (f" / {_fmt(sc)}" if sc > 1 else f" * {_fmt(1 / sc)}"))
    mpy = mp.replace("view x", "view y")
    parts = ", ".join(f"{i + 1}: x {a}-{c}, y {b}-{d}" for i, (a, b, c, d) in enumerate(segs))
    who = "pixels of THIS file (an image you created, not the original screenshot)" if info.get("derived") \
        else "ORIGINAL screenshot pixels"
    return (f"Sweep '{which}': the {which} edge strip, x {x0}-{x1}, y {y0}-{y1}, cut into {len(segs)} segments "
            f"{lay} ({parts}), each at {zoom} with its own rulers below and to the right, labelled in {who} "
            f"(label every {info['step']} px). In segment k: x = segment x start + {mp}, "
            f"y = segment y start + {mpy}; check against that segment's rulers.")


def _segments(which: str, ox: int, oy: int, w: int, h: int, margins: tuple[int, int]) -> tuple[list, float]:
    """Cut an edge strip (ORIGINAL box ox, oy, w, h) into n equal segments and pick the largest zoom (whole/half
    factors from 3x down, then round shrink factors) at which the stacked view fits the pixel budget. Horizontal
    strips (top/bottom) stack segments vertically, vertical strips (left/right) place them side by side.
    Returns ([(x0, y0, x1, y1), ...] in ORIGINAL pixels, scale)."""
    horiz = which in ("top", "bottom")
    length = w if horiz else h
    best: tuple[float, int] = (0.0, 1)
    for n in range(1, 9):
        seg = math.ceil(length / n)
        sw, sh = (seg, h) if horiz else (w, seg)
        scales = list(_UP_SCALES) + [1.0 / (1 + 0.25 * k) for k in range(1, 40)]
        for sc in scales:
            cw, ch = round(sw * sc) + margins[0], round(sh * sc) + margins[1]
            tw, th = (cw, n * ch + (n - 1) * 4) if horiz else (n * cw + (n - 1) * 4, ch)
            if tw * th <= PIXEL_BUDGET and max(tw, th) <= MAX_LONG_EDGE:
                if sc > best[0] + 1e-9:
                    best = (sc, n)
                break
    sc, n = best if best[0] > 0 else (1.0 / 8, 1)
    out = []
    for k in range(n):
        a, b = round(k * length / n), round((k + 1) * length / n)
        out.append((ox + a, oy, ox + b, oy + h) if horiz else (ox, oy + a, ox + w, oy + b))
    return out, sc


def _render_strip(src: Any, which: str, ox: int, oy: int, max_bytes: int, derived: bool,
                  font: Any, margins: tuple[int, int]) -> Optional[tuple[str, str]]:
    from PIL import Image
    w, h = src.size
    segs, sc = _segments(which, ox, oy, w, h, margins)
    horiz = which in ("top", "bottom")
    prefix = "data:image/jpeg;base64,"
    for _ in range(6):
        canvases = []
        for (a, b, c, d) in segs:
            part = src.crop((a - ox, b - oy, c - ox, d - oy))
            pw, ph = max(1, round(part.width * sc)), max(1, round(part.height * sc))
            if (pw, ph) != part.size:
                part = part.resize((pw, ph), Image.Resampling.LANCZOS)
            canvas, step, minor = _with_rulers(part, a, b, c - a, d - b, sc, margins, font)
            canvases.append(canvas)
        if horiz:
            tw, th = max(cv.width for cv in canvases), sum(cv.height for cv in canvases) + 4 * (len(canvases) - 1)
        else:
            tw, th = sum(cv.width for cv in canvases) + 4 * (len(canvases) - 1), max(cv.height for cv in canvases)
        sheet = Image.new("RGB", (tw, th), _SEP)
        pos = 0
        for cv in canvases:
            sheet.paste(cv, (0, pos) if horiz else (pos, 0))
            pos += (cv.height if horiz else cv.width) + 4
        for q in (88, 78, 66):
            buf = BytesIO()
            sheet.save(buf, format="JPEG", quality=q, optimize=True)
            b64 = base64.b64encode(buf.getvalue()).decode("ascii")
            if len(prefix) + len(b64) <= max_bytes:
                info = {"region": (ox, oy, ox + w, oy + h), "segments": segs, "scale": sc, "step": step,
                        "derived": derived}
                return prefix + b64, sweep_note(which, info)
        sc = 1.0 / (1.0 / sc + 0.25) if sc <= 1.0 else max(sc - 0.5, 1.0)
    return None


def render(path: Any, crop_offset: Optional[dict], max_bytes: int,
           opts: Optional[dict] = None) -> Optional[tuple[str, str]]:
    """(JPEG data URL, note) for the prepared image at ``path``; None to keep upstream behaviour. ``opts`` comes from
    options() of the call (sweep name, derived-file label, the file's own size)."""
    opts = opts or {}
    try:
        from PIL import Image
    except ImportError:
        return None
    try:
        with Image.open(path) as im:
            im.load()
            src = im.convert("RGB") if im.mode != "RGB" else im.copy()
    except Exception:
        return None
    try:
        crop = crop_offset or {}
        ox, oy = int(crop.get("x", 0)), int(crop.get("y", 0))
        w, h = src.size
        cropped = bool(crop)
        derived = bool(opts.get("derived"))
        font = _font(Image, 12)
        from PIL import ImageDraw
        probe = ImageDraw.Draw(Image.new("RGB", (4, 4)))
        lw, lh = _text_size(probe, str(max(ox + w, oy + h)), font)
        margins = (lw + 14, lh + 14)
        sweep = opts.get("sweep") or ""
        if sweep in EDGE_FRACTIONS:
            out = _render_strip(src, sweep, ox, oy, max_bytes, derived, font, margins)
            if out is not None:
                return out
        s = view_scale(w, h, cropped, margins)
        prefix = "data:image/jpeg;base64,"
        for _ in range(8):                          # byte budget: JPEG quality first, then the next round factor
            cw, ch = max(1, round(w * s)), max(1, round(h * s))
            view = src if (cw, ch) == (w, h) else src.resize((cw, ch), Image.Resampling.LANCZOS)
            canvas, step, minor = _with_rulers(view, ox, oy, w, h, s, margins, font)
            for q in (90, 82, 72, 60):
                buf = BytesIO()
                canvas.save(buf, format="JPEG", quality=q, optimize=True)
                b64 = base64.b64encode(buf.getvalue()).decode("ascii")
                if len(prefix) + len(b64) <= max_bytes:
                    info = {"region": (ox, oy, ox + w, oy + h), "cropped": cropped, "scale": s,
                            "step": step, "minor": minor, "derived": derived,
                            "file_size": opts.get("file_size")}
                    text = note(info)
                    if sweep:
                        text = f"Sweep tile '{sweep}'. " + text
                    return prefix + b64, text
            s = 1.0 / (1.0 / s + 0.25) if s < 1.0 else max(s - 0.5, 1.0 / 1.25)
        return None
    except Exception:
        return None
