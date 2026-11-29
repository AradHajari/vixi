"""p52 (was p40 on lane/w2-coding; renumbered at integration): write_file may replace an existing EMPTY file without reading it first.

Upstream's stale-write guard refuses a whole-file overwrite of any existing file the task has not read in full, so a
stale conversation copy cannot clobber newer disk content. A 0-byte file has no content to lose, yet the guard still
cost a full round trip ("Refusing to overwrite ...", then read_file of an empty file, then the same write again):
every coding task that starts from an empty placeholder (a solution file, a stub, `touch`ed output) paid it
(w2-coding LiveCodeBench dev baseline: the refusal hit on the first write of most stdin tasks).

The exemption is narrow: only when the file is a regular file of size 0 right now, and only after upstream's
sibling/external staleness and mtime-drift checks (which still apply).
"""
from pathlib import Path

from install import edit, must_contain

FILE = "tools/file_tools_write_guards.py"
OLD = '''    if not exists:
        return None
    if _is_own_blind_patch(resolved, task_id):'''
NEW = '''    if not exists:
        return None
    try:  # Vixi p52: an existing empty file has nothing a stale copy could clobber
        if Path(resolved).is_file() and Path(resolved).stat().st_size == 0:
            return None
    except OSError:
        pass
    if _is_own_blind_patch(resolved, task_id):'''


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "Vixi p52", "st_size == 0")
