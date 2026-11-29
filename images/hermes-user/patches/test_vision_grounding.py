"""p54 grounding view (renumbered from p41 on lane/bench-cu), behind VIXI_VISION_GROUNDING, default OFF.

Flag ON: budget scale, crop pad/enlarge, ORIGINAL-pixel rulers and note, sweep, schema additions (rendering tests need
Pillow and skip without it). Flag OFF: the patched tools/vision_tools.py folds back to upstream's AST exactly and the
schema is upstream's (needs the pinned hermes-agent tree: HERMES_AGENT_REPO, skipped without).
"""
import ast
import base64
import copy
import os
import io
import shutil
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import vixi_vision_grounding as g  # noqa: E402

try:
    from PIL import Image
except ImportError:  # the hermes_cloud venv has no Pillow; the image has python3-pil
    Image = None
needs_pil = pytest.mark.skipif(Image is None, reason="needs Pillow")

REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
UPSTREAM = REPO / "tools/vision_tools.py"
needs_repo = pytest.mark.skipif(not UPSTREAM.is_file() or "Vixi p54" in UPSTREAM.read_text(), reason="pristine hermes-agent tree not available (HERMES_AGENT_REPO; an installed image tree is already patched)")


def _png(tmp_path, w, h):
    p = tmp_path / f"s_{w}x{h}.png"
    Image.new("RGB", (w, h), (20, 90, 160)).save(p)
    return p


def _decode(url):
    assert url.startswith("data:image/jpeg;base64,")
    return Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1])))


def test_scale_is_a_float_pixel_budget_not_halving():
    s = g.view_scale(3840, 2160, False, (46, 28))
    assert 1 / s == 2.75 and round(3840 * s) == 1396                     # upstream: 960x540 (1/4)
    assert 1 / g.view_scale(2160, 1440, False, (46, 28)) == 1.75          # upstream: 1080x720 (1/2)
    assert g.view_scale(1280, 720, False) == 1.0                          # never enlarges a whole screen
    for w, h in ((5120, 1440), (3840, 1080), (3456, 2234), (1920, 1080)):
        s = g.view_scale(w, h, False, (46, 28))
        assert (1 / s * 4) == round(1 / s * 4)                            # a round factor (multiple of 1/4)
        assert round(w * s) + 46 <= g.MAX_LONG_EDGE and (round(w * s) + 46) * (round(h * s) + 28) <= g.PIXEL_BUDGET


def test_small_crops_are_enlarged_capped_at_8x():
    assert g.view_scale(36, 96, True) == 8.0
    assert g.view_scale(600, 400, True) == 2.0                            # whole/half factors only
    assert g.view_scale(400, 200, True) == 3.0
    assert g.view_scale(1200, 800, True) <= 1.0


def test_pad_region_grows_10_percent_and_leaves_bad_input_alone():
    assert g.pad_region([100, 200, 200, 300]) == [90, 190, 210, 310]
    assert g.pad_region([5, 5, 10, 10]) == [3, 3, 12, 12]                  # at least 2 px
    for bad in (None, [1, 2, 3], [10, 10, 5, 20], ["a", 1, 2, 3], [True, 1, 2, 3]):
        assert g.pad_region(bad) == bad


def test_ruler_steps_are_round_and_readable():
    for s in (0.25, 0.37, 0.56, 1.0, 2.1, 8.0):
        step, minor = g.ruler_steps(s)
        assert step * s >= g.MIN_LABEL_GAP and step % minor == 0 and minor * s >= g.MIN_TICK_GAP


@needs_pil
def test_render_full_screen_fits_budget_and_states_original_frame(tmp_path):
    url, note = g.render(_png(tmp_path, 3840, 2160), {}, 256 * 1024)
    im = _decode(url)
    assert im.width * im.height <= g.PIXEL_BUDGET and max(im.size) <= g.MAX_LONG_EDGE and im.width > 1300
    assert len(url) <= 256 * 1024
    assert "ORIGINAL screenshot pixels" in note and "x 0-3840, y 0-2160" in note and "crop origin" not in note
    assert "ORIGINAL x = view_x * 2.75, ORIGINAL y = view_y * 2.75" in note
    assert im.getpixel((2, 2))[2] > 120 and im.getpixel((1390, 780))[2] > 120   # content at the view's origin, uncovered


@needs_pil
def test_render_crop_is_enlarged_and_labelled_in_original_pixels(tmp_path):
    url, note = g.render(_png(tmp_path, 36, 96), {"x": 1000, "y": 500, "width": 36, "height": 96}, 256 * 1024)
    im = _decode(url)
    assert im.height > 700                                                 # 96 px -> ~768 px
    assert "crop origin already added" in note and "x 1000-1036, y 500-596" in note
    assert "ORIGINAL x = 1000 + view_x / 8, ORIGINAL y = 500 + view_y / 8" in note


@needs_pil
def test_render_is_fail_soft(tmp_path):
    bad = tmp_path / "x.png"
    bad.write_bytes(b"not an image")
    assert g.render(bad, {}, 256 * 1024) is None


# ---- R4-2: relative paths, agent-made files, sweep strips/tiles, guidance ----

@needs_pil
def test_relative_path_resolves_against_terminal_cwd(tmp_path, monkeypatch):
    ws = tmp_path / "ws"
    ws.mkdir()
    Image.new("RGB", (8, 8)).save(ws / "screen.png")
    monkeypatch.setenv("TERMINAL_CWD", str(ws))
    monkeypatch.chdir(tmp_path)                                            # the gateway's cwd: file is not here
    assert g.resolve_image_url("screen.png") == str(ws / "screen.png")
    assert g.resolve_image_url("./screen.png") == str(ws / "screen.png")
    assert g.resolve_image_url("file://screen.png") == str(ws / "screen.png")
    for keep in ("missing.png", "/abs/x.png", "https://e.x/a.png", "data:image/png;base64,AA", "", None):
        assert g.resolve_image_url(keep) == keep                           # upstream reports its own error


@needs_pil
def test_begin_resolves_and_marks_scratch_files_derived(tmp_path, monkeypatch):
    ws = tmp_path / "ws"
    scratch = tmp_path / "home" / "cache" / "scratch"
    ws.mkdir()
    scratch.mkdir(parents=True)
    Image.new("RGB", (3840, 2160)).save(ws / "screen.png")
    Image.new("RGB", (1000, 120)).save(scratch / "top.png")
    monkeypatch.setenv("TERMINAL_CWD", str(ws))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    url, region, err = g.begin("screen.png", None, None, "t-scratch")
    assert err is None and url == str(ws / "screen.png") and region is None
    assert g.options() == {"file_size": (3840, 2160), "derived": False}
    url, _, err = g.begin(str(scratch / "top.png"), None, None, "t-scratch")
    assert err is None and g.options()["derived"] is True


@needs_pil
def test_file_written_after_a_larger_image_was_seen_is_derived(tmp_path):
    big, crop, other = tmp_path / "screen.png", tmp_path / "crop.png", tmp_path / "icon.png"
    Image.new("RGB", (3840, 2160)).save(big)
    Image.new("RGB", (64, 64)).save(other)
    os.utime(other, (1000, 1000))                                          # existed before the task looked
    assert g.is_derived(str(big), (3840, 2160), "t-mtime", now=2000) is False
    Image.new("RGB", (400, 100)).save(crop)
    os.utime(crop, (3000, 3000))                                           # written after screen.png was seen
    assert g.is_derived(str(crop), (400, 100), "t-mtime", now=3001) is True
    assert g.is_derived(str(other), (64, 64), "t-mtime", now=3002) is False
    assert g.is_derived(str(crop), (400, 100), "t-other-task", now=3003) is False


@needs_pil
def test_derived_note_never_says_original(tmp_path):
    p = _png(tmp_path, 1000, 120)
    url, note = g.render(p, {}, 256 * 1024, {"derived": True, "file_size": (1000, 120)})
    assert "pixels of THIS file (1000x120)" in note and "ORIGINAL" not in note
    url, note = g.render(p, {"x": 100, "y": 10, "width": 200, "height": 50}, 256 * 1024,
                         {"derived": True, "file_size": (1000, 120)})
    assert "ORIGINAL" not in note and "file x = 100 + view_x" in note


def test_sweep_regions_and_grid():
    assert g.sweep_region("top", 3840, 2160) == [0, 0, 3840, 173]
    assert g.sweep_region("bottom", 3840, 2160) == [0, 1901, 3840, 2160]
    assert g.sweep_region("left", 3840, 2160) == [0, 0, 230, 2160]
    assert g.sweep_region("right", 3840, 2160) == [3610, 0, 3840, 2160]
    assert g.grid_shape(3840, 2160) == (3, 3) and g.grid_shape(5120, 2880) == (4, 4) and g.grid_shape(2560, 1440) == (2, 2)
    assert g.sweep_region("r1c1", 3840, 2160) == [0, 0, 1280, 720]
    assert g.sweep_region("R3C3", 3840, 2160) == [2560, 1440, 3840, 2160]
    for bad in ("r0c1", "r4c1", "middle", ""):
        assert g.sweep_region(bad, 3840, 2160) is None


@needs_pil
def test_overview_of_large_screen_lists_strips_small_screen_does_not(tmp_path):
    _, note = g.render(_png(tmp_path, 3840, 2160), {}, 256 * 1024)
    assert "sweep=" in note and "'bottom' (y 1901-2160)" in note and "'r1c1'..'r3c3'" in note
    _, note = g.render(_png(tmp_path, 1920, 1080), {}, 256 * 1024)
    assert "sweep" not in note
    _, note = g.render(_png(tmp_path, 400, 100), {"x": 0, "y": 0, "width": 400, "height": 100}, 256 * 1024)
    assert "sweep" not in note                                             # crops never carry the hint


@needs_pil
def test_sweep_strip_is_segmented_at_full_size_with_rulers(tmp_path):
    full = Image.new("RGB", (3840, 2160), (20, 90, 160))
    for which, box in (("bottom", [0, 1901, 3840, 2160]), ("top", [0, 0, 3840, 173]), ("left", [0, 0, 230, 2160])):
        p = tmp_path / f"{which}.png"
        full.crop(tuple(box)).save(p)
        tok = g._OPTS.set({"sweep": which})
        try:
            assert g.pad_region(box) == box                                # sweep crops are exact
        finally:
            g._OPTS.reset(tok)
        url, note = g.render(p, {"x": box[0], "y": box[1], "width": box[2] - box[0], "height": box[3] - box[1]},
                             256 * 1024, {"sweep": which})
        im = _decode(url)
        assert im.width * im.height <= g.PIXEL_BUDGET and max(im.size) <= g.MAX_LONG_EDGE
        segs, sc = g._segments(which, box[0], box[1], box[2] - box[0], box[3] - box[1], (46, 28))
        assert sc >= 1.0 and len(segs) >= 2                                # >= 2.75x the 4K overview
        assert segs[0][:2] == (box[0], box[1]) and segs[-1][2:] == (box[2], box[3])
        assert f"Sweep '{which}'" in note and "ORIGINAL screenshot pixels" in note and "segments" in note


@needs_pil
def test_begin_turns_sweep_into_a_region_and_rejects_bad_names(tmp_path):
    p = tmp_path / "screen.png"
    Image.new("RGB", (3840, 2160)).save(p)
    url, region, err = g.begin(str(p), None, "bottom", "t-sweep")
    assert err is None and region == [0, 1901, 3840, 2160] and g.options()["sweep"] == "bottom"
    _, region, err = g.begin(str(p), None, "r2c2", "t-sweep")
    assert err is None and region == [1280, 720, 2560, 1440]
    _, _, err = g.begin(str(p), None, "middle", "t-sweep")
    assert err and "'r1c1'..'r3c3'" in err
    _, _, err = g.begin("https://example.com/a.png", None, "top", "t-sweep")
    assert err and "local image" in err


def test_guidance_names_the_actionable_control_rules():
    for phrase in ("performs the action", "not its text label", "already open, act inside it",
                   "inspect every toolbar strip", "new view covers the old point"):
        assert phrase in g.GUIDANCE


# ---- p54 flag: VIXI_VISION_GROUNDING, default OFF ----

FLAG = "_VIXI_GROUNDING"


def test_flag_defaults_off_and_needs_an_explicit_yes(monkeypatch):
    monkeypatch.delenv("VIXI_VISION_GROUNDING", raising=False)
    assert g.enabled() is False                                            # default: upstream behaviour
    for off in ("", "0", "false", "no", "off", "2", "enabled"):
        assert g.enabled({"VIXI_VISION_GROUNDING": off}) is False
    for on in ("1", "true", "TRUE", " yes ", "on"):
        assert g.enabled({"VIXI_VISION_GROUNDING": on}) is True
    monkeypatch.setenv("VIXI_VISION_GROUNDING", "1")
    assert g.enabled() is True


def _schema():
    return {"name": "vision_analyze", "description": "Load an image ... you see.",
            "parameters": {"type": "object", "properties": {
                "image_url": {"type": "string", "description": "u"}, "question": {"type": "string", "description": "q"},
                "region": {"type": "array", "description": "re-call with a region to zoom into small text or fine detail."}},
                "required": ["image_url", "question"]}}


def test_extend_schema_on_matches_the_lane_text_and_is_idempotent():
    s = g.extend_schema(_schema())
    assert s["description"].startswith("Load an image ... you see. The image comes back with edge rulers labelled in "
                                       "ORIGINAL-image pixels") and s["description"].endswith(g.GUIDANCE)
    assert s["parameters"]["properties"]["region"]["description"].endswith(
        "fine detail. The crop is padded 10% and small crops are enlarged.")
    assert list(s["parameters"]["properties"]) == ["image_url", "question", "region", "sweep"]
    assert s["parameters"]["required"] == ["image_url", "question"]        # sweep stays optional
    assert g.extend_schema(copy.deepcopy(s)) == s


def _patched(tmp_path) -> Path:
    import p54_vision_grounding as p54
    (tmp_path / "tools").mkdir()
    shutil.copy(UPSTREAM, tmp_path / p54.VISION)
    shutil.copy(HERE / "vixi_vision_grounding.py", tmp_path / "tools/vixi_vision_grounding.py")
    p54.apply(tmp_path)
    p54.verify(tmp_path)
    once = (tmp_path / p54.VISION).read_text()
    p54.apply(tmp_path)                                                    # re-run is a no-op
    assert (tmp_path / p54.VISION).read_text() == once
    return tmp_path / p54.VISION


class _FoldFlag(ast.NodeTransformer):
    """Evaluate the p54 flag as ``value``: ``if FLAG [and ...]`` / ``x if FLAG [and ...] else y`` keep one branch;
    p54's import and the flag assignment go away. With value=False the result must be upstream's code."""

    def __init__(self, value: bool):
        self.value = value

    def _test(self, node):
        if isinstance(node, ast.Name) and node.id == FLAG:
            return self.value
        if (isinstance(node, ast.BoolOp) and isinstance(node.op, ast.And) and isinstance(node.values[0], ast.Name)
                and node.values[0].id == FLAG):
            return False if not self.value else None
        return None

    def visit_If(self, node):
        self.generic_visit(node)
        t = self._test(node.test)
        if t is None:
            return node
        return (node.body if t else node.orelse) or None

    def visit_IfExp(self, node):
        self.generic_visit(node)
        t = self._test(node.test)
        return node if t is None else (node.body if t else node.orelse)

    def visit_ImportFrom(self, node):
        return None if node.module == "tools.vixi_vision_grounding" else node

    def visit_Assign(self, node):
        if any(isinstance(t, ast.Name) and t.id == FLAG for t in node.targets):
            return None
        return self.generic_visit(node)


@needs_repo
def test_flag_off_patched_vision_tools_is_upstream_code(tmp_path):
    patched = _patched(tmp_path).read_text()
    folded = ast.fix_missing_locations(_FoldFlag(False).visit(ast.parse(patched)))
    upstream = ast.parse(UPSTREAM.read_text())
    assert ast.dump(folded) == ast.dump(upstream)                          # no render, no pad, no begin, no schema edit


def _schema_of(source: str, flag: bool) -> dict:
    """Exec only VISION_ANALYZE_SCHEMA and p54's guarded statement after it (no upstream deps needed)."""
    tree = ast.parse(source)
    body = tree.body
    i = next(k for k, n in enumerate(body) if isinstance(n, ast.Assign)
             and getattr(n.targets[0], "id", None) == "VISION_ANALYZE_SCHEMA")
    keep = [body[i]] + ([body[i + 1]] if isinstance(body[i + 1], ast.If) else [])
    ns = {FLAG: flag, "_vixi_extend_schema": g.extend_schema}
    exec(compile(ast.Module(body=keep, type_ignores=[]), "<schema>", "exec"), ns)
    return ns["VISION_ANALYZE_SCHEMA"]


@needs_repo
def test_flag_off_schema_is_upstream_and_flag_on_adds_guidance_and_sweep(tmp_path):
    patched = _patched(tmp_path).read_text()
    upstream = _schema_of(UPSTREAM.read_text(), False)
    assert "sweep" not in upstream["parameters"]["properties"]
    off = _schema_of(patched, False)
    assert off == upstream                                                 # byte-identical: no text, no parameter
    on = _schema_of(patched, True)
    assert on["description"] == upstream["description"] + g.DESCRIPTION_NOTE + g.GUIDANCE
    assert on["parameters"]["properties"]["sweep"] == g.SWEEP_PARAM
    assert on["parameters"]["properties"]["region"]["description"].endswith(g.REGION_NOTE)


@needs_repo
def test_flag_on_folds_to_the_lane_behaviour(tmp_path):
    folded = ast.unparse(_FoldFlag(True).visit(ast.parse(_patched(tmp_path).read_text())))
    for needle in ("_vixi_pad_region(region), offset_out=crop_offset", "_vixi_extend_schema(VISION_ANALYZE_SCHEMA)",
                   "_vixi_begin(image_url, region, args.get('sweep'), task_id)",
                   "embed_target_bytes, _vixi_opts())", "_RESIZE_TARGET_BYTES, _vixi_opts())"):
        assert needle in folded, needle
