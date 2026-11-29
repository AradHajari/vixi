"""Idle polling loops without idle wake-ups (perf 2026-11-15, lane 2).

Under gVisor (systrap) every timer wake-up of a sleeping thread or event loop costs ~0.6-0.9 ms of host CPU (measured on
worker-1: an asyncio loop that only sleeps burns 0.9 % of a core at 1 Hz, 6.4 % at 10 Hz). An awake instance with
nobody using it ran ~15 polling loops at 0.25-2 s across the gateway and the sidecar: ~7-12 % of a core per idle
instance, the main limit on worker density. Every one of those loops reads a database or directory that one of the two
processes writes (state.db, swarm.db, vixi-events.sqlite, the background-process request dirs), so:

* ``FileGate.due()`` compares the files' stat signature first: no thread hop, connection or query while nothing changed;
* ``FileGate.sleep()`` / ``sleep_sync()`` wait for the next tick: the loop's own fast interval while it is busy or its
  files changed in the last ``hot_s``, otherwise until inotify reports a write to one of its files (inotify works inside
  one gVisor sandbox, across processes) or ``max_quiet_s`` passes. Idle, a loop wakes once per ``max_quiet_s``.

Without inotify (or with ``VIXI_FSGATE_INOTIFY=0``) the sleeps stay at the fast interval: the old behaviour, minus the
queries. Stdlib only: the gateway loads the plugin as a flat copy, the sidecar imports it as ``hermes_cloud.hermes_plugin``.
"""
from __future__ import annotations

import asyncio
import ctypes
import logging
import os
import struct
import sys
import threading
import time
from pathlib import Path
from typing import Callable, Iterable

log = logging.getLogger("hermes_cloud.fsgate")

_SUFFIXES = ("", "-wal", "-journal")
HOT_S = 5.0

# inotify(7): writes, atomic renames into place, creates and deletes. Not IN_CLOSE_WRITE: a SQLite reader closing its
# -wal/-shm descriptors would wake every waiter after each read.
_IN_MODIFY, _IN_MOVED_TO, _IN_CREATE, _IN_DELETE = 0x2, 0x80, 0x100, 0x200
_MASK = _IN_MODIFY | _IN_MOVED_TO | _IN_CREATE | _IN_DELETE
_IN_CLOEXEC = 0o2000000
_HDR = struct.Struct("iIII")


def _sig(paths: Iterable[Path]) -> tuple:
    out = []
    for p in paths:
        for sfx in _SUFFIXES:
            try:
                st = os.stat(f"{p}{sfx}")
                out.append((st.st_mtime_ns, st.st_size, st.st_ino))
            except OSError:
                out.append(None)
    return tuple(out)


class _Watcher:
    """One inotify descriptor per process, read by one daemon thread that blocks in read(2): no wake-ups while idle."""

    def __init__(self) -> None:
        libc = ctypes.CDLL(None, use_errno=True)
        self._add = libc.inotify_add_watch
        self._add.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_uint32]
        self.fd = libc.inotify_init1(_IN_CLOEXEC)
        if self.fd < 0:
            raise OSError(ctypes.get_errno(), "inotify_init1")
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._dirs: dict[int, str] = {}          # wd -> directory
        self._wd_of: dict[str, int] = {}
        self.last: dict[str, float] = {}         # full path -> monotonic time of the last event
        self.seq = 0
        self._waiters: list[tuple[frozenset[str], asyncio.AbstractEventLoop, asyncio.Event]] = []
        threading.Thread(target=self._run, name="vixi-fsgate", daemon=True).start()

    def watch(self, directory: str) -> bool:
        with self._lock:
            if directory in self._wd_of:
                return True
            wd = self._add(self.fd, os.fsencode(directory), _MASK)
            if wd < 0:
                return False
            self._dirs[wd] = directory
            self._wd_of[directory] = wd
            return True

    def _run(self) -> None:
        while True:
            try:
                buf = os.read(self.fd, 65536)
            except InterruptedError:
                continue
            except OSError:
                log.warning("fsgate: inotify read failed; loops fall back to their poll interval", exc_info=True)
                global _watcher_failed
                _watcher_failed = True
                return
            now = time.monotonic()
            hit: set[str] = set()
            i = 0
            with self._lock:
                while i + _HDR.size <= len(buf):
                    wd, _mask, _cookie, ln = _HDR.unpack_from(buf, i)
                    name = buf[i + _HDR.size:i + _HDR.size + ln].split(b"\0", 1)[0].decode("utf-8", "replace")
                    i += _HDR.size + ln
                    d = self._dirs.get(wd)
                    if d is None:
                        continue
                    for key in (d, os.path.join(d, name)):
                        self.last[key] = now
                        hit.add(key)
                self.seq += 1
                self._cond.notify_all()
                waiters = [w for w in self._waiters if w[0] & hit]
            for _keys, loop, ev in waiters:
                try:
                    loop.call_soon_threadsafe(ev.set)
                except RuntimeError:   # loop closed
                    pass

    def last_event(self, keys: frozenset[str]) -> float:
        with self._lock:
            return max((self.last.get(k, float("-inf")) for k in keys), default=float("-inf"))

    async def wait_async(self, keys: frozenset[str], timeout: float, also: asyncio.Event | None = None) -> None:
        ev = asyncio.Event()
        entry = (keys, asyncio.get_running_loop(), ev)
        with self._lock:
            self._waiters.append(entry)
        try:
            waits = [asyncio.ensure_future(ev.wait())] + ([asyncio.ensure_future(also.wait())] if also is not None else [])
            _done, pending = await asyncio.wait(waits, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
        finally:
            with self._lock:
                try:
                    self._waiters.remove(entry)
                except ValueError:
                    pass

    def poke(self) -> None:
        """Wake every thread in ``wait_sync`` so it re-checks its ``stop`` event."""
        with self._lock:
            self._cond.notify_all()

    def wait_sync(self, keys: frozenset[str], timeout: float, stop: threading.Event | None = None) -> None:
        deadline = time.monotonic() + timeout
        with self._lock:
            start = {k: self.last.get(k) for k in keys}
            while True:
                if stop is not None and stop.is_set():
                    return
                if any(self.last.get(k) != v for k, v in start.items()):
                    return
                left = deadline - time.monotonic()
                if left <= 0:
                    return
                self._cond.wait(left)


_watcher: _Watcher | None = None
_watcher_failed = False
_watcher_lock = threading.Lock()


def watcher() -> _Watcher | None:
    global _watcher, _watcher_failed
    if _watcher is not None or _watcher_failed:
        return None if _watcher_failed else _watcher
    if os.environ.get("VIXI_FSGATE_INOTIFY", "1") == "0" or not sys.platform.startswith("linux"):   # os.uname: none on Windows
        _watcher_failed = True
        return None
    with _watcher_lock:
        if _watcher is None and not _watcher_failed:
            try:
                _watcher = _Watcher()
            except Exception:  # noqa: BLE001 - no inotify: poll as before
                log.info("fsgate: inotify unavailable; loops keep their poll interval", exc_info=True)
                _watcher_failed = True
    return None if _watcher_failed else _watcher


def poke() -> None:
    """After setting an event a ``sleep_sync(stop=...)`` waits on: make it return now."""
    if _watcher is not None:
        _watcher.poke()


class FileGate:
    """Change gate + idle-aware sleep over files (their -wal / -journal too) and directories.

    ``due()``: True on the first call, whenever a watched file's stat signature changed since the last True, and at least
    every ``max_quiet_s``. ``kick()`` makes the next ``due()`` True. Directories (``dirs``) are watched for sleeps only."""

    def __init__(self, *paths: Path | str, dirs: Iterable[Path | str] = (), max_quiet_s: float = 30.0,
                 hot_s: float = HOT_S, clock: Callable[[], float] = time.monotonic) -> None:
        self.paths = [Path(p) for p in paths]
        self.dirs = [Path(d) for d in dirs]
        self.max_quiet_s, self.hot_s, self.clock = max_quiet_s, hot_s, clock
        self._last: tuple | None = None
        self._at = float("-inf")
        self._changed_at = float("-inf")
        self._keys: frozenset[str] | None = None
        self._watching: bool | None = None
        self._partial = False                    # some watched file's directory did not exist yet

    def kick(self) -> None:
        self._last = None

    def due(self) -> bool:
        sig = _sig(self.paths)
        now = self.clock()
        if self._last is None or sig != self._last or now - self._at >= self.max_quiet_s:
            # The signature is taken BEFORE the caller's scan: a write during the scan shows as a change next time.
            if sig != self._last:
                self._changed_at = now
            self._last, self._at = sig, now
            return True
        return False

    # ---- sleeping
    def _watch(self) -> _Watcher | None:
        w = watcher()
        if w is None:
            return None
        # Re-done until every watched file's own directory is watched: a directory missing at start (e.g. $HERMES_HOME/cron
        # before the gateway's first schedule) used to cache "not watching" for good, so the loop polled at its fast
        # interval for the life of the process (round 2b, deep-audit-2: the idle reporter at 5 s instead of 30 s).
        if not self._watching or self._partial:
            keys: set[str] = set()
            ok, partial = True, False
            for p in self.paths:
                keys.update(str(p) + s for s in _SUFFIXES)
                parent = p.parent
                if w.watch(str(parent)) or (parent.is_dir() and w.watch(str(parent))):  # (created meanwhile: retry once)
                    continue
                if parent.exists():
                    ok = False          # a real failure (watch limit, permissions): fast poll, retried next sleep
                    continue
                # Missing directory: watch the nearest existing ancestor, so creating the path wakes the waiter, and
                # watch the directory itself on a later sleep once it exists.
                partial = True
                child, anc = parent, parent.parent
                while not anc.exists() and anc.parent != anc:
                    child, anc = anc, anc.parent
                if w.watch(str(anc)):
                    keys.add(str(child))
                else:
                    ok = False
            for d in self.dirs:
                try:
                    d.mkdir(parents=True, exist_ok=True)
                except OSError:
                    pass
                ok = w.watch(str(d)) and ok
                keys.add(str(d))
            self._keys, self._watching, self._partial = frozenset(keys), ok, partial
        return w if self._watching else None

    def _hot(self, w: _Watcher) -> bool:
        now = self.clock()
        return now - self._changed_at < self.hot_s or time.monotonic() - w.last_event(self._keys or frozenset()) < self.hot_s

    async def sleep(self, fast_s: float, *, busy: bool = False, also: asyncio.Event | None = None) -> None:
        """The pause before the loop's next tick (returns early when ``also`` is set)."""
        w = self._watch()
        if w is None or busy or self._hot(w):
            if also is None:
                await asyncio.sleep(fast_s)
            else:
                try:
                    await asyncio.wait_for(also.wait(), timeout=fast_s)
                except asyncio.TimeoutError:
                    pass
            return
        await w.wait_async(self._keys or frozenset(), self.max_quiet_s, also)

    def sleep_sync(self, fast_s: float, *, busy: bool = False, stop: threading.Event | None = None) -> None:
        """Thread version; returns early when ``stop`` is set (checked at least every fast interval while hot)."""
        w = self._watch()
        if w is None or busy or self._hot(w):
            if stop is not None:
                stop.wait(fast_s)
            else:
                time.sleep(fast_s)
            return
        w.wait_sync(self._keys or frozenset(), self.max_quiet_s, stop)
