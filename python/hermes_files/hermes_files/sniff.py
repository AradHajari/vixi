"""File type detection from magic bytes and container contents (extension is only a tie-breaker)."""

from __future__ import annotations

import bz2
import gzip
import io
import json
import lzma
import zipfile
from dataclasses import dataclass
from pathlib import Path

# fmt -> (FileKind, mime)
FORMATS: dict[str, tuple[str, str]] = {
    "png": ("image", "image/png"), "jpeg": ("image", "image/jpeg"), "gif": ("image", "image/gif"),
    "bmp": ("image", "image/bmp"), "tiff": ("image", "image/tiff"), "webp": ("image", "image/webp"),
    "ico": ("image", "image/vnd.microsoft.icon"), "heic": ("image", "image/heic"), "avif": ("image", "image/avif"),
    "svg": ("image", "image/svg+xml"), "psd": ("image", "image/vnd.adobe.photoshop"), "jxl": ("image", "image/jxl"),
    "pdf": ("pdf", "application/pdf"),
    "docx": ("document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "doc": ("document", "application/msword"), "odt": ("document", "application/vnd.oasis.opendocument.text"),
    "rtf": ("document", "application/rtf"), "epub": ("document", "application/epub+zip"),
    "pages": ("document", "application/vnd.apple.pages"),
    "eml": ("document", "message/rfc822"), "msg": ("document", "application/vnd.ms-outlook"),
    "xlsx": ("spreadsheet", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    "xlsm": ("spreadsheet", "application/vnd.ms-excel.sheet.macroEnabled.12"),
    "xls": ("spreadsheet", "application/vnd.ms-excel"),
    "ods": ("spreadsheet", "application/vnd.oasis.opendocument.spreadsheet"),
    "numbers": ("spreadsheet", "application/vnd.apple.numbers"),
    "csv": ("spreadsheet", "text/csv"), "tsv": ("spreadsheet", "text/tab-separated-values"),
    "pptx": ("presentation", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    "ppt": ("presentation", "application/vnd.ms-powerpoint"),
    "odp": ("presentation", "application/vnd.oasis.opendocument.presentation"),
    "key": ("presentation", "application/vnd.apple.keynote"),
    "mp3": ("audio", "audio/mpeg"), "wav": ("audio", "audio/wav"), "flac": ("audio", "audio/flac"),
    "ogg": ("audio", "audio/ogg"), "opus": ("audio", "audio/ogg"), "m4a": ("audio", "audio/mp4"),
    "aac": ("audio", "audio/aac"), "aiff": ("audio", "audio/aiff"), "midi": ("audio", "audio/midi"),
    "amr": ("audio", "audio/amr"), "wma": ("audio", "audio/x-ms-wma"),
    "mp4": ("video", "video/mp4"), "mov": ("video", "video/quicktime"), "webm": ("video", "video/webm"),
    "mkv": ("video", "video/x-matroska"), "avi": ("video", "video/x-msvideo"), "flv": ("video", "video/x-flv"),
    "wmv": ("video", "video/x-ms-wmv"), "mpegts": ("video", "video/mp2t"), "mpeg": ("video", "video/mpeg"),
    "3gp": ("video", "video/3gpp"), "ogv": ("video", "video/ogg"),
    "zip": ("archive", "application/zip"), "tar": ("archive", "application/x-tar"),
    "tgz": ("archive", "application/gzip"), "tbz2": ("archive", "application/x-bzip2"),
    "txz": ("archive", "application/x-xz"), "gz": ("archive", "application/gzip"),
    "bz2": ("archive", "application/x-bzip2"), "xz": ("archive", "application/x-xz"),
    "zst": ("archive", "application/zstd"), "7z": ("archive", "application/x-7z-compressed"),
    "rar": ("archive", "application/vnd.rar"), "jar": ("archive", "application/java-archive"),
    "cab": ("archive", "application/vnd.ms-cab-compressed"),
    "stl": ("model3d", "model/stl"), "obj": ("model3d", "model/obj"), "ply": ("model3d", "model/ply"),
    "off": ("model3d", "model/off"), "glb": ("model3d", "model/gltf-binary"), "gltf": ("model3d", "model/gltf+json"),
    "3mf": ("model3d", "model/3mf"), "dae": ("model3d", "model/vnd.collada+xml"), "step": ("model3d", "model/step"),
    "iges": ("model3d", "model/iges"),
    "ttf": ("font", "font/ttf"), "otf": ("font", "font/otf"), "woff": ("font", "font/woff"),
    "woff2": ("font", "font/woff2"), "ttc": ("font", "font/collection"),
    "sqlite": ("data", "application/vnd.sqlite3"), "json": ("data", "application/json"),
    "ndjson": ("data", "application/x-ndjson"), "xml": ("data", "application/xml"),
    "yaml": ("data", "application/yaml"), "toml": ("data", "application/toml"), "ini": ("data", "text/plain"),
    "html": ("text", "text/html"), "markdown": ("text", "text/markdown"), "txt": ("text", "text/plain"),
    "rst": ("text", "text/x-rst"), "tex": ("text", "text/x-tex"),
    "code": ("code", "text/plain"),
    "empty": ("other", "application/x-empty"), "binary": ("other", "application/octet-stream"),
    "elf": ("other", "application/x-executable"), "exe": ("other", "application/vnd.microsoft.portable-executable"),
    "ole": ("other", "application/x-ole-storage"),
}

CODE_EXT = {
    "py": "text/x-python", "pyi": "text/x-python", "js": "text/javascript", "mjs": "text/javascript",
    "cjs": "text/javascript", "ts": "text/x-typescript", "tsx": "text/x-typescript", "jsx": "text/javascript",
    "java": "text/x-java", "kt": "text/x-kotlin", "kts": "text/x-kotlin", "swift": "text/x-swift",
    "c": "text/x-c", "h": "text/x-c", "cc": "text/x-c++", "cpp": "text/x-c++", "cxx": "text/x-c++",
    "hpp": "text/x-c++", "hh": "text/x-c++", "m": "text/x-objc", "mm": "text/x-objc", "cs": "text/x-csharp",
    "go": "text/x-go", "rs": "text/x-rust", "rb": "text/x-ruby", "php": "text/x-php", "pl": "text/x-perl",
    "lua": "text/x-lua", "r": "text/x-r", "scala": "text/x-scala", "dart": "text/x-dart", "sh": "text/x-shellscript",
    "bash": "text/x-shellscript", "zsh": "text/x-shellscript", "fish": "text/x-shellscript", "ps1": "text/plain",
    "bat": "text/plain", "sql": "application/sql", "css": "text/css", "scss": "text/x-scss", "less": "text/x-less",
    "vue": "text/plain", "svelte": "text/plain", "ex": "text/plain", "exs": "text/plain", "erl": "text/plain",
    "hs": "text/x-haskell", "ml": "text/plain", "clj": "text/plain", "groovy": "text/plain", "gradle": "text/plain",
    "zig": "text/plain", "nim": "text/plain", "jl": "text/plain", "f90": "text/plain", "asm": "text/plain",
    "s": "text/plain", "cmake": "text/plain", "mk": "text/x-makefile", "dockerfile": "text/plain",
    "tf": "text/plain", "proto": "text/plain", "graphql": "text/plain", "gql": "text/plain", "ipynb": "application/x-ipynb+json",
    "sol": "text/plain", "v": "text/plain", "vhd": "text/plain", "elm": "text/plain", "nix": "text/plain",
}
CODE_NAMES = {"makefile": "text/x-makefile", "dockerfile": "text/plain", "cmakelists.txt": "text/plain",
              "gemfile": "text/x-ruby", "rakefile": "text/x-ruby", "jenkinsfile": "text/plain", "justfile": "text/plain"}
TEXT_EXT = {
    "txt": "txt", "text": "txt", "log": "txt", "md": "markdown", "markdown": "markdown", "mdx": "markdown",
    "rst": "rst", "html": "html", "htm": "html", "xhtml": "html", "tex": "tex", "json": "json",
    "geojson": "json", "jsonl": "ndjson", "ndjson": "ndjson", "xml": "xml", "yaml": "yaml", "yml": "yaml",
    "toml": "toml", "ini": "ini", "cfg": "ini", "conf": "ini", "env": "ini", "properties": "ini",
    "csv": "csv", "tsv": "tsv", "tab": "tsv", "svg": "svg", "eml": "eml", "obj": "obj", "ply": "ply",
    "off": "off", "stl": "stl", "dae": "dae", "gltf": "gltf", "step": "step", "stp": "step", "igs": "iges",
    "iges": "iges", "rtf": "rtf", "srt": "txt", "vtt": "txt",
}


@dataclass
class Detected:
    fmt: str
    kind: str
    mime: str
    ext: str

    @property
    def is_text(self) -> bool:
        return self.kind in ("text", "code", "data") and self.fmt not in ("sqlite",)


def _mk(fmt: str, ext: str, mime: str | None = None) -> Detected:
    kind, m = FORMATS[fmt]
    return Detected(fmt, kind, mime or m, ext)


def _ext(path: Path) -> str:
    name = path.name.lower()
    for double in (".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"):
        if name.endswith(double):
            return double[1:]
    return path.suffix.lower().lstrip(".")


def detect(path: Path) -> Detected:
    ext = _ext(path)
    size = path.stat().st_size
    if size == 0:
        return _mk("empty", ext)
    with open(path, "rb") as f:
        head = f.read(65536)
    d = _magic(path, head, ext, size)
    if d is not None:
        return d
    if _looks_text(head):
        return _text_kind(path, head, ext)
    return _by_ext_binary(ext) or _mk("binary", ext)


def _ftyp(head: bytes, ext: str) -> Detected | None:
    if len(head) < 12 or head[4:8] != b"ftyp":
        return None
    major = head[8:12]
    box_len = int.from_bytes(head[0:4], "big")
    brands = {major} | {head[i:i + 4] for i in range(16, min(box_len, 64), 4)}
    if brands & {b"avif", b"avis"}:
        return _mk("avif", ext)
    if brands & {b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1"}:
        return _mk("heic", ext)
    if major in (b"M4A ", b"M4B ", b"M4P ", b"F4A ") or ext in ("m4a", "m4b", "aac"):
        return _mk("m4a", ext)
    if major.startswith(b"3g"):
        return _mk("3gp", ext)
    if major == b"qt  ":
        return _mk("mov", ext)
    return _mk("mp4", ext)


def _magic(path: Path, head: bytes, ext: str, size: int) -> Detected | None:
    h = head
    if h.startswith(b"%PDF") or b"%PDF-" in h[:1024]:
        return _mk("pdf", ext)
    if h.startswith(b"\x89PNG\r\n\x1a\n"):
        return _mk("png", ext)
    if h.startswith(b"\xff\xd8\xff"):
        return _mk("jpeg", ext)
    if h[:6] in (b"GIF87a", b"GIF89a"):
        return _mk("gif", ext)
    if h.startswith(b"BM") and len(h) > 26 and int.from_bytes(h[14:18], "little") in (12, 40, 52, 56, 64, 108, 124):
        return _mk("bmp", ext)
    if h[:4] in (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+"):
        return _mk("tiff", ext)
    if h[:4] == b"RIFF" and h[8:12] == b"WEBP":
        return _mk("webp", ext)
    if h[:4] == b"RIFF" and h[8:12] == b"WAVE":
        return _mk("wav", ext)
    if h[:4] == b"RIFF" and h[8:12] == b"AVI ":
        return _mk("avi", ext)
    if h[:4] in (b"\x00\x00\x01\x00", b"\x00\x00\x02\x00") and ext in ("ico", "cur") and len(h) > 6:
        return _mk("ico", ext)
    if h[:4] == b"8BPS":
        return _mk("psd", ext)
    if h[:2] == b"\xff\x0a" or h[:12] == b"\x00\x00\x00\x0cJXL \r\n\x87\n":
        return _mk("jxl", ext)
    f = _ftyp(h, ext)
    if f:
        return f
    if h.startswith(b"ID3") or (len(h) > 2 and h[0] == 0xFF and (h[1] & 0xE0) == 0xE0 and ext in ("mp3", "mp2", "mpga", "")
                                and (h[1] & 0x06) != 0):
        if h.startswith(b"ID3") or ext in ("mp3", "mp2", "mpga"):
            return _mk("mp3", ext)
    if len(h) > 2 and h[0] == 0xFF and h[1] in (0xF1, 0xF9):
        return _mk("aac", ext)
    if h.startswith(b"fLaC"):
        return _mk("flac", ext)
    if h.startswith(b"OggS"):
        if b"theora" in h[:256] or b"\x80theora" in h[:256]:
            return _mk("ogv", ext)
        if b"OpusHead" in h[:128]:
            return _mk("opus", ext)
        return _mk("ogg", ext)
    if h.startswith(b"FORM") and h[8:12] in (b"AIFF", b"AIFC"):
        return _mk("aiff", ext)
    if h.startswith(b"MThd"):
        return _mk("midi", ext)
    if h.startswith(b"#!AMR"):
        return _mk("amr", ext)
    if h.startswith(b"\x1a\x45\xdf\xa3"):
        return _mk("webm" if b"webm" in h[:64] else "mkv", ext)
    if h.startswith(b"FLV\x01"):
        return _mk("flv", ext)
    if h.startswith(b"\x30\x26\xb2\x75\x8e\x66\xcf\x11"):
        return _mk("wma" if ext == "wma" else "wmv", ext)
    if len(h) > 376 and h[0] == 0x47 and h[188] == 0x47 and h[376] == 0x47:
        return _mk("mpegts", ext)
    if h.startswith(b"\x00\x00\x01\xba") or h.startswith(b"\x00\x00\x01\xb3"):
        return _mk("mpeg", ext)
    if h.startswith((b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")):
        return _zip_kind(path, ext)
    if h.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        return _ole_kind(path, ext)
    if h.startswith(b"Rar!\x1a\x07"):
        return _mk("rar", ext)
    if h.startswith(b"7z\xbc\xaf\x27\x1c"):
        return _mk("7z", ext)
    if h.startswith(b"\x1f\x8b"):
        return _mk("tgz" if _inner_is_tar(path, "gz") or ext in ("tgz", "tar.gz") else "gz", ext)
    if h.startswith(b"BZh") and len(h) > 4 and h[3:4].isdigit():
        return _mk("tbz2" if _inner_is_tar(path, "bz2") or ext in ("tbz2", "tbz", "tar.bz2") else "bz2", ext)
    if h.startswith(b"\xfd7zXZ\x00"):
        return _mk("txz" if _inner_is_tar(path, "xz") or ext in ("txz", "tar.xz") else "xz", ext)
    if h.startswith(b"\x28\xb5\x2f\xfd"):
        return _mk("zst", ext)
    if h.startswith(b"MSCF"):
        return _mk("cab", ext)
    if len(h) > 262 and h[257:262] == b"ustar":
        return _mk("tar", ext)
    if h.startswith(b"SQLite format 3\x00"):
        return _mk("sqlite", ext)
    if h[:4] in (b"\x00\x01\x00\x00", b"true") and ext in ("ttf", "otf", "") or h[:4] == b"\x00\x01\x00\x00" and _font_tables(h):
        return _mk("ttf", ext)
    if h[:4] == b"OTTO":
        return _mk("otf", ext)
    if h[:4] == b"wOFF":
        return _mk("woff", ext)
    if h[:4] == b"wOF2":
        return _mk("woff2", ext)
    if h[:4] == b"ttcf":
        return _mk("ttc", ext)
    if h[:4] == b"glTF":
        return _mk("glb", ext)
    if h.startswith(b"{\\rtf"):
        return _mk("rtf", ext)
    if h.startswith(b"ISO-10303-21"):
        return _mk("step", ext)
    if h.startswith(b"ply\n") or h.startswith(b"ply\r\n"):
        return _mk("ply", ext)
    if h.startswith(b"\x7fELF"):
        return _mk("elf", ext)
    if h.startswith(b"MZ"):
        return _mk("exe", ext)
    if ext == "stl" and size >= 84:
        n = int.from_bytes(h[80:84], "little")
        if 84 + 50 * n == size:
            return _mk("stl", ext)
    return None


def _font_tables(h: bytes) -> bool:
    return any(t in h[:512] for t in (b"cmap", b"glyf", b"head", b"hhea"))


def _inner_is_tar(path: Path, comp: str) -> bool:
    try:
        opener = {"gz": gzip.open, "bz2": bz2.open, "xz": lzma.open}[comp]
        with opener(path, "rb") as f:
            block = f.read(512)
        return len(block) > 262 and block[257:262] == b"ustar"
    except Exception:
        return False


def _zip_kind(path: Path, ext: str) -> Detected:
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            nameset = set(names)
            if "mimetype" in nameset:
                try:
                    mt = z.read("mimetype")[:100].decode("ascii", "replace").strip()
                except Exception:
                    mt = ""
                odf = {
                    "application/vnd.oasis.opendocument.text": "odt",
                    "application/vnd.oasis.opendocument.spreadsheet": "ods",
                    "application/vnd.oasis.opendocument.presentation": "odp",
                    "application/epub+zip": "epub",
                }
                if mt in odf:
                    return _mk(odf[mt], ext)
            if "[Content_Types].xml" in nameset:
                if any(n.startswith("word/") for n in names):
                    return _mk("docx", ext)
                if any(n.startswith("xl/") for n in names):
                    macro = "xl/vbaProject.bin" in nameset or ext == "xlsm"
                    return _mk("xlsm" if macro else "xlsx", ext)
                if any(n.startswith("ppt/") for n in names):
                    return _mk("pptx", ext)
                if any(n.lower().startswith("3d/") and n.lower().endswith(".model") for n in names):
                    return _mk("3mf", ext)
            if any(n.startswith("Index/") and n.endswith(".iwa") for n in names) or "index.xml" in nameset \
                    or "QuickLook/Thumbnail.jpg" in nameset or "preview.jpg" in nameset:
                if ext in ("numbers",):
                    return _mk("numbers", ext)
                if ext in ("key",):
                    return _mk("key", ext)
                if ext == "pages" or "Index/Document.iwa" in nameset:
                    return _mk("pages", ext)
            if "META-INF/MANIFEST.MF" in nameset and ext in ("jar", "war", "ear", "apk", "aar"):
                return _mk("jar", ext)
    except Exception:
        pass
    return _mk("zip", ext)


def _ole_kind(path: Path, ext: str) -> Detected:
    try:
        import olefile

        with olefile.OleFileIO(str(path)) as ole:
            streams = {"/".join(s) for s in ole.listdir(streams=True, storages=True)}
        if "WordDocument" in streams:
            return _mk("doc", ext)
        if "Workbook" in streams or "Book" in streams:
            return _mk("xls", ext)
        if "PowerPoint Document" in streams:
            return _mk("ppt", ext)
        if any(s.startswith("__substg1.0_") for s in streams):
            return _mk("msg", ext)
    except Exception:
        pass
    by_ext = {"doc": "doc", "xls": "xls", "ppt": "ppt", "msg": "msg"}
    return _mk(by_ext.get(ext, "ole"), ext)


def _by_ext_binary(ext: str) -> Detected | None:
    m = {"stl": "stl", "ico": "ico", "cur": "ico", "mp3": "mp3", "glb": "glb", "3mf": "3mf"}
    if ext in m:
        return _mk(m[ext], ext)
    return None


def _looks_text(head: bytes) -> bool:
    sample = head[:8192]
    if not sample:
        return False
    if sample.startswith((b"\xff\xfe", b"\xfe\xff", b"\xef\xbb\xbf")):
        return True
    if b"\x00" in sample:
        return False
    bad = sum(1 for b in sample if b < 9 or (13 < b < 32 and b != 27))
    return bad / len(sample) < 0.02


def _text_kind(path: Path, head: bytes, ext: str) -> Detected:
    name = path.name.lower()
    s = head[:4096].decode("utf-8", "replace").lstrip("﻿ \t\r\n")
    low = s[:2048].lower()
    if s.startswith("{\\rtf"):
        return _mk("rtf", ext)
    if s.startswith("solid") and (ext == "stl" or "facet normal" in low):
        return _mk("stl", ext)
    if s.startswith("ISO-10303-21"):
        return _mk("step", ext)
    if s.startswith("OFF") and ext in ("off", ""):
        return _mk("off", ext)
    if "<svg" in low and (low.startswith("<?xml") or low.startswith("<svg") or low.startswith("<!doctype svg")
                          or low.startswith("<!--")):
        return _mk("svg", ext)
    if "<collada" in low:
        return _mk("dae", ext)
    if ext == "gltf" or ('"asset"' in s and '"version"' in s and ('"meshes"' in s or '"scenes"' in s)):
        return _mk("gltf", ext)
    if ext in ("eml", "mht", "mhtml") or _looks_email(s):
        return _mk("eml", ext)
    if ext in ("obj",) and any(line.startswith(("v ", "f ")) for line in s.splitlines()[:200]):
        return _mk("obj", ext)
    if ext in ("igs", "iges"):
        return _mk("iges", ext)
    if name in CODE_NAMES:
        return _mk("code", ext, CODE_NAMES[name])
    if ext in CODE_EXT:
        return _mk("code", ext, CODE_EXT[ext])
    if ext in TEXT_EXT:
        fmt = TEXT_EXT[ext]
        if fmt in FORMATS and fmt not in ("svg", "eml", "obj", "ply", "off", "stl", "dae", "gltf", "step", "iges", "rtf"):
            return _mk(fmt, ext)
    if low.startswith("<!doctype html") or low.startswith("<html") or ("<html" in low[:512] and "<body" in low):
        return _mk("html", ext)
    if low.startswith("<?xml"):
        return _mk("xml", ext)
    if s[:1] in ("{", "["):
        try:
            with open(path, "rb") as f:
                json.loads(f.read(4 << 20))
            return _mk("json", ext)
        except Exception:
            pass
    if s.startswith("#!"):
        return _mk("code", ext, "text/x-shellscript" if "sh" in s.split("\n", 1)[0] else "text/plain")
    return _mk("txt", ext)


def _looks_email(s: str) -> bool:
    lines = s.splitlines()[:30]
    keys = {ln.split(":", 1)[0].lower() for ln in lines if ":" in ln and not ln.startswith((" ", "\t"))}
    return len(keys & {"from", "to", "subject", "date", "received", "return-path", "message-id", "mime-version"}) >= 3


def ext_for(fmt: str) -> str:
    return {"jpeg": "jpg", "markdown": "md", "txt": "txt", "tgz": "tar.gz", "tbz2": "tar.bz2", "txz": "tar.xz",
            "mpegts": "ts", "sqlite": "sqlite"}.get(fmt, fmt)


__all__ = ["Detected", "detect", "FORMATS", "ext_for", "io"]
