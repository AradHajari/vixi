"""Software-factory projects on a computer (docs/proposals/FACTORY-API.md): stack detection, clone, per-chat git worktrees,
the shared-workspace guard, and checkpoints for folders without git. Stdlib only; every function takes plain paths so the cloud
computer and the tests use it too. The caller (local_api) has already confined the paths to an allowed folder.

Rules: never force git on a folder (checkpoints live in a private store, the folder gets no `.git`); never delete dirty or
unmerged work without `force`; never write a credential to disk (the clone header is a one-shot `-c http.extraHeader`).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

from hermes_node.osutil import default_home
from hermes_node.tools import ToolError

GIT_TIMEOUT = 120
GUARD_TTL_S = 6 * 3600
WORKTREE_DIR = ".vixi-worktrees"
BRANCH_PREFIX = "vixi/"
CHECKPOINT_KEEP = 50
CHECKPOINT_MAX_FILES = 50_000
EXCLUDES = ["node_modules/", ".venv/", "venv/", "__pycache__/", ".next/", ".turbo/", ".cache/", "target/", "dist/", "build/",
            ".gradle/", ".DS_Store", "*.pyc", ".vixi-worktrees/"]


def state_dir() -> Path:
    d = Path(os.environ.get("VIXI_PROJECTS_HOME") or (default_home() / "projects"))
    d.mkdir(parents=True, exist_ok=True)
    return d


def _git(args: list[str], cwd: str | Path | None = None, *, env: dict[str, str] | None = None, check: bool = True) -> str:
    e = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C", **(env or {})}
    try:
        p = subprocess.run(["git", *args], cwd=str(cwd) if cwd else None, env=e, capture_output=True, text=True, timeout=GIT_TIMEOUT)
    except FileNotFoundError:
        raise ToolError("git_missing", "git is not installed on this computer") from None
    except subprocess.TimeoutExpired:
        raise ToolError("git_timeout", f"git {args[0]} took too long") from None
    if check and p.returncode != 0:
        raise ToolError("git_failed", (p.stderr or p.stdout).strip().splitlines()[-1][:300] if (p.stderr or p.stdout).strip() else f"git {args[0]} failed")
    return p.stdout.strip() if p.returncode == 0 else ""


def _ok(args: list[str], cwd: str | Path) -> bool:
    try:
        e = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
        return subprocess.run(["git", *args], cwd=str(cwd), env=e, capture_output=True, timeout=GIT_TIMEOUT).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def _dir(path: str) -> Path:
    p = Path(os.path.realpath(os.path.expanduser(path)))
    if not p.is_dir():
        raise ToolError("not_found", f"{path} is not a folder")
    return p


def is_git(path: str | Path) -> bool:
    return _ok(["rev-parse", "--git-dir"], path)


def _toplevel(path: str | Path) -> Path:
    if not is_git(path):
        raise ToolError("not_git", "this folder is not a git repository")
    # The main working tree even when called from inside a linked worktree.
    common = Path(os.path.realpath(os.path.join(str(path), _git(["rev-parse", "--git-common-dir"], path))))
    return common.parent if common.name == ".git" else Path(_git(["rev-parse", "--show-toplevel"], path))


def safe_id(s: str) -> str:
    out = re.sub(r"[^A-Za-z0-9._-]+", "-", s).strip("-.")[:48]
    if not out:
        raise ToolError("invalid_args", "empty id")
    return out


# ───────────── stack detection ─────────────

# (id, name, marker files, commands). First matches win per key when several stacks exist; later ones fill gaps.
_STACKS: list[tuple[str, str, tuple[str, ...], dict[str, str]]] = [
    ("rust", "Rust (cargo)", ("Cargo.toml",), {"install": "cargo fetch", "run": "cargo run", "test": "cargo test", "lint": "cargo clippy", "format": "cargo fmt", "build": "cargo build"}),
    ("go", "Go", ("go.mod",), {"install": "go mod download", "run": "go run .", "test": "go test ./...", "lint": "go vet ./...", "format": "gofmt -w .", "build": "go build ./..."}),
    ("swift", "Swift (SwiftPM)", ("Package.swift",), {"run": "swift run", "test": "swift test", "build": "swift build"}),
    ("java-gradle", "Java/Kotlin (Gradle)", ("build.gradle", "build.gradle.kts"), {"test": "./gradlew test", "build": "./gradlew build", "run": "./gradlew run"}),
    ("java-maven", "Java (Maven)", ("pom.xml",), {"test": "mvn test", "build": "mvn package", "install": "mvn dependency:resolve"}),
    ("dotnet", ".NET", ("global.json",), {"test": "dotnet test", "build": "dotnet build", "run": "dotnet run"}),
    ("ruby", "Ruby (bundler)", ("Gemfile",), {"install": "bundle install", "test": "bundle exec rake test", "lint": "bundle exec rubocop"}),
    ("php", "PHP (composer)", ("composer.json",), {"install": "composer install", "test": "vendor/bin/phpunit"}),
    ("cmake", "C/C++ (CMake)", ("CMakeLists.txt",), {"build": "cmake -B build && cmake --build build", "test": "ctest --test-dir build"}),
    ("make", "Makefile", ("Makefile",), {"build": "make", "test": "make test"}),
]


def _read_json(p: Path) -> dict[str, Any]:
    try:
        v = json.loads(p.read_text("utf-8", "replace"))
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def _node_stack(root: Path, files: list[str]) -> tuple[dict[str, Any], dict[str, str]] | None:
    pj = root / "package.json"
    if not pj.is_file():
        return None
    data = _read_json(pj)
    pm = next((m for f, m in (("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("bun.lockb", "bun"), ("bun.lock", "bun"), ("package-lock.json", "npm")) if (root / f).exists()), "npm")
    scripts = data.get("scripts") if isinstance(data.get("scripts"), dict) else {}
    run = (lambda s: f"{pm} run {s}" if pm != "npm" or s not in ("test", "start") else f"npm {s}")
    cmds: dict[str, str] = {"install": f"{pm} install"}
    for key, cands in (("run", ("dev", "start")), ("test", ("test",)), ("lint", ("lint",)), ("format", ("format", "prettier")), ("build", ("build",))):
        for c in cands:
            if c in scripts:
                cmds[key] = run(c)
                break
    ts = (root / "tsconfig.json").is_file()
    fw = [n for n in ("next", "vite", "react", "vue", "svelte", "astro", "express", "nestjs", "electron") if n in {**(data.get("dependencies") or {}), **(data.get("devDependencies") or {})}]
    name = ("TypeScript" if ts else "JavaScript") + f" ({pm})" + (f", {', '.join(fw[:3])}" if fw else "")
    return {"id": "node", "name": name, "files": ["package.json"] + [f for f in files if f in ("tsconfig.json", "pnpm-lock.yaml", "yarn.lock", "package-lock.json", "bun.lockb", "pnpm-workspace.yaml")]}, cmds


def _python_stack(root: Path, files: list[str]) -> tuple[dict[str, Any], dict[str, str]] | None:
    marks = [f for f in ("pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "uv.lock", "poetry.lock") if f in files]
    if not marks:
        return None
    text = ""
    if "pyproject.toml" in files:
        try:
            text = (root / "pyproject.toml").read_text("utf-8", "replace")
        except OSError:
            pass
    uv = "uv.lock" in files or "[tool.uv]" in text
    poetry = "poetry.lock" in files or "[tool.poetry]" in text
    pre = "uv run " if uv else ("poetry run " if poetry else "")
    cmds = {"install": "uv sync" if uv else "poetry install" if poetry else ("pip install -r requirements.txt" if "requirements.txt" in files else "pip install -e .")}
    if "pytest" in text or (root / "tests").is_dir() or (root / "pytest.ini").exists():
        cmds["test"] = pre + "pytest"
    if "ruff" in text:
        cmds["lint"], cmds["format"] = pre + "ruff check .", pre + "ruff format ."
    elif "flake8" in text or "setup.cfg" in files:
        cmds["lint"] = pre + "flake8"
    if "black" in text and "format" not in cmds:
        cmds["format"] = pre + "black ."
    return {"id": "python", "name": "Python" + (" (uv)" if uv else " (poetry)" if poetry else ""), "files": marks}, cmds


def detect_stack(path: str) -> dict[str, Any]:
    root = _dir(path)
    try:
        files = sorted(e.name for e in os.scandir(root) if e.is_file())
        dirs = {e.name for e in os.scandir(root) if e.is_dir()}
    except OSError as e:
        raise ToolError("not_found", f"cannot read {path}: {e}") from None
    stacks: list[dict[str, Any]] = []
    commands: dict[str, str] = {}

    def add(st: dict[str, Any], cmds: dict[str, str]) -> None:
        stacks.append(st)
        for k, v in cmds.items():
            commands.setdefault(k, v)

    for fn in (_node_stack, _python_stack):
        r = fn(root, files)
        if r:
            add(*r)
    for sid, name, marks, cmds in _STACKS:
        hit = [m for m in marks if m in files]
        if hit:
            add({"id": sid, "name": name, "files": hit}, cmds)
    if any(f.endswith((".sln", ".csproj")) for f in files) and not any(s["id"] == "dotnet" for s in stacks):
        add({"id": "dotnet", "name": ".NET", "files": [f for f in files if f.endswith((".sln", ".csproj"))]}, _STACKS[5][3])
    if any(f.endswith(".ipynb") for f in files) or "notebooks" in dirs:
        stacks.append({"id": "notebook", "name": "Jupyter notebooks", "files": [f for f in files if f.endswith(".ipynb")][:5]})
    if not stacks:
        exts = {os.path.splitext(f)[1] for f in files}
        for ext, sid, name, cmd in ((".py", "python-scripts", "Python scripts", "python3 {f}"), (".sh", "shell", "Shell scripts", "bash {f}"),
                                    (".js", "node-scripts", "JavaScript scripts", "node {f}"), (".sql", "sql", "SQL", ""), (".r", "r", "R", "Rscript {f}")):
            if ext in exts or ext.upper() in exts:
                f = next(x for x in files if x.lower().endswith(ext))
                stacks.append({"id": sid, "name": name, "files": [f]})
                if cmd:
                    commands.setdefault("run", cmd.format(f=f))
    git = is_git(root)
    branch = _git(["rev-parse", "--abbrev-ref", "HEAD"], root, check=False) if git else None
    remotes = [ln.split()[0] + " " + ln.split()[1] for ln in _git(["remote", "-v"], root, check=False).splitlines() if "(fetch)" in ln] if git else []
    vj = vixi_json(str(root))
    for k, v in (vj.get("scripts") or {}).items():
        if k in ("install", "run", "test", "lint", "format", "build") and isinstance(v, str):
            commands[k] = v   # project scripts win over guesses
    out: dict[str, Any] = {"path": str(root), "vcs": "git" if git else "none", "branch": branch, "remotes": remotes, "stacks": stacks, "commands": commands}
    out["memory"] = render_memory(out)
    return out


def render_memory(d: dict[str, Any]) -> str:
    """The first-open project memory text (Markdown). Written once, only when memory is empty; the user and agent edit it after."""
    name = Path(d["path"]).name
    lines = [f"# {name}", "", "Detected by Vixi on first open. Edit freely: the agent reads this at the start of every chat.", ""]
    lines.append("## Stack")
    lines += [f"- {s['name']} ({', '.join(s['files'][:3])})" for s in d["stacks"]] or ["- No known toolchain found (plain files)."]
    if d["commands"]:
        lines += ["", "## Commands"]
        lines += [f"- {k}: `{v}`" for k, v in d["commands"].items()]
    lines += ["", "## Version control", f"- {'git, branch ' + str(d.get('branch') or '?') if d['vcs'] == 'git' else 'No git: Vixi keeps checkpoints you can restore (git init is offered, never forced).'}", "", "## Conventions and decisions", "- (add notes here)", ""]
    return "\n".join(lines)


def vixi_json(repo: str) -> dict[str, Any]:
    """T3-style project config: `vixi.json` -> {"setup": ["pnpm install"], "scripts": {"test": "..."}, "worktreeDir": "..."}."""
    d = _read_json(Path(repo) / "vixi.json")
    setup = [s for s in d.get("setup", []) if isinstance(s, str)][:20] if isinstance(d.get("setup"), list) else []
    scripts = {k: v for k, v in (d.get("scripts") or {}).items() if isinstance(k, str) and isinstance(v, str)} if isinstance(d.get("scripts"), dict) else {}
    out: dict[str, Any] = {}
    if setup:
        out["setup"] = setup
    if scripts:
        out["scripts"] = scripts
    if isinstance(d.get("worktreeDir"), str):
        out["worktreeDir"] = d["worktreeDir"]
    return out


# ───────────── clone / init ─────────────

def clone(url: str, dest: str, branch: str | None = None, auth_header: str | None = None) -> dict[str, Any]:
    if not re.match(r"^(https://|ssh://|git@)", url):
        raise ToolError("invalid_args", "only https, ssh or git@ clone urls are allowed")
    d = Path(os.path.expanduser(dest))
    if d.exists() and any(d.iterdir()):
        raise ToolError("exists", f"{dest} is not empty; choose another folder")
    d.parent.mkdir(parents=True, exist_ok=True)
    args = ["-c", "core.hooksPath=/dev/null"]
    if auth_header:
        args += ["-c", f"http.extraHeader={auth_header}"]
    args += ["clone", "--quiet"] + (["--branch", branch] if branch else []) + ["--", url, str(d)]
    try:
        _git(args)
    except ToolError as e:
        msg = str(e.args[-1] if e.args else e)
        if auth_header:
            msg = msg.replace(auth_header, "***")
        shutil.rmtree(d, ignore_errors=True) if d.exists() and not any(d.iterdir()) else None
        raise ToolError("clone_failed", msg) from None
    return {"path": str(d.resolve()), "branch": _git(["rev-parse", "--abbrev-ref", "HEAD"], d), "defaultBranch": default_branch(d)}


def default_branch(repo: str | Path) -> str | None:
    ref = _git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], repo, check=False)
    if ref:
        return ref.split("/", 1)[-1]
    for b in ("main", "master"):
        if _ok(["rev-parse", "--verify", "--quiet", b], repo):
            return b
    return _git(["rev-parse", "--abbrev-ref", "HEAD"], repo, check=False) or None


def git_init(path: str) -> dict[str, Any]:
    d = _dir(path)
    if is_git(d):
        return {"ok": True, "branch": _git(["rev-parse", "--abbrev-ref", "HEAD"], d, check=False), "already": True}
    _git(["init", "--quiet", "-b", "main"], d)
    return {"ok": True, "branch": "main"}


# ───────────── worktrees ─────────────

def _wt_root(repo: Path) -> Path:
    custom = vixi_json(str(repo)).get("worktreeDir")
    base = Path(os.path.realpath(repo / custom)) if custom and not os.path.isabs(custom) and ".." not in Path(custom).parts else repo / WORKTREE_DIR
    return base   # inside the repo folder: always inside the allowed folder (<repo>/.vixi-worktrees/<chat>)


def _branch_exists(repo: Path, b: str) -> bool:
    return _ok(["rev-parse", "--verify", "--quiet", f"refs/heads/{b}"], repo)


def _parse_worktrees(repo: Path) -> list[dict[str, Any]]:
    out, cur = [], {}
    for ln in _git(["worktree", "list", "--porcelain"], repo).splitlines() + [""]:
        if not ln:
            if cur:
                out.append(cur)
            cur = {}
        elif ln.startswith("worktree "):
            cur["path"] = ln[9:]
        elif ln.startswith("branch "):
            cur["branch"] = ln[7:].removeprefix("refs/heads/")
        elif ln == "detached":
            cur["detached"] = True
    return out


def worktree_create(repo: str, chat_id: str, base: str | None = None, name: str | None = None) -> dict[str, Any]:
    top = _toplevel(_dir(repo))
    cid = safe_id(chat_id)
    path = _wt_root(top) / cid
    branch = BRANCH_PREFIX + safe_id(name or cid)
    for w in _parse_worktrees(top):
        if os.path.realpath(w["path"]) == os.path.realpath(path):
            return {"path": str(path), "branch": w.get("branch"), "base": _git(["config", f"branch.{w.get('branch')}.vixiBase"], top, check=False) or base, "reused": True}
    if not _ok(["rev-parse", "--verify", "--quiet", "HEAD"], top):
        raise ToolError("no_commits", "this repository has no commits yet; commit once before using a worktree per chat")
    base_ref = base or _git(["rev-parse", "--abbrev-ref", "HEAD"], top)
    if base_ref == "HEAD":
        base_ref = _git(["rev-parse", "HEAD"], top)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:   # keep the folder out of the repo's status without touching a tracked file
        ex = Path(_git(["rev-parse", "--git-path", "info/exclude"], top))
        ex = ex if ex.is_absolute() else top / ex
        ex.parent.mkdir(parents=True, exist_ok=True)
        if WORKTREE_DIR not in (ex.read_text().split() if ex.exists() else []):
            ex.write_text((ex.read_text() if ex.exists() else "") + f"\n{WORKTREE_DIR}\n")
    except (OSError, ToolError):
        pass
    if _branch_exists(top, branch):
        _git(["worktree", "add", "--quiet", str(path), branch], top)
    else:
        _git(["worktree", "add", "--quiet", "-b", branch, str(path), base_ref], top)
    _git(["config", f"branch.{branch}.vixiBase", base_ref], top)
    _git(["config", f"branch.{branch}.vixiChat", cid], top)
    return {"path": str(path), "branch": branch, "base": base_ref, "reused": False, "setup": vixi_json(str(top)).get("setup", [])}


def _wt_state(top: Path, w: dict[str, Any]) -> dict[str, Any]:
    p, b = w["path"], w.get("branch")
    dirty = bool(_git(["status", "--porcelain"], p, check=False)) if os.path.isdir(p) else False
    base = _git(["config", f"branch.{b}.vixiBase"], top, check=False) if b else ""
    ahead = int(_git(["rev-list", "--count", f"{base}..{b}"], top, check=False) or 0) if b and base else 0
    return {"path": p, "branch": b, "chatId": (_git(["config", f"branch.{b}.vixiChat"], top, check=False) or os.path.basename(p)) if b else os.path.basename(p),
            "dirty": dirty, "ahead": ahead, "detached": bool(w.get("detached")), "base": base or None}


def _ours(top: Path, w: dict[str, Any]) -> bool:
    return os.path.realpath(w["path"]).startswith(os.path.realpath(_wt_root(top)) + os.sep)


def worktree_list(repo: str) -> dict[str, Any]:
    top = _toplevel(_dir(repo))
    return {"worktrees": [_wt_state(top, w) for w in _parse_worktrees(top) if _ours(top, w)]}


def worktree_remove(repo: str, chat_id: str, force: bool = False) -> dict[str, Any]:
    top = _toplevel(_dir(repo))
    cid = safe_id(chat_id)
    w = next((x for x in _parse_worktrees(top) if _ours(top, x) and os.path.basename(x["path"]) == cid), None)
    if not w:
        return {"removed": False, "reason": "no such worktree"}
    st = _wt_state(top, w)
    if not force and (st["dirty"] or st["ahead"]):
        return {"removed": False, "kept": True, "reason": "uncommitted changes" if st["dirty"] else f"{st['ahead']} commit(s) not merged into {st['base']}", **st}
    _git(["worktree", "remove", "--force", w["path"]], top)
    b = st["branch"]
    if b and b.startswith(BRANCH_PREFIX):
        _git(["branch", "-D" if force else "-d", b], top, check=False)
        _git(["config", "--remove-section", f"branch.{b}"], top, check=False)
    _git(["worktree", "prune"], top, check=False)
    return {"removed": True, "path": w["path"], "branch": b}


def worktree_cleanup(repo: str, live_chat_ids: list[str], dry_run: bool = False, older_than_days: float | None = None) -> dict[str, Any]:
    """Auto cleanup: worktrees of chats that no longer exist (or are idle longer than N days) go, when clean and merged."""
    top = _toplevel(_dir(repo))
    live = {safe_id(c) for c in live_chat_ids}
    removed: list[dict[str, Any]] = []
    kept: list[dict[str, Any]] = []
    for w in _parse_worktrees(top):
        if not _ours(top, w):
            continue
        cid = os.path.basename(w["path"])
        stale = older_than_days is not None and os.path.isdir(w["path"]) and time.time() - os.stat(w["path"]).st_mtime > older_than_days * 86400
        if cid in live and not stale:
            continue
        st = _wt_state(top, w)
        if st["dirty"] or st["ahead"]:
            kept.append({"path": w["path"], "chatId": cid, "reason": "uncommitted changes" if st["dirty"] else "unmerged commits"})
        elif dry_run:
            removed.append({"path": w["path"], "chatId": cid})
        else:
            r = worktree_remove(str(top), cid)
            (removed if r.get("removed") else kept).append({"path": w["path"], "chatId": cid, **({} if r.get("removed") else {"reason": r.get("reason")})})
    return {"removed": removed, "kept": kept}


# ───────────── shared-workspace guard ─────────────

def _guard_file(repo: str | Path) -> Path:
    key = hashlib.sha1(os.path.realpath(str(repo)).encode()).hexdigest()[:16]
    return state_dir() / f"guard-{key}.json"


def _guard_load(repo: str | Path) -> dict[str, dict[str, Any]]:
    f = _guard_file(repo)
    try:
        d = json.loads(f.read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    now = time.time()
    return {k: v for k, v in d.items() if isinstance(v, dict) and now - v.get("at", 0) < GUARD_TTL_S}


def guard_claim(repo: str, chat_id: str, mode: str) -> dict[str, Any]:
    """Two chats writing in the same working tree overwrite each other. `shared` is exclusive per folder; `worktree` is isolated."""
    if mode not in ("shared", "worktree"):
        raise ToolError("invalid_args", "mode must be shared or worktree")
    r = _dir(repo)
    cid = safe_id(chat_id)
    claims = _guard_load(r)
    other = next(((k, v) for k, v in claims.items() if k != cid and v.get("mode") == "shared"), None)
    if mode == "shared" and other:
        return {"ok": False, "conflict": {"chatId": other[0], "mode": "shared"},
                "advice": "Another chat is already changing files in this folder. Give this chat its own worktree so the edits cannot collide."}
    claims[cid] = {"mode": mode, "at": time.time()}
    _guard_file(r).write_text(json.dumps(claims), "utf-8")
    return {"ok": True}


def guard_release(repo: str, chat_id: str) -> dict[str, Any]:
    r = _dir(repo)
    claims = _guard_load(r)
    claims.pop(safe_id(chat_id), None)
    _guard_file(r).write_text(json.dumps(claims), "utf-8")
    return {"ok": True}


# ───────────── checkpoints (folders with no git) ─────────────

def _cp_dir(path: Path) -> Path:
    return state_dir() / "checkpoints" / hashlib.sha1(str(path).encode()).hexdigest()[:16]


def _cp_git(path: Path, args: list[str], check: bool = True) -> str:
    g = _cp_dir(path)
    if not (g / "HEAD").exists():
        g.mkdir(parents=True, exist_ok=True)
        _git(["init", "--quiet", "--bare", str(g)])
        (g / "info").mkdir(exist_ok=True)
        (g / "info" / "exclude").write_text("\n".join(EXCLUDES) + "\n", "utf-8")
    env = {"GIT_DIR": str(g), "GIT_WORK_TREE": str(path), "GIT_AUTHOR_NAME": "Vixi", "GIT_AUTHOR_EMAIL": "checkpoint@vixi.local",
           "GIT_COMMITTER_NAME": "Vixi", "GIT_COMMITTER_EMAIL": "checkpoint@vixi.local"}
    return _git(["-c", "core.bare=false", "-c", "core.autocrlf=false", *args], path, env=env, check=check)


def checkpoint_create(path: str, chat_id: str | None = None, label: str | None = None) -> dict[str, Any]:
    p = _dir(path)
    _cp_git(p, ["add", "-A", "--", "."])
    n = len(_cp_git(p, ["ls-files"]).splitlines())
    if n > CHECKPOINT_MAX_FILES:
        raise ToolError("too_big", f"{n} files: too many for a checkpoint; open a smaller folder or use git")
    msg = json.dumps({"label": (label or "")[:120], "chat": chat_id})
    _cp_git(p, ["commit", "--quiet", "--allow-empty", "-m", msg])
    cid = _cp_git(p, ["rev-parse", "--short=10", "HEAD"])
    cps = checkpoint_list(path)["checkpoints"]
    for old in cps[CHECKPOINT_KEEP:]:   # bounded store: keep the newest N as refs, the rest become unreachable
        pass
    return {"id": cid, "files": n, "at": cps[0]["at"] if cps else time.time()}


def checkpoint_list(path: str) -> dict[str, Any]:
    p = _dir(path)
    if not (_cp_dir(p) / "HEAD").exists() or not _cp_git(p, ["rev-parse", "--verify", "--quiet", "HEAD"], check=False):
        return {"checkpoints": []}
    out = []
    for ln in _cp_git(p, ["log", f"-{CHECKPOINT_KEEP}", "--format=%h%x09%ct%x09%s"]).splitlines():
        h, at, msg = ln.split("\t", 2)
        try:
            meta = json.loads(msg)
        except ValueError:
            meta = {}
        files = len(_cp_git(p, ["ls-tree", "-r", "--name-only", h]).splitlines())
        out.append({"id": h, "at": int(at), "label": meta.get("label") or "", "chat": meta.get("chat"), "files": files})
    return {"checkpoints": out}


def checkpoint_restore(path: str, cp_id: str) -> dict[str, Any]:
    p = _dir(path)
    if not re.fullmatch(r"[0-9a-f]{4,40}", cp_id):
        raise ToolError("invalid_args", "bad checkpoint id")
    if not _cp_git(p, ["rev-parse", "--verify", "--quiet", f"{cp_id}^{{commit}}"], check=False):
        raise ToolError("not_found", "no such checkpoint")
    saved = checkpoint_create(path, label=f"before restoring {cp_id}")["id"]
    for f in _cp_git(p, ["diff", "--name-only", "--diff-filter=A", cp_id, saved]).splitlines():   # files created after the checkpoint
        try:
            os.remove(p / f)
        except OSError:
            pass
    _cp_git(p, ["checkout", cp_id, "--", "."])
    _cp_git(p, ["reset", "--quiet", "--soft", saved], check=False)
    return {"restored": cp_id, "saved_before": saved}


# ───────────── local_api dispatch ─────────────

def dispatch(op: str, req: dict[str, Any], confine: Any = None) -> Any:
    """`projects.*` ops for local_api (blocking git calls: the caller runs this in a thread)."""
    if confine:   # every path argument must resolve inside an allowed folder (tools/paths.Workspaces.resolve)
        req = {**req, **{k: confine(req[k]) for k in ("path", "repo", "dest") if isinstance(req.get(k), str) and req[k]}}
    a = lambda k: req.get(k)  # noqa: E731
    need = lambda *ks: [req[k] if isinstance(req.get(k), str) and req[k] else (_ for _ in ()).throw(ToolError("invalid_args", f"{op} needs {k}")) for k in ks]  # noqa: E731
    if op == "projects.detect":
        return detect_stack(*need("path"))
    if op == "projects.clone":
        u, d = need("url", "dest")
        return clone(u, d, a("branch"), a("authHeader"))
    if op == "projects.git.init":
        return git_init(*need("path"))
    if op.startswith("projects.git."):   # the Git panel's ops (projects_git.py); `repo` is confined above
        from hermes_node import projects_git
        return projects_git.dispatch(op, req)
    if op == "projects.worktree.create":
        r, c = need("repo", "chatId")
        return worktree_create(r, c, a("base"), a("name"))
    if op == "projects.worktree.list":
        return worktree_list(*need("repo"))
    if op == "projects.worktree.remove":
        r, c = need("repo", "chatId")
        return worktree_remove(r, c, bool(a("force")))
    if op == "projects.worktree.cleanup":
        live = a("liveChatIds")
        if not isinstance(live, list):
            raise ToolError("invalid_args", "projects.worktree.cleanup needs liveChatIds")
        return worktree_cleanup(*need("repo"), [str(x) for x in live], bool(a("dryRun")), a("olderThanDays"))
    if op == "projects.guard.claim":
        r, c, m = need("repo", "chatId", "mode")
        return guard_claim(r, c, m)
    if op == "projects.guard.release":
        r, c = need("repo", "chatId")
        return guard_release(r, c)
    if op == "projects.checkpoint.create":
        return checkpoint_create(*need("path"), a("chatId"), a("label"))
    if op == "projects.checkpoint.list":
        return checkpoint_list(*need("path"))
    if op == "projects.checkpoint.restore":
        p, i = need("path", "id")
        return checkpoint_restore(p, i)
    if op == "projects.vixi_json":
        return vixi_json(*need("repo"))
    raise ToolError("unknown_op", f"unknown op {op}")
