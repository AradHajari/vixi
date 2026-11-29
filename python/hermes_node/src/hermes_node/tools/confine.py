"""Shell confinement: what a `terminal` command may read and write, enforced by the OS where one is available.

One source of truth with the file tools: the allowed folders are `Workspaces.roots`. Three layers:

* macOS: a Seatbelt profile (sandbox-exec). Writes are denied everywhere except the allowed folders and scratch dirs; reads
  are denied under /Users and /Volumes except the allowed folders and toolchain dirs (~/.cargo, ~/.nvm, ...).
* Linux: Landlock (kernel 5.13+, no root) applied in the child before exec; bubblewrap when Landlock is missing.
* Windows: the node's own terminal tool is not boxed yet (`checked`); the on-device runner's gateway runs in an
  AppContainer + Job Object (tools/appcontainer.py), and `sandbox_kind()` reports "appcontainer" when that is available.
* Anywhere else (old kernels): no OS barrier. `precheck` refuses obvious outside paths and the result says
  `confinement: "checked"` so callers know the shell was not boxed in.

`precheck` runs on every platform and gives a friendly refusal before the command starts. It is advisory: a shell can build
a path at run time. The OS layer is the guarantee.
"""

from __future__ import annotations

import ctypes
import logging
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from hermes_node import osutil
from hermes_node.protect import inside
from hermes_node.tools import ToolError

log = logging.getLogger("hermes_node.confine")

SANDBOX_EXEC = "/usr/bin/sandbox-exec"

# Toolchain folders under the person's home that commands may read (compilers, version managers, package caches).
TOOLCHAIN_READ = (".cargo", ".rustup", ".nvm", ".volta", ".pyenv", ".asdf", ".bun", ".deno", "go", ".npm", ".cache", ".local",
                  ".gitconfig", ".config/git", "Library/Caches", "Library/Developer")
TOOLCHAIN_WRITE = (".npm", ".cache", ".cargo/registry", "Library/Caches")
MAC_CLOSED_READ = ("/Users", "/Volumes", "/private/var/root", "/Library/Keychains")
LINUX_READ = ("/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/etc", "/opt", "/proc", "/sys", "/run", "/dev", "/nix")
BLOCKED_NOTE = "Blocked: a path in this command is outside your allowed folders (the operating system refused it). Use a path inside an allowed folder."
UNAVAILABLE_MSG = ("Vixi can't safely run commands on this Mac right now, so it didn't run it. "
                   "Restart the Vixi AI app and try again.")


@dataclass
class Scope:
    """What one terminal call may touch: the allowed folders, the node's own folder (never), and the confinement setting."""
    roots: list[str]
    protected: list[str] = field(default_factory=list)
    confinement: str = "strict"   # "strict" | "off"


@dataclass
class Policy:
    read: list[str]    # extra read-only folders
    write: list[str]   # read+write folders
    deny: list[str]    # never reachable


@dataclass
class Wrapped:
    argv: list[str] | str
    mode: str                                   # "os" | "checked" | "off"
    preexec: Callable[[], None] | None = None
    pass_fds: tuple[int, ...] = ()
    cleanup: Callable[[], None] = lambda: None
    spawn: Callable[..., Any] | None = None      # Windows: starts argv in the AppContainer (appcontainer.Box.spawn)


def _home() -> str:
    return os.path.realpath(os.path.expanduser("~"))


def toolchain_roots(home_dir: str | None = None) -> list[str]:
    h = home_dir or _home()
    roots = [os.path.join(h, p) for p in TOOLCHAIN_READ]
    base = os.path.realpath(sys.base_prefix)   # the interpreter a venv in the workspace points at
    if base not in roots:
        roots.append(base)
    return roots


def system_read_roots() -> list[str]:
    if osutil.is_windows():
        return [p for p in (os.environ.get(k) for k in ("SYSTEMROOT", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA")) if p]
    if sys.platform == "darwin":
        return ["/usr", "/bin", "/sbin", "/etc", "/opt", "/Library", "/System", "/Applications", "/private", "/dev", "/var", "/tmp", "/cores"]
    return list(LINUX_READ) + ["/tmp", "/var"]


def scratch_roots() -> list[str]:
    out = [os.path.realpath(os.environ.get("TMPDIR") or "/tmp"), os.path.realpath("/tmp"), "/dev"]
    if sys.platform == "darwin":
        out += ["/private/var/folders"]
    h = _home()
    out += [os.path.join(h, p) for p in TOOLCHAIN_WRITE]
    return list(dict.fromkeys(out))


def build_policy(roots: list[str], protected: list[str], tmp: list[str]) -> Policy:
    return Policy(read=toolchain_roots(), write=[*roots, *tmp], deny=list(protected))


# ---------------------------------------------------------------- macOS
_sandbox_ok: bool | None = None
_sandbox_checked_at = 0.0
REPROBE_S = 60.0


def sandbox_available() -> bool:
    """macOS Seatbelt via sandbox-exec works here (it does not when the node itself already runs sandboxed). A failed
    probe is retried after a minute so one transient failure does not stick for the life of the process."""
    global _sandbox_ok, _sandbox_checked_at
    if sys.platform != "darwin":
        return False
    if _sandbox_ok is None or (not _sandbox_ok and time.monotonic() - _sandbox_checked_at > REPROBE_S):
        _sandbox_checked_at = time.monotonic()
        _sandbox_ok = False
        if os.access(SANDBOX_EXEC, os.X_OK):
            try:
                r = subprocess.run([SANDBOX_EXEC, "-p", "(version 1)(allow default)", "/usr/bin/true"], capture_output=True, timeout=10)
                _sandbox_ok = r.returncode == 0
            except (OSError, subprocess.SubprocessError):
                _sandbox_ok = False
    return _sandbox_ok


def seatbelt_argv(command_argv: list[str], policy: Policy) -> list[str]:
    """`command_argv` wrapped in sandbox-exec. Paths travel as -D params, never inside the profile text. SBPL: the last
    matching rule wins, so the broad denies come first and the allow-backs after them."""
    params: list[str] = []

    def ref(prefix: str, paths: list[str]) -> str:
        out = []
        for i, p in enumerate(paths):
            params.extend(["-D", f"{prefix}{i}={p}"])
            out.append(f'(subpath (param "{prefix}{i}"))')
        return " ".join(out)

    w, r, p = ref("W", policy.write), ref("R", policy.read), ref("P", policy.deny)
    closed = " ".join(f'(subpath "{c}")' for c in MAC_CLOSED_READ)
    rules = ["(version 1)", "(allow default)", '(deny file-write* (subpath "/"))']
    if w:
        rules.append(f"(allow file-write* {w})")
    rules.append(f"(deny file-read-data file-read-xattr {closed})")
    if w or r:
        rules.append(f"(allow file-read-data file-read-xattr {w} {r})")
    for i in range(len(policy.deny)):
        # Every operation named: an operation-specific allow-back above (file-write*, file-read-data) beats a bare
        # `file*` wildcard deny, so a protected home under a write root was readable and writable through it.
        rules.append(f'(deny file-read-data file-read-xattr file-read-metadata file-write* file* (subpath (param "P{i}")))')
        rules.append(f'(deny network-outbound (remote unix-socket (subpath (param "P{i}"))))')
    return [SANDBOX_EXEC, *params, "-p", "\n".join(rules), *command_argv]


# ---------------------------------------------------------------- Linux: Landlock, then bubblewrap
_ACCESS_EXEC, _WRITE_FILE, _READ_FILE, _READ_DIR = 1, 1 << 1, 1 << 2, 1 << 3
_REMOVE_DIR, _REMOVE_FILE, _MAKE_ALL = 1 << 4, 1 << 5, 0x1FC0   # MAKE_CHAR..MAKE_SYM (bits 6-12)
_REFER, _TRUNCATE = 1 << 13, 1 << 14
_SYS_CREATE, _SYS_ADD, _SYS_RESTRICT = 444, 445, 446


class _PathBeneath(ctypes.Structure):
    _pack_ = 1
    _layout_ = "ms"   # packed, 12 bytes (the explicit value silences the 3.14 deprecation)
    _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]


def _libc() -> Any:
    return ctypes.CDLL(None, use_errno=True)


def landlock_abi() -> int:
    """Landlock ABI version (0 when the kernel lacks it)."""
    if not sys.platform.startswith("linux"):
        return 0
    try:
        return max(0, int(_libc().syscall(_SYS_CREATE, None, 0, 1)))
    except (OSError, AttributeError, ctypes.ArgumentError):
        return 0


def landlock_ruleset(policy: Policy) -> int | None:
    """Create a ruleset fd allowing only the system dirs and toolchains (read), and the policy's write folders."""
    abi = landlock_abi()
    if abi < 1:
        return None
    libc = _libc()
    read = _ACCESS_EXEC | _READ_FILE | _READ_DIR
    write = read | _WRITE_FILE | _REMOVE_DIR | _REMOVE_FILE | _MAKE_ALL
    handled = write | (_REFER if abi >= 2 else 0) | (_TRUNCATE if abi >= 3 else 0)
    if abi >= 2:
        write |= _REFER
    if abi >= 3:
        write |= _TRUNCATE
    attr = ctypes.c_uint64(handled)
    fd = libc.syscall(_SYS_CREATE, ctypes.byref(attr), ctypes.sizeof(attr), 0)
    if fd < 0:
        return None
    dev_write = read | _WRITE_FILE | (_TRUNCATE if abi >= 3 else 0)
    rules = [(p, read) for p in [*LINUX_READ, *policy.read]] + [("/dev", dev_write)] + [(p, write) for p in policy.write]
    for path, access in rules:
        try:
            pfd = os.open(path, os.O_PATH | os.O_CLOEXEC)
        except OSError:
            continue   # not present on this machine
        try:
            if not os.path.isdir(path):
                access &= _ACCESS_EXEC | _WRITE_FILE | _READ_FILE | _TRUNCATE   # directory-only flags are invalid on files
            rule = _PathBeneath(access & handled, pfd)
            libc.syscall(_SYS_ADD, fd, 1, ctypes.byref(rule), 0)
        finally:
            os.close(pfd)
    return fd


def _landlock_restrict(fd: int) -> Callable[[], None]:
    libc = _libc()   # resolved here in the parent: dlopen and allocation are not safe between fork and exec

    def apply() -> None:   # runs in the child between fork and exec: only the two syscalls
        libc.prctl(38, 1, 0, 0, 0)   # PR_SET_NO_NEW_PRIVS
        if libc.syscall(_SYS_RESTRICT, fd, 0) != 0:
            os._exit(126)   # never run the command unconfined
    return apply


def bwrap_argv(command_argv: list[str], policy: Policy) -> list[str] | None:
    """bubblewrap with an empty root: only the system dirs (read-only), toolchains (read-only) and the write folders exist
    inside, so a folder anywhere else (/srv, /data, a node home outside /home) is simply not there."""
    exe = shutil.which("bwrap")
    if not exe:
        return None
    argv = [exe, "--tmpfs", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]
    done = {"/", "/dev", "/proc", "/tmp"}

    def bind(flag: str, p: str) -> None:
        if p in done or not os.path.exists(p):
            return
        done.add(p)
        if os.path.islink(p):   # merged-/usr hosts: /bin -> usr/bin
            argv.extend(["--symlink", os.readlink(p), p])
        else:
            argv.extend([flag, p, p])

    for p in [*LINUX_READ, *policy.read]:
        bind("--ro-bind", p)
    for p in policy.write:
        if not os.path.exists(p):
            log.info("bwrap: shared folder %s does not exist here; not in the box", p)
        bind("--bind", p)
    # The empty root itself read-only, once every mount point exists in it: a write anywhere but a bound folder or /tmp (its own
    # tmpfs, mounted above, so it stays writable) fails with EROFS instead of "succeeding" into memory that vanishes on exit.
    argv.extend(["--remount-ro", "/"])
    return [*argv, "--unshare-all", "--share-net", "--die-with-parent", "--", *command_argv]


# ---------------------------------------------------------------- Windows
# Toolchains under the profile the box may read (small trees only: a recursive ACE on ~/.cache would take minutes).
WINDOWS_TOOLCHAIN_READ = (".gitconfig", ".config/git", ".cargo", ".rustup", ".volta", ".bun", ".deno", "go", ".pyenv")


def windows_toolchain_roots(home_dir: str | None = None) -> list[str]:
    h = home_dir or _home()
    return [p for p in (os.path.join(h, t) for t in WINDOWS_TOOLCHAIN_READ) if os.path.exists(p)]


def appcontainer_available() -> bool:
    """Windows 8+ with the AppContainer profile API (userenv!CreateAppContainerProfile)."""
    if not osutil.is_windows():
        return False
    try:
        return hasattr(ctypes.WinDLL("userenv"), "CreateAppContainerProfile")   # type: ignore[attr-defined]
    except (OSError, AttributeError):
        return False


_bwrap_ok: tuple[bool, str] | None = None
_bwrap_checked_at = 0.0


def bwrap_works() -> tuple[bool, str]:
    """bubblewrap is installed AND can build its namespaces here (it cannot in many containers / hardened kernels:
    'Can't mkdir parents for /: Function not implemented', 'No permissions to create new namespace'). Finding the binary
    is not enough: a host that only has it would be picked as primary and its gateway would crash-loop. (ok, why not)."""
    global _bwrap_ok, _bwrap_checked_at
    if _bwrap_ok is not None and (_bwrap_ok[0] or time.monotonic() - _bwrap_checked_at < REPROBE_S):
        return _bwrap_ok
    _bwrap_checked_at = time.monotonic()
    argv = bwrap_argv(["true"], Policy(read=[], write=[], deny=[]))
    if not argv:
        _bwrap_ok = (False, "bubblewrap is not installed")
        return _bwrap_ok
    try:
        r = subprocess.run(argv, capture_output=True, text=True, timeout=10)
        _bwrap_ok = (r.returncode == 0, (r.stderr or "").strip()[-200:] or f"exit {r.returncode}")
    except (OSError, subprocess.SubprocessError) as exc:
        _bwrap_ok = (False, str(exc)[:200])
    return _bwrap_ok


def sandbox_kind() -> str:
    """The contract's `sandbox` fact (POST /v1/runner/facts): the box the runner's gateway would get here."""
    if osutil.is_windows():
        return "appcontainer" if appcontainer_available() else "none"
    if sys.platform == "darwin":
        return "seatbelt" if sandbox_available() else "none"
    if sys.platform.startswith("linux"):
        if landlock_abi() >= 1:
            return "landlock"
        if bwrap_works()[0]:
            return "bwrap"
    return "none"


# ---------------------------------------------------------------- wrap
def wrap(command: str, policy: Policy, shell: str | None, confinement: str = "strict") -> Wrapped:
    """The argv (and child setup) that runs `command` as confined as this host allows."""
    plain = osutil.shell_argv(command, shell)
    if confinement == "off" or osutil.is_windows():
        return Wrapped(plain, "off" if confinement == "off" else "checked")
    if sys.platform == "darwin":
        if not sandbox_available():
            raise ToolError("sandbox_unavailable", UNAVAILABLE_MSG)
        return Wrapped(seatbelt_argv(list(plain), policy), "os")   # type: ignore[arg-type]
    fd = landlock_ruleset(policy)
    if fd is not None:
        return Wrapped(plain, "os", _landlock_restrict(fd), (fd,), lambda: os.close(fd))
    argv = bwrap_argv(list(plain), policy)   # type: ignore[arg-type]
    if argv:
        return Wrapped(argv, "os")
    return Wrapped(plain, "checked")


# ---------------------------------------------------------------- friendly pre-check
_DRIVE = re.compile(r"^[A-Za-z]:[\\/]")


def _candidates(tok: str) -> list[str]:
    """The token itself and the value after each `=` (`--out=/x`, `FOO=/x`)."""
    out, rest = [tok], tok
    while "=" in rest:
        rest = rest.split("=", 1)[1]
        out.append(rest)
    return out


_NOT_A_PATH = re.compile(r"[\s^$*?{}()|,;<>!\"'`]")   # sed/awk/grep patterns and shell syntax, never a real path to refuse


def _is_pathy(c: str) -> bool:
    if not c or "://" in c or _NOT_A_PATH.search(c):
        return False
    if osutil.is_windows() and re.fullmatch(r"/[A-Za-z?]", c):   # `dir /b`, `rd /s`: cmd switches, not paths
        return False
    parts = re.split(r"[\\/]", c)
    return c.startswith(("/", "~")) or bool(_DRIVE.match(c)) or ".." in parts


def precheck(command: str, cwd: str, roots: list[str], existing_only: bool = False) -> str | None:
    """The first path-looking word in `command` that points outside the allowed folders, or None.
    `existing_only` (hosts where the OS sandbox is the real guarantee): only words naming a path that exists, so a
    quoted pattern such as `sed -n '/x/p'` is never mistaken for a file."""
    try:
        toks = shlex.split(command, posix=not osutil.is_windows())
    except ValueError:
        toks = command.split()
    allowed = [os.path.normcase(os.path.realpath(r)) for r in [*roots, *system_read_roots(), *toolchain_roots(), *scratch_roots()]]
    for tok in toks:
        for c in _candidates(tok):
            if not _is_pathy(c):
                continue
            p = os.path.expanduser(c)
            real = os.path.normcase(os.path.realpath(p if os.path.isabs(p) else os.path.join(cwd, p)))
            if not any(inside(real, a) for a in allowed):
                if existing_only and not os.path.exists(real):
                    continue
                return tok
    return None


def refuse_outside(command: str, cwd: str, roots: list[str], existing_only: bool = False) -> None:
    tok = precheck(command, cwd, roots, existing_only)
    if tok is not None:
        raise ToolError("path_outside_workspace", f"the command was not run: it uses {tok!r}, which is outside the allowed folders")


def main(argv: list[str] | None = None) -> int:
    """`python -m hermes_node.tools.confine selftest [--pack DIR] [--caps a,b]`: prove the box on this machine
    (Windows: tools/appcontainer.selftest); `kind`: print sandbox_kind()."""
    import argparse
    ap = argparse.ArgumentParser(prog="python -m hermes_node.tools.confine")
    ap.add_argument("cmd", choices=["selftest", "kind"])
    ap.add_argument("--pack", help="runtime pack root: run the probe with its python (Windows)")
    ap.add_argument("--caps", default="", help="AppContainer capabilities, comma separated (default internetClient)")
    ap.add_argument("--keep", action="store_true", help="keep the scratch folders")
    a = ap.parse_args(argv)
    kind = sandbox_kind()
    if a.cmd == "kind":
        print(kind)
        return 0 if kind != "none" else 1
    if osutil.is_windows():
        from hermes_node.tools import appcontainer_selftest
        return appcontainer_selftest.selftest(pack=a.pack, caps=a.caps, keep=a.keep)
    print(f"sandbox: {kind} (the full selftest is for Windows; macOS/Linux are covered by test_security/test_runner)")
    return 0 if kind != "none" else 1


if __name__ == "__main__":
    sys.exit(main())
