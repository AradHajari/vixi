"""Run one tool function from a package in a separate, locked-down Python process.

Layers (outermost first; docs/SKILLS-REGISTRY.md "Sandbox"):
1. the user instance itself runs under gVisor with its own volume: a tool never reaches another user or the host;
2. a kernel filter the tool's own code cannot lift (``isolation`` in every result):
   * Linux: a seccomp-bpf filter installed by the child before the tool loads (``no_new_privs``; irrevocable): no
     ``execve``/``execveat`` (no other programs), no ``ptrace``/``process_vm_*``/``bpf``/``mount``/``unshare``/``setns``/
     ``userfaultfd``/``perf_event_open``/``io_uring``, and ``socket()`` only for AF_INET/AF_INET6 and only when the
     tool declared egress;
   * macOS (dev laptops, evals): ``sandbox-exec`` with a profile that denies reads under the home folder (except the
     working folder and the Python install), all writes outside the working folder, every exec but Python itself,
     fork, and all network when no egress is declared;
3. a fresh child interpreter (``-I -B``: no user site, no PYTHON* env, no bytecode writes), a new process group, an
   empty temp working folder as cwd/HOME/TMPDIR, and an environment with no secrets (PATH, LANG, TZ only);
4. resource limits: CPU seconds, file size, open files, address space (Linux), wall-clock timeout, output cap;
5. a PEP 578 audit hook installed before the tool's code is compiled. Its state lives only in a closure built in a
   private namespace with its own copy of the builtins and captured C functions (``posix.lstat``, ``_socket``...):
   nothing in ``__main__``, ``sys.modules`` or any module the tool can import holds a reference to it, so the tool
   cannot rebind its allow-lists or monkeypatch what it calls (verifier finding F9-sandbox-escape, 2026-11-19: the
   first version kept them as ``__main__`` globals). It also refuses frame and garbage-collector introspection
   (``sys._getframe``, ``tb_frame``/``gi_frame``/``f_back``..., ``gc.get_objects``/``get_referrers``), audit and
   trace hooks, code construction from bytes, sub-interpreters, ``ctypes`` and ``_posixsubprocess`` (purged from
   ``sys.modules`` before the tool runs), process spawning, sockets to anything but resolved declared hosts (never
   loopback, private or metadata addresses), opening directories outside the working folder (no ``dir_fd`` tricks),
   ``chdir``, writes outside the working folder, and reads outside the working folder, the Python installation, CA
   certificates and time-zone data.
The static scan (skill_scan.py) refuses the usual ways around layer 5 before a tool is ever saved. Layer 5 is defence
in depth; layers 1-2 are the boundaries (tests/test_skill_sandbox_escape.py runs the hostile corpus against them).

Protocol: the parent writes ``{"args": ...}`` to stdin; the child prints one JSON line ``{"ok": true, "result": ...}``
or ``{"ok": false, "error": "..."}`` on its own copy of stdout (the tool's prints go to stderr, returned as ``log``).
"""
from __future__ import annotations

import json
import os
import shutil
import signal
import ssl
import subprocess
import sys
import sysconfig
import tempfile
import time
from pathlib import Path
from typing import Any

OUTPUT_MAX = 64 * 1024
LOG_MAX = 4000
FSIZE_MAX = 16 * 1024 * 1024
AS_MAX = 1024 * 1024 * 1024
SANDBOX_EXEC = "/usr/bin/sandbox-exec"

# --- the audit hook, compiled into a private namespace (never into __main__). ``make`` returns the hook closure; the
# only reference to it afterwards is the interpreter's own hook list, which Python code cannot read.
_HOOK_SRC = r'''
def make(cfg, _lstat, _stat, _readlink, _getcwd, _isdir, _islnk, _gai, _pton, AF_INET, AF_INET6):
    _sget = str.__getitem__
    _bget = bytes.decode
    ALL = slice(None)

    def text(v):
        """An exact str copy of a str/bytes argument (a str subclass could override split/startswith)."""
        if isinstance(v, str):
            return _sget(v, ALL)
        if isinstance(v, (bytes, bytearray)):
            return _bget(bytes(v), "utf-8", "surrogateescape")
        return None

    def resolve(path):
        """realpath() from captured C functions only (os.path is plain Python the tool could monkeypatch)."""
        p = text(path)
        if p is None:
            return None
        if not p.startswith("/"):
            p = _getcwd() + "/" + p
        todo = [c for c in p.split("/") if c and c != "."]
        todo.reverse()
        out, hops = [], 0
        while todo:
            c = todo.pop()
            if c == "..":
                if out:
                    out.pop()
                continue
            cand = "/" + "/".join(out + [c])
            try:
                st = _lstat(cand)
            except OSError:
                out.append(c)
                continue
            if _islnk(st.st_mode):
                hops += 1
                if hops > 40:
                    return None
                target = _readlink(cand)
                parts = [x for x in target.split("/") if x and x != "."]
                if target.startswith("/"):
                    out = []
                todo.extend(reversed(parts))
                continue
            out.append(c)
        return "/" + "/".join(out)

    def norm_root(r):
        x = resolve(r)
        return x if x else r

    WORK = norm_root(cfg["work"])
    READ_ROOTS = tuple(norm_root(r) for r in cfg["read_roots"]) + (WORK,)
    WORK_ONLY = (WORK,)
    EGRESS = tuple(h.lower() for h in cfg["egress"])
    HOSTS = tuple(h for h in EGRESS if not h.startswith("*."))
    BLOCK_IMPORTS = frozenset(cfg["block_imports"])
    DENY_EXACT = frozenset(cfg["deny_events"])
    DENY_PREFIX = tuple(cfg["deny_prefixes"])
    FRAME_ATTRS = frozenset(cfg["frame_attrs"])
    WRITE_FLAGS = cfg["write_flags"]
    PATH_EVENTS = frozenset(cfg["path_events"])
    resolved = set()
    busy = [False]

    class Denied(PermissionError):
        pass

    def under(path, roots):
        p = resolve(path)
        if p is None:
            return False
        for r in roots:
            if p == r or p.startswith(r.rstrip("/") + "/"):
                return True
        return False

    def is_dir(path):
        p = resolve(path)
        try:
            return p is not None and _isdir(_stat(p).st_mode)
        except OSError:
            return False

    def host_ok(host):
        h = (text(host) or "").lower().rstrip(".")
        for pat in EGRESS:
            if pat.startswith("*."):
                if h.endswith(pat[1:]) and h != pat[2:]:
                    return True
            elif h == pat:
                return True
        return False

    def v4_bad(b):
        a, c = b[0], b[1]
        return (a in (0, 10, 127) or a >= 224 or (a == 100 and 64 <= c < 128) or (a == 169 and c == 254)
                or (a == 172 and 16 <= c < 32) or (a == 192 and c == 168) or (a == 192 and c == 0 and b[2] in (0, 2))
                or (a == 198 and c in (18, 19)) or (a == 198 and c == 51 and b[2] == 100)
                or (a == 203 and c == 0 and b[2] == 113))

    def ip_bad(ip):
        s = text(ip)
        if s is None:
            return True
        try:
            return v4_bad(_pton(AF_INET, s))
        except OSError:
            pass
        try:
            b = _pton(AF_INET6, s.split("%")[0])
        except OSError:
            return True
        if b[:12] == b"\x00" * 10 + b"\xff\xff":
            return v4_bad(b[12:])
        # only global unicast 2000::/3, minus documentation 2001:db8::/32, 6to4 2002::/16 and NAT64 64:ff9b::/96
        return not (0x20 <= b[0] <= 0x3f) or b[:4] == b"\x20\x01\x0d\xb8" or b[:2] == b"\x20\x02"

    def learn(host, port):
        if busy[0]:
            return
        busy[0] = True
        try:
            for r in _gai(text(host), port if isinstance(port, int) else None):
                resolved.add(r[4][0])
        except OSError:
            pass
        finally:
            busy[0] = False

    def hook(event, args):
        if event in DENY_EXACT or event.startswith(DENY_PREFIX):
            raise Denied("sandbox: " + event + " is not allowed")
        if event == "import":
            name = text(args[0]) or ""
            if name in BLOCK_IMPORTS or name.split(".")[0] in BLOCK_IMPORTS:
                raise ImportError("sandbox: import " + name + " is not allowed")
            return
        if event == "object.__getattr__":
            if len(args) > 1 and text(args[1]) in FRAME_ATTRS:
                raise Denied("sandbox: ." + text(args[1]) + " (frame introspection) is not allowed")
            return
        if event == "open":
            path, mode, flags = args[0], args[1], args[2]
            if isinstance(path, int) or path is None:
                return
            m = text(mode) or ""
            writing = any(c in m for c in "wax+") or ((flags if isinstance(flags, int) else 0) & WRITE_FLAGS)
            if writing:
                if not under(path, WORK_ONLY):
                    raise Denied("sandbox: writing " + (text(path) or "?") + " (outside the working folder)")
                return
            if not under(path, READ_ROOTS):
                raise Denied("sandbox: reading " + (text(path) or "?") + " is not allowed")
            if is_dir(path) and not under(path, WORK_ONLY):
                raise Denied("sandbox: opening the directory " + (text(path) or "?") + " is not allowed")
            return
        if event in PATH_EVENTS:
            for a in args:
                if isinstance(a, (str, bytes)) and not under(a, WORK_ONLY):
                    raise Denied("sandbox: " + event + " on " + (text(a) or "?") + " (outside the working folder)")
            return
        if event in ("os.listdir", "os.scandir", "glob.glob", "os.listxattr", "os.getxattr"):
            p = args[0] if args else "."
            if isinstance(p, (str, bytes)) and not under(p or ".", READ_ROOTS):
                raise Denied("sandbox: listing " + (text(p) or "?") + " is not allowed")
            return
        if event == "socket.__new__":
            if not EGRESS:
                raise Denied("sandbox: this tool declared no network access")
            if len(args) > 1 and args[1] not in (AF_INET, AF_INET6, -1):
                raise Denied("sandbox: only internet sockets to declared hosts")
            return
        if event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyname_ex"):
            if busy[0]:
                return
            if not host_ok(args[0]):
                raise Denied("sandbox: " + (text(args[0]) or "?") + " is not a declared egress host")
            learn(args[0], args[1] if event == "socket.getaddrinfo" and len(args) > 1 else None)
            return
        if event in ("socket.gethostbyaddr", "socket.getnameinfo"):
            raise Denied("sandbox: reverse lookups are not allowed")
        if event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
            addr = args[1] if len(args) > 1 else None
            if not EGRESS:
                raise Denied("sandbox: this tool declared no network access")
            if not isinstance(addr, tuple) or not addr:
                raise Denied("sandbox: only internet sockets to declared hosts")
            ip = text(addr[0])
            if ip is None or ip_bad(ip):
                raise Denied("sandbox: connecting to " + (ip or "?") + " (not a resolved declared host)")
            if ip not in resolved:
                for h in HOSTS:   # round-robin DNS: the library's own lookup may have returned other addresses
                    learn(h, None)
            if ip not in resolved:
                raise Denied("sandbox: connecting to " + ip + " (not a resolved declared host)")
            return
        if event == "socket.bind":
            raise Denied("sandbox: tools cannot listen on sockets")

    return hook
'''

# --- the child's entry. ``__main__`` keeps no hook state; everything is local to _vixi_main and deleted before the
# tool's code runs (frames are unreachable once the hook is in).
_CHILD = r'''
def _vixi_seccomp(egress):
    """Linux: an irrevocable seccomp-bpf filter (EPERM) for exec, debugging and namespace syscalls, and for every
    socket() except AF_INET/AF_INET6 when egress is declared. Returns a short status string."""
    import sys, struct, platform
    if not sys.platform.startswith("linux"):
        return "none"
    arch = platform.machine().lower()
    if arch in ("x86_64", "amd64"):
        AUDIT, NR = 0xC000003E, {"execve": 59, "execveat": 322, "ptrace": 101, "process_vm_readv": 310,
              "process_vm_writev": 311, "bpf": 321, "unshare": 272, "setns": 308, "mount": 165, "userfaultfd": 323,
              "perf_event_open": 298, "io_uring_setup": 425, "kexec_load": 246, "init_module": 175,
              "finit_module": 313, "pivot_root": 155, "chroot": 161}
        SOCKET, X32 = 41, True
    elif arch in ("aarch64", "arm64"):
        AUDIT, NR = 0xC00000B7, {"execve": 221, "execveat": 281, "ptrace": 117, "process_vm_readv": 270,
              "process_vm_writev": 271, "bpf": 280, "unshare": 97, "setns": 268, "mount": 40, "userfaultfd": 282,
              "perf_event_open": 241, "io_uring_setup": 425, "kexec_load": 104, "init_module": 105,
              "finit_module": 273, "pivot_root": 41, "chroot": 51}
        SOCKET, X32 = 198, False
    else:
        return "unsupported-arch"
    EPERM = 0x00050000 | 1
    ALLOW = 0x7FFF0000
    def st(code, jt, jf, k):
        return struct.pack("HBBI", code, jt, jf, k)
    LD, JEQ, JGE, RET = 0x20, 0x15, 0x35, 0x06
    prog = [st(LD, 0, 0, 4), st(JEQ, 1, 0, AUDIT), st(RET, 0, 0, EPERM), st(LD, 0, 0, 0)]
    if X32:
        prog += [st(JGE, 0, 1, 0x40000000), st(RET, 0, 0, EPERM)]
    for nr in NR.values():
        prog += [st(JEQ, 0, 1, nr), st(RET, 0, 0, EPERM)]
    prog += [st(JEQ, 1, 0, SOCKET), st(RET, 0, 0, ALLOW), st(LD, 0, 0, 16)]
    if egress:
        prog += [st(JEQ, 2, 0, 2), st(JEQ, 1, 0, 10), st(RET, 0, 0, EPERM), st(RET, 0, 0, ALLOW)]
    else:
        prog += [st(RET, 0, 0, EPERM)]
    try:
        import ctypes
        libc = ctypes.CDLL(None, use_errno=True)
        buf = ctypes.create_string_buffer(b"".join(prog))
        class FProg(ctypes.Structure):
            _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.c_void_p)]
        fp = FProg(len(prog), ctypes.addressof(buf))
        if libc.prctl(38, 1, 0, 0, 0) != 0:          # PR_SET_NO_NEW_PRIVS
            return "seccomp-failed:no_new_privs:" + str(ctypes.get_errno())
        if libc.prctl(22, 2, ctypes.byref(fp), 0, 0) != 0:   # PR_SET_SECCOMP, SECCOMP_MODE_FILTER
            return "seccomp-failed:" + str(ctypes.get_errno())
        return "seccomp"
    except Exception as exc:  # noqa: BLE001
        return "seccomp-failed:" + type(exc).__name__


def _vixi_apply_limits(limits):
    if not limits:
        return
    try:
        import resource
    except ImportError:
        return
    for name, val in limits.items():
        lim = getattr(resource, name, None)
        if lim is None or not isinstance(val, int):
            continue
        try:
            cur_soft, cur_hard = resource.getrlimit(lim)
            hard = val if cur_hard == resource.RLIM_INFINITY else min(val, cur_hard)
            soft = min(val, hard) if hard != resource.RLIM_INFINITY else val
            resource.setrlimit(lim, (soft, hard))
        except (ValueError, OSError):
            pass


def _vixi_main():
    import sys, os, json, io, builtins, posix, _stat, _socket
    cfg = json.loads(sys.argv[1])
    del sys.argv[1:]
    _vixi_apply_limits(cfg.get("limits"))
    out = sys.stdout
    kernel = cfg.get("kernel") or _vixi_seccomp(cfg["egress"])
    if (
        sys.platform.startswith("linux")
        and cfg.get("require_seccomp", True)
        and kernel != "seccomp"
        and not cfg.get("allow_no_seccomp")
    ):
        out.write(json.dumps({
            "ok": False,
            "error": "sandbox: kernel seccomp enforcement failed (" + str(kernel) + ")",
            "isolation": kernel,
        }) + "\n")
        out.flush()
        sys.exit(1)
    if cfg["egress"]:
        import ssl  # noqa: F401 - loaded before the hook so certificate paths resolve once
    src = open(cfg["file"], encoding="utf-8").read()
    payload = json.loads(sys.stdin.read() or "{}")
    priv = {"__builtins__": dict(builtins.__dict__), "__name__": "vixi_sandbox_hook"}
    exec(compile(cfg["hook_src"], "<vixi-sandbox-hook>", "exec"), priv)
    hook = priv["make"](cfg, posix.lstat, posix.stat, posix.readlink, posix.getcwd, _stat.S_ISDIR, _stat.S_ISLNK,
                        _socket.getaddrinfo, _socket.inet_pton, _socket.AF_INET, _socket.AF_INET6)
    for name in list(sys.modules):
        if name.split(".")[0] in cfg["block_imports"]:
            del sys.modules[name]
    sys.stdout = sys.stderr
    sys.stdin = io.StringIO("")
    os.chdir(cfg["work"])
    function, src_name = cfg["function"], "tool.py"
    del priv, cfg, posix, _stat, _socket, builtins
    sys.addaudithook(hook)
    del hook
    try:
        code = compile(src, src_name, "exec")
        ns = {"__name__": "vixi_tool", "__file__": src_name}
        del src
        exec(code, ns)
        fn = ns.get(function)
        if not callable(fn):
            raise RuntimeError("the tool defines no function " + function + "()")
        result = fn(payload.get("args") or {})
        text = json.dumps({"ok": True, "result": result, "isolation": kernel}, ensure_ascii=False, default=str)
    except BaseException as exc:  # noqa: BLE001
        text = json.dumps({"ok": False, "error": (type(exc).__name__ + ": " + str(exc))[:1000], "isolation": kernel})
    out.write(text + "\n")
    out.flush()


_vixi_main()
'''

# Modules the tool may never load (and that are purged from sys.modules before it runs).
BLOCK_IMPORTS = ("ctypes", "_ctypes", "cffi", "pty", "_posixsubprocess", "_interpreters", "_xxsubinterpreters",
                 "_interpqueues", "_interpchannels", "_xxinterpchannels", "_testcapi", "_testinternalcapi",
                 "_testlimitedcapi", "_testmultiphase", "_testsinglephase", "_xxtestfuzz", "_testbuffer",
                 "_testimportmultiple", "_lsprof", "_tracemalloc", "_remote_debugging", "readline", "_posixshmem")
DENY_EVENTS = ("os.system", "os.chdir", "os.fchdir", "builtins.input",
               "sys.addaudithook", "sys.settrace", "sys.setprofile",
               "sys._getframe", "sys._current_frames", "sys._current_exceptions", "sys.remote_exec",
               "cpython.remote_debugger_script", "cpython._PySys_ClearAuditHooks", "sys.setrecursionlimit",
               "socket.sethostname", "os.setuid", "os.setgid", "os.chroot", "resource.setrlimit", "resource.prlimit",
               "os.kill", "os.killpg", "signal.pthread_kill", "os.startfile", "os.forkpty", "os.fork", "os.mkfifo",
               "os.mknod", "os.setxattr", "os.removexattr", "mmap.__new__")
DENY_PREFIXES = ("subprocess.", "_posixsubprocess.", "os.exec", "os.spawn", "os.posix_spawn", "pty.", "ctypes.",
                 "winreg.", "webbrowser.", "gc.", "sys.monitoring", "_interpreters", "interpreters.",
                 "_xxsubinterpreters", "cpython.remote")
FRAME_ATTRS = ("tb_frame", "gi_frame", "cr_frame", "ag_frame", "f_back", "f_globals", "f_locals", "f_builtins",
               "f_code", "f_trace")
PATH_EVENTS = ("os.remove", "os.rmdir", "os.rename", "os.replace", "shutil.rmtree", "os.chmod", "os.chown",
               "os.mkdir", "os.symlink", "os.link", "os.truncate", "os.utime", "shutil.copyfile", "shutil.move",
               "shutil.copytree", "shutil.chown", "os.chflags", "os.lchflags", "os.lchmod", "os.lchown")


def _read_roots(extra: list[str]) -> list[str]:
    roots = {sys.prefix, sys.base_prefix, sys.exec_prefix, sysconfig.get_paths().get("stdlib", ""),
             sysconfig.get_paths().get("platstdlib", ""), sysconfig.get_paths().get("purelib", ""),
             "/usr/share/zoneinfo", "/usr/lib/python3", "/etc/ssl", "/etc/pki", "/etc/ca-certificates",
             "/etc/localtime", "/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/gai.conf",
             "/etc/services", "/etc/protocols", "/etc/host.conf", "/dev/null", "/dev/urandom",
             "/private/var/db/timezone", "/var/db/timezone", "/usr/lib/ssl"}
    try:
        vp = ssl.get_default_verify_paths()
        for p in (vp.cafile, vp.capath, vp.openssl_cafile, vp.openssl_capath):
            if p:
                roots.add(str(Path(p).parent) if p.endswith(".pem") else p)
    except Exception:  # noqa: BLE001
        pass
    roots.update(extra)
    return sorted(r for r in roots if r)


def _limits_cfg(cpu_s: int) -> dict[str, int]:
    """Resource limits applied inside the freshly exec'd child (safe in multi-threaded processes)."""
    lims = {"RLIMIT_CPU": cpu_s + 1, "RLIMIT_FSIZE": FSIZE_MAX, "RLIMIT_NOFILE": 64}
    if sys.platform.startswith("linux"):
        lims["RLIMIT_AS"] = AS_MAX
    return lims


def _sb_quote(p: str) -> str:
    return '"' + p.replace("\\", "\\\\").replace('"', '\\"') + '"'


FRAMEWORK_APP = ("Resources", "Python.app", "Contents", "MacOS", "Python")


def _darwin_interpreter(exe: str) -> tuple[str, str]:
    """``(binary to exec, install root)`` for the kernel layer on macOS.

    A framework build (Homebrew, python.org) ships ``<fw>/Versions/X.Y/bin/pythonX.Y`` as a small launcher that
    posix_spawns ``<fw>/Versions/X.Y/Resources/Python.app/Contents/MacOS/Python`` (Mac/Tools/pythonw.c). Under a profile
    that allows exec of exactly one binary that second exec is denied, so every sandboxed run died ("no result (exit
    1)"). We exec the real interpreter directly instead: no re-exec happens and the profile still allows exactly one
    binary. Only that fixed, root-relative location is accepted, it must be a regular executable file (after realpath)
    inside the same framework version folder; anything else falls back to the launcher path unchanged.
    """
    real = os.path.realpath(exe)
    root = str(Path(real).parents[1])
    if Path(real).parent.name == "bin" and ".framework/Versions/" in real:
        app = os.path.realpath(os.path.join(root, *FRAMEWORK_APP))
        if app.startswith(root.rstrip("/") + "/") and os.path.isfile(app) and os.access(app, os.X_OK):
            return app, root
    return real, root


def _darwin_profile(python_real: str, work: str, read_roots: list[str], egress: list[str],
                    install_root: str | None = None) -> str:
    """sandbox-exec profile: later rules win, so the allows after each deny re-open only what the tool needs."""
    home = os.path.realpath(os.path.expanduser("~"))
    root = install_root or str(Path(python_real).parents[1])
    allow_read = sorted({os.path.realpath(r) for r in read_roots + [work]} | {root})
    rules = ["(version 1)", "(allow default)",
             f"(deny file-read* (subpath {_sb_quote(home)}) (subpath \"/Users\") (subpath \"/Volumes\") (subpath \"/private/etc/ssh\"))",
             "(allow file-read* " + " ".join(f"(subpath {_sb_quote(r)})" for r in allow_read) + ")",
             "(deny file-write*)",
             f"(allow file-write* (subpath {_sb_quote(work)}) (literal \"/dev/null\") (literal \"/dev/dtracehelper\"))",
             "(deny process-exec*)", f"(allow process-exec (literal {_sb_quote(python_real)}))",
             "(deny process-fork)"]
    if not egress:
        rules.append("(deny network*)")
    else:
        rules.append("(deny network* (local unix) (remote unix))")
    return "".join(rules)


def kernel_layer() -> str:
    """Which kernel filter this host can apply (``seccomp`` on Linux, ``sandbox-exec`` on macOS), for reports."""
    if os.environ.get("HERMES_SKILL_SANDBOX_KERNEL", "1") == "0":   # tests: the audit hook alone
        return "none"
    if sys.platform == "darwin":
        return "sandbox-exec" if os.path.exists(SANDBOX_EXEC) else "none"
    return "seccomp" if sys.platform.startswith("linux") else "none"


def run(tool_file: Path, function: str, args: Any, egress: list[str] | None = None, timeout_s: int = 30,
        read_dirs: list[str] | None = None, python: str | None = None) -> dict[str, Any]:
    """Run ``function(args)`` from ``tool_file`` in a sandboxed child. Returns ``{ok, result | error, log, wall_s,
    isolation}`` where ``isolation`` names the kernel filter that was in force (``seccomp``, ``sandbox-exec``)."""
    work = os.path.realpath(tempfile.mkdtemp(prefix="vixi-tool-"))
    tool_copy = Path(work) / ".tool.py"
    shutil.copyfile(tool_file, tool_copy)
    egress = list(egress or [])
    roots = _read_roots(list(read_dirs or []))
    allow_no_seccomp = os.environ.get("HERMES_SANDBOX_ALLOW_NO_SECCOMP", "") == "1"
    cfg = {"work": work, "file": str(tool_copy), "function": function, "egress": egress, "read_roots": roots,
           "hook_src": _HOOK_SRC, "block_imports": list(BLOCK_IMPORTS), "deny_events": list(DENY_EVENTS),
           "deny_prefixes": list(DENY_PREFIXES), "frame_attrs": list(FRAME_ATTRS), "path_events": list(PATH_EVENTS),
           "write_flags": os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC,
           "limits": _limits_cfg(timeout_s),
           "require_seccomp": True,
           "allow_no_seccomp": allow_no_seccomp}
    env = {"PATH": "/usr/bin:/bin", "HOME": work, "TMPDIR": work, "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8",
           "TZ": os.environ.get("TZ", "UTC")}
    exe = python or sys.executable
    argv = [exe, "-I", "-B", "-c", _CHILD]
    layer = kernel_layer()
    if layer == "none":
        cfg["kernel"] = "none"
        cfg["require_seccomp"] = False
    elif layer == "sandbox-exec":
        exe, install_root = _darwin_interpreter(exe)
        cfg["kernel"] = "sandbox-exec"
        cfg["require_seccomp"] = False
        argv = [SANDBOX_EXEC, "-p", _darwin_profile(exe, work, roots, egress, install_root), exe, "-I", "-B", "-c",
                _CHILD]
    argv.append(json.dumps(cfg))
    t0 = time.time()
    try:
        proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=work,
                                env=env, start_new_session=True)
        try:
            out, err = proc.communicate(json.dumps({"args": args}, default=str).encode(), timeout=timeout_s)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                proc.kill()
            proc.communicate()
            return {"ok": False, "error": f"timed out after {timeout_s} s", "log": "", "wall_s": round(time.time() - t0, 2)}
        log = err.decode("utf-8", "replace")[-LOG_MAX:]
        lines = out[:OUTPUT_MAX].decode("utf-8", "replace").strip().splitlines()
        if len(out) > OUTPUT_MAX:
            return {"ok": False, "error": f"result larger than {OUTPUT_MAX // 1024} KB", "log": log,
                    "wall_s": round(time.time() - t0, 2)}
        try:
            res = json.loads(lines[-1]) if lines else {"ok": False, "error": f"no result (exit {proc.returncode})"}
        except ValueError:
            res = {"ok": False, "error": "unreadable result"}
        if proc.returncode and proc.returncode < 0:
            res = {"ok": False, "error": f"killed by signal {-proc.returncode} (resource limit?)"}
        res["log"] = log
        res["wall_s"] = round(time.time() - t0, 2)
        return res
    finally:
        shutil.rmtree(work, ignore_errors=True)
