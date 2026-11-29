"""Media finder core shared by the plugin tools (media.py, Hermes process) and the files sidecar (files.py, agent
process): the gate, job folders and their state machine, aria2 (HTTP + BitTorrent) and its control file, the
stream-while-downloading window, the browser-playability / remux decision and the pinned ffmpeg (docs/MEDIA.md).

Stdlib only (the plugin is copied flat into Hermes' plugin folder). Every path is under ``$HERMES_HOME/media``.
"""
from __future__ import annotations

import contextlib
import gzip
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import stat
import struct
import subprocess
import time
import urllib.parse
import urllib.request
import zipfile
import io  # noqa: I001
from pathlib import Path
from typing import Any, Callable, Iterator

try:  # the Windows helper runner imports the files sidecar too; jobs only run on Linux instances
    import fcntl
except ImportError:  # pragma: no cover
    fcntl = None  # type: ignore[assignment]

UA = "Vixi-Media/1.0 (+https://github.com/AradHajari/vixi)"
GiB = 1024 ** 3
MiB = 1024 ** 2
MAX_JOB_BYTES = int(os.environ.get("VIXI_MEDIA_MAX_BYTES", str(16 * GiB)))
KEEP_FREE_BYTES = 2 * GiB
JOB_TTL_S = 3 * 24 * 3600
JOB_HARD_STOP_S = 6 * 3600
CONVERT_HARD_STOP_S = 6 * 3600
MAX_AUDIO_TRACKS = 40
#: Items at least this big come from the Internet Archive's own torrent (web seeds = archive.org) instead of plain HTTP.
TORRENT_MIN_BYTES = int(os.environ.get("VIXI_MEDIA_TORRENT_MIN_BYTES", str(200 * MiB)))
#: A torrent with no download speed for this long stops (then a legal source falls back to HTTP).
BT_STALL_S = 900
BT_STALL_LEGAL_S = 300

JOB_RE = re.compile(r"^m_[0-9a-f]{10}$")
CARD_RE = re.compile(r"^w_[0-9a-f]{10}$")

VIDEO_EXT = {"mp4", "m4v", "mkv", "webm", "mov", "avi", "mpg", "mpeg", "ogv", "wmv", "ts"}
AUDIO_EXT = {"mp3", "flac", "m4a", "ogg", "opus", "wav", "aac", "oga"}
BOOK_EXT = {"epub", "pdf", "mobi", "azw3", "djvu", "cbz", "cbr", "txt", "fb2"}
SUB_EXT = {"srt", "vtt"}
#: Containers every target browser (Chrome, Firefox, Safari macOS + iOS, WKWebView, Android WebView) plays when the
#: codecs inside are H.264/HEVC + AAC/MP3 (video) or MP3/AAC/FLAC/WAV (audio). Anything else is probed and remuxed.
SAFE_EXT = {"mp4", "m4v", "mov", "mp3", "m4a", "aac", "flac", "wav"}
MIME = {
    "mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/quicktime", "webm": "video/webm", "mkv": "video/x-matroska",
    "avi": "video/x-msvideo", "ogv": "video/ogg", "mpg": "video/mpeg", "mpeg": "video/mpeg", "wmv": "video/x-ms-wmv",
    "ts": "video/mp2t", "mp3": "audio/mpeg", "m4a": "audio/mp4", "aac": "audio/aac", "flac": "audio/flac",
    "wav": "audio/wav", "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg", "epub": "application/epub+zip",
    "pdf": "application/pdf",
}
#: Played in the app while downloading (others stream once converted): MP4/MOV/M4V/WebM video, the safe audio.
STREAMABLE_EXT = {"mp4", "m4v", "mov", "webm", "mp3", "m4a", "aac", "flac", "wav", "ogg", "oga", "opus"}


# ---------------------------------------------------------------------------------------------- gate
def mode() -> str:
    """``off`` | ``legal`` | ``full``. ``legal``: public-domain / openly licensed catalogs only (production default);
    ``full``: also the user's own magnet/URL and the owner's Torznab indexer (staging default)."""
    v = os.environ.get("VIXI_MEDIA", "").strip().lower()
    if v in ("0", "false", "off"):
        return "off"
    if v == "legal":
        return "legal"
    if v in ("1", "true", "on", "full"):
        return "full"
    host = urllib.parse.urlparse(os.environ.get("HERMES_API_URL", "")).hostname or ""
    if host.startswith("api-staging.") or host in ("localhost", "127.0.0.1"):
        return "full"
    return "legal"


# ---------------------------------------------------------------------------------------------- paths + jobs
def home() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data"))


def media_root() -> Path:
    return home() / "media"


def jobs_root() -> Path:
    return media_root() / "jobs"


def cards_root() -> Path:
    return media_root() / "cards"


def ext_of(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def human(n: float | int | None) -> str:
    if n is None:
        return "?"
    n = float(n)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1024 or unit == "TB":
            return f"{n:.0f} {unit}" if unit in ("B", "KB") else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} TB"


def job_dir(job: str) -> Path:
    if not JOB_RE.match(job or ""):
        raise ValueError("unknown job")
    d = jobs_root() / job
    if not (d / "job.json").is_file():
        raise ValueError("unknown job (finished jobs are kept 3 days)")
    return d


def read_job(d: Path) -> dict[str, Any]:
    return json.loads((d / "job.json").read_text(encoding="utf-8"))


def write_job(d: Path, job: dict[str, Any]) -> None:
    tmp = d / f"job.json.{os.getpid()}.tmp"
    tmp.write_text(json.dumps(job), encoding="utf-8")
    os.replace(tmp, d / "job.json")


@contextlib.contextmanager
def locked(d: Path, wait_s: float = 0.0) -> Iterator[bool]:
    """An exclusive lock on the job (plugin and sidecar both advance jobs). Yields False when someone else holds it."""
    if fcntl is None:  # pragma: no cover
        yield True
        return
    fh = open(d / ".lock", "a+")  # noqa: SIM115
    got = False
    deadline = time.monotonic() + wait_s
    try:
        while True:
            try:
                fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
                got = True
                break
            except OSError:
                if time.monotonic() >= deadline:
                    break
                time.sleep(0.1)
        yield got
    finally:
        if got:
            fcntl.flock(fh, fcntl.LOCK_UN)
        fh.close()


def alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:  # a zombie child of this process
        return os.waitpid(pid, os.WNOHANG) == (0, 0)
    except ChildProcessError:
        return True


def _group_alive(pid: int) -> bool:
    try:
        os.killpg(pid, 0)
    except (ProcessLookupError, PermissionError):
        return False
    with contextlib.suppress(ChildProcessError, OSError):  # reap our own child so it does not linger as a zombie
        os.waitpid(pid, os.WNOHANG)
    return True


def stop_pid(pid: int | None, grace_s: float = 3.0) -> None:
    """Stops a job's process group (the sh wrapper, aria2 / ffmpeg and the watchdog): SIGTERM, then SIGKILL for
    whatever is still there after ``grace_s`` (aria2 may take a while to flush, ffmpeg can hang on a bad input)."""
    if not pid or pid <= 1:
        return
    try:
        os.killpg(pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        return
    deadline = time.monotonic() + grace_s
    while time.monotonic() < deadline:
        if not _group_alive(pid):
            return
        time.sleep(0.1)
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(pid, signal.SIGKILL)


def free_bytes() -> int:
    try:
        return shutil.disk_usage(home()).free
    except OSError:
        return 0


def sweep() -> None:
    now = time.time()
    for root in (jobs_root(), cards_root()):
        if not root.is_dir():
            continue
        for p in root.iterdir():
            try:
                if p.is_dir():
                    job = read_job(p)
                    if now - float(job.get("created", now)) > JOB_TTL_S and not alive(job.get("pid")):
                        shutil.rmtree(p, ignore_errors=True)
                elif now - p.stat().st_mtime > 30 * 24 * 3600:
                    p.unlink(missing_ok=True)
            except (OSError, ValueError):
                with contextlib.suppress(OSError):
                    if now - p.stat().st_mtime > JOB_TTL_S:
                        shutil.rmtree(p, ignore_errors=True)


#: The watchdog every job process runs under (``spawn``). It does not depend on anyone polling the job: every few
#: seconds it checks the job folder's size on disk, the free space left and the wall clock, and stops the process
#: (TERM, then KILL) when one is over, leaving the reason in ``limit``. The exit code still lands in the exit file.
_WATCHDOG = r"""
exec 3>"$1"; shift
"$@" >"$JOB_LOG" 2>&1 </dev/null &
child=$!
(
  start=$(date +%s)
  while kill -0 "$child" 2>/dev/null; do
    sleep "$WATCH_EVERY"
    why=""
    used=$(du -sk "$WATCH_DIR" 2>/dev/null | cut -f1)
    free=$(df -Pk "$WATCH_DIR" 2>/dev/null | awk 'NR==2 {print $4}')
    now=$(date +%s)
    if [ -n "$used" ] && [ "$used" -gt "$MAX_KB" ]; then why="size"; fi
    if [ -n "$free" ] && [ "$free" -lt "$MIN_FREE_KB" ]; then why="disk"; fi
    if [ $((now - start)) -gt "$MAX_S" ]; then why="time"; fi
    if [ -n "$why" ]; then
      echo "$why" >"$LIMIT_FILE"
      kill -TERM "$child" 2>/dev/null; sleep 10; kill -KILL "$child" 2>/dev/null
      exit 0
    fi
  done
) &
watch=$!
wait "$child"
code=$?
kill "$watch" 2>/dev/null
echo "$code" >&3
"""
LIMIT_REASONS = {
    "size": f"bigger than the {{limit}} limit, stopped",
    "disk": "not enough free space on your Vixi for this download, stopped",
    "time": "it took longer than the {hours} hour limit, stopped",
}


def spawn(d: Path, cmd: list[str], *, log: str, exit_file: str, max_s: int = JOB_HARD_STOP_S,
          max_bytes: int | None = None, limit_file: str = "limit", nice: bool = False) -> int:
    """A detached process (own session and process group, survives the caller) whose exit code lands in
    ``d/exit_file``, bounded by the watchdog: ``max_s`` wall clock, ``max_bytes`` on disk in ``d``, and
    ``KEEP_FREE_BYTES`` of free space. ``nice`` runs it at a low CPU priority (ffmpeg must not starve the agent)."""
    if nice and shutil.which("nice"):
        cmd = ["nice", "-n", "15", *cmd]
    (d / limit_file).unlink(missing_ok=True)
    env = {**os.environ, "JOB_LOG": str(d / log), "WATCH_DIR": str(d), "WATCH_EVERY": os.environ.get("VIXI_MEDIA_WATCH_S", "5"),
           "MAX_KB": str(max(1, (max_bytes or MAX_JOB_BYTES) // 1024)), "MIN_FREE_KB": str(KEEP_FREE_BYTES // 2 // 1024),
           "MAX_S": str(int(max_s)), "LIMIT_FILE": str(d / limit_file)}
    proc = subprocess.Popen(["/bin/sh", "-c", _WATCHDOG, "sh", str(d / exit_file), *cmd], cwd=str(d), env=env,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            start_new_session=True)
    return proc.pid


def limit_error(d: Path, limit_file: str = "limit") -> str | None:
    """Why the watchdog stopped the job's process, or None."""
    try:
        why = (d / limit_file).read_text().strip()
    except OSError:
        return None
    if not why:
        return None
    return LIMIT_REASONS.get(why, "a limit was reached, stopped").format(limit=human(MAX_JOB_BYTES), hours=JOB_HARD_STOP_S // 3600)


def exit_code(d: Path, name: str) -> str | None:
    try:
        code = (d / name).read_text().strip()
    except OSError:
        return None
    return code or None


# ---------------------------------------------------------------------------------------------- bencode
def _bdec(data: bytes, i: int) -> tuple[Any, int]:
    """One bencoded value at ``data[i:]`` and the index after it."""
    c = data[i:i + 1]
    if c == b"i":
        j = data.index(b"e", i)
        return int(data[i + 1:j]), j + 1
    if c == b"l":
        out, i = [], i + 1
        while data[i:i + 1] != b"e":
            v, i = _bdec(data, i)
            out.append(v)
        return out, i + 1
    if c == b"d":
        d, i = {}, i + 1
        while data[i:i + 1] != b"e":
            k, i = _bdec(data, i)
            v, i = _bdec(data, i)
            d[k] = v
        return d, i + 1
    if c.isdigit():
        j = data.index(b":", i)
        n = int(data[i:j])
        return data[j + 1:j + 1 + n], j + 1 + n
    raise ValueError("not bencoded")


def bdecode(data: bytes) -> Any:
    """Decodes a bencoded value (torrent files). Byte strings stay bytes; raises ValueError on malformed input."""
    try:
        v, end = _bdec(data, 0)
    except (IndexError, ValueError, RecursionError) as exc:
        raise ValueError("malformed torrent") from exc
    if end != len(data):
        raise ValueError("trailing data after torrent")
    return v


def bencode(v: Any) -> bytes:
    if isinstance(v, bool) or not isinstance(v, (int, bytes, str, list, dict)):
        raise ValueError(f"cannot bencode {type(v).__name__}")
    if isinstance(v, int):
        return b"i%de" % v
    if isinstance(v, str):
        v = v.encode()
    if isinstance(v, bytes):
        return b"%d:%s" % (len(v), v)
    if isinstance(v, list):
        return b"l" + b"".join(bencode(x) for x in v) + b"e"
    items = sorted((k.encode() if isinstance(k, str) else k, x) for k, x in v.items())
    return b"d" + b"".join(bencode(k) + bencode(x) for k, x in items) + b"e"


IA_WEBSEED = "https://archive.org/download/"


def ia_torrent_webseed(data: bytes) -> bytes:
    """An Internet Archive torrent with ``url-list`` set to the canonical https download root only. The datanode hosts
    baked in when it was made (``ia700302.us.archive.org``…) go stale: aria2 hands the first pieces (the head a player
    needs) to those dead seeds and they stall there. The other keys, ``info`` included, are kept byte for byte, so the
    info hash does not change."""
    if data[:1] != b"d":
        raise ValueError("malformed torrent")
    try:
        entries, i = [], 1
        while data[i:i + 1] != b"e":
            k, j = _bdec(data, i)
            _, end = _bdec(data, j)
            if k != b"url-list":
                entries.append((k, data[i:end]))
            i = end
    except (IndexError, ValueError, RecursionError) as exc:
        raise ValueError("malformed torrent") from exc
    if i + 1 != len(data):
        raise ValueError("trailing data after torrent")
    entries.append((b"url-list", bencode(b"url-list") + bencode([IA_WEBSEED.encode()])))
    entries.sort(key=lambda e: e[0])
    return b"d" + b"".join(e[1] for e in entries) + b"e"


def _safe_part(p: Any) -> str:
    """One path component of a torrent (a hostile torrent may name ``..``, ``/etc`` or embed a slash)."""
    s = p.decode("utf-8", "replace") if isinstance(p, bytes) else ""
    if not s or s in (".", "..") or any(c in s for c in "/\\\0"):
        raise ValueError("the torrent has an unsafe file path")
    return s


def inside(root: Path, rel: str) -> Path | None:
    """``root / rel`` when it stays inside ``root`` (no absolute path, no ``..``), else None."""
    if not rel or rel.startswith(("/", "\\")) or "\0" in rel:
        return None
    parts = rel.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return None
    return root.joinpath(*parts)


def torrent_layout(data: bytes) -> dict[str, Any]:
    """``{name, piece_length, files: [{path, length, offset}]}`` of a .torrent (single- or multi-file). ``path`` is
    relative to aria2's ``--dir`` (multi-file torrents live in a folder named after the torrent). Raises ValueError on
    a malformed torrent or one with an unsafe path (``..``, absolute, an embedded separator)."""
    meta = bdecode(data)
    info = meta.get(b"info") if isinstance(meta, dict) else None
    if not isinstance(info, dict):
        raise ValueError("torrent has no info")
    name = _safe_part(info.get(b"name", b""))
    pl = int(info.get(b"piece length", 0))
    files, off = [], 0
    if b"files" in info:
        for f in info[b"files"]:
            parts = [_safe_part(p) for p in f.get(b"path", [])]
            if not parts:
                raise ValueError("the torrent has an unsafe file path")
            n = int(f.get(b"length", 0))
            files.append({"path": "/".join([name, *parts]), "length": n, "offset": off})
            off += n
    else:
        n = int(info.get(b"length", 0))
        files.append({"path": name, "length": n, "offset": 0})
    return {"name": name, "piece_length": pl, "files": files,
            "webseeds": [u.decode() for u in (meta.get(b"url-list") or []) if isinstance(u, bytes)]}


# ---------------------------------------------------------------------------------------------- aria2 control file
def parse_control(raw: bytes) -> dict[str, Any] | None:
    """aria2's ``.aria2`` control file (version 1, big-endian): piece length, total length and the bitfield of the pieces
    already written and verified. None when unreadable (half-written, an unknown version)."""
    try:
        if len(raw) < 6:
            return None
        version = struct.unpack(">H", raw[:2])[0]
        if version != 1:
            return None
        o = 6  # version + 4 bytes extension
        (hl,) = struct.unpack(">I", raw[o:o + 4])
        o += 4 + hl
        pl, total, _up = struct.unpack(">IQQ", raw[o:o + 20])
        o += 20
        (bl,) = struct.unpack(">I", raw[o:o + 4])
        o += 4
        bits = raw[o:o + bl]
        if len(bits) != bl or not pl:
            return None
        return {"piece_length": pl, "total": total, "bitfield": bits}
    except struct.error:
        return None


def build_control(piece_length: int, total: int, have: list[int], infohash: bytes = b"") -> bytes:
    """A control file (tests and fixtures): ``have`` = indices of finished pieces."""
    n = (total + piece_length - 1) // piece_length
    bits = bytearray((n + 7) // 8)
    for i in have:
        bits[i // 8] |= 0x80 >> (i % 8)
    return (struct.pack(">H", 1) + b"\0\0\0\0" + struct.pack(">I", len(infohash)) + infohash
            + struct.pack(">IQQ", piece_length, total, 0) + struct.pack(">I", len(bits)) + bytes(bits) + struct.pack(">I", 0))


def _piece_set(bits: bytes, i: int) -> bool:
    return 0 <= i // 8 < len(bits) and bool(bits[i // 8] & (0x80 >> (i % 8)))


class Window:
    """What of one file (inside an HTTP download or a torrent) is on disk now. Offsets are file-relative."""

    def __init__(self, path: Path, length: int, *, offset: int = 0, piece_length: int = 0, bitfield: bytes | None = None,
                 complete: bool = False) -> None:
        self.path, self.length, self.offset = path, length, offset
        self.piece_length, self.bitfield, self.complete = piece_length, bitfield or b"", complete

    def has(self, start: int, end: int) -> bool:
        """Bytes ``[start, end)`` are written (and verified)."""
        if end <= start:
            return True
        if self.complete:
            return end <= self.length
        if not self.piece_length or end > self.length:
            return False
        a, b = (self.offset + start) // self.piece_length, (self.offset + end - 1) // self.piece_length
        return all(_piece_set(self.bitfield, i) for i in range(a, b + 1))

    def contiguous(self, start: int = 0) -> int:
        """First byte at or after ``start`` that is not there yet (``length`` when everything from ``start`` is)."""
        if self.complete:
            return self.length
        if not self.piece_length:
            return start
        i = (self.offset + start) // self.piece_length
        while True:
            piece_end = (i + 1) * self.piece_length - self.offset
            if not _piece_set(self.bitfield, i):
                return max(start, i * self.piece_length - self.offset)
            if piece_end >= self.length:
                return self.length
            i += 1

    def fraction(self) -> float:
        if self.complete or not self.length:
            return 1.0 if self.complete else 0.0
        a, b = self.offset // self.piece_length, (self.offset + self.length - 1) // self.piece_length
        n = b - a + 1
        return sum(_piece_set(self.bitfield, i) for i in range(a, b + 1)) / n if n else 0.0


def window(d: Path, job: dict[str, Any]) -> Window | None:
    """The streaming window of a job's main file, or None (not streamable / not known yet)."""
    st = job.get("stream") or {}
    if not st.get("path"):
        st = _discover_stream(d, job)
        if not st:
            return None
    dl = d / "dl"
    path = inside(dl, str(st["path"]))
    if path is None:
        return None
    finished = exit_code(d, "exit") == "0" or job.get("state") in ("converting", "sharing")
    if finished:
        try:
            return Window(path, path.stat().st_size, complete=True)
        except OSError:
            return None
    cpath = inside(dl, str(st["control"])) if st.get("control") else None
    ctrl = parse_control(_read(cpath)) if cpath else None
    length, offset = int(st.get("length") or 0), int(st.get("offset") or 0)
    if not ctrl:
        return Window(path, length, offset=offset)
    if not length and not offset:  # an HTTP download whose size was not known up front: aria2 knows it now
        length = int(ctrl["total"])
    return Window(path, length, offset=offset, piece_length=ctrl["piece_length"], bitfield=ctrl["bitfield"])


def _read(p: Path) -> bytes:
    try:
        return p.read_bytes()
    except OSError:
        return b""


def _discover_stream(d: Path, job: dict[str, Any]) -> dict[str, Any] | None:
    """A magnet / user torrent: once aria2 saved the metadata (``--bt-save-metadata``), its largest playable file."""
    if job.get("kind") == "book":
        return None
    for t in sorted((d / "dl").glob("*.torrent")) + [d / "meta.torrent"]:
        try:
            lay = torrent_layout(t.read_bytes())
        except (OSError, ValueError):
            continue
        st = stream_entry(lay)
        if st:
            job["stream"] = st
            with contextlib.suppress(OSError):
                with locked(d, 1.0) as ok:
                    if ok:
                        fresh = read_job(d)
                        fresh["stream"] = st
                        write_job(d, fresh)
            return st
    return None


def stream_entry(lay: dict[str, Any], want: str | None = None) -> dict[str, Any] | None:
    """The stream record for a torrent layout: ``want`` (a path in it) or its largest streamable media file."""
    files = lay["files"]
    if want:
        cands = [f for f in files if f["path"] == want]
    else:
        junk = re.compile(r"(^|[\W_])(sample|trailer)([\W_]|$)", re.I)
        cands = [f for f in files if ext_of(f["path"]) in (VIDEO_EXT | AUDIO_EXT) and not junk.search(f["path"])]
        vids = [f for f in cands if ext_of(f["path"]) in VIDEO_EXT]
        cands = vids or cands
    if not cands:
        return None
    f = max(cands, key=lambda x: x["length"])
    multi = len(files) > 1 or f["path"] != lay["name"]
    return {"path": f["path"], "length": f["length"], "offset": f["offset"],
            "control": (lay["name"] if multi else f["path"]) + ".aria2"}


def mp4_moov(head: bytes, total: int) -> tuple[bool | None, int | None]:
    """Where an MP4's index (``moov``) is: ``(True, None)`` before the media data (plays from the first bytes),
    ``(False, offset)`` after it (needs the file's tail), ``(None, None)`` unknown from these bytes."""
    o = 0
    while o + 8 <= len(head):
        size, typ = struct.unpack(">I4s", head[o:o + 8])
        if size == 1 and o + 16 <= len(head):
            size = struct.unpack(">Q", head[o + 8:o + 16])[0]
        elif size == 0:
            size = total - o
        if typ == b"moov":
            return True, None
        if typ == b"mdat":
            return False, o + size
        if size < 8:
            return None, None
        o += size
    return None, None


def stream_state(d: Path, job: dict[str, Any], *, head_bytes: int = 4 * MiB) -> dict[str, Any] | None:
    """For the app's download card: the main file's name, type, size, how much is buffered and whether playback can
    start (enough of the beginning, and an MP4's index wherever it is)."""
    st = job.get("stream") or {}
    win = window(d, job)
    if not win or not win.length:
        return None
    name = Path(st.get("path") or win.path.name).name
    ext = ext_of(name)
    playable = ext in STREAMABLE_EXT
    need = min(win.length, max(head_bytes, win.length // 100))
    ready = playable and win.contiguous(0) >= need
    if ready and ext in ("mp4", "m4v", "mov") and not win.complete:
        try:
            with open(win.path, "rb") as fh:
                head = fh.read(min(need, 1 * MiB))
        except OSError:
            head = b""
        fast, moov_at = mp4_moov(head, win.length)
        if fast is False and moov_at is not None:
            ready = win.has(moov_at, win.length)
        elif fast is None:
            ready = win.has(max(0, win.length - 8 * MiB), win.length)
    return {"name": name, "mime": MIME.get(ext, "application/octet-stream"), "size": win.length, "playable": playable,
            "ready": bool(ready), "buffered": win.contiguous(0), "fraction": round(win.fraction(), 4),
            "complete": win.complete}


# ---------------------------------------------------------------------------------------------- aria2
ARIA2_VERSION = "1.37.0"
ARIA2_SHA256 = {
    "x86_64": "e0a09b12ef67f35f8a8e4fdddbec851d235b7c31da549d0578bff459032b499a",
    "aarch64": "0c681a89a40e0f82d1f5137608e86257eb0af201459c002941ea098f2b8c26b6",
}
ARIA2_URL = "https://github.com/abcfy2/aria2-static-build/releases/download/{v}/aria2-{arch}-linux-musl_static.zip"
#: eugeneware/ffmpeg-static b6.1.1 (FFmpeg 6.1.1, GPL static builds); sha256 of the .gz assets (GitHub release digests).
FFMPEG_VERSION = "b6.1.1"
FFMPEG_SHA256 = {
    "x86_64": "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa",
    "aarch64": "754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0",
}
FFMPEG_ASSET = {"x86_64": "ffmpeg-linux-x64.gz", "aarch64": "ffmpeg-linux-arm64.gz"}
FFMPEG_URL = "https://github.com/eugeneware/ffmpeg-static/releases/download/{v}/{asset}"
TRACKERS = ",".join([
    "udp://tracker.opentrackr.org:1337/announce", "udp://open.demonii.com:1337/announce",
    "udp://tracker.torrent.eu.org:451/announce", "udp://exodus.desync.com:6969/announce",
    "udp://open.stealth.si:80/announce", "udp://tracker.openbittorrent.com:6969/announce",
])


def _arch() -> str:
    m = platform.machine().lower()
    return {"x86_64": "x86_64", "amd64": "x86_64", "aarch64": "aarch64", "arm64": "aarch64"}.get(m, m)


def _runnable(p: Path, arg: str = "--version") -> bool:
    try:
        return subprocess.run([str(p), arg], capture_output=True, timeout=15).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _fetch(url: str, timeout: float) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - pinned release URLs
        return r.read(256 << 20)


def _pinned_tool(name: str, version: str, sha: str | None, url: str, unpack: Callable[[bytes], bytes],
                 check_arg: str = "--version") -> str:
    """A pinned static binary fetched once into ``$HERMES_HOME/.cache/vixi-media`` (or /tmp when the volume is noexec)."""
    if not sha:
        raise RuntimeError(f"no {name} build for this machine ({_arch()})")
    bases = (home() / ".cache" / "vixi-media", Path("/tmp/vixi-media"))
    for base in bases:
        exe = base / f"{name}-{version}"
        if exe.is_file() and _runnable(exe, check_arg):
            return str(exe)
    raw = _fetch(url, timeout=300)
    if hashlib.sha256(raw).hexdigest() != sha:
        raise RuntimeError(f"the {name} download did not match its pinned checksum")
    data = unpack(raw)
    for base in bases:
        try:
            base.mkdir(parents=True, exist_ok=True)
            exe = base / f"{name}-{version}"
            tmp = exe.with_name(exe.name + f".{os.getpid()}.tmp")
            tmp.write_bytes(data)
            tmp.chmod(stat.S_IRWXU)
            os.replace(tmp, exe)
            if _runnable(exe, check_arg):
                return str(exe)
        except OSError:
            continue
    raise RuntimeError(f"{name} could not be started on this instance")


def aria2_path() -> str:
    found = shutil.which("aria2c")
    if found:
        return found
    arch = _arch()
    return _pinned_tool("aria2c", ARIA2_VERSION, ARIA2_SHA256.get(arch), ARIA2_URL.format(v=ARIA2_VERSION, arch=arch),
                        lambda raw: zipfile.ZipFile(io.BytesIO(raw)).read("aria2c"))


def ffmpeg_path() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    arch = _arch()
    asset = FFMPEG_ASSET.get(arch, "")
    return _pinned_tool("ffmpeg", FFMPEG_VERSION, FFMPEG_SHA256.get(arch),
                        FFMPEG_URL.format(v=FFMPEG_VERSION, asset=asset), gzip.decompress, check_arg="-version")


def aria2_args(d: Path, *, legal: bool, stream: bool) -> list[str]:
    stall = BT_STALL_LEGAL_S if legal else BT_STALL_S
    args = [
        f"--dir={d / 'dl'}", "--seed-time=0", "--seed-ratio=0.0", "--max-upload-limit=256K",
        f"--bt-stop-timeout={stall}", f"--stop={JOB_HARD_STOP_S}", "--summary-interval=2", "--console-log-level=warn",
        "--show-console-readout=false", "--file-allocation=none", "--auto-file-renaming=false",
        "--allow-overwrite=true", "--max-connection-per-server=8", "--split=8", "--min-split-size=8M",
        "--max-concurrent-downloads=4", "--bt-save-metadata=true", "--follow-torrent=mem", "--follow-metalink=mem",
        "--enable-dht=true", f"--dht-file-path={media_root() / 'dht.dat'}", "--bt-enable-lpd=false",
        "--enable-peer-exchange=true", "--listen-port=6881-6999", "--dht-listen-port=6881-6999", f"--user-agent={UA}",
        "--disk-cache=16M", "--max-tries=5", "--retry-wait=5", "--connect-timeout=30", "--timeout=60",
        # The control file (*.aria2) carries the bitfield the streaming endpoint reads: keep it fresh.
        "--auto-save-interval=2", "--force-save=false",
    ]
    if not legal:
        args.append(f"--bt-tracker={TRACKERS}")
    if stream:
        # HTTP: pieces in file order (several connections still, each on the next piece). BitTorrent: the beginning and
        # the end first (an MP4 index may sit at the end); the rest follows aria2's rarest-first order.
        args += ["--stream-piece-selector=inorder", "--bt-prioritize-piece=head=32M,tail=16M"]
    for ca in ("/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/cert.pem"):
        if os.path.isfile(ca):
            args.append(f"--ca-certificate={ca}")
            break
    return args


_SIZE_RE = r"([\d.]+)(B|KiB|MiB|GiB|TiB)"
_LINE_RE = re.compile(r"\[#\w+ " + _SIZE_RE + "/" + _SIZE_RE + r"(?:\((\d+)%\))?(?: CN:(\d+))?(?: SD:(\d+))?"
                      r"(?: DL:" + _SIZE_RE + r")?(?: ETA:([\dhms]+))?\]")
_UNIT = {"B": 1, "KiB": 1024, "MiB": 1024 ** 2, "GiB": 1024 ** 3, "TiB": 1024 ** 4}


def parse_progress(log_text: str) -> dict[str, Any]:
    """Totals from aria2's last progress summary (one ``[#gid done/total(pct) CN SD DL ETA]`` line per download)."""
    block = log_text.rsplit("*** Download Progress Summary", 1)[-1] if "*** Download Progress Summary" in log_text else ""
    done = total = speed = 0.0
    peers = seeds = 0
    eta = None
    metadata = "[METADATA]" in block
    for m in _LINE_RE.finditer(block):
        done += float(m.group(1)) * _UNIT[m.group(2)]
        total += float(m.group(3)) * _UNIT[m.group(4)]
        peers += int(m.group(6) or 0)
        seeds += int(m.group(7) or 0)
        if m.group(8):
            speed += float(m.group(8)) * _UNIT[m.group(9)]
        eta = m.group(10) or eta
    return {"done": int(done), "total": int(total), "speed": int(speed), "peers": peers, "seeds": seeds, "eta": eta,
            "fetching_metadata": metadata and total == 0}


def read_log(d: Path, name: str = "aria2.log") -> str:
    try:
        with open(d / name, "rb") as fh:
            fh.seek(0, 2)
            n = fh.tell()
            fh.seek(max(0, n - 64 * 1024))
            return fh.read().decode("utf-8", "replace")
    except OSError:
        return ""


def log_tail(d: Path) -> str:
    lines = [ln.strip() for ln in read_log(d).splitlines() if "Exception:" in ln or "errorCode=" in ln]
    return "\n".join(dict.fromkeys(lines[-4:]))[-500:]


ARIA2_EXIT = {"2": "it timed out", "3": "the file was not found (404)", "6": "a network problem", "7": "it was stopped",
              "9": "not enough disk space", "19": "a DNS failure", "22": "the server refused it",
              "24": "authorization failed", "29": "the server is busy (HTTP 503), try again in a minute",
              "1": "an unknown error"}


def aria2_error(code: str, tail: str) -> str:
    why = ARIA2_EXIT.get(code, f"aria2 exit {code}")
    if "bt-stop-timeout" in tail or (code == "7" and "speed" in tail.lower()):
        why = "no one is sharing it right now (no download speed for several minutes)"
    return f"the download failed: {why}" + (f". Last log lines: {tail}" if tail else "")


def start_aria2(d: Path, job: dict[str, Any], plan: dict[str, Any]) -> None:
    """Starts (or restarts, for the HTTP fallback) aria2 for ``plan``: ``{"torrent": path, "select": "1,4"}`` or
    ``{"input": [lines]}`` or ``{"uris": [...]}``. Updates ``job`` in place (pid, plan)."""
    exe = aria2_path()
    torrent = bool(plan.get("torrent")) or any(str(u).startswith("magnet:") for u in plan.get("uris") or [])
    cmd = [exe, *aria2_args(d, legal=bool(job.get("legal")), stream=job.get("kind") in ("movie", "music", "other"))]
    if plan.get("input"):
        (d / "input.txt").write_text("\n".join(plan["input"]) + "\n", encoding="utf-8")
        cmd.append(f"--input-file={d / 'input.txt'}")
    if plan.get("torrent"):
        if plan.get("select"):
            cmd.append(f"--select-file={plan['select']}")
        cmd.append(str(plan["torrent"]))
    cmd += list(plan.get("uris") or [])
    for name in ("exit", "aria2.log"):
        (d / name).unlink(missing_ok=True)
    media_root().mkdir(parents=True, exist_ok=True)
    job["pid"] = spawn(d, cmd, log="aria2.log", exit_file="exit")
    job["started"] = time.time()
    job["via"] = "torrent" if torrent else "http"


# ---------------------------------------------------------------------------------------------- remux decision
_STREAM_RE = re.compile(r"Stream #\d+:\d+(?:\[[^\]]*\])?(?:\([^)]*\))?: (Video|Audio): ([A-Za-z0-9_]+)")
_DUR_RE = re.compile(r"Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)")


def parse_probe(stderr: str) -> dict[str, Any]:
    """Codecs and duration from ``ffmpeg -hide_banner -i <file>`` (no ffprobe in the static build set)."""
    video = audio = None
    for kind, codec in _STREAM_RE.findall(stderr):
        if kind == "Video" and video is None and codec not in ("mjpeg", "png"):  # cover art is a "video" stream
            video = codec.lower()
        elif kind == "Audio" and audio is None:
            audio = codec.lower()
    m = _DUR_RE.search(stderr)
    dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else None
    return {"video": video, "audio": audio, "duration": dur}


#: ffmpeg reads only the local file (no http/tcp/concat/subfile from inside a hostile container or playlist).
FFMPEG_INPUT_GUARD = ["-protocol_whitelist", "file"]


def ffmpeg_threads() -> int:
    """Half the cores (at least 1): a transcode leaves room for the agent and the files sidecar."""
    return max(1, (os.cpu_count() or 2) // 2)


def probe(path: Path) -> dict[str, Any]:
    p = subprocess.run([ffmpeg_path(), "-hide_banner", "-nostdin", *FFMPEG_INPUT_GUARD, "-i", str(path)],
                       capture_output=True, text=True, timeout=60)
    return parse_probe(p.stderr or "")


VIDEO_COPY = {"h264", "hevc"}
AUDIO_COPY_MP4 = {"aac", "mp3"}
AUDIO_KEEP = {"mp3", "aac", "flac", "alac"} | {f"pcm_{x}" for x in ("s16le", "s24le", "s16be", "u8", "f32le")}
#: VP8/VP9/AV1 WebM plays in Chrome, Firefox, Edge, Safari 17.4+ (macOS and iOS): long ones are kept as they are
#: instead of a multi-hour H.264 transcode on the instance; short ones are transcoded so older iPhones play them too.
WEBM_KEEP_OVER_S = 30 * 60
MAX_TRANSCODE_S = 4 * 3600


def plan_remux(name: str, info: dict[str, Any], kind: str) -> dict[str, Any]:
    """What to do so every target browser plays the file: ``keep``, ``remux`` (copy the streams into MP4 / M4A) or
    ``transcode`` (re-encode what no browser plays everywhere). ``args`` are the ffmpeg output options."""
    ext = ext_of(name)
    v, a, dur = info.get("video"), info.get("audio"), info.get("duration")
    if kind == "audio" or (not v and a):
        if ext in SAFE_EXT and (a in AUDIO_KEEP or a is None):
            return {"action": "keep", "reason": "browser-playable audio"}
        if a in ("aac", "alac"):
            return {"action": "remux", "out_ext": "m4a", "args": ["-vn", "-c:a", "copy", "-movflags", "+faststart"],
                    "reason": f"{a} audio in .{ext}: copied into M4A"}
        if a == "mp3":
            return {"action": "remux", "out_ext": "mp3", "args": ["-vn", "-c:a", "copy"], "reason": "MP3 audio: copied"}
        return {"action": "transcode", "out_ext": "m4a", "args": ["-vn", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
                "reason": f"{a or 'unknown'} audio: Safari does not play it everywhere, re-encoded to AAC"}
    if not v:
        return {"action": "keep", "reason": "no video or audio stream found"}
    a_ok = a is None or a in AUDIO_COPY_MP4
    if ext in ("mp4", "m4v", "mov") and v in VIDEO_COPY and a_ok:
        return {"action": "keep", "reason": "browser-playable MP4"}
    audio_args = ["-c:a", "copy"] if a_ok else ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]
    maps = ["-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn"]
    if v in VIDEO_COPY:
        tag = ["-tag:v", "hvc1"] if v == "hevc" else []
        return {"action": "remux", "out_ext": "mp4",
                "args": [*maps, "-c:v", "copy", *tag, *audio_args, "-movflags", "+faststart"],
                "reason": f"{v} video in .{ext}: copied into MP4" + ("" if a_ok else f", {a} audio re-encoded to AAC")}
    if ext == "webm" and v in ("vp8", "vp9", "av1") and (dur is None or dur > WEBM_KEEP_OVER_S):
        return {"action": "keep", "reason": "long WebM: plays in current browsers (Safari 17.4+), kept as it is"}
    if dur is not None and dur > MAX_TRANSCODE_S:
        return {"action": "keep", "reason": f"{v} video over {MAX_TRANSCODE_S // 3600} h: too long to re-encode here"}
    return {"action": "transcode", "out_ext": "mp4",
            "args": [*maps, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
                     "-vf", "scale='min(1920,iw)':-2", "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-movflags", "+faststart"],
            "reason": f"{v} video: no browser plays it everywhere, re-encoded to H.264 MP4"}


# ---------------------------------------------------------------------------------------------- picking files
def pick_files(dl: Path, kind: str, want: list[str] | None = None) -> list[Path]:
    """The files to hand over: ``want`` (paths relative to ``dl`` chosen up front) when given, else a movie's largest
    video (samples/trailers skipped) plus same-folder subtitles, an album's tracks, or a book's largest file."""
    if want:
        out = [p for p in (inside(dl, w) for w in want) if p is not None and p.is_file() and p.stat().st_size > 0]
        if out:
            return out
    files = [p for p in dl.rglob("*") if p.is_file() and not p.name.endswith((".aria2", ".torrent")) and p.stat().st_size > 0]
    junk = re.compile(r"(^|[\W_])(sample|trailer)([\W_]|$)", re.I)
    videos = [p for p in files if ext_of(p.name) in VIDEO_EXT and not junk.search(p.name)]
    audio = sorted((p for p in files if ext_of(p.name) in AUDIO_EXT), key=lambda p: str(p).lower())
    books = [p for p in files if ext_of(p.name) in BOOK_EXT and not junk.search(p.name)]
    order = {"music": (audio, videos, books), "book": (books, videos, audio)}.get(kind, (videos, audio, books))
    for group in order:
        if not group:
            continue
        if group is videos:
            main = max(videos, key=lambda p: p.stat().st_size)
            subs = [p for p in files if ext_of(p.name) in SUB_EXT and p.parent == main.parent][:3]
            return [main, *subs]
        if group is audio:
            return audio[:MAX_AUDIO_TRACKS]
        return [max(group, key=lambda p: p.stat().st_size)]
    return sorted(files, key=lambda p: p.stat().st_size, reverse=True)[:1]


# ---------------------------------------------------------------------------------------------- state machine
ShareFn = Callable[[Path, "str | None"], dict[str, Any]]


def advance(d: Path, share: ShareFn | None) -> dict[str, Any]:
    """Moves a job on from what is on disk (aria2 / ffmpeg exit codes, limits, the HTTP fallback, conversion,
    hand-over through ``share``). Safe to call from several processes; returns the current job record."""
    with locked(d) as ok:
        job = read_job(d)
        if not ok or job.get("state") in ("done", "failed", "cancelled"):
            return job
        if (d / CANCEL_MARK).exists():
            return _finish_cancel(d, job)
        state = job.get("state")
        if state == "downloading":
            job = _advance_download(d, job)
        if job.get("state") == "converting":
            job = _advance_convert(d, job)
        if job.get("state") == "sharing" and share is not None:
            job = _handover(d, job, share)
        if (d / CANCEL_MARK).exists() and job.get("state") != "done":  # cancelled while this ran
            return _finish_cancel(d, job)
        write_job(d, job)
        return job


def _advance_download(d: Path, job: dict[str, Any]) -> dict[str, Any]:
    code = exit_code(d, "exit")
    if code is None and not alive(job.get("pid")):
        code = exit_code(d, "exit")  # it may have exited between the two checks
        if code is None:
            job.update(state="failed", error="the download stopped unexpectedly (the instance may have restarted)")
            return job
    if code is None:
        prog = parse_progress(read_log(d))
        if prog["done"] > MAX_JOB_BYTES or (prog["total"] and prog["total"] > MAX_JOB_BYTES):
            stop_pid(job.get("pid"))
            job.update(state="failed", error=f"bigger than the {human(MAX_JOB_BYTES)} limit, stopped")
        elif prog["total"] and prog["total"] - prog["done"] > free_bytes() - KEEP_FREE_BYTES:
            stop_pid(job.get("pid"))
            job.update(state="failed", error="not enough free space on your Vixi for this download, stopped")
        else:
            job["progress"] = prog
        return job
    why = limit_error(d)
    if why:  # the watchdog stopped it: no HTTP fallback (it would hit the same limit)
        job.update(state="failed", error=why)
        shutil.rmtree(d / "dl", ignore_errors=True)
        return job
    if code != "0":
        fb = job.get("fallback")
        if fb and job.get("via") == "torrent":
            # The Internet Archive torrent stalled or was out of date: the same files over plain HTTP.
            shutil.rmtree(d / "dl", ignore_errors=True)
            (d / "dl").mkdir()
            job["fallback"] = None
            job["fell_back"] = aria2_error(code, log_tail(d))[:300]
            job["stream"] = job.get("fallback_stream")
            job["want"] = job.get("fallback_want") or job.get("want")
            start_aria2(d, job, {"input": fb})
            return job
        job.update(state="failed", error=aria2_error(code, log_tail(d)))
        return job
    picked = pick_files(d / "dl", job.get("kind") or "other", job.get("want"))
    if not picked:
        job.update(state="failed", error="the download finished but held no file")
        return job
    job["handover"] = [str(p.relative_to(d / "dl")) for p in picked]
    job["progress"] = {**(job.get("progress") or {}), "done": sum(p.stat().st_size for p in picked)}
    main = picked[0]
    if ext_of(main.name) in (VIDEO_EXT | AUDIO_EXT) - SAFE_EXT or (ext_of(main.name) in ("mp4", "m4v", "mov") and job.get("probe_mp4")):
        if _start_convert(d, job, main):
            return job
    job["state"] = "sharing"
    return job


def _start_convert(d: Path, job: dict[str, Any], main: Path) -> bool:
    kind = "audio" if ext_of(main.name) in AUDIO_EXT else "video"
    try:
        info = probe(main)
    except Exception as exc:  # noqa: BLE001 - no ffmpeg here: hand the original over
        job["convert_note"] = f"not converted ({str(exc)[:120]})"
        return False
    plan = plan_remux(main.name, info, kind)
    job["remux"] = {"action": plan["action"], "reason": plan["reason"], "probe": info}
    if plan["action"] == "keep":
        return False
    if main.stat().st_size + KEEP_FREE_BYTES > free_bytes():
        job["convert_note"] = "not converted: not enough free space for a converted copy"
        return False
    out = main.with_name(main.stem + ".play." + plan["out_ext"])
    # Local files only: an "MP4" that is really an HLS / concat playlist must not make ffmpeg fetch other URLs.
    cmd = [ffmpeg_path(), "-hide_banner", "-nostdin", "-y", *FFMPEG_INPUT_GUARD, "-i", str(main),
           "-threads", str(ffmpeg_threads()), *plan["args"], str(out)]
    for name in ("convert.exit", "convert.log"):
        (d / name).unlink(missing_ok=True)
    job["convert"] = {"src": str(main.relative_to(d / "dl")), "out": str(out.relative_to(d / "dl")),
                      "pid": spawn(d, cmd, log="convert.log", exit_file="convert.exit", max_s=CONVERT_HARD_STOP_S,
                                   max_bytes=main.stat().st_size * 3 + 2 * GiB, limit_file="convert.limit", nice=True),
                      "started": time.time(), "duration": info.get("duration")}
    job["state"] = "converting"
    return True


_TIME_RE = re.compile(r"time=(\d+):(\d\d):(\d\d(?:\.\d+)?)")


def _advance_convert(d: Path, job: dict[str, Any]) -> dict[str, Any]:
    conv = job.get("convert") or {}
    code = exit_code(d, "convert.exit")
    if code is None:
        if not alive(conv.get("pid")) or time.time() - float(conv.get("started") or 0) > CONVERT_HARD_STOP_S:
            stop_pid(conv.get("pid"))
            code = "timeout"
        else:
            m = _TIME_RE.findall(read_log(d, "convert.log")[-4000:])
            if m and conv.get("duration"):
                h, mi, s = m[-1]
                conv["pct"] = min(99, int(100 * (int(h) * 3600 + int(mi) * 60 + float(s)) / conv["duration"]))
                job["convert"] = conv
            return job
    out = d / "dl" / conv.get("out", "")
    why = limit_error(d, "convert.limit")
    if why:
        job["convert_note"] = f"the conversion was stopped ({why.replace(', stopped', '')}); the original file is handed over"
        code = "limit"
    if code == "0" and out.is_file() and out.stat().st_size > 0:
        src = conv.get("src")
        job["handover"] = [conv["out"] if h == src else h for h in job.get("handover") or []]
        with contextlib.suppress(OSError):
            (d / "dl" / src).unlink()
        job["converted"] = conv["out"]
    else:
        job.setdefault("convert_note", "the conversion failed; the original file is handed over")
        with contextlib.suppress(OSError):
            out.unlink()
    job["state"] = "sharing"
    return job


def _handover(d: Path, job: dict[str, Any], share: ShareFn) -> dict[str, Any]:
    paths = [d / "dl" / h for h in job.get("handover") or []]
    shared = []
    raised = False
    for p in paths:
        if p.is_file():
            try:
                shared.append(share(p, job.get("session")))
            except Exception as exc:  # noqa: BLE001
                raised = True
                shared.append({"ok": False, "name": p.name, "error": {"code": "share_failed", "message": str(exc)[:200]}})
    if raised and not any(s.get("ok") for s in shared):
        # The files service could not be reached (agent restarting, socket gone): the download is complete on disk, so
        # the next poll tries again instead of failing it, for up to SHARE_RETRY_S.
        since = float(job.setdefault("share_retry_since", time.time()))
        if time.time() - since < SHARE_RETRY_S:
            return job
    job.pop("share_retry_since", None)
    job["files"] = shared
    job["state"] = "done" if any(s.get("ok") for s in shared) else "failed"
    if job["state"] == "failed":
        job["error"] = "; ".join(str((s.get("error") or {}).get("message")) for s in shared)[:500] or "nothing to hand over"
    else:
        shutil.rmtree(d / "dl", ignore_errors=True)
    return job


CANCEL_MARK = "cancel"
SHARE_RETRY_S = 15 * 60


def _finish_cancel(d: Path, job: dict[str, Any]) -> dict[str, Any]:
    """Under the job lock: stop aria2 / ffmpeg (TERM, then KILL), delete what was downloaded, mark it cancelled."""
    stop_pid(job.get("pid"))
    stop_pid((job.get("convert") or {}).get("pid"))
    shutil.rmtree(d / "dl", ignore_errors=True)
    job["state"] = "cancelled"
    job.pop("stream", None)
    write_job(d, job)
    return job


def cancel(d: Path) -> dict[str, Any]:
    """Cancels a job. The marker comes first, so a hand-over or conversion step running elsewhere (holding the lock)
    ends as cancelled instead of overwriting this; the processes are stopped at once either way."""
    job = read_job(d)
    if job.get("state") in ("done", "failed", "cancelled"):
        return job
    (d / CANCEL_MARK).write_text("1")
    stop_pid(job.get("pid"))
    stop_pid((job.get("convert") or {}).get("pid"))
    with locked(d, 10.0) as ok:
        job = read_job(d)
        if job.get("state") in ("done", "cancelled"):
            return job
        if ok:
            return _finish_cancel(d, job)
    # Someone else holds the lock (a long hand-over): it sees the marker and finishes the cancel itself.
    job["state"] = "cancelled"
    return job


def public_status(d: Path, job: dict[str, Any]) -> dict[str, Any]:
    """The download card's view of a job (files sidecar ``GET /hermes-cloud/files/media/<job>``)."""
    out: dict[str, Any] = {"id": job["id"], "title": job.get("title"), "kind": job.get("kind"), "state": job.get("state"),
                           "source": job.get("source"), "license": job.get("license"), "via": job.get("via"),
                           "attribution": job.get("attribution")}
    p = job.get("progress") or {}
    if job.get("state") == "downloading":
        out["progress"] = {k: p.get(k) for k in ("done", "total", "speed", "eta", "peers", "seeds", "fetching_metadata")}
        if job.get("fell_back"):
            out["note"] = "switched to a direct download"
    if job.get("state") == "converting":
        out["progress"] = {"convertPct": (job.get("convert") or {}).get("pct"), "reason": (job.get("remux") or {}).get("reason")}
    if job.get("state") in ("downloading", "converting"):
        with contextlib.suppress(Exception):
            out["stream"] = stream_state(d, job)
    if job.get("state") == "done":
        out["files"] = [{k: f.get(k) for k in ("id", "name", "kind", "size", "mime")} for f in job.get("files") or [] if f.get("ok")]
    if job.get("state") == "failed":
        out["error"] = job.get("error") or "the download failed"
    return out
