"""Pixel readback and picture comparison for the computer tool (node side, standard library only).

PNG is decoded and encoded here with zlib/struct. Anything else (jpg) and very large screenshots go through macOS `sips`
(or Pillow if installed); where neither exists a clear `Unsupported` error is raised.
"""
from __future__ import annotations

import base64
import colorsys
import os
import shutil
import struct
import subprocess
import tempfile
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence, Union

Source = Union[str, os.PathLike, bytes]  # file path, raw image bytes, or a base64 string
MAX_DECODE_PIXELS = 1_500_000  # pure-Python decode is slow beyond this; shrink with sips first
PNG_SIG = b"\x89PNG\r\n\x1a\n"


class Unsupported(RuntimeError):
    """The image cannot be read or converted on this machine."""


@dataclass
class Img:
    w: int
    h: int
    rgb: bytes  # w*h*3
    full_w: int  # size before any shrinking (point coordinates refer to this)
    full_h: int

    def px(self, x: int, y: int) -> tuple[int, int, int]:
        i = (min(max(y, 0), self.h - 1) * self.w + min(max(x, 0), self.w - 1)) * 3
        return self.rgb[i], self.rgb[i + 1], self.rgb[i + 2]


# ---------- loading ----------

def _raw(src: Source) -> bytes:
    if isinstance(src, bytes):
        return src
    s = str(src)
    if len(s) > 512 or s[:5] in ("iVBOR", "/9j/4"):
        try:
            return base64.b64decode(s, validate=True)
        except ValueError as e:
            raise Unsupported("not a file path or base64 image") from e
    p = Path(s).expanduser()
    if not p.is_file():
        raise Unsupported(f"image file not found: {p}")
    return p.read_bytes()


def _png_size(raw: bytes) -> tuple[int, int] | None:
    return struct.unpack(">II", raw[16:24]) if raw[:8] == PNG_SIG and len(raw) > 24 else None


def _convert(raw: bytes, max_dim: int | None = None) -> bytes:
    """Any image -> PNG (optionally shrunk so the longest side is max_dim), via sips or Pillow."""
    sips = shutil.which("sips")
    if sips:
        with tempfile.TemporaryDirectory() as d:
            src, dst = Path(d) / "in", Path(d) / "out.png"
            src.write_bytes(raw)
            cmd = [sips, "-s", "format", "png"] + (["-Z", str(max_dim)] if max_dim else []) + [str(src), "--out", str(dst)]
            r = subprocess.run(cmd, capture_output=True, timeout=30)
            if r.returncode == 0 and dst.exists():
                return dst.read_bytes()
    try:
        from PIL import Image  # type: ignore
        import io
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        if max_dim:
            im.thumbnail((max_dim, max_dim))
        out = io.BytesIO()
        im.save(out, "PNG")
        return out.getvalue()
    except ImportError as e:
        raise Unsupported("reading this image needs macOS `sips` or Pillow, neither is available here") from e


def decode_png(raw: bytes) -> tuple[int, int, bytes] | None:
    """8-bit, non-interlaced PNG -> (w, h, RGB). None when the file needs another decoder."""
    if raw[:8] != PNG_SIG:
        return None
    pos, idat, w = 8, [], 0
    plte = b""
    while pos + 8 <= len(raw):
        n, kind = struct.unpack(">I4s", raw[pos:pos + 8])
        body = raw[pos + 8:pos + 8 + n]
        pos += 12 + n
        if kind == b"IHDR":
            w, h, depth, ctype, _, _, inter = struct.unpack(">IIBBBBB", body)
            if depth != 8 or inter or ctype not in (0, 2, 3, 4, 6):
                return None
        elif kind == b"PLTE":
            plte = body
        elif kind == b"IDAT":
            idat.append(body)
        elif kind == b"IEND":
            break
    if not w:
        return None
    bpp = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]
    stride = w * bpp
    data = zlib.decompress(b"".join(idat))
    if len(data) < (stride + 1) * h:
        return None
    out = bytearray(w * h * 3)
    prev = bytearray(stride)
    for y in range(h):
        f = data[y * (stride + 1)]
        row = bytearray(data[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        if f == 1:
            for i in range(bpp, stride):
                row[i] = (row[i] + row[i - bpp]) & 255
        elif f == 2:
            row = bytearray((a + b) & 255 for a, b in zip(row, prev))
        elif f == 3:
            for i in range(stride):
                row[i] = (row[i] + (((row[i - bpp] if i >= bpp else 0) + prev[i]) >> 1)) & 255
        elif f == 4:
            for i in range(stride):
                a = row[i - bpp] if i >= bpp else 0
                b, c = prev[i], (prev[i - bpp] if i >= bpp else 0)
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                row[i] = (row[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        elif f != 0:
            return None
        prev = row
        o = y * w * 3
        if ctype == 2:
            out[o:o + w * 3] = row
        elif ctype == 6:
            for ch in range(3):
                out[o + ch:o + w * 3:3] = row[ch::4]
        elif ctype == 0:
            for ch in range(3):
                out[o + ch:o + w * 3:3] = row
        elif ctype == 4:
            for ch in range(3):
                out[o + ch:o + w * 3:3] = row[0::2]
        else:  # palette
            for x in range(w):
                k = row[x] * 3
                out[o + x * 3:o + x * 3 + 3] = plte[k:k + 3]
    return w, h, bytes(out)


def load(src: Source) -> Img:
    """Open a picture (path, bytes or base64; png/jpg) as RGB, shrunk for speed when huge."""
    raw = _raw(src)
    size = _png_size(raw)
    full = size
    if size and size[0] * size[1] <= MAX_DECODE_PIXELS:
        d = decode_png(raw)
        if d:
            return Img(d[0], d[1], d[2], d[0], d[1])
    if not size:  # jpg etc.: learn the real size from the converted png
        raw = _convert(raw)
        size = full = _png_size(raw)
    if size and size[0] * size[1] > MAX_DECODE_PIXELS:
        raw = _convert(raw, 1100)
    elif not decode_png(raw):
        raw = _convert(raw)
    d = decode_png(raw)
    if not d or not full:
        raise Unsupported("could not decode the image")
    return Img(d[0], d[1], d[2], full[0], full[1])


# ---------- colour helpers ----------

def to_hex(c: Sequence[float]) -> str:
    return "#%02x%02x%02x" % tuple(int(round(v)) for v in c)


def colour_name(c: Sequence[float]) -> str:
    """Short plain-language name: 'dark blue', 'light grey', 'white'."""
    h, l, s = colorsys.rgb_to_hls(*(v / 255 for v in c))
    if l > 0.92:
        return "white"
    if l < 0.1:
        return "black"
    tone = "dark " if l < 0.33 else "light " if l > 0.72 else ""
    if s < 0.14:
        return tone + "grey"
    deg = h * 360
    names = [(15, "red"), (45, "orange"), (70, "yellow"), (165, "green"), (200, "teal"), (255, "blue"), (290, "purple"),
             (335, "pink"), (361, "red")]
    return tone + next(n for lim, n in names if deg < lim)


def _avg(img: Img, x0: float, y0: float, x1: float, y1: float, step: int = 1) -> tuple[float, float, float]:
    """Mean colour of a box given in fractions (0..1) of the image."""
    ax, bx = int(x0 * img.w), max(int(x0 * img.w) + 1, int(round(x1 * img.w)))
    ay, by = int(y0 * img.h), max(int(y0 * img.h) + 1, int(round(y1 * img.h)))
    bx, by = min(bx, img.w), min(by, img.h)
    ax, ay = min(ax, bx - 1), min(ay, by - 1)
    step = max(step, (bx - ax) // 24, (by - ay) // 24)  # at most ~24x24 samples per box
    r = g = b = n = 0
    rgb, w = img.rgb, img.w
    for y in range(ay, by, step):
        i = (y * w + ax) * 3
        for _ in range(ax, bx, step):
            r += rgb[i]; g += rgb[i + 1]; b += rgb[i + 2]; n += 1
            i += 3 * step
    return r / n, g / n, b / n


# ---------- 1. read pixels ----------

def read_pixels(image: Source, points: Sequence[Sequence[float]] | None = None,
                region: Sequence[float] | None = None, scale: float = 1.0) -> dict[str, Any]:
    """Colours at window points [(x, y), ...] and/or the average of region (x, y, w, h), in window units.

    `scale` is screenshot_width / window width, so window coordinates match what the agent clicks."""
    img = load(image)
    k = scale * img.w / img.full_w  # window units -> decoded pixels
    out: dict[str, Any] = {"image_size": [img.full_w, img.full_h]}
    if points:
        res = []
        for p in points:
            c = img.px(int(p[0] * k), int(p[1] * k))
            res.append({"x": p[0], "y": p[1], "rgb": list(c), "hex": to_hex(c), "name": colour_name(c)})
        out["points"] = res
    if region:
        x, y, w, h = region
        c = _avg(img, x * k / img.w, y * k / img.h, (x + w) * k / img.w, (y + h) * k / img.h)
        out["region"] = {"box": [x, y, w, h], "rgb": [round(v) for v in c], "hex": to_hex(c), "name": colour_name(c)}
    if not points and not region:
        raise ValueError("give points or a region")
    return out


# ---------- 2. compare ----------

def _band(i: int, n: int, words: tuple[str, str, str]) -> str:
    return words[min(2, i * 3 // n)]


def _dominant(img: Img, n: int = 3) -> list[dict[str, Any]]:
    """Most common colours on a coarse 4-levels-per-channel palette."""
    counts: dict[tuple[int, int, int], list[float]] = {}
    for gy in range(24):
        for gx in range(24):
            c = _avg(img, gx / 24, gy / 24, (gx + 1) / 24, (gy + 1) / 24)
            q = tuple(int(v) // 64 for v in c)
            e = counts.setdefault(q, [0, 0.0, 0.0, 0.0])
            e[0] += 1; e[1] += c[0]; e[2] += c[1]; e[3] += c[2]
    top = sorted(counts.values(), key=lambda e: -e[0])[:n]
    return [{"hex": to_hex((e[1] / e[0], e[2] / e[0], e[3] / e[0])), "name": colour_name((e[1] / e[0], e[2] / e[0], e[3] / e[0])),
             "share": round(e[0] / 576 * 100)} for e in top]


def _hint(a: Sequence[float], b: Sequence[float]) -> str:
    """What the canvas (a) needs to become the reference (b)."""
    la, lb = sum(a) / 3, sum(b) / 3
    na, nb = colour_name(a), colour_name(b)
    base = nb.split(" ")[-1]
    if na.split(" ")[-1] == base and na != nb:
        return f"{'darker' if lb < la else 'lighter'} {base} needed"
    return f"{nb} needed (canvas has {na})"


def compare_images(a: Source, b: Source, grid: tuple[int, int] = (12, 9), worst: int = 6) -> dict[str, Any]:
    """a = canvas screenshot, b = reference. Sizes may differ (both are sampled in relative coordinates).

    Returns similarity 0..100, the cells that differ most with short fix hints, dominant colours and the full diff grid."""
    ia, ib = load(a), load(b)
    gx, gy = grid
    cells, diffs = [], []
    total = 0.0
    for j in range(gy):
        row = []
        for i in range(gx):
            box = (i / gx, j / gy, (i + 1) / gx, (j + 1) / gy)
            ca, cb = _avg(ia, *box), _avg(ib, *box)
            d = sum(abs(p - q) for p, q in zip(ca, cb)) / (3 * 255)
            total += d
            row.append(round(d * 100))
            cells.append((d, i, j, ca, cb))
        diffs.append(row)
    cells.sort(key=lambda c: -c[0])
    names3 = (("top", "middle", "bottom"), ("left", "centre", "right"))
    worst_list = [{"area": f"{_band(j, gy, names3[0])}-{_band(i, gx, names3[1])}", "cell": [i, j], "difference": round(d * 100),
                   "canvas": to_hex(ca), "reference": to_hex(cb), "hint": _hint(ca, cb)}
                  for d, i, j, ca, cb in cells[:worst] if d > 0.06]
    return {"similarity": round(100 - total / (gx * gy) * 100 * 1.6, 1) if total else 100.0,
            "grid": [gx, gy], "diff_grid": diffs, "worst": worst_list,
            "canvas_colours": _dominant(ia), "reference_colours": _dominant(ib),
            "text": "; ".join(f"{w['area']}: {w['hint']}" for w in worst_list) or "no region differs noticeably"}


# ---------- 3. side by side ----------

def encode_png(w: int, h: int, rgb: bytes) -> bytes:
    def chunk(k: bytes, d: bytes) -> bytes:
        c = struct.pack(">I", len(d)) + k + d
        return c + struct.pack(">I", zlib.crc32(k + d) & 0xFFFFFFFF)
    rows = b"".join(b"\x00" + rgb[y * w * 3:(y + 1) * w * 3] for y in range(h))
    return PNG_SIG + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 6)) + chunk(b"IEND", b"")


def _scaled_rows(img: Img, w: int, h: int) -> list[bytes]:
    xs = [min(img.w - 1, int((x + 0.5) * img.w / w)) * 3 for x in range(w)]
    rows = []
    for y in range(h):
        base = min(img.h - 1, int((y + 0.5) * img.h / h)) * img.w * 3
        line = img.rgb[base:base + img.w * 3]
        rows.append(b"".join(line[x:x + 3] for x in xs))
    return rows


def side_by_side(a: Source, b: Source, height: int = 480, gap: int = 8, out_path: str | None = None) -> dict[str, Any]:
    """One PNG: reference (b) on the left, canvas (a) on the right, equal height. Returns an `images[]` entry plus the path."""
    ia, ib = load(a), load(b)
    wa, wb = max(1, round(ia.full_w * height / ia.full_h)), max(1, round(ib.full_w * height / ib.full_h))
    left, right = _scaled_rows(ib, wb, height), _scaled_rows(ia, wa, height)
    pad = b"\x80\x80\x80" * gap
    png = encode_png(wb + gap + wa, height, b"".join(l + pad + r for l, r in zip(left, right)))
    path = out_path or tempfile.mkstemp(prefix="reference-vs-canvas-", suffix=".png")[1]
    Path(path).write_bytes(png)
    return {"mime": "image/png", "data": base64.b64encode(png).decode("ascii"), "width": wb + gap + wa, "height": height,
            "path": path, "layout": "reference on the left, your canvas on the right"}
