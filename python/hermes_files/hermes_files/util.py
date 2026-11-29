"""Shared helpers: errors, subprocesses with hard timeouts, temp dirs, text decoding, image output."""

from __future__ import annotations

import hashlib
import os
import shutil
import signal
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any, Iterable, Sequence

TMP_ROOT = Path(os.environ.get("HERMES_FILES_TMP", "/tmp/hermes-files"))
MODEL_MAX_EDGE = 1568
MODEL_MAX_BYTES = int(3.5 * 1024 * 1024)
MAX_IMAGE_PIXELS = 120_000_000  # ~11k x 11k; above that Pillow refuses (decompression bombs)


class ToolError(Exception):
    """An expected failure, reported as {"ok": false, "error": {"code", "message"}}."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------- jail (the shared files service)
# The service (server.py) runs every job with HERMES_FILES_JAIL=<the job's scratch directory>. Under it every path the
# CLI is given, and every file a document may pull in (images, links, media), must resolve inside that directory after
# symlinks are followed. Unset (the plain CLI) nothing is restricted.

def jail_root() -> str | None:
    j = os.environ.get("HERMES_FILES_JAIL")
    return os.path.realpath(j) if j else None


def in_jail(p: str | os.PathLike) -> bool:
    j = jail_root()
    if j is None:
        return True
    try:
        real = os.path.realpath(os.fspath(p))
    except (OSError, ValueError):
        return False
    return real == j or real.startswith(j + os.sep)


def check_jail(p: str | os.PathLike, what: str = "path") -> None:
    if not in_jail(p):
        raise ToolError("forbidden", f"{what} is outside this job's files")


def local_fetcher(timeout: float = 5):
    """WeasyPrint URL fetcher: data: and file: only (never the network); in a jailed job file: must stay in the jail."""
    from urllib.parse import unquote, urlsplit

    from weasyprint.urls import URLFetcher

    class _Local(URLFetcher):
        def fetch(self, url, headers=None):
            if url[:5].lower() == "file:" and not in_jail(unquote(urlsplit(url).path)):
                raise ValueError("file is outside this job's files")
            return super().fetch(url, headers)

    return _Local(allowed_protocols={"file", "data"}, timeout=timeout, allow_redirects=False)


# ffmpeg/ffprobe input options: a media file (playlist, concat script, SDP...) may only pull in local files, never a URL.
FF_IN = ("-protocol_whitelist", "file,pipe")


def tmp_dir(prefix: str) -> Path:
    TMP_ROOT.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(TMP_ROOT, 0o1777)
    except OSError:
        pass
    return Path(tempfile.mkdtemp(prefix=prefix + "-", dir=TMP_ROOT))


def ensure_dir(p: str | Path | None, prefix: str) -> Path:
    if p:
        d = Path(p)
        d.mkdir(parents=True, exist_ok=True)
        return d
    return tmp_dir(prefix)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def human_size(n: int) -> str:
    x = float(n)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if x < 1024 or unit == "TB":
            return f"{int(x)} {unit}" if unit == "B" else f"{x:.1f} {unit}"
        x /= 1024
    return f"{n} B"


def which(name: str) -> str | None:
    return shutil.which(name)


def _sandbox_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    env = {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "HOME": os.environ.get("HOME", "/tmp"),
        # Belt and braces against tools reaching the network.
        "http_proxy": "http://127.0.0.1:9",
        "https_proxy": "http://127.0.0.1:9",
        "HTTP_PROXY": "http://127.0.0.1:9",
        "HTTPS_PROXY": "http://127.0.0.1:9",
        "no_proxy": "",
        "OMP_THREAD_LIMIT": "2",
    }
    for keep in ("TESSDATA_PREFIX", "TMPDIR"):  # TMPDIR: the service gives each job a private one
        if keep in os.environ:
            env[keep] = os.environ[keep]
    if extra:
        env.update(extra)
    return env


def run(cmd: Sequence[str], timeout: float, *, input: bytes | None = None, cwd: str | Path | None = None,
        env: dict[str, str] | None = None, tool: str | None = None, check: bool = True,
        max_output: int = 64 * 1024 * 1024) -> subprocess.CompletedProcess:
    """Run a tool in its own process group; the whole group is killed on timeout."""
    exe = cmd[0]
    if not os.path.isabs(exe) and shutil.which(exe) is None:
        raise ToolError("tool_missing", f"{tool or exe} is not installed")
    try:
        proc = subprocess.Popen(
            list(cmd), stdin=subprocess.PIPE if input is not None else subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=str(cwd) if cwd else None,
            env=_sandbox_env(env), start_new_session=True,
        )
    except OSError as e:
        raise ToolError("tool_missing", f"{tool or exe}: {e}") from e
    try:
        out, err = proc.communicate(input=input, timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_group(proc)
        raise ToolError("timeout", f"{tool or exe} timed out after {int(timeout)} s")
    except BaseException:
        _kill_group(proc)
        raise
    out = out[:max_output]
    if check and proc.returncode != 0:
        msg = (err or b"").decode("utf-8", "replace").strip().splitlines()
        raise ToolError("tool_failed", f"{tool or exe} failed (exit {proc.returncode}): " + " ".join(msg[-3:])[:500])
    return subprocess.CompletedProcess(cmd, proc.returncode, out, err)


def _kill_group(proc: subprocess.Popen) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    try:
        proc.kill()
    except ProcessLookupError:
        pass
    try:
        proc.communicate(timeout=5)
    except Exception:
        pass


# ---------------------------------------------------------------- LibreOffice

def soffice_bin() -> str:
    for name in ("soffice", "libreoffice"):
        p = shutil.which(name)
        if p:
            return p
    raise ToolError("tool_missing", "LibreOffice (soffice) is not installed")


def _xcu_item(path: str, prop: str, value: str) -> str:
    return f'<item oor:path="{path}"><prop oor:name="{prop}" oor:op="fuse"><value>{value}</value></prop></item>'


# Every conversion profile: no macros, and a document cannot pull in linked content (images, sections, DDE/OLE, external
# cell references) from other files or from the network; only what is embedded in the file is rendered.
_XCU_SAFE = [
    _xcu_item("/org.openoffice.Office.Common/Security/Scripting", "MacroSecurityLevel", "3"),
    _xcu_item("/org.openoffice.Office.Common/Security/Scripting", "DisableMacrosExecution", "true"),
    _xcu_item("/org.openoffice.Office.Common/Security/Scripting", "BlockUntrustedRefererLinks", "true"),
    _xcu_item("/org.openoffice.Office.Writer/Content/Update", "Link", "0"),  # 0 = never
    _xcu_item("/org.openoffice.Office.Calc/Content/Update", "Link", "2"),  # 2 = never
]
# Calc settings for a recalculating conversion: always recompute formulas on load (0 = always) for xlsx and ODF,
# instead of trusting (or missing) the results stored in the file.
_XCU_RECALC = [
    _xcu_item("/org.openoffice.Office.Calc/Formula/Load", "OOXMLRecalcMode", "0"),
    _xcu_item("/org.openoffice.Office.Calc/Formula/Load", "ODFRecalcMode", "0"),
]


def profile_xcu(recalc: bool = False) -> str:
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" '
            'xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n'
            + "\n".join(_XCU_SAFE + (_XCU_RECALC if recalc else [])) + "\n</oor:items>\n")


def libreoffice_convert(src: Path, fmt: str, out_dir: Path, timeout: float = 120,
                        infilter: str | None = None, recalc: bool = False) -> Path:
    """Convert with a throwaway profile per call (concurrent calls never share a profile/lock).

    recalc=True makes Calc recompute every formula while loading (the profile is fresh, so this never leaks).
    """
    exe = soffice_bin()
    profile = tmp_dir("lo-profile")
    work = tmp_dir("lo-out")
    try:
        (profile / "user").mkdir(parents=True, exist_ok=True)
        (profile / "user" / "registrymodifications.xcu").write_text(profile_xcu(recalc), encoding="utf-8")
        cmd = [exe, f"-env:UserInstallation={profile.as_uri()}", "--headless", "--invisible", "--nodefault",
               "--nofirststartwizard", "--nolockcheck", "--nologo", "--norestore"]
        if infilter:
            cmd.append(f"--infilter={infilter}")
        cmd += ["--convert-to", fmt, "--outdir", str(work), str(src)]
        run(cmd, timeout, tool="LibreOffice", env={"HOME": str(profile), "SAL_USE_VCLPLUGIN": "svp"})
        ext = fmt.split(":", 1)[0]
        produced = [p for p in work.iterdir() if p.is_file()]
        want = [p for p in produced if p.suffix.lower() == "." + ext]
        if not (want or produced):
            raise ToolError("tool_failed", f"LibreOffice could not convert {src.name} to {ext}")
        result = (want or produced)[0]
        out_dir.mkdir(parents=True, exist_ok=True)
        dest = out_dir / (src.stem + result.suffix)
        shutil.move(str(result), dest)
        return dest
    finally:
        shutil.rmtree(profile, ignore_errors=True)
        shutil.rmtree(work, ignore_errors=True)


# ---------------------------------------------------------------- text

def decode_bytes(data: bytes) -> tuple[str, str]:
    """Best-effort decode; returns (text, encoding)."""
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", "replace"), "utf-8-sig"
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", "replace"), "utf-16"
    try:
        return data.decode("utf-8"), "utf-8"
    except UnicodeDecodeError as e:
        # A multibyte char cut at the read boundary is still UTF-8.
        if e.start >= len(data) - 4:
            return data[: e.start].decode("utf-8"), "utf-8"
    try:
        from charset_normalizer import from_bytes

        best = from_bytes(data[: 1 << 20]).best()
        if best is not None and best.encoding:
            enc = best.encoding.lower().replace("-", "_")
            # charset_normalizer often picks an obscure single-byte Latin code page (cp775, cp850, mac_*) for short
            # Western text; Windows-1252 is far more likely when it decodes (almost) cleanly.
            latin_guess = enc.startswith(("cp4", "cp7", "cp8", "mac_", "latin", "iso8859", "cp1250", "cp1252",
                                          "cp1254", "cp1257", "cp1258", "hp_", "ptcp"))
            if latin_guess and _cp1252_undefined(data) <= max(2, len(data) // 200):
                return data.decode("cp1252", "replace"), "cp1252"
            return data.decode(best.encoding, "replace"), best.encoding
    except Exception:
        pass
    return data.decode("latin-1"), "latin-1"


def _cp1252_undefined(data: bytes) -> int:
    return sum(data.count(b) for b in (b"\x81", b"\x8d", b"\x8f", b"\x90", b"\x9d"))


def read_text(path: Path, max_bytes: int) -> tuple[str, str, bool]:
    with open(path, "rb") as f:
        data = f.read(max_bytes + 1)
    truncated = len(data) > max_bytes
    text, enc = decode_bytes(data[:max_bytes])
    return text, enc, truncated


def md_escape_cell(v: Any) -> str:
    s = "" if v is None else str(v)
    return s.replace("\\", "\\\\").replace("|", "\\|").replace("\r", " ").replace("\n", "<br>")


def md_table(rows: list[list[Any]], header: list[Any] | None = None) -> str:
    if not rows and not header:
        return ""
    width = max([len(r) for r in rows] + ([len(header)] if header else []))
    if header is None:
        header, rows = rows[0], rows[1:]
    header = list(header) + [""] * (width - len(header))
    lines = ["| " + " | ".join(md_escape_cell(c) for c in header) + " |",
             "|" + "---|" * width]
    for r in rows:
        r = list(r) + [""] * (width - len(r))
        lines.append("| " + " | ".join(md_escape_cell(c) for c in r) + " |")
    return "\n".join(lines)


def clip(text: str, max_chars: int) -> tuple[str, bool]:
    if len(text) <= max_chars:
        return text, False
    return text[:max_chars], True


def parse_pages(spec: str | None, total: int) -> list[int]:
    """'1-5,8' -> zero-based indices clipped to the document."""
    if not spec:
        return list(range(total))
    out: list[int] = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            if "-" in part:
                a, b = part.split("-", 1)
                lo = int(a) if a.strip() else 1
                hi = int(b) if b.strip() else total
            else:
                lo = hi = int(part)
        except ValueError as e:
            raise ToolError("bad_args", f"invalid --pages {spec!r}") from e
        for i in range(max(lo, 1), min(hi, total) + 1):
            if i - 1 not in out:
                out.append(i - 1)
    return out


# ---------------------------------------------------------------- images for the model

def pil():
    from PIL import Image, ImageFile

    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    ImageFile.LOAD_TRUNCATED_IMAGES = True
    return Image


def save_model_image(img, out_dir: Path, stem: str, *, max_edge: int = MODEL_MAX_EDGE) -> dict[str, Any]:
    """Write a PNG (or JPEG when PNG is too big / photographic) <= max_edge px and <= 3.5 MB."""
    Image = pil()
    img = _flatten(img)
    if max(img.size) > max_edge:
        img = img.copy()
        img.thumbnail((max_edge, max_edge), Image.LANCZOS)
    out_dir.mkdir(parents=True, exist_ok=True)
    png = out_dir / f"{stem}.png"
    img.save(png, "PNG", optimize=False, compress_level=6)
    path = png
    if png.stat().st_size > MODEL_MAX_BYTES or (png.stat().st_size > 1_500_000 and img.mode == "RGB"):
        rgb = img.convert("RGB")
        jpg = out_dir / f"{stem}.jpg"
        for q in (88, 80, 70, 60, 50):
            rgb.save(jpg, "JPEG", quality=q, optimize=True)
            if jpg.stat().st_size <= MODEL_MAX_BYTES:
                break
        while jpg.stat().st_size > MODEL_MAX_BYTES and max(rgb.size) > 256:
            rgb = rgb.resize((max(1, rgb.width * 3 // 4), max(1, rgb.height * 3 // 4)), Image.LANCZOS)
            rgb.save(jpg, "JPEG", quality=60, optimize=True)
        png.unlink(missing_ok=True)
        path, img = jpg, rgb
    return {"path": str(path), "width": img.width, "height": img.height}


def _flatten(img):
    Image = pil()
    if img.mode in ("RGB", "L"):
        return img
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        bg.alpha_composite(rgba)
        return bg.convert("RGB")
    if img.mode in ("I;16", "I;16B", "I;16L", "I"):
        import numpy as np

        a = np.asarray(img, dtype="float64")
        lo, hi = float(a.min()), float(a.max())
        a = (a - lo) / (hi - lo or 1) * 255
        return Image.fromarray(a.astype("uint8"), "L")
    if img.mode == "F":
        return img.convert("L")
    return img.convert("RGB")


def save_thumb(img, out: Path, size: int) -> dict[str, Any]:
    Image = pil()
    img = _flatten(img)
    img = img.copy()
    img.thumbnail((size, size), Image.LANCZOS)
    out.parent.mkdir(parents=True, exist_ok=True)
    img.save(out, "WEBP", quality=80, method=4)
    return {"width": img.width, "height": img.height}


def unique_path(p: Path) -> Path:
    if not p.exists():
        return p
    for i in range(2, 10000):
        q = p.with_name(f"{p.stem}-{i}{p.suffix}")
        if not q.exists():
            return q
    return p.with_name(f"{p.stem}-{uuid.uuid4().hex[:8]}{p.suffix}")


def iter_limited(it: Iterable, n: int):
    for i, x in enumerate(it):
        if i >= n:
            return
        yield x
