#!/usr/bin/env python3
"""Check that a packaged AppImage carries the Vixi identity, not upstream's.

Extracts only the desktop entry, icons and app package.json, then asserts:
- the desktop entry's Name is the expected product name, its Icon names Vixi and resolves to a
  packaged icon, its MimeType registers x-scheme-handler/vixi (never hermes), and no line of it
  says Hermes or Nous;
- the packaged package.json's productName is the product name, and its description and author
  do not say Hermes or Nous.

Usage: check_appimage_brand.py IMAGE [--name Vixi] [--out evidence.json]
Standard library only; the AppImage runtime extracts itself (no FUSE needed).
"""

from __future__ import annotations

import argparse
import json
import re
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

UPSTREAM = re.compile(r"hermes|nous", re.IGNORECASE)
PATTERNS = ("*.desktop", ".DirIcon", "usr/share/icons/*", "resources/app.asar", "resources/app/package.json")


def extract(image: Path, dest: Path) -> Path:
    for pattern in PATTERNS:
        subprocess.run([str(image), "--appimage-extract", pattern], cwd=dest, check=True, stdout=subprocess.DEVNULL, timeout=600)
    return dest / "squashfs-root"


def asar_read(archive: Path, name: str) -> bytes:
    """Read one top-level file from an asar archive (Chromium pickle header, then the files)."""
    with archive.open("rb") as handle:
        _, header_size = struct.unpack("<II", handle.read(8))
        header = handle.read(header_size)
        (length,) = struct.unpack_from("<I", header, 4)
        entry = json.loads(header[8 : 8 + length])["files"][name]
        handle.seek(8 + header_size + int(entry["offset"]))
        return handle.read(int(entry["size"]))


def desktop_entry(text: str) -> dict[str, str]:
    values: dict[str, str] = {}
    section = None
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
        elif section == "Desktop Entry" and "=" in line and not line.startswith("#"):
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip()
    return values


def check(image: Path, name: str) -> tuple[list[str], dict]:
    failures: list[str] = []
    evidence: dict = {"image": image.name}
    with tempfile.TemporaryDirectory() as tmp:
        root = extract(image, Path(tmp))
        entries = sorted(root.glob("*.desktop"))
        if len(entries) != 1:
            return [f"expected one desktop entry at the AppImage root, found {[p.name for p in entries]}"], evidence
        text = entries[0].read_text(encoding="utf-8")
        entry = desktop_entry(text)
        evidence["desktop_file"] = entries[0].name
        evidence["desktop_entry"] = text.splitlines()

        if entry.get("Name") != name:
            failures.append(f"desktop Name is {entry.get('Name')!r}, expected {name!r}")
        icon = entry.get("Icon", "")
        if "vixi" not in icon.lower():
            failures.append(f"desktop Icon {icon!r} does not name Vixi")
        icons = sorted(str(p.relative_to(root)) for p in (root / "usr/share/icons").rglob(f"{icon}.*")) if icon else []
        evidence["icon_files"] = icons
        if not icons:
            failures.append(f"desktop Icon {icon!r} has no packaged icon under usr/share/icons")
        dir_icon = root / ".DirIcon"
        if not dir_icon.exists():
            failures.append(".DirIcon is missing or dangling")
        mime = [m for m in entry.get("MimeType", "").split(";") if m]
        evidence["mime_types"] = mime
        if "x-scheme-handler/vixi" not in mime:
            failures.append(f"MimeType {mime} does not register x-scheme-handler/vixi")
        for line in text.splitlines():
            if UPSTREAM.search(line):
                failures.append(f"desktop entry line names upstream: {line!r}")

        asar = root / "resources/app.asar"
        plain = root / "resources/app/package.json"
        raw = asar_read(asar, "package.json") if asar.is_file() else plain.read_bytes()
        package = json.loads(raw)
        fields = {key: package.get(key) for key in ("name", "productName", "description", "author")}
        evidence["package_json"] = fields
        if package.get("productName") != name:
            failures.append(f"package.json productName is {package.get('productName')!r}, expected {name!r}")
        for key in ("productName", "description", "author"):
            value = json.dumps(package.get(key))
            if UPSTREAM.search(value):
                failures.append(f"package.json {key} names upstream: {value}")
    return failures, evidence


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("image", type=Path)
    parser.add_argument("--name", default="Vixi")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    failures, evidence = check(args.image.resolve(), args.name)
    evidence["failures"] = failures
    report = json.dumps(evidence, indent=2)
    print(report)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(report + "\n", encoding="utf-8")
    for failure in failures:
        print(f"::error::{failure}", file=sys.stderr)
    if not failures:
        print(f"Brand check passed: {args.image.name}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
