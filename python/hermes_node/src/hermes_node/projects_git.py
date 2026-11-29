"""Git operations behind the Git panel (`projects.git.*` sidecar ops; in-repo file arguments are named `file`/`paths`, never `path`: local_api confines `path` to a workspace root, software factory; docs/proposals/FACTORY-API.md).

status, diff, stage / unstage (whole files or single hunks via `git apply --cached`), discard, commit, branches, checkout,
push / pull / merge / rebase / abort, stash and log, plus a confined file tree and file read. Stdlib only. The caller has
already confined `repo` to an allowed folder; every in-repo path argument is confined to `repo` again here. Hooks never run
(core.hooksPath=/dev/null); a token arrives per call and goes to git once as `http.extraHeader`, never to disk or results.
"""
from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Any

from hermes_node.tools import ToolError

TIMEOUT = 120
MAX_READ = 1_000_000
SKIP_DIRS = {".git", "node_modules", ".venv", "__pycache__", ".next", "dist", "build", ".vixi-worktrees"}


def _env() -> dict[str, str]:
    e = {"GIT_TERMINAL_PROMPT": "0", "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "HOME": str(Path.home()), "LC_ALL": "C.UTF-8"}
    return e


def _run(repo: str, args: list[str], *, header: str | None = None, stdin: str | None = None, ok: tuple[int, ...] = (0,)) -> str:
    argv = ["git", "-C", repo, "-c", "core.hooksPath=/dev/null", "-c", "core.quotepath=off"]
    if header:
        argv += ["-c", f"http.extraHeader={header}"]
    try:
        r = subprocess.run(argv + args, capture_output=True, text=True, timeout=TIMEOUT, input=stdin if stdin is not None else None,
                           stdin=None if stdin is not None else subprocess.DEVNULL, env=_env())
    except subprocess.TimeoutExpired:
        raise ToolError("git_timeout", "Git took too long. Check the connection and try again.") from None
    if r.returncode not in ok:
        msg = [x for x in (r.stderr or r.stdout).strip().splitlines() if x.strip()]
        raise ToolError("git_failed", (msg[-1] if msg else "git failed")[:300])
    return r.stdout


def _repo(repo: str) -> str:
    p = Path(repo)
    if not (p / ".git").exists():
        raise ToolError("not_a_repo", "This folder is not a git repository.")
    return str(p)


def _rel(repo: str, path: str) -> str:
    """A path inside the repo, relative; never absolute, never `..`."""
    if not isinstance(path, str) or not path or "\x00" in path:
        raise ToolError("invalid_path", "A file path is required.")
    real = os.path.realpath(os.path.join(repo, path))
    root = os.path.realpath(repo)
    if real != root and not real.startswith(root + os.sep):
        raise ToolError("path_outside_workspace", f"{path!r} is outside this project")
    return os.path.relpath(real, root)


def _paths(repo: str, req: dict[str, Any]) -> list[str]:
    ps = req.get("paths")
    if not isinstance(ps, list) or not ps:
        raise ToolError("invalid_args", "paths is required")
    return [_rel(repo, str(p)) for p in ps]


def _numstat(repo: str, cached: bool) -> dict[str, tuple[int, int, bool]]:
    out = _run(repo, ["diff", "--numstat", "-z"] + (["--cached"] if cached else []))
    res: dict[str, tuple[int, int, bool]] = {}
    parts = out.split("\x00")
    i = 0
    while i < len(parts):
        e = parts[i]
        if not e:
            i += 1
            continue
        a, d, path = (e.split("\t", 2) + ["", "", ""])[:3]
        if path == "":   # rename: old and new follow as separate entries
            path = parts[i + 2] if i + 2 < len(parts) else ""
            i += 2
        binary = a == "-"
        res[path] = (0 if binary else int(a or 0), 0 if binary else int(d or 0), binary)
        i += 1
    return res


def status(repo: str) -> dict[str, Any]:
    repo = _repo(repo)
    out = _run(repo, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"])
    branch, upstream, ahead, behind, detached, files = "", None, 0, 0, False, []
    parts = out.split("\x00")
    staged_n, unstaged_n = _numstat(repo, True), _numstat(repo, False)
    i = 0
    conflicts = 0
    while i < len(parts):
        ln = parts[i]
        i += 1
        if not ln:
            continue
        if ln.startswith("# branch.head "):
            branch = ln.split(" ", 2)[2]
            detached = branch == "(detached)"
        elif ln.startswith("# branch.upstream "):
            upstream = ln.split(" ", 2)[2]
        elif ln.startswith("# branch.ab "):
            a, b = ln.split()[2:4]
            ahead, behind = int(a[1:]), -int(b)
        elif ln[0] == "1" or ln[0] == "2":
            f = ln.split(" ", 8 if ln[0] == "1" else 9)
            xy, path = f[1], f[-1]
            old = None
            if ln[0] == "2":
                old = parts[i] if i < len(parts) else None
                i += 1
            st, un = xy[0] != ".", xy[1] != "."
            code = xy[0] if st else xy[1]
            change = {"A": "added", "D": "deleted", "R": "renamed"}.get(code, "modified")
            s, u = staged_n.get(path, (0, 0, False)), unstaged_n.get(path, (0, 0, False))
            files.append({"path": path, **({"oldPath": old} if old else {}), "change": change, "staged": st, "unstaged": un,
                          "additions": s[0] + u[0], "deletions": s[1] + u[1], **({"binary": True} if s[2] or u[2] else {})})
        elif ln[0] == "u":
            conflicts += 1
            files.append({"path": ln.split(" ", 10)[-1], "change": "conflicted", "staged": False, "unstaged": True, "additions": 0, "deletions": 0})
        elif ln[0] == "?":
            files.append({"path": ln[2:], "change": "untracked", "staged": False, "unstaged": True, "additions": 0, "deletions": 0})
    gd = Path(_run(repo, ["rev-parse", "--absolute-git-dir"]).strip())
    op = "merge" if (gd / "MERGE_HEAD").exists() else "rebase" if (gd / "rebase-merge").exists() or (gd / "rebase-apply").exists() else None
    return {"branch": branch, "upstream": upstream, "ahead": ahead, "behind": behind, "files": files, "detached": detached, "operation": op, "conflicts": conflicts}


def diff(repo: str, path: str, staged: bool = False) -> str:
    repo = _repo(repo)
    rel = _rel(repo, path)
    out = _run(repo, ["diff", "-U3", "--no-color"] + (["--cached"] if staged else []) + ["--", rel])
    if not out and not staged:   # an untracked file has no diff until it is added: show it as all-added
        tracked = _run(repo, ["ls-files", "--", rel]).strip()
        if not tracked and (Path(repo) / rel).is_file():
            out = _run(repo, ["diff", "--no-index", "--no-color", "-U3", "--", "/dev/null", rel], ok=(0, 1))
    return out


def stage(repo: str, paths: list[str]) -> dict[str, Any]:
    _run(repo, ["add", "-A", "--"] + paths)
    return {"ok": True}


def unstage(repo: str, paths: list[str]) -> dict[str, Any]:
    try:
        _run(repo, ["restore", "--staged", "--"] + paths)
    except ToolError:   # a repo with no commit yet
        _run(repo, ["rm", "--cached", "-r", "-q", "--"] + paths)
    return {"ok": True}


def apply_patch(repo: str, patch: str, reverse: bool = False, cached: bool = True) -> dict[str, Any]:
    """One hunk (or more) as a patch: `git apply --cached [--reverse]`. With cached=False it edits the working tree (revert a hunk)."""
    if not isinstance(patch, str) or not patch.strip():
        raise ToolError("invalid_args", "patch is required")
    args = ["apply", "--recount", "--whitespace=nowarn"] + (["--cached"] if cached else []) + (["--reverse"] if reverse else []) + ["-"]
    _run(repo, args, stdin=patch if patch.endswith("\n") else patch + "\n")
    return {"ok": True}


def discard(repo: str, paths: list[str]) -> dict[str, Any]:
    tracked = [p for p in paths if _run(repo, ["ls-files", "--", p]).strip()]
    other = [p for p in paths if p not in tracked]
    if tracked:
        _run(repo, ["checkout", "HEAD", "--"] + tracked)
    if other:
        _run(repo, ["clean", "-f", "-q", "--"] + other)
    return {"ok": True}


def _identity(repo: str) -> list[str]:
    def get(k: str) -> str:
        try:
            return _run(repo, ["config", k]).strip()
        except ToolError:
            return ""
    return [] if get("user.name") and get("user.email") else ["-c", "user.name=Vixi", "-c", "user.email=vixi@localhost"]


def commit(repo: str, message: str) -> dict[str, Any]:
    if not isinstance(message, str) or not message.strip():
        raise ToolError("invalid_args", "A commit message is required.")
    if not _run(repo, ["diff", "--cached", "--name-only"]).strip():
        raise ToolError("nothing_staged", "Nothing is staged. Stage the changes you want first.")
    _run(repo, _identity(repo) + ["commit", "-q", "-m", message.strip()])
    return log(repo, 1)[0]


def suggest_message(repo: str) -> dict[str, str]:
    names = [x for x in _run(repo, ["diff", "--cached", "--name-only"]).splitlines() if x]
    if not names:
        return {"text": ""}
    base = [os.path.basename(n) for n in names]
    return {"text": "Update " + (", ".join(base[:3]) + (f" and {len(base) - 3} more" if len(base) > 3 else ""))}


def log(repo: str, limit: int = 30) -> list[dict[str, Any]]:
    out = _run(repo, ["log", f"-{max(1, min(int(limit), 200))}", "--format=%H%x1f%s%x1f%an%x1f%cI"], ok=(0, 128))
    rows = []
    for ln in out.splitlines():
        p = ln.split("\x1f")
        if len(p) == 4:
            rows.append({"sha": p[0], "subject": p[1], "author": p[2], "at": p[3]})
    return rows


def branches(repo: str) -> list[dict[str, Any]]:
    cur = _run(repo, ["branch", "--show-current"]).strip()
    out = _run(repo, ["for-each-ref", "--format=%(refname)%1f%(refname:short)%1f%(upstream:track,nobracket)%1f%(subject)", "refs/heads", "refs/remotes"])
    wt: dict[str, str] = {}
    for blk in _run(repo, ["worktree", "list", "--porcelain"]).split("\n\n"):
        pth = br = None
        for ln in blk.splitlines():
            if ln.startswith("worktree "):
                pth = ln[9:]
            elif ln.startswith("branch refs/heads/"):
                br = ln[18:]
        if pth and br and os.path.realpath(pth) != os.path.realpath(repo):
            wt[br] = pth
    res = []
    for ln in out.splitlines():
        ref, short, track, subj = (ln.split("\x1f") + ["", "", "", ""])[:4]
        if ref.endswith("/HEAD"):
            continue
        remote = ref.startswith("refs/remotes/")
        a = b = 0
        for tok in track.split(","):
            tok = tok.strip()
            if tok.startswith("ahead "):
                a = int(tok[6:])
            elif tok.startswith("behind "):
                b = int(tok[7:])
        res.append({"name": short, "current": not remote and short == cur, "remote": remote, "ahead": a, "behind": b, "lastCommit": subj, "worktreeOf": wt.get(short)})
    return res


def checkout(repo: str, branch: str, create: bool = False, frm: str | None = None) -> dict[str, Any]:
    if not branch or branch.startswith("-"):
        raise ToolError("invalid_args", "A branch name is required.")
    args = ["checkout"] + (["-b", branch] + ([frm] if frm else []) if create else [branch])
    _run(repo, args)
    return {"ok": True, "branch": branch}


def delete_branch(repo: str, branch: str, force: bool = False) -> dict[str, Any]:
    if not branch or branch.startswith("-"):
        raise ToolError("invalid_args", "A branch name is required.")
    _run(repo, ["branch", "-D" if force else "-d", branch])
    return {"ok": True}


def push(repo: str, force: bool = False, set_upstream: bool = False, token: str | None = None, remote: str = "origin", header: str | None = None) -> dict[str, Any]:
    from hermes_node.git_ops import auth_header
    br = _run(repo, ["branch", "--show-current"]).strip()
    if not br:
        raise ToolError("detached", "Switch to a branch before pushing.")
    args = ["push"] + (["--force-with-lease"] if force else []) + (["-u"] if set_upstream else []) + [remote, br]
    _run(repo, args, header=header or (auth_header(token) if token else None))
    return {"ok": True, "branch": br}


def pull(repo: str, rebase: bool = False, token: str | None = None, header: str | None = None) -> dict[str, Any]:
    from hermes_node.git_ops import auth_header
    _run(repo, ["pull", "--rebase"] if rebase else ["pull", "--no-rebase", "--no-edit"], header=header or (auth_header(token) if token else None))
    return {"ok": True}


def merge(repo: str, branch: str) -> dict[str, Any]:
    if not branch or branch.startswith("-"):
        raise ToolError("invalid_args", "A branch name is required.")
    _run(repo, _identity(repo) + ["merge", "--no-edit", branch])
    return {"ok": True}


def rebase(repo: str, onto: str) -> dict[str, Any]:
    if not onto or onto.startswith("-"):
        raise ToolError("invalid_args", "A branch name is required.")
    _run(repo, _identity(repo) + ["rebase", onto])
    return {"ok": True}


def abort(repo: str) -> dict[str, Any]:
    st = status(repo)
    if st["operation"] == "merge":
        _run(repo, ["merge", "--abort"])
    elif st["operation"] == "rebase":
        _run(repo, ["rebase", "--abort"])
    return {"ok": True}


def stashes(repo: str) -> list[dict[str, Any]]:
    out = _run(repo, ["stash", "list", "--format=%gd%x1f%gs%x1f%cI"])
    rows = []
    for ln in out.splitlines():
        sid, msg, at = (ln.split("\x1f") + ["", "", ""])[:3]
        n = len([x for x in _run(repo, ["stash", "show", "--name-only", sid]).splitlines() if x])
        rows.append({"id": sid, "message": msg, "at": at, "files": n})
    return rows


def stash(repo: str, message: str | None = None) -> dict[str, Any]:
    _run(repo, _identity(repo) + ["stash", "push", "-u"] + (["-m", message] if message else []))
    return {"ok": True}


def stash_apply(repo: str, sid: str, drop: bool = False) -> dict[str, Any]:
    if not sid.startswith("stash@{"):
        raise ToolError("invalid_args", "Unknown stash.")
    _run(repo, ["stash", "pop" if drop else "apply", sid])
    return {"ok": True}


def tree(repo: str, directory: str = "") -> list[dict[str, Any]]:
    rel = _rel(repo, directory or ".")
    base = os.path.join(repo, rel)
    changed = {f["path"]: f["change"] for f in status(repo)["files"]}
    ents = []
    for e in sorted(os.scandir(base), key=lambda x: (not x.is_dir(), x.name.lower())):
        if e.name in SKIP_DIRS:
            continue
        p = os.path.normpath(os.path.join(rel, e.name)) if rel != "." else e.name
        ch = changed.get(p) or (next((c for k, c in changed.items() if k.startswith(p + "/")), None) if e.is_dir() else None)
        ents.append({"name": e.name, "path": p, "dir": e.is_dir(), **({"change": ch} if ch else {})})
    return ents


def read_file(repo: str, path: str) -> dict[str, Any]:
    rel = _rel(repo, path)
    p = Path(repo) / rel
    if not p.is_file():
        raise ToolError("not_found", "That file does not exist.")
    data = p.read_bytes()[:MAX_READ]
    return {"text": data.decode("utf-8", "replace"), "truncated": p.stat().st_size > MAX_READ}


def dispatch(op: str, req: dict[str, Any]) -> Any:
    """`projects.git.<name>` (the caller confined `repo`). `projects.git.init` stays in projects.py."""
    name = op[len("projects.git."):]
    repo = req.get("repo")
    if not isinstance(repo, str) or not repo:
        raise ToolError("invalid_args", f"{op} needs repo")
    b = lambda k: bool(req.get(k))  # noqa: E731
    s = lambda k: str(req.get(k) or "")  # noqa: E731
    if name == "status":
        return status(repo)
    repo = _repo(repo)
    if name == "diff":
        return {"diff": diff(repo, s("file"), b("staged"))}
    if name == "stage":
        return stage(repo, _paths(repo, req))
    if name == "unstage":
        return unstage(repo, _paths(repo, req))
    if name == "apply":
        return apply_patch(repo, s("patch"), b("reverse"), req.get("cached") is not False)
    if name == "discard":
        return discard(repo, _paths(repo, req))
    if name == "commit":
        return commit(repo, s("message"))
    if name == "suggest":
        return suggest_message(repo)
    if name == "log":
        return {"commits": log(repo, int(req.get("limit") or 30))}
    if name == "branches":
        return {"branches": branches(repo)}
    if name == "checkout":
        return checkout(repo, s("branch"), b("create"), req.get("from"))
    if name == "delete_branch":
        return delete_branch(repo, s("branch"), b("force"))
    if name == "push":
        return push(repo, b("force"), b("setUpstream"), req.get("token"), header=req.get("authHeader") if isinstance(req.get("authHeader"), str) else None)
    if name == "pull":
        return pull(repo, b("rebase"), req.get("token"), header=req.get("authHeader") if isinstance(req.get("authHeader"), str) else None)
    if name == "merge":
        return merge(repo, s("branch"))
    if name == "rebase":
        return rebase(repo, s("onto"))
    if name == "abort":
        return abort(repo)
    if name == "stashes":
        return {"stashes": stashes(repo)}
    if name == "stash":
        return stash(repo, req.get("message"))
    if name == "stash_apply":
        return stash_apply(repo, s("id"), b("drop"))
    if name == "tree":
        return {"entries": tree(repo, s("dir"))}
    if name == "read_file":
        return read_file(repo, s("file"))
    raise ToolError("unknown_op", f"unknown op {op}")
