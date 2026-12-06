"""Folder browsing for "Add a project" on a computer the page cannot open a native picker on (the web app).

The page sees DIRECTORY NAMES only (never file names or contents), and only under a root the person explicitly allowed with
`projects.browse.grant` (one click on "Let Vixi see folder names on <computer>"). A grant is a folder inside the home folder,
stored in `<home>/browse-grants.json`. Every path is resolved with symlinks before it is compared with a grant, so a link
cannot lead out of one; credential folders and the node's own home never show. Picking a folder is the consent to use it:
`adopt` adds exactly that folder to the node's allowed workspaces. Stdlib only; the bridge (factory_bridge.py) calls `handle`.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

from hermes_node.config import Config
from hermes_node.protect import inside, protected_roots
from hermes_node.store import read_json, write_json_private
from hermes_node.tools import ToolError
from hermes_node.tools.paths import SECRET_DIRS

GRANTS = "browse-grants.json"
MAX_ENTRIES = 400
HIDDEN_AT_HOME = {"library", "appdata", "applications", "movies", "music", "pictures", "public", "node_modules"}
NAME_RE = re.compile(r"^[^\x00/\\:*?\"<>|]{1,100}$")


def _home() -> str:
    return os.path.realpath(os.path.expanduser("~"))


def _real(path: str) -> str:
    if not isinstance(path, str) or "\x00" in path:
        raise ToolError("invalid_path", "that is not a folder path")
    return os.path.realpath(os.path.expanduser(path))


def _protected(real: str, node_home: Path) -> bool:
    return any(inside(real, r) for r in protected_roots(node_home))


def grants(node_home: Path) -> list[str]:
    raw = read_json(node_home / GRANTS, {}) or {}
    return [g for g in (raw.get("roots") or []) if isinstance(g, str) and os.path.isdir(g)]


def grant(node_home: Path, root: str | None = None) -> dict[str, Any]:
    """Allow browsing `root` (default: the home folder). Must be the home folder or inside it, never a protected folder."""
    real = _real(root) if root else _home()
    if not os.path.isdir(real):
        raise ToolError("not_found", f"{root} is not a folder")
    if not inside(real, _home()):
        raise ToolError("outside_home", "Vixi can only look at folders inside your home folder")
    if _protected(real, node_home):
        raise ToolError("protected_path", "That folder holds Vixi's own settings and cannot be opened")
    cur = grants(node_home)
    if real not in cur:
        cur.append(real)
        write_json_private(node_home / GRANTS, {"roots": cur})
    return {"granted": cur, "home": _home()}


def revoke(node_home: Path) -> dict[str, Any]:
    write_json_private(node_home / GRANTS, {"roots": []})
    return {"granted": [], "home": _home()}


def _root_of(node_home: Path, real: str) -> str | None:
    best = None
    for g in grants(node_home):
        if inside(real, g) and (best is None or len(g) > len(best)):
            best = g
    return best


def _need_root(node_home: Path, real: str, extra_roots: list[str] = ()) -> str:
    r = _root_of(node_home, real) or next((w for w in extra_roots if inside(real, w)), None)
    if r is None:
        if not grants(node_home):
            raise ToolError("not_granted", "Allow Vixi to see folder names on this computer first")
        raise ToolError("outside_root", "That folder is outside the places you allowed")
    return r


def _hidden_dir(name: str, real: str, node_home: Path) -> bool:
    return name.lower() in SECRET_DIRS or _protected(real, node_home)


def browse(node_home: Path, path: str | None = None, hidden: bool = False, q: str | None = None) -> dict[str, Any]:
    gs = grants(node_home)
    if not gs:
        raise ToolError("not_granted", "Allow Vixi to see folder names on this computer first")
    home = _home()
    real = _real(path) if path else (home if _root_of(node_home, home) else gs[0])
    root = _need_root(node_home, real)
    if not os.path.isdir(real):
        raise ToolError("not_found", "That folder no longer exists")
    needle = (q or "").strip().lower()
    dirs: list[dict[str, Any]] = []
    truncated = False
    try:
        entries = sorted(os.scandir(real), key=lambda e: e.name.lower())
    except PermissionError:
        raise ToolError("denied", "macOS or Windows does not let Vixi look inside that folder") from None
    except OSError as e:
        raise ToolError("not_found", f"Cannot read that folder: {e.strerror or 'error'}") from None
    for e in entries:
        name = e.name
        if (name.startswith(".") and not hidden) or (needle and needle not in name.lower()):
            continue
        if real == home and not hidden and name.lower() in HIDDEN_AT_HOME:
            continue
        try:
            if not e.is_dir(follow_symlinks=True):
                continue
            target = os.path.realpath(e.path)
        except OSError:
            continue
        if not inside(target, root) or _hidden_dir(name, target, node_home):   # a link out of the grant is not shown
            continue
        if len(dirs) >= MAX_ENTRIES:
            truncated = True
            break
        dirs.append({"name": name, "path": target if e.is_symlink() else e.path, "git": os.path.exists(os.path.join(target, ".git"))})
    crumbs, cur = [], real
    while True:
        crumbs.append({"name": "~" if cur == home else (os.path.basename(cur) or cur), "path": cur})
        if cur == root or cur == os.path.dirname(cur):
            break
        cur = os.path.dirname(cur)
    crumbs.reverse()
    parent = os.path.dirname(real) if real != root else None
    return {"root": root, "home": home, "path": real, "parent": parent, "crumbs": crumbs, "dirs": dirs, "truncated": truncated}


def _stack_names(stacks: list[dict[str, Any]]) -> list[str]:
    return [str(s.get("name")) for s in stacks if s.get("name")][:4]


def inspect(node_home: Path, path: str, workspaces: list[str]) -> dict[str, Any]:
    """What the page shows under a picked folder: found, git or not, branch, detected stack. Read-only."""
    from hermes_node import projects
    real = _real(path)
    _need_root(node_home, real, workspaces)
    if not os.path.isdir(real):
        raise ToolError("not_found", "That folder no longer exists")
    d = projects.detect_stack(real)
    try:
        empty = not any(os.scandir(real))
    except OSError:
        empty = False
    return {"path": real, "name": os.path.basename(real) or real, "vcs": d["vcs"], "branch": d.get("branch"), "stacks": _stack_names(d.get("stacks") or []),
            "remote": (d.get("remotes") or [None])[0], "empty": empty, "memory": d.get("memory", "")}


def allowed_new(node_home: Path, dest: str, workspaces: list[str]) -> str:
    """`dest` (a folder that may not exist yet) is allowed when its parent is inside a grant or a workspace. Returns the real path."""
    expanded = os.path.expanduser(dest)
    parent = os.path.realpath(os.path.dirname(expanded.rstrip(os.sep)) or ".")
    if _protected(parent, node_home):
        raise ToolError("protected_path", "That folder holds Vixi's own settings")
    _need_root(node_home, parent, workspaces)
    return os.path.join(parent, os.path.basename(expanded.rstrip(os.sep)))


def mkdir(node_home: Path, parent: str, name: str, git: bool, workspaces: list[str]) -> dict[str, Any]:
    from hermes_node import projects
    if not isinstance(name, str) or not NAME_RE.match(name) or name in (".", "..") or name != name.strip():
        raise ToolError("invalid_args", "Use a plain folder name, without slashes")
    real_parent = _real(parent)
    _need_root(node_home, real_parent, workspaces)
    if not os.path.isdir(real_parent):
        raise ToolError("not_found", "The location no longer exists")
    dest = os.path.join(real_parent, name)
    if os.path.lexists(dest):
        raise ToolError("exists", f"{name} already exists there")
    os.mkdir(dest)
    out: dict[str, Any] = {"path": dest, "git": False}
    if git:
        projects.git_init(dest)
        out["git"] = True
    return out


def adopt(node_home: Path, path: str, workspaces: list[str]) -> str:
    """The person picked this folder: add exactly it to the allowed workspaces. Returns the real path."""
    real = _real(path)
    if real not in workspaces:
        _need_root(node_home, real, [])
    cfg = Config.load(node_home)
    try:
        real = cfg.add_workspace(real)
    except ValueError as e:
        raise ToolError("not_allowed", str(e)) from None
    cfg.save()
    return real


OPS = ("projects.browse.status", "projects.browse.grant", "projects.browse.revoke", "projects.browse", "projects.inspect", "projects.mkdir", "projects.adopt")


def handle(op: str, req: dict[str, Any], node_home: Path, workspaces: list[str]) -> Any:
    s = lambda k: req.get(k) if isinstance(req.get(k), str) else None  # noqa: E731
    if op == "projects.browse.status":
        return {"granted": grants(node_home), "home": _home()}
    if op == "projects.browse.grant":
        return grant(node_home, s("root"))
    if op == "projects.browse.revoke":
        return revoke(node_home)
    if op == "projects.browse":
        return browse(node_home, s("path"), req.get("hidden") is True, s("q"))
    if op == "projects.inspect":
        return inspect(node_home, s("path") or "", workspaces)
    if op == "projects.mkdir":
        return mkdir(node_home, s("parent") or "", s("name") or "", req.get("git") is True, workspaces)
    if op == "projects.adopt":
        return {"path": adopt(node_home, s("path") or "", workspaces)}
    raise ToolError("unknown_op", f"unknown op {op}")
