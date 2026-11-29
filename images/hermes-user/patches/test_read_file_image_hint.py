"""p53: the read_file binary-image hint names file_inspect and vision_analyze (patch text + the upstream file when present).

    python -m pytest images/hermes-user/patches/test_read_file_image_hint.py
"""
from __future__ import annotations

import ast
import os
import shutil
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import p53_read_file_image_hint as p53  # noqa: E402


def test_new_hint_is_a_valid_string_continuation():
    src = "x = (\n" + p53.BINARY_NEW.replace("  # Vixi p53", "") + "\n"
    text = ast.literal_eval(ast.parse(src).body[0].value)
    assert "file_inspect" in text and "vision_analyze" in text and "terminal" in text


def test_applies_to_the_upstream_tree(tmp_path):
    up = os.environ.get("HERMES_AGENT_REPO")
    if not up or not (Path(up) / p53.FILES).exists():
        pytest.skip("no upstream tree (HERMES_AGENT_REPO)")
    dst = tmp_path / p53.FILES
    dst.parent.mkdir(parents=True)
    shutil.copy(Path(up) / p53.FILES, dst)
    p53.apply(tmp_path)
    p53.verify(tmp_path)
    out = dst.read_text()
    assert p53.BINARY_OLD not in out
    compile(out, str(dst), "exec")
