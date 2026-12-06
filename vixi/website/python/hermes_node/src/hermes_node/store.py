"""Small helpers for private (0600) files and the node's home directory."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any


def default_home() -> Path:
    """`$HERMES_NODE_HOME`, `%APPDATA%\\Vixi\\node` on Windows, the Vixi AI app's paired home on macOS, else `~/.hermes-node`
    (rules: `osutil.default_home`)."""
    from hermes_node.osutil import default_home as _home
    return _home()


def ensure_home(home: Path) -> Path:
    from hermes_node.osutil import is_windows, restrict_dir
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    if is_windows():
        # POSIX modes mean nothing on NTFS: once per new home, restrict its ACL to this user (+ SYSTEM), inherited by
        # every file written later (tokens.json, key, control.token). Best effort, see osutil.restrict_dir.
        if not (home / ".acl").exists():
            if restrict_dir(home):
                try:
                    (home / ".acl").write_text("restricted\n")
                except OSError:
                    pass
        return home
    try:
        os.chmod(home, 0o700)
    except OSError:
        pass
    return home


def write_private(path: Path, text: str) -> None:
    """Atomically write `text` to `path` with mode 0600 (never briefly world-readable)."""
    ensure_home(path.parent)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def write_private_bytes(path: Path, data: bytes) -> None:
    """Atomically write `data` to `path` with mode 0600 (the parent made private like the home)."""
    ensure_home(path.parent)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def read_json(path: Path, default: Any = None) -> Any:
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def write_json_private(path: Path, data: Any) -> None:
    write_private(path, json.dumps(data, indent=2, sort_keys=True) + "\n")
