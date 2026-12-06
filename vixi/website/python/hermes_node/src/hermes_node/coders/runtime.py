"""A fast-starting copy of this program for the processes a coding run starts (the run host, the Vixi MCP server).

The Mac app's `vixi-node` is a PyInstaller onefile: every start unpacks ~31 MB into a new temp folder and macOS checks every
unpacked library, so a start took 2-8 s (measured 2026-12-02), against 0.03 s for the same Python from source. A coding run
starts two such processes, and the agent waits for its MCP server. The app also ships the same build as a onedir, zipped
(Resources/VixiNodeRuntime.zip, apps/desktop/scripts/build-mac-release.sh); it is unpacked once per app version into
`<node home>/coder-runtime/<key>/` and started from there (no unpacking per start).

`argv()` never blocks: until the copy is ready (the first minutes after an update, or a build without the zip) it is None and
the caller starts `sys.executable` as before. `warm()` prepares it in the background.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

ZIP_NAME = "VixiNodeRuntime.zip"
DIR_NAME = "vixi-node-rt"          # the onedir's folder and executable name
KEEP = 2                           # runtimes kept: the current one and the one before (its hosts may still run)
_lock = threading.Lock()
_ready: dict[str, Path] = {}       # node home -> the executable
_started: set[str] = set()


def bundled_zip() -> Path | None:
    """The zip inside the app bundle, when this is the frozen Mac app (…/Contents/MacOS/vixi-node → …/Contents/Resources)."""
    if not getattr(sys, "frozen", False) or sys.platform != "darwin":
        return None
    p = Path(sys.executable).resolve().parent.parent / "Resources" / ZIP_NAME
    return p if p.is_file() else None


def _key(z: Path) -> str:
    st = z.stat()
    return f"{st.st_size}-{int(st.st_mtime)}"


def _exe(d: Path) -> Path:
    return d / DIR_NAME / DIR_NAME


def ensure(home: Path, z: Path | None = None) -> Path | None:
    """Unpack the runtime for this app version if needed; its executable, or None (no zip, or unpacking failed)."""
    z = z or bundled_zip()
    if z is None:
        return None
    root = Path(home).expanduser().absolute() / "coder-runtime"
    dest = root / _key(z)
    exe = _exe(dest)
    with _lock:
        if exe.is_file() and os.access(exe, os.X_OK):
            _ready[str(home)] = exe
            return exe
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = root / f".tmp-{os.getpid()}-{int(time.time() * 1000)}"
        try:
            # ditto keeps the symlinks, modes and signatures the zip was made with (zipfile would drop the symlinks)
            subprocess.run(["/usr/bin/ditto", "-x", "-k", str(z), str(tmp)], check=True, capture_output=True, timeout=300)
            if not _exe(tmp).is_file():
                raise RuntimeError("the runtime zip has no executable")
            probe = subprocess.run([str(_exe(tmp)), "--version"], capture_output=True, timeout=60)
            if probe.returncode != 0:
                raise RuntimeError("the runtime does not start")
            if dest.exists():
                shutil.rmtree(dest, ignore_errors=True)
            tmp.rename(dest)
        except Exception:  # noqa: BLE001 - fall back to the onefile; try again at the next node start
            shutil.rmtree(tmp, ignore_errors=True)
            return None
        _prune(root, keep_name=dest.name)
        _ready[str(home)] = exe
        return exe


def _prune(root: Path, keep_name: str) -> None:
    dirs = sorted((d for d in root.iterdir() if d.is_dir() and not d.name.startswith(".tmp-")), key=lambda d: d.stat().st_mtime,
                  reverse=True)
    keep = {keep_name, *[d.name for d in dirs if d.name != keep_name][:KEEP - 1]}
    for d in dirs:
        if d.name not in keep:
            shutil.rmtree(d, ignore_errors=True)
    for d in root.glob(".tmp-*"):
        if time.time() - d.stat().st_mtime > 3600:
            shutil.rmtree(d, ignore_errors=True)


def warm(home: Path) -> None:
    """Prepare the runtime in the background (once per process)."""
    k = str(home)
    with _lock:
        if k in _started or k in _ready or bundled_zip() is None:
            return
        _started.add(k)
    threading.Thread(target=ensure, args=(home,), daemon=True, name="coder-runtime").start()


def argv(home: Path) -> list[str] | None:
    """How to start this program fast, or None (not ready yet: the caller uses sys.executable and calls warm())."""
    exe = _ready.get(str(home))
    if exe is not None and exe.is_file():
        return [str(exe)]
    warm(home)
    return None
