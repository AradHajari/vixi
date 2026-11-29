"""Default scratch root for coding-agent runs of chats without a project: ``~/Vixi/scratch/<chat>``.

It always works without any setup (no workspace folder needed) and is the ONLY place outside the user's workspace folders where
``coder.run`` may start an agent, so a plain chat can delegate coding without the person adding a folder first. Each folder is its
own git repo with an empty first commit, so what the agent changed always shows as a diff.
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path


def scratch_root() -> str:
    return os.path.realpath(os.path.join(os.path.expanduser("~"), "Vixi", "scratch"))


def inside_scratch(path: str) -> bool:
    real = os.path.realpath(os.path.expanduser(path))
    root = scratch_root()
    return real == root or real.startswith(root + os.sep)


def _git(cwd: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-c", "user.name=Vixi", "-c", "user.email=vixi@localhost", *args], cwd=cwd,
                          capture_output=True, text=True, timeout=30)


def make(chat: str, *, status: bool = False) -> dict:
    """Creates (once) the chat's scratch folder; with ``status`` also returns ``git status`` + diff stat."""
    slug = re.sub(r"[^a-z0-9]+", "-", str(chat or "").lower()).strip("-")[:24] or "chat"
    d = Path(scratch_root()) / slug
    d.mkdir(parents=True, exist_ok=True, mode=0o755)
    top = _git(str(d), "rev-parse", "--show-toplevel")
    if top.returncode != 0 or os.path.realpath(top.stdout.strip()) != os.path.realpath(str(d)):
        _git(str(d), "init", "-q")
        _git(str(d), "commit", "-q", "--allow-empty", "-m", "Scratch folder")
    out = {"folder": str(d)}
    if status:
        _git(str(d), "add", "-N", ".")
        out["changes"] = (_git(str(d), "status", "--short").stdout + _git(str(d), "diff", "--stat", "HEAD").stdout).strip()
    return out
