"""The cloud computer's side of the Add a project flow (software factory): the same `projects.*` ops the node bridge answers
(factory_bridge.py), confined to the workspace folder (`<hermes_home>/workspaces`, where the agent already codes, docs/CODING.md).
Folder browsing lists directory names only, below that one root. Clone, mkdir and the git panel reuse the node's implementations
(factory_node/, copied by scripts/sync-cloud-factory.py). A credential for a clone or a push arrives with the request, goes to git
once as `-c http.extraHeader` and is never written to disk."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any

from .factory_node import projects as P
from .factory_node.compat import ToolError

NAME_RE = re.compile(r"^[^/\\\x00]{1,120}$")
MAX_ENTRIES = 500
SECRET = {".ssh", ".gnupg", ".aws", ".hermes-cloud", ".config"}


def root_of(hermes_home: Path) -> str:
    r = hermes_home / "workspaces"
    r.mkdir(parents=True, exist_ok=True)
    return os.path.realpath(r)


def _inside(p: str, root: str) -> bool:
    return p == root or p.startswith(root + os.sep)


def _real(root: str, path: str | None) -> str:
    real = os.path.realpath(path if path and os.path.isabs(path) else os.path.join(root, (path or "").lstrip("~/")))
    if not _inside(real, root):
        raise ToolError("not_allowed", "The cloud computer only opens folders inside its workspace")
    return real


def browse(root: str, path: str | None, hidden: bool, q: str | None) -> dict[str, Any]:
    real = _real(root, path)
    if not os.path.isdir(real):
        raise ToolError("not_found", "That folder no longer exists")
    needle = (q or "").strip().lower()
    dirs: list[dict[str, Any]] = []
    truncated = False
    for e in sorted(os.scandir(real), key=lambda e: e.name.lower()):
        if (e.name.startswith(".") and not hidden) or e.name.lower() in SECRET or (needle and needle not in e.name.lower()):
            continue
        try:
            if not e.is_dir(follow_symlinks=True) or not _inside(os.path.realpath(e.path), root):
                continue
        except OSError:
            continue
        if len(dirs) >= MAX_ENTRIES:
            truncated = True
            break
        dirs.append({"name": e.name, "path": e.path, "git": os.path.exists(os.path.join(e.path, ".git"))})
    crumbs, cur = [], real
    while True:
        crumbs.append({"name": "Vixi cloud" if cur == root else os.path.basename(cur), "path": cur})
        if cur == root:
            break
        cur = os.path.dirname(cur)
    crumbs.reverse()
    return {"root": root, "home": root, "path": real, "parent": None if real == root else os.path.dirname(real),
            "crumbs": crumbs, "dirs": dirs, "truncated": truncated}


def inspect(root: str, path: str) -> dict[str, Any]:
    real = _real(root, path)
    if not os.path.isdir(real):
        raise ToolError("not_found", "That folder no longer exists")
    d = P.detect_stack(real)
    return {"path": real, "name": os.path.basename(real), "vcs": d["vcs"], "branch": d.get("branch"),
            "stacks": [str(s.get("name")) for s in (d.get("stacks") or []) if s.get("name")][:4],
            "remote": (d.get("remotes") or [None])[0], "empty": not any(os.scandir(real)), "memory": d.get("memory", "")}


def mkdir(root: str, parent: str, name: str, git: bool) -> dict[str, Any]:
    if not isinstance(name, str) or not NAME_RE.match(name) or name in (".", "..") or name != name.strip():
        raise ToolError("invalid_args", "Use a plain folder name, without slashes")
    rp = _real(root, parent)
    if not os.path.isdir(rp):
        raise ToolError("not_found", "The location no longer exists")
    dest = os.path.join(rp, name)
    if os.path.lexists(dest):
        raise ToolError("exists", f"{name} already exists there")
    os.mkdir(dest)
    if git:
        P.git_init(dest)
    return {"path": dest, "git": git}


def _kill(proc: "subprocess.Popen[str]") -> None:
    """git and its helpers (git-remote-https) share one process group: kill the group so the pipes close."""
    import signal
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        proc.kill()


_CLONES: dict[str, dict[str, Any]] = {}   # dest -> {proc, cancelled}: clones running right now
_LOCK = threading.Lock()


def clone(root: str, req: dict[str, Any]) -> dict[str, Any]:
    """A cancellable `git clone` into the workspace. The folder is only ever removed when THIS clone created it."""
    url, dest = str(req.get("url") or ""), _real(root, str(req.get("dest") or ""))
    ok_url = re.match(r"^(https://|ssh://|git@)", url) or (os.environ.get("VIXI_DEV_ALLOW_LOCAL_CLONE") == "1" and (url.startswith("file://") or url.startswith("/")))   # local remotes: dev stacks only
    if not ok_url:
        raise ToolError("invalid_args", "only https, ssh or git@ clone urls are allowed")
    if dest == root:
        raise ToolError("invalid_args", "Choose a folder name for the clone")
    if os.path.isdir(dest) and any(os.scandir(dest)):
        raise ToolError("exists", f"{os.path.basename(dest)} is not empty; choose another folder")
    created = not os.path.exists(dest)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    argv = ["git", "-c", "core.hooksPath=/dev/null"]
    if req.get("authHeader"):
        argv += ["-c", f"http.extraHeader={req['authHeader']}"]
    argv += ["clone", "--quiet"] + (["--branch", str(req["branch"])] if req.get("branch") else []) + ["--", url, dest]
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env, stdin=subprocess.DEVNULL, start_new_session=True)
    rec = {"proc": proc, "cancelled": False}
    with _LOCK:
        _CLONES[dest] = rec
    try:
        try:
            _, err = proc.communicate(timeout=600)
        except subprocess.TimeoutExpired:
            _kill(proc); proc.communicate(); rec["cancelled"] = True; err = "The clone took too long."
    finally:
        with _LOCK:
            _CLONES.pop(dest, None)
    if proc.returncode != 0 or rec["cancelled"]:
        if created:
            shutil.rmtree(dest, ignore_errors=True)
        if rec["cancelled"]:
            raise ToolError("cancelled", "Clone cancelled")
        msg = (err or "").strip().splitlines()
        m = (msg[-1] if msg else "git clone failed")[:300]
        if req.get("authHeader"):
            m = m.replace(str(req["authHeader"]), "***")
        raise ToolError("clone_failed", m)
    return {"path": dest, "branch": P._git(["rev-parse", "--abbrev-ref", "HEAD"], dest), "defaultBranch": P.default_branch(dest)}


def cancel_clone(root: str, dest: str) -> dict[str, Any]:
    d = _real(root, dest)
    with _LOCK:
        rec = _CLONES.get(d)
    if not rec:
        return {"cancelled": False}
    rec["cancelled"] = True
    _kill(rec["proc"])
    return {"cancelled": True}


def handle(op: str, req: dict[str, Any], hermes_home: Path) -> Any:
    root = root_of(hermes_home)
    s = lambda k: req.get(k) if isinstance(req.get(k), str) else None  # noqa: E731
    if op == "projects.browse.status":
        return {"granted": [root], "home": root}
    if op == "projects.browse.grant":
        return {"granted": [root]}
    if op == "projects.browse":
        return browse(root, s("path"), req.get("hidden") is True, s("q"))
    if op == "projects.inspect":
        return inspect(root, s("path") or "")
    if op == "projects.mkdir":
        return mkdir(root, s("parent") or "", s("name") or "", req.get("git") is True)
    if op == "projects.adopt":
        return {"path": _real(root, s("path"))}
    if op == "projects.clone":
        return clone(root, req)
    if op == "projects.clone.cancel":
        return cancel_clone(root, s("dest") or "")
    if op.startswith("projects.git.") or op in ("projects.detect",):
        req = {**req, **{k: _real(root, req[k]) for k in ("path", "repo") if isinstance(req.get(k), str) and req[k]}}
        return P.dispatch(op, req, None)
    if op.startswith("projects."):   # the other project ops (vixi_json, worktrees, checkpoints, ...): paths confined to the workspace
        req = {**req, **{k: _real(root, req[k]) for k in ("path", "repo", "dest") if isinstance(req.get(k), str) and req[k]}}
        return P.dispatch(op, req, None)
    raise ToolError("unknown_op", f"unknown op {op} on the cloud computer")
