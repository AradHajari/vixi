"""hermes-files as a shared HTTP service: one container per host, and user workspaces talk to it
through ``hermes_cloud.hermes_plugin.files_client``.

``GET /healthz`` → ``{"ok": true, "version"}``. ``POST /v1/run`` takes an uncompressed tar with ``argv.json`` (the
CLI argv, inputs as ``in/<name>``, outputs as ``out/<name>`` or a directory ``out/<name>/``) plus the ``in/*`` files;
it runs ``python -m hermes_files <argv>`` in a fresh scratch directory and answers with a tar of ``result.json`` (the
CLI's single JSON object, scratch paths turned back into ``in/``/``out/`` tokens) and every file under ``out/``.

One service serves every instance on the worker, so a job must never see another job's files: the argv is checked
against an allow-list (``_plan``: known subcommands and flags, every path an ``in/``/``out/`` token of this request), the
job runs jailed to its own private (0700, random name) scratch directory with its own TMPDIR, and wall clock, disk,
reply size and concurrency are capped.

Since the 2026-11 security pass (docs/runbooks/files-sidecar.md) the service also:
- authenticates callers: ``Authorization: Bearer v1.<tenant>.<hex>`` where hex = HMAC-SHA256(root, "files:<tenant>") and
  root is one of the per-environment roots in ``HERMES_FILES_ROOTS_FILE`` (control mints the token per instance, see
  services/control orchestrator ``filesToken``). ``HERMES_FILES_AUTH``: ``required`` (no/invalid token → 401),
  ``optional`` (a missing token is served, an invalid one is refused) or ``off``; default ``required`` when roots exist.
- caps one tenant at ``HERMES_FILES_TENANT_SLOTS`` concurrent jobs, so a tenant cannot hold every slot.
- runs each job as its own throwaway uid when the server runs as root (it does in the gVisor container): concurrent
  jobs cannot read each other's 0700 scratch even if a document exploits a tool, and every process the job left
  behind is killed before its outputs are read.
"""
from __future__ import annotations

import hashlib
import hmac
import io
import json
import logging
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import __version__

log = logging.getLogger("hermes_files.server")
COMMAND = [os.environ.get("HERMES_FILES_PYTHON") or sys.executable, "-m", "hermes_files"]
DEFAULT_TIMEOUT = 300.0
MAX_TIMEOUT = float(os.environ.get("HERMES_FILES_MAX_TIMEOUT", "1800"))  # wall clock per job, whatever argv asks for
MAX_BODY = 600 * 1024 * 1024
MAX_MEMBERS = 100_000  # files + directories in one request
MAX_OUT = MAX_BODY  # bytes under out/ sent back (the client refuses a larger reply anyway)
MAX_OUT_FILES = 60_000
MAX_SCRATCH = int(os.environ.get("HERMES_FILES_MAX_SCRATCH", str(3 * 1024 * 1024 * 1024)))  # one job's disk use
MAX_STDOUT = 256 * 1024 * 1024
SOCKET_TIMEOUT = 120.0  # per read/write on the connection: a stalled upload cannot hold a thread for ever
UPLOAD_TIMEOUT = 600.0  # the whole body: a trickled upload holds a job slot, so it must not take for ever
CONCURRENCY = int(os.environ.get("HERMES_FILES_CONCURRENCY", "4"))
SLOTS = threading.BoundedSemaphore(CONCURRENCY)
TENANT_SLOTS = int(os.environ.get("HERMES_FILES_TENANT_SLOTS", str(max(1, CONCURRENCY // 2))))
_TENANT_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
_HEX_RE = re.compile(r"[0-9a-f]{64}")
_busy: dict[str, int] = {}
_busy_cv = threading.Condition()
TENANT_WAIT = float(os.environ.get("HERMES_FILES_TENANT_WAIT", "120"))
# Per-job uids (only when running as root): one uid per slot, handed out while the slot is held.
JOB_UID_BASE = 20001
_free_uids: list[int] = list(range(JOB_UID_BASE, JOB_UID_BASE + CONCURRENCY))
_uid_lock = threading.Lock()
AUTH = {"mode": "off", "roots": []}  # set by load_auth()
# A value that is not a path: no separators, nothing that could name a file outside the job.
_SCALAR_RE = re.compile(r"[A-Za-z0-9_.,:+@ -]{0,200}")


class BadRequest(Exception):
    pass


def load_auth() -> None:
    """Read the token roots (a root-only file in production; the env var is for tests) and the auth mode. The env copy
    is removed so job processes never inherit it."""
    roots: list[str] = []
    path = os.environ.get("HERMES_FILES_ROOTS_FILE")
    if path and os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            roots += [ln.strip() for ln in fh if ln.strip() and not ln.lstrip().startswith("#")]
    roots += [r.strip() for r in os.environ.pop("HERMES_FILES_ROOTS", "").split(",") if r.strip()]
    mode = os.environ.get("HERMES_FILES_AUTH") or ("required" if roots else "off")
    if mode not in ("off", "optional", "required"):
        raise SystemExit(f"HERMES_FILES_AUTH={mode!r}: expected off, optional or required")
    if mode != "off" and not roots:
        raise SystemExit(f"HERMES_FILES_AUTH={mode} but no token roots (HERMES_FILES_ROOTS_FILE)")
    AUTH["mode"], AUTH["roots"] = mode, [r.encode() for r in roots]


def token_for(root: str, tenant: str) -> str:
    """The token control mints for ``tenant`` (an instance id). Kept here so tests and scripts share one definition."""
    return f"v1.{tenant}.{hmac.new(root.encode(), f'files:{tenant}'.encode(), hashlib.sha256).hexdigest()}"


def authenticate(header: str | None) -> tuple[str | None, str | None]:
    """→ (tenant or None, error message or None)."""
    mode = AUTH["mode"]
    if mode == "off":
        return None, None
    if not header:
        return None, ("missing files token" if mode == "required" else None)
    scheme, _, tok = header.partition(" ")
    parts = tok.strip().split(".")
    if (scheme.lower() != "bearer" or len(parts) != 3 or parts[0] != "v1" or not _TENANT_RE.fullmatch(parts[1])
            or not _HEX_RE.fullmatch(parts[2])):  # compare_digest raises on non-ASCII str
        return None, "malformed files token"
    msg = f"files:{parts[1]}".encode()
    for root in AUTH["roots"]:
        if hmac.compare_digest(hmac.new(root, msg, hashlib.sha256).hexdigest(), parts[2]):
            return parts[1], None
    return None, "invalid files token"


def _take_tenant(key: str, wait: float = 0.0) -> bool:
    """A tenant over its share waits (up to ``wait`` s) for one of its own jobs to finish instead of failing: the
    agent often fires several file jobs at once (create spreadsheet + document + deck, upload thumb + inspect)."""
    deadline = time.monotonic() + wait
    with _busy_cv:
        while _busy.get(key, 0) >= TENANT_SLOTS:
            left = deadline - time.monotonic()
            if left <= 0:
                return False
            _busy_cv.wait(left)
        _busy[key] = _busy.get(key, 0) + 1
        return True


def _give_tenant(key: str) -> None:
    with _busy_cv:
        n = _busy.get(key, 1) - 1
        if n > 0:
            _busy[key] = n
        else:
            _busy.pop(key, None)
        _busy_cv.notify_all()


def _job_uids() -> bool:
    return os.geteuid() == 0 and os.environ.get("HERMES_FILES_JOB_UIDS", "1") != "0"


def _chown_tree(path: str, uid: int) -> None:
    """Hand the job its subdirectories. The scratch itself stays root's (group = the job, 0710): owning it in the
    sticky /tmp would let the job rename it or out/ away and leave a symlink for the root server to read through."""
    os.chown(path, 0, uid)
    os.chmod(path, 0o710)
    for entry in os.scandir(path):
        if not entry.is_dir(follow_symlinks=False):
            continue  # argv.json stays the server's
        for root, dirs, files in os.walk(entry.path):
            for n in dirs + files:
                os.lchown(os.path.join(root, n), uid, uid)
        os.lchown(entry.path, uid, uid)
        os.chmod(entry.path, 0o700)


def _sweep(uid: int, dirs: tuple[str, ...] = (tempfile.gettempdir(), "/dev/shm")) -> None:
    """Delete what the job left in the shared world-writable dirs: it would outlive the scratch-disk cap and be visible
    to the next job that gets the same uid."""
    for d in dirs:
        try:
            entries = list(os.scandir(d))
        except OSError:
            continue
        for e in entries:
            try:
                if e.stat(follow_symlinks=False).st_uid != uid:
                    continue
                if e.is_dir(follow_symlinks=False):
                    shutil.rmtree(e.path, ignore_errors=True)
                else:
                    os.unlink(e.path)
            except OSError:
                pass


def _reap(uid: int) -> None:
    """Kill every process running as the job's uid (daemons that escaped the process group included): kill(-1) from
    a process with that uid reaches exactly those. Twice, in case one forked during the first sweep."""
    for _ in range(2):
        subprocess.run([sys.executable, "-I", "-S", "-c", "import os, signal; os.kill(-1, signal.SIGKILL)"],
                       user=uid, group=uid, extra_groups=[], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=10, check=False)


def _check_member(m: tarfile.TarInfo) -> None:
    name = m.name
    if m.type not in (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE) or getattr(m, "sparse", None) is not None:
        raise BadRequest(f"{name}: only regular files and directories are accepted")
    if name.startswith("/") or os.path.isabs(name) or ".." in name.split("/") or "\\" in name or "\0" in name:
        raise BadRequest(f"{name}: unsafe path")
    if name != "argv.json" and not name.startswith("in/"):
        raise BadRequest(f"{name}: members must be argv.json or in/*")


def _scratch_path(token: str, kind: str, scratch: str) -> str:
    """``in/<n>/<name>`` / ``out/<n>/<name>[/]`` → the absolute path inside this job's scratch. Anything else (an
    absolute path, ``..``, a path of the wrong direction, a path that resolves outside through a symlink) is refused."""
    parts = token.split("/")
    if parts and parts[-1] == "":
        parts.pop()  # a directory token ends in /
    if len(parts) < 2 or parts[0] != kind or any(p in ("", ".", "..") or "\\" in p or "\0" in p for p in parts):
        raise BadRequest(f"{token}: not a file of this request (expected {kind}/...)")
    path = os.path.join(scratch, *parts)
    root = os.path.realpath(os.path.join(scratch, kind))
    if not os.path.realpath(path).startswith(root + os.sep):
        raise BadRequest(f"{token}: unsafe path")
    return path


def _plan(argv: object, scratch: str) -> tuple[list[str], float]:
    """Allow-list check of the CLI argv → (argv with scratch paths, wall-clock timeout).

    The CLI's own parser decides what is known (subcommands, flags, value types). Every argument that names a file
    (cli.PATH_ARGS) must be an ``in/`` or ``out/`` token of this request, and every other value must be a plain scalar,
    so nothing in the argv can point outside the job's scratch directory."""
    from .cli import PATH_ARGS, build_parser
    from .util import ToolError

    if not isinstance(argv, list) or not all(isinstance(a, str) for a in argv):
        raise BadRequest("argv.json must be a list of strings")
    if any(a.startswith("-") and "=" in a for a in argv):
        raise BadRequest("flags must be given as separate arguments (--flag value)")
    try:
        ns = build_parser().parse_args(argv)
    except ToolError as exc:
        raise BadRequest(f"bad arguments: {exc.message}") from None
    except SystemExit:  # -h/--help
        raise BadRequest("bad arguments") from None
    if not ns.cmd or (ns.cmd == "archive" and not ns.action):
        raise BadRequest("missing subcommand")
    paths: dict[str, str] = {}
    for dest, kind in PATH_ARGS.items():
        v = getattr(ns, dest, None)
        for token in v if isinstance(v, list) else [v]:
            if token is not None:
                paths[token] = _scratch_path(token, kind, scratch)
    out: list[str] = []
    for a in argv:
        if a in paths:
            p = paths[a]
            if a.startswith("out/"):
                os.makedirs(p if a.endswith("/") else os.path.dirname(p), exist_ok=True)
            out.append(p)
        elif _SCALAR_RE.fullmatch(a) and a not in (".", ".."):
            out.append(a)
        else:
            raise BadRequest(f"{a[:80]}: not allowed here")
    t = ns.timeout
    return out, t if 0 < t <= MAX_TIMEOUT else MAX_TIMEOUT


def _extract(body: str, scratch: str) -> tuple[list[str], float]:
    members = 0
    with tarfile.open(body, "r:") as tar:
        for m in tar:
            _check_member(m)
            members += 1
            if members > MAX_MEMBERS:
                raise BadRequest(f"more than {MAX_MEMBERS} files in one request")
            dest = os.path.join(scratch, m.name)
            if m.isdir():
                os.makedirs(dest, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with tar.extractfile(m) as src, open(dest, "wb") as dst:  # type: ignore[union-attr]
                shutil.copyfileobj(src, dst)
    try:
        with open(os.path.join(scratch, "argv.json"), encoding="utf-8") as fh:
            argv = json.load(fh)
    except (OSError, ValueError) as exc:
        raise BadRequest(f"argv.json missing or invalid: {exc}") from None
    return _plan(argv, scratch)


def _tree_bytes(path: str) -> int:
    n = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                n += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return n


def _kill(p: subprocess.Popen) -> None:
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except OSError:
        p.kill()
    p.wait()


def _run_cli(argv: list[str], scratch: str, timeout: float = DEFAULT_TIMEOUT, uid: int | None = None) -> dict:
    tmp = os.path.join(scratch, "tmp")
    os.makedirs(tmp, exist_ok=True)
    home = os.environ.get("HOME", "/tmp")
    if uid is not None:  # a job uid cannot write the shared HOME (and must not share caches with other tenants)
        home = os.path.join(scratch, "home")
        os.makedirs(home, exist_ok=True)
        _chown_tree(scratch, uid)
    # The job is jailed to its scratch directory (cli.enforce_jail and the document readers check it again) and its
    # tools write their temporary files there, not in the shared /tmp.
    env = {k: v for k, v in os.environ.items() if not k.startswith("HERMES_FILES_ROOTS")}
    env.update({"HERMES_FILES_TMP": tmp, "TMPDIR": tmp, "HERMES_FILES_JAIL": scratch, "HOME": home})
    as_job = {"user": uid, "group": uid, "extra_groups": []} if uid is not None else {}
    so, se = os.path.join(scratch, ".stdout"), os.path.join(scratch, ".stderr")
    with open(so, "wb") as fo, open(se, "wb") as fe:
        p = subprocess.Popen(COMMAND + argv, cwd=scratch, env=env, stdin=subprocess.DEVNULL, stdout=fo, stderr=fe,
                             start_new_session=True, **as_job)
        deadline = time.monotonic() + timeout
        while True:
            try:
                p.wait(timeout=max(0.05, min(5.0, deadline - time.monotonic())))
                break
            except subprocess.TimeoutExpired:
                if time.monotonic() >= deadline:
                    _kill(p)
                    return {"ok": False, "error": {"code": "timeout", "message": f"Timed out after {int(timeout)} s."}}
                if _tree_bytes(scratch) > MAX_SCRATCH:
                    _kill(p)
                    return {"ok": False, "error": {"code": "too_large", "message": "The job needs too much disk space."}}

    def tail(path: str, n: int) -> str:
        with open(path, "rb") as fh:
            fh.seek(max(0, os.path.getsize(path) - n))
            return fh.read().decode("utf-8", "replace")

    out = tail(so, MAX_STDOUT) if os.path.getsize(so) <= MAX_STDOUT else ""
    for line in reversed(out.strip().splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                res = json.loads(line)
            except ValueError:
                break
            if isinstance(res, dict):
                return res
    msg = (tail(se, 4000) or out[-4000:]).strip()[-800:] or f"exit {p.returncode}"
    return {"ok": False, "error": {"code": "failed", "message": msg}}


def _reply_tar(result: dict, scratch: str) -> bytes:
    outs: list[str] = []
    total = 0
    for root, _dirs, files in os.walk(os.path.join(scratch, "out")):  # never follows directory symlinks
        for f in files:
            path = os.path.join(root, f)
            if os.path.isfile(path) and not os.path.islink(path):
                outs.append(path)
                total += os.path.getsize(path)
    if total > MAX_OUT or len(outs) > MAX_OUT_FILES:
        result = {"ok": False, "error": {"code": "too_large", "message":
                                         f"The result is too large to return ({total} bytes in {len(outs)} files)."}}
        outs = []
    text = json.dumps(result, ensure_ascii=False, default=str).replace(scratch + "/", "")
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:") as tar:
        data = text.encode("utf-8")
        ti = tarfile.TarInfo("result.json")
        ti.size, ti.mtime = len(data), int(time.time())
        tar.addfile(ti, io.BytesIO(data))
        for path in outs:
            tar.add(path, arcname=os.path.relpath(path, scratch), recursive=False)
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    server_version = f"hermes-files/{__version__}"
    timeout = SOCKET_TIMEOUT

    def log_message(self, fmt: str, *args) -> None:  # one line per call via logging, not stderr spam
        log.info("%s " + fmt, self.address_string(), *args)

    def _send(self, status: int, body: bytes, ctype: str = "application/json") -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _error(self, status: int, code: str, message: str) -> None:
        self._send(status, json.dumps({"ok": False, "error": {"code": code, "message": message}}).encode())

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/healthz":
            return self._error(404, "not_found", self.path)
        self._send(200, json.dumps({"ok": True, "version": __version__}).encode())

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/v1/run":
            return self._error(404, "not_found", self.path)
        tenant, why = authenticate(self.headers.get("Authorization"))
        if why:
            log.warning("refused %s: %s", self.client_address[0], why)
            return self._error(401, "unauthorized", why)
        try:
            length = int(self.headers.get("Content-Length") or "")
        except ValueError:
            return self._error(411, "bad_request", "Content-Length required")
        if length < 0 or length > MAX_BODY:
            return self._error(413, "too_large", f"request body over {MAX_BODY} bytes")
        key = tenant or f"anon:{self.client_address[0]}"
        if not _take_tenant(key, TENANT_WAIT):
            log.warning("busy tenant=%s (%d jobs)", key, TENANT_SLOTS)
            return self._error(429, "busy", "too many file jobs at once for this account; retry shortly")
        if not SLOTS.acquire(blocking=False):
            _give_tenant(key)
            log.warning("busy: all %d slots taken (tenant=%s)", CONCURRENCY, key)
            return self._error(429, "busy", "the files service is busy; retry shortly")
        uid = None
        if _job_uids():
            with _uid_lock:
                uid = _free_uids.pop()
        scratch = tempfile.mkdtemp(prefix="hf-")
        started = time.monotonic()
        try:
            body = os.path.join(scratch, "body.tar")
            with open(body, "wb") as fh:
                remaining = length
                while remaining:
                    chunk = self.rfile.read(min(remaining, 1 << 20))
                    if not chunk:
                        raise BadRequest("short body")
                    if time.monotonic() - started > UPLOAD_TIMEOUT:
                        raise BadRequest("upload too slow")
                    fh.write(chunk)
                    remaining -= len(chunk)
            try:
                argv, timeout = _extract(body, scratch)
            except tarfile.TarError as exc:
                raise BadRequest(f"not a tar stream: {exc}") from None
            os.unlink(body)
            os.makedirs(os.path.join(scratch, "out"), exist_ok=True)
            try:
                result = _run_cli(argv, scratch, timeout, uid)
            finally:
                if uid is not None:
                    _reap(uid)  # nothing of the job may still run while its outputs are read
                    _sweep(uid)
            log.info("run tenant=%s %s ok=%s %.1fs", key, argv[:3], result.get("ok"), time.monotonic() - started)
            self._send(200, _reply_tar(result, scratch), "application/x-tar")
        except BadRequest as exc:
            self._error(400, "bad_request", str(exc))
        except Exception as exc:  # noqa: BLE001 - never leave the client without a JSON answer
            log.exception("run failed")
            self._error(500, "internal", f"{type(exc).__name__}: {exc}"[:500])
        finally:
            shutil.rmtree(scratch, ignore_errors=True)
            if uid is not None:
                with _uid_lock:
                    _free_uids.append(uid)
            SLOTS.release()
            _give_tenant(key)


def make_server(bind: str) -> ThreadingHTTPServer:
    host, _, port = bind.rpartition(":")
    srv = ThreadingHTTPServer((host or "127.0.0.1", int(port)), Handler)
    srv.daemon_threads = True
    return srv


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    os.makedirs(os.environ.get("HOME", "/tmp"), exist_ok=True)  # read-only container: HOME lives on the tmpfs /tmp
    load_auth()
    srv = make_server(os.environ.get("HERMES_FILES_BIND", "172.17.0.1:8700"))
    log.info("hermes-files %s listening on %s:%s (%s slots, %s per tenant, auth %s with %d roots, job uids %s)",
             __version__, *srv.server_address[:2], CONCURRENCY, TENANT_SLOTS, AUTH["mode"], len(AUTH["roots"]),
             "on" if _job_uids() else "off")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
