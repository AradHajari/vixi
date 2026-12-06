"""Merge the per-architecture macOS update feeds into the one stable-mac.yml a release carries.

    python3 -I vixi/desktop/mac/merge_feed.py <stable-mac.yml> <other-arch stable-mac.yml> > merged.yml

The arm64 build (vixi/desktop/mac/release.sh) and the x64 build (.github/workflows/vixi-mac-x64.yml)
each write a stable-mac.yml naming only their own zip. electron-updater's MacUpdater picks the file
for the running CPU from one list (names with "arm64" on Apple Silicon, the others on Intel), so the
release needs both lists in one feed. The first feed keeps its top-level path/sha512 (read only by
pre-2019 clients). Both feeds must be for the same version. Plain text in, plain text out: the
format is electron-builder's fixed shape, and the runners have no YAML library.
"""

import sys
from pathlib import Path


def split(text: str) -> tuple[list[str], list[str], list[str]]:
    """(lines before files:, the files: entries, lines after) of one feed."""
    lines = text.splitlines()
    start = lines.index("files:")
    end = start + 1
    while end < len(lines) and (lines[end].startswith(" ") or not lines[end]):
        end += 1
    return lines[:start], lines[start + 1:end], lines[end:]


def version(head: list[str]) -> str:
    return next(line.split(":", 1)[1].strip() for line in head if line.startswith("version:"))


def urls(entries: list[str]) -> set[str]:
    return {line.split("url:", 1)[1].strip() for line in entries if line.strip().startswith("- url:")}


def main() -> None:
    first, second = (Path(arg).read_text(encoding="utf-8") for arg in sys.argv[1:3])
    head, entries, tail = split(first)
    other_head, other_entries, _ = split(second)
    if version(head) != version(other_head):
        sys.exit(f"merge_feed: versions differ ({version(head)} vs {version(other_head)})")
    if urls(entries) & urls(other_entries):
        sys.exit(f"merge_feed: both feeds name {sorted(urls(entries) & urls(other_entries))}")
    print("\n".join([*head, "files:", *entries, *other_entries, *tail]))


if __name__ == "__main__":
    main()
