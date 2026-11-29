"""p36: the recovery note upstream wraps around the first message after a restart does not tell Vixi's resume turn to
skip the work it resumes; a real message of the person keeps upstream's wording.

    python -m pytest images/hermes-user/patches/test_resume_note.py   (needs ~/dev/hermes-agent-prs, or HERMES_AGENT_REPO)
"""
from __future__ import annotations

import ast
import importlib.util
import os
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Optional

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
if not (REPO / "gateway/run.py").is_file():
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)

RESUME_PY = HERE.parents[2] / "python/hermes_cloud/hermes_cloud/resume.py"


def _resume_prompt() -> str:
    """``hermes_cloud.resume.RESUME_PROMPT`` as the sidecar sends it (read from the source: no sidecar deps here)."""
    for node in ast.parse(RESUME_PY.read_text(encoding="utf-8")).body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "RESUME_PROMPT":
            return ast.literal_eval(node.value)
    raise AssertionError("RESUME_PROMPT not found")


def _note_fn(patched: bool):
    work = Path(tempfile.mkdtemp(prefix="vixi-p36-"))
    (work / "gateway").mkdir()
    shutil.copy(REPO / "gateway/run.py", work / "gateway/run.py")
    if patched:
        spec = importlib.util.spec_from_file_location("p36_resume_note", HERE / "p36_resume_note.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        mod.apply(work)
        mod.verify(work)
    src = (work / "gateway/run.py").read_text(encoding="utf-8")
    fn = next(n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name == "build_resume_recovery_note")
    ns: dict = {"Optional": Optional}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), "run.py", "exec"), ns)
    return ns["build_resume_recovery_note"]


PATCHED = not os.environ.get("NOTE_UNPATCHED")


def test_the_resume_turn_is_told_to_continue_not_to_skip_unfinished_work():
    prompt = _resume_prompt() + "\n\nYour last recorded step was wake_me({\"after_s\": 3600}); its result is above."
    note = _note_fn(PATCHED)("shutdown_timeout", prompt, interactive=False)
    assert note.endswith(prompt)                                        # the prompt itself is untouched
    head = note[: -len(prompt)]
    assert "skip any unfinished work" not in head and "NEW message" not in head
    assert "CONTINUE the interrupted task" in head and "first step that has no recorded result" in head
    assert "has already run" in head                                    # upstream's restart-command guard stays


def test_a_real_message_of_the_person_keeps_upstreams_wording():
    patched, plain = _note_fn(True), _note_fn(False)
    for reason in ("restart_timeout", "shutdown_timeout", None):
        for interactive in (True, False):
            for msg in ("what is 2+2?", ""):
                assert patched(reason, msg, interactive=interactive) == plain(reason, msg, interactive=interactive)
