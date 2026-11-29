"""Fonts (TTF/OTF/TTC/WOFF/WOFF2): name table + glyph sample render."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .core import Result
from .sniff import Detected
from .util import ToolError, pil, tmp_dir

SAMPLE = ["ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz", "0123456789 .,;:!?&@#%()",
          "The quick brown fox jumps over the lazy dog"]


def _open(path: Path):
    from fontTools.ttLib import TTFont, TTLibError

    try:
        return TTFont(str(path), fontNumber=0, lazy=True)
    except (TTLibError, Exception) as e:
        raise ToolError("corrupt", f"cannot read font: {e}") from e


def font_meta(path: Path) -> dict[str, Any]:
    f = _open(path)
    try:
        out: dict[str, Any] = {}
        try:
            name = f["name"]
            for key, nid in (("family", 1), ("subfamily", 2), ("fullName", 4), ("version", 5), ("postscriptName", 6),
                             ("designer", 9), ("license", 13)):
                rec = name.getDebugName(nid)
                if rec:
                    out[key] = rec[:300]
        except Exception:
            pass
        try:
            out["glyphs"] = int(f["maxp"].numGlyphs)
            out["unitsPerEm"] = int(f["head"].unitsPerEm)
        except Exception:
            pass
        out["flavor"] = f.flavor or "sfnt"
        out["outlines"] = "CFF" if "CFF " in f or "CFF2" in f else "TrueType" if "glyf" in f else "other"
        out["variable"] = "fvar" in f
        try:
            out["codepoints"] = len(f.getBestCmap() or {})
        except Exception:
            pass
        return out
    finally:
        f.close()


def _as_sfnt(path: Path) -> Path:
    f = _open(path)
    try:
        if not f.flavor:
            return path
        f.flavor = None
        out = tmp_dir("font") / (path.stem + ".ttf")
        f.save(str(out))
        return out
    except ToolError:
        raise
    except Exception as e:
        raise ToolError("corrupt", f"cannot decode font: {e}") from e
    finally:
        f.close()


def sample_image(path: Path, width: int = 1200):
    from PIL import ImageDraw, ImageFont

    Image = pil()
    src = _as_sfnt(path)
    try:
        title_font = ImageFont.truetype(str(src), 56)
        body = ImageFont.truetype(str(src), 40)
    except Exception as e:
        raise ToolError("corrupt", f"cannot render font: {e}") from e
    meta = {}
    try:
        meta = font_meta(path)
    except ToolError:
        pass
    label = meta.get("fullName") or meta.get("family") or path.stem
    lines = [(label, title_font)] + [(s, body) for s in SAMPLE]
    h = 40 + sum(80 if f is title_font else 60 for _, f in lines)
    img = Image.new("RGB", (width, h), "white")
    d = ImageDraw.Draw(img)
    y = 20
    for text, f in lines:
        d.text((30, y), text, font=f, fill=(20, 20, 20))
        y += 80 if f is title_font else 60
    return img


def inspect_font(path: Path, det: Detected, res: Result) -> None:
    meta = font_meta(path)
    res.meta.update(meta)
    res.add("\n".join(f"{k}: {v}" for k, v in meta.items()))
    try:
        res.add_image(sample_image(path), "glyph sample", stem="glyph-sample")
    except ToolError as e:
        res.note(f"no sample render: {e.message}")
