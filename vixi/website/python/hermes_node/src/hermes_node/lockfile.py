"""Advisory lock files in the node home (released by the OS when the process dies, so never stale).

* `<home>/node.lock`: one running node per home. `vixi-node run` holds it for its whole life; a second `run` on the same home
  exits instead of taking over the first one's control socket. The file also says who holds it (`{pid, started, log}`).
* `<home>/refresh.lock`: one token refresh at a time across processes (`vixi-node run` and `vixi-node chat` share one rotating
  refresh token; two refreshes with the same token get the device revoked).

POSIX: `flock`. Windows: `msvcrt.locking` on one byte far past the end, so the note at the start of the file stays readable.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

from hermes_node.osutil import is_windows

NODE_LOCK = "node.lock"
REFRESH_LOCK = "refresh.lock"
_WIN_LOCK_OFFSET = 1 << 30


class FileLock:
    def __init__(self, path: Path):
        self.path = path
        self._fd: int | None = None

    @property
    def held(self) -> bool:
        return self._fd is not None

    def try_acquire(self) -> bool:
        """Take the lock without waiting. False when another holder (any process, or another FileLock here) has it.
        Raises OSError when the lock file itself cannot be opened."""
        if self._fd is not None:
            return True
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            if is_windows():
                import msvcrt  # type: ignore[import-not-found]  # Windows only
                os.lseek(fd, _WIN_LOCK_OFFSET, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)  # type: ignore[attr-defined]
            else:
                import fcntl
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return False
        self._fd = fd
        return True

    def acquire(self, timeout_s: float, poll_s: float = 0.1) -> bool:
        """Blocking (call it in a thread from async code). False when someone else still holds it after `timeout_s`.
        Raises OSError when the lock file cannot be opened at all."""
        deadline = time.monotonic() + timeout_s
        while True:
            if self.try_acquire():
                return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(poll_s)

    def write_info(self, info: dict[str, Any]) -> None:
        """Leave a note for whoever finds the lock taken (only the holder writes)."""
        if self._fd is None:
            return
        try:
            data = (json.dumps(info) + "\n").encode()
            os.lseek(self._fd, 0, os.SEEK_SET)
            os.ftruncate(self._fd, 0)
            os.write(self._fd, data)
        except OSError:
            pass

    def release(self) -> None:
        fd, self._fd = self._fd, None
        if fd is None:
            return
        try:
            if is_windows():
                import msvcrt  # type: ignore[import-not-found]
                os.lseek(fd, _WIN_LOCK_OFFSET, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)  # type: ignore[attr-defined]
        except OSError:
            pass
        finally:
            os.close(fd)      # closing drops a flock; the file stays (deleting it would race the next holder)


def read_info(path: Path) -> dict[str, Any]:
    try:
        d = json.loads(path.read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def node_running(home: Path) -> bool:
    """Is a `vixi-node run` alive on this home? (Its lock is held; a crashed node's lock is gone with it.)"""
    path = home / NODE_LOCK
    if not path.exists():
        return False
    probe = FileLock(path)
    try:
        if probe.try_acquire():
            probe.release()
            return False
    except OSError:
        return False
    return True
