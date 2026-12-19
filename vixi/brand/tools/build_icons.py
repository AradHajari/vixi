#!/usr/bin/env python3
"""Render every Vixi app icon from the brand mark (vixi/brand/logo/vixi-mark-*.svg geometry).

Writes Vixi art over upstream's icon files under the same names, so upstream's packaging config
(electron-builder, MSIX staging, Icon Composer, DMG) is used unchanged. Every file it writes is listed
in vixi/UPSTREAM-EDITS.md under "Replaced assets".

Run from the repo root with upstream's environment (resvg-py + Pillow):
    scripts/run-in-hermes-env python vixi/brand/tools/build_icons.py          # write
    scripts/run-in-hermes-env python vixi/brand/tools/build_icons.py --check  # verify sizes only
    ... build_icons.py --out DIR   # write the same tree under DIR (packaging staging)

Upstream's scripts/generate_icons.py calls write_icons() after its own pass, so every build path
(bundle staging, `--out`, developer builds) ends with Vixi art: see vixi/UPSTREAM-EDITS.md.

Brand rules (vixi/brand/source/BRAND.md): the app icon is the white-squares/red-star mark on the black
(#0B0B10) rounded square, at ~40% of the tile. The star is always #EF4036. Unplated (transparent)
glyphs use dark squares on light surfaces and white squares on dark ones.
"""
from __future__ import annotations

import io
import json
import struct
import sys
from pathlib import Path

import resvg_py
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[3]
DESKTOP = ROOT / "apps" / "desktop"
TOKENS = json.loads((ROOT / "vixi" / "brand" / "tokens.json").read_text())
INK = TOKENS["color"]["logoInk"]
STAR = TOKENS["color"]["logoStar"]
DARK_TILE = "#1C1C22"  # in-app badge on dark canvases, where the ink tile would vanish
MIST = TOKENS["color"]["light"]["mist"]

SQUARES = (
    "M30 0H94A30 30 0 0 1 124 30V94A30 30 0 0 1 94 124H30A30 30 0 0 1 0 94V30A30 30 0 0 1 30 0Z"
    "M322 0H386A30 30 0 0 1 416 30V94A30 30 0 0 1 386 124H322A30 30 0 0 1 292 94V30A30 30 0 0 1 322 0Z"
    "M30 292H94A30 30 0 0 1 124 322V386A30 30 0 0 1 94 416H30A30 30 0 0 1 0 386V322A30 30 0 0 1 30 292Z"
    "M322 292H386A30 30 0 0 1 416 322V386A30 30 0 0 1 386 416H322A30 30 0 0 1 292 386V322A30 30 0 0 1 322 292Z"
)
STAR_PATH = (
    "M145 21L197.58 177.06A11 11 0 0 0 218.42 177.06L271 21L271 94A51 51 0 0 0 322 145L395 145"
    "L238.94 197.58A11 11 0 0 0 238.94 218.42L395 271L322 271A51 51 0 0 0 271 322L271 395"
    "L218.42 238.94A11 11 0 0 0 197.58 238.94L145 395L145 322A51 51 0 0 0 94 271L21 271"
    "L177.06 218.42A11 11 0 0 0 177.06 197.58L21 145L94 145A51 51 0 0 0 145 94L145 21Z"
)


def mark(squares: str, star: str = STAR) -> str:
    return f'<path fill="{squares}" d="{SQUARES}"/><path fill="{star}" d="{STAR_PATH}"/>'


def svg_tile(size: int, *, tile: str | None, squares: str, star: str = STAR, mark_ratio: float = 0.40,
             tile_ratio: float = 1.0, radius_ratio: float = 0.225) -> str:
    """A square canvas; optional rounded tile (tile_ratio of the canvas, centred); mark centred."""
    body = []
    if tile:
        t = size * tile_ratio
        off = (size - t) / 2
        body.append(f'<rect x="{off}" y="{off}" width="{t}" height="{t}" rx="{t * radius_ratio}" fill="{tile}"/>')
        m = t * mark_ratio
    else:
        m = size * mark_ratio
    scale = m / 416
    off_m = (size - m) / 2
    body.append(f'<g transform="translate({off_m} {off_m}) scale({scale})">{mark(squares, star)}</g>')
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}">{"".join(body)}</svg>'


def render(svg: str, width: int, height: int | None = None) -> Image.Image:
    png = resvg_py.svg_to_bytes(svg_string=svg, width=width, height=height or width)
    return Image.open(io.BytesIO(bytes(png))).convert("RGBA")


def app_icon(px: int) -> Image.Image:
    """The brand app icon: full-bleed ink squircle (Windows/Linux, web)."""
    return render(svg_tile(1024, tile=INK, squares="#FFFFFF"), px)


def mac_icon(px: int) -> Image.Image:
    """macOS <= 15 icns art: the squircle on Apple's 824/1024 grid with the HIG margin."""
    return render(svg_tile(1024, tile=INK, squares="#FFFFFF", tile_ratio=824 / 1024, radius_ratio=185.4 / 824), px)


def glyph(px: int, squares: str, ratio: float = 0.78) -> Image.Image:
    return render(svg_tile(1024, tile=None, squares=squares, mark_ratio=ratio), px)


def save_png(img: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, format="PNG", optimize=True)


# Frame sets upstream's `generate_icons.py --check` expects.
DESKTOP_ICO = (16, 24, 32, 48, 64, 128, 256)
FAVICON_ICO = (16, 32, 48)


def save_ico(make, path: Path, sizes: tuple[int, ...] = DESKTOP_ICO) -> None:
    images = [make(s) for s in sizes]
    images[-1].save(path, format="ICO", sizes=[(s, s) for s in sizes], append_images=images[:-1])


def save_icns(make, path: Path) -> None:
    # PNG-payload icns (ic07..ic14, macOS 10.7+): type code -> pixel size.
    entries = [(b"ic07", 128), (b"ic08", 256), (b"ic09", 512), (b"ic10", 1024),
               (b"ic11", 32), (b"ic12", 64), (b"ic13", 256), (b"ic14", 512)]
    chunks = []
    for code, px in entries:
        buf = io.BytesIO()
        make(px).save(buf, format="PNG", optimize=True)
        data = buf.getvalue()
        chunks.append(code + struct.pack(">I", len(data) + 8) + data)
    body = b"".join(chunks)
    path.write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)


def appx_targets() -> list[tuple[Path, Image.Image]]:
    """MSIX tiles, one per upstream tile file (sizes and variants read from upstream's names)."""
    out: list[tuple[Path, Image.Image]] = []
    appx = DESKTOP / "assets" / "appx"
    for src in sorted(appx.glob("*.png")):
        w, h = Image.open(src).size
        name = src.name
        if "lightunplated" in name:
            img = glyph(w, INK)
        elif "unplated" in name:
            img = glyph(w, "#FFFFFF")
        elif name.startswith("Wide310x150"):
            canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
            icon = app_icon(int(h * 0.6))
            canvas.alpha_composite(icon, ((w - icon.width) // 2, (h - icon.height) // 2))
            img = canvas
        else:
            # Plated tiles and the store logo: the app icon with Windows' tile padding.
            img = render(svg_tile(1024, tile=INK, squares="#FFFFFF", tile_ratio=0.82), w, h)
        out.append((src, img))
    return out


def dmg_background() -> list[Image.Image]:
    """660x400 window at 1x and 2x (the tiff carries both). Mist ground, quiet arrow, wordmark."""
    frames = []
    for scale in (1, 2):
        w, h = 660 * scale, 400 * scale
        img = Image.new("RGBA", (w, h), MIST)
        draw = ImageDraw.Draw(img)
        # Arrow between the app (253, 238) and Applications (512, 235) icon centres.
        y = 236 * scale
        x0, x1 = (253 + 70) * scale, (512 - 70) * scale
        draw.line([(x0, y), (x1, y)], fill="#B9B9C3", width=3 * scale)
        draw.polygon([(x1 + 10 * scale, y), (x1 - 6 * scale, y - 9 * scale), (x1 - 6 * scale, y + 9 * scale)], fill="#B9B9C3")
        wordmark = (ROOT / "vixi" / "brand" / "logo" / "vixi-wordmark-color.svg").read_text()
        wm = _render_wordmark(wordmark, 28 * scale)
        img.alpha_composite(wm, ((w - wm.width) // 2, 64 * scale))
        frames.append(img.convert("RGB"))
    return frames


def _render_wordmark(svg: str, height: int) -> Image.Image:
    import re
    vb = re.search(r'viewBox="([\d.\s-]+)"', svg)
    _, _, vw, vh = (float(v) for v in vb.group(1).split())
    return render(svg, int(height * vw / vh), height)


def icon_composer_layers() -> list[tuple[Path, Image.Image]]:
    """macOS 26 Icon Composer layers: canvas-filling art the system masks into its squircle."""
    base = DESKTOP / "assets" / "icon.icon" / "Assets"
    light = glyph(1024, "#FFFFFF", ratio=0.40)
    # Clear/Tinted appearances recolour the mono layer from its alpha: one white glyph, star included.
    mono = glyph(1024, "#FFFFFF", ratio=0.40)
    white = Image.new("L", mono.size, 255)
    mono = Image.merge("RGBA", (white, white, white, mono.getchannel("A")))
    return [(base / "art-light.png", light), (base / "art-dark.png", light), (base / "mono.png", mono)]


def png_targets() -> list[tuple[Path, Image.Image]]:
    """Every PNG target as (source-tree path, image)."""
    targets: list[tuple[Path, Image.Image]] = []
    targets.append((DESKTOP / "assets" / "icon.png", app_icon(1024)))
    targets.append((DESKTOP / "assets" / "icon-dark.png", app_icon(1024)))
    targets.append((DESKTOP / "assets" / "icon-mac.png", mac_icon(1024)))
    targets.append((DESKTOP / "public" / "apple-touch-icon.png", app_icon(1024)))
    targets.append((DESKTOP / "public" / "hermes.png", app_icon(1254)))
    # The in-app brand badge (components/brand-mark.tsx reads these names).
    targets.append((DESKTOP / "public" / "nous-girl.png", app_icon(256)))
    targets.append((DESKTOP / "public" / "nous-girl-dark.png",
                    render(svg_tile(1024, tile=DARK_TILE, squares="#FFFFFF"), 256)))
    targets += appx_targets()
    targets += icon_composer_layers()
    return targets


def write_icons(out: Path = ROOT) -> int:
    """Write every Vixi icon under `out` (the repo root, or a staging root that mirrors it)."""
    out = out.resolve()

    def dest(path: Path) -> Path:
        target = out / path.relative_to(ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        return target

    targets = png_targets()
    for path, img in targets:
        save_png(img, dest(path))
    for name in ("icon.ico", "icon-dark.ico"):
        save_ico(app_icon, dest(DESKTOP / "assets" / name))
    for name in ("icon.icns", "icon-dark.icns"):
        save_icns(mac_icon, dest(DESKTOP / "assets" / name))
    save_icns(mac_icon, dest(DESKTOP / "packaging" / "dmg-volume.icns"))
    # The legacy web dashboard's favicon (web/index.html).
    save_ico(app_icon, dest(ROOT / "web" / "public" / "favicon.ico"), FAVICON_ICO)

    composer = DESKTOP / "assets" / "icon.icon" / "icon.json"
    spec = json.loads(composer.read_text())
    ink = tuple(int(INK[i:i + 2], 16) / 255 for i in (1, 3, 5))
    solid = "srgb:" + ",".join(f"{c:.5f}" for c in (*ink, 1.0))
    for spec_fill in spec["fill-specializations"]:
        spec_fill["value"]["solid"] = solid
    dest(composer).write_text(json.dumps(spec, indent=2) + "\n")

    frames = dmg_background()
    frames[0].save(dest(DESKTOP / "packaging" / "nous-dmg-2b.tiff"), format="TIFF", compression="tiff_lzw",
                   save_all=True, append_images=frames[1:], dpi=(72, 72))

    print(f"[vixi] wrote {len(targets) + 7} icon files under {out}")
    return 0


def check_icons() -> int:
    bad = [p for p, img in png_targets() if not p.exists() or Image.open(p).size != img.size]
    for p in bad:
        print(f"size mismatch or missing: {p.relative_to(ROOT)}")
    return 1 if bad else 0


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Render Vixi's app icons over upstream's icon files.")
    parser.add_argument("--check", action="store_true", help="verify the committed files' sizes only")
    parser.add_argument("--out", type=Path, default=ROOT, help="output root mirroring the repo (default: repo)")
    args = parser.parse_args()
    sys.exit(check_icons() if args.check else write_icons(args.out))
