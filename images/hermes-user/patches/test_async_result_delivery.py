"""p37: a background helper's result reaches a busy chat at the turn's next safe point, exactly once.

    HERMES_AGENT_REPO=<pinned hermes-agent tree> <python with its core deps> -m pytest images/hermes-user/patches/test_async_result_delivery.py

The cases (``cases_async_result_delivery.py``) patch upstream modules into sys.modules from a shadow tree, like the other
patch tests do at import; they run in their own interpreter so the two never meet in one process (pytest-xdist workers
collect every file).
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")


def test_p37_cases():
    if not (REPO / "hermes_state.py").is_file():
        pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)")
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-p", "no:xdist",
                        str(HERE / "cases_async_result_delivery.py")], capture_output=True, text=True, timeout=600)
    print(r.stdout[-3000:])
    assert r.returncode == 0, r.stdout[-8000:] + r.stderr[-3000:]
    assert " passed" in r.stdout and " failed" not in r.stdout
