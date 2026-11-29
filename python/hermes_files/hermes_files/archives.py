"""Archives: listing (no extraction), safe extraction (zip-slip/symlink/bomb safe, byte-capped), creation."""

from __future__ import annotations

import bz2
import gzip
import lzma
import os
import shutil
import stat
import tarfile
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO

from .core import Result
from .sniff import Detected, detect
from .util import ToolError, check_jail, human_size, in_jail, tmp_dir

MAX_LIST = 5000
MAX_ENTRIES_EXTRACT = 50000
DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024


def _entry(name: str, size: int | None, csize: int | None = None, is_dir: bool = False, **kw: Any) -> dict[str, Any]:
    e = {"name": name, "size": size, "isDir": is_dir}
    if csize is not None:
        e["compressed"] = csize
    e.update({k: v for k, v in kw.items() if v})
    return e


def list_archive(path: Path, det: Detected | None = None, limit: int = MAX_LIST) -> dict[str, Any]:
    det = det or detect(path)
    fmt = det.fmt
    entries: list[dict[str, Any]] = []
    notes: list[str] = []
    encrypted = False
    total_entries = 0
    if fmt in ("zip", "jar") or det.kind in ("document", "spreadsheet", "presentation", "model3d") and zipfile.is_zipfile(path):
        try:
            with zipfile.ZipFile(path) as z:
                infos = z.infolist()
        except zipfile.BadZipFile as e:
            raise ToolError("corrupt", f"bad zip: {e}") from e
        total_entries = len(infos)
        for i in infos[:limit]:
            enc = bool(i.flag_bits & 1)
            encrypted |= enc
            entries.append(_entry(i.filename, i.file_size, i.compress_size, i.is_dir(), encrypted=enc))
    elif fmt in ("tar", "tgz", "tbz2", "txz"):
        try:
            with tarfile.open(path, mode="r|*") as t:
                for m in t:
                    total_entries += 1
                    if len(entries) < limit:
                        kind = "symlink" if m.issym() else "hardlink" if m.islnk() else None
                        entries.append(_entry(m.name, m.size, None, m.isdir(), link=kind))
                    if total_entries >= 200000:
                        notes.append("listing stopped after 200000 entries")
                        break
        except (tarfile.TarError, EOFError, OSError, zlib_error()) as e:
            notes.append(f"tar stream ended early: {e}")
    elif fmt == "7z":
        import py7zr

        try:
            with py7zr.SevenZipFile(path, mode="r") as z:
                encrypted = bool(z.needs_password())
                files = z.list()
        except py7zr.exceptions.PasswordRequired:
            files, encrypted = [], True
            notes.append("7z headers are encrypted; listing needs a password")
        except Exception as e:
            raise ToolError("corrupt", f"bad 7z archive: {e}") from e
        total_entries = len(files)
        for f in files[:limit]:
            entries.append(_entry(f.filename, f.uncompressed, f.compressed, f.is_directory))
    elif fmt == "rar":
        import rarfile

        try:
            with rarfile.RarFile(str(path)) as r:
                infos = r.infolist()
                encrypted = bool(r.needs_password())
        except rarfile.Error as e:
            raise ToolError("corrupt", f"bad rar archive: {e}") from e
        total_entries = len(infos)
        for i in infos[:limit]:
            entries.append(_entry(i.filename, i.file_size, i.compress_size, i.is_dir(), encrypted=i.needs_password()))
    elif fmt in ("gz", "bz2", "xz", "zst"):
        name = _single_name(path, fmt)
        size = None
        if fmt == "gz":
            try:
                with open(path, "rb") as f:
                    f.seek(-4, os.SEEK_END)
                    size = int.from_bytes(f.read(4), "little")
                notes.append("gzip size is the trailer value (mod 4 GiB)")
            except OSError:
                pass
        entries.append(_entry(name, size))
        total_entries = 1
    else:
        raise ToolError("unsupported", f"cannot list {fmt} archives")
    total = sum(e["size"] or 0 for e in entries)
    if total_entries > len(entries):
        notes.append(f"listing shows {len(entries)} of {total_entries} entries")
    return {"format": fmt, "entries": entries, "entryCount": total_entries, "totalSize": total,
            "encrypted": encrypted, "notes": notes}


def zlib_error():
    import zlib

    return zlib.error


def _single_name(path: Path, fmt: str) -> str:
    if fmt == "gz":
        try:
            with open(path, "rb") as f:
                head = f.read(1024)
            if len(head) > 10 and head[3] & 0x08:
                start = 10
                if head[3] & 0x04:
                    start += 2 + int.from_bytes(head[10:12], "little")
                end = head.find(b"\x00", start)
                if end > start:
                    return PurePosixPath(head[start:end].decode("latin-1")).name or "data"
        except OSError:
            pass
    stem = path.name
    for ext in (".gz", ".bz2", ".xz", ".zst", ".gzip"):
        if stem.lower().endswith(ext):
            return stem[: -len(ext)] or "data"
    return stem + ".out"


def inspect_archive(path: Path, det: Detected, res: Result) -> None:
    info = list_archive(path, det)
    res.meta.update({"format": info["format"], "entries": info["entryCount"], "totalUncompressed": info["totalSize"],
                     "encrypted": info["encrypted"]})
    for n in info["notes"]:
        res.note(n)
    lines = []
    for e in info["entries"]:
        size = "" if e["size"] is None else human_size(e["size"])
        lines.append(f"{'d' if e['isDir'] else '-'} {size:>10}  {e['name']}" + (" [encrypted]" if e.get("encrypted") else "")
                     + (f" -> {e['link']}" if e.get("link") else ""))
    res.add(f"{info['entryCount']} entries, {human_size(info['totalSize'])} uncompressed\n" + "\n".join(lines))
    shown = 0
    for name, text in _text_members(path, info["format"]):
        if not res.add(f"\n--- {name} ---\n{text}"):
            break
        shown += 1
    res.note(f"showing the text of {shown} small text file(s) inside; use `archive extract` to unpack everything"
             if shown else "archive contents are listed, not extracted; use `archive extract` to unpack")


PREVIEW_MEMBERS = 20
PREVIEW_MEMBER_BYTES = 64 * 1024
PREVIEW_CHARS = 4000
TEXT_EXT = {".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf",
            ".xml", ".html", ".htm", ".py", ".js", ".ts", ".tsx", ".jsx", ".java", ".c", ".h", ".cpp", ".go", ".rs",
            ".rb", ".php", ".sh", ".sql", ".log", ".env.example", ".rst", ".tex", ".srt", ".vtt"}


def _as_text(name: str, raw: bytes) -> str | None:
    """Decoded text of a small member that looks like text (known extension or clean UTF-8), else None."""
    if b"\0" in raw[:4096]:
        return None
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        if PurePosixPath(name).suffix.lower() not in TEXT_EXT:
            return None
        text = raw.decode("latin-1")
    return text[:PREVIEW_CHARS] + ("\n…" if len(text) > PREVIEW_CHARS else "")


def _text_members(path: Path, fmt: str):
    """(name, text) for up to PREVIEW_MEMBERS small text files in a zip or tar, read in memory with a byte cap
    (never extracted; encrypted, oversized and binary members are skipped)."""
    n = 0
    try:
        if fmt == "zip":
            with zipfile.ZipFile(path) as z:
                for zi in z.infolist():
                    if n >= PREVIEW_MEMBERS:
                        return
                    if zi.is_dir() or zi.flag_bits & 0x1 or zi.file_size > PREVIEW_MEMBER_BYTES:
                        continue
                    with z.open(zi) as fh:
                        raw = fh.read(PREVIEW_MEMBER_BYTES + 1)
                    text = None if len(raw) > PREVIEW_MEMBER_BYTES else _as_text(zi.filename, raw)
                    if text is not None:
                        n += 1
                        yield zi.filename, text
        elif fmt.startswith("tar") or fmt in ("tgz", "tbz2", "txz"):
            with tarfile.open(path) as t:
                for ti in t:
                    if n >= PREVIEW_MEMBERS:
                        return
                    if not ti.isreg() or ti.size > PREVIEW_MEMBER_BYTES:
                        continue
                    fh = t.extractfile(ti)
                    raw = fh.read(PREVIEW_MEMBER_BYTES + 1) if fh else b""
                    text = None if len(raw) > PREVIEW_MEMBER_BYTES else _as_text(ti.name, raw)
                    if text is not None:
                        n += 1
                        yield ti.name, text
    except (zipfile.BadZipFile, tarfile.TarError, OSError, RuntimeError, EOFError, zlib_error()):
        return


# ---------------------------------------------------------------- extraction

def _safe_rel(name: str) -> PurePosixPath | None:
    name = name.replace("\\", "/")
    if not name or "\x00" in name:
        return None
    p = PurePosixPath(name)
    if p.is_absolute() or (len(name) > 1 and name[1] == ":"):
        return None
    parts = [x for x in p.parts if x not in ("", ".")]
    if not parts or any(x == ".." for x in parts):
        return None
    return PurePosixPath(*parts)


class _Budget:
    def __init__(self, max_bytes: int):
        self.max = max_bytes
        self.used = 0
        self.files = 0

    def copy(self, src: BinaryIO, dest: Path) -> int:
        dest.parent.mkdir(parents=True, exist_ok=True)
        n = 0
        try:
            with open(dest, "xb") as out:
                while True:
                    chunk = src.read(1 << 20)
                    if not chunk:
                        break
                    n += len(chunk)
                    self.used += len(chunk)
                    if self.used > self.max:
                        raise ToolError("too_large", f"extraction exceeds the {human_size(self.max)} cap (--max-bytes)")
                    out.write(chunk)
        except FileExistsError as e:
            raise ToolError("unsafe_archive", f"duplicate entry {dest.name}") from e
        except ToolError:
            dest.unlink(missing_ok=True)
            raise
        self.files += 1
        return n


def extract_archive(path: Path, out_dir: Path, max_bytes: int = DEFAULT_MAX_BYTES) -> dict[str, Any]:
    det = detect(path)
    check_jail(out_dir, "output")
    out_dir.mkdir(parents=True, exist_ok=True)
    root = out_dir.resolve()
    budget = _Budget(max_bytes)
    skipped: list[str] = []
    written: list[str] = []

    def target(name: str) -> Path | None:
        rel = _safe_rel(name)
        if rel is None:
            skipped.append(f"{name} (unsafe path)")
            return None
        dest = (root / rel)
        # Parents must not be symlinks planted earlier (we never create symlinks, but out_dir may pre-exist).
        cur = root
        for part in rel.parts[:-1]:
            cur = cur / part
            if cur.is_symlink():
                skipped.append(f"{name} (path through a symlink)")
                return None
        if not str(dest.resolve(strict=False)).startswith(str(root) + os.sep):
            skipped.append(f"{name} (escapes the target)")
            return None
        if dest.exists():
            skipped.append(f"{name} (already exists)")
            return None
        return dest

    def count():
        if budget.files + len(skipped) > MAX_ENTRIES_EXTRACT:
            raise ToolError("too_large", f"archive has more than {MAX_ENTRIES_EXTRACT} entries")

    fmt = det.fmt
    if fmt in ("zip", "jar") or zipfile.is_zipfile(path) and fmt not in ("7z", "rar"):
        with zipfile.ZipFile(path) as z:
            for i in z.infolist():
                count()
                if i.is_dir():
                    rel = _safe_rel(i.filename)
                    if rel:
                        (root / rel).mkdir(parents=True, exist_ok=True)
                    continue
                if stat.S_ISLNK(i.external_attr >> 16):
                    skipped.append(f"{i.filename} (symlink)")
                    continue
                if i.flag_bits & 1:
                    skipped.append(f"{i.filename} (encrypted)")
                    continue
                dest = target(i.filename)
                if dest is None:
                    continue
                try:
                    with z.open(i) as src:
                        budget.copy(src, dest)
                except (zipfile.BadZipFile, NotImplementedError, zlib_error(), EOFError) as e:
                    dest.unlink(missing_ok=True)
                    skipped.append(f"{i.filename} ({e})")
                    continue
                written.append(str(dest.relative_to(root)))
    elif fmt in ("tar", "tgz", "tbz2", "txz"):
        try:
            with tarfile.open(path, mode="r|*") as t:
                for m in t:
                    count()
                    if m.isdir():
                        rel = _safe_rel(m.name)
                        if rel:
                            (root / rel).mkdir(parents=True, exist_ok=True)
                        continue
                    if not m.isfile():
                        skipped.append(f"{m.name} ({'link' if m.issym() or m.islnk() else 'special file'})")
                        continue
                    dest = target(m.name)
                    if dest is None:
                        continue
                    src = t.extractfile(m)
                    if src is None:
                        continue
                    budget.copy(src, dest)
                    written.append(str(dest.relative_to(root)))
        except (tarfile.TarError, EOFError, zlib_error(), lzma.LZMAError, OSError) as e:
            if isinstance(e, ToolError):
                raise
            skipped.append(f"(stream error: {e})")
    elif fmt in ("gz", "bz2", "xz"):
        opener = {"gz": gzip.open, "bz2": bz2.open, "xz": lzma.open}[fmt]
        dest = target(_single_name(path, fmt))
        if dest is not None:
            try:
                with opener(path, "rb") as src:
                    budget.copy(src, dest)
                written.append(str(dest.relative_to(root)))
            except (OSError, EOFError, lzma.LZMAError, zlib_error()) as e:
                dest.unlink(missing_ok=True)
                raise ToolError("corrupt", f"cannot decompress: {e}") from e
    elif fmt == "7z":
        _extract_7z(path, root, budget, target, written, skipped)
    elif fmt == "rar":
        import rarfile

        try:
            with rarfile.RarFile(str(path)) as r:
                for i in r.infolist():
                    count()
                    if i.is_dir():
                        continue
                    if i.is_symlink() if hasattr(i, "is_symlink") else False:
                        skipped.append(f"{i.filename} (symlink)")
                        continue
                    if i.needs_password():
                        skipped.append(f"{i.filename} (encrypted)")
                        continue
                    dest = target(i.filename)
                    if dest is None:
                        continue
                    with r.open(i) as src:
                        budget.copy(src, dest)
                    written.append(str(dest.relative_to(root)))
        except rarfile.RarCannotExec as e:
            raise ToolError("tool_missing", "RAR extraction needs unar/unrar/7z (none found)") from e
        except rarfile.Error as e:
            raise ToolError("corrupt", f"bad rar archive: {e}") from e
    else:
        raise ToolError("unsupported", f"cannot extract {fmt}")
    return {"outDir": str(root), "files": written[:2000], "fileCount": len(written), "bytes": budget.used,
            "skipped": skipped[:500]}


def _extract_7z(path: Path, root: Path, budget: _Budget, target, written: list[str], skipped: list[str]) -> None:
    import py7zr

    try:
        with py7zr.SevenZipFile(path, mode="r") as z:
            if z.needs_password():
                raise ToolError("encrypted", "7z archive is password-protected")
            infos = z.list()
            declared = sum(f.uncompressed or 0 for f in infos if not f.is_directory)
            if declared > budget.max:
                raise ToolError("too_large", f"archive expands to {human_size(declared)} (> --max-bytes)")
            if len(infos) > MAX_ENTRIES_EXTRACT:
                raise ToolError("too_large", f"archive has {len(infos)} entries")
            wanted = {}
            for f in infos:
                if f.is_directory:
                    continue
                if getattr(f, "is_symlink", False):
                    skipped.append(f"{f.filename} (symlink)")
                    continue
                dest = target(f.filename)
                if dest is not None:
                    wanted[f.filename] = dest
            if not wanted:
                return
            stage = tmp_dir("7z")
            try:
                z.extract(path=stage, targets=list(wanted))
                inside = str(stage.resolve()) + os.sep
                for name, dest in wanted.items():
                    rel = _safe_rel(name)
                    src = stage / rel if rel else None
                    if src is None or src.is_symlink() or not src.is_file():
                        continue
                    if not str(src.resolve()).startswith(inside):  # a parent is a symlink the archive planted
                        skipped.append(f"{name} (path through a symlink)")
                        continue
                    with open(src, "rb") as fh:
                        budget.copy(fh, dest)
                    written.append(str(dest.relative_to(root)))
            finally:
                shutil.rmtree(stage, ignore_errors=True)
    except ToolError:
        raise
    except Exception as e:
        raise ToolError("corrupt", f"bad 7z archive: {e}") from e


# ---------------------------------------------------------------- creation

def _iter_inputs(files: list[str]):
    for f in files:
        p = Path(f)
        check_jail(p, f"input {f!r}")
        if not p.exists() and not p.is_symlink():
            raise ToolError("not_found", f"{f} does not exist")
        base = p.parent
        if p.is_dir() and not p.is_symlink():
            for dirpath, dirnames, filenames in os.walk(p, followlinks=False):
                dirnames.sort()
                for fn in sorted(filenames):
                    fp = Path(dirpath) / fn
                    if fp.is_symlink() or not fp.is_file() or not in_jail(fp):
                        continue
                    yield fp, fp.relative_to(base).as_posix()
        elif p.is_file() and not p.is_symlink():
            yield p, p.name


def create_archive(out: Path, files: list[str]) -> dict[str, Any]:
    if not files:
        raise ToolError("bad_args", "no input files")
    name = out.name.lower()
    check_jail(out, "output")
    out.parent.mkdir(parents=True, exist_ok=True)
    items = list(_iter_inputs(files))
    if not items:
        raise ToolError("bad_args", "no regular files to archive")
    if out.resolve() in {p.resolve() for p, _ in items}:
        raise ToolError("bad_args", "output is one of the inputs")
    tmp = out.with_name(out.name + ".partial")
    try:
        if name.endswith(".zip"):
            with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as z:
                for p, arc in items:
                    z.write(p, arc)
            fmt, mime = "zip", "application/zip"
        elif name.endswith((".tar.gz", ".tgz", ".tar.bz2", ".tar.xz", ".tar")):
            mode = "w:gz" if name.endswith((".gz", ".tgz")) else "w:bz2" if name.endswith(".bz2") else \
                "w:xz" if name.endswith(".xz") else "w"
            with tarfile.open(tmp, mode) as t:
                for p, arc in items:
                    t.add(p, arcname=arc, recursive=False)
            fmt = "tar" if mode == "w" else "tar." + mode[2:]
            mime = {"w": "application/x-tar", "w:gz": "application/gzip", "w:bz2": "application/x-bzip2",
                    "w:xz": "application/x-xz"}[mode]
        elif name.endswith(".7z"):
            import py7zr

            with py7zr.SevenZipFile(tmp, "w") as z:
                for p, arc in items:
                    z.write(p, arc)
            fmt, mime = "7z", "application/x-7z-compressed"
        else:
            raise ToolError("bad_args", "output must end in .zip, .tar.gz, .tgz, .tar.bz2, .tar.xz, .tar or .7z")
        os.replace(tmp, out)
    finally:
        tmp.unlink(missing_ok=True)
    return {"path": str(out), "mime": mime, "format": fmt, "files": len(items), "size": out.stat().st_size}


__all__ = ["list_archive", "extract_archive", "create_archive", "inspect_archive", "Result"]
