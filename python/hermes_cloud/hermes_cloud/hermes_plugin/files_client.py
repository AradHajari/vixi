"""Client for the per-worker ``hermes-files`` service (``hermes_files/server.py``, REBUILD-PLAN §2.9).

``run(argv)`` keeps the toolkit's one-JSON-object contract: local input files in ``argv`` are streamed to the
service in a tar, the outputs the caller asked for (``--out``, ``--out-dir``, the ``out`` positional of thumb/render3d,
``archive extract --out <dir>``) come back and are written where the caller wanted them, and paths in the result
are the caller's local paths again. Stdlib only: this file is also loaded flat inside the Hermes gateway.
"""
from __future__ import annotations

import io
import json
import os
import shutil
import socket
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

DEFAULT_URL = "http://172.17.0.1:8700"
MAX_BODY = 600 * 1024 * 1024
DIR_OUT = ("--out-dir",)


def _plan(argv: list[str]) -> tuple[list[str], dict[str, str], list[tuple[str, str]]]:
    """→ (argv with in/out tokens, {token → local path}, [(local input, token)])."""
    out: dict[int, bool] = {}  # argv index → is a directory
    first = 2 if argv[:1] == ["--timeout"] else 0  # the subcommand follows the global --timeout
    sub = argv[first:]
    for i, a in enumerate(argv):
        if a in ("--out", *DIR_OUT) and i + 1 < len(argv):
            out[i + 1] = a in DIR_OUT or sub[:2] == ["archive", "extract"]
    if sub[:1] in (["thumb"], ["render3d"]) and len(sub) > 2:
        out[first + 2] = False
    tokens: dict[str, str] = {}
    inputs: list[tuple[str, str]] = []
    plan: list[str] = []
    for i, a in enumerate(argv):
        if i in out:
            tok = f"out/{i}/" if out[i] else f"out/{i}/{os.path.basename(a.rstrip(os.sep)) or 'out'}"
            tokens[tok] = a
            plan.append(tok)
        elif (os.path.isabs(a) or os.sep in a) and os.path.exists(a):
            tok = f"in/{i}/{os.path.basename(a.rstrip(os.sep)) or 'in'}" + ("/" if os.path.isdir(a) else "")
            tokens[tok] = a
            inputs.append((a, tok.rstrip("/")))
            plan.append(tok)
        else:
            plan.append(a)
    return plan, tokens, inputs


def _local(s: str, tokens: dict[str, str]) -> str:
    for tok, local in tokens.items():
        if s == tok.rstrip("/"):
            return local
        if tok.endswith("/") and s.startswith(tok):
            return os.path.join(local, s[len(tok):])
    return s


def _inside_requested(local: str, name: str, tokens: dict[str, str]) -> bool:
    """A directory output (token ending in /) must land under the requested directory, not through a symlink."""
    for tok, root in tokens.items():
        if tok.endswith("/") and name.startswith(tok):
            base = os.path.realpath(root)
            return os.path.realpath(local).startswith(base + os.sep)
    return True


def _map(v: Any, tokens: dict[str, str]) -> Any:
    if isinstance(v, str) and v.startswith(("in/", "out/")):
        return _local(v, tokens)
    if isinstance(v, list):
        return [_map(x, tokens) for x in v]
    if isinstance(v, dict):
        return {k: _map(x, tokens) for k, x in v.items()}
    return v


def _err(code: str, message: str) -> dict[str, Any]:
    return {"ok": False, "error": {"code": code, "message": message}}


class _NoInodes(dict):
    def __setitem__(self, key, value):  # noqa: D105
        pass


def _tree_size(path: str) -> int:
    if os.path.isfile(path):
        return os.path.getsize(path)
    n = 0
    for dp, _dn, fn in os.walk(path):
        for f in fn:
            try:
                n += os.path.getsize(os.path.join(dp, f))
            except OSError:
                pass
    return n


CONNECT_TIMEOUT = 3.0  # a stopped/blackholed service must fail in seconds, not after the full tool timeout


def _reachable(base: str) -> str | None:
    """None if the service accepts a TCP connection within CONNECT_TIMEOUT, else the reason."""
    u = urllib.parse.urlparse(base)
    try:
        socket.create_connection((u.hostname or "", u.port or (443 if u.scheme == "https" else 80)), timeout=CONNECT_TIMEOUT).close()
    except OSError as exc:
        return str(exc)
    return None


def _running_call_progress():
    """The running tool call's progress reporter (upstream v0.23 ``agent.tool_progress_relay``): the app's tool row
    shows the step. None outside the gateway or on an older one."""
    try:
        from agent.tool_progress_relay import current_tool_progress
        return current_tool_progress()
    except Exception:  # noqa: BLE001 - no relay: no progress, the call itself is unchanged
        return None


def _mb(n: int) -> str:
    return f"{n / (1 << 20):.1f} MB" if n >= 1 << 20 else f"{max(1, n >> 10)} KB"


def run(argv: list[str], *, timeout: float = 300, url: str | None = None, progress: Any = None) -> dict[str, Any]:
    """``progress(done, total, message)`` (default: the running call's reporter) hears the three steps: sending the
    inputs and the service working (the longest wait), then the result coming back."""
    report = progress if progress is not None else _running_call_progress()

    def step(done: int, message: str) -> None:
        if report is not None:
            try:
                report(done, 3, message)
            except Exception:  # noqa: BLE001 - a UI sink must never fail the conversion
                pass

    base = (os.environ.get("HERMES_FILES_URL") or url or DEFAULT_URL).rstrip("/")
    if "--timeout" not in argv:
        argv = ["--timeout", str(int(timeout)), *argv]
    why = _reachable(base)
    if why:
        return _err("unavailable", f"The file service is not reachable: {why}")
    plan, tokens, inputs = _plan(argv)
    total = sum(_tree_size(local) for local, _ in inputs)
    if total > MAX_BODY:
        return _err("too_large", f"inputs are {total} bytes; the files service takes at most {MAX_BODY}")
    body = tempfile.SpooledTemporaryFile(max_size=8 << 20)
    with tarfile.open(fileobj=body, mode="w:", dereference=True) as tar:
        tar.inodes = _NoInodes()  # never emit hardlink members (the service accepts regular files and directories only)
        data = json.dumps(plan).encode("utf-8")
        ti = tarfile.TarInfo("argv.json")
        ti.size = len(data)
        tar.addfile(ti, io.BytesIO(data))
        for local, tok in inputs:
            tar.add(local, arcname=tok, recursive=True)
    size = body.tell()
    if size > MAX_BODY:
        return _err("too_large", f"inputs are {size} bytes; the files service takes at most {MAX_BODY}")
    reply = tempfile.SpooledTemporaryFile(max_size=8 << 20)
    step(1, f"Working on {_mb(size)}" if inputs else "Working")
    try:
        for attempt in (0, 1):  # one retry when the service has no free slot (429)
            try:
                body.seek(0)
                headers = {"Content-Type": "application/x-tar", "Content-Length": str(size)}
                token = os.environ.get("HERMES_FILES_TOKEN")  # per-instance, minted by control (server.authenticate)
                if token:
                    headers["Authorization"] = f"Bearer {token}"
                req = urllib.request.Request(base + "/v1/run", data=body, method="POST", headers=headers)
                with urllib.request.urlopen(req, timeout=timeout + 30) as resp:
                    step(2, "Receiving the result")
                    got = 0
                    while chunk := resp.read(1 << 20):
                        got += len(chunk)
                        if got > MAX_BODY:
                            return _err("too_large", "the files service reply is too large")
                        reply.write(chunk)
                break
            except urllib.error.HTTPError as exc:
                if exc.code == 429 and attempt == 0:
                    time.sleep(1.5)
                    continue
                raise
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            return _err("busy", "The file service is busy right now; try again in a moment.")
        try:
            res = json.loads(exc.read().decode("utf-8", "replace"))
            if isinstance(res, dict) and res.get("error"):
                return res
        except ValueError:
            pass
        return _err("unavailable", f"files service HTTP {exc.code}")
    except (urllib.error.URLError, OSError, TimeoutError) as exc:
        return _err("unavailable", f"The file service is not reachable: {getattr(exc, 'reason', exc)}")
    finally:
        body.close()
    reply.seek(0)
    result: dict[str, Any] | None = None
    stage = tempfile.mkdtemp(prefix="hf-out-")
    staged: list[tuple[str, str, str]] = []  # (staged file, destination, token name)
    try:
        with tarfile.open(fileobj=reply, mode="r:") as tar:
            for m in tar:
                if not m.isfile() or ".." in m.name.split("/") or os.path.isabs(m.name):
                    continue
                fh = tar.extractfile(m)
                if fh is None:
                    continue
                if m.name == "result.json":
                    result = json.loads(fh.read().decode("utf-8"))
                    continue
                if not m.name.startswith("out/"):
                    continue
                local = _local(m.name, tokens)
                if local == m.name:  # not an output the caller asked for
                    continue
                tmp = os.path.join(stage, str(len(staged)))
                with open(tmp, "wb") as dst:
                    while chunk := fh.read(1 << 20):
                        dst.write(chunk)
                staged.append((tmp, local, m.name))
        # Outputs are only written once the whole reply parsed and the command succeeded: a corrupt or failed reply
        # must not clobber an existing user file, and a directory output must not write through a symlink.
        if isinstance(result, dict) and result.get("ok", True) is not False:
            for tmp, local, name in staged:
                if not _inside_requested(local, name, tokens):
                    return _err("failed", "the files service returned a path outside the requested output")
                os.makedirs(os.path.dirname(local) or ".", exist_ok=True)
                if os.path.islink(local):
                    os.unlink(local)
                shutil.move(tmp, local)
    except (tarfile.TarError, ValueError, OSError) as exc:
        return _err("unavailable", f"bad reply from the files service: {exc}")
    finally:
        reply.close()
        shutil.rmtree(stage, ignore_errors=True)
    if not isinstance(result, dict):
        return _err("unavailable", "the files service sent no result")
    return _map(result, tokens)
