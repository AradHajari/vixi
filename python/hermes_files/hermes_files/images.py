"""Raster/vector images: safe open (decompression-bomb capped), HEIC/AVIF, SVG via rsvg-convert, EXIF."""

from __future__ import annotations

import re
import warnings
from pathlib import Path
from typing import Any

from .core import Result
from .sniff import Detected
from .util import ToolError, pil, run, tmp_dir

_heif_registered = False


def _register_heif() -> None:
    global _heif_registered
    if _heif_registered:
        return
    try:
        import pillow_heif

        pillow_heif.register_heif_opener()
    except Exception:
        pass
    _heif_registered = True


def svg_size(path: Path) -> tuple[int | None, int | None]:
    try:
        from defusedxml import ElementTree as ET

        with open(path, "rb") as f:
            data = f.read(4 << 20)
        root = ET.fromstring(data)
    except Exception:
        return None, None

    def num(v: str | None) -> float | None:
        if not v:
            return None
        m = re.match(r"\s*([0-9.]+)\s*(px|pt|mm|cm|in)?", v)
        if not m:
            return None
        x = float(m.group(1))
        return x * {"pt": 4 / 3, "mm": 96 / 25.4, "cm": 96 / 2.54, "in": 96}.get(m.group(2) or "px", 1)

    w, h = num(root.get("width")), num(root.get("height"))
    if (w is None or h is None) and root.get("viewBox"):
        try:
            parts = [float(x) for x in re.split(r"[\s,]+", root.get("viewBox").strip())]
            if len(parts) == 4:
                w = w or parts[2]
                h = h or parts[3]
        except ValueError:
            pass
    return (int(round(w)) if w else None, int(round(h)) if h else None)


def rasterize_svg(path: Path, max_edge: int, out_png: Path | None = None) -> Path:
    out_png = out_png or (tmp_dir("svg") / "render.png")
    w, h = svg_size(path)
    cmd = ["rsvg-convert", "--format", "png", "--background-color", "white"]
    if w and h:
        scale = min(max_edge / max(w, h), 4.0)
        cmd += ["--width", str(max(1, int(w * scale))), "--height", str(max(1, int(h * scale))), "--keep-aspect-ratio"]
    else:
        cmd += ["--width", str(max_edge), "--keep-aspect-ratio"]
    cmd += ["--output", str(out_png), str(path)]
    run(cmd, 30, tool="rsvg-convert")
    return out_png


def open_image(path: Path, det: Detected, max_edge: int = 4096):
    """First frame as a loaded PIL image. Raises ToolError for bombs/corrupt files."""
    Image = pil()
    _register_heif()
    if det.fmt == "svg":
        png = rasterize_svg(path, max_edge)
        img = Image.open(png)
        img.load()
        return img
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            img = Image.open(path)
            if getattr(img, "n_frames", 1) > 1:
                img.seek(0)
            if max(img.size) > max_edge and hasattr(img, "draft") and img.format == "JPEG":
                img.draft("RGB", (max_edge, max_edge))
            img.load()
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as e:
        raise ToolError("too_large", f"image dimensions too large to decode safely: {e}") from e
    except ToolError:
        raise
    except Exception as e:
        raise ToolError("corrupt", f"cannot decode image: {type(e).__name__}: {e}") from e
    try:
        from PIL import ImageOps

        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    return img


def header_info(path: Path, det: Detected) -> dict[str, Any]:
    """Cheap width/height (no pixel decode; works even for bomb-sized images)."""
    if det.fmt == "svg":
        w, h = svg_size(path)
        return {k: v for k, v in (("width", w), ("height", h)) if v}
    Image = pil()
    _register_heif()
    old = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = None
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            with Image.open(path) as img:
                w, h = img.size
                frames = getattr(img, "n_frames", 1)
                orient = img.getexif().get(0x0112) if hasattr(img, "getexif") else None
        if orient in (5, 6, 7, 8):
            w, h = h, w
        out: dict[str, Any] = {"width": w, "height": h}
        if frames and frames > 1:
            out["frames"] = frames
        return out
    except Exception:
        return {}
    finally:
        Image.MAX_IMAGE_PIXELS = old


_EXIF_KEYS = {
    0x010F: "make", 0x0110: "model", 0x0131: "software", 0x0132: "dateTime", 0x0112: "orientation",
    0x013B: "artist", 0x8298: "copyright",
}
_EXIF_SUB = {
    0x9003: "dateTimeOriginal", 0x829A: "exposureTime", 0x829D: "fNumber", 0x8827: "iso", 0x920A: "focalLength",
    0xA434: "lensModel", 0xA002: "pixelWidth", 0xA003: "pixelHeight",
}


def exif_summary(img) -> dict[str, Any]:
    out: dict[str, Any] = {}
    try:
        exif = img.getexif()
    except Exception:
        return out
    if not exif:
        return out

    def clean(v: Any) -> Any:
        if isinstance(v, bytes):
            return v.decode("utf-8", "replace").strip("\x00 ")[:200]
        if isinstance(v, (int, str)):
            return v if not isinstance(v, str) else v.strip("\x00 ")[:200]
        try:
            return round(float(v), 4)
        except Exception:
            return str(v)[:200]

    for tag, key in _EXIF_KEYS.items():
        if tag in exif:
            out[key] = clean(exif[tag])
    try:
        sub = exif.get_ifd(0x8769)
        for tag, key in _EXIF_SUB.items():
            if tag in sub:
                out[key] = clean(sub[tag])
    except Exception:
        pass
    try:
        gps = exif.get_ifd(0x8825)
        if gps and 2 in gps and 4 in gps:
            def deg(v, ref):
                d = float(v[0]) + float(v[1]) / 60 + float(v[2]) / 3600
                return round(-d if ref in ("S", "W") else d, 6)
            out["gps"] = {"lat": deg(gps[2], gps.get(1, "N")), "lon": deg(gps[4], gps.get(3, "E"))}
    except Exception:
        pass
    return out


def inspect_image(path: Path, det: Detected, res: Result) -> None:
    hdr = header_info(path, det)
    res.meta.update(hdr)
    if det.fmt == "svg":
        try:
            with open(path, "rb") as f:
                src = f.read(20000).decode("utf-8", "replace")
            titles = re.findall(r"<title[^>]*>(.*?)</title>", src, re.S | re.I)
            texts = re.findall(r"<text[^>]*>(.*?)</text>", src, re.S | re.I)
            if titles:
                res.meta["title"] = re.sub(r"<[^>]+>", "", titles[0]).strip()[:200]
            if texts:
                res.add("SVG text: " + " | ".join(re.sub(r"<[^>]+>", "", t).strip() for t in texts[:50]))
        except Exception:
            pass
    img = open_image(path, det)
    res.meta.setdefault("width", img.width)
    res.meta.setdefault("height", img.height)
    res.meta["mode"] = img.mode
    if img.format:
        res.meta["format"] = img.format
    ex = exif_summary(img)
    if ex:
        res.meta["exif"] = ex
    if hdr.get("frames", 1) > 1:
        res.note(f"animated image with {hdr['frames']} frames; showing the first frame")
    res.add_image(img, f"{path.name} ({res.meta.get('width')}×{res.meta.get('height')})", stem="image")
