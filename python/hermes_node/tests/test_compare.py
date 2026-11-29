"""compare.py: pixel readback, image comparison and side-by-side, on synthetic PNGs and the real reference jpg."""
import base64
import shutil
import subprocess
from pathlib import Path

import pytest

from hermes_node.tools.computer.compare import Unsupported, colour_name, compare_images, decode_png, encode_png, load, read_pixels, side_by_side

REF = Path(__file__).resolve().parents[3] / "docs/test-report-native/evidence/paint/reference-mountain.jpg"


def png(w, h, fn):
    return encode_png(w, h, b"".join(bytes(fn(x, y)) for y in range(h) for x in range(w)))


def scene(w, h, sky=(70, 130, 220)):
    return png(w, h, lambda x, y: sky if y < h // 2 else (30, 140, 50))


def test_roundtrip_and_points():
    img = scene(40, 20)
    assert decode_png(img)[:2] == (40, 20)
    r = read_pixels(img, points=[(5, 2), (5, 18)], region=(0, 0, 40, 8))
    assert r["points"][0]["hex"] == "#4682dc" and r["points"][1]["name"] == "green"
    assert r["region"]["hex"] == "#4682dc"


def test_scale_maps_window_to_pixels():
    img = scene(80, 40)  # window is 40x20 at 2x
    assert read_pixels(img, points=[(10, 15)], scale=2.0)["points"][0]["hex"] == "#1e8c32"


def test_accepts_path_and_base64(tmp_path):
    p = tmp_path / "a.png"
    p.write_bytes(scene(10, 10))
    assert load(str(p)).w == 10 and load(base64.b64encode(scene(10, 10)).decode()).h == 10
    with pytest.raises(Unsupported):
        load(str(tmp_path / "missing.png"))


def test_compare_identical_and_different_sizes():
    assert compare_images(scene(30, 20), scene(90, 60))["similarity"] > 97


def test_compare_names_the_wrong_region():
    r = compare_images(scene(60, 45, sky=(235, 235, 235)), scene(120, 90))
    assert r["similarity"] < 85
    assert r["worst"][0]["area"].startswith("top") and "blue" in r["worst"][0]["hint"]
    assert "top" in r["text"] and r["reference_colours"][0]["share"] > 0


def test_colour_names():
    assert colour_name((10, 10, 120)) == "dark blue" and colour_name((250, 250, 250)) == "white"


def test_side_by_side_is_a_picture(tmp_path):
    out = side_by_side(scene(60, 30), scene(30, 30), height=20, out_path=str(tmp_path / "s.png"))
    assert out["width"] == 20 + 8 + 40 and decode_png(Path(out["path"]).read_bytes())[:2] == (out["width"], 20)
    left = read_pixels(out["path"], points=[(2, 2)])["points"][0]["hex"]
    assert left == "#4682dc"


@pytest.mark.skipif(not shutil.which("sips") or not REF.exists(), reason="needs sips and the reference jpg")
def test_real_reference_jpg(tmp_path):
    ref = load(str(REF))
    assert ref.full_w > 100 and ref.w * ref.h <= 1_500_000
    sky = read_pixels(str(REF), points=[(ref.full_w // 2, 5)])["points"][0]
    assert sky["rgb"]
    assert compare_images(str(REF), str(REF))["similarity"] == 100.0
    blank = tmp_path / "blank.png"
    blank.write_bytes(png(200, 150, lambda x, y: (255, 255, 255)))
    r = compare_images(str(blank), str(REF))
    assert r["similarity"] < 90 and r["worst"]
    assert side_by_side(str(blank), str(REF), height=200)["width"] > 200
