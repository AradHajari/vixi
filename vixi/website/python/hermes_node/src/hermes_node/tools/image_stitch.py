"""Scroll-and-stitch helpers for Safari's `screenshot {full_page: true}` (safari.py): no Pillow, nothing to bundle.

* `plan_crops`: which rows of each window capture belong to the page, given where the page was really scrolled to for each slice
  (the last slice is clamped by the page end, so it overlaps the one before and only its new rows are kept).
* `stitch_bmps`: joins uncompressed BMP slices of the same width into one BMP by concatenating pixel rows. `sips` writes BMP
  (24-bit, top-down), so the whole stitch is byte copying; the caller then converts the result to JPEG with `sips`.
"""
from __future__ import annotations

import struct
from pathlib import Path


def next_crop(covered: float, sy: float, view_h: float, total_h: float) -> tuple[float, float]:
    """The rows of one capture (page scrolled to `sy`, viewport height `view_h`, page height `total_h`, css px) that are new after the
    page has been covered down to `covered`: (offset from the viewport top, height); (0, 0) when the capture adds nothing."""
    top = max(0.0, covered - sy)
    bottom = min(view_h, total_h - sy)
    if bottom - top < 0.5:
        return 0.0, 0.0
    return top, bottom - top


def plan_crops(scrolls: list[float], view_h: float, total_h: float) -> list[tuple[float, float]]:
    """`next_crop` over a whole run: `scrolls[k]` is the scrollY the page really had for capture k (the last capture is clamped by the
    page end, so it overlaps the one before and only its new rows are kept). The kept rows are consecutive."""
    out: list[tuple[float, float]] = []
    covered = 0.0
    for sy in scrolls:
        top, h = next_crop(covered, sy, view_h, total_h)
        out.append((top, h))
        if h:
            covered = sy + top + h
    return out


class StitchError(ValueError):
    pass


def _bmp_info(data: bytes) -> tuple[int, int, int, int, int]:
    """(pixel data offset, width, height as stored (negative = top-down), bits per pixel, row stride)."""
    if len(data) < 54 or data[:2] != b"BM":
        raise StitchError("not a BMP")
    off = struct.unpack_from("<I", data, 10)[0]
    width, height = struct.unpack_from("<ii", data, 18)
    bpp, comp = struct.unpack_from("<H", data, 28)[0], struct.unpack_from("<I", data, 30)[0]
    if comp not in (0, 3) or bpp not in (24, 32) or width <= 0 or height == 0:
        raise StitchError("unsupported BMP")
    stride = ((width * bpp + 31) // 32) * 4
    if len(data) < off + stride * abs(height):
        raise StitchError("truncated BMP")
    return off, width, height, bpp, stride


def stitch_bmps(parts: list[Path], out: Path) -> tuple[int, int]:
    """Join BMP slices (same width and format) top to bottom into `out`; returns (width, height) in pixels."""
    if not parts:
        raise StitchError("nothing to stitch")
    blobs = [p.read_bytes() for p in parts]
    infos = [_bmp_info(b) for b in blobs]
    off0, w0, h0, bpp0, stride0 = infos[0]
    top_down = h0 < 0
    for off, w, h, bpp, _ in infos:
        if w != w0 or bpp != bpp0 or (h < 0) != top_down:
            raise StitchError("slices differ in width or format")
    rows = [blobs[i][off:off + stride * abs(h)] for i, (off, _w, h, _b, stride) in enumerate(infos)]
    if not top_down:                 # bottom-up BMP stores the last row first: the lowest slice goes first
        rows.reverse()
    total = sum(abs(h) for _o, _w, h, _b, _s in infos)
    pixels = b"".join(rows)
    head = bytearray(blobs[0][:off0])
    struct.pack_into("<I", head, 2, off0 + len(pixels))
    struct.pack_into("<i", head, 22, -total if top_down else total)
    struct.pack_into("<I", head, 34, len(pixels))
    out.write_bytes(bytes(head) + pixels)
    return w0, total
