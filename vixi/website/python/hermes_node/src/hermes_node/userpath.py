"""The places coding-agent CLIs are installed for one person.

A launchd/systemd service starts with a short PATH (/usr/bin:/bin:…), so `claude`, `opencode` or `cursor-agent` installed under the
person's home were reported "not installed" and could not be run. Adding the usual per-user install folders (only ones that exist,
never duplicates) fixes both detection and the child processes that inherit the environment.
"""
from __future__ import annotations

import glob
import os
from pathlib import Path


def user_bin_dirs(home: Path | None = None) -> list[str]:
    h = home or Path.home()
    fixed = [h / ".local/bin", h / ".opencode/bin", h / ".claude/local", h / ".bun/bin", h / ".cargo/bin", h / ".npm-global/bin",
             h / ".volta/bin", h / "go/bin", h / ".cursor/bin", Path("/opt/homebrew/bin"), Path("/opt/homebrew/sbin"), Path("/usr/local/bin")]
    nvm = sorted(glob.glob(str(h / ".nvm/versions/node/*/bin")), reverse=True)[:1]
    return [str(p) for p in fixed if p.is_dir()] + nvm


def extend_path(env: dict[str, str] | None = None, home: Path | None = None) -> str:
    """Adds the per-user install folders after the existing PATH (nothing already there moves). Updates `env`, or os.environ."""
    target = env if env is not None else os.environ
    have = [p for p in (target.get("PATH") or "").split(os.pathsep) if p]
    add = [d for d in user_bin_dirs(home) if d not in have]
    path = os.pathsep.join(have + add)
    target["PATH"] = path
    return path
