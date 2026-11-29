"""File change history per chat: the last ``KEEP`` turns that changed files, each undoable / redoable (docs/CODING.md).

Shared by the gateway plugin (hooks: snapshot before the first file-changing tool call of a turn, again when the turn
ends) and the sidecar (``/hermes-cloud/sessions/:id/changes`` routes: list, diff, undo, redo). Stdlib + the git binary.

Snapshots are built by walking the tracked root ourselves (pruning ``.git`` and heavy folders) and writing blobs into a
shadow git store with its own index, so projects with their own ``.git`` are captured file by file and their git state
is never touched (``git add`` would record a nested repository as one gitlink). A stat cache keeps a walk to the files
that changed since the last snapshot. Files written by ``write_file`` / ``patch`` outside the root are captured
individually (before blob at the call, after blob at the end).

Records live in ``<store>/sessions/<sid>.json``; refs ``refs/vixi/<cid>/{before,after}`` keep their trees and blobs
alive until the record is dropped. Everything runs under one flock (gateway threads, several chats, the sidecar).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import secrets
import stat
import subprocess
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

log = logging.getLogger("hermes_cloud.changes")

KEEP = 5                         # turns with file changes kept per chat
MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_FILES = 40_000               # a bigger tree is not tracked (the record says so)
MAX_LISTED = 200                 # files listed per record
DIFF_CAP = 200 * 1024
USER_TEXT_MAX = 4000
GIT_TIMEOUT = 60.0
SKIP_DIRS = frozenset({
    ".git", "node_modules", ".venv", "venv", "__pycache__", ".next", ".turbo", ".cache", "target", ".gradle", "dist",
    "build", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".tox", ".parcel-cache", ".svelte-kit", ".nuxt", ".expo",
    ".pnpm-store", ".yarn", "coverage", ".idea", ".DS_Store",
})
SKIP_SUFFIXES = (".pyc", ".pyo", ".swp", ".tmp")
#: tools that may change files; the first one of a turn takes the "before" snapshot
MUTATING = frozenset({
    "write_file", "patch", "terminal", "execute_code", "delegate_task", "office_edit", "file_convert",
    "document_create", "spreadsheet_create", "node_put_file", "process_manage", "file_changes",
})
_ID = re.compile(r"^c_[0-9a-z_]{4,64}$")


def home() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data"))


def root() -> Path:
    return Path(os.environ.get("VIXI_CHANGES_ROOT") or (home() / "workspaces"))


def store() -> Path:
    return Path(os.environ.get("VIXI_CHANGES_STORE") or (home() / ".hermes-cloud" / "changes"))


def _sid_file(sid: str) -> Path:
    return store() / "sessions" / (hashlib.sha1(sid.encode()).hexdigest()[:20] + ".json")


# ------------------------------------------------------------------------------------------------------ git plumbing
_tlock = threading.RLock()


@contextmanager
def locked() -> Iterator[None]:
    """One writer at a time across threads and processes (gateway + sidecar)."""
    s = store()
    s.mkdir(parents=True, exist_ok=True)
    with _tlock:
        with open(s / "lock", "a+") as fh:
            _flock(fh, True)
            try:
                yield
            finally:
                _flock(fh, False)


def _flock(fh: Any, lock: bool) -> None:
    """flock on POSIX; on Windows (desktop runner) a blocking msvcrt lock on the first byte."""
    try:
        import fcntl  # noqa: PLC0415
    except ImportError:
        import msvcrt  # noqa: PLC0415
        fh.seek(0)
        while True:
            try:
                msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK if lock else msvcrt.LK_UNLCK, 1)
                return
            except OSError:
                if not lock:
                    return
                time.sleep(0.05)
    fcntl.flock(fh, fcntl.LOCK_EX if lock else fcntl.LOCK_UN)


def _env(index: Path | None = None) -> dict[str, str]:
    e = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    e.update(GIT_DIR=str(store() / "git"), GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0",
             GIT_AUTHOR_NAME="Vixi", GIT_AUTHOR_EMAIL="vixi@localhost", GIT_COMMITTER_NAME="Vixi",
             GIT_COMMITTER_EMAIL="vixi@localhost")
    if index is not None:
        e["GIT_INDEX_FILE"] = str(index)
    return e


def git(*args: str, input: bytes | None = None, index: Path | None = None, check: bool = True) -> bytes:
    p = subprocess.run(["git", *args], input=input, capture_output=True, env=_env(index), timeout=GIT_TIMEOUT)
    if check and p.returncode != 0:
        raise RuntimeError(f"git {args[0]}: {p.stderr.decode('utf-8', 'replace').strip()[:300]}")
    return p.stdout


def _init() -> None:
    g = store() / "git"
    if (g / "HEAD").exists():
        # git only treats the directory as a repository while refs/ exists, and a sweep of empty folders on a computer
        # removes the empty refs/ of this object-only store ("fatal: not a git repository" on every snapshot).
        for sub in ("refs/heads", "refs/tags"):
            (g / sub).mkdir(parents=True, exist_ok=True)
        return
    g.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q", "--bare", str(g)], check=True, capture_output=True, timeout=GIT_TIMEOUT,
                   env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")})
    git("config", "core.autocrlf", "false")
    git("config", "gc.auto", "0")


def hash_file(path: Path, write: bool = False) -> str | None:
    """Blob id of a file (None when it is missing or not a regular file)."""
    try:
        if not path.is_file() or path.is_symlink():
            return None
    except OSError:
        return None
    args = ["hash-object", "--no-filters"] + (["-w"] if write else []) + ["--", str(path)]
    try:
        return git(*args).decode().strip() or None
    except (RuntimeError, subprocess.TimeoutExpired):
        return None


# ------------------------------------------------------------------------------------------------------ snapshots
def _walk(base: Path) -> tuple[dict[str, tuple[int, int, int]], bool]:
    """{relpath: (mtime_ns, size, exec)} of trackable files, and whether the tree was too big."""
    out: dict[str, tuple[int, int, int]] = {}
    if not base.is_dir():
        return out, False
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not os.path.islink(os.path.join(dirpath, d))]
        for f in filenames:
            if f in SKIP_DIRS or f.endswith(SKIP_SUFFIXES):
                continue
            full = os.path.join(dirpath, f)
            try:
                st = os.lstat(full)
            except OSError:
                continue
            if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_FILE_BYTES:
                continue
            rel = os.path.relpath(full, base)
            out[rel] = (st.st_mtime_ns, st.st_size, 1 if st.st_mode & 0o111 else 0)
            if len(out) > MAX_FILES:
                return out, True
    return out, False


def snapshot() -> dict[str, Any]:
    """Write the tracked root into the store; ``{"tree": id}`` or ``{"error": why}``. Call under ``locked()``."""
    _init()
    base = root()
    files, too_big = _walk(base)
    if too_big:
        return {"error": "too_many_files"}
    cache_p = store() / "statcache.json"
    try:
        cache = json.loads(cache_p.read_text())
    except (OSError, ValueError):
        cache = {}
    entries: dict[str, tuple[str, int]] = {}
    todo: list[str] = []
    for rel, (mt, size, ex) in files.items():
        c = cache.get(rel)
        if c and c[0] == mt and c[1] == size and c[3] == ex:
            entries[rel] = (c[2], ex)
        else:
            todo.append(rel)
    if todo:
        out = git("hash-object", "-w", "--no-filters", "--stdin-paths",
                  input="\n".join(str(base / r) for r in todo).encode()).decode().split()
        if len(out) != len(todo):
            return {"error": "hash_failed"}
        for rel, sha in zip(todo, out):
            entries[rel] = (sha, files[rel][2])
    new_cache = {rel: [files[rel][0], files[rel][1], sha, ex] for rel, (sha, ex) in entries.items()}
    tmp = cache_p.with_suffix(".tmp")
    tmp.write_text(json.dumps(new_cache, separators=(",", ":")))
    tmp.replace(cache_p)
    index = store() / "index.tmp"
    index.unlink(missing_ok=True)
    if entries:
        info = "".join(f"{'100755' if ex else '100644'} {sha}\t{rel}\0" for rel, (sha, ex) in sorted(entries.items()))
        git("update-index", "-z", "--index-info", input=info.encode(), index=index)
        tree = git("write-tree", index=index).decode().strip()
    else:
        tree = git("mktree", input=b"").decode().strip()
    index.unlink(missing_ok=True)
    return {"tree": tree}


def _commit(tree: str, msg: str) -> str:
    return git("commit-tree", tree, "-m", msg).decode().strip()


# ------------------------------------------------------------------------------------------------------ records
def _load(sid: str) -> list[dict[str, Any]]:
    try:
        d = json.loads(_sid_file(sid).read_text())
        return d if isinstance(d, list) else []
    except (OSError, ValueError):
        return []


def _save(sid: str, recs: list[dict[str, Any]]) -> None:
    p = _sid_file(sid)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(recs, separators=(",", ":")))
    tmp.replace(p)


def _drop_refs(cid: str) -> None:
    for ref in git("for-each-ref", "--format=%(refname)", f"refs/vixi/{cid}/", check=False).decode().split():
        git("update-ref", "-d", ref, check=False)


MAX_AGE_DAYS = 30                       # records older than this go, whatever the chat
STORE_BUDGET = 1024 * 1024 * 1024       # the whole store (objects) stays under this; oldest records go first


def _store_bytes() -> int:
    total = 0
    for d, _, fs in os.walk(store() / "git" / "objects" if (store() / "git").is_dir() else store()):
        for f in fs:
            try:
                total += os.lstat(os.path.join(d, f)).st_size
            except OSError:
                pass
    return total


def _prune_store() -> None:
    """Bounds the store across chats (KEEP only bounds one chat): age first, then size. Caller holds the lock."""
    files: dict[Path, list[dict[str, Any]]] = {}
    for p in (store() / "sessions").glob("*.json"):
        try:
            files[p] = json.loads(p.read_text())
        except (OSError, ValueError):
            continue
    cutoff = (time.time() - MAX_AGE_DAYS * 86400) * 1000

    def drop(p: Path, rec: dict[str, Any]) -> None:
        _drop_refs(rec["id"])
        files[p] = [r for r in files[p] if r is not rec]

    for p, recs in list(files.items()):
        for r in list(recs):
            if (r.get("endedAt") or 0) < cutoff:
                drop(p, r)
    pins = _pin_open_turns()
    try:
        _gc_and_bound(files, drop)
    finally:
        for ref in pins:
            git("update-ref", "-d", ref, check=False)
        (store() / "statcache.json").unlink(missing_ok=True)   # it may name blobs gc just removed: rehash next time
    for p, recs in files.items():
        if recs:
            tmp = p.with_suffix(".tmp")
            tmp.write_text(json.dumps(recs, separators=(",", ":")))
            tmp.replace(p)
        else:
            p.unlink(missing_ok=True)


def _pin_open_turns() -> list[str]:
    """Running turns' before-trees and outside blobs have no record ref yet: pin them so gc keeps them."""
    pins: list[str] = []
    for op in (store() / "open").glob("*.json"):
        try:
            t = json.loads(op.read_text())
        except (OSError, ValueError):
            continue
        for obj in [t.get("before"), *(t.get("outside") or {}).values()]:
            if isinstance(obj, str) and obj:
                ref = f"refs/vixi-open/{op.stem}/{len(pins)}"
                if git("update-ref", ref, obj, check=False) is not None:
                    pins.append(ref)
    return pins


def _gc_and_bound(files: dict[Path, list[dict[str, Any]]], drop: Any) -> None:
    git("gc", "--prune=now", "--quiet", check=False)
    for _ in range(6):
        if _store_bytes() <= STORE_BUDGET:
            break
        everything = sorted(((r.get("endedAt") or 0, id(r), p, r) for p, rs in files.items() for r in rs), key=lambda x: x[:2])
        if not everything:
            break
        for _, _, p, r in everything[:max(1, len(everything) // 4)]:
            drop(p, r)
        git("gc", "--prune=now", "--quiet", check=False)


def _maybe_gc() -> None:
    marker = store() / "last_gc"
    try:
        if time.time() - marker.stat().st_mtime < 6 * 3600:
            return
    except OSError:
        pass
    marker.touch()
    def run() -> None:
        try:
            with locked():
                _prune_store()
        except Exception:  # noqa: BLE001
            log.debug("changes gc failed", exc_info=True)
    threading.Thread(target=run, name="vixi-changes-gc", daemon=True).start()


def _numstat(a: str, b: str) -> dict[str, tuple[int, int, bool]]:
    out: dict[str, tuple[int, int, bool]] = {}
    raw = git("diff-tree", "-r", "-z", "--no-renames", "--numstat", a, b).decode("utf-8", "replace")
    for rec in raw.split("\0"):
        parts = rec.split("\t", 2)
        if len(parts) == 3:
            ad, rm, path = parts
            binary = ad == "-"
            out[path] = (0 if binary else int(ad), 0 if binary else int(rm), binary)
    return out


def _tree_files(tree: str) -> dict[str, tuple[str, str]]:
    """{path: (mode, blob)} of a tree."""
    out: dict[str, tuple[str, str]] = {}
    raw = git("ls-tree", "-r", "-z", tree).decode("utf-8", "replace")
    for rec in raw.split("\0"):
        if "\t" not in rec:
            continue
        meta, path = rec.split("\t", 1)
        mode, _typ, sha = meta.split()
        out[path] = (mode, sha)
    return out


# ------------------------------------------------------------------------------------------------------ turns
def _open_file(sid: str) -> Path:
    return store() / "open" / _sid_file(sid).name


def _write_open(sid: str, t: dict[str, Any]) -> None:
    p = _open_file(sid)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps({**t, "sid": sid}))


def finish_open(sid: str) -> dict[str, Any] | None:
    """Close chat ``sid``'s open turn (if any) into a record. Gateway at turn end; sidecar for a turn that was stopped."""
    try:
        with locked():
            p = _open_file(sid)
            try:
                t = json.loads(p.read_text())
            except (OSError, ValueError):
                return None
            p.unlink(missing_ok=True)
            if t.get("before") is None and not t.get("outside"):
                return None
            return _finish(sid, t)
    except Exception:  # noqa: BLE001
        log.warning("changes: finishing the turn failed", exc_info=True)
        return None


class Tracker:
    """Gateway side: one open turn per root chat (state on disk, so the sidecar can close a stopped turn)."""

    def __init__(self) -> None:
        self.pending: dict[str, dict[str, Any]] = {}
        self.mu = threading.Lock()

    def begin(self, sid: str, turn_id: str, user_text: str) -> None:
        """A new turn of chat ``sid`` (pre_llm_call): close a turn left open (Stop, crash), remember the prompt."""
        finish_open(sid)
        with self.mu:
            self.pending[sid] = {"turn_id": turn_id, "user_text": user_text[:USER_TEXT_MAX], "started": time.time()}

    def before_tool(self, sid: str, tool: str, args: Any) -> None:
        if tool not in MUTATING or not sid:
            return
        outside = []
        if tool in ("write_file", "patch") and isinstance(args, dict):
            for p in _paths_of(args):
                path = Path(p).expanduser()
                if not path.is_absolute() or _internal(path):
                    continue  # relative paths resolve inside the terminal cwd = the root
                try:
                    path.resolve().relative_to(root().resolve())
                except ValueError:
                    outside.append(path)
        try:
            with locked():
                op = _open_file(sid)
                try:
                    t = json.loads(op.read_text())
                except (OSError, ValueError):
                    t = None
                if t is None:
                    meta = self.pending.get(sid) or {"turn_id": "", "user_text": "", "started": time.time()}
                    snap = snapshot()
                    t = {**meta, "before": snap.get("tree"), "outside": {}, "error": snap.get("error")}
                    changed = True
                else:
                    changed = False
                for path in outside:
                    if str(path) not in t["outside"]:
                        _init()
                        t["outside"][str(path)] = hash_file(path, write=True)
                        changed = True
                if changed:
                    _write_open(sid, t)
        except Exception:  # noqa: BLE001 - history must never break a tool
            log.warning("changes: before snapshot failed", exc_info=True)

    def finish(self, sid: str) -> dict[str, Any] | None:
        """The turn ended: snapshot again and store a record if anything changed."""
        return finish_open(sid)


def _internal(path: Path) -> bool:
    try:
        path.resolve().relative_to(home().resolve())
    except ValueError:
        return str(path).startswith(("/tmp/", "/proc/", "/dev/"))
    rel = path.resolve().relative_to(home().resolve()).parts
    return bool(rel) and rel[0] in (".hermes-cloud", "sessions", "logs", "cache", "state.db", "config.yaml", ".hermes")


def _paths_of(args: dict[str, Any]) -> list[str]:
    out = [str(args[k]) for k in ("path", "file_path") if isinstance(args.get(k), str)]
    patch = args.get("patch") if isinstance(args.get("patch"), str) else ""
    for m in re.finditer(r"^\*\*\* (?:Add|Update|Delete) File: (.+)$", patch, re.M):
        out.append(m.group(1).strip())
    for m in re.finditer(r"^\*\*\* Move to: (.+)$", patch, re.M):
        out.append(m.group(1).strip())
    return out


def _blob_numstat(a: str | None, b: str | None) -> tuple[int, int, bool]:
    """Added / removed lines between two blobs (None = absent) with git's C diff; (0, 0, True) for binary."""
    empty = git("hash-object", "-w", "--stdin", input=b"").decode().strip()
    out = git("diff", "--numstat", "--no-ext-diff", a or empty, b or empty, check=False).decode().split("\t")
    if len(out) < 2 or out[0] == "-":
        return (0, 0, len(out) >= 2)
    try:
        return int(out[0]), int(out[1]), False
    except ValueError:
        return 0, 0, False


def _finish(sid: str, t: dict[str, Any]) -> dict[str, Any] | None:
    files: list[dict[str, Any]] = []
    cid = f"c_{int(time.time())}_{secrets.token_hex(3)}"
    refs: dict[str, str] = {}
    if t["before"]:
        after = snapshot()
        if after.get("tree") and after["tree"] != t["before"]:
            stats = _numstat(t["before"], after["tree"])
            bfiles, afiles = _tree_files(t["before"]), _tree_files(after["tree"])
            for path, (ad, rm, binary) in sorted(stats.items()):
                b, a = bfiles.get(path), afiles.get(path)
                files.append({"path": path, "status": "added" if not b else "deleted" if not a else "modified",
                              "added": ad, "removed": rm, "binary": binary, "before": b[1] if b else None,
                              "after": a[1] if a else None, "exec": bool(a and a[0] == "100755") or bool(not a and b and b[0] == "100755")})
            refs["before"] = _commit(t["before"], f"before {cid}")
            refs["after"] = _commit(after["tree"], f"after {cid}")
    for key, before in t["outside"].items():
        after_sha = hash_file(Path(key), write=True)
        if after_sha == before:
            continue
        ad, rm, binary = _blob_numstat(before, after_sha)
        files.append({"path": key, "status": "added" if not before else "deleted" if not after_sha else "modified",
                      "added": ad, "removed": rm, "binary": binary,
                      "before": before, "after": after_sha, "outside": True, "exec": os.access(key, os.X_OK)})
        for side, sha in (("b", before), ("a", after_sha)):
            if sha:
                refs[f"o{len(refs)}{side}"] = sha
    if not files:
        return None
    for name, obj in refs.items():
        git("update-ref", f"refs/vixi/{cid}/{name}", obj)
    rec = {"id": cid, "turnId": t.get("turn_id") or "", "userText": t.get("user_text") or "",
           "startedAt": int(t.get("started", time.time()) * 1000), "endedAt": int(time.time() * 1000),
           "state": "applied", "files": files}
    recs = _load(sid) + [rec]
    while len(recs) > KEEP:
        _drop_refs(recs.pop(0)["id"])
    _save(sid, recs)
    _maybe_gc()
    return rec


# ------------------------------------------------------------------------------------------------------ sidecar side
def _abs(f: dict[str, Any]) -> Path:
    return Path(f["path"]) if f.get("outside") else root() / f["path"]


def public(rec: dict[str, Any], busy: bool = False) -> dict[str, Any]:
    files = rec.get("files") or []
    return {"id": rec["id"], "userText": rec.get("userText", ""), "startedAt": rec.get("startedAt"),
            "endedAt": rec.get("endedAt"), "state": rec.get("state", "applied"), "undoable": not busy,
            "files": [{"path": f["path"], "status": f["status"], "added": f.get("added", 0), "removed": f.get("removed", 0),
                       "binary": bool(f.get("binary"))} for f in files[:MAX_LISTED]],
            "truncated": len(files) > MAX_LISTED}


def list_changes(sid: str, busy: bool = False) -> list[dict[str, Any]]:
    return [public(r, busy) for r in _load(sid)]


def diff(sid: str, cid: str, path: str) -> tuple[int, dict[str, Any]]:
    rec = next((r for r in _load(sid) if r["id"] == cid), None)
    f = next((x for x in (rec or {}).get("files", []) if x["path"] == path), None) if rec else None
    if not f:
        return 404, {"error": {"code": "not_found", "message": "no such change"}}
    if f.get("binary"):
        return 200, {"path": path, "status": f["status"], "diff": "", "binary": True, "truncated": False}
    # git's own diff (C, Myers) on the two blobs: difflib on multi-MB files can pin the sidecar for minutes.
    empty = git("hash-object", "-w", "--stdin", input=b"").decode().strip()
    raw = git("diff", "--no-color", "--no-ext-diff", "-U3", f.get("before") or empty, f.get("after") or empty, check=False)
    body = raw.decode("utf-8", "replace")
    at = body.find("\n@@")
    body = body[at + 1:] if at >= 0 else ""
    head = (f"--- a/{path}" if f.get("before") else "--- /dev/null") + "\n" + (f"+++ b/{path}" if f.get("after") else "+++ /dev/null") + "\n"
    text = head + body if body else ""
    return 200, {"path": path, "status": f["status"], "diff": text[:DIFF_CAP], "binary": False, "truncated": len(text) > DIFF_CAP}


def _write(f: dict[str, Any], sha: str | None) -> None:
    p = _abs(f)
    if sha is None:
        try:
            p.unlink()
        except FileNotFoundError:
            pass
        # remove now-empty folders the turn created (inside the root only)
        if not f.get("outside"):
            d = p.parent
            while d != root() and root() in d.parents:
                try:
                    d.rmdir()
                except OSError:
                    break
                d = d.parent
        return
    p.parent.mkdir(parents=True, exist_ok=True)
    data = git("cat-file", "blob", sha)
    tmp = p.with_name(f".{p.name}.vixi-tmp")
    tmp.write_bytes(data)
    if f.get("exec"):
        tmp.chmod(tmp.stat().st_mode | 0o111)
    tmp.replace(p)


def _apply(sid: str, recs: list[dict[str, Any]], i: int, undo: bool, cascade: bool, force: bool,
           done: list[str]) -> tuple[int, dict[str, Any]] | None:
    rec = recs[i]
    want_state = "applied" if undo else "undone"
    if rec.get("state", "applied") != want_state:
        return None
    expect, target = ("after", "before") if undo else ("before", "after")
    paths = {f["path"] for f in rec["files"]}
    if undo and cascade:  # undo the later applied changes to the same files first, newest first
        for j in range(len(recs) - 1, i, -1):
            if recs[j].get("state", "applied") == "applied" and {f["path"] for f in recs[j]["files"]} & paths:
                err = _apply(sid, recs, j, True, True, force, done)
                if err:
                    return err
    mismatched = [f["path"] for f in rec["files"] if hash_file(_abs(f)) != f.get(expect)]
    if mismatched and not force:
        later = [r["id"] for r in recs[i + 1:] if r.get("state", "applied") == "applied"
                 and {f["path"] for f in r["files"]} & set(mismatched)] if undo else []
        if later:
            return 409, {"error": {"code": "conflict", "later": later, "files": mismatched,
                                   "message": f"{len(later)} later change(s) touched the same files."}}
        return 409, {"error": {"code": "changed_since", "files": mismatched,
                               "message": "These files were changed since (by hand or by another chat)."}}
    for f in rec["files"]:
        _write(f, f.get(target))
    rec["state"] = "undone" if undo else "applied"
    done.append(rec["id"])
    return None


def undo_redo(sid: str, cid: str, undo: bool, cascade: bool = False, force: bool = False) -> tuple[int, dict[str, Any]]:
    if not _ID.match(cid or ""):
        return 404, {"error": {"code": "not_found", "message": "no such change"}}
    with locked():
        recs = _load(sid)
        i = next((k for k, r in enumerate(recs) if r["id"] == cid), -1)
        if i < 0:
            return 404, {"error": {"code": "not_found", "message": "That change is no longer kept (only the last 5 are)."}}
        done: list[str] = []
        err = _apply(sid, recs, i, undo, cascade, force, done)
        if done:
            _save(sid, recs)
            _notice(sid, recs, done, undo)
        if err and not done:
            return err
        if err:
            return err
        if not done:
            return 200, {"ok": True, "undone" if undo else "redone": [], "files": []}
        files = sorted({f["path"] for r in recs if r["id"] in done for f in r["files"]})
        return 200, {"ok": True, "undone" if undo else "redone": done, "files": files}


# ------------------------------------------------------------------------------------------------------ agent notices
def _notice(sid: str, recs: list[dict[str, Any]], done: list[str], undo: bool) -> None:
    p = store() / "notices" / _sid_file(sid).name
    p.parent.mkdir(parents=True, exist_ok=True)
    try:
        items = json.loads(p.read_text())
    except (OSError, ValueError):
        items = []
    for r in recs:
        if r["id"] in done:
            items.append({"kind": "undo" if undo else "redo", "userText": r.get("userText", "")[:120],
                          "files": [f["path"] for f in r["files"]][:30]})
    p.write_text(json.dumps(items[-20:]))


def take_notice(sid: str) -> str | None:
    """One-shot note for the agent's next turn: which of its file changes the user undid / redid in the app."""
    p = store() / "notices" / _sid_file(sid).name
    try:
        items = json.loads(p.read_text())
        p.unlink()
    except (OSError, ValueError):
        return None
    if not items:
        return None
    lines = []
    for it in items:
        verb = "undid" if it["kind"] == "undo" else "redid (re-applied)"
        files = ", ".join(it["files"][:10]) + (f" (+{len(it['files']) - 10} more)" if len(it["files"]) > 10 else "")
        lines.append(f"- The user {verb} your file changes from the message \"{it['userText']}\": {files}")
    return ("[File changes since your last turn, made by the user with Undo/Redo in the app; files on disk now reflect "
            "this, re-read before editing them; to undo or redo again use file_changes]\n" + "\n".join(lines))


TRACKER = Tracker()
