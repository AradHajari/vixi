"""A tiny HTTP/1.1 JSON server on a Unix socket (``/run/hermes-cloud/agent.sock``).

Used by the Hermes plugin (request_credential, vault_get, hold_awake, payments) and by
``hermes-cloud-agent flush`` so the instance token never enters the Hermes gateway process.

Callers are identified with ``SO_PEERCRED`` (kernel-reported pid/uid). The model's terminal and code tools run as
the same unix user as the gateway, so the uid alone can't tell them apart: a ``hermes`` caller is trusted only when
it IS the supervised gateway process (a direct child of ``s6-supervise gateway-default``). Terminal commands are
the gateway's children or deeper and a process can't choose its parent, so they are ``untrusted``."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import socket
import struct
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Awaitable, Callable

log = logging.getLogger("hermes_cloud.localapi")

Handler = Callable[..., Awaitable[tuple[int, object]]]


@dataclass(frozen=True)
class Peer:
    pid: int | None = None
    uid: int | None = None
    kind: str = "unknown"  # root | self | gateway | untrusted | unknown

    @property
    def trusted(self) -> bool:
        return self.kind in ("root", "self", "gateway")


def _ppid(pid: int, proc: Path) -> int | None:
    try:
        for line in (proc / str(pid) / "status").read_text(encoding="utf-8", errors="replace").splitlines():
            if line.startswith("PPid:"):
                return int(line.split()[1])
    except (OSError, ValueError, IndexError):
        return None
    return None


def _cmdline(pid: int, proc: Path) -> list[str]:
    try:
        raw = (proc / str(pid) / "cmdline").read_bytes()
    except OSError:
        return []
    return [a.decode("utf-8", "replace") for a in raw.split(b"\0") if a]


def is_gateway_process(pid: int, *, proc: Path = Path("/proc"), slot: str | None = None) -> bool:
    # The gateway is the s6 service `gateway` (slim image) or the slot `gateway-default` (previous image).
    slots = {slot} if slot else {os.environ.get("HERMES_CLOUD_GATEWAY_SLOT", "gateway-default"), "gateway"}
    ppid = _ppid(pid, proc)
    if not ppid or ppid <= 1:
        return False
    argv = _cmdline(ppid, proc)
    return len(argv) >= 2 and os.path.basename(argv[0]) == "s6-supervise" and argv[1].rstrip("/") in slots


def _mac_ppid(pid: int) -> int | None:
    """macOS: the parent of ``pid`` (libproc PROC_PIDTBSDINFO; proc_bsdinfo.pbi_ppid is its 5th uint32)."""
    try:
        import ctypes
        lib = ctypes.CDLL("/usr/lib/libproc.dylib")
        buf = ctypes.create_string_buffer(136)
        if lib.proc_pidinfo(ctypes.c_int(pid), 3, ctypes.c_uint64(0), buf, 136) < 20:
            return None
        return struct.unpack_from("5I", buf.raw)[4]
    except (OSError, AttributeError, struct.error):
        return None


# bubblewrap with --unshare-all (hermes_node confine.bwrap_argv) puts the gateway under two bwrap processes: the outer
# one the node started and the pid-namespace init it forks. A box never adds more.
BWRAP_HOPS = 2


def _exe_name(pid: int, proc: Path) -> str:
    """Basename of the program ``pid`` runs: ``/proc/<pid>/exe``, else ``comm`` (a setuid bwrap's exe is unreadable)."""
    try:
        return os.path.basename(os.readlink(proc / str(pid) / "exe")).removesuffix(" (deleted)")
    except OSError:
        pass
    try:
        return (proc / str(pid) / "comm").read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""


def _starttime(pid: int, proc: Path) -> int | None:
    """Clock ticks since boot when ``pid`` started (``/proc/<pid>/stat`` field 22)."""
    try:
        stat = (proc / str(pid) / "stat").read_text(encoding="utf-8", errors="replace")
        return int(stat[stat.rindex(")") + 2:].split()[19])
    except (OSError, ValueError, IndexError):
        return None


def _first_child(pid: int, parent: int, proc: Path) -> bool:
    """``pid`` is the earliest-started live child of ``parent``. bubblewrap's pid-namespace init is the reaper of its
    namespace: a command the model's terminal double-forks is re-parented to it and would otherwise look exactly like
    the gateway (bwrap -> bwrap -> node). Every such orphan descends from the gateway, so it started after it."""
    mine = _starttime(pid, proc)
    if mine is None:
        return False
    try:
        entries = [e.name for e in proc.iterdir() if e.name.isdigit()]
    except OSError:
        return False
    for name in entries:
        other = int(name)
        if other == pid or _ppid(other, proc) != parent:
            continue
        t = _starttime(other, proc)
        if t is None or (t, other) < (mine, pid):
            return False
    return True


def _linux_desktop_gateway(pid: int, proc: Path, parent: int) -> bool:
    """The node starts the gateway either directly under Landlock (its parent is the node, like ours) or inside
    bubblewrap (its parent is a bwrap process whose parent is the node, through at most ``BWRAP_HOPS`` bwraps). The
    model's terminal is the gateway's child: its chain meets the gateway (not bwrap) before the node, so it never matches.
    Under bwrap the gateway must also be the box init's first child (an orphan re-parented to the init is not)."""
    direct = pp = _ppid(pid, proc)
    for _ in range(BWRAP_HOPS + 1):
        if pp is None or pp <= 1:
            return False
        if pp == parent:
            return direct == parent or _first_child(pid, direct, proc)
        if _exe_name(pp, proc) != "bwrap":
            return False
        pp = _ppid(pp, proc)
    return False


def _nspid(pid: int, proc: Path) -> list[int]:
    """``NSpid`` of ``pid``: its pid in each pid namespace, outermost first."""
    try:
        for line in (proc / str(pid) / "status").read_text(encoding="utf-8", errors="replace").splitlines():
            if line.startswith("NSpid:"):
                return [int(x) for x in line.split()[1:]]
    except (OSError, ValueError):
        pass
    return []


def desktop_gateway_pid(pid: int, *, proc: Path = Path("/proc")) -> int | None:
    """The host pid of this computer's gateway that reported ``pid`` about itself, or None. Inside the bubblewrap box
    (its own pid namespace, fresh /proc) the gateway's ``os.getpid()`` is its namespace pid, not one we can signal."""
    if is_desktop_gateway(pid, proc=proc):
        return pid
    if not sys.platform.startswith("linux") or not os.environ.get("HERMES_RUNNER_GEN"):
        return None
    try:
        entries = [e.name for e in proc.iterdir() if e.name.isdigit()]
    except OSError:
        return None
    for name in entries:
        ns = _nspid(int(name), proc)
        if len(ns) > 1 and ns[-1] == pid and is_desktop_gateway(int(name), proc=proc):
            return int(name)
    return None


def is_desktop_gateway(pid: int, *, proc: Path = Path("/proc")) -> bool:
    """On a computer (desktop runtime pack, HERMES_RUNNER_GEN set) the node starts the gateway and this sidecar side by
    side: the gateway is the peer with the same parent (on Linux, possibly through its bubblewrap box). The model's
    terminal runs under the gateway, so never matches."""
    if not os.environ.get("HERMES_RUNNER_GEN"):
        return False
    parent = os.getppid()
    if parent <= 1:
        return False
    if sys.platform == "darwin":
        pp = _mac_ppid(pid)
        return pp is not None and pp > 1 and pp == parent
    if sys.platform.startswith("linux"):
        return _linux_desktop_gateway(pid, proc, parent)
    return False


def classify_peer(pid: int | None, uid: int | None, *, proc: Path = Path("/proc")) -> Peer:
    if uid is None:
        return Peer(pid, uid, "unknown")
    if uid == 0:
        return Peer(pid, uid, "root")
    if pid == os.getpid():
        return Peer(pid, uid, "self")
    if pid and (is_gateway_process(pid, proc=proc) or is_desktop_gateway(pid, proc=proc)):
        return Peer(pid, uid, "gateway")
    return Peer(pid, uid, "untrusted")


def peer_credentials(sock: socket.socket | None) -> tuple[int | None, int | None]:
    if sock is not None and sys.platform == "darwin":
        # LOCAL_PEERPID (SOL_LOCAL=0, 2) for the pid; getpeereid's uid via LOCAL_PEERCRED (1): struct xucred {u_int version; uid_t uid; ...}.
        try:
            pid = struct.unpack("i", sock.getsockopt(0, 2, 4))[0]
            uid = struct.unpack_from("Ii", sock.getsockopt(0, 1, 76))[1]
            return pid, uid
        except OSError:
            return None, None
    if sock is None or not hasattr(socket, "SO_PEERCRED"):
        return None, None
    try:
        pid, uid, _gid = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i")))
        return pid, uid
    except OSError:
        return None, None

REASONS = {200: "OK", 201: "Created", 202: "Accepted", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden",
           404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 413: "Payload Too Large",
           500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable"}


DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024  # 10 MiB cap across local API routes (override via max_body_bytes)
UPLOAD_MAX_BODY_BYTES = 25 * 1024 * 1024   # higher ceiling for file/upload paths when configured
_UPLOAD_PREFIXES = ("/files", "/upload", "/edu/sources")


class LocalAPI:
    def __init__(self, path: Path, handler: Handler, mode: int = 0o600,
                 classify: Callable[[int | None, int | None], Peer] | None = None,
                 max_body_bytes: int | None = None) -> None:
        self.path = path
        self.handler = handler
        self.mode = mode
        self.classify = classify or classify_peer
        if max_body_bytes is None:
            env_cap = os.environ.get("HERMES_CLOUD_LOCAL_MAX_BODY", "").strip()
            try:
                max_body_bytes = int(env_cap) if env_cap else DEFAULT_MAX_BODY_BYTES
            except ValueError:
                max_body_bytes = DEFAULT_MAX_BODY_BYTES
        self.max_body_bytes = max(1024, int(max_body_bytes))
        self._server: asyncio.AbstractServer | None = None
        self._writers: set[asyncio.StreamWriter] = set()
        # Windows desktop runner (no AF_UNIX in CPython there): 127.0.0.1:<port>, every connection opened by the node's
        # pipe link (hermes_node.winlink) with "VIXI-PEER <token> <kind>"; the token is on the secrets fd, never in a file.
        self.tcp = os.environ.get("HERMES_CLOUD_LOCAL_TCP", "")
        self.token = ""

    def _body_limit(self, target: str) -> int:
        if target.startswith(_UPLOAD_PREFIXES):
            return max(self.max_body_bytes, UPLOAD_MAX_BODY_BYTES)
        return self.max_body_bytes

    async def start(self) -> None:
        if self.tcp:
            self.token = os.environ.get("HERMES_CLOUD_LOCAL_TOKEN", "")
            if len(self.token) < 16:
                raise RuntimeError("HERMES_CLOUD_LOCAL_TCP needs HERMES_CLOUD_LOCAL_TOKEN")
            host, _, port = self.tcp.rpartition(":")
            if host not in ("127.0.0.1", "localhost"):
                raise RuntimeError("the local API listens on loopback only")
            self._server = await asyncio.start_server(self._serve, host, int(port))
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            self.path.unlink()
        except FileNotFoundError:
            pass
        # Bind under a restrictive umask so the Unix socket never exists briefly with looser permissions (no TOCTOU).
        old_umask = os.umask(0o777 ^ (self.mode & 0o777))
        try:
            self._server = await asyncio.start_unix_server(self._serve, path=str(self.path))
        finally:
            os.umask(old_umask)
        os.chmod(self.path, self.mode)

    async def stop(self) -> None:
        for w in list(self._writers):
            try:
                w.close()
            except Exception:  # noqa: BLE001
                pass
        if self._server:
            self._server.close()
            await self._server.wait_closed()
        if self.tcp:
            return
        try:
            self.path.unlink()
        except FileNotFoundError:
            pass

    async def _tcp_peer(self, reader: asyncio.StreamReader) -> Peer | None:
        """The node's preamble: right token -> the kind the node saw on the pipe (gateway / untrusted / self)."""
        import hmac  # noqa: PLC0415
        line = (await asyncio.wait_for(reader.readuntil(b"\r\n"), timeout=10)).decode("latin-1").strip().split(" ")
        if len(line) != 3 or line[0] != "VIXI-PEER" or not hmac.compare_digest(line[1].encode(), self.token.encode()):
            return None
        kind = line[2] if line[2] in ("gateway", "self", "untrusted") else "untrusted"
        return Peer(None, None, kind)

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._writers.add(writer)
        try:
            if self.tcp:
                tp = await self._tcp_peer(reader)
                if tp is None:
                    return
                peer = tp
            else:
                peer = self.classify(*peer_credentials(writer.get_extra_info("socket")))
            while True:
                try:
                    head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=60)
                except (asyncio.IncompleteReadError, asyncio.TimeoutError, ConnectionError):
                    return
                lines = head.decode("latin-1").split("\r\n")
                method, target, version = lines[0].split(" ", 2)
                headers = {}
                for line in lines[1:]:
                    if ":" in line:
                        k, v = line.split(":", 1)
                        headers[k.strip().lower()] = v.strip()
                n = int(headers.get("content-length", "0") or 0)
                if n < 0:
                    await self._respond(writer, 400, {"error": {"code": "invalid", "message": "invalid content-length"}}, close=True)
                    return
                limit = self._body_limit(target)
                if n > limit:
                    await self._respond(writer, 413, {"error": {"code": "payload_too_large", "message": "body too large"}}, close=True)
                    return
                body = await reader.readexactly(n) if n else b""
                conn_hdr = headers.get("connection", "").lower()
                # Opt-in HTTP/1.1 keep-alive on Unix sockets when the client explicitly asks for it
                # (keeps one-shot callers that read until EOF fast and non-blocking).
                keep_alive = (not self.tcp) and ("keep-alive" in conn_hdr) and ("close" not in conn_hdr)
                try:
                    status, payload = await self.handler(method.upper(), target, body, peer=peer)
                except Exception as exc:  # noqa: BLE001
                    log.exception("localapi: handler failed")
                    status, payload = 500, {"error": {"code": "internal", "message": str(exc)[:300]}}
                await self._respond(writer, status, payload, close=not keep_alive)
                if not keep_alive:
                    return
        except (asyncio.IncompleteReadError, asyncio.TimeoutError, ValueError, ConnectionError):
            pass
        finally:
            self._writers.discard(writer)
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:  # noqa: BLE001
                pass

    @staticmethod
    async def _respond(writer: asyncio.StreamWriter, status: int, payload: object, *, close: bool = True) -> None:
        data = json.dumps(payload).encode()
        conn = "close" if close else "keep-alive"
        writer.write(
            f"HTTP/1.1 {status} {REASONS.get(status, 'Status')}\r\nContent-Type: application/json\r\n"
            f"Content-Length: {len(data)}\r\nConnection: {conn}\r\n\r\n".encode() + data
        )
        await writer.drain()
