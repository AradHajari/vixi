"""Scope identity: ids (``kind:slug``), parsing what the agent or a person writes, and the repository a
working directory belongs to (read from ``.git`` on disk, no subprocess: this runs on every turn)."""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import Optional

KINDS = ("repo", "project", "person", "app", "topic")
_SLUG_RE = re.compile(r"[^a-z0-9._/@+-]+")
_REMOTE_RE = re.compile(r"^\s*url\s*=\s*(\S+)\s*$")


def slugify(text: str) -> str:
    """Lowercase, spaces to ``-``, only id-safe characters; ``""`` when nothing is left."""
    return _SLUG_RE.sub("-", (text or "").strip().lower()).strip("-/")[:96]


def scope_id(kind: str, slug_or_name: str) -> str:
    return f"{kind}:{slugify(slug_or_name)}"


def parse_scope_ref(ref: str) -> tuple[Optional[str], str]:
    """``"person:Sam Lee"`` -> ``("person", "Sam Lee")``; a bare name -> ``(None, name)``."""
    ref = (ref or "").strip()
    head, sep, tail = ref.partition(":")
    if sep and head.strip().lower() in KINDS and tail.strip():
        return head.strip().lower(), tail.strip()
    return None, ref


def normalize_remote(url: str) -> str:
    """``git@github.com:Owner/Repo.git`` / ``https://user@github.com/owner/repo`` -> ``github.com/owner/repo``."""
    url = (url or "").strip()
    if not url:
        return ""
    url = re.sub(r"^[a-z+]+://", "", url, flags=re.IGNORECASE)
    url = url.split("@", 1)[-1] if "@" in url.split("/", 1)[0] else url
    if ":" in url.split("/", 1)[0]:  # scp-like host:path (a port is a number and stays off the path)
        host, _, path = url.partition(":")
        if not path.split("/", 1)[0].isdigit():
            url = f"{host}/{path}"
        else:
            url = f"{host}/{path.split('/', 1)[1] if '/' in path else ''}"
    url = re.sub(r"\.git/?$", "", url.rstrip("/"))
    return url.lower()


def _git_dir(root: Path) -> Optional[Path]:
    dot = root / ".git"
    if dot.is_dir():
        return dot
    if dot.is_file():  # worktree or submodule: "gitdir: <path>"
        try:
            line = dot.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            return None
        if line.startswith("gitdir:"):
            target = Path(line[7:].strip())
            target = target if target.is_absolute() else (root / target)
            common = target / "commondir"
            if common.is_file():
                try:
                    rel = common.read_text(encoding="utf-8").strip()
                    return (target / rel).resolve()
                except OSError:
                    return target
            return target
    return None


@lru_cache(maxsize=256)
def _repo_for(path_str: str) -> Optional[tuple[str, str, str]]:
    path = Path(path_str)
    for candidate in (path, *path.parents):
        git_dir = _git_dir(candidate)
        if git_dir is None:
            continue
        remotes: dict[str, str] = {}
        try:
            section = ""
            for line in (git_dir / "config").read_text(encoding="utf-8", errors="replace").splitlines():
                stripped = line.strip()
                if stripped.startswith("["):
                    section = stripped
                elif section.startswith("[remote ") and (m := _REMOTE_RE.match(line)):
                    remotes.setdefault(section, normalize_remote(m.group(1)))
        except OSError:
            pass
        remote = remotes.get('[remote "origin"]') or next(iter(remotes.values()), "")
        name = remote.rsplit("/", 1)[-1] if remote else candidate.name
        return str(candidate), remote, name
    return None


def repo_for_cwd(cwd: Optional[str]) -> Optional[dict[str, str]]:
    """``{"root", "remote", "name", "id"}`` for the git repository containing *cwd*, else None.
    The id is ``repo:<host/owner/name>`` when there is a remote, ``repo:<dirname>`` otherwise."""
    if not cwd:
        return None
    try:
        resolved = str(Path(cwd).expanduser().resolve())
    except (OSError, RuntimeError):
        return None
    if resolved in ("/", str(Path.home())):
        return None
    found = _repo_for(resolved)
    if not found:
        return None
    root, remote, name = found
    return {"root": root, "remote": remote, "name": name, "id": scope_id("repo", remote or name)}


def clear_repo_cache() -> None:
    _repo_for.cache_clear()
