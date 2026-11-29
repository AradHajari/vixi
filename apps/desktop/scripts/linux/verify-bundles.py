#!/usr/bin/env python3
"""Integrity check for the desktop bundles in a build-linux.sh $OUT folder; exits 1 on any corrupt or missing artifact.

A build once exited 0 with a truncated 29 MB NSIS installer (the good one is ~49 MiB): two builds wrote into the same
cached target/ (QA r4). This re-reads every artifact instead of trusting the bundler's exit status. Stdlib only, so it
runs on the Mac host and in the build containers.

  verify-bundles.py windows <OUT> [version]   NSIS: PE header, NSIS first header, declared length vs file size, CRC32
  verify-bundles.py linux   <OUT> [version]   AppImage: ELF + type-2 magic + squashfs size; .deb: ar layout + tarballs
Env: MIN_BUNDLE_MB (default 5): any installer smaller than this fails.
"""
import glob
import io
import lzma
import gzip
import os
import struct
import sys
import tarfile
import zlib

MIN_BYTES = int(float(os.environ.get("MIN_BUNDLE_MB", "5")) * 1024 * 1024)


class Bad(Exception):
    pass


def need(cond, msg):
    if not cond:
        raise Bad(msg)


def size_ok(path):
    n = os.path.getsize(path)
    need(n >= MIN_BYTES, f"only {n} bytes (< {MIN_BYTES})")
    return n


def check_nsis(path):
    n = size_ok(path)
    with open(path, "rb") as f:
        data = f.read()
    need(data[:2] == b"MZ", "no MZ header")
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    need(pe + 4 <= n and data[pe:pe + 4] == b"PE\0\0", "no PE header")
    # NSIS first header: flags, 0xDEADBEEF, "NullsoftInst", header length, length of everything from here to the end.
    # exehead looks for it at 512-byte boundaries after the stub.
    off = None
    for o in range(512, min(n, 4 << 20), 512):
        if data[o + 4:o + 20] == b"\xef\xbe\xad\xdeNullsoftInst":
            off = o
            break
    need(off is not None, "no NSIS first header (not an NSIS installer, or the stub is damaged)")
    flags, _, _, hdr_len, total = struct.unpack_from("<II12sII", data, off)
    need(0 < hdr_len < total, f"bad NSIS header lengths ({hdr_len}/{total})")
    need(off + total <= n, f"truncated: NSIS data declares {off + total} bytes, file has {n}")
    if not flags & 4:  # FH_FLAGS_NO_CRC unset: the last 4 bytes of the NSIS data are a CRC32 of the file before them, minus its
        end = off + total - 4  # first 512 bytes (makensis leaves the PE headers out so signing does not break it)
        stored = struct.unpack_from("<I", data, end)[0]
        need(zlib.crc32(data[512:end]) == stored, "NSIS CRC32 mismatch (the installer would refuse to run: 'Installer integrity check has failed')")
    return f"NSIS ok, {n} bytes, data {off}+{total}" + (" (no CRC)" if flags & 4 else ", CRC ok")


def check_appimage(path):
    n = size_ok(path)
    with open(path, "rb") as f:
        head = f.read(64)
        need(head[:4] == b"\x7fELF" and head[4] == 2, "not an ELF64 file")
        need(head[8:11] == b"AI\x02", "no AppImage type-2 magic")
        phoff, shoff = struct.unpack_from("<QQ", head, 0x20)
        phentsize, phnum, shentsize, shnum = struct.unpack_from("<HHHH", head, 0x36)
        elf_end = shoff + shentsize * shnum
        f.seek(phoff)
        ph = f.read(phentsize * phnum)
        for i in range(phnum):
            p_offset, p_filesz = struct.unpack_from("<Q", ph, i * phentsize + 8)[0], struct.unpack_from("<Q", ph, i * phentsize + 32)[0]
            elf_end = max(elf_end, p_offset + p_filesz)
        need(elf_end < n, "no payload after the AppImage runtime")
        f.seek(elf_end)
        sb = f.read(96)
    need(sb[:4] == b"hsqs", f"no squashfs at offset {elf_end}")
    major = struct.unpack_from("<H", sb, 28)[0]
    used = struct.unpack_from("<Q", sb, 40)[0]
    need(major == 4, f"squashfs version {major}")
    need(elf_end + used <= n, f"truncated: squashfs needs {elf_end + used} bytes, file has {n}")
    return f"AppImage ok, {n} bytes, squashfs {used} bytes at {elf_end}"


def _tar(name, blob):
    if name.endswith(".xz"):
        blob = lzma.decompress(blob)
    elif name.endswith(".gz"):
        blob = gzip.decompress(blob)
    elif not name.endswith(".tar"):
        return 0  # zstd: no stdlib decoder; the ar sizes were still checked
    with tarfile.open(fileobj=io.BytesIO(blob)) as t:
        return sum(1 for _ in t)


def check_deb(path):
    n = size_ok(path)
    with open(path, "rb") as f:
        data = f.read()
    need(data[:8] == b"!<arch>\n", "not an ar archive")
    pos, members = 8, {}
    while pos < n:
        need(pos + 60 <= n and data[pos + 58:pos + 60] == b"`\n", f"bad ar header at {pos}")
        name = data[pos:pos + 16].decode().strip().rstrip("/")
        size = int(data[pos + 48:pos + 58])
        need(pos + 60 + size <= n, f"truncated ar member {name}")
        members[name] = data[pos + 60:pos + 60 + size]
        pos += 60 + size + (size & 1)
    need(members.get("debian-binary") == b"2.0\n", "bad debian-binary")
    ctl = [k for k in members if k.startswith("control.tar")]
    dat = [k for k in members if k.startswith("data.tar")]
    need(ctl and dat, f"missing control/data tarball ({sorted(members)})")
    files = _tar(ctl[0], members[ctl[0]]) + _tar(dat[0], members[dat[0]])
    return f".deb ok, {n} bytes, {files} tar entries"


def main():
    if len(sys.argv) < 3 or sys.argv[1] not in ("windows", "linux"):
        print(__doc__, file=sys.stderr)
        return 2
    kind, out = sys.argv[1], sys.argv[2]
    ver = sys.argv[3] if len(sys.argv) > 3 else ""
    v = f"*_{ver}_*" if ver else "*"
    if kind == "windows":
        groups = [("NSIS installer", f"{out}/nsis/{v}-setup.exe", check_nsis)]
    else:
        groups = [("AppImage", f"{out}/appimage/{v}.AppImage", check_appimage), (".deb", f"{out}/deb/{v}.deb", check_deb)]
    bad = 0
    for label, pattern, fn in groups:
        paths = sorted(glob.glob(pattern))
        if not paths:
            print(f"FAIL {label}: nothing matches {pattern}", file=sys.stderr)
            bad += 1
        for p in paths:
            try:
                print(f"ok   {os.path.basename(p)}: {fn(p)}")
            except (Bad, OSError, ValueError, struct.error, lzma.LZMAError, EOFError, tarfile.TarError) as e:
                print(f"FAIL {os.path.basename(p)}: {e}", file=sys.stderr)
                bad += 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
