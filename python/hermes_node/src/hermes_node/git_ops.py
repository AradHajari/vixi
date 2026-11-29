"""Git operations on a project repo for the GitHub flow. Stdlib only.

branch / commit / push on this computer. The GitHub token (when pushing over https) arrives with the request, goes to git
once as an `http.extraHeader` argument, and is never written to .git/config, logs or results. Pull requests, issues and CI
live in control (`/v1/github/*`), because they are REST calls on the user's GitHub connection.
"""
from __future__ import annotations

import base64
import subprocess
from pathlib import Path
from typing import Any


class GitError(Exception):
    pass


def _git(repo: str, *args: str, header: str | None = None, timeout: float = 120) -> str:
    p = Path(repo)
    if not (p / ".git").exists() and not (p / "HEAD").exists():
        raise GitError("That folder is not a git repository.")
    argv = ["git", "-C", str(p), "-c", "core.hooksPath=/dev/null"]
    if header:
        argv += ["-c", f"http.extraHeader={header}"]
    try:
        r = subprocess.run(argv + list(args), capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL,
                           env={"GIT_TERMINAL_PROMPT": "0", "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "HOME": str(Path.home())})
    except subprocess.TimeoutExpired:
        raise GitError("Git took too long. Check the connection and try again.")
    if r.returncode != 0:
        msg = (r.stderr or r.stdout).strip().splitlines()
        raise GitError((msg[-1] if msg else "git failed")[:300])
    return r.stdout


def auth_header(token: str) -> str:
    return "Authorization: Basic " + base64.b64encode(f"x-access-token:{token}".encode()).decode()


def status(repo: str) -> dict[str, Any]:
    out = _git(repo, "status", "--porcelain=v2", "--branch")
    branch, upstream, ahead, behind, files = None, None, 0, 0, []
    for ln in out.splitlines():
        if ln.startswith("# branch.head "):
            branch = ln.split(" ", 2)[2]
        elif ln.startswith("# branch.upstream "):
            upstream = ln.split(" ", 2)[2]
        elif ln.startswith("# branch.ab "):
            a, b = ln.split()[2:4]; ahead, behind = int(a[1:]), -int(b)
        elif ln and ln[0] in "12?u":
            files.append(ln.split(" ", 8)[-1] if ln[0] != "?" else ln[2:])
    remote = ""
    try:
        remote = _git(repo, "remote", "get-url", "origin").strip()
    except GitError:
        pass
    return {"branch": branch, "upstream": upstream, "ahead": ahead, "behind": behind, "dirty": len(files), "files": files[:200], "remote": _strip(remote)}


def _strip(url: str) -> str:
    """A remote url without any credentials (defensive; the tools never store them)."""
    if "://" in url and "@" in url.split("://", 1)[1].split("/", 1)[0]:
        scheme, rest = url.split("://", 1)
        return f"{scheme}://{rest.split('@', 1)[1]}"
    return url


def branch(repo: str, name: str, base: str | None = None, checkout: bool = True) -> dict[str, Any]:
    if not name or name.startswith("-") or ".." in name or " " in name:
        raise GitError("That branch name is not valid.")
    _git(repo, *(["checkout", "-b", name] if checkout else ["branch", name]), *([base] if base else []))
    return {"branch": name, "base": base}


def commit(repo: str, message: str, paths: list[str] | None = None) -> dict[str, Any]:
    if not message.strip():
        raise GitError("A commit needs a message.")
    _git(repo, "add", "--", *(paths or ["-A"])) if paths else _git(repo, "add", "-A")
    if not _git(repo, "diff", "--cached", "--name-only").strip():
        raise GitError("Nothing to commit.")
    _git(repo, "commit", "-m", message)
    return {"sha": _git(repo, "rev-parse", "HEAD").strip(), "branch": status(repo)["branch"]}


def push(repo: str, token: str | None = None, remote: str = "origin", branch_name: str | None = None, set_upstream: bool = True) -> dict[str, Any]:
    br = branch_name or status(repo)["branch"]
    if not br or br == "(detached)":
        raise GitError("Check out a branch before pushing.")
    args = ["push"] + (["-u"] if set_upstream else []) + [remote, f"HEAD:refs/heads/{br}"]   # never force
    _git(repo, *args, header=auth_header(token) if token else None, timeout=300)
    return {"pushed": True, "branch": br, "remote": _strip(_git(repo, "remote", "get-url", remote).strip())}
