"""Vixi p57: a successful terminal ``cat <path>`` that showed the whole file counts as a full read for write_file.

write_file's stale-write guard (``tools/file_tools_write_guards._stale_overwrite_blocker``) only accepts a full
``read_file`` (or the task's own write) as the baseline for a whole-file overwrite. Models very often inspect a file with
``cat`` in the terminal first, so their next write_file was refused and cost a recovery read_file plus a second write
(coding benchmarks: 5 calls instead of 3 on a one-file task). This counts that terminal read as the same full read,
under conditions that make it exactly as strong as read_file's:

* the command is a bare ``cat [--] <one path>``: no pipe, redirect, chaining, substitution, glob or option;
* it exited 0 in the foreground and its output was not spilled to a file;
* the file is a regular UTF-8 file of at most ``MAX_BYTES`` and the model-facing output (after truncation, ANSI strip,
  secret redaction and strip()) equals its content (modulo leading/trailing whitespace). A truncated or redacted view
  never matches, so it never counts;
* the baseline is pinned to the sha256 of the bytes compared (``_mark_full_write_baseline``'s ``expected_sha256``), so
  a change between the cat and the check does not count either.

Anything else (or any error) leaves the tracker untouched: the guard stays as strict as upstream for every other case.
"""
from __future__ import annotations

import hashlib
import os
import shlex
import stat

MAX_BYTES = 512 * 1024
_META = set("|&;<>()$`\\\n\r*?[]{}~!#")


def cat_target(command: str) -> str | None:
    """The single path of a bare ``cat <path>`` command, else ``None``."""
    cmd = (command or "").strip()
    if not cmd or any(c in _META for c in cmd):
        return None
    try:
        argv = shlex.split(cmd)
    except ValueError:
        return None
    if argv[:1] != ["cat"]:
        return None
    args = argv[1:]
    if args[:1] == ["--"]:
        args = args[1:]
    elif args and args[0].startswith("-"):
        return None
    return args[0] if len(args) == 1 and args[0] else None


def note_full_cat(command: str, returncode: int, output: str, task_id: str | None, cwd: str | None) -> bool:
    """Record a full read for the file a bare ``cat`` printed in full. True when recorded."""
    try:
        path = cat_target(command)
        if path is None or returncode != 0:
            return False
        if not os.path.isabs(path):
            if not cwd:
                return False
            path = os.path.join(str(cwd), path)
        from tools import file_state
        from terminal_backends.workspace_paths import _resolve_path_for_task
        from tools.file_tools_read_tracking import (
            _has_full_write_baseline, _mark_full_write_baseline, _update_read_timestamp)
        tid = task_id or "default"
        resolved = str(_resolve_path_for_task(path, tid))
        st = os.stat(resolved)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_BYTES:
            return False
        with open(resolved, "rb") as f:
            data = f.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            return False
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            return False
        if text.strip() != (output or "").strip():
            return False
        _mark_full_write_baseline(resolved, tid, hashlib.sha256(data).hexdigest())
        if not _has_full_write_baseline(resolved, tid):
            return False
        _update_read_timestamp(resolved, tid)
        file_state.record_read(tid, resolved)
        return True
    except Exception:
        return False
