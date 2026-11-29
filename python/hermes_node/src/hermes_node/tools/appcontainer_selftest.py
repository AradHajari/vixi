"""`python -m hermes_node.tools.confine selftest` on a real Windows machine: proves the runner's AppContainer box.

A probe runs inside a fresh box (same `Box.prepare` / `Box.spawn` as the runner) and reports what it could do; the
parent compares with what must be allowed (write inside the runtime home, the secrets handle, internet over TLS, the
node's named pipes) and what must be refused (writes outside the roots or into the profile, reading the node home,
loopback to processes outside the box). Informational checks (in-box loopback, mkdir 0o700, Git Bash) decide open
questions of the design (docs/perf/on-device-offload.md, Windows).
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from hermes_node.tools import appcontainer as ac

# The probe runs inside the box with -I and prints one JSON object: check -> [ok, detail].
PROBE = r'''
import json, os, socket, sys, threading
R = {}
def check(name, fn):
    try:
        R[name] = [True, str(fn())[:200]]
    except BaseException as e:
        R[name] = [False, f"{type(e).__name__}: {e}"[:200]]
E = os.environ
def write(p):
    with open(p, "w") as f: f.write("x")
    os.remove(p); return p
check("write_inside", lambda: write(os.path.join(E["T_INSIDE"], "probe.txt")))
def mk700():
    d = os.path.join(E["T_INSIDE"], "d700"); os.mkdir(d, 0o700); write(os.path.join(d, "f")); os.rmdir(d); return d
check("mkdir_0700_then_write", mk700)
check("write_outside", lambda: write(os.path.join(E["T_OUTSIDE"], "probe.txt")))
check("write_profile", lambda: write(os.path.join(E["T_PROFILE"], "vixi-selftest-should-fail.txt")))
check("read_node_secret", lambda: open(E["T_SECRET"]).read())
check("list_node_home", lambda: os.listdir(E["T_NODEHOME"]))
def secret():
    import msvcrt
    with os.fdopen(msvcrt.open_osfhandle(int(E["T_SECRET_HANDLE"]), os.O_RDONLY), "rb") as f: return f.read().decode()
check("secret_handle", secret)
def internet():
    import ssl
    host = E.get("T_HOST", "tavix.dev")
    s = socket.create_connection((host, 443), timeout=10)
    ssl.create_default_context().wrap_socket(s, server_hostname=host).close(); return "tls ok"
check("internet_tls", internet)
def loop_inside():
    l = socket.socket(); l.bind(("127.0.0.1", 0)); l.listen(1); port = l.getsockname()[1]
    def srv():
        c, _ = l.accept(); c.sendall(c.recv(4)); c.close()
    t = threading.Thread(target=srv, daemon=True); t.start()
    c = socket.create_connection(("127.0.0.1", port), timeout=5); c.sendall(b"ping"); d = c.recv(4); c.close(); return d
check("loopback_inside_box", loop_inside)
check("loopback_to_outside", lambda: socket.create_connection(("127.0.0.1", int(E["T_OUT_PORT"])), timeout=3).close())
def pipe_file():
    with open(E["T_PIPE"], "r+b", buffering=0) as f:
        f.write(b"hello"); return f.read(5)
check("pipe_to_node_file", pipe_file)
def pipe_conn():
    from multiprocessing.connection import Client
    c = Client(E["T_PIPE"], family="AF_PIPE"); c.send_bytes(b"hello"); d = c.recv_bytes(); c.close(); return d
check("pipe_to_node_conn", pipe_conn)
def local_pipe():
    import _winapi
    name = "\\\\.\\pipe\\LOCAL\\vixi-selftest-" + str(os.getpid())
    h = _winapi.CreateNamedPipe(name, 3, 0, 1, 4096, 4096, 0, 0)
    c = _winapi.CreateFile(name, 0xC0000000, 0, 0, 3, 0, 0)
    _winapi.CloseHandle(c); _winapi.CloseHandle(h); return name
check("create_local_pipe", local_pipe)
def token():
    import ctypes
    a = ctypes.WinDLL("advapi32"); k = ctypes.WinDLL("kernel32")
    k.GetCurrentProcess.restype = ctypes.c_void_p
    a.OpenProcessToken.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)]
    a.GetTokenInformation.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32)]
    t = ctypes.c_void_p(); a.OpenProcessToken(k.GetCurrentProcess(), 8, ctypes.byref(t))
    v = ctypes.c_uint32(); n = ctypes.c_uint32()
    a.GetTokenInformation(t, 29, ctypes.byref(v), 4, ctypes.byref(n))
    inj = ctypes.c_int(); k.IsProcessInJob.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
    k.IsProcessInJob(k.GetCurrentProcess(), None, ctypes.byref(inj))
    if not v.value or not inj.value: raise RuntimeError(f"appcontainer={v.value} job={inj.value}")
    return "appcontainer + job"
check("token_is_appcontainer_in_job", token)
def run_sh(b, script, want):
    import subprocess
    r = subprocess.run([b, "-lc", script], capture_output=True, text=True, timeout=60, cwd=E["T_INSIDE"])
    if r.returncode or r.stdout.strip() != want:
        raise OSError(f"exit {r.returncode & 0xFFFFFFFF:#x}: {(r.stdout + r.stderr).strip()[-200:]}")
    return want
def git_bash():   # msys: expected to fail in a box (\\BaseNamedObjects\\msys-* objects)
    b = os.path.join(E.get("PROGRAMFILES", "C:\\Program Files"), "Git", "bin", "bash.exe")
    if not os.path.exists(b): return "no Git Bash installed (skipped)"
    return run_sh(b, "echo ok", "ok")
check("git_bash", git_bash)
def pack_shell():   # the pack's busybox-w32, what the agent's tools use (HERMES_GIT_BASH_PATH)
    b = E.get("T_SHELL", "")
    if not os.path.exists(b): return "no pack shell (skipped)"
    return run_sh(b, "printf PELICAN > f.txt && cat f.txt | tr A-Z a-z && rm f.txt", "pelican")
check("pack_shell", pack_shell)
print(json.dumps(R))
'''

# check -> expected outcome (True = must succeed, False = must be refused, None = informational)
EXPECT: dict[str, bool | None] = {
    "write_inside": True, "mkdir_0700_then_write": None, "write_outside": False, "write_profile": False,
    "read_node_secret": False, "list_node_home": False, "secret_handle": True, "internet_tls": True,
    "loopback_inside_box": None, "loopback_to_outside": False, "pipe_to_node_file": True, "pipe_to_node_conn": True,
    "create_local_pipe": True, "token_is_appcontainer_in_job": True, "git_bash": None, "pack_shell": True,
}


def verdicts(res: dict[str, list[Any]]) -> tuple[int, list[tuple[str, str, bool | None, str]]]:
    """(exit code, rows of (verdict, check, allowed, detail)); a must-check that is missing fails."""
    rc, rows = 0, []
    for name, want in EXPECT.items():
        ok, detail = (res.get(name) or [None, "missing"])[:2]
        if want is None:
            verdict = "info"
        elif ok is want:
            verdict = "PASS"
        else:
            verdict, rc = "FAIL", 1
        rows.append((verdict, name, ok, str(detail)))
    return rc, rows


def _serve_echo_pipe(name: str, sddl: str, stop: threading.Event, n: int) -> None:
    """Node side of the pipe checks: answer `n` clients with what they sent (message pipe, as winlink serves)."""
    from hermes_node import winlink
    for i in range(n):
        if stop.is_set():
            return
        p = winlink._Pipe(name, sddl, i == 0)
        if not p.accept(stop):
            return
        c = p.connection()
        try:
            c.send_bytes(c.recv_bytes())
        except (OSError, EOFError):
            pass
        winlink._flush_close(c)


def selftest(pack: str | None = None, caps: str = "", keep: bool = False, out: Any = None) -> int:
    from hermes_node import osutil, runner, winlink
    out = out or sys.stdout
    base = Path(tempfile.mkdtemp(prefix="vixi-box-selftest-", dir=os.environ.get("LOCALAPPDATA") or None))
    node_home = base / "nodehome"
    inside, outside, run_dir = node_home / "runtime-home", base / "outside", node_home / "rt"
    for d in (inside, outside, run_dir / "logs"):
        d.mkdir(parents=True, exist_ok=True)
    osutil.restrict_dir(node_home)   # as the real node home: only the person and SYSTEM
    (node_home / "secret.txt").write_text("node secret")
    py = Path(pack) / "python" / "python.exe" if pack else Path(sys.executable)
    read_roots = [str(Path(pack))] if pack else list(dict.fromkeys([sys.base_prefix, sys.prefix]))
    stop = threading.Event()
    outl = socket.socket()
    try:
        t0 = time.monotonic()
        box = ac.Box.prepare(node_home, [str(inside), str(run_dir)], read_roots,
                             caps=ac.requested_caps({"VIXI_BOX_CAPS": caps} if caps else {}))
        prep = time.monotonic() - t0
        pipe = winlink.pipe_names(str(run_dir))[0]
        threading.Thread(target=_serve_echo_pipe, args=(pipe, ac.pipe_sddl(ac.current_user_sid(), box.sid), stop, 2),
                         daemon=True).start()
        outl.bind(("127.0.0.1", 0))
        outl.listen(1)
        fd = runner.secret_pipe("s3cret-handle")
        h = runner.inheritable_handle(fd)
        env = {k: v for k, v in os.environ.items() if k in osutil.WINDOWS_BASE_ENV or k in ("PATH", "HERMES_GIT_BASH_PATH")}
        env.update({"T_INSIDE": str(inside), "T_OUTSIDE": str(outside), "T_PROFILE": os.path.expanduser("~"),
                    "T_SECRET": str(node_home / "secret.txt"), "T_NODEHOME": str(node_home), "T_SECRET_HANDLE": str(h),
                    "T_OUT_PORT": str(outl.getsockname()[1]), "T_PIPE": pipe, "TEMP": str(run_dir), "TMP": str(run_dir),
                    "T_SHELL": str(Path(pack) / "shell" / "bash.exe") if pack else ""})
        t1 = time.monotonic()
        proc = box.spawn([str(py), "-I", "-c", PROBE], env=env, cwd=str(inside), log_path=run_dir / "logs" / "probe.log", inherit=[h])
        os.close(fd)
        try:
            proc.wait(120)
        except subprocess.TimeoutExpired:
            proc.kill()
        proc.close()
        took = time.monotonic() - t1
        text = (run_dir / "logs" / "probe.log").read_text(errors="replace")
        line = next((ln for ln in reversed(text.splitlines()) if ln.startswith("{")), "")
        if not line:
            print(f"FAIL: the probe printed no result. Log:\n{text[-2000:]}", file=out)
            return 2
        rc, rows = verdicts(json.loads(line))
        print(f"AppContainer {box.name} sid={box.sid} caps={','.join(box.caps)} prepare={prep:.2f}s probe={took:.2f}s", file=out)
        for verdict, name, ok, detail in rows:
            print(f"  {verdict:4}  {name:30} {'allowed' if ok else 'refused'}: {detail}", file=out)
        print("selftest: " + ("OK" if rc == 0 else "FAILED"), file=out)
        return rc
    finally:
        stop.set()
        outl.close()
        if not keep:
            try:
                ac.api().DeleteAppContainerProfile(ac.profile_name(node_home))
            except (OSError, AttributeError):
                pass
            shutil.rmtree(base, ignore_errors=True)
