"""``github_git``: clone / pull / fetch / push GitHub repositories with the user's connected GitHub account (docs/CODING.md).

The OAuth token never reaches the model, the terminal or a file: it is read from the vault inside the gateway process
(as connected_api does) and handed only to network-only git commands (clone --no-checkout, fetch, push) through
GIT_CONFIG_* env (an http.extraheader scoped to https://github.com/), never argv; checkouts and merges run as plain git
without it. See ``_git`` for what keeps the terminal (same unix user) away from it. Output is scrubbed of it. Only github.com https remotes; a push asks first in
Manual / Smart chats (approvals.py). Without the private-repo / write grant the result is the usual Allow card.
"""
from __future__ import annotations

import base64
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

from . import client

TIMEOUT_S = 600
_REPO = re.compile(r"^(?:https://github\.com/|git@github\.com:|github\.com/)?([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$")
_DENIED = re.compile(r"repository not found|permission to .* denied|403|could not read username|authentication failed|"
                     r"write access to repository not granted|protected branch", re.I)

SCHEMA = {
    "name": "github_git",
    "description": (
        "git over the network with the user's connected GitHub account (you never see the token): clone a repo "
        "(private ones too), pull, fetch, or push a branch. Everything else (commit, branch, diff, log) is plain git in the "
        "terminal. Push only when the user asked for it. Issues / PRs / reviews: connected_api (connection=github)."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["clone", "pull", "fetch", "push"]},
            "repo": {"type": "string", "description": "clone: owner/name or https://github.com/owner/name."},
            "path": {"type": "string", "description": "The local repo folder (clone: where to put it; default ~/workspaces/<name>)."},
            "branch": {"type": "string", "description": "clone/pull/push: branch (push: default the current one)."},
            "set_upstream": {"type": "boolean", "description": "push: -u origin <branch> for a new branch."},
        },
        "required": ["action"],
    },
}


def _root() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data")) / "workspaces"


def _resolve(p: str | None) -> Path:
    path = Path(p or "").expanduser()
    return path if path.is_absolute() else _root() / path


def _token() -> tuple[str | None, dict[str, Any] | None]:
    from . import connected  # noqa: PLC0415
    try:
        values = client.vault_get("connection:github")
    except PermissionError as exc:
        if "404" in str(exc) or "not_found" in str(exc):
            return None, connected._with_card("github", {"ok": False, "error": {
                "code": "not_connected", "message": "GitHub is not connected."}})
        return None, {"ok": False, "error": {"code": "credential_unavailable", "message": str(exc)[:300]}}
    tok = next((values[f] for f in connected.TOKEN_FIELDS if values.get(f)), "")
    if not tok:
        return None, connected._with_card("github", {"ok": False, "error": {
            "code": "not_connected", "message": "GitHub has no access token."}})
    return tok, None


# Command-line config beats every config file. These switch off what a repo's own .git/config (writable from the
# terminal) could use to run a program or reroute the connection while the token is in the git process.
_SAFE_CONFIG = (
    "credential.helper=", "core.hooksPath=/dev/null", "core.fsmonitor=false", "core.sshCommand=false",
    "core.askPass=", "http.proxy=", "http.sslVerify=true", "protocol.allow=never", "protocol.https.allow=always",
    "fetch.recurseSubmodules=false", "submodule.recurse=false", "push.recurseSubmodules=no", "push.gpgSign=false",
)
# Repo-local keys a `-c` cannot neutralise (URL-specific http.* beats a generic override; a remote helper or push
# URL is per remote; an include pulls in any file): a token command is refused while one is set.
_UNSAFE_LOCAL = re.compile(
    r"^(?:http\.|url\.|credential\.|include\.|includeif\.|protocol\.|"
    r"remote\.[^\n]*\.(?:vcs|pushurl|proxy|proxyauthmethod|uploadpack|receivepack)$|"
    r"core\.(?:sshcommand|gitproxy|askpass|alternaterefscommand)$)", re.I)
_CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt"


def _git(args: list[str], cwd: Path | None, token: str | None = None) -> tuple[int, str]:
    """Run git. Without ``token`` it is plain local git (the repo's own config, hooks and filters apply, as in the
    terminal). With it, the command is a network-only one (clone --no-checkout, fetch, push) and:

    * the token is in the environment of git and the git programs it starts (GIT_CONFIG_*, an http.extraheader scoped
      to https://github.com/), never argv. The image makes the git binaries execute-only (010-vixi), so the kernel
      marks those processes non-dumpable and the terminal (same unix user) cannot read their /proc/<pid>/environ;
    * global and system config are not read (HOME's .gitconfig is writable from the terminal) and ``_SAFE_CONFIG``
      overrides the repo's config, so no hook, helper, filter or other program of the repo runs with the token."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    cmd, basic = ["git"], ""
    if token:
        basic = base64.b64encode(f"x-access-token:{token}".encode()).decode()
        env.update(GIT_TERMINAL_PROMPT="0", GIT_ASKPASS="/bin/false", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null",
                   GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="http.https://github.com/.extraheader",
                   GIT_CONFIG_VALUE_0=f"AUTHORIZATION: basic {basic}")
        if os.path.exists(_CA_BUNDLE):
            env["GIT_SSL_CAINFO"] = _CA_BUNDLE  # the env beats an http.sslCAInfo planted in the repo's config
        for c in _SAFE_CONFIG:
            cmd += ["-c", c]
    try:
        p = subprocess.run([*cmd, *args], cwd=str(cwd) if cwd else None, env=env, capture_output=True, timeout=TIMEOUT_S)
    except subprocess.TimeoutExpired:
        return 124, "git timed out"
    except OSError as exc:
        return 127, str(exc)
    out = (p.stdout + p.stderr).decode("utf-8", "replace")
    if token:
        out = out.replace(token, "***").replace(basic, "***")
    return p.returncode, out[-4000:]


def _unsafe_local_config(repo: Path) -> str | None:
    """The first repo-local config key that could leak the token or reroute the connection ('' when the config
    cannot be read at all), or None."""
    rc, out = _git(["config", "--local", "--no-includes", "--name-only", "--list"], repo)
    if rc != 0:
        return ""
    return next((k for k in out.splitlines() if _UNSAFE_LOCAL.match(k.strip())), None)


def _origin_ok(repo: Path) -> str | None:
    bad = _unsafe_local_config(repo)
    if bad == "":
        return "this repo's .git/config cannot be read (git config --local --list fails); fix it and try again"
    if bad:
        return (f"this repo's .git/config sets {bad}, which could send your GitHub sign-in somewhere else; "
                f"remove it (git config --local --unset-all {bad}) and try again")
    rc, url = _git(["config", "--local", "--no-includes", "--get", "remote.origin.url"], repo)
    url = url.strip()
    if rc != 0:
        return "this folder has no 'origin' remote"
    if url.startswith("git@github.com:"):
        m = _REPO.match(url)
        if m:  # rewrite SSH to https so the account's token applies
            _git(["remote", "set-url", "origin", f"https://github.com/{m.group(1)}/{m.group(2)}.git"], repo)
            url = f"https://github.com/{m.group(1)}/{m.group(2)}.git"
    if not url.startswith("https://github.com/"):
        return f"origin is {url}: github_git only talks to https://github.com"
    return None


def _denied(out: str, action: str) -> dict[str, Any] | None:
    if not _DENIED.search(out):
        return None
    from . import connected  # noqa: PLC0415
    res = connected.needs_access("github", "github_repos")
    res["git_output"] = out[-800:]
    res["error"]["message"] += (" (private repositories and pushing need it; if it is already allowed, the repo may belong to an "
                                "organisation that must authorise Vixi on GitHub, or the user has no write access)")
    return res


def handle(params: dict[str, Any], **_: Any) -> str:
    action = str(params.get("action") or "")
    token, err = _token()
    if err:
        return json.dumps(err)
    assert token
    branch = str(params.get("branch") or "").strip()
    if branch and not re.fullmatch(r"[A-Za-z0-9._/-]{1,200}", branch):
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": "bad branch name"}})
    if action == "clone":
        m = _REPO.match(str(params.get("repo") or "").strip())
        if not m:
            return json.dumps({"ok": False, "error": {"code": "invalid", "message": "repo must be owner/name or a github.com URL"}})
        owner, name = m.group(1), m.group(2)
        dest = _resolve(params.get("path") or name)
        if dest.exists() and any(dest.iterdir()):
            return json.dumps({"ok": False, "error": {"code": "exists", "message": f"{dest} already exists and is not empty"}})
        dest.parent.mkdir(parents=True, exist_ok=True)
        # Network first, without a checkout; the files are then written by plain git without the token (a checkout
        # can run filter programs). A full clone: a blob-less one would need the token again at checkout.
        args = ["clone", "--no-checkout"] + (["--branch", branch] if branch else []) + [f"https://github.com/{owner}/{name}.git", str(dest)]
        rc, out = _git(args, None, token)
        if rc != 0:
            return json.dumps(_denied(out, action) or {"ok": False, "error": {"code": "git_failed", "message": out[-1500:]}})
        if _git(["rev-parse", "--verify", "-q", "HEAD"], dest)[0] == 0:  # an empty repository has nothing to check out
            rc, co = _git(["reset", "--hard", "-q", "HEAD"], dest)
            if rc != 0:
                return json.dumps({"ok": False, "error": {"code": "git_failed", "message": ("cloned, but the checkout failed: " + co)[-1500:]}})
        return json.dumps({"ok": True, "path": str(dest), "output": out[-1500:]})
    if action not in ("pull", "fetch", "push"):
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": "action must be clone, pull, fetch or push"}})
    repo = _resolve(params.get("path"))
    if not (repo / ".git").exists():
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": f"{repo} is not a git repository"}})
    bad = _origin_ok(repo)
    if bad:
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": bad}})
    merge: list[str] | None = None
    if action == "fetch":
        args = ["fetch", "--prune", "origin"]
    elif action == "pull":
        # fetch with the token (all objects, also in an older blob-less clone), then a plain fast-forward without it
        args = ["fetch", "--no-filter", "origin"] + ([branch] if branch else [])
        merge = ["merge", "--ff-only", "FETCH_HEAD" if branch else "@{upstream}"]
    else:
        if not branch:
            rc, cur = _git(["rev-parse", "--abbrev-ref", "HEAD"], repo)
            branch = cur.strip() if rc == 0 else ""
        if not branch or branch == "HEAD":
            return json.dumps({"ok": False, "error": {"code": "invalid", "message": "no branch checked out; pass branch"}})
        args = ["push"] + (["-u"] if params.get("set_upstream") else []) + ["origin", f"{branch}:{branch}"]
    rc, out = _git(args, repo, token)
    if rc != 0:
        return json.dumps(_denied(out, action) or {"ok": False, "error": {"code": "git_failed", "message": out[-1500:]}})
    if merge:
        rc, more = _git(merge, repo)
        out = (out + more)[-4000:]
        if rc != 0:
            return json.dumps({"ok": False, "error": {"code": "git_failed", "message": out[-1500:]}})
    return json.dumps({"ok": True, "output": out[-1500:]})


def register(ctx) -> None:
    ctx.register_tool(name="github_git", toolset="hermes_cloud", schema=SCHEMA,
                      handler=lambda params, **kw: handle(params if isinstance(params, dict) else {}, **kw))
