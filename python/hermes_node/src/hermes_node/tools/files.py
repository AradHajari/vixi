"""file.read / file.write / file.list / file.put, confined to the workspaces."""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import os
import re
import shutil
import stat
import time
from typing import Any

from hermes_node.tools import ToolError
from hermes_node.tools.paths import Workspaces, deny_sensitive_write

MAX_READ = 512 * 1024  # per call; the edge caps client frames at 1 MiB
MAX_WRITE = 5 * 1024 * 1024
PUT_CHUNK_MAX = 768 * 1024  # raw bytes per file.put call (base64 of this stays under the edge's 1 MiB frame)
PUT_MAX = 200 * 1024 * 1024
PART_TTL_S = 24 * 3600
PART_SUFFIX = ".vixi-part"
MAX_LIST = 2000
MAX_DEPTH = 6


def _int(args: dict[str, Any], name: str, default: int, lo: int, hi: int) -> int:
    v = args.get(name, default)
    if not isinstance(v, int) or isinstance(v, bool):
        raise ToolError("invalid_args", f"{name} must be an integer")
    return max(lo, min(hi, v))


# S13-B4: a file the user's browser just downloaded can be read from the Downloads folder (read only, files directly in it,
# for a short while after they arrived), so "download it and tell me what's in it" is one call instead of a dead end.
# Scope (verifier, round 2): only a file named by the browser's own downloads list. The cloud refuses Downloads reads for
# names user_browser_downloads did not report in that chat (hermes_plugin.browser.download_seen); there is no "newest
# file" read, so a statement the user saved themselves is never picked up. Only desktop computers advertise it.
DOWNLOAD_READ_WINDOW_S = 30 * 60
_PARTIAL = (".crdownload", ".download", ".part", ".partial", ".tmp", ".opdownload")
_DUP = re.compile(r"^(?P<stem>.*?)(?: \((?P<n>\d{1,4})\))?(?P<ext>(?:\.[^.\s]{1,12})?)$")


def downloads_dir() -> str:
    return os.path.realpath(os.path.expanduser(os.path.join("~", "Downloads")))


def _fresh_download(real: str, shown: str, now: float) -> str:
    st = os.stat(real)
    if not stat.S_ISREG(st.st_mode):
        raise ToolError("not_a_file", f"{shown!r} is not a file")
    if now - st.st_mtime > DOWNLOAD_READ_WINDOW_S:
        raise ToolError("download_too_old", (
            f"{shown!r} is in Downloads but arrived more than {DOWNLOAD_READ_WINDOW_S // 60} minutes ago; only fresh downloads "
            "can be read there. Ask the user to move it into a folder Vixi may use."))
    return real


def _saved_copies(d: str, name: str) -> list[str]:
    """`name` and the copies browsers save a repeat download as ("report (1).csv", "report (2).csv"), regular files only."""
    m = _DUP.match(name)
    stem, ext = (m.group("stem"), m.group("ext")) if m else (name, "")
    pats = [re.compile(re.escape(stem) + r"(?: \(\d{1,4}\))?" + re.escape(ext))]
    base = re.sub(r" \(\d{1,4}\)", "", name, count=1)
    if "." in base.lstrip("."):        # "archive.tar.gz" is saved again as "archive (1).tar.gz"
        head, _, tail = base.partition(".")
        pats.append(re.compile(re.escape(head) + r"(?: \(\d{1,4}\))?\." + re.escape(tail)))
    out = []
    try:
        names = os.listdir(d)
    except OSError:
        return out
    for n in names:
        if n == name or (any(p.fullmatch(n) for p in pats) and not n.lower().endswith(_PARTIAL)):
            full = os.path.join(d, n)
            try:
                if stat.S_ISREG(os.lstat(full).st_mode):
                    out.append(full)
            except OSError:
                continue
    return out


def recent_download(path: Any, now: float | None = None) -> str | None:
    """The real path of a fresh download named by `path` ("~/Downloads/<name>" or its absolute form), None when `path` is
    not about the Downloads folder (the workspace error then stands). The browser reports the name it suggested; a repeat
    download is saved as "<name> (N)", so the newest fresh copy of that name is the one just downloaded."""
    if not isinstance(path, str) or "\x00" in path:
        return None
    now = time.time() if now is None else now
    d = downloads_dir()
    raw = os.path.expanduser(path) if path.startswith("~") else path
    if not os.path.isabs(raw):
        return None
    parent = os.path.realpath(os.path.dirname(raw))
    name = os.path.basename(raw)
    if parent != d or not name or name.startswith("."):
        return None
    copies = _saved_copies(d, name)
    if not copies:
        if os.path.islink(raw):
            return None
        raise ToolError("not_found", f"{path!r} is not in Downloads (still downloading, renamed, or saved elsewhere)")
    newest = max(copies, key=lambda f: os.lstat(f).st_mtime)
    return _fresh_download(newest, path, now)


def file_read(ws: Workspaces, args: dict[str, Any], cwd: str | None) -> tuple[dict[str, Any], bool]:
    try:
        path = ws.resolve(args.get("path"), cwd)
    except ToolError as e:
        dl = recent_download(args.get("path")) if e.code in ("path_outside_workspace", "no_workspaces") else None
        if dl is None:
            raise
        if args.get("download") is not True:
            # The cloud sets it only for a name user_browser_downloads reported in this chat (the model cannot).
            raise ToolError("download_not_seen", (
                "Only a file the user's browser downloaded in this chat (user_browser_downloads lists it) can be read from "
                "Downloads. For another file, ask the user to move it into a folder Vixi may use.")) from None
        path = dl
    offset = _int(args, "offset", 0, 0, 1 << 62)
    length = _int(args, "length", MAX_READ, 0, MAX_READ)
    want = args.get("encoding", "auto")
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except FileNotFoundError:
        raise ToolError("not_found", f"{args.get('path')!r} does not exist")
    except IsADirectoryError:
        raise ToolError("is_directory", f"{args.get('path')!r} is a directory")
    except OSError as e:
        raise ToolError("io_error", e.strerror or str(e))
    with os.fdopen(fd, "rb") as f:
        st = os.fstat(f.fileno())
        if stat.S_ISDIR(st.st_mode):
            raise ToolError("is_directory", f"{args.get('path')!r} is a directory")
        if not stat.S_ISREG(st.st_mode):
            raise ToolError("not_a_file", "only regular files can be read")
        f.seek(offset)
        data = f.read(length)
    eof = offset + len(data) >= st.st_size
    if want == "base64":
        content, enc = base64.b64encode(data).decode(), "base64"
    else:
        try:
            content, enc = data.decode("utf-8"), "utf-8"
        except UnicodeDecodeError:
            if want == "utf-8":
                raise ToolError("not_utf8", "file is not valid UTF-8; use encoding=base64")
            content, enc = base64.b64encode(data).decode(), "base64"
    return {"path": path, "size": st.st_size, "offset": offset, "bytes": len(data), "encoding": enc, "content": content, "eof": eof}, not eof


def file_write(ws: Workspaces, args: dict[str, Any], cwd: str | None) -> tuple[dict[str, Any], bool]:
    rel = args.get("path")
    if not rel:
        raise ToolError("invalid_args", "path is required")
    content = args.get("content", "")
    if not isinstance(content, str):
        raise ToolError("invalid_args", "content must be a string")
    if args.get("encoding") == "base64":
        try:  # decode before anything is opened: bad input must not truncate an existing file to zero bytes
            data = base64.b64decode(content, validate=True)
        except (binascii.Error, ValueError):
            raise ToolError("invalid_args", "content is not valid base64") from None
    else:
        data = content.encode("utf-8")
    if len(data) > MAX_WRITE:
        raise ToolError("too_large", f"writes are limited to {MAX_WRITE} bytes per call")
    path = ws.resolve(rel, cwd)
    deny_sensitive_write(path, rel)  # .git/hooks, .git/config, shell startup files, login items: before anything is created
    parent = os.path.dirname(path)
    if args.get("mkdirs"):
        os.makedirs(parent, exist_ok=True)
        ws.check_inside(parent)  # re-check after creating (a racing symlink would be caught here)
    if not os.path.isdir(parent):
        raise ToolError("not_found", "parent directory does not exist (pass mkdirs=true)")
    flags = os.O_WRONLY | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0) | (os.O_APPEND if args.get("append") else os.O_TRUNC)
    try:
        fd = os.open(path, flags, 0o644)
    except IsADirectoryError:
        raise ToolError("is_directory", f"{rel!r} is a directory")
    except OSError as e:
        raise ToolError("io_error", e.strerror or str(e))
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    return {"path": path, "bytes": len(data), "appended": bool(args.get("append"))}, False


_UPLOAD_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_BAD_NAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


def _safe_name(name: object) -> str:
    """A bare file name: no directories, no control or reserved characters, not dots-only, at most 255 bytes."""
    n = os.path.basename(str(name or "").replace("\\", "/")).strip()
    n = _BAD_NAME_CHARS.sub("_", n).rstrip(". ")
    if not n.strip("."):
        return "file"
    if n.split(".")[0].lower() in _RESERVED:
        n = "_" + n
    while len(n.encode("utf-8")) > 255:
        stem, ext = os.path.splitext(n)
        n = (stem[:-1] + ext) if len(stem) > 1 else n[:-1]
    return n


def _clean_parts(folder: str) -> None:
    """Remove abandoned staging files (older than PART_TTL_S) from the target folder; never touches anything else."""
    cutoff = time.time() - PART_TTL_S
    try:
        with os.scandir(folder) as it:
            for e in it:
                if e.name.startswith(".") and e.name.endswith(PART_SUFFIX):
                    try:
                        if e.is_file(follow_symlinks=False) and e.stat(follow_symlinks=False).st_mtime < cutoff:
                            os.unlink(e.path)
                    except OSError:
                        pass
    except OSError:
        pass


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def _candidates(final: str, mode: str):
    yield final
    if mode == "rename":
        stem, ext = os.path.splitext(final)
        for i in range(2, 100):
            yield f"{stem} {i}{ext}"


def _place(part: str, final: str, mode: str) -> str:
    """Move the verified part file to its final name. Never destroys an existing file unless mode is replace."""
    if mode == "replace":
        os.replace(part, final)  # replaces a symlink at that name itself, never follows it
        os.chmod(final, 0o644)
        return final
    for cand in _candidates(final, mode):
        try:
            os.link(part, cand)
        except FileExistsError:
            continue
        except OSError:  # no hard links on this volume: exclusive create + copy
            try:
                fd = os.open(cand, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o644)
            except FileExistsError:
                continue
            with os.fdopen(fd, "wb") as dst, open(part, "rb") as src:
                shutil.copyfileobj(src, dst)
        os.unlink(part)
        os.chmod(cand, 0o644)
        return cand
    raise ToolError("exists", f"{os.path.basename(final)!r} already exists")


def _drop(path: str) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass


def file_put(ws: Workspaces, args: dict[str, Any], cwd: str | None) -> tuple[dict[str, Any], bool]:
    """Chunked, resumable, atomic binary upload. Chunks are staged in a hidden `.vixi-part` file next to the
    destination; the final name appears only after the whole file matches its sha256, so a failed transfer never
    leaves (or destroys) a file at the real name."""
    rel = args.get("path")
    if not rel or not isinstance(rel, str):
        raise ToolError("invalid_args", "path is required")
    uid = args.get("upload_id")
    if not isinstance(uid, str) or not _UPLOAD_ID.match(uid):
        raise ToolError("invalid_args", "upload_id must be 8-64 letters, digits, - or _")
    mode = args.get("overwrite") or "rename"
    if mode not in ("rename", "replace", "fail"):
        raise ToolError("invalid_args", "overwrite must be rename, replace or fail")
    want_dir = rel.endswith(("/", os.sep))
    target = ws.resolve(rel, cwd)
    if want_dir or os.path.isdir(target):
        folder, name = target, _safe_name(args.get("name"))
    else:
        folder, name = os.path.dirname(target), _safe_name(os.path.basename(target))
    deny_sensitive_write(os.path.join(folder, name), rel)  # before any folder or part file is created
    if args.get("mkdirs", True):
        try:
            os.makedirs(folder, exist_ok=True)
        except OSError as e:
            raise ToolError("io_error", e.strerror or str(e))
        ws.check_inside(folder)  # re-check after creating (a racing symlink would be caught here)
    if not os.path.isdir(folder):
        raise ToolError("not_found", "destination folder does not exist (pass mkdirs=true)")
    final = ws.resolve(os.path.join(folder, name), None)
    part = os.path.join(folder, f".{name}.{uid}{PART_SUFFIX}")
    if len(os.path.basename(part).encode("utf-8")) > 255:
        part = os.path.join(folder, f".{uid}{PART_SUFFIX}")

    if args.get("abort"):
        _drop(part)
        return {"aborted": True}, False

    total, offset = args.get("total"), args.get("offset", 0)
    for k, v in (("total", total), ("offset", offset)):
        if not isinstance(v, int) or isinstance(v, bool) or v < 0:
            raise ToolError("invalid_args", f"{k} must be a non-negative integer")
    if total > PUT_MAX:
        raise ToolError("too_large", f"files up to {PUT_MAX // (1024 * 1024)} MB can be sent")
    content = args.get("content", "")
    if not isinstance(content, str):
        raise ToolError("invalid_args", "content must be a base64 string")
    try:  # decode before anything is opened
        data = base64.b64decode(content, validate=True)
    except (binascii.Error, ValueError):
        raise ToolError("invalid_args", "content is not valid base64") from None
    if len(data) > PUT_CHUNK_MAX:
        raise ToolError("too_large", f"chunks are limited to {PUT_CHUNK_MAX} bytes")
    if offset + len(data) > total:
        raise ToolError("invalid_args", "chunk goes past total")
    last = offset + len(data) == total
    sha = args.get("sha256")
    if last and (not isinstance(sha, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", sha)):
        raise ToolError("invalid_args", "sha256 is required on the last chunk")
    _clean_parts(folder)

    try:
        fd = os.open(part, os.O_WRONLY | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
    except OSError as e:
        raise ToolError("io_error", e.strerror or str(e))
    try:
        with os.fdopen(fd, "r+b") as f:
            size = os.fstat(f.fileno()).st_size
            if offset == 0:
                f.truncate(0)
            elif size != offset:
                raise ToolError("offset_mismatch", json.dumps({"received": size}))
            f.seek(offset)
            f.write(data)
            f.flush()
            if last:
                os.fsync(f.fileno())
    except ToolError:
        raise
    except OSError as e:
        _drop(part)
        raise ToolError("io_error", e.strerror or str(e))
    if not last:
        return {"path": final, "received": offset + len(data), "done": False}, False
    try:
        if _sha256_file(part).lower() != sha.lower():
            _drop(part)
            raise ToolError("checksum_mismatch", "the received file does not match its checksum; nothing was saved")
        placed = _place(part, final, mode)
    except ToolError:
        _drop(part)
        raise
    except OSError as e:
        _drop(part)
        raise ToolError("io_error", e.strerror or str(e))
    return {"path": placed, "bytes": total, "sha256": sha.lower(), "renamed": placed != final, "done": True}, False


def file_list(ws: Workspaces, args: dict[str, Any], cwd: str | None) -> tuple[dict[str, Any], bool]:
    root = ws.resolve(args.get("path", "."), cwd)
    if not os.path.isdir(root):
        raise ToolError("not_a_directory", f"{args.get('path', '.')!r} is not a directory")
    recursive = bool(args.get("recursive"))
    depth_cap = _int(args, "max_depth", MAX_DEPTH, 1, MAX_DEPTH) if recursive else 1
    limit = _int(args, "max_entries", MAX_LIST, 1, MAX_LIST)
    show_hidden = bool(args.get("hidden", True))
    entries: list[dict[str, Any]] = []
    truncated = False
    stack: list[tuple[str, int]] = [(root, 1)]
    while stack:
        d, depth = stack.pop()
        try:
            names = sorted(os.listdir(d))
        except OSError:
            continue
        for name in names:
            if not show_hidden and name.startswith("."):
                continue
            full = os.path.join(d, name)
            try:
                st = os.lstat(full)  # never follow symlinks while listing
            except OSError:
                continue
            kind = "dir" if stat.S_ISDIR(st.st_mode) else "symlink" if stat.S_ISLNK(st.st_mode) else "file" if stat.S_ISREG(st.st_mode) else "other"
            if len(entries) >= limit:
                truncated = True
                break
            entries.append({"path": os.path.relpath(full, root), "type": kind, "size": st.st_size, "mtime": int(st.st_mtime)})
            if kind == "dir" and recursive and depth < depth_cap and name not in (".git", "node_modules"):
                stack.append((full, depth + 1))
        if truncated:
            break
    return {"path": root, "entries": entries}, truncated
