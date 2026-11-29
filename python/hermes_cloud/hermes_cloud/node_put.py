"""Send a file from the instance to a paired computer in chunks (the `node_put_file` tool).

The model passes a path, never bytes. `put_file` streams the file over an `invoke(tool, args)` callable (the hands
router in production, a fake in tests): the node's `file.put` stages the chunks, verifies the sha256 and commits
atomically. A node that predates `file.put` gets the same bytes through `file.write` (base64), which is weaker (no
atomic commit, no checksum) and is flagged `mode: "legacy"`. Remove that branch one release after `file.put` ships."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import posixpath
import secrets
from pathlib import Path
from typing import Any, Awaitable, Callable

CHUNK = 512 * 1024
PUT_MAX = 200 * 1024 * 1024
OFFLINE_RETRIES = 3
OFFLINE_SLEEP_S = 6.0
OVERWRITE = ("rename", "replace", "fail")

Invoke = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


class PutError(Exception):
    """A failure to report to the model as `{"ok": false, "result": {"error": {code, message}}}`."""

    def __init__(self, code: str, message: str, hands: Any = None) -> None:
        super().__init__(message)
        self.code, self.message, self.hands = code, message, hands

    def to_dict(self) -> dict[str, Any]:
        if self.hands is not None:  # a routing failure (node offline, several computers...): the shape every node tool uses
            return self.hands.to_dict()
        return {"ok": False, "result": {"error": {"code": self.code, "message": self.message}}}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def read_chunk(path: Path, off: int, n: int) -> bytes:
    with open(path, "rb") as f:
        f.seek(off)
        return f.read(n)


def deadline_s(size: int) -> float:
    return max(120.0, size / (1 << 20) * 4)


def _err(res: dict[str, Any]) -> tuple[str, str]:
    r = res.get("result")
    e = r.get("error") if isinstance(r, dict) else None
    return (str(e.get("code") or "error"), str(e.get("message") or "")) if isinstance(e, dict) else ("error", "")


async def _call(invoke: Invoke, tool: str, args: dict[str, Any], sleep: Callable[[float], Awaitable[Any]]) -> dict[str, Any]:
    """One node call; a node that dropped off (sleep, reconnect) gets the same call again a few times."""
    from .hands import HandsError
    for attempt in range(OFFLINE_RETRIES + 1):
        try:
            return await invoke(tool, args)
        except HandsError as e:
            if e.code != "node_offline" or attempt == OFFLINE_RETRIES:
                raise PutError(e.code, e.message, e) from None
            await sleep(OFFLINE_SLEEP_S)
    raise AssertionError("unreachable")


async def put_file(invoke: Invoke, *, src: Path, dest: str, overwrite: str = "rename", mkdirs: bool = True,
                   has_put: bool = True, sha256: str | None = None, name: str | None = None,
                   on_chunk: Callable[[], None] = lambda: None,
                   sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep) -> dict[str, Any]:
    """Returns the result dict `{path, bytes, renamed, sha256[, mode]}`; raises PutError."""
    size = src.stat().st_size
    if size > PUT_MAX:
        raise PutError("too_large", "Files up to 200 MB can be sent to a computer.")
    name = name or src.name
    sha = sha256 or await asyncio.to_thread(sha256_file, src)
    if not has_put:
        return await _put_legacy(invoke, src, dest, name, size, sha, overwrite, mkdirs, on_chunk, sleep)
    uid = secrets.token_urlsafe(12)
    off = 0
    try:
        while True:
            data = await asyncio.to_thread(read_chunk, src, off, CHUNK)
            last = off + len(data) >= size
            args: dict[str, Any] = {"path": dest, "name": name, "upload_id": uid, "offset": off, "total": size,
                                    "content": base64.b64encode(data).decode(), "encoding": "base64",
                                    "overwrite": overwrite, "mkdirs": mkdirs}
            if last:
                args["sha256"] = sha
            res = await _call(invoke, "file.put", args, sleep)
            on_chunk()
            if not res.get("ok"):
                code, msg = _err(res)
                if code == "offset_mismatch":  # the node holds a different amount (a lost chunk): continue from there
                    try:
                        got = int(json.loads(msg)["received"])
                    except (ValueError, KeyError, TypeError):
                        got = -1
                    if 0 <= got < size and got != off:
                        off = got
                        continue
                raise PutError(code, msg)
            r = res.get("result") or {}
            if last:
                return {"path": r.get("path"), "bytes": size, "renamed": bool(r.get("renamed")), "sha256": sha}
            off += len(data)
    except BaseException:
        # Best effort: the staged part file must not linger. (Also on cancel; the node ignores an unknown upload.)
        try:
            await asyncio.shield(invoke("file.put", {"path": dest, "name": name, "upload_id": uid, "abort": True}))
        except BaseException:  # noqa: BLE001
            pass
        raise


# ---------------------------------------------------------------------------------------------------- legacy nodes
def _split(dest: str) -> tuple[str, str, str]:
    """(folder, last component, separator) of a path on a unix or Windows node."""
    sep = "\\" if "\\" in dest and "/" not in dest else "/"
    d = dest.rstrip("/\\")
    cut = max(d.rfind("/"), d.rfind("\\"))
    return (d[:cut] if cut > 0 else (d[:cut + 1] if cut == 0 else "."), d[cut + 1:], sep)


async def _listing(invoke: Invoke, path: str, sleep) -> set[str] | None:
    res = await _call(invoke, "file.list", {"path": path}, sleep)
    if not res.get("ok"):
        return None
    r = res.get("result") or {}
    return {posixpath.basename(str(e.get("path", "")).replace("\\", "/")) for e in r.get("entries", []) if isinstance(e, dict)}


def _free_name(wanted: str, taken: set[str], overwrite: str) -> str:
    if overwrite == "replace" or wanted not in taken:
        return wanted
    if overwrite == "fail":
        raise PutError("exists", f"{wanted!r} already exists")
    stem, ext = posixpath.splitext(wanted)
    for i in range(2, 100):
        if f"{stem} {i}{ext}" not in taken:
            return f"{stem} {i}{ext}"
    raise PutError("exists", f"{wanted!r} already exists")


async def _put_legacy(invoke, src, dest, name, size, sha, overwrite, mkdirs, on_chunk, sleep) -> dict[str, Any]:
    folder, last, sep = _split(dest)
    entries = None if dest.endswith(("/", "\\")) else await _listing(invoke, dest, sleep)
    if dest.endswith(("/", "\\")) or entries is not None:  # a folder: keep the file's name
        folder, wanted = dest.rstrip("/\\") or dest, name
        taken = entries if entries is not None else (await _listing(invoke, folder, sleep) or set())
    else:
        wanted = last
        taken = await _listing(invoke, folder, sleep) or set()
    final_name = _free_name(wanted, taken, overwrite)
    final = f"{folder}{sep}{final_name}"
    off = 0
    while True:
        data = await asyncio.to_thread(read_chunk, src, off, CHUNK)
        res = await _call(invoke, "file.write", {"path": final, "content": base64.b64encode(data).decode(),
                                                 "encoding": "base64", "append": off > 0, "mkdirs": mkdirs}, sleep)
        on_chunk()
        if not res.get("ok"):
            code, msg = _err(res)
            raise PutError(code, msg)
        off += len(data)
        if off >= size:
            path = (res.get("result") or {}).get("path") or final
            return {"path": path, "bytes": size, "renamed": final_name != wanted, "sha256": sha, "mode": "legacy"}
