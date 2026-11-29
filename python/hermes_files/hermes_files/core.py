"""Inspect result accumulator + zip-container guard shared by the per-kind inspectors."""

from __future__ import annotations

import time
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .util import ToolError, save_model_image

# Zip containers (OOXML, ODF, EPUB, 3MF, Pages): refuse obviously bomb-shaped ones before parsing.
ZIP_MAX_MEMBER = 400 * 1024 * 1024
ZIP_MAX_TOTAL = 1024 * 1024 * 1024
ZIP_MAX_RATIO = 200
ZIP_MAX_ENTRIES = 20000


def zip_guard(path: Path) -> None:
    try:
        with zipfile.ZipFile(path) as z:
            infos = z.infolist()
    except zipfile.BadZipFile as e:
        raise ToolError("corrupt", f"not a readable zip container: {e}") from e
    if len(infos) > ZIP_MAX_ENTRIES:
        raise ToolError("too_large", f"container has {len(infos)} entries")
    total = 0
    for i in infos:
        total += i.file_size
        if i.file_size > ZIP_MAX_MEMBER:
            raise ToolError("too_large", f"member {i.filename} expands to {i.file_size} bytes")
        if i.compress_size and i.file_size > 1_000_000 and i.file_size / i.compress_size > ZIP_MAX_RATIO:
            raise ToolError("too_large", f"member {i.filename} has a suspicious compression ratio")
    if total > ZIP_MAX_TOTAL:
        raise ToolError("too_large", f"container expands to {total} bytes")


@dataclass
class Opts:
    pages: str | None = None
    max_chars: int = 60000
    render: bool = False
    max_images: int = 8
    out_dir: Path | None = None
    ocr: bool = True
    deadline: float = field(default_factory=lambda: time.monotonic() + 240)

    def time_left(self) -> float:
        return self.deadline - time.monotonic()


@dataclass
class Result:
    opts: Opts
    meta: dict[str, Any] = field(default_factory=dict)
    parts: list[str] = field(default_factory=list)
    images: list[dict[str, Any]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    _chars: int = 0
    full: bool = False  # text budget exhausted

    def add(self, text: str) -> bool:
        """Append text; returns False once the char budget is exhausted (callers stop early)."""
        if self.full:
            return False
        self.parts.append(text)
        self._chars += len(text) + 1
        if self._chars > self.opts.max_chars:
            self.full = True
            return False
        return True

    @property
    def images_left(self) -> int:
        return max(0, self.opts.max_images - len(self.images))

    def add_image(self, img, caption: str, stem: str | None = None) -> bool:
        if self.images_left <= 0:
            return False
        assert self.opts.out_dir is not None
        stem = stem or f"img-{len(self.images) + 1:02d}"
        info = save_model_image(img, self.opts.out_dir, stem)
        info["caption"] = caption
        self.images.append({"path": info["path"], "caption": caption, "width": info["width"], "height": info["height"]})
        return True

    def note(self, msg: str) -> None:
        if msg not in self.notes:
            self.notes.append(msg)

    def text(self) -> tuple[str, bool]:
        t = "\n".join(self.parts)
        if len(t) > self.opts.max_chars:
            return t[: self.opts.max_chars], True
        return t, self.full
