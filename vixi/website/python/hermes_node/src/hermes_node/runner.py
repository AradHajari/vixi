"""On-device runner: this computer runs the user's Vixi agent while the desktop app is open (docs/perf/on-device-offload.md).

The agent is the same one the cloud container runs (upstream Hermes gateway + our patches + the hermes_cloud sidecar),
shipped as a relocatable "runtime pack" the node downloads once. The node:

1. claims the instance from control (`POST /v1/runner/claim`, this computer's own token): control puts the container to
   sleep (its state is saved on the way down) and hands back a runner token + the boot env (model proxy + the user's own
   key, same budget);
2. unpacks the newest state checkpoint into its runtime home;
3. starts the gateway (inside the same OS sandbox as the node's terminal: tools/confine.py) and the sidecar, which dials
   the edge tunnel with the runner token, so every app sees this computer's chats live, exactly as with the cloud;
4. while it runs, the sidecar uploads a checkpoint a few seconds after each change; the node heartbeats control;
5. on toggle-off / quit it stops the gateway, lets the sidecar upload a final checkpoint, and releases the instance (the
   cloud resumes a cut-off turn at once). If the computer just vanishes, control hands the instance back after a grace.

Config: `local_runner` in config.json (default on), toggled by the desktop app through the local API (`runner.set`).
`VIXI_RUNTIME_PACK` (a pack folder or tarball) overrides the download, for tests.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import io
import json
import logging
import os
import platform
import random
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from hermes_node.control import ControlError, Revoked, TokenManager

log = logging.getLogger("hermes_node.runner")

FEED_BASE = os.environ.get("VIXI_RUNTIME_FEED", "https://tavix.dev/files/desktop")
HEARTBEAT_S = 30.0
STOP_GATEWAY_S = 25.0
STOP_SIDECAR_S = 40.0
CLAIM_BACKOFF_MAX_S = 60.0       # claim retry cap (±20 % jitter so computers do not retry in step after an outage)
WAKE_FENCE_WAIT_S = 20.0         # after a wake, a local tool call waits this long for the heartbeat's verdict, then is refused
MANIFEST_TTL_S = 600.0
EDGE_RECONNECT_WAIT_S = 30.0
CRASH_LOOP_WINDOW_S = 600.0                 # more than 5 child exits within this: the gateway is crash-looping
EDGE_REASONS = ("offline", "stale_facts")   # ineligible only because the edge socket / facts lag: reconnect, do not release


def is_windows() -> bool:
    return sys.platform == "win32"


def pack_platform() -> str | None:
    m = platform.machine().lower()
    if is_windows():   # an x64 Python under emulation on Windows on ARM reports AMD64: ask the OS
        m = (os.environ.get("PROCESSOR_ARCHITEW6432") or os.environ.get("PROCESSOR_ARCHITECTURE") or m).lower()
    arch = {"arm64": "aarch64", "aarch64": "aarch64", "x86_64": "x86_64", "amd64": "x86_64"}.get(m)
    osn = {"darwin": "darwin", "linux": "linux", "win32": "windows"}.get(sys.platform)
    return f"{osn}-{arch}" if osn and arch else None


PREPARING_RETRY_S = 1.5            # control is saving the cloud's state for us: ask again soon
PREPARING_POLL_MAX_S = 90.0        # then fall back to the old slow retry
LAYER_FETCH_PARALLEL = 6
UNSUPPORTED_RETRY_S = 6 * 3600.0   # no runtime / no sandbox: nothing changes until the app (or the computer) does


class Unsupported(RuntimeError):
    """This computer cannot run the agent (yet): shown in the app, logged once, retried after hours, not a traceback."""


class NoRuntime(Unsupported):
    pass


class NoSandbox(Unsupported):
    pass


DETAIL_MAX = 300   # the app's error line; the remedy comes first, so a cut only shortens the cause after it


def clip(text: str, n: int = DETAIL_MAX) -> str:
    return text if len(text) <= n else text[: n - 1] + "…"


def _in_container() -> bool:
    return os.path.exists("/.dockerenv") or os.path.exists("/run/.containerenv")


def linux_sandbox_remedy(bwrap_installed: bool) -> str:
    """What to do about a Linux computer with neither Landlock nor a working bubblewrap: the binary missing is an install;
    present but refused its namespaces is a kernel / AppArmor / container setting (installing it again changes nothing)."""
    if not bwrap_installed:
        return "install bubblewrap (sudo apt install bubblewrap) or use a kernel with Landlock (5.13+)"
    if _in_container():
        return ("bubblewrap may not create namespaces in this container: run Vixi on the host, or allow user namespaces "
                "in the container's seccomp/AppArmor profile")
    return ("bubblewrap may not create user namespaces: sudo sysctl -w kernel.unprivileged_userns_clone=1, or on Ubuntu "
            "23.10+ add an AppArmor userns profile for bwrap (or kernel.apparmor_restrict_unprivileged_userns=0)")


def no_sandbox(why: str = "", *, bwrap_installed: bool | None = None) -> NoSandbox:
    if sys.platform.startswith("linux"):
        if bwrap_installed is None:
            bwrap_installed = shutil.which("bwrap") is not None
        msg = f"no sandbox: {linux_sandbox_remedy(bwrap_installed)}"
    elif sys.platform == "darwin":
        msg = "no sandbox: macOS sandbox-exec is not usable here (is Vixi itself running inside a sandbox?)"
    else:
        msg = "no sandbox on this computer"
    return NoSandbox(f"{msg} ({why})" if why else msg)


SIDECAR_SECRETS = ("HERMES_INSTANCE_TOKEN", "HERMES_CLOUD_API_SERVER_KEY")


def secret_pipe(text: str) -> int:
    """Read end of a pipe holding `text` (small: fits the pipe buffer), for a child to read once from an inherited fd.
    Keeps tokens out of the child's environment, which same-user processes (the model's terminal) can list with ps."""
    r, w = os.pipe()
    os.write(w, text.encode())
    os.close(w)
    return r


def inheritable_handle(fd: int) -> int:
    """Windows: the OS handle behind `fd`, made inheritable; the child gets the same value and opens it with
    msvcrt.open_osfhandle (descriptors do not cross CreateProcess)."""
    import msvcrt   # noqa: PLC0415 - Windows only
    h = msvcrt.get_osfhandle(fd)   # type: ignore[attr-defined]
    os.set_handle_inheritable(h, True)   # type: ignore[attr-defined]
    return int(h)


def sock_path(run_dir: Path) -> Path:
    """The sidecar's Unix socket. AF_UNIX paths are capped at 104 bytes on macOS (108 on Linux) and the app's data dir
    can be long, so a long run dir gets a short private dir under /tmp keyed by the run dir. Windows has no AF_UNIX in
    CPython: there the path only names the run dir (the sidecar listens on loopback, the box reaches it by pipe)."""
    p = run_dir / "agent.sock"
    if len(str(p).encode()) <= 100 or is_windows():
        return p
    import hashlib
    d = Path("/tmp") / f"vixi-{os.getuid()}"
    d.mkdir(mode=0o700, exist_ok=True)
    if d.is_symlink() or d.stat().st_uid != os.getuid():
        raise RuntimeError(f"{d} is not ours")
    os.chmod(d, 0o700)
    return d / f"{hashlib.sha256(str(run_dir).encode()).hexdigest()[:12]}.sock"


def total_mem_gb() -> float:
    """Physical memory in GB (control's placement tie-break). Windows has no os.sysconf: GlobalMemoryStatusEx."""
    try:
        if is_windows():
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_uint32), ("dwMemoryLoad", ctypes.c_uint32), ("ullTotalPhys", ctypes.c_uint64),
                            ("ullAvailPhys", ctypes.c_uint64), ("ullTotalPageFile", ctypes.c_uint64), ("ullAvailPageFile", ctypes.c_uint64),
                            ("ullTotalVirtual", ctypes.c_uint64), ("ullAvailVirtual", ctypes.c_uint64),
                            ("ullAvailExtendedVirtual", ctypes.c_uint64)]
            st = MEMORYSTATUSEX()
            st.dwLength = ctypes.sizeof(st)
            if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):   # type: ignore[attr-defined]
                return 0.0
            return round(st.ullTotalPhys / 2**30, 1)
        return round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30, 1)
    except (ValueError, OSError, AttributeError):
        return 0.0


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


# ------------------------------------------------------------------------------------------------ runtime pack

def relocate(root: Path) -> None:
    """Point the pack's venvs at where it now lives (pyvenv.cfg `home`, script shebangs)."""
    if is_windows():
        relocate_windows(root)
        return
    py = root / "python" / "bin"
    for venv in (root / "hermes" / ".venv", root / "hermes-cloud" / "venv"):
        cfg = venv / "pyvenv.cfg"
        if not cfg.exists():
            continue
        lines = []
        for line in cfg.read_text().splitlines():
            lines.append(f"home = {py}" if line.startswith("home =") else line)
        cfg.write_text("\n".join(lines) + "\n")
        for exe in ("python", "python3"):
            link = venv / "bin" / exe
            target = next(iter(sorted(py.glob("python3.*"))), None)
            if target and (link.is_symlink() or not link.exists()):
                link.unlink(missing_ok=True)
                link.symlink_to(target)
        for script in (venv / "bin").iterdir():
            if script.is_symlink() or not script.is_file():
                continue
            try:
                head = script.read_bytes()[:256]
            except OSError:
                continue
            if head.startswith(b"#!") and b"python" in head.split(b"\n", 1)[0]:
                body = script.read_bytes().split(b"\n", 1)
                script.write_bytes(f"#!{venv / 'bin' / 'python'}".encode() + b"\n" + (body[1] if len(body) > 1 else b""))


def relocate_windows(root: Path) -> None:
    """Windows packs (build-windows.sh): each venv is `pyvenv.cfg` + `Scripts/python.exe` (CPython's venv launcher,
    which reads `home`) + `Lib/site-packages`; no shebangs or symlinks, only `home`/`executable` to rewrite."""
    py = root / "python"
    for venv in (root / "hermes" / ".venv", root / "hermes-cloud" / "venv"):
        cfg = venv / "pyvenv.cfg"
        if not cfg.exists():
            continue
        out = []
        for line in cfg.read_text(encoding="utf-8").splitlines():
            key = line.split("=", 1)[0].strip()
            if key == "home":
                line = f"home = {py}"
            elif key == "executable":
                line = f"executable = {py / 'python.exe'}"
            elif key == "command":
                continue
            out.append(line)
        cfg.write_text("\n".join(out) + "\n", encoding="utf-8")


@dataclass
class Pack:
    root: Path
    version: str

    @staticmethod
    def _venv_python(venv: Path) -> Path:
        return venv / "Scripts" / "python.exe" if is_windows() else venv / "bin" / "python"

    @property
    def agent_root(self) -> Path:
        return self.root / "hermes"

    @property
    def cloud_root(self) -> Path:
        return self.root / "hermes-cloud"

    @property
    def agent_python(self) -> Path:
        return self._venv_python(self.agent_root / ".venv")

    @property
    def sidecar_python(self) -> Path:
        return self._venv_python(self.cloud_root / "venv")


class PackStore:
    """Finds or downloads the runtime pack into `<node home>/runtime/<version>/vixi-runtime`.

    Windows: `%LOCALAPPDATA%\\Vixi\\rt\\<node home hash>\\<version hash>`. The deepest file in the pack is ~177
    characters below its root and long paths are off by default (turning them on needs admin), so the root must stay
    under ~80 characters; `%APPDATA%\\Vixi\\node\\runtime\\<version>` with a long profile name does not."""

    def __init__(self, home: Path, channel: str) -> None:
        self.dir = home / "runtime"
        if is_windows():
            key = hashlib.sha256(os.path.normcase(str(Path(home).resolve())).encode()).hexdigest()[:6]
            self.dir = Path(os.environ.get("LOCALAPPDATA") or home) / "Vixi" / "rt" / key
        self.channel = channel
        self._lock: asyncio.Lock | None = None       # one ensure() at a time: the rest find the pack installed
        self._manifest: tuple[float, dict[str, Any]] | None = None
        self.in_use: dict[str, int] = {}              # version -> live users (the primary's children, each helper)
        self.current: str | None = None

    # ---- versions something runs from are never deleted under it
    def hold(self, version: str) -> None:
        self.in_use[version] = self.in_use.get(version, 0) + 1

    def release(self, version: str) -> None:
        n = self.in_use.get(version, 0) - 1
        if n > 0:
            self.in_use[version] = n
            return
        self.in_use.pop(version, None)
        if self.current and version != self.current and not os.environ.get("VIXI_RUNTIME_PACK"):
            shutil.rmtree(self.dir / self._vdir(version), ignore_errors=True)   # superseded while it ran

    def _prune(self, keep: str) -> None:
        busy = {self._vdir(v) for v in self.in_use} | {keep}
        for old in self.dir.iterdir():   # keep this version and any that something still runs from
            if old.is_dir() and old.name not in busy and not old.name.startswith("."):
                shutil.rmtree(old, ignore_errors=True)

    @staticmethod
    def _vdir(version: str) -> str:
        return hashlib.sha256(version.encode()).hexdigest()[:10] if is_windows() else version

    def _installed(self, version: str) -> Pack | None:
        root = self.dir / self._vdir(version) / "vixi-runtime"
        return Pack(root, version) if (root / "VERSION").exists() and (root / ".relocated").exists() else None

    def _install(self, data: bytes | Path, version: str) -> Pack:
        dest = self.dir / self._vdir(version)
        tmp = self.dir / f".{self._vdir(version)}.t"
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir(parents=True)
        src: dict[str, Any] = {"name": str(data)} if isinstance(data, Path) else {"fileobj": io.BytesIO(data)}
        with tarfile.open(mode="r:gz", **src) as tar:
            # A pack tarred on a Mac without COPYFILE_DISABLE carries AppleDouble "._x.py" twins; the agent's tool
            # discovery reads every *.py under tools/, so they must never land.
            members = [m for m in tar.getmembers() if not Path(m.name).name.startswith("._")]
            if is_windows():
                # tarfile makes folders with mode 0o700, which CPython 3.13+ on Windows turns into a protected DACL
                # (SYSTEM, Administrators, OWNER RIGHTS): the AppContainer ACE granted on the pack root would never be
                # inherited below it and the box could not load python.exe (0xC0000135). Folders made first keep the
                # inherited ACL; tarfile then finds them existing.
                for m in members:
                    if m.isdir() and not Path(m.name).is_absolute() and ".." not in Path(m.name).parts:
                        (tmp / m.name).mkdir(parents=True, exist_ok=True)
                    elif not Path(m.name).is_absolute() and ".." not in Path(m.name).parts:
                        (tmp / m.name).parent.mkdir(parents=True, exist_ok=True)
            if hasattr(tarfile, "tar_filter"):
                tar.extractall(tmp, members=members, filter="tar")
            else:   # Python before 3.11.4/3.12: no extraction filters; refuse anything that leaves the folder
                for m in members:
                    if Path(m.name).is_absolute() or ".." in Path(m.name).parts or m.isdev() or (m.islnk() and ".." in Path(m.linkname).parts):
                        raise RuntimeError(f"unsafe member in runtime pack: {m.name}")
                tar.extractall(tmp, members=members)
        relocate(tmp / "vixi-runtime")
        shutil.rmtree(dest, ignore_errors=True)
        tmp.rename(dest)
        relocate(dest / "vixi-runtime")   # paths changed with the rename
        (dest / "vixi-runtime" / ".relocated").write_text(str(time.time()))
        self.current = version
        self._prune(dest.name)
        return Pack(dest / "vixi-runtime", version)

    async def ensure(self) -> Pack:
        """The newest pack, installed. Serialized: a standby cycle and N helper.starts that all see a new version share
        one download instead of racing on the same temp folder."""
        if self._lock is None:
            self._lock = asyncio.Lock()
        async with self._lock:
            pack = await self._ensure()
        self.current = pack.version
        return pack

    async def _manifest_for(self, http: httpx.AsyncClient, plat: str) -> dict[str, Any]:
        """runtime-<plat>.json, reused for MANIFEST_TTL_S (a standby computer asks every minute)."""
        if self._manifest and time.monotonic() - self._manifest[0] < MANIFEST_TTL_S:
            return self._manifest[1]
        mr = await http.get(f"{FEED_BASE}/{self.channel}/runtime-{plat}.json")
        if mr.status_code == 404:   # e.g. linux-aarch64: no pack published for this platform
            raise NoRuntime(f"no runtime for this computer yet ({plat})")
        m = mr.raise_for_status().json()
        self._manifest = (time.monotonic(), m)
        return m

    async def _download(self, http: httpx.AsyncClient, m: dict[str, Any], version: str) -> Path:
        """Streamed to disk with a running sha256: the 150 MB pack never sits in memory."""
        part = self.dir / f".{self._vdir(version)}.tgz.part"
        self.dir.mkdir(parents=True, exist_ok=True)
        h = hashlib.sha256()
        async with http.stream("GET", f"{FEED_BASE}/{self.channel}/runtime/{m['file']}", timeout=600) as r:
            r.raise_for_status()
            with open(part, "wb") as f:
                async for chunk in r.aiter_bytes(1 << 20):
                    h.update(chunk)
                    f.write(chunk)
        if h.hexdigest() != m["sha256"]:
            part.unlink(missing_ok=True)
            raise RuntimeError("runtime download corrupted")
        return part

    async def _ensure(self) -> Pack:
        override = os.environ.get("VIXI_RUNTIME_PACK")
        if override:
            p = Path(override)
            if p.is_dir():
                return Pack(p, (p / "VERSION").read_text().strip())
            data = p.read_bytes()
            version = "local-" + hashlib.sha256(data).hexdigest()[:12]
            return self._installed(version) or await asyncio.to_thread(self._install, data, version)
        plat = pack_platform()
        if not plat:
            raise NoRuntime("no runtime for this computer yet")
        if self._manifest and time.monotonic() - self._manifest[0] < MANIFEST_TTL_S:
            found = self._installed(str(self._manifest[1]["version"]))
            if found:
                return found        # no request at all while the cached manifest's pack is here
        async with httpx.AsyncClient(timeout=60, follow_redirects=True) as http:
            m = await self._manifest_for(http, plat)
            version = str(m["version"])
            found = self._installed(version)
            if found:
                return found
            log.info("runtime: downloading %s (%s bytes)", m["file"], m.get("bytes"))
            t0 = time.monotonic()
            part = await self._download(http, m, version)
            log.info("runtime: downloaded in %.1fs", time.monotonic() - t0)
        t0 = time.monotonic()
        try:
            pack = await asyncio.to_thread(self._install, part, version)
        finally:
            part.unlink(missing_ok=True)
        log.info("runtime: installed in %.1fs", time.monotonic() - t0)
        return pack


def link_windows(p: Path, target: Path) -> None:
    """Windows: a copy, refreshed at every boot (a few small files). Symlinks need Developer Mode or admin, and a
    junction a standard user makes is an "untrusted mount point" on Windows 11 24H2+ (RedirectionGuard, os error 448).
    An old junction from an earlier node is removed without following it (rmtree would empty the pack)."""
    isjunction = getattr(os.path, "isjunction", lambda _p: False)
    if isjunction(p) or p.is_symlink():
        os.rmdir(p) if p.is_dir() else p.unlink()
    elif p.is_dir():
        shutil.rmtree(p)
    elif p.exists():
        p.unlink()
    if target.is_dir():
        shutil.copytree(target, p, ignore=shutil.ignore_patterns("__pycache__"))
    else:
        shutil.copy2(target, p)


class WinChild:
    """Windows: an unboxed child (the sidecar) with the Popen surface the runner uses, plus a graceful stop (an
    inherited event) and a kill-on-close job so it never outlives the node."""

    def __init__(self, proc: subprocess.Popen[bytes], job: Any, stop_event: int) -> None:
        self.proc, self.job, self.stop_event = proc, job, stop_event
        self.pid = proc.pid

    @property
    def returncode(self) -> int | None:
        return self.proc.returncode

    def poll(self) -> int | None:
        return self.proc.poll()

    def wait(self, timeout: float | None = None) -> int:
        return self.proc.wait(timeout)

    def request_stop(self) -> bool:
        from hermes_node.tools import appcontainer as ac
        return bool(ac.api().SetEvent(ac.c_void_p(self.stop_event)))

    def kill(self) -> None:
        from hermes_node.tools import appcontainer as ac
        if self.job:
            ac.api().TerminateJobObject(self.job, 1)
        else:
            self.proc.kill()

    terminate = kill

    def close(self) -> None:
        from hermes_node.tools import appcontainer as ac
        for h in (self.job, self.stop_event):
            if h:
                ac.api().CloseHandle(ac.c_void_p(h) if isinstance(h, int) else h)
        self.job = None
        self.stop_event = 0


# ------------------------------------------------------------------------------------------------ the runner

@dataclass
class RunnerStatus:
    enabled: bool = True
    state: str = "off"          # off | preparing | claiming | starting | running | stopping | waiting | error
    detail: str = ""
    gen: int | None = None
    version: str | None = None
    since: float = field(default_factory=time.time)
    checkpoints: int = 0


class DeviceRunner:
    def __init__(self, cfg: Any, tokens: TokenManager, *, http: httpx.AsyncClient | None = None, hands_link: Any = None) -> None:
        self.cfg = cfg
        self.hands_link = hands_link
        self.tokens = tokens
        # keepalive above the 30 s facts/heartbeat cadence: one connection, not a TLS handshake per call
        self.http = http or httpx.AsyncClient(timeout=30, limits=httpx.Limits(max_connections=100, max_keepalive_connections=20, keepalive_expiry=45))
        self.status = RunnerStatus(enabled=bool(getattr(cfg, "local_runner", True)))
        channel = "staging" if "staging" in (cfg.api_url or "") else "production"
        self.packs = PackStore(cfg.home, channel)
        self.home = Path(os.environ.get("VIXI_RUNTIME_HOME") or (cfg.home / "runtime-home")).resolve()  # the gateway keys sessions by this path
        self.run_dir = cfg.home / "rt"
        self.sock = sock_path(self.run_dir)
        self.procs: dict[str, subprocess.Popen[bytes]] = {}
        self.api_key = ""
        self.gen: int | None = None
        self.env: dict[str, str] = {}
        self._stop = asyncio.Event()
        self.stop_limit_s: float | None = None    # set by stop(limit_s): the node is quitting, children get less time
        self._wake = asyncio.Event()
        self._superseded = False
        self._handoff_to: str | None = None
        self.role: str | None = None              # control's placement: primary | helper | standby | ineligible
        self.reason: str | None = None            # why, when ineligible (offline, stale_facts, low_battery, ...)
        # NodeRuntime.reconnect_and_wait (cli wires it): skip the edge socket's backoff and wait for it to register.
        self.edge_reconnect: Any = None
        self.preferred = bool(getattr(cfg, "runner_preferred", False))
        # Windows: the prepared AppContainer (tools/appcontainer.Box) and the gateway's pipe link (winlink.WinLink).
        self.box: Any = None
        self.winlink: Any = None
        self.local_token = ""
        # The device was revoked (a heartbeat kept answering 401/403 after a token refresh): the runner stops for good and
        # tells the node (cli wires this to NodeRuntime.revoke, which exits like an edge 4003 and leaves revoked.json).
        self.revoked: str | None = None
        self.no_runtime = False                   # no runtime pack is published for this platform (facts: runtime unsupported)
        self.on_revoked: Any = None
        self._refused = False                     # the last run stopped because heartbeats were refused (not revoked)
        # facts: the last sandbox probe ("ok" / "failed"; None before one ran) and a gateway crash loop (control's cooldown)
        self.sandbox_probe: str | None = None
        self.crash_loop: dict[str, Any] | None = None
        # H1: after this computer slept, the cloud may have taken over. Until a heartbeat says this run still holds the
        # lease (200), the sidecar's own-computer tool calls wait (local_gate); a 409 stops the runtime at once.
        self._fence_open = asyncio.Event()
        self._fence_open.set()
        self._fence_ok = True
        self._beat_now = False

    # ---- control
    async def _api(self, method: str, path: str, **kw: Any) -> httpx.Response:
        tok = await self.tokens.access_token()
        # x-runner-ckpt: this node imports format-2 (layered) checkpoints; control refuses an older node one it cannot read.
        r = await self.http.request(method, f"{self.cfg.api_url.rstrip('/')}{path}", headers={"authorization": f"Bearer {tok}", "x-runner-ckpt": "2", **kw.pop("headers", {})}, **kw)
        return r

    @staticmethod
    def _err(r: httpx.Response) -> tuple[str, float]:
        try:
            e = r.json().get("error", {})
        except ValueError:
            e = {}
        return str(e.get("code") or r.status_code), float((e.get("details") or {}).get("retryAfterSec") or 0)

    # ---- public
    def set_enabled(self, on: bool) -> None:
        self.status.enabled = on
        self._wake.set()

    def on_wake(self) -> None:
        """The node saw this computer wake from sleep (runtime.py clock jump): hold own-computer tool calls and send a
        heartbeat now instead of up to HEARTBEAT_S later. 200 lets them continue; 409 (the cloud took over) stops."""
        if self.gen is None or not self.procs:
            return
        log.info("runner: computer woke; checking the lease before any more tool calls here")
        self._fence_ok = True
        self._fence_open.clear()
        self._beat_now = True
        self._wake.set()

    async def local_gate(self, timeout: float = WAKE_FENCE_WAIT_S) -> bool:
        """For each tool call from this computer's own runtime: True to run it, False to refuse it (the run lost its lease
        while the computer slept, or the lease could not be confirmed in time)."""
        if self._fence_open.is_set():
            return self._fence_ok
        try:
            await asyncio.wait_for(self._fence_open.wait(), timeout)
        except asyncio.TimeoutError:
            return False
        return self._fence_ok

    def _fence(self, ok: bool) -> None:
        self._fence_ok = ok
        self._fence_open.set()

    def snapshot(self) -> dict[str, Any]:
        s = self.status
        return {"enabled": s.enabled, "state": s.state, "detail": s.detail, "gen": s.gen, "version": s.version, "since": int(s.since),
                "role": self.role, "preferred": self.preferred}

    def stop(self, limit_s: float | None = None) -> None:
        """Stop claiming and stop the children. `limit_s`: the node itself is quitting (launchctl bootout, systemctl stop),
        so each child gets at most this long to settle (else the usual STOP_GATEWAY_S / STOP_SIDECAR_S)."""
        if limit_s is not None:
            self.stop_limit_s = limit_s
        self._stop.set()
        self._wake.set()

    def child_groups(self) -> list[int]:
        """The process groups of the running children (each starts its own session): what a forced exit must kill."""
        out = []
        for p in list(self.procs.values()):
            pid = getattr(p, "pid", None)
            if isinstance(pid, int) and pid > 1 and p.poll() is None:
                out.append(pid)
        return out

    def _set(self, state: str, detail: str = "") -> None:
        if state != self.status.state or detail != self.status.detail:
            log.info("runner: %s %s", state, detail)
            self.status.state, self.status.detail, self.status.since = state, detail, time.time()

    def _progress(self, state: str, detail: str = "") -> None:
        """A step on the way to a claim. A computer already waiting (standby, another primary) that asks again keeps showing
        that until the claim's answer changes: "preparing" and "claiming" every cycle made the apps' runner state flicker (#29)."""
        if self.status.state in ("standby", "waiting"):
            log.debug("runner: %s %s (still %s)", state, detail, self.status.state)
            return
        self._set(state, detail)

    async def _sleep(self, s: float) -> None:
        self._wake.clear()
        try:
            await asyncio.wait_for(self._wake.wait(), timeout=s)
        except asyncio.TimeoutError:
            pass

    async def run_forever(self) -> None:
        backoff = 10.0
        try:
            while not self._stop.is_set():
                if not self.status.enabled:
                    self._set("off")
                    await self._sleep(3600)
                    continue
                try:
                    ok = await self._run_once()
                    if self.revoked:
                        return       # removed from the account: nothing to claim with (the node exits and re-pairs)
                    # Control answered (ok, or a refusal with its own wait): start over; only failures double the wait.
                    backoff = 10.0 if ok else min(CLAIM_BACKOFF_MAX_S, backoff * 2)
                except Unsupported as exc:
                    log.warning("runner: unavailable here: %s", exc)
                    await self._shutdown_children(release=True, why="unsupported")
                    if isinstance(exc, NoRuntime):
                        # No pack for this platform (linux-aarch64): say so in the facts (runtime "unsupported", pack
                        # false) and the local state, so the apps hide "run Vixi here" instead of showing an error.
                        self.no_runtime = True
                        await self._post_facts(None)
                        self._set("unsupported", clip(str(exc)))
                    else:
                        if isinstance(exc, NoSandbox):
                            # Control must learn why (placement reason no_sandbox, not no_facts): facts go out without a pack.
                            self.sandbox_probe = "failed"
                            await self._post_facts(None)
                        self._set("error", clip(str(exc)))   # the app shows an error state with this detail
                    await self._sleep(UNSUPPORTED_RETRY_S)     # toggling the runner (set_enabled) retries at once
                    continue
                except Exception as exc:  # noqa: BLE001 - keep the node alive; the cloud keeps serving
                    log.exception("runner failed")
                    self._set("error", clip(str(exc)))
                    await self._shutdown_children(release=True, why="error")
                    backoff = min(CLAIM_BACKOFF_MAX_S, backoff * 2)
                if not self._stop.is_set() and self.status.enabled:
                    await self._sleep(backoff * random.uniform(0.8, 1.2))
        finally:
            await self._shutdown_children(release=True, why="quit")

    # ---- children a crashed node left behind (kill -9, a launchd restart)
    @property
    def _pgid_file(self) -> Path:
        return Path(self.cfg.home) / "runner.pgids"

    def _record_children(self, pack: Pack) -> None:
        """What runs now, for the next node on this home if this one dies without _shutdown_children (the children
        live in their own sessions, writing to files: nothing tells them their parent is gone)."""
        if is_windows():
            return      # kill-on-close jobs: they die with the node
        rec = {"gen": self.gen, "pack": str(pack.root), "pgids": sorted(p.pid for p in self.procs.values())}
        tmp = self._pgid_file.with_suffix(".tmp")
        try:
            tmp.write_text(json.dumps(rec))
            os.replace(tmp, self._pgid_file)
        except OSError as exc:
            log.warning("runner: could not record children (%s)", exc)

    def _reap_orphans(self, wait_s: float = 10.0) -> list[int]:
        """Before a new claim imports state under them: stop the gateway/sidecar groups a crashed predecessor recorded
        (still alive and still running from a runtime pack), else chat fails with 'state.db was replaced'."""
        return reap_orphans(Path(self.cfg.home), wait_s)

    # ---- one claim → run → release cycle; False = try again later
    async def _run_once(self) -> bool:
        if not is_windows() and not self.procs:
            await asyncio.to_thread(self._reap_orphans)
        self._progress("preparing", "sandbox")
        await asyncio.to_thread(self._probe_sandbox)   # before the pack download: a computer that cannot box never needs it
        self._progress("preparing", "runtime")
        pack = await self.packs.ensure()
        self.no_runtime = False                   # a pack exists now (published since): facts say ready from here on
        # Held from here: a helper.start that installs a newer pack (during the claim, standby or run) must not delete it.
        self.packs.hold(pack.version)
        try:
            return await self._claim_and_run(pack)
        finally:
            if self.procs:
                await self._shutdown_children(release=True, why="error")
            self.packs.release(pack.version)

    def _probe_sandbox(self) -> None:
        """The OS box with an empty policy (macOS, Linux; Windows prepares its AppContainer with the pack, below): raises
        NoSandbox with the remedy, and remembers the outcome for the facts."""
        if is_windows() or getattr(self.cfg.policy, "terminal_confinement", "strict") != "strict":
            return
        from hermes_node.tools import confine
        try:
            _os_box(["true"], confine.Policy(read=[], write=[], deny=[])).cleanup()
        except NoSandbox:
            self.sandbox_probe = "failed"
            raise
        self.sandbox_probe = "ok"

    async def _claim_and_run(self, pack: Pack) -> bool:
        self._box(["true"], pack).cleanup()   # no sandbox → fail before claiming, so the cloud is never put to sleep for nothing
        self.status.version = pack.version
        await self._post_facts(pack)
        self._progress("claiming")
        r = await self._api("POST", "/v1/runner/claim")
        until = time.monotonic() + PREPARING_POLL_MAX_S
        while r.status_code == 409 and self._err(r)[0] == "runner_preparing" and time.monotonic() < until and not self._stop.is_set() and self.status.enabled:
            # The cloud is going to sleep so its state can move here (measured: asleep ~13 s after the claim). Poll for it
            # here instead of leaving, waiting the server's 5-15 s hint and then the loop's 10 s backoff (a 6-10 s idle gap).
            self._set("waiting", "runner_preparing")
            await self._sleep(PREPARING_RETRY_S)
            r = await self._api("POST", "/v1/runner/claim")
        if r.status_code == 409:
            code, after = self._err(r)
            # runner_standby: another of the person's computers is the better primary; this one stays a helper host
            # (helper_host.py) and asks again later. runner_handoff: the current primary is handing over to us.
            self._set("standby" if code == "runner_standby" else "waiting", code)
            await self._standby(after or (60 if code in ("runner_other", "runner_standby") else 15), pack,
                                hold=code != "runner_handoff")      # a handover to us: claim again when it is due
            return True
        if r.status_code >= 400:
            code, _ = self._err(r)
            self._set("error", f"claim: {code}")
            return False
        claim = r.json()
        self.gen = int(claim["gen"])
        self.status.gen = self.gen
        self._superseded = False
        self._fence(True)
        self._set("starting", f"gen {self.gen}")
        await self._import_state(pack, claim.get("checkpoint"))
        self.env = self._child_env(pack, claim["env"])
        await asyncio.to_thread(self._boot_config, pack)
        self._start_children(pack)
        self._record_children(pack)
        self._set("running", f"gen {self.gen}")
        self._refused = False
        await self._supervise(pack)
        return not self._refused     # a heartbeat refused with a fresh token: back off before claiming again

    # ---- placement (docs/handoffs/multi-device.md §2-3)
    def facts(self, pack: Pack | None) -> dict[str, Any]:
        from hermes_node.helper_host import platform_hosts_helpers, power
        pw = power()
        cores = os.cpu_count() or 1
        mem_gb = total_mem_gb()
        perf, thermal = perf_cores(cores), thermal_state()
        return {"os": {"darwin": "macos", "win32": "windows"}.get(sys.platform, "linux"), "arch": platform.machine().lower(),
                "cores": cores, "perf_cores": perf, "mem_gb": mem_gb, "on_battery": pw["on_battery"],
                "battery_pct": pw["battery_pct"], "thermal": thermal, "sandbox": self.sandbox_kind(),  # type: ignore[attr-defined]
                "pack": pack is not None, "pack_version": pack.version if pack else None,
                "app_version": os.environ.get("VIXI_APP_VERSION") or None, "enabled": self.status.enabled,
                "preferred": self.preferred,
                "helper_host": platform_hosts_helpers() and self.sandbox_kind() != "none" and self.sandbox_probe != "failed",  # type: ignore[attr-defined]
                "runtime": "ready" if pack is not None else ("unsupported" if self.no_runtime else "missing"),
                "sandbox_probe": self.sandbox_probe, "gateway_crash_loop": self.crash_loop}

    async def _post_facts(self, pack: Pack | None) -> None:
        """Tell control what this computer can do now; an older control (404) keeps first-come placement."""
        try:
            r = await self._api("POST", "/v1/runner/facts", json=self.facts(pack), timeout=10)
        except Exception as exc:  # noqa: BLE001
            log.debug("runner: facts failed (%s)", exc)
            return
        if r.status_code != 200:
            return
        d = r.json()
        self.role = d.get("role")
        self.reason = d.get("reason") if isinstance(d.get("reason"), str) else None
        self._handoff_to = d.get("handoff") if isinstance(d.get("handoff"), str) else None

    async def _standby(self, seconds: float, pack: Pack, hold: bool = True) -> None:
        """Not the primary: stay a helper host, refresh facts every 30 s, claim again when control's answer changes."""
        end = time.monotonic() + seconds
        # While control keeps this computer a standby or a helper (another computer is the primary and nothing is handed to
        # us), stay here posting facts (a fresh prepare + claim every minute only earned a 409 and new TLS handshakes);
        # claim again as soon as it says primary or hands over to us.
        while ((time.monotonic() < end or (hold and self.role in ("standby", "helper"))) and not self._stop.is_set()
               and self.status.enabled):
            await self._sleep(min(30.0, max(1.0, end - time.monotonic())) if time.monotonic() < end else 30.0)
            await self._post_facts(pack)
            if self.role == "primary" or self._handoff_to:
                return

    async def _import_state(self, pack: Pack, ckpt: dict[str, Any] | None) -> None:
        self.home.mkdir(parents=True, exist_ok=True)
        f = self.run_dir / "import.tgz"
        self.run_dir.mkdir(parents=True, exist_ok=True)
        cmd = "unpack"
        args: list[str] = [str(f)]
        if ckpt:
            r = await self._api("GET", "/v1/runner/checkpoint", timeout=120)
            r.raise_for_status()
            if ckpt.get("sha256") and hashlib.sha256(r.content).hexdigest() != ckpt["sha256"]:
                raise RuntimeError("checkpoint corrupted")
            f.write_bytes(r.content)
            if r.content[:1] == b"{":   # format 2: a manifest; fetch its layers
                ldir = self.run_dir / "import-layers"
                shutil.rmtree(ldir, ignore_errors=True)
                ldir.mkdir(parents=True)
                gate = asyncio.Semaphore(LAYER_FETCH_PARALLEL)

                async def fetch(lid: str) -> None:
                    async with gate:
                        lr = await self._api("GET", f"/v1/runner/layer/{lid}", timeout=600)
                        lr.raise_for_status()
                        await asyncio.to_thread((ldir / lid).write_bytes, lr.content)
                # Measured 2026-11-23: a 1380-file state is 19 layers; one after another each paid a round trip.
                await asyncio.gather(*(fetch(lid) for lid in sorted(set(json.loads(r.content).get("chunks", {}).values()))))
                cmd, args = "unpack2", [str(f), str(ldir)]
        else:
            # A brand-new account: start from an empty state (whatever an earlier claim left here is not this account's now).
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode="w:gz"):
                pass
            f.write_bytes(buf.getvalue())
        out = await asyncio.to_thread(subprocess.run, [str(pack.sidecar_python), "-m", "hermes_cloud.runner_state", cmd, *args, str(self.home)],
                                      capture_output=True, text=True, env={**self._base_env(pack), "HERMES_HOME": str(self.home)}, timeout=600)
        f.unlink(missing_ok=True)
        shutil.rmtree(self.run_dir / "import-layers", ignore_errors=True)
        if out.returncode != 0:
            raise RuntimeError(f"state import failed: {out.stderr[-300:]}")
        log.info("runner: state imported %s", out.stdout.strip()[:200])

    def _base_env(self, pack: Pack) -> dict[str, str]:
        keep = ("PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SHELL", "TERM", "SSH_AUTH_SOCK", "__CF_USER_TEXT_ENCODING")
        if is_windows():
            from hermes_node.osutil import WINDOWS_BASE_ENV
            keep = (*keep, *WINDOWS_BASE_ENV, "HERMES_GIT_BASH_PATH")
        env = {k: v for k, v in os.environ.items() if k in keep}
        env.update({
            "HERMES_AGENT_ROOT": str(pack.agent_root), "HERMES_CLOUD_ROOT": str(pack.cloud_root),
            "HERMES_CLOUD_RUN_DIR": str(self.run_dir), "HERMES_CLOUD_SOCKET": str(self.sock),
            "PYTHONUNBUFFERED": "1", "PYTHONDONTWRITEBYTECODE": "1", "OPT_OUT_INSTRUMENTATION": "true", "HERMES_SKIP_CONFIG_MIGRATION": "1",
        })
        return env

    def _child_env(self, pack: Pack, server_env: dict[str, str]) -> dict[str, str]:
        env = self._base_env(pack)
        env.update({k: str(v) for k, v in server_env.items()})
        port = free_port()
        tmp = env.get("TMPDIR", "/tmp")
        if is_windows():
            tmp = str(self.run_dir / "tmp")   # inside a granted root; the box cannot write the person's %TEMP%
            # VIRTUAL_ENV: upstream's Windows site-packages overlay looks there; HERMES_RUNTIME_DIR: pm's store is the
            # pack's (as the image's ENV), not %LOCALAPPDATA%\hermes, which the box cannot write.
            # HERMES_GATEWAY_LOCK_DIR: the host lock defaults to %USERPROFILE%\.local\state, outside the box.
            env.update({"TEMP": tmp, "TMP": tmp, "VIRTUAL_ENV": str(pack.agent_root / ".venv"),
                        "HERMES_RUNTIME_DIR": str(pack.agent_root / "tools"),
                        "HERMES_GATEWAY_LOCK_DIR": str(self.run_dir / "locks")})
            # The shell for upstream's file + terminal tools: the pack's busybox-w32. Git Bash (msys) cannot start in an
            # AppContainer, so a person's own HERMES_GIT_BASH_PATH would only make every tool call fail.
            if (pack.root / "shell" / "bash.exe").exists():
                env["HERMES_GIT_BASH_PATH"] = str(pack.root / "shell" / "bash.exe")
                env["HERMES_SHELL_FLAVOR"] = "busybox"   # patch p29: C:/x paths, `command cd`
        env.update({
            "HERMES_HOME": str(self.home), "HERMES_WRITE_SAFE_ROOT": os.pathsep.join([str(self.home), tmp]),
            "HERMES_PYTHON": str(pack.agent_python), "API_SERVER_ENABLED": "true", "API_SERVER_HOST": "127.0.0.1",
            "API_SERVER_PORT": str(port), "HERMES_BACKUP_ON_STOP": "0",
            "HERMES_DESKTOP_RUNNER": "1", "PYTHONPATH": str(pack.agent_root),
            # this computer's device id: a helper bound to it runs here, never "on another computer" (not a secret)
            "HERMES_RUNNER_DEVICE_ID": str(getattr(self.tokens, "device_id", None) or ""),
        })
        self.api_key = os.urandom(24).hex()
        chrome = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        if chrome.exists():
            env.setdefault("HERMES_CLOUD_CHROME", str(chrome))
        return env

    def _boot_config(self, pack: Pack) -> None:
        """What the container's cont-init does for the home: links to the managed payload, then config_init + skills."""
        h = self.home
        for d in ("workspaces", "plugins", "skills", "sessions", "memories", "logs", "files", "cache", ".hermes-cloud"):
            (h / d).mkdir(parents=True, exist_ok=True)
        for name, target in (("plugins/hermes-cloud", pack.cloud_root / "plugin"), ("plugins/vixi-memory", pack.cloud_root / "plugins" / "vixi-memory"),
                             ("SOUL.md", pack.cloud_root / "SOUL.md")):
            p = h / name
            if is_windows():
                link_windows(p, target)
                continue
            if p.is_symlink() or p.exists():
                if p.is_dir() and not p.is_symlink():
                    shutil.rmtree(p)
                else:
                    p.unlink()
            p.symlink_to(target)
        (h / ".no-bundled-skills").write_text("This profile opted out of bundled-skill seeding (Vixi AI desktop runtime).\n")
        for stale in ("gateway.pid", "processes.json"):
            (h / stale).unlink(missing_ok=True)
        env = {**self.env, "HERMES_CLOUD_BOOT_APPLIED": str(self.run_dir / "boot-applied.json")}
        out = subprocess.run([str(pack.agent_python), str(pack.cloud_root / "boot_init.py")], env=env, cwd=str(h), capture_output=True, text=True, timeout=120)
        if out.returncode != 0:
            raise RuntimeError(f"config failed: {out.stderr[-300:]}")

    def _box(self, argv: list[str], pack: Pack) -> "confine.Wrapped":
        """The gateway's box. The cloud runs the model's terminal in gVisor; here it is Seatbelt (macOS), Landlock (Linux
        5.13+, no root), bubblewrap (older Linux) or an AppContainer + Job Object (Windows, tools/appcontainer.py; always,
        whatever the confinement setting). Never unboxed: without one the runner refuses and the cloud keeps the work."""
        from hermes_node.tools import confine
        if is_windows():
            return self._box_windows(argv, pack)
        if getattr(self.cfg.policy, "terminal_confinement", "strict") != "strict":
            return confine.Wrapped(argv, "off")
        roots = [str(self.home), str(self.run_dir), str(self.sock.parent), *self.cfg.workspaces]
        policy = confine.Policy(read=[*confine.toolchain_roots(), str(pack.root)], write=[*roots, *confine.scratch_roots()], deny=[])
        return _os_box(argv, policy)

    def _box_windows(self, argv: list[str], pack: Pack) -> "confine.Wrapped":
        """Prepare (once; idempotent) the AppContainer: the write roots are the runtime home, the run dir (its tmp is the
        box's TEMP) and the person's workspaces; the pack and the toolchains are read+execute. Anything else, the node
        home with its keys included, has no ACE for the box and stays closed."""
        from hermes_node.tools import appcontainer, confine
        for d in (self.home, self.run_dir, self.run_dir / "tmp", self.run_dir / "logs"):
            d.mkdir(parents=True, exist_ok=True)
        try:
            self.box = appcontainer.Box.prepare(self.cfg.home, [str(self.home), str(self.run_dir), *self.cfg.workspaces],
                                                [str(pack.root), *confine.windows_toolchain_roots()])
        except (OSError, ValueError, AttributeError) as exc:
            raise NoSandbox(f"no sandbox on this computer ({exc})") from exc
        return confine.Wrapped(argv, "os", spawn=self.box.spawn)

    def _start_winlink(self) -> None:
        from hermes_node import winlink
        from hermes_node.tools import appcontainer
        if self.winlink is not None:
            return
        self.local_token = os.urandom(24).hex()
        self.sidecar_port = free_port()
        self.winlink = winlink.WinLink(str(self.run_dir), user_sid=appcontainer.current_user_sid(), box_sid=self.box.sid,
                                       sidecar_addr=("127.0.0.1", self.sidecar_port), token=self.local_token,
                                       gateway_pid=lambda: getattr(self.procs.get("gateway"), "pid", None))
        self.cloud_pipe, self.gw_pipe, port = self.winlink.start()
        self.env["API_SERVER_PORT"] = str(port)   # what the sidecar and _busy dial; the gateway gets its own (in-box) port
        self.gateway_port = free_port()

    def _spawn_windows(self, name: str, pack: Pack, env: dict[str, str], logs: Path) -> Any:
        """Windows: secrets on inherited handles (the child opens them with msvcrt.open_osfhandle); the gateway in the
        AppContainer (box.spawn: CreateProcessW + SECURITY_CAPABILITIES + HANDLE_LIST, in a kill-on-close job), the
        sidecar unboxed (as on macOS/Linux) in its own kill-on-close job."""
        import base64
        from hermes_node.tools import appcontainer
        if name == "gateway":
            fd = secret_pipe(self.api_key)
            try:
                h = inheritable_handle(fd)
                env.update({"VIXI_GATEWAY_KEY_FD": str(h), "VIXI_BOX_SID": self.box.sid, "VIXI_GW_PIPE": self.gw_pipe,
                            "HERMES_CLOUD_SOCKET": self.cloud_pipe, "API_SERVER_PORT": str(self.gateway_port),
                            "APPDATA": str(self.home / ".appdata" / "Roaming"), "LOCALAPPDATA": str(self.home / ".appdata" / "Local")})
                for k in ("APPDATA", "LOCALAPPDATA"):
                    Path(env[k]).mkdir(parents=True, exist_ok=True)
                box = self._box([str(pack.agent_python), "-P", str(pack.cloud_root / "hermes"), "gateway", "run", "--replace"], pack)
                assert box.spawn is not None
                return box.spawn(box.argv, env=env, cwd=str(self.home / "workspaces"), log_path=logs / "gateway.log", inherit=[h])
            finally:
                os.close(fd)
        secrets = {"HERMES_INSTANCE_TOKEN": self.env.get("HERMES_INSTANCE_TOKEN", ""), "HERMES_CLOUD_API_SERVER_KEY": self.api_key,
                   "HERMES_CLOUD_LOCAL_TOKEN": self.local_token}
        if self.hands_link is not None and self.hands_link.address:
            secrets["HERMES_LOCAL_HANDS"] = self.hands_link.address
            secrets["HERMES_LOCAL_HANDS_TOKEN"] = self.hands_link.token
        fd = secret_pipe("".join(f"{k} {base64.b64encode(v.encode()).decode()}\n" for k, v in secrets.items()))
        ev = appcontainer.new_event()
        try:
            h = inheritable_handle(fd)
            env.update({"HERMES_CLOUD_SECRETS_FD": str(h), "HERMES_CLOUD_STOP_EVENT": str(ev),
                        "HERMES_CLOUD_LOCAL_TCP": f"127.0.0.1:{self.sidecar_port}"})
            si = subprocess.STARTUPINFO()   # type: ignore[attr-defined]
            si.lpAttributeList = {"handle_list": [h, ev]}
            from hermes_node.osutil import CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW
            with open(logs / f"{name}.log", "ab") as out:
                proc = subprocess.Popen([str(pack.sidecar_python), "-m", "hermes_cloud.agent", "run"], env=env, cwd=str(self.home),
                                        stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, startupinfo=si,
                                        creationflags=CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW, close_fds=True)
            try:
                job = appcontainer.adopt(int(proc._handle))   # type: ignore[attr-defined]
            except OSError as exc:   # nested jobs need Windows 8+; the sidecar then only dies with a clean stop
                log.warning("runner: sidecar job: %s", exc)
                job = None
            return WinChild(proc, job, ev)
        except BaseException:
            appcontainer.api().CloseHandle(appcontainer.c_void_p(ev))
            raise
        finally:
            os.close(fd)

    def _spawn(self, name: str, pack: Pack) -> subprocess.Popen[bytes]:
        """Gateway: the API server key on an inherited fd (the launcher reads it, docs in rootfs/opt/hermes-cloud/hermes).
        Sidecar: its tokens as `NAME base64` lines on HERMES_CLOUD_SECRETS_FD (config.load_fd_secrets)."""
        import base64
        logs = self.run_dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        env = {k: v for k, v in self.env.items() if k not in SIDECAR_SECRETS}
        if is_windows():
            return self._spawn_windows(name, pack, env, logs)
        if name == "gateway":
            fd = secret_pipe(self.api_key)
            env["VIXI_GATEWAY_KEY_FD"] = str(fd)
            box = self._box([str(pack.agent_python), "-P", str(pack.cloud_root / "hermes"), "gateway", "run", "--replace"], pack)
            argv = box.argv
            cwd = self.home / "workspaces"
        else:
            secrets = {"HERMES_INSTANCE_TOKEN": self.env.get("HERMES_INSTANCE_TOKEN", ""), "HERMES_CLOUD_API_SERVER_KEY": self.api_key}
            if self.hands_link is not None and self.hands_link.address and os.environ.get("VIXI_LOCAL_HANDS", "1") != "0":
                # local_hands.py: tool calls to this computer skip the edge. Address + token, on the fd like the others.
                secrets["HERMES_LOCAL_HANDS"] = self.hands_link.address
                secrets["HERMES_LOCAL_HANDS_TOKEN"] = self.hands_link.token
            fd = secret_pipe("".join(f"{k} {base64.b64encode(v.encode()).decode()}\n" for k, v in secrets.items()))
            env["HERMES_CLOUD_SECRETS_FD"] = str(fd)
            argv = [str(pack.sidecar_python), "-m", "hermes_cloud.agent", "run"]
            cwd = self.home
            box = None
        try:
            with open(logs / f"{name}.log", "ab") as log_fh:
                return subprocess.Popen(argv, env=env, cwd=str(cwd), stdin=subprocess.DEVNULL, stdout=log_fh,
                                        stderr=subprocess.STDOUT, start_new_session=True, pass_fds=(fd, *(box.pass_fds if box else ())),
                                        preexec_fn=box.preexec if box else None)
        finally:
            os.close(fd)
            if box:
                box.cleanup()

    def _start_children(self, pack: Pack) -> None:
        if is_windows():
            self._start_winlink()
        self.procs["gateway"] = self._spawn("gateway", pack)
        self.procs["sidecar"] = self._spawn("sidecar", pack)

    async def _supervise(self, pack: Pack) -> None:
        restarts = 0
        exits: list[float] = []     # when children exited lately: a crash loop is many exits close together
        last_beat = 0.0
        while not self._stop.is_set() and self.status.enabled:
            await self._sleep(5)
            for name, p in list(self.procs.items()):
                if p.poll() is not None:
                    if name == "sidecar" and p.returncode == 0 and self._superseded:
                        break
                    restarts += 1
                    now = time.time()
                    exits = [t for t in exits if now - t < CRASH_LOOP_WINDOW_S] + [now]
                    log.warning("runner: %s exited %s (restart %d)", name, p.returncode, restarts)
                    if len(exits) > 5:
                        # control's placement keeps this computer off primary for a cooldown counted from `since` (reason
                        # crash_loop): the start of this burst, never an unrelated exit days ago (control would read that
                        # as a loop already over).
                        self.crash_loop = {"since": _iso(exits[0]), "count": len(exits)}
                        await self._post_facts(pack)
                        raise RuntimeError(f"{name} keeps exiting")
                    if hasattr(p, "close"):   # Windows: its job/process/event handles
                        p.close()
                    self.procs[name] = self._spawn(name, pack)
                    self._record_children(pack)
            if self._beat_now or time.monotonic() - last_beat >= HEARTBEAT_S:
                woke, self._beat_now = self._beat_now, False
                last_beat = time.monotonic()
                try:
                    r = await self._api("POST", "/v1/runner/heartbeat", json={"gen": self.gen})
                except (httpx.HTTPError, ControlError) as exc:
                    log.info("runner: heartbeat failed (%s)", exc)
                    if woke or not self._fence_open.is_set():
                        self._beat_now = True      # just woke, no network yet: keep tool calls held and ask again in 5 s
                    continue
                if r.status_code == 200:
                    self._fence(True)
                if r.status_code in (401, 403):
                    verdict, reason = await self._heartbeat_denied()
                    if verdict == "revoked":
                        await self._stop_revoked(reason)
                        return
                    if verdict == "refused":
                        # A fresh token (the refresh just proved this device is still paired) is refused too: not a
                        # revocation (a 403 device_scope, a proxy in the way), but no lease without heartbeats. Stop and
                        # claim again later; never write revoked.json for it (that would unpair a working computer).
                        log.warning("runner: heartbeat still refused with a fresh token (%s); stopping the runtime", reason)
                        await self._shutdown_children(release=True, why="refused")
                        self._set("error", reason[:200])
                        self._refused = True
                        return
                    continue
                if r.status_code == 409:
                    # The cloud (or another computer) took over: its state is newer. Stop without releasing; claim again.
                    self._fence(False)
                    self._superseded = True
                    self._set("waiting", "superseded")
                    await self._shutdown_children(release=False, why="superseded")
                    return
                await self._post_facts(pack)
                if self.role == "ineligible" and self.reason in EDGE_REASONS:
                    # Back from a network outage: control reached again, but the edge socket still waits out a backoff
                    # grown during it (placement says offline). Not a reason to give the work away: reconnect it now.
                    log.info("runner: placement says %s; reconnecting the edge before deciding", self.reason)
                    await self._await_edge()
                    await self._post_facts(pack)
                if self.role == "ineligible":
                    # e.g. battery under 20 %: give the work back (the cloud or a better computer takes it, with the turn
                    # resumed if one was running)
                    log.info("runner: no longer eligible; releasing")
                    await self._shutdown_children(release=True, why="ineligible")
                    await self._sleep(60)
                    return
                if self._handoff_to and not await asyncio.to_thread(self._busy):
                    # A better computer of the person's is ready (control's placement): hand over while idle. The state
                    # moves through the usual checkpoint; the other computer's claim then wins.
                    log.info("runner: handing over to %s", self._handoff_to)
                    await self._shutdown_children(release=True, why="handoff")
                    await self._sleep(30)
                    return
        await self._shutdown_children(release=True, why="disabled" if not self.status.enabled else "quit")

    async def _await_edge(self) -> None:
        hook = self.edge_reconnect
        if hook is None:
            await self._sleep(5)
            return
        task = asyncio.ensure_future(hook(EDGE_RECONNECT_WAIT_S))
        stop = asyncio.ensure_future(self._stop.wait())     # quitting / switched off: do not sit out the wait
        try:
            await asyncio.wait([task, stop], return_when=asyncio.FIRST_COMPLETED)
            if task.done() and not task.cancelled() and task.exception() is not None:
                log.warning("runner: edge reconnect failed: %s", task.exception())
        finally:
            for t in (task, stop):
                t.cancel()

    async def _heartbeat_denied(self) -> tuple[str | None, str]:
        """A heartbeat answered 401/403: one forced token refresh, then the heartbeat again.
        ("revoked", why) only when the token refresh itself says this device is gone (control refuses its refresh token:
        the same signal the edge path exits on); ("refused", why) when the refresh worked but the fresh token is refused
        too (the device is paired, so this is not a revocation); (None, "") when it is fine now or cannot be told yet
        (control unreachable: the next heartbeat asks again)."""
        try:
            await self.tokens.refresh(force=True)
        except Revoked as exc:
            return "revoked", str(exc) or "revoked"
        except (ControlError, httpx.HTTPError) as exc:
            log.info("runner: token refresh after a refused heartbeat failed (%s)", exc)
            return None, ""
        try:
            r = await self._api("POST", "/v1/runner/heartbeat", json={"gen": self.gen})
        except Revoked as exc:
            return "revoked", str(exc) or "revoked"
        except (httpx.HTTPError, ControlError) as exc:
            log.info("runner: heartbeat failed (%s)", exc)
            return None, ""
        if r.status_code in (401, 403):
            return "refused", f"heartbeat {r.status_code}: {self._err(r)[0]}"
        return None, ""

    async def _stop_revoked(self, reason: str) -> None:
        """This device was removed: stop the children without releasing (the device can no longer release; control takes
        the work back on its own), forget the runner token, never claim again, and tell the node."""
        log.error("runner: this device was revoked (%s); stopping the runtime", reason)
        self.revoked = reason
        await self._shutdown_children(release=False, why="revoked")
        self.env = {}            # the claim's env carries the runner token
        self.api_key = ""
        self.local_token = ""
        self._set("revoked", reason[:200])
        if self.on_revoked is not None:
            try:
                self.on_revoked(reason)
            except Exception:  # noqa: BLE001 - the runner is stopped either way
                log.exception("runner: revoked listener failed")

    def _busy(self, timeout: float = 5.0) -> bool:
        """A turn or a helper agent is running (it gets cut off: the cloud should resume it now, not at the next message)."""
        try:
            r = httpx.get(f"http://127.0.0.1:{self.env.get('API_SERVER_PORT')}/health/detailed", timeout=timeout,
                          headers={"authorization": f"Bearer {self.api_key}"})
            d = r.json() if r.status_code == 200 else {}
        except (httpx.HTTPError, ValueError):
            return True      # unknown is busy (H4): never hand over or release as idle while a turn may be running
        if r.status_code != 200:
            return True
        agents = d.get("active_agents")
        n = len(agents) if isinstance(agents, (list, dict)) else int(agents or 0)
        n = max(n, int((d.get("api_server") or {}).get("active_runs") or 0))
        bq = (((d.get("readiness") or {}).get("checks") or {}).get("background_queues") or {})
        return bool(n or bq.get("active_api_runs") or bq.get("active_delegations"))

    @staticmethod
    def _stop_windows(p: Any, limit: float) -> None:
        try:
            p.request_stop()
        except OSError:
            pass
        try:
            p.wait(limit)
        except subprocess.TimeoutExpired:
            p.kill()
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                pass
        p.close()

    @staticmethod
    def _hard_kill(p: Any) -> None:
        """SIGKILL the child's whole group (it starts its own session), or the child itself."""
        with_kill = getattr(os, "killpg", None)
        try:
            with_kill(p.pid, signal.SIGKILL) if with_kill else p.kill()
        except OSError:
            with contextlib.suppress(OSError):
                p.kill()

    # Why the agent is about to stop, told before it is signalled so the turn it cuts off says so ("you signed out",
    # "Vixi AI was updated") instead of "Vixi restarted while working". The desktop app writes `stop-reason.json` in the
    # node home right before it stops the node; the node copies the reason to the agent's home, where the gateway's next
    # start, the sidecar's supervisor and the journal read it (python/hermes_cloud stop_reason.py is the other half).
    APP_REASON_FILE = "stop-reason.json"
    AGENT_REASON_FILE = "vixi-stop-reason.json"
    APP_REASON_MAX_AGE_S = 120.0
    STOP_REASONS = ("signed_out", "app_quit", "app_restarted")
    WHY_TO_REASON = {"revoked": "signed_out"}   # the account removed this computer

    def _note_stop_reason(self, why: str) -> str | None:
        reason: str | None = None
        try:
            data = json.loads((self.cfg.home / self.APP_REASON_FILE).read_text(encoding="utf-8"))
            if (data.get("reason") in self.STOP_REASONS and -300 <= time.time() - float(data["at"]) <= self.APP_REASON_MAX_AGE_S):
                reason = str(data["reason"])
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            pass
        reason = reason or self.WHY_TO_REASON.get(why)
        if not reason:
            return None
        try:
            self.home.mkdir(parents=True, exist_ok=True)
            tmp = self.home / (self.AGENT_REASON_FILE + ".tmp")
            tmp.write_text(json.dumps({"reason": reason, "at": time.time()}), encoding="utf-8")
            os.replace(tmp, self.home / self.AGENT_REASON_FILE)
        except OSError as exc:
            log.info("runner: could not record why the agent stops (%s)", exc)
            return None
        return reason

    async def _shutdown_children(self, *, release: bool, why: str) -> None:
        if not self.procs and self.gen is None:
            return
        self._set("stopping", why)
        quick = self.stop_limit_s
        # Quitting (launchctl bootout): a hung gateway must not eat the budget before the children are even asked to stop.
        busy = await asyncio.to_thread(self._busy, 5.0 if quick is None else min(5.0, max(0.5, quick / 3))) if self.procs else False
        if busy:
            self._note_stop_reason(why)
        # Gateway first (it settles a running turn as interrupted), then the sidecar (its final checkpoint carries that).
        for name, limit in (("gateway", STOP_GATEWAY_S), ("sidecar", STOP_SIDECAR_S)):
            if quick is not None:
                limit = min(limit, quick)
            # S13-B1: the child stays in self.procs until it is dead, so child_groups() (the node's shutdown watchdog)
            # still sees it while it settles; popping it first orphaned a stubborn sidecar when that wait was cut short.
            p = self.procs.get(name)
            if not p or p.poll() is not None:
                self.procs.pop(name, None)
                if p is not None and hasattr(p, "close"):
                    p.close()
                continue
            if is_windows():
                # The stop event: the gateway's launcher writes upstream's planned-stop marker, the sidecar stops its
                # loop (final checkpoint). The job is the hard stop after the limit.
                await asyncio.to_thread(self._stop_windows, p, limit)
                self.procs.pop(name, None)
                continue
            try:
                os.killpg(p.pid, signal.SIGTERM)
            except OSError:
                p.terminate()
            try:
                await asyncio.to_thread(p.wait, limit)
            except subprocess.TimeoutExpired:
                self._hard_kill(p)
            except asyncio.CancelledError:
                # The node's own stop ran out of time (wait_for cancelled us): never leave the child behind.
                self._hard_kill(p)
                raise
            self.procs.pop(name, None)
        for p in self.procs.values():
            if p.poll() is None:
                p.kill()
        self.procs.clear()
        self._pgid_file.unlink(missing_ok=True)   # stopped cleanly: nothing left for the next node to reap
        if self.winlink is not None:
            self.winlink.close()
            self.winlink = None
        if release and self.gen is not None:
            try:
                await self._api("POST", "/v1/runner/release", json={"gen": self.gen, "resume": busy, "reason": why},
                                timeout=15 if quick is None else min(15.0, max(1.0, quick)))
            except Exception as exc:  # noqa: BLE001 - control hands back on its own after the grace
                log.info("runner: release failed (%s)", exc)
        self.gen = None
        self.status.gen = None
        self._set("off" if not self.status.enabled else "waiting", why)



# ------------------------------------------------------------------------------------------------ crash leftovers

def _cmdline(pid: int) -> str:
    try:
        if sys.platform.startswith("linux"):
            return Path(f"/proc/{pid}/cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace")
        return subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def _alive(pg: int) -> bool:
    try:
        os.killpg(pg, 0)
    except OSError:
        return False
    return True


def reap_orphans(node_home: Path, wait_s: float = 10.0) -> list[int]:
    """Stop the runner children (process groups) recorded in <node home>/runner.pgids by a node that died without
    stopping them: alive, and still running from the recorded runtime pack (a reused pid is left alone). SIGTERM, then
    SIGKILL after `wait_s`. Returns the groups that needed the SIGKILL."""
    f = node_home / "runner.pgids"
    if is_windows():
        return []
    try:
        rec = json.loads(f.read_text())
    except (OSError, ValueError):
        return []
    pack = str(rec.get("pack") or "")
    live = []
    for pg in rec.get("pgids") or []:
        if not isinstance(pg, int) or pg <= 1 or pg == os.getpgrp() or not _alive(pg):
            continue
        if pack and pack in _cmdline(pg):
            live.append(pg)
    for pg in live:
        log.warning("runner: stopping process group %s left by an earlier node (gen %s)", pg, rec.get("gen"))
        with contextlib.suppress(OSError):
            os.killpg(pg, signal.SIGTERM)
    end = time.monotonic() + wait_s
    while live and time.monotonic() < end:
        time.sleep(0.2)
        live = [pg for pg in live if _alive(pg)]
    for pg in live:
        with contextlib.suppress(OSError):
            os.killpg(pg, signal.SIGKILL)
    f.unlink(missing_ok=True)
    return live


def _iso(t: float) -> str:
    import datetime
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def forget_account_state(node_home: Path) -> list[str]:
    """Sign-out: the previous account's agent state (state.db, .pre-import, logs) and helper work must not carry over to
    the next account paired on this computer. The runtime pack (no account data) stays. Returns what was removed."""
    reap_orphans(node_home, wait_s=10.0)
    gone = []
    for name in ("runtime-home", "rt", "helpers"):
        d = node_home / name
        if d.is_symlink():
            d.unlink()
        elif d.exists():
            shutil.rmtree(d, ignore_errors=True)
        else:
            continue
        gone.append(name)
    return gone

# ------------------------------------------------------------------------------------------------ helper host hooks
# (docs/handoffs/multi-device.md: helper_host.py runs helper loops for the person's primary runner in this box)

def _sandbox_kind() -> str:
    from hermes_node.tools import confine
    return confine.sandbox_kind()


def _runner_sandbox_kind(self: DeviceRunner) -> str:
    if getattr(self.cfg.policy, "terminal_confinement", "strict") != "strict":
        return "none"       # an unboxed node never hosts helpers (they would run unconfined)
    return _sandbox_kind()


def _runner_box_helper(self: DeviceRunner, argv: list[str], pack: Pack, *, write: list[str]) -> "confine.Wrapped":
    """A helper loop's box: like the gateway's, but it may write only its work folder, the shared folders and temp."""
    from hermes_node.tools import confine
    policy = confine.Policy(read=[*confine.toolchain_roots(), str(pack.root)],
                            write=[*write, *self.cfg.workspaces, *confine.scratch_roots()], deny=[str(self.cfg.home / "runtime-home")])
    return _os_box(argv, policy)


def _os_box(argv: list[str], policy: Any) -> "confine.Wrapped":
    """Seatbelt (macOS), Landlock or bubblewrap (Linux), or NoSandbox. bubblewrap counts only when it really runs here
    (confine.bwrap_works): finding the binary is not enough, the gateway would crash-loop on a host it cannot use."""
    from hermes_node.tools import confine
    if sys.platform == "darwin":
        if not confine.sandbox_available():
            raise no_sandbox()
        return confine.Wrapped(confine.seatbelt_argv(argv, policy), "os")
    if sys.platform.startswith("linux"):
        fd = confine.landlock_ruleset(policy)
        if fd is not None:
            return confine.Wrapped(argv, "os", confine._landlock_restrict(fd), (fd,), lambda: os.close(fd))
        wrapped = confine.bwrap_argv(argv, policy)
        if wrapped:
            ok, why = confine.bwrap_works()
            if not ok:
                raise no_sandbox(f"bubblewrap cannot run here: {why}", bwrap_installed=True)
            return confine.Wrapped(wrapped, "os")
    raise no_sandbox()


DeviceRunner.sandbox_kind = _runner_sandbox_kind          # type: ignore[attr-defined]
DeviceRunner.box_helper = _runner_box_helper              # type: ignore[attr-defined]


# ------------------------------------------------------------------------------------------------ placement facts (M5)
_PERF: dict[str, Any] = {}


def perf_cores(total: int) -> int:
    """Performance cores. Apple silicon: the physical cores of every perf level that is not "Efficiency" (M1-M4 have
    Performance + Efficiency; M5 Pro/Max have "Super" + "Performance" and no efficiency cores, so perflevel0 alone
    counted 6 of 18 big cores and an 8-vCPU VM outranked the Mac it runs on). Elsewhere, or when unknown, all cores."""
    if "n" not in _PERF:
        n = None
        if sys.platform == "darwin":
            try:
                n = _apple_perf_cores(lambda name: subprocess.run(["sysctl", "-n", name], capture_output=True, text=True, timeout=3))
            except (OSError, subprocess.SubprocessError, ValueError):
                n = None
        _PERF["n"] = n
    n = _PERF["n"]
    return n if isinstance(n, int) and 0 < n <= total else total


def _apple_perf_cores(sysctl: Any) -> int | None:
    """Sum of hw.perflevel<i>.physicalcpu over the levels whose name is not Efficiency; None when unreadable."""
    def read(name: str) -> str | None:
        out = sysctl(name)
        return out.stdout.strip() if out.returncode == 0 and out.stdout.strip() else None
    levels = read("hw.nperflevels")
    count = int(levels) if levels and levels.isdigit() else 1
    n = 0
    for i in range(max(1, min(count, 8))):
        cpus = read(f"hw.perflevel{i}.physicalcpu")
        if not cpus or not cpus.isdigit():
            return None if i == 0 else (n or None)
        name = (read(f"hw.perflevel{i}.name") or "").lower()
        if i > 0 and (name.startswith("eff") or (not name and count == 2)):
            continue        # the efficiency cluster (an unnamed second level on an older OS is the E cluster)
        n += int(cpus)
    return n or None


def thermal_state() -> str:
    """macOS: "nominal" / "fair" / "serious" / "critical" from `pmset -g therm` (CPU speed limit); "unknown" otherwise
    (never a made-up "nominal"; control's facts schema needs a string and placement.ts only refuses "critical")."""
    if sys.platform != "darwin":
        return "unknown"
    try:
        out = subprocess.run(["pmset", "-g", "therm"], capture_output=True, text=True, timeout=3).stdout
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    import re as _re
    m = _re.search(r"CPU_Speed_Limit\s*=\s*(\d+)", out)
    if not m:
        return "nominal" if "No thermal warning level has been recorded" in out else "unknown"
    limit = int(m.group(1))
    return "nominal" if limit >= 100 else "fair" if limit >= 80 else "serious" if limit >= 50 else "critical"
