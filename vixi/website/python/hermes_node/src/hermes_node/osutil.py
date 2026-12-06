"""What differs between Windows and POSIX for the node: the shell, process groups / tree kill, and private files.

Everything decides through `is_windows()` (reads `sys.platform` at call time) so tests can exercise the Windows branch
on macOS/Linux by monkeypatching `sys.platform` and the spawn/kill hooks below. Nothing here imports a Windows-only module
at import time.
"""

from __future__ import annotations

import asyncio
import base64
import os
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any

# Win32 process creation flags (numeric so this module imports on POSIX too).
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_NO_WINDOW = 0x08000000

# Variables a Windows child needs to work at all (SYSTEMROOT: sockets/crypto, COMSPEC/PATHEXT: cmd, TEMP: most tools).
WINDOWS_BASE_ENV = (
    "SYSTEMROOT", "SystemRoot", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "USERNAME",
    "USERDOMAIN", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
    "PROGRAMW6432", "COMMONPROGRAMFILES", "PUBLIC", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS",
)


def is_windows() -> bool:
    return sys.platform == "win32"


def os_kind() -> str:
    """The contract's `os` value for this computer: macos | windows | linux."""
    if sys.platform == "darwin":
        return "macos"
    if is_windows():
        return "windows"
    return "linux"


# ---------------------------------------------------------------- shell
def shell_name(requested: str | None = None) -> str:
    """`cmd` or `powershell` on Windows (args.shell, else $HERMES_NODE_SHELL, else cmd); `sh` elsewhere."""
    if not is_windows():
        return "sh"
    want = (requested or os.environ.get("HERMES_NODE_SHELL") or "cmd").strip().lower()
    return "powershell" if want in ("powershell", "pwsh", "ps") else "cmd"


def shell_argv(command: str, shell: str | None = None) -> list[str] | str:
    """The argv for one shell command. A plain string means "run through cmd.exe": Popen's own Windows shell path builds
    `%COMSPEC% /c "command"`, the quoting cmd.exe expects (a list would be re-quoted by list2cmdline and mangle embedded
    quotes). PowerShell gets the command base64 UTF-16LE encoded, so no quoting is involved at all."""
    kind = shell_name(shell)
    if kind == "sh":
        return ["/bin/sh", "-c", command]
    if kind == "powershell":
        enc = base64.b64encode(command.encode("utf-16-le")).decode("ascii")
        return ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc]
    return command


def spawn_kwargs() -> dict[str, Any]:
    """Own process group so cancel/timeout reaches the children too."""
    if is_windows():
        return {"creationflags": CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW}
    return {"start_new_session": True}


async def spawn(argv: list[str] | str, **kw: Any) -> asyncio.subprocess.Process:
    kw.update(spawn_kwargs())
    if isinstance(argv, str):
        return await asyncio.create_subprocess_shell(argv, **kw)
    return await asyncio.create_subprocess_exec(*argv, **kw)


# ---------------------------------------------------------------- process tree
def pid_alive(pid: int) -> bool:
    """Does this process exist? POSIX: signal 0. Windows: OpenProcess + GetExitCodeProcess, NEVER os.kill(pid, 0): on Windows that is
    TerminateProcess(pid, 0) and would end the app it asks about."""
    if not is_windows():
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except OSError:
            return True      # exists, owned by someone else
        return True
    try:
        import ctypes
        k32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        h = k32.OpenProcess(0x1000, False, int(pid))      # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return k32.GetLastError() == 5                 # ERROR_ACCESS_DENIED: it exists
        try:
            code = ctypes.c_ulong()
            return bool(k32.GetExitCodeProcess(h, ctypes.byref(code))) and code.value == 259    # STILL_ACTIVE
        finally:
            k32.CloseHandle(h)
    except (OSError, AttributeError, ValueError):
        return False



def _taskkill(pid: int) -> None:
    try:
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True, timeout=10,
                       creationflags=CREATE_NO_WINDOW)
    except (OSError, subprocess.SubprocessError):
        pass


def _ctrl_break(pid: int) -> bool:
    try:
        os.kill(pid, signal.CTRL_BREAK_EVENT)  # type: ignore[attr-defined]  # Windows only
        return True
    except (OSError, ValueError, AttributeError):
        return False


def kill_tree(pid: int, force: bool) -> None:
    """Stop a command and everything it started. POSIX: SIGTERM/SIGKILL to the process group. Windows: CTRL_BREAK to the
    group (graceful; needs a console, so it may do nothing for a windowless node) or `taskkill /T /F` (force)."""
    if is_windows():
        if force:
            _taskkill(pid)
            return
        if not _ctrl_break(pid):
            _taskkill(pid)
        return
    try:
        os.killpg(pid, signal.SIGKILL if force else signal.SIGTERM)
    except (ProcessLookupError, PermissionError, OSError):
        pass


# ---------------------------------------------------------------- private files
def home_paired(home: Path) -> bool:
    """Does this node home hold a pairing? (`tokens.json`, or the `paired.json` marker left when the tokens are in the Keychain.)"""
    try:
        return (home / "paired.json").is_file() or (home / "tokens.json").is_file()
    except OSError:
        return False


def default_home() -> Path:
    """The one place the node home is decided when `--home` is not given.

    `$HERMES_NODE_HOME`, else `%APPDATA%\\Vixi\\node` on Windows (same as the desktop app), else `~/.hermes-node`.
    macOS: the Vixi AI app keeps its node in `~/Library/Application Support/Tavix/node`
    (apps/desktop/src-tauri/src/nodeapi.rs `default_home`). When that home is paired and `~/.hermes-node` is not, it is the
    default here too, so `vixi-node chat` / `status` in a terminal find the computer the app paired. Nothing is moved."""
    env = os.environ.get("HERMES_NODE_HOME")
    if env:
        return Path(env).expanduser()
    if is_windows():
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(base) / "Vixi" / "node"
    legacy = Path.home() / ".hermes-node"
    if sys.platform == "darwin":
        app = Path.home() / "Library" / "Application Support" / "Tavix" / "node"
        if home_paired(app) and not home_paired(legacy):
            return app
    return legacy


def restrict_dir(path: Path) -> bool:
    """Windows: drop inherited ACEs and grant only the current user (and SYSTEM) full control, inherited by new files.
    Best effort (POSIX uses mode 0700/0600 instead). True when icacls succeeded."""
    if not is_windows():
        return False
    user = os.environ.get("USERNAME")
    if not user:
        return False
    try:
        r = subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"{user}:(OI)(CI)F", "/grant:r", "*S-1-5-18:(OI)(CI)F"],
                           capture_output=True, timeout=20, creationflags=CREATE_NO_WINDOW)
        return r.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False
