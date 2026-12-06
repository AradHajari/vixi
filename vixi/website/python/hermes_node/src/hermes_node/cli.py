"""`vixi-node` command line (the Vixi AI computer connector): login, run, chat, stop, workspaces, status, doctor, policy, logout.

Exit codes: 0 ok (and `run` after a revocation, so a supervisor does not respawn it; `revoked.json` in the home says so;
and `run` not paired under launchd or systemd), 1 failed, 2 not paired / bad usage / pairing code expired, 3 `refresh`: this
computer was removed, 4 `logout`: signed out here but Vixi could not be reached (`chat`: the run was stopped), 5 `run`:
another vixi-node already runs on this home, 6 `login`: this home is already paired (use `--force`), 7 `run`: this home is
paired with another Vixi cloud than the app that started it (`--expect-api` / $VIXI_EXPECT_API_URL), 130 interrupted.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import logging
import logging.handlers
import os
import signal
import sys
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from hermes_node import __version__
from hermes_node.names import prog
from hermes_node.config import DEFAULT_API, Config, broad_windows_folder, os_description
from hermes_node.control import (ACCOUNT_FILE, Control, ControlError, InsecureUrl, PairingCancelled, PairingDenied, PairingExpired, Revoked, TokenManager, is_private_address, jwt_exp, pair,
                                 require_secure_url, trust_private_hosts)
from hermes_node.server import Server, ServerError, discover, parse_origin
from hermes_node.hnp import Dispatcher
from hermes_node.keys import load_or_create
from hermes_node.approver import Approver
from hermes_node.phone_keys import PhoneKeys
from hermes_node.secretstore import delete_tokens, load_tokens
from hermes_node.local_api import LocalApi, LocalApprovals, SocketInUse, SocketPathTooLong, call_local, check_socket_path
from hermes_node.lockfile import NODE_LOCK, FileLock, node_running, read_info
from hermes_node.runtime import EXIT_REVOKED, LINK_FILE, NodeRuntime, ws_url
from hermes_node.tools.computer import Computer
from hermes_node.store import default_home, ensure_home, write_json_private


EXIT_ALREADY_RUNNING = 5   # `run`: another vixi-node holds this home
# Where a person types a code a computer shows: the same words on the web, phone, desktop app and here.
PAIR_WHERE = "Devices › Add a computer"
EXIT_ALREADY_PAIRED = 6    # `login`: this home is paired; `--force` pairs it again
EXIT_WRONG_CLOUD = 7       # `run`: paired with another cloud (prod vs staging) than the app that launched it expects
RUN_LOCK_WAIT_S = 10.0     # a node being restarted: give the old process this long to let go of the home
LOG_MAX_BYTES, LOG_BACKUPS = 5 * 1024 * 1024, 3
LOG_FILE: str | None = None   # where this process logs when it logs to a file (`doctor` of another process reads it from node.lock)


def _print(*a: Any) -> None:
    print(*a, flush=True)


# ---------------------------------------------------------------- revoked marker
# The Mac app reads this file to offer "Reconnect this Mac" (it re-pairs with the signed-in account, no terminal).
def _mark_revoked(home: Path, reason: str) -> None:
    try:
        (home / "revoked.json").write_text(json.dumps({"at": time.time(), "reason": reason[:200]}))
    except OSError:
        pass


def _clear_revoked(home: Path) -> None:
    try:
        (home / "revoked.json").unlink()
    except OSError:
        pass


# ---------------------------------------------------------------- login
def private_http_hosts(*urls: str | None) -> list[str]:
    parts = [urlsplit(u) for u in urls if u]
    return sorted({u.hostname for u in parts if u.hostname and u.scheme in ("http", "ws") and is_private_address(u.hostname)})


async def _find_server(typed: str, trust_hosts: bool, as_json: bool, transport: Any = None) -> Server | None:
    """Look the server up, show who is being trusted, and ask about hosts outside it. None: not used, nothing was sent."""
    def stop(message: str) -> None:
        _print(json.dumps({"event": "error", "code": "bad_server", "message": message}) if as_json else f"{message}. (exit 2)")

    try:
        origin = parse_origin(typed)
        found = await discover(origin, transport)
    except ServerError as e:
        stop(str(e))
        return None
    if not as_json:
        _print(f"Server: {origin}")
        if found.insecure:
            _print("  This connection is not encrypted. Use it only on a network you trust.")
    if found.other_hosts and not trust_hosts:
        hosts = ", ".join(found.other_hosts)
        if as_json or not sys.stdin.isatty():
            stop(f"{origin} also uses {hosts}: add --trust-hosts if you trust them")
            return None
        if input(f"  It also uses {hosts}. Trust them too? [y/N] ").strip().lower() not in ("y", "yes"):
            stop("The server was not changed")
            return None
    return found


async def _login(cfg: Config, api: str, name: str | None, keychain: bool, edge: str | None = None, transport: Any = None, poll_interval: float = 2.0,
                 as_json: bool = False, force: bool = False, lan_hosts: list[str] | None = None) -> int:
    """Pair this home. `as_json`: one JSON object per line on stdout ({"event":"code"|"approved"|"error", ...}) and no other
    output; the human text without it is what apps installed today read, so it does not change."""
    def say(text: str) -> None:
        if not as_json:
            _print(text)

    def emit(event: str, **fields: Any) -> None:
        if as_json:
            _print(json.dumps({"event": event, **fields}))

    def fail(code: str, message: str, text: str, rc: int) -> int:
        emit("error", code=code, message=message)
        say(text)
        return rc

    lan_hosts = lan_hosts or []
    trust_private_hosts([*cfg.lan_hosts, *lan_hosts])  # the old server too: it is signed out below
    if transport is None:
        require_secure_url(api, "API address")      # (InsecureUrl: main says "nothing was sent") before any other check
    try:
        check_socket_path(cfg.home)     # as `run` will: never pair a device in the account for a home that cannot run
    except SocketPathTooLong as e:
        return fail("home_too_long", str(e), f"{e}. (exit 2)", 2)

    # Already paired (and not marked revoked): pairing again would leave a second device for this computer in the account.
    old = load_tokens(cfg.home, cfg.use_keychain)
    if old and not (cfg.home / "revoked.json").exists():
        if not force:
            msg = (f"This computer is already connected to Vixi AI as {cfg.name!r} (device {old.get('deviceId')}). "
                   f"To connect it again, run `{prog()} login --force`: that signs the current connection out first.")
            return fail("already_paired", msg, msg, EXIT_ALREADY_PAIRED)
        if node_running(cfg.home):
            msg = f"The Vixi AI helper is running on this computer. Stop it first, then run `{prog()} login --force` again."
            return fail("node_running", msg, msg, EXIT_ALREADY_RUNNING)
        say("Signing the current connection out first.")
        await _logout(cfg, quiet=True)
    _forget_leftover_agent_state(cfg)

    trust_private_hosts(lan_hosts)
    cfg.lan_hosts = lan_hosts
    cfg.api_url = api.rstrip("/")
    if name:
        cfg.name = name
    cfg.use_keychain = keychain
    ensure_home(cfg.home)
    key = load_or_create(cfg.home, use_keychain=cfg.use_keychain)
    control = Control(cfg.api_url, transport=transport)
    try:
        web_url = None
        if edge:
            cfg.edge_url = edge.rstrip("/")
        else:
            c = await control.config()
            cfg.edge_url = (c.get("edgeUrl") or "").rstrip("/") or None
            web_url = c.get("webUrl") if isinstance(c.get("webUrl"), str) else None
        if cfg.edge_url and cfg.edge_url.startswith(("ws://", "wss://")):
            cfg.edge_url = "http" + cfg.edge_url[2:]  # sessions use it over http(s); ws_url() turns it back
        if cfg.edge_url and transport is None:
            require_secure_url(cfg.edge_url, "edge address")  # before it is saved or a pairing code is asked for
        cfg.save()

        def show(start: dict[str, Any]) -> None:
            code = start["code"]
            expires = int(start.get("expiresIn", 600))
            emit("code", code=code, url=start.get("url") or web_url, expiresIn=expires, pairingId=start.get("pairingId"))
            # One wording on every surface (PAIR_WHERE in packages/client/src/pairing.ts). "code " appears once: older
            # desktop apps read the code after it.
            say(f"Approve in Vixi AI: {PAIR_WHERE} → code {code}")
            if web_url:
                say(f"  Or open {web_url.rstrip('/')}/app/devices?pair={code}")
            say(f"  Expires in {expires // 60} min. Waiting for approval… (Ctrl-C cancels the code)")

        # SIGTERM (the desktop app's Cancel ends this login that way) withdraws the code like Ctrl-C does.
        task = asyncio.current_task()
        loop = asyncio.get_running_loop()
        try:
            if task is not None:
                loop.add_signal_handler(signal.SIGTERM, task.cancel)
        except (NotImplementedError, RuntimeError, ValueError):
            task = None     # Windows / not the main thread: the app withdraws the code itself
        try:
            tokens = await pair(control, key, cfg.name, os_description(), show, interval_s=poll_interval)
        finally:
            if task is not None:
                with contextlib.suppress(Exception):
                    loop.remove_signal_handler(signal.SIGTERM)
        TokenManager.save_new(cfg.home, tokens["deviceId"], tokens["accessToken"], tokens["refreshToken"], cfg.use_keychain)
        _clear_revoked(cfg.home)
        by = tokens.get("approvedBy")
        _save_account(cfg.home, by)
        emit("approved", deviceId=tokens["deviceId"], **({"approvedBy": by} if by else {}))
        say(f"Paired as {cfg.name!r} (device {tokens['deviceId']}). Start it with: {prog()} run")
        if by:
            say(f"Connected to {by['email']}. Not you? Run `{prog()} logout`.")
        if not cfg.workspaces:
            say(f"No workspaces allowed yet. Add one with: {prog()} workspaces add <path>")
        return 0
    except PairingDenied as e:
        return fail("denied", str(e), str(e), 2)
    except PairingExpired as e:
        return fail("expired", str(e), str(e), 2)
    except PairingCancelled as e:
        return fail("cancelled", str(e), str(e), 130)
    except ControlError as e:
        return fail(e.code, e.message, f"Pairing failed: {e.code}: {e.message}", 1)
    except httpx.HTTPError as e:
        msg = f"Vixi could not be reached ({type(e).__name__}). Check the internet connection and try again."
        return fail("unreachable", msg, f"Pairing failed: unreachable: {msg}", 1)
    finally:
        await control.aclose()


def _save_account(home: Path, by: dict[str, Any] | None) -> None:
    """`<home>/account.json`: which account approved this computer (email masked by the server), for `status` and the apps."""
    path = home / ACCOUNT_FILE
    if not by:
        with contextlib.suppress(OSError):
            path.unlink()
        return
    with contextlib.suppress(OSError):
        write_json_private(path, {"approvedBy": {k: by[k] for k in ("email", "name") if isinstance(by.get(k), str)}, "at": int(time.time())})


def _account(home: Path) -> dict[str, Any] | None:
    try:
        v = json.loads((home / ACCOUNT_FILE).read_text()).get("approvedBy")
    except (OSError, ValueError, AttributeError):
        return None
    return v if isinstance(v, dict) else None


# ---------------------------------------------------------------- run
async def _phone_keys(control: Control, tokens: TokenManager) -> list[dict[str, Any]]:
    return await control.payment_keys(await tokens.access_token())


def _runner_wanted() -> bool:
    if os.environ.get("HERMES_NODE_RUNNER") == "0":
        return False
    if os.environ.get("VIXI_LOCAL_RUNNER") == "1":
        return True
    # The desktop app starts the node (supervisor.rs, or the LaunchAgent it installs) with VIXI_APP_VERSION set.
    return bool(os.environ.get("VIXI_APP_VERSION"))


def wrong_cloud(cfg: Config, expect_api: str | None) -> str | None:
    """The message when this home was paired with another cloud than `expect_api` (a staging build launching a node
    whose home holds production tokens, or the reverse); None when it matches or nothing is expected."""
    want = (expect_api or "").strip().rstrip("/")
    have = (cfg.api_url or "").rstrip("/")
    if not want or not have or want.lower() == have.lower():     # scheme and host are case-insensitive
        return None
    return (f"This computer is connected to another Vixi ({have}) than this app uses ({want}). "
            f"Connect it again from the app (or run `{prog()} login --force --api {want}`).")


# ---------------------------------------------------------------- supervised run: never spin when not paired
AGENT_LABEL = "dev.tavix.node"          # the macOS LaunchAgent (apps/desktop helper_mac.rs, the Swift Mac app)
PAIRING_POLL_S = 15.0


def supervised() -> bool:
    """True when a supervisor restarts `run` when it exits non-zero: launchd (XPC_SERVICE_NAME is the job label), systemd
    (INVOCATION_ID), or anything that says so with VIXI_NODE_SUPERVISED=1 (the desktop apps' launchers)."""
    if os.environ.get("VIXI_NODE_SUPERVISED", "").strip() in ("1", "true", "yes"):
        return True
    if os.environ.get("XPC_SERVICE_NAME", "") == AGENT_LABEL:
        return True
    return bool(os.environ.get("INVOCATION_ID"))


def paired_to_run(cfg: Config) -> bool:
    """Paired and not marked revoked: what `run` needs to connect. Reads only local state (no network)."""
    if not cfg.api_url or (cfg.home / "revoked.json").exists():
        return False
    try:
        return bool(load_tokens(cfg.home, cfg.use_keychain))
    except Exception:  # noqa: BLE001 - an unreadable store is "not paired" here; `run` reports it
        return False


def wait_for_pairing(home: Path, poll_s: float | None = None, sleep: Any = time.sleep, max_polls: int | None = None) -> Config | None:
    """Idle (no network, one local check every `poll_s`) until this home is paired again; returns its fresh Config. None when
    `max_polls` ran out (tests). SIGTERM (launchctl bootout, systemctl stop) ends the process as usual."""
    poll = PAIRING_POLL_S if poll_s is None else poll_s
    logging.warning("not paired (or removed from the account): waiting for `%s login` instead of exiting", prog())
    n = 0
    while max_polls is None or n < max_polls:
        n += 1
        sleep(poll)
        cfg = Config.load(home)
        if paired_to_run(cfg):
            logging.info("paired again: starting")
            return cfg
    return None


def stop_supervisor(home: Path, run: Any = None) -> bool:
    """Sign-out on macOS: boot out the LaunchAgent dev.tavix.node that runs `run` for this home, so a signed-out or revoked
    Mac does not keep a node under launchd (the app loads it again at sign-in). Only an agent whose command line names this
    home. Linux/Windows: nothing to stop; their supervised node waits idle for pairing (`wait_for_pairing`)."""
    if sys.platform != "darwin":
        return False
    import subprocess
    run = run or (lambda cmd: subprocess.run(cmd, capture_output=True, timeout=15).returncode == 0)
    try:
        plist = Path.home() / "Library" / "LaunchAgents" / f"{AGENT_LABEL}.plist"
        text = plist.read_text(errors="replace") if plist.exists() else ""
        if not text or not any(f"<string>{h}</string>" in text for h in {str(home), str(home.resolve())}):
            return False
        return bool(run(["/bin/launchctl", "bootout", f"gui/{os.getuid()}/{AGENT_LABEL}"]))
    except Exception:  # noqa: BLE001 - signing out must not fail on this
        return False


def _supervised() -> bool:
    """Started by a service manager that restarts a failed node: launchd (the Mac app's LaunchAgent, KeepAlive on a
    non-zero exit, every 10 s; XPC_SERVICE_NAME is the job's label, "0" or "application.*" in a terminal or an app),
    systemd (INVOCATION_ID, without a terminal) or a supervisor that says so ($VIXI_NODE_SUPERVISED=1). Not the desktop
    app's own supervisor (supervisor.rs): it reads exit 2 as "not paired"."""
    if os.environ.get("VIXI_NODE_SUPERVISED") == "1":
        return True
    xpc = os.environ.get("XPC_SERVICE_NAME", "")
    if sys.platform == "darwin" and xpc not in ("", "0") and not xpc.startswith("application."):
        return True
    try:
        tty = sys.stdin is not None and sys.stdin.isatty()
    except (OSError, ValueError):
        tty = False
    return bool(os.environ.get("INVOCATION_ID")) and not tty


def _not_paired() -> int:
    """`run` on a home with no pairing: exit 2 for a person at a terminal; 0 under a service manager, which would otherwise
    start it again (a full start with the computer-control checks) every 10 s until someone pairs this computer. (`main`
    first waits idle for pairing when `supervised()`; this covers the rest, e.g. tokens gone after that check.)"""
    _print(f"Not paired. Run: {prog()} login")
    if _supervised():
        logging.warning("not paired: exiting cleanly so the service manager does not restart this node")
        return 0
    return 2


# S13-B1: `launchctl bootout` (sign-out, the app's Stop helper, an update) sends SIGTERM and SIGKILLs the node when the
# job's exit timeout runs out: measured 5 s with no ExitTimeOut key (not the documented 20 s), 14 s budget honoured with
# ExitTimeOut 20 (qa-archive/phase1-r2/r2-agent/b1-launchd/). The children (the agent runtime and helper loops) each run
# in their own session, so that SIGKILL left them behind under launchd (ppid 1). Now: the node finishes within
# SHUTDOWN_BUDGET_S (each child gets CHILD_STOP_S to settle, a watchdog kills every child group and exits when the budget
# runs out, a second SIGTERM / Ctrl+C does that at once), and at the first signal a tiny detached reaper (/bin/sh) is
# started that SIGKILLs those groups the moment the node is gone, however it went (launchd's SIGKILL included).
SHUTDOWN_BUDGET_S = 14.0
CHILD_STOP_S = 5.0

# $1 node pid, $2 polls (0.2 s each) before giving up on waiting, then the process groups. Waits for the node to exit
# (or the budget plus a margin), then SIGKILLs what is left of those groups; a group already gone is a no-op.
_REAPER_SH = (
    'p=$1; n=$2; shift 2; i=0; '
    'while kill -0 "$p" 2>/dev/null && [ "$i" -lt "$n" ]; do sleep 0.2; i=$((i+1)); done; '
    'for g in "$@"; do kill -KILL -- "-$g" 2>/dev/null; done'
)


def _spawn_reaper(groups: list[int], budget_s: float) -> Any:
    """The detached reaper (POSIX): in its own session, so the launchd job's own kill does not take it with the node."""
    if sys.platform == "win32" or not groups or not os.path.exists("/bin/sh"):
        return None
    import subprocess
    try:
        return subprocess.Popen(["/bin/sh", "-c", _REAPER_SH, "vixi-node-reaper", str(os.getpid()),
                                 str(int((budget_s + 3) * 5)), *(str(g) for g in groups)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                start_new_session=True, close_fds=True)
    except OSError as e:
        logging.warning("could not start the shutdown reaper: %s", e)
        return None


class Shutdown:
    """The node's stop: graceful first (`stop`), bounded by a watchdog thread that cannot be blocked by the event loop."""

    def __init__(self, stop: Any, runner: Any, helpers: Any, budget_s: float = SHUTDOWN_BUDGET_S,
                 exit_fn: Any = None, kill_fn: Any = None, reaper_fn: Any = None) -> None:
        self._stop, self._runner, self._helpers = stop, runner, helpers
        self.budget_s = budget_s
        self.started: float | None = None
        self._finished = threading.Event()
        self._exit = exit_fn or (lambda code: os._exit(code))
        self._kill = kill_fn or _kill_group
        self._reaper = reaper_fn or _spawn_reaper

    def left(self, cap: float) -> float:
        """Seconds a step may take: `cap` while not quitting, else what remains of the budget (at least a little)."""
        if self.started is None:
            return cap
        return max(0.5, min(cap, self.budget_s - (time.monotonic() - self.started) - 1.0))

    def signal(self) -> None:
        if self.started is None:
            self.started = time.monotonic()
            logging.info("stopping (signal); at most %.0f s", self.budget_s)
            try:
                self._reaper(self.groups(), self.budget_s)
            except Exception as e:  # noqa: BLE001 - the watchdog is still there
                logging.warning("shutdown reaper: %s", e)
            r = self._runner()
            if r is not None:
                r.stop(limit_s=CHILD_STOP_S)
            self._stop()
            threading.Thread(target=self._watchdog, name="vixi-node-shutdown", daemon=True).start()
        else:
            logging.warning("second stop signal: stopping now")
            self.force()

    def _watchdog(self) -> None:
        if not self._finished.wait(self.budget_s):
            logging.warning("shutdown took longer than %.0f s: stopping what is left and exiting", self.budget_s)
            self.force()

    def groups(self) -> list[int]:
        out: list[int] = []
        for src in (self._runner(), self._helpers()):
            fn = getattr(src, "child_groups", None)
            if callable(fn):
                try:
                    out.extend(fn())
                except Exception:  # noqa: BLE001
                    pass
        return out

    def force(self) -> None:
        for pg in self.groups():
            self._kill(pg)
        self._exit(0)

    def done(self) -> None:
        self._finished.set()


def _kill_group(pg: int) -> None:
    if sys.platform == "win32" or pg <= 1:
        return
    with contextlib.suppress(OSError):
        os.killpg(pg, signal.SIGKILL)


async def _run(cfg: Config, expect_api: str | None = None) -> int:
    if not cfg.api_url:
        return _not_paired()
    mismatch = wrong_cloud(cfg, expect_api)
    if mismatch:
        # Never run with the other cloud's tokens: refuse (state wrong_cloud) and let the person re-pair.
        logging.error("wrong_cloud: %s", mismatch)
        _print(f"{mismatch} (exit {EXIT_WRONG_CLOUD})")
        return EXIT_WRONG_CLOUD
    if not cfg.edge_url:
        _print("No edge URL configured (set it with --edge or re-run login).")
        return 2
    key = load_or_create(cfg.home, use_keychain=cfg.use_keychain)
    control = Control(cfg.api_url)
    tokens = TokenManager(cfg.home, control, key, use_keychain=cfg.use_keychain)
    if not tokens.tokens:
        await control.aclose()
        return _not_paired()

    # One node per home: a second one would take the first one's control socket and both would fight over the connection.
    lock = FileLock(cfg.home / NODE_LOCK)
    try:
        if not await asyncio.to_thread(lock.acquire, RUN_LOCK_WAIT_S):
            pid = read_info(cfg.home / NODE_LOCK).get("pid")
            _print(f"Vixi AI is already running for this folder ({cfg.home}){f', process {pid}' if pid else ''}. "
                   f"Stop that one first, or give this one its own folder with --home. (exit {EXIT_ALREADY_RUNNING})")
            await control.aclose()
            return EXIT_ALREADY_RUNNING
        lock.write_info({"pid": os.getpid(), "started": int(time.time()), "version": __version__, "log": LOG_FILE})
    except OSError as e:
        logging.warning("could not take %s (%s); running without it", NODE_LOCK, type(e).__name__)

    rt: NodeRuntime | None = None

    def event(kind: str, data: dict[str, Any]) -> None:
        """Every runtime event goes to the log, so a launchd-run node can be understood afterwards."""
        if kind == "revoked":
            _mark_revoked(cfg.home, str(data.get("reason", "")))
        elif kind in ("registered", "connected"):
            _clear_revoked(cfg.home)
        elif kind == "wake" and runner is not None:
            runner.on_wake()      # H1: the runner checks its lease at once and holds this computer's tool calls till then
        if kind == "tool":
            logging.info("tool %s %s ok=%s", data.get("tool"), data.get("call_id"), data.get("ok"))
            return
        if kind in ("error", "closed", "rejected") and rt is not None and rt.dispatcher.running:
            data = {**data, "calls": sorted(rt.dispatcher.running)}      # what was running when it went wrong
        level = logging.WARNING if kind in ("error", "calls_abandoned", "rejected", "register_failed", "revoked") else logging.INFO
        logging.log(level, "%s %s", kind, json.dumps(data, default=str)[:300 if kind == "registered" else 2000])

    approvals = LocalApprovals()
    approvals.phone_keys = PhoneKeys(lambda: _phone_keys(control, tokens))
    approvals.device_id = lambda: tokens.device_id
    computer = Computer(cfg.home, approval=approvals.ask, folders=lambda: list(cfg.workspaces))   # Vixi's desktops share these folders
    approver = Approver(cfg.home, cfg.node_id, required=cfg.policy.require_signed_approvals)
    api = LocalApi(cfg.home, computer, approvals, info={"version": __version__, "node_id": cfg.node_id, "name": cfg.name}, approver=approver, config=cfg)
    try:
        await api.start()
    except SocketInUse as e:
        _print(f"{e}. Stop that one first. (exit {EXIT_ALREADY_RUNNING})")
        lock.release()
        await control.aclose()
        return EXIT_ALREADY_RUNNING
    except SocketPathTooLong as e:
        _print(f"{e}. (exit 2)")
        lock.release()
        await control.aclose()
        return 2
    rt = NodeRuntime(cfg.edge_url, tokens, Dispatcher(cfg, notify=None, computer=computer, approvals=approvals), on_event=event)  # type: ignore[arg-type]
    approvals.remote = rt  # computer approvals also go to the user's phone (first answer wins)
    api.dispatcher = rt.dispatcher
    api.on_change = lambda refresh: rt.request_register(refresh_computer=refresh)
    loop = asyncio.get_running_loop()
    runner = None
    shutdown = Shutdown(rt.stop, lambda: runner, lambda: getattr(rt.dispatcher, "helpers", None))
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, shutdown.signal)
        except NotImplementedError:  # pragma: no cover - Windows: no loop signal handlers
            pass
    if sys.platform == "win32":
        # Ctrl+C / CTRL_BREAK (a parent that started us with CREATE_NEW_PROCESS_GROUP) is the graceful stop: the runner
        # releases and checkpoints like SIGTERM elsewhere. A job kill (the desktop app's stop today) cannot be caught.
        for sig in (signal.SIGINT, getattr(signal, "SIGBREAK", None)):
            if sig is not None:
                signal.signal(sig, lambda *_: loop.call_soon_threadsafe(shutdown.signal))
    logging.info("%s %s: node %s, %d workspace(s), edge %s", prog(), __version__, cfg.node_id, len(cfg.workspaces), cfg.edge_url)
    # The user's agent on this computer (docs/perf/on-device-offload.md). Off for nodes started outside the desktop app
    # (a headless Linux service) unless VIXI_LOCAL_RUNNER=1, and when HERMES_NODE_RUNNER=0.
    runner_task = None
    hands_link = None
    if _runner_wanted():
        from hermes_node.local_hands import LocalHandsServer
        from hermes_node.runner import DeviceRunner
        # The runner's sidecar reaches this node directly for tool calls to this computer (no edge round trip).
        hands_link = LocalHandsServer(cfg.home, rt.on_local_frame, lambda: tokens.device_id, on_connect=rt.on_local_connect)
        try:
            await hands_link.start()
        except OSError as e:
            logging.warning("local hands link unavailable (%s); tool calls use the edge", e)
            hands_link = None
        runner = DeviceRunner(cfg, tokens, hands_link=hands_link)
        runner.on_revoked = rt.revoke      # a heartbeat refused after a refresh: stop like an edge 4003 (revoked.json)
        runner.edge_reconnect = rt.reconnect_and_wait     # placement "offline" after an outage: reconnect, do not release
        rt.local_gate = runner.local_gate                 # after a wake: this computer's own tool calls wait for the lease check
        api.runner = runner
        from hermes_node.helper_host import HelperHost
        # Helper loops for the person's primary runner when it is elsewhere (another computer or the cloud).
        rt.dispatcher.helpers = HelperHost(runner, rt.request, rt._notify, room=rt.drain_room)
        rt.on_registered = rt.dispatcher.helpers.on_reconnect
        rt.on_disconnected = rt.dispatcher.helpers.on_disconnect
        runner_task = asyncio.create_task(runner.run_forever())
    coding_stop = asyncio.Event()
    from hermes_node import coding_sync
    from hermes_node.coders import registry as _coder_registry
    _coder_registry.set_assist(_coder_registry.control_assist(cfg.api_url, tokens.access_token))
    coding_task = asyncio.create_task(coding_sync.sync_loop(cfg.api_url, tokens.access_token, cfg.name, stop=coding_stop))
    try:
        return await rt.run_forever()
    finally:
        coding_stop.set()
        coding_task.cancel()
        quitting = shutdown.started is not None
        if runner and runner_task:
            runner.stop(limit_s=CHILD_STOP_S if quitting else None)
            try:
                await asyncio.wait_for(runner_task, timeout=shutdown.left(90))
            except (asyncio.TimeoutError, Exception):  # noqa: BLE001
                logging.warning("runner did not stop in time")
        if hands_link:
            await hands_link.close()
        helpers_ = getattr(rt.dispatcher, "helpers", None)
        if quitting and not rt._revoked and helpers_ is not None:
            # S13-B1: the helper loops run in their own sessions, so nothing else ends them when the node quits; they were
            # left behind under launchd (ppid 1) after `launchctl bootout`.
            try:
                await asyncio.wait_for(helpers_.stop_all(), timeout=shutdown.left(CHILD_STOP_S))
            except Exception as e:  # noqa: BLE001 - the watchdog still kills what is left
                logging.warning("helpers did not stop in time: %s", e)
        if rt._revoked:
            # Removed from the account (edge 4003, a refused refresh after a sign-out while running, the runner's
            # heartbeat): that account's agent state must not outlive it here (the next login may be another account's).
            from hermes_node.runner import forget_account_state
            helpers = getattr(rt.dispatcher, "helpers", None)
            if helpers is not None:     # its helper loops run in <home>/helpers, in their own sessions: stop them first
                try:
                    await asyncio.wait_for(helpers.stop_all(), timeout=20)
                except Exception as e:  # noqa: BLE001 - the wipe below still runs
                    logging.warning("revoked: helpers did not stop cleanly: %s", e)
            try:
                gone = await asyncio.to_thread(forget_account_state, cfg.home)
                if gone:
                    logging.info("revoked: removed %s", ", ".join(gone))
            except OSError as e:
                logging.warning("revoked: could not remove the agent state: %s", e)
        await api.close()                       # first: a restarted node may already be starting with its own socket
        lock.release()                          # ... and is waiting for the home (RUN_LOCK_WAIT_S)
        try:                                    # then the slow part (Vixi's desktops shut down cleanly, bounded)
            await asyncio.wait_for(computer.emergency_stop_driver(), timeout=shutdown.left(90))
        except asyncio.TimeoutError:
            logging.warning("computer control did not stop in time")
        await control.aclose()
        if not quitting:
            shutdown.done()
        # Quitting: the watchdog stays armed past _run on purpose. asyncio.run's executor shutdown and the interpreter's
        # thread joins come after this, so the budget bounds the whole process, not just _run (a daemon thread: a clean
        # exit ends it).


# ---------------------------------------------------------------- status / logout
def link_info(home: Path, tok: dict[str, Any] | None) -> dict[str, Any]:
    """The connection state for `status --json` (`link`): what the running node last wrote to `<home>/link.json`, checked
    against whether a node is really running (a crashed node cannot update its file)."""
    path = home / LINK_FILE
    try:
        link = json.loads(path.read_text())
        age = max(0.0, time.time() - path.stat().st_mtime)
    except (OSError, ValueError):
        link, age = {}, 0.0
    if not isinstance(link, dict):
        link = {}
    exp = jwt_exp(str((tok or {}).get("accessToken", "")))
    out = {"state": "stopped", "since": int(time.time() - age), "registered": False, "instance_status": None, "last_close_code": None,
           "last_error": None, "next_retry_s": None, "token_seconds_left": round(exp - time.time()) if exp else 0}
    out.update({k: link[k] for k in out if k in link})
    if node_running(home):
        if isinstance(link.get("token_seconds_left"), (int, float)):
            out["token_seconds_left"] = round(link["token_seconds_left"] - age)     # the node knows the server's clock
    else:
        revoked = (home / "revoked.json").exists()
        if out["state"] not in ("stopped", "revoked") or (revoked and out["state"] != "revoked"):
            out["since"] = int(time.time() - age)
        out.update(state="revoked" if revoked else "stopped", registered=False, next_retry_s=None)
    return out


async def _runner_status(home: Path) -> dict[str, Any] | None:
    """The running node's on-device runner (state + detail, e.g. why it cannot run here); None when no node runs."""
    if not node_running(home):
        return None
    got = await call_local(home, "runner.status", timeout=3.0)
    res = got.get("result") if got and got.get("ok") else None
    return {k: res.get(k) for k in ("enabled", "state", "detail", "role")} if isinstance(res, dict) else None


async def _status(cfg: Config, as_json: bool) -> int:
    from hermes_node.tools.coder import coder_caps, detect

    tok = load_tokens(cfg.home, cfg.use_keychain)
    coders = await detect()
    info = {
        "version": __version__, "home": str(cfg.home), "api": cfg.api_url, "edge": cfg.edge_url,
        "name": cfg.name, "node_id": cfg.node_id, "paired": bool(tok), "device_id": (tok or {}).get("deviceId"),
        "workspaces": cfg.workspaces, "policy": {"require_local_approval": cfg.policy.require_local_approval},
        "coders": {k: {kk: v.get(kk) for kk in ("installed", "version", "logged_in", "auth_method")} for k, v in coders.items()},
        "coder_caps": coder_caps(coders), "browsers": cfg.browsers,
        "link": link_info(cfg.home, tok),
        "runner": await _runner_status(cfg.home),
        "approved_by": _account(cfg.home) if tok else None,
    }
    if as_json:
        _print(json.dumps(info, indent=2))
    else:
        _print(f"{prog()} {__version__}  ({cfg.home})")
        _print(f"  paired:     {'yes, device ' + info['device_id'] if tok else 'no'}")
        if info["approved_by"]:
            _print(f"  account:    {info['approved_by'].get('email')}")
        link = info["link"]
        extra = ", registered" if link["registered"] else (f", last error {link['last_error']}" if link["last_error"] else "")
        _print(f"  connection: {link['state']}{extra}")
        rs = info["runner"]
        if rs is not None:
            _print(f"  runner:     {rs.get('state')}{' (' + str(rs['detail']) + ')' if rs.get('detail') else ''}"
                   f"{'' if rs.get('enabled', True) else ', switched off'}")
        _print(f"  api / edge: {cfg.api_url or '-'} / {cfg.edge_url or '-'}")
        _print(f"  name:       {cfg.name}   node_id {cfg.node_id}")
        _print(f"  workspaces: {', '.join(cfg.workspaces) or '(none)'}")
        _print(f"  local approval for terminal: {'on' if cfg.policy.require_local_approval else 'off'}")
        _print(f"  browser control: {', '.join(cfg.browsers) or 'off'} (details: {prog()} browser status)")
        for k, v in info["coders"].items():
            state = "not installed" if not v["installed"] else f"v{v['version']} {'signed in' if v['logged_in'] else 'not signed in'}"
            _print(f"  {k}: {state}")
    return 0


# ---------------------------------------------------------------- doctor
DOCTOR_LOG_LINES = 50


def _tail(path: Path, n: int) -> list[str]:
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - 256 * 1024))
            return f.read().decode("utf-8", "replace").splitlines()[-n:]
    except OSError:
        return []


def _log_path(home: Path) -> Path | None:
    """The running (or last) node's log: the path it left in node.lock, else the usual places."""
    noted = read_info(home / NODE_LOCK).get("log")
    for c in ([Path(noted)] if isinstance(noted, str) and noted else []) + [home / "logs" / "node.log", home / "node.log",
                                                                           home.parent / "logs" / "node.log"]:
        if c.is_file():
            return c
    return None


async def _reach(url: str) -> list[tuple[str, bool, str]]:
    """DNS, then TLS (for an https URL), to the host of `url`."""
    import socket
    import ssl
    from urllib.parse import urlsplit

    u = urlsplit(url)
    host, tls = u.hostname or "", u.scheme in ("https", "wss")
    port = u.port or (443 if tls else 80)
    try:
        infos = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM), 10)
        out = [("dns", True, f"{host} is {infos[0][4][0]}")]
    except (OSError, asyncio.TimeoutError) as e:
        return [("dns", False, f"{host} could not be looked up ({type(e).__name__})")]
    try:
        _, w = await asyncio.wait_for(asyncio.open_connection(host, port, ssl=ssl.create_default_context() if tls else None,
                                                              server_hostname=host if tls else None), 10)
        ver = w.get_extra_info("ssl_object").version() if tls else "not https: no TLS to check"
        w.close()
        out.append(("tls", True, f"{host}:{port} {ver}"))
    except (OSError, asyncio.TimeoutError, ssl.SSLError) as e:
        out.append(("tls", False, f"{host}:{port} {type(e).__name__}: {str(e)[:120]}"))
    return out


async def _socket_ping(home: Path) -> bool:
    try:
        if (home / "node.endpoint").is_file():      # Windows: loopback TCP
            ep = json.loads((home / "node.endpoint").read_text())
            r, w = await asyncio.wait_for(asyncio.open_connection(ep["host"], int(ep["port"])), 2)
        else:
            r, w = await asyncio.wait_for(asyncio.open_unix_connection(str(home / "node.sock")), 2)
        try:
            w.write(b'{"id":1,"op":"ping"}\n')
            await w.drain()
            return bool(json.loads(await asyncio.wait_for(r.readline(), 2)).get("ok"))
        finally:
            w.close()
    except (OSError, ValueError, KeyError, asyncio.TimeoutError, AttributeError, NotImplementedError):
        return False


async def _doctor(cfg: Config, as_json: bool, transport: Any = None, connect_ws: Any = None) -> int:
    """Check, step by step, everything `run` needs. Plain `PASS` / `FAIL` lines (or one JSON object with `--json`);
    exit 0 when every check passed, 1 otherwise. Reads only, except that an expired access token is refreshed (as `run` does)."""
    from email.utils import parsedate_to_datetime

    from websockets.asyncio.client import connect

    checks: list[dict[str, Any]] = []

    def add(name: str, ok: bool, detail: str) -> None:
        checks.append({"check": name, "ok": bool(ok), "detail": detail})

    home = cfg.home
    tok = load_tokens(home, cfg.use_keychain)
    add("paired", bool(tok) and bool(cfg.api_url) and bool(cfg.edge_url),
        f"device {tok.get('deviceId')} in {home}" if tok else f"not paired in {home}; run `{prog()} login`")
    for label, url in (("api", cfg.api_url), ("edge", cfg.edge_url)):
        if not url:
            add(f"{label}.dns", False, "no URL saved; run login")
            continue
        for step, ok, detail in await _reach(url):
            add(f"{label}.{step}", ok, detail)

    # clock: the refresh signature is refused when this computer's clock is more than about two minutes off
    control = Control(cfg.api_url, transport=transport) if cfg.api_url else None
    access: str | None = None
    try:
        if control is not None:
            try:
                r = await control._http.get("/v1/config")
                server = parsedate_to_datetime(r.headers["date"]).timestamp()
                off = time.time() - server
                add("clock", abs(off) <= 90, f"this computer's clock is {abs(off):.0f} s {'ahead of' if off > 0 else 'behind'} Vixi's"
                    + ("" if abs(off) <= 90 else "; set the date and time automatically"))
            except (httpx.HTTPError, KeyError, ValueError, TypeError) as e:
                add("clock", False, f"could not ask Vixi for the time ({type(e).__name__})")
            if tok:
                tm = TokenManager(home, control, load_or_create(home, use_keychain=cfg.use_keychain), use_keychain=cfg.use_keychain)
                try:
                    access = await tm.access_token()
                    await control.payment_keys(access)      # any signed-in call: proves the server accepts the token
                    add("token", True, f"accepted; valid for {int(tm.seconds_left())} s")
                except Revoked as e:
                    add("token", False, f"this computer was removed from the account ({e}); run `{prog()} login`")
                except ControlError as e:
                    add("token", e.status not in (0, 401, 403), f"{e.status} {e.code}: {e.message}")
                except (httpx.HTTPError, OSError) as e:
                    add("token", False, f"could not be checked ({type(e).__name__})")
            else:
                add("token", False, "no tokens stored")
    finally:
        if control is not None:
            await control.aclose()

    if cfg.edge_url and access:
        try:
            async with (connect_ws or connect)(ws_url(cfg.edge_url), subprotocols=["bearer", access], open_timeout=15, close_timeout=3):
                add("websocket", True, f"{ws_url(cfg.edge_url)} accepted the connection")
        except Exception as e:  # noqa: BLE001 - whatever stops the upgrade is the finding
            status = getattr(getattr(e, "response", None), "status_code", None)
            add("websocket", False, f"{ws_url(cfg.edge_url)} refused: {f'HTTP {status}' if status else type(e).__name__}")
    else:
        add("websocket", False, "not tried (needs an edge URL and an accepted token)")

    # the local control socket: who owns it, and does the owner answer
    running, info = node_running(home), read_info(home / NODE_LOCK)
    answers = await _socket_ping(home)
    sock = home / "node.sock"
    if running and answers:
        mine = True
        try:
            st = sock.stat()
            mine = not hasattr(os, "getuid") or (st.st_uid == os.getuid() and (st.st_mode & 0o077) == 0)
        except OSError:
            pass      # Windows: an endpoint file, no socket to stat
        add("local_socket", mine, f"the helper is running (process {info.get('pid', '?')}) and answers"
            + ("" if mine else f"; but {sock} is not private to this user"))
    elif running:
        add("local_socket", False, f"the helper is running (process {info.get('pid', '?')}) but its control socket does not answer")
    elif answers:
        add("local_socket", False, "something answers on the control socket but no helper holds this folder (an old version is running?)")
    else:
        add("local_socket", False, f"the helper is not running; start the Vixi AI app or `{prog()} run`")

    link = link_info(home, tok)
    log_file = _log_path(home)
    lines = _tail(log_file, DOCTOR_LOG_LINES) if log_file else []
    ok = all(c["ok"] for c in checks)
    if as_json:
        _print(json.dumps({"ok": ok, "version": __version__, "home": str(home), "checks": checks, "link": link,
                           "log": {"path": str(log_file) if log_file else None, "lines": lines}}, indent=2))
        return 0 if ok else 1
    _print(f"{prog()} {__version__}  ({home})")
    for c in checks:
        _print(f"{'PASS' if c['ok'] else 'FAIL'}  {c['check']}: {c['detail']}")
    _print(f"connection: {link['state']}" + (", registered" if link["registered"] else "")
           + (f", last close code {link['last_close_code']}" if link["last_close_code"] else "")
           + (f", last error {link['last_error']}" if link["last_error"] else ""))
    if log_file:
        _print(f"last {len(lines)} log lines ({log_file}):")
        for line in lines:
            _print(f"  {line}")
    else:
        _print("no log file found")
    _print("All checks passed." if ok else "Some checks failed.")
    return 0 if ok else 1


async def _refresh(cfg: Config) -> int:
    if not cfg.api_url:
        _print("Not paired.")
        return 2
    key = load_or_create(cfg.home, use_keychain=cfg.use_keychain)
    control = Control(cfg.api_url)
    tm = TokenManager(cfg.home, control, key, use_keychain=cfg.use_keychain)
    try:
        await tm.refresh(force=True)
        _print(f"Refreshed (device-signed); access token valid for {int(tm.seconds_left())} s.")
        return 0
    except Revoked as e:
        _print(f"Refresh refused: {e}. This computer was removed; run `{prog()} login` again.")
        return 3
    except ControlError as e:
        _print(f"Refresh failed: {e.code}: {e.message}")
        return 1
    finally:
        await control.aclose()


async def _reap_driver(cfg: Config) -> None:
    """A node that crashed leaves its private driver daemon running (it outlives the node on purpose): end it on sign-out."""
    from hermes_node.tools.computer.driver import LocalDriver, find_driver_binary

    b = find_driver_binary(cfg.home)
    if b is not None:
        await LocalDriver(b, cfg.home / "computer" / "cua.sock")._kill_stale()


def _forget_account(cfg: Config) -> None:
    """What this account left on the computer (the agent's state, runner logs, helper work, the folders it was given)
    must not carry over to the next account paired here. Never under a running node: it stops first (the app does)."""
    if node_running(cfg.home):
        logging.warning("sign-out: the node is still running; its local agent state is kept")
        return
    _wipe_account_state(cfg, "sign-out")


def _wipe_account_state(cfg: Config, why: str) -> None:
    """The agent's state, the folder access granted on Windows and the shared folders of the account signed out here."""
    from hermes_node.runner import forget_account_state
    gone = forget_account_state(cfg.home)
    if sys.platform == "win32":     # the box's ACEs + Low labels on the person's folders (appcontainer.grant)
        from hermes_node.tools import appcontainer
        try:
            appcontainer.revoke_all(cfg.home)
        except (OSError, AttributeError) as e:
            logging.warning("%s: could not revoke folder access: %s", why, e)
    if cfg.workspaces or cfg.paused_workspaces:
        cfg.workspaces, cfg.paused_workspaces = [], []
        cfg.save()
    if gone:
        logging.info("%s: removed %s", why, ", ".join(gone))


def _forget_leftover_agent_state(cfg: Config) -> None:
    """A fresh pairing: agent state still on this computer belongs to an account signed out earlier (a sign-out while the node
    ran keeps it, and a later login has no tokens left to sign out with). It must not reach the account paired now, nor
    may that account's shared folders; the new account's own state comes back from its checkpoint when the runner claims."""
    home = cfg.home
    if not any((home / n).exists() or (home / n).is_symlink() for n in ("runtime-home", "rt", "helpers")):
        return
    if node_running(home):
        logging.warning("login: the node is still running; the earlier account's agent state is wiped when it stops")
        return
    _wipe_account_state(cfg, "login (an earlier account)")


async def _control_resume(cfg: Config, ask: Any = input) -> int:
    """`control resume`: turn computer control back on after an Emergency stop, for a node without the Vixi AI app. With an
    approval key enrolled only the app (Touch ID) can; the person at this terminal confirms y/N."""
    from hermes_node.approver import Approver
    from hermes_node.store import read_json, write_json_private
    live = await call_local(cfg.home, "status", timeout=5.0, fresh=False)
    if live is None and node_running(cfg.home):
        # Running but not answering: computer.json is the running helper's to write (it would keep its own flag).
        _print("The Vixi AI helper is running but did not answer; try again, or stop it first.")
        return 1
    if live is not None and not live.get("ok"):
        _print(f"The running helper refused: {live.get('error')}")
        return 1
    st = (live or {}).get("result") or {}
    enrolled = bool((st.get("approver") or {}).get("enrolled")) if live else Approver(cfg.home, cfg.node_id).enrolled
    if enrolled:
        _print("This computer has an approval key: use the Vixi AI app (Computer > Resume) to turn computer control back on.")
        return 1
    path = cfg.home / "computer.json"
    stopped = bool((st.get("computer") or {}).get("stopped")) if live else bool((read_json(path) or {}).get("stopped"))
    if not stopped:
        _print("Computer control is on (no Emergency stop in effect).")
        return 0
    try:
        yes = str(ask("Turn computer control back on (Vixi may use this computer's apps again)? [y/N] ")).strip().lower() in ("y", "yes")
    except EOFError:
        yes = False
    if not yes:
        _print("Left off.")
        return 1
    if live:
        res = await call_local(cfg.home, "resume", timeout=10.0)
        if not res or not res.get("ok"):
            _print(f"Could not resume: {(res or {}).get('error') or 'the helper did not answer'}")
            return 1
    else:   # not running: the next start reads the flag from computer.json
        d = read_json(path) or {}
        d["stopped"] = False
        write_json_private(path, d)
    _print("Computer control is back on.")
    return 0


async def _logout(cfg: Config, quiet: bool = False) -> int:
    say = (lambda *a: None) if quiet else _print
    if not quiet:
        # The node (and the agent it runs) stops below: a turn that cuts off says "you signed out" (runner.py _note_stop_reason).
        try:
            (cfg.home / "stop-reason.json").write_text(json.dumps({"reason": "signed_out", "at": time.time()}), encoding="utf-8")
        except OSError:
            pass
    if not quiet and not supervised():
        # A revoked or signed-out computer must not keep its LaunchAgent / systemd unit around (it would wait or respawn).
        await asyncio.to_thread(stop_supervisor, cfg.home)
    if not cfg.api_url:
        return 0
    key = load_or_create(cfg.home, use_keychain=cfg.use_keychain)
    control = Control(cfg.api_url)
    tm = TokenManager(cfg.home, control, key, use_keychain=cfg.use_keychain)
    reached = True
    try:
        if tm.tokens:
            try:
                await control.logout(await tm.access_token())
            except Revoked:
                pass        # the server already considers this device gone
            except (ControlError, OSError, httpx.HTTPError):
                reached = False
        delete_tokens(cfg.home)
        _save_account(cfg.home, None)
        await _reap_driver(cfg)
        _forget_account(cfg)
        if reached:
            say("Signed out; this computer was removed from your Vixi.")
            return 0
        say("Signed out on this computer. Vixi could not be reached to remove it from your account; it will disappear from "
               "Devices on its own, or you can remove it there.")
        return 4
    finally:
        await control.aclose()


# ---------------------------------------------------------------- chat / stop (node-originated sessions, sessions.py)
async def _sessions_cmd(cfg: Config, args: argparse.Namespace, transport: Any = None, edge_transport: Any = None) -> int:
    from hermes_node import sessions as S
    from hermes_node.config import os_name

    if not cfg.api_url or not cfg.edge_url:
        _print(f"Not paired. Run: {prog()} login")
        return 2
    key = load_or_create(cfg.home, use_keychain=cfg.use_keychain)
    control = Control(cfg.api_url, transport=transport)
    tokens = TokenManager(cfg.home, control, key, use_keychain=cfg.use_keychain)
    if not tokens.tokens:
        await control.aclose()
        _print(f"Not paired. Run: {prog()} login")
        return 2
    api = S.EdgeSessions(cfg.edge_url, tokens, transport=edge_transport)
    printer = S.Printer(as_json=getattr(args, "json", False))
    try:
        if args.cmd == "stop":
            return await S.stop(api, args.target, printer)
        message = " ".join(args.message).strip() if args.message else None
        if not message and not args.session:
            _print(f"Nothing to send. Usage: {prog()} chat \"<message>\"  (or --session <id> to follow one)")
            return 2
        return await S.chat(api, message=message, session_id=args.session, title=args.title,
                            origin=S.node_origin(tokens.device_id, cfg.name, os_name()), stop_on_interrupt=args.stop, printer=printer)
    except Revoked as e:
        _print(f"This computer was removed from your Vixi AI account ({e}); run `{prog()} login` again.")
        return 3
    except ControlError as e:
        _print(f"Failed: {e.status} {e.code}: {e.message}")
        return 1
    finally:
        await api.aclose()
        await control.aclose()


# ---------------------------------------------------------------- browser (Safari control, docs/BROWSER.md)
async def _browser(cfg: Config, cmd: str, name: str | None, as_json: bool = False, safari: Any = None) -> int:
    from hermes_node.tools.safari import SafariBrowser

    if cmd in ("enable", "disable"):
        if cmd == "enable" and sys.platform != "darwin":
            _print("Safari control needs macOS.")
            return 1
        if cmd == "enable" and name not in cfg.browsers:
            cfg.browsers.append(name)  # type: ignore[arg-type]
        if cmd == "disable" and name in cfg.browsers:
            cfg.browsers.remove(name)  # type: ignore[arg-type]
        cfg.save()
        _print(f"Safari control {'on' if cmd == 'enable' else 'off'}. Restart `{prog()} run` so Vixi sees it.")
        if cmd == "disable":
            return 0
        cmd = "status"  # show what still needs fixing (this also lets macOS ask for the Automation permission once)
    diag = await (safari or SafariBrowser()).diagnose()
    enabled = "safari" in cfg.browsers
    if as_json:
        _print(json.dumps({"safari": {"enabled": enabled, **diag}}, indent=2))
        return 0

    def yn(v: Any) -> str:
        return "yes" if v else ("no" if v is False else "unknown")

    _print(f"Safari control: {'on' if enabled else f'off (turn on with: {prog()} browser enable safari)'}")
    if diag["supported"]:
        _print(f"  Safari running:                    {yn(diag['running'])}")
        _print(f"  Automation (control Safari):       {yn(diag['automation'])}")
        _print(f"  Allow JavaScript from Apple Events: {yn(diag['javascript'])}")
        _print(f"  Screen Recording (screenshots):    {yn(diag['screen_recording'])}")
    if diag["fixes"]:
        _print("To fix:")
        for f in diag["fixes"]:
            _print(f"  - {f}")
    elif enabled:
        _print("All set.")
    return 0


# ---------------------------------------------------------------- main
def resolve_api(cfg: Config, flag: str | None) -> str:
    """`login` API: --api, else the saved one (re-pairing), else $VIXI_API_URL, else production. No URL to look up."""
    return (flag or cfg.api_url or os.environ.get("VIXI_API_URL") or DEFAULT_API).rstrip("/")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog=prog(), description="Connect this computer to your Vixi AI account.",
        epilog="Exit codes: 0 ok; 1 failed; 2 not paired, bad usage or the pairing code expired; 3 refresh: this computer was "
               "removed from the account; 4 logout: signed out here but Vixi could not be reached (chat: the run was stopped); "
               f"{EXIT_ALREADY_RUNNING} run: another {prog()} is already running for this folder; "
               f"{EXIT_ALREADY_PAIRED} login: already paired (use --force); 130 interrupted. "
               "`run` exits 0 after a revocation and leaves revoked.json in its folder.")
    p.add_argument("--home", help="config directory (default: $HERMES_NODE_HOME, else the folder the Vixi AI app paired, else ~/.hermes-node)")
    p.add_argument("--log-file", help=f"log here instead of stderr ($VIXI_NODE_LOG; rotated at {LOG_MAX_BYTES // (1024 * 1024)} MB, {LOG_BACKUPS} old files kept). "
                                      "`run` does this by itself when stderr is already a file.")
    p.add_argument("-v", "--verbose", action="store_true")
    p.add_argument("--version", action="version", version=f"{prog()} {__version__} (Vixi AI connector)")
    sub = p.add_subparsers(dest="cmd", required=True)

    lg = sub.add_parser("login", help="pair this computer (shows a code to approve in the app)")
    lg.add_argument("--api", help="control API URL (default: the saved one, then $VIXI_API_URL, then Vixi AI)")
    lg.add_argument("--server", help="pair with a self-hosted server, like https://vixi.example.com (instead of --api and --edge)")
    lg.add_argument("--trust-hosts", action="store_true", help="with --server: also trust the other hosts it uses, without asking")
    lg.add_argument("--lan-http", action="store_true",
                    help="allow plain http to the private network addresses in --api and --edge (the app passes this after you confirm)")
    lg.add_argument("--name", help="name shown in the app (default: hostname)")
    lg.add_argument("--edge", help="override the edge URL from /v1/config")
    lg.add_argument("--keychain", action="store_true", help="macOS: keep the device key in the Keychain")
    lg.add_argument("--json", action="store_true", help='print steps as JSON lines: {"event":"code"|"approved"|"error", ...}')
    lg.add_argument("--force", action="store_true",
                    help=f"pair again although this folder is already paired: signs the current connection out first (without it: exit {EXIT_ALREADY_PAIRED})")

    rn = sub.add_parser("run", help=f"connect to the edge and serve tools (exit {EXIT_ALREADY_RUNNING} when another one already runs for this folder)")
    rn.add_argument("--edge", help="override the edge URL")
    rn.add_argument("--expect-api", help="the control API the launching app uses ($VIXI_EXPECT_API_URL): refuse to run "
                                         f"(exit {EXIT_WRONG_CLOUD}) when this folder was paired with another one")

    ch = sub.add_parser("chat", help="start a Vixi session from this computer and follow it (Ctrl-C detaches, the run keeps going)")
    ch.add_argument("message", nargs="*", help="what to ask; omit with --session to just follow that session")
    ch.add_argument("--session", help="send into / follow an existing session instead of starting one")
    ch.add_argument("--title", help="title for a new session (default: the start of the message)")
    ch.add_argument("--stop", action="store_true", help="Ctrl-C stops the run instead of detaching")
    ch.add_argument("--json", action="store_true", help="print raw events as JSON lines")
    so = sub.add_parser("stop", help="stop the running turn of a session (or a run id)")
    so.add_argument("target", help="session id, or a run id (run_...)")

    w = sub.add_parser("workspaces", help="manage the folders Vixi may touch")
    wsub = w.add_subparsers(dest="wcmd", required=True)
    wa = wsub.add_parser("add")
    wa.add_argument("path")
    wsub.add_parser("list")
    wr = wsub.add_parser("remove")
    wr.add_argument("path")

    st = sub.add_parser("status", help="show pairing, connection, workspaces and coder detection")
    st.add_argument("--json", action="store_true", help="JSON, with the connection state under `link`")

    dr = sub.add_parser("doctor", help="check the connection step by step: DNS, TLS, clock, token, WebSocket, the local helper, recent log")
    dr.add_argument("--json", action="store_true")

    po = sub.add_parser("policy", help="show or change local policy")
    po.add_argument("--require-local-approval", choices=["on", "off"])

    br = sub.add_parser("browser", help="let Vixi use this computer's browser (Safari on macOS)")
    bsub = br.add_subparsers(dest="bcmd", required=True)
    for name, hlp in (("enable", "turn browser control on"), ("disable", "turn browser control off")):
        b = bsub.add_parser(name, help=hlp)
        b.add_argument("browser", choices=["safari"])
    bs = bsub.add_parser("status", help="show browser control and what macOS/Safari settings still need fixing")
    bs.add_argument("--json", action="store_true")

    co = sub.add_parser("control", help="computer control on this computer")
    cosub = co.add_subparsers(dest="ccmd", required=True)
    cosub.add_parser("resume", help="turn computer control back on after an Emergency stop (asks y/N; with an approval key: use the app)")

    hs = sub.add_parser("coder-host", help="(internal) run one durable coding-agent run from its run folder")
    hs.add_argument("dir")
    mc = sub.add_parser("mcp-coder", help="(internal) the Vixi MCP server a coding agent starts (stdio)")
    mc.add_argument("--run", required=True, help="the run folder")
    sub.add_parser("refresh", help="force a device-signed token refresh (diagnostic)")
    sub.add_parser("logout", help="revoke this computer and forget its tokens")
    return p


def _stderr_file() -> str | None:
    """The file stderr was redirected to (launchd `StandardErrorPath`, a supervisor's log file), when there is one."""
    try:
        import stat
        st = os.fstat(2)
        if os.name != "posix" or not stat.S_ISREG(st.st_mode) or st.st_nlink == 0:     # (an unlinked file is a capture buffer)
            return None
        if sys.platform == "darwin":
            import fcntl
            raw = fcntl.fcntl(2, fcntl.F_GETPATH, bytes(1024))
            return raw.split(b"\0", 1)[0].decode() or None
        path = os.readlink("/proc/self/fd/2")
        return path if path.startswith("/") and not path.endswith(" (deleted)") else None
    except (OSError, ValueError, AttributeError):
        return None


def setup_logging(verbose: bool, log_file: str | None, cmd: str) -> str | None:
    """Log to stderr, or to a size-rotated file when one is named (`--log-file`, `$VIXI_NODE_LOG`) or when `run` finds its
    stderr already going to a file: launchd never rotates the file it redirects to, so a long-running node does it itself."""
    path = log_file or os.environ.get("VIXI_NODE_LOG") or (_stderr_file() if cmd == "run" else None)
    handler: logging.Handler | None = None
    if path:
        try:
            Path(path).expanduser().parent.mkdir(parents=True, exist_ok=True)
            handler = logging.handlers.RotatingFileHandler(Path(path).expanduser(), maxBytes=LOG_MAX_BYTES, backupCount=LOG_BACKUPS,
                                                           encoding="utf-8")
        except OSError:
            path = None
    root = logging.getLogger()
    if handler is None and not root.handlers:
        handler = logging.StreamHandler(sys.stderr)
    if handler is not None:
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        root.addHandler(handler)
    root.setLevel(logging.DEBUG if verbose else logging.INFO)
    return str(Path(path).expanduser()) if path else None


def main(argv: list[str] | None = None) -> int:
    a = sys.argv[1:] if argv is None else argv
    if a[:1] in (["coder-host"], ["mcp-coder"]):      # also reached first in hermes_node/__main__ and the frozen entry (fast start)
        from hermes_node.coders.entry import run
        return run(a)
    from hermes_node.tools.computer.driver import TCC_PROBE_ARG
    if (sys.argv[1:] if argv is None else argv) == [TCC_PROBE_ARG]:
        # hidden: the frozen app's fresh permission probe (driver._tcc_fresh); not in --help
        from hermes_node.tools.computer.driver import _tcc_here
        print(json.dumps(_tcc_here()))
        return 0
    try:
        return _main(argv)
    except InsecureUrl as e:  # an http:// API / edge address (flag, $VIXI_API_URL, saved config or the server's answer)
        _print(f"{e}. Nothing was sent.")
        return 2


def _main(argv: list[str] | None = None) -> int:
    global LOG_FILE
    args = build_parser().parse_args(argv)
    LOG_FILE = setup_logging(args.verbose, args.log_file, args.cmd)
    logging.getLogger("websockets").setLevel(logging.WARNING)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    home = Path(args.home).expanduser() if args.home else default_home()
    cfg = Config.load(home)
    trust_private_hosts(cfg.lan_hosts)

    if args.cmd == "login":
        api, edge = args.api, args.edge
        if args.server:
            if api or edge:
                _print("Use either --server, or --api and --edge. (exit 2)")
                return 2
            found = asyncio.run(_find_server(args.server, args.trust_hosts, args.json))
            if not found:
                return 2
            api, edge = found.api_url, found.edge_url
        lan = private_http_hosts(api, edge) if args.server or args.lan_http else []
        return asyncio.run(_login(cfg, resolve_api(cfg, api), args.name, args.keychain, edge=edge,
                                  as_json=args.json, force=args.force, lan_hosts=lan))
    if args.cmd == "run":
        if args.edge:
            cfg.edge_url = args.edge.rstrip("/")
            cfg.save()
        if supervised() and not paired_to_run(cfg):
            # Under launchd (KeepAlive), systemd or the app's launcher: exiting 2 here was respawned every 10 s forever on an
            # unpaired or revoked computer. Wait idle until `login` pairs this home again, then run.
            cfg = wait_for_pairing(home)
            if cfg is None:
                return 0
        code = asyncio.run(_run(cfg, args.expect_api or os.environ.get("VIXI_EXPECT_API_URL")))
        # Revoked: exit cleanly so the LaunchAgent does not respawn it every 10 s; the app shows "Reconnect this Mac".
        return 0 if code == EXIT_REVOKED else code
    if args.cmd in ("chat", "stop"):
        for stream in (sys.stdout, sys.stderr):  # a Windows console in cp1252 must not crash on an emoji in the answer
            try:
                stream.reconfigure(errors="replace")  # type: ignore[union-attr]
            except (AttributeError, ValueError):
                pass
        try:
            return asyncio.run(_sessions_cmd(cfg, args))
        except KeyboardInterrupt:
            return 130
    if args.cmd == "workspaces":
        if args.wcmd == "add":
            try:
                real = cfg.add_workspace(args.path)
            except ValueError as e:
                _print(str(e))
                return 1
            cfg.save()
            _print(f"Allowed: {real}")
            if broad_windows_folder(real) == "warn":
                _print("Note: Documents is a broad folder: Vixi can read and change everything in it. "
                       "A project folder inside it is safer.")
        elif args.wcmd == "remove":
            if not cfg.remove_workspace(args.path):
                _print(f"Not in the allowlist: {args.path}")
                return 1
            cfg.save()
            _print(f"Removed: {args.path}")
        else:
            for w in cfg.workspaces:
                _print(w)
            if not cfg.workspaces:
                print("(no workspaces)", file=sys.stderr)
        return 0
    if args.cmd == "status":
        return asyncio.run(_status(cfg, args.json))
    if args.cmd == "doctor":
        return asyncio.run(_doctor(cfg, args.json))
    if args.cmd == "policy":
        if args.require_local_approval:
            cfg.policy.require_local_approval = args.require_local_approval == "on"
            cfg.save()
        _print(json.dumps({"require_local_approval": cfg.policy.require_local_approval}))
        return 0
    if args.cmd == "browser":
        return asyncio.run(_browser(cfg, args.bcmd, getattr(args, "browser", None), getattr(args, "json", False)))
    if args.cmd == "control":
        return asyncio.run(_control_resume(cfg))
    if args.cmd == "refresh":
        return asyncio.run(_refresh(cfg))
    if args.cmd == "logout":
        return asyncio.run(_logout(cfg))
    return 2


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
