"""On-device text recognition of a window picture, done by the Swift helper ("Vixi AI Computer Use": `<helper> --ocr <file>`, macOS
Vision). Nothing is installed for it and the Python venv needs no pyobjc. Where the helper is not there (Linux, an older helper) `recognize`
answers None and the caller hands the enlarged picture to the model instead."""

from __future__ import annotations

import base64
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HELPER_GLOB = ("Vixi AI Computer Use.app/Contents/MacOS/VixiHelper",)


def helper_binary() -> Path | None:
    cands = [Path(os.environ["HERMES_NODE_VIXI_HELPER"])] if os.environ.get("HERMES_NODE_VIXI_HELPER") else []
    for base in (Path.home() / "Applications", Path("/Applications")):
        cands += [base / g for g in HELPER_GLOB]
    return next((c for c in cands if c.is_file() and os.access(c, os.X_OK)), None)


def available() -> bool:
    return sys.platform == "darwin" and helper_binary() is not None


def recognize(b64: str) -> str | None:
    """The text Vision reads from a base64 PNG/JPEG, lines joined with newlines (None: no helper, or it failed or is too old)."""
    h = helper_binary() if sys.platform == "darwin" else None
    if h is None:
        return None
    try:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
            f.write(base64.b64decode(b64))
        try:
            r = subprocess.run([str(h), "--ocr", f.name], capture_output=True, timeout=15)
        finally:
            os.unlink(f.name)
        # An older helper treats "--ocr" as a program to start and exits 71/64: only a clean exit counts.
        return r.stdout.decode("utf-8", "replace").strip() if r.returncode == 0 else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
