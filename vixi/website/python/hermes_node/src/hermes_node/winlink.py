"""Windows: the boxed gateway's lines to the outside, over named pipes (an AppContainer has no loopback to other processes).

Two links, both served by this node (unboxed) on pipes whose DACL names the person, SYSTEM and the box's SID, with a
Low label so the low-integrity box may write:

* forward `\\\\.\\pipe\\vixi-<h>-cloud`: the gateway's hermes-cloud plugin (client.py) opens it like a file, one HTTP
  request per connection. The node splices it to the sidecar's local API on 127.0.0.1 and first sends
  `VIXI-PEER <token> <kind>`: the token (only the node and the sidecar know it) proves the line came through the node,
  and `kind` is `gateway` when the pipe client is the gateway process (or the interpreter its venv launcher started),
  `untrusted` for anything else in the box (the model's terminal), like peer credentials on the Unix socket.
* reverse `\\\\.\\pipe\\vixi-<h>-gw`: the sidecar and the node reach the gateway's API server on a 127.0.0.1 port this
  node listens on; the box's launcher keeps a few pipe connections dialled out (it cannot accept from outside), and
  each TCP connection takes one: the node sends `O`, the launcher connects to the API server inside the box and both
  sides copy bytes. The API server still checks its bearer key, as on macOS/Linux.

Messages: the pipes are message-type; `multiprocessing.connection.PipeConnection` (overlapped I/O, so one thread can
read while another writes) frames them on both sides. Threads, not asyncio: this is a few connections per turn.
"""

from __future__ import annotations

import ctypes
import logging
import os
import queue
import socket
import threading
from ctypes import byref, c_uint32, c_void_p
from typing import Any, Callable

log = logging.getLogger("hermes_node.winlink")

PIPE_ACCESS_DUPLEX = 0x3
FILE_FLAG_OVERLAPPED = 0x40000000
FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000
PIPE_TYPE_MESSAGE = 0x4
PIPE_READMODE_MESSAGE = 0x2
PIPE_REJECT_REMOTE_CLIENTS = 0x8
PIPE_UNLIMITED_INSTANCES = 255
BUF = 64 * 1024
OPEN = b"O"
IDLE_WAIT_S = 15.0


def pipe_names(run_dir: str) -> tuple[str, str]:
    import hashlib
    h = hashlib.sha256(os.path.normcase(os.path.abspath(run_dir)).encode()).hexdigest()[:12]
    return rf"\\.\pipe\vixi-{h}-cloud", rf"\\.\pipe\vixi-{h}-gw"


def pipe_mode() -> int:
    return PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_REJECT_REMOTE_CLIENTS


def preamble(token: str, kind: str) -> bytes:
    return f"VIXI-PEER {token} {kind}\r\n".encode()


def parent_pid(pid: int) -> int | None:
    """The parent of `pid` (Toolhelp snapshot)."""
    class PE(ctypes.Structure):
        _fields_ = [("dwSize", c_uint32), ("cntUsage", c_uint32), ("th32ProcessID", c_uint32), ("th32DefaultHeapID", ctypes.c_size_t),
                    ("th32ModuleID", c_uint32), ("cntThreads", c_uint32), ("th32ParentProcessID", c_uint32),
                    ("pcPriClassBase", ctypes.c_long), ("dwFlags", c_uint32), ("szExeFile", ctypes.c_wchar * 260)]
    k = ctypes.WinDLL("kernel32", use_last_error=True)   # type: ignore[attr-defined]
    k.CreateToolhelp32Snapshot.restype = c_void_p
    k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [c_void_p, ctypes.POINTER(PE)]
    k.CloseHandle.argtypes = [c_void_p]
    snap = k.CreateToolhelp32Snapshot(0x2, 0)   # TH32CS_SNAPPROCESS
    if not snap or snap == c_void_p(-1).value:
        return None
    try:
        e = PE()
        e.dwSize = ctypes.sizeof(PE)
        ok = k.Process32FirstW(snap, byref(e))
        while ok:
            if e.th32ProcessID == pid:
                return int(e.th32ParentProcessID)
            ok = k.Process32NextW(snap, byref(e))
    finally:
        k.CloseHandle(snap)
    return None


def peer_kind(client_pid: int | None, gateway_pid: int | None, ppid: Callable[[int], int | None] = parent_pid) -> str:
    """`gateway` for the gateway process itself or the interpreter its venv launcher (Scripts\\python.exe) started; the
    model's terminal runs under that interpreter, one level deeper, so it never matches."""
    if not client_pid or not gateway_pid:
        return "untrusted"
    if client_pid == gateway_pid or ppid(client_pid) == gateway_pid:
        return "gateway"
    return "untrusted"


class _Pipe:
    """One server instance of a named pipe with an explicit security descriptor."""

    def __init__(self, name: str, sddl: str, first: bool) -> None:
        from hermes_node.tools import appcontainer as ac
        k = ctypes.WinDLL("kernel32", use_last_error=True)   # type: ignore[attr-defined]
        k.CreateNamedPipeW.restype = c_void_p
        k.CreateNamedPipeW.argtypes = [ctypes.c_wchar_p, c_uint32, c_uint32, c_uint32, c_uint32, c_uint32, c_uint32, c_void_p]
        sa, sd = ac.security_attributes(sddl)
        try:
            h = k.CreateNamedPipeW(name, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (FILE_FLAG_FIRST_PIPE_INSTANCE if first else 0),
                                   pipe_mode(), PIPE_UNLIMITED_INSTANCES, BUF, BUF, 0, byref(sa))
        finally:
            ac.api().LocalFree(sd)
        if not h or h == c_void_p(-1).value:
            raise OSError(ctypes.get_last_error(), f"CreateNamedPipe {name}")   # type: ignore[attr-defined]
        self.handle = int(h)

    def accept(self, stop: threading.Event) -> bool:
        import _winapi   # noqa: PLC0415 - Windows only
        ov = _winapi.ConnectNamedPipe(self.handle, overlapped=True)
        try:
            while not stop.is_set():
                if _winapi.WaitForSingleObject(ov.event, 500) == 0:
                    break
            else:
                ov.cancel()
                return False
        finally:
            _, err = ov.GetOverlappedResult(True)
        return err == 0

    def client_pid(self) -> int | None:
        k = ctypes.WinDLL("kernel32", use_last_error=True)   # type: ignore[attr-defined]
        pid = c_uint32()
        k.GetNamedPipeClientProcessId.argtypes = [c_void_p, ctypes.POINTER(c_uint32)]
        return int(pid.value) if k.GetNamedPipeClientProcessId(c_void_p(self.handle), byref(pid)) else None

    def connection(self) -> Any:
        from multiprocessing.connection import PipeConnection   # type: ignore[attr-defined]
        return PipeConnection(self.handle)


def _flush_close(conn: Any) -> None:
    """Close a pipe end without dropping what the other side has not read yet."""
    try:
        h = conn.fileno()
        k = ctypes.WinDLL("kernel32", use_last_error=True)   # type: ignore[attr-defined]
        k.FlushFileBuffers.argtypes = [c_void_p]
        k.FlushFileBuffers(c_void_p(h))
    except (OSError, ValueError):
        pass
    try:
        conn.close()
    except OSError:
        pass


def splice(conn: Any, sock: socket.socket) -> None:
    """Copy both ways until either side ends; then close both."""
    done = threading.Event()

    def up() -> None:   # socket -> pipe
        try:
            while True:
                data = sock.recv(BUF)
                if not data:
                    break
                conn.send_bytes(data)
        except (OSError, EOFError, ValueError):
            pass
        finally:
            done.set()
            _flush_close(conn)   # tells the other side (and unblocks our reader below)

    t = threading.Thread(target=up, daemon=True)
    t.start()
    try:
        while not done.is_set():
            try:
                data = conn.recv_bytes()
            except (OSError, EOFError, ValueError):
                break
            if data:
                sock.sendall(data)
    except OSError:
        pass
    finally:
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        t.join(timeout=5)
        _flush_close(conn)
        sock.close()


class WinLink:
    """Both links for one run. `start()` returns (forward pipe name, reverse pipe name, the TCP port the sidecar and the
    node use to reach the gateway's API server)."""

    def __init__(self, run_dir: str, *, user_sid: str, box_sid: str, sidecar_addr: tuple[str, int], token: str,
                 gateway_pid: Callable[[], int | None]) -> None:
        from hermes_node.tools import appcontainer as ac
        self.forward_name, self.reverse_name = pipe_names(run_dir)
        self.sddl = ac.pipe_sddl(user_sid, box_sid)
        self.sidecar_addr = sidecar_addr
        self.token = token
        self.gateway_pid = gateway_pid
        self.stop = threading.Event()
        self.idle: queue.Queue[Any] = queue.Queue()
        self._listener: socket.socket | None = None
        self.port = 0

    def start(self) -> tuple[str, str, int]:
        self._listener = socket.socket()
        self._listener.bind(("127.0.0.1", 0))
        self._listener.listen(16)
        self.port = self._listener.getsockname()[1]
        for target in (self._serve_forward, self._serve_reverse_pipes, self._serve_reverse_tcp):
            threading.Thread(target=target, daemon=True, name=f"winlink-{target.__name__}").start()
        log.info("winlink: %s, %s, api port %d", self.forward_name, self.reverse_name, self.port)
        return self.forward_name, self.reverse_name, self.port

    def close(self) -> None:
        self.stop.set()
        if self._listener:
            try:
                self._listener.close()
            except OSError:
                pass
        while not self.idle.empty():
            _flush_close(self.idle.get_nowait())

    # ---- forward: box -> sidecar
    def _serve_forward(self) -> None:
        first = True
        while not self.stop.is_set():
            try:
                p = _Pipe(self.forward_name, self.sddl, first)
                first = False
                if not p.accept(self.stop):
                    _flush_close(p.connection())
                    return
            except OSError as exc:
                log.warning("winlink: forward pipe: %s", exc)
                self.stop.wait(1)
                continue
            kind = peer_kind(p.client_pid(), self.gateway_pid())
            threading.Thread(target=self._forward_one, args=(p.connection(), kind), daemon=True).start()

    def _forward_one(self, conn: Any, kind: str) -> None:
        try:
            sock = socket.create_connection(self.sidecar_addr, timeout=10)
            sock.settimeout(None)
        except OSError as exc:
            log.info("winlink: sidecar unreachable: %s", exc)
            _flush_close(conn)
            return
        sock.sendall(preamble(self.token, kind))
        splice(conn, sock)

    # ---- reverse: sidecar/node -> gateway API server in the box
    def _serve_reverse_pipes(self) -> None:
        first = True
        while not self.stop.is_set():
            try:
                p = _Pipe(self.reverse_name, self.sddl, first)
                first = False
                if not p.accept(self.stop):
                    _flush_close(p.connection())
                    return
            except OSError as exc:
                log.warning("winlink: reverse pipe: %s", exc)
                self.stop.wait(1)
                continue
            if peer_kind(p.client_pid(), self.gateway_pid()) != "gateway":
                _flush_close(p.connection())   # only the gateway's launcher may offer the API server
                continue
            self.idle.put(p.connection())

    def _serve_reverse_tcp(self) -> None:
        assert self._listener is not None
        while not self.stop.is_set():
            try:
                sock, _ = self._listener.accept()
            except OSError:
                return
            threading.Thread(target=self._reverse_one, args=(sock,), daemon=True).start()

    def _reverse_one(self, sock: socket.socket) -> None:
        while True:
            try:
                conn = self.idle.get(timeout=IDLE_WAIT_S)
            except queue.Empty:
                sock.close()   # the gateway is not up (yet): like a refused connection
                return
            try:
                conn.send_bytes(OPEN)
            except (OSError, EOFError):
                _flush_close(conn)   # a stale line from a gateway that exited: take the next one
                continue
            splice(conn, sock)
            return
