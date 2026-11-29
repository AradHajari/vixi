"""vision_analyze grounding view, BEHIND A FLAG, DEFAULT OFF (Vixi p54; renumbered from p41 on lane/bench-cu, bench R3-1
and R4-2, docs/benchmarks/screenspot-pro/LOG.md on that lane).

Flag: env var ``VIXI_VISION_GROUNDING=1`` (also true/yes/on) in the gateway process. ``tools/vixi_vision_grounding.py``
``enabled()`` reads it ONCE when tools/vision_tools.py is imported (``_VIXI_GROUNDING``), so the schema and the
handlers always agree; change it with a restart. Nothing in infra/, the image's config defaults, compose or prod sets
it: users get upstream. The review (docs/benchmarks/UNSHIPPED-REVIEW.md on lane/unshipped-review, 1.3 and 1.5 item 3)
measured zero accuracy gain and an efficiency gain only on screenshots, so it stays opt-in (benchmarks only).

Flag OFF (default): every edit below is guarded by ``_VIXI_GROUNDING`` (``if _VIXI_GROUNDING ...:`` /
``... if _VIXI_GROUNDING else <upstream>``), so with it False the code is upstream's: the image is not re-rendered,
the region is not padded, the handler does not resolve paths or read ``sweep``, and VISION_ANALYZE_SCHEMA is
untouched (no description text, no ``sweep`` parameter). test_vision_grounding.py proves this by folding the flag to
False in the patched AST and comparing it with upstream's.

Flag ON (the lane's behaviour): upstream halves an image until it fits 1568 px / 256 KB (a 3840x2160 screen reaches
the model at 960x540) and returns a region crop at native size; the module renders a ~1.19 MP view with round
quarter-step factors, crops padded 10% and enlarged to ~1280 px (at most 8x), rulers below/right labelled in
ORIGINAL-screenshot pixels and one note with the exact view-to-original map, on both the native and the aux-model
path (fail-soft: no Pillow or an unreadable image keeps upstream's output). The handler calls ``begin()`` (relative
path -> session cwd, ``sweep`` -> crop, agent-made files labelled in their own pixels) and ``extend_schema()`` adds the
coordinate-frame note, GUIDANCE and the ``sweep`` parameter to the schema.
"""
from pathlib import Path

from install import edit, must_contain

VISION = "tools/vision_tools.py"

IMPORT_OLD = "    _validate_raster_image_decodable)\n\nlogger = logging.getLogger(__name__)\n"
IMPORT_NEW = ("    _validate_raster_image_decodable)\n"
              "from tools.vixi_vision_grounding import (  # Vixi p54 (flag VIXI_VISION_GROUNDING, default off)\n"
              "    begin as _vixi_begin, enabled as _vixi_grounding_enabled, extend_schema as _vixi_extend_schema,\n"
              "    options as _vixi_opts, pad_region as _vixi_pad_region, render as _vixi_render)\n"
              "_VIXI_GROUNDING = _vixi_grounding_enabled()  # Vixi p54: read once; False = upstream behaviour\n"
              "\nlogger = logging.getLogger(__name__)\n")

CROP_OLD = "                _crop_image_region, path, region, offset_out=crop_offset)\n"
CROP_NEW = ("                _crop_image_region, path, _vixi_pad_region(region) if _VIXI_GROUNDING else region,  # Vixi p54\n"
            "                offset_out=crop_offset)\n")

NATIVE_OLD = "        if len(image_data_url) > embed_target_bytes or _over_dims:\n"
NATIVE_NEW = ("        if _VIXI_GROUNDING and (_vixi_view := await _run_encode_on_cpu_executor(  # Vixi p54: grounding view\n"
              "                _vixi_render, prepared.path, prepared.crop_offset, embed_target_bytes, _vixi_opts())) is not None:\n"
              "            image_data_url = _vixi_view[0]\n"
              "        elif len(image_data_url) > embed_target_bytes or _over_dims:\n")
NATIVE_NOTE_OLD = "            scale_note=_build_scale_note(_scale_info or None, prepared.crop_offset or None))\n"
NATIVE_NOTE_NEW = ("            scale_note=(_vixi_view[1] if _VIXI_GROUNDING and _vixi_view is not None  # Vixi p54\n"
                   "                        else _build_scale_note(_scale_info or None, prepared.crop_offset or None)))\n")

AUX_OLD = ("        _scale_info: dict = {}\n"
           "        if len(image_data_url) > _MAX_BASE64_BYTES:\n")
AUX_NEW = ("        _scale_info: dict = {}\n"
           "        if _VIXI_GROUNDING and (_vixi_view := await _run_encode_on_cpu_executor(  # Vixi p54: aux model too\n"
           "                _vixi_render, prepared.path, prepared.crop_offset, _RESIZE_TARGET_BYTES, _vixi_opts())) is not None:\n"
           "            image_data_url = _vixi_view[0]\n"
           "            prompt = f\"{prompt}\\n\\n{_vixi_view[1]} Report every coordinate in the pixel frame stated there.\"\n"
           "        if len(image_data_url) > _MAX_BASE64_BYTES:\n")
AUX_NOTE_OLD = "        return analysis, _build_scale_note(_scale_info or None, prepared.crop_offset or None)\n"
AUX_NOTE_NEW = ("        return analysis, (_vixi_view[1] if _VIXI_GROUNDING and _vixi_view is not None  # Vixi p54\n"
                "                          else _build_scale_note(_scale_info or None, prepared.crop_offset or None))\n")

SCHEMA_OLD = ('        "required": ["image_url", "question"]\n'
              '    }\n'
              '}\n'
              '\n'
              '\n'
              'def _configured_aux_model(')
SCHEMA_NEW = ('        "required": ["image_url", "question"]\n'
              '    }\n'
              '}\n'
              'if _VIXI_GROUNDING:  # Vixi p54: frame note + GUIDANCE in the description, region padding note, sweep\n'
              '    _vixi_extend_schema(VISION_ANALYZE_SCHEMA)\n'
              '\n'
              '\n'
              'def _configured_aux_model(')

HANDLER_OLD = ('    image_url, question, region = args.get("image_url", ""), args.get("question", ""), args.get("region")\n'
               '    task_id = kw.get("task_id")\n')
HANDLER_NEW = ('    image_url, question, region = args.get("image_url", ""), args.get("question", ""), args.get("region")\n'
               '    task_id = kw.get("task_id")\n'
               '    if _VIXI_GROUNDING:  # Vixi p54: relative path -> session cwd, sweep -> crop, label of agent-made files\n'
               '        image_url, region, _vixi_err = _vixi_begin(image_url, region, args.get("sweep"), task_id)\n'
               '        if _vixi_err:\n'
               '            return tool_error(_vixi_err, success=False)\n')

EDITS = ((IMPORT_OLD, IMPORT_NEW), (CROP_OLD, CROP_NEW), (NATIVE_OLD, NATIVE_NEW), (NATIVE_NOTE_OLD, NATIVE_NOTE_NEW),
         (AUX_OLD, AUX_NEW), (AUX_NOTE_OLD, AUX_NOTE_NEW), (SCHEMA_OLD, SCHEMA_NEW), (HANDLER_OLD, HANDLER_NEW))


def apply(root: Path) -> list[Path]:
    return [edit(root / VISION, *EDITS)]


def verify(root: Path) -> None:
    must_contain(root / VISION, "_VIXI_GROUNDING = _vixi_grounding_enabled()",
                 "_vixi_pad_region(region) if _VIXI_GROUNDING else region",
                 "embed_target_bytes, _vixi_opts())) is not None:", "elif len(image_data_url) > embed_target_bytes",
                 "_RESIZE_TARGET_BYTES, _vixi_opts())) is not None:",
                 "scale_note=(_vixi_view[1] if _VIXI_GROUNDING and _vixi_view is not None",
                 "if _VIXI_GROUNDING:  # Vixi p54: frame note", "    _vixi_extend_schema(VISION_ANALYZE_SCHEMA)\n",
                 '_vixi_begin(image_url, region, args.get("sweep"), task_id)')
    assert (root / "tools/vixi_vision_grounding.py").exists(), "p54 needs MODULES vixi_vision_grounding.py"
