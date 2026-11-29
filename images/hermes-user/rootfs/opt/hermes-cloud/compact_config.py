#!/usr/bin/env python3
"""Apply the user's default compaction limit to upstream Hermes.

Runs as the hermes user in Hermes' own venv (comment-preserving ``hermes_yaml``), like tz_config.py. Called by the
agent's settings loop ONLY when control's ``GET /internal/instance/settings`` reports a changed ``compactionLimit``.
"""
from __future__ import annotations

import argparse
import os
import sys
from io import StringIO
from pathlib import Path

MIN_TOKENS = 100_000
MAX_TOKENS = 800_000
DEFAULT_TOKENS = 250_000


def _yaml():
    sys.path.insert(0, os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes"))
    from hermes_yaml import roundtrip_yaml  # noqa: PLC0415
    return roundtrip_yaml()


def apply(cfg: dict, tokens: int) -> bool:
    if not (MIN_TOKENS <= tokens <= MAX_TOKENS):
        raise ValueError(f"tokens must be between {MIN_TOKENS} and {MAX_TOKENS}")
    comp = cfg.get("compression")
    if not isinstance(comp, dict):
        comp = {}
        cfg["compression"] = comp
    changed = comp.get("threshold_tokens") != tokens
    comp["threshold_tokens"] = tokens
    vmt = comp.get("vixi_model_threshold_tokens")
    if isinstance(vmt, dict) and vmt:
        for k in list(vmt.keys()):
            if vmt[k] != tokens:
                vmt[k] = tokens
                changed = True
    return changed


def write_config(path: Path, tokens: int) -> bool:
    yaml = _yaml()
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    cfg = yaml.load(text) if text.strip() else None
    if not isinstance(cfg, dict):
        cfg = {}
    if not apply(cfg, tokens):
        return False
    out = StringIO()
    yaml.dump(cfg, out)
    before = path.stat() if path.exists() else None
    tmp = path.with_name(path.name + ".hermes-cloud.tmp")
    tmp.write_text(out.getvalue(), encoding="utf-8")
    os.chmod(tmp, before.st_mode & 0o777 if before else 0o640)
    if before is not None and hasattr(os, "chown"):
        try:
            os.chown(tmp, before.st_uid, before.st_gid)
        except OSError:
            pass
    tmp.replace(path)
    return True


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tokens", type=int, required=True)
    ap.add_argument("--home", default=os.environ.get("HERMES_HOME", "/opt/data"))
    a = ap.parse_args(argv)
    if not (MIN_TOKENS <= a.tokens <= MAX_TOKENS):
        print(f"compaction: tokens {a.tokens} out of range [{MIN_TOKENS}, {MAX_TOKENS}]", file=sys.stderr)
        return 2
    if not write_config(Path(a.home) / "config.yaml", a.tokens):
        print("compaction: unchanged")
        return 0
    print(f"compaction: {a.tokens}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
