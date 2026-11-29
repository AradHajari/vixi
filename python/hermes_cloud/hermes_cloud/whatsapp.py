"""WhatsApp linked-device pairing for the cloud instance (Connections tab → WhatsApp).

Mirrors upstream's dashboard flow (``hermes_cli/web_routers/messaging.py``):

1. ``node bridge.js --pair-only --pair-json --session <dir>`` prints JSON lines: ``started``, ``qr``
   (rotates every ~20 s), ``connected`` (``user.id`` = ``<phone>:<device>@s.whatsapp.net``), ``error``,
   ``disconnected``; it exits ~2 s after ``connected`` once the creds are flushed.
2. On ``connected`` the instance is configured for **self-chat only**: ``WHATSAPP_MODE=self-chat``,
   ``WHATSAPP_DM_POLICY=pairing``, ``WHATSAPP_ALLOWED_USERS=<owner's own number>``, ``WHATSAPP_ENABLED=true``,
   the ``whatsapp-platform`` plugin enabled; then the gateway restarts and control is told the account.
   In self-chat mode the bridge drops every message that is not the owner writing to themselves, so Hermes
   only ever answers its owner ("Message yourself" chat).
3. Unlink stops pairing, disables the platform, deletes the session and the local inbox, and restarts the gateway.

Reading/sending for the owner: the image's patched bridge (images/hermes-user/whatsapp-bridge) records the
owner's other chats into ``platforms/whatsapp/inbox.sqlite`` (never forwarded to the gateway) and serves
``POST /hc/send``; the plugin's whatsapp_* tools use both. Commands still come only from the self-chat.

The config edits run in Hermes' own venv (``/opt/hermes-cloud/whatsapp_config.py``, comment-preserving YAML);
subprocesses get a scrubbed environment so the instance token never reaches them.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import time
from collections import deque
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.whatsapp")

Reporter = Callable[[str, "str | None"], Awaitable[bool]]
StateFetcher = Callable[[], Awaitable["dict[str, Any] | None"]]

# Never handed to child processes (see harden_process / cont-init: secrets live only in this process).
_SECRET_ENV = ("HERMES_INSTANCE_TOKEN", "HERMES_CLOUD_API_SERVER_KEY", "RESTIC_REPOSITORY", "RESTIC_PASSWORD",
               "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "TELEGRAM_API_ID", "TELEGRAM_API_HASH")


def phone_from_jid(value: Any) -> str | None:
    """``"15551234567:12@s.whatsapp.net"`` → ``"15551234567"``."""
    raw = str(value or "").strip()
    if not raw:
        return None
    digits = re.sub(r"\D+", "", raw.split("@", 1)[0].split(":", 1)[0])
    return digits or None


def child_env(home: Path, extra: dict[str, str] | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in _SECRET_ENV and not k.endswith("_FILE")}
    env["HERMES_HOME"] = str(home)
    env.setdefault("HOME", str(home))
    env.update(extra or {})
    return env


class WhatsAppLinker:
    def __init__(self, *, home: Path, node: str, bridge_script: str, config_cmd: list[str], restart_cmd: list[str],
                 report: Reporter, fetch_state: StateFetcher | None = None, ttl: float = 300.0,
                 on_activity: Callable[[], None] | None = None) -> None:
        self.home = home
        self.node = node
        self.bridge_script = bridge_script
        self.config_cmd = config_cmd
        self.restart_cmd = restart_cmd
        self.report = report
        self.fetch_state = fetch_state
        self.ttl = ttl
        self.on_activity = on_activity
        self.status = "idle"
        self.qr: str | None = None
        self.account: str | None = None
        self.error: str | None = None
        self.expires_at: float | None = None
        self._proc: asyncio.subprocess.Process | None = None
        self._task: asyncio.Task | None = None
        self._bg: set[asyncio.Task] = set()
        self._lock = asyncio.Lock()
        self._tail: deque[str] = deque(maxlen=8)

    # ------------------------------------------------------------------ paths/state
    @property
    def session_dir(self) -> Path:
        return self.home / "platforms" / "whatsapp" / "session"

    @property
    def state_file(self) -> Path:
        return self.home / ".hermes-cloud" / "whatsapp.json"

    @property
    def inbox_file(self) -> Path:
        """Written by the patched bridge (images/hermes-user/whatsapp-bridge), read by the whatsapp_* tools."""
        return self.home / "platforms" / "whatsapp" / "inbox.sqlite"

    def _read_state(self) -> dict[str, Any]:
        try:
            d = json.loads(self.state_file.read_text(encoding="utf-8"))
            return d if isinstance(d, dict) else {}
        except (OSError, ValueError):
            return {}

    def _write_state(self, d: dict[str, Any]) -> None:
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(d), encoding="utf-8")
        tmp.replace(self.state_file)

    def linked(self) -> bool:
        return (self.session_dir / "creds.json").exists() and bool(self._read_state().get("phone"))

    def gateway_problem(self) -> str | None:
        """The gateway parked or gave up on the WhatsApp adapter (its ``gateway_state.json`` entry is ``fatal`` or needs
        attention): linked here is then not the same as working (item 110: the image could not start the bridge)."""
        try:
            d = json.loads((self.home / "gateway_state.json").read_text(encoding="utf-8"))
            p = d.get("platforms", {}).get("whatsapp")
        except (OSError, ValueError, AttributeError):
            return None
        if not isinstance(p, dict) or p.get("state") == "connected":
            return None
        # Only what the running gateway wrote: a restarted gateway keeps the previous process's entries until the
        # adapter writes its own (a relink's restart must not flash the old "fatal"), and upstream leaves a stale
        # needs_attention=True in place through "connecting" (gateway/status.py clears it only on "connected").
        writer, gw = p.get("writer_pid"), d.get("pid")
        if isinstance(writer, int) and isinstance(gw, int) and writer != gw:
            return None
        if p.get("state") == "fatal" or (p.get("state") == "retrying" and p.get("needs_attention") is True):
            return str(p.get("error_code") or p.get("state") or "needs_attention")
        return None

    def pairing(self) -> bool:
        return self._task is not None and not self._task.done()

    def view(self) -> dict[str, Any]:
        if not self.pairing() and self.status not in ("error", "linking") and self.linked():
            st = self._read_state()
            self.status, self.account, self.qr = "connected", st.get("account"), None
        out: dict[str, Any] = {"status": self.status}
        if self.status == "connected" and self.gateway_problem():
            out.update(status="needs_attention", error=GATEWAY_PROBLEM)
        if self.status == "qr" and self.qr:
            out["qr"] = self.qr
        if self.account:
            out["account"] = self.account
        if self.error and self.status == "error":
            out["error"] = self.error
        if self.expires_at and self.status in ("starting", "qr"):
            out["expiresIn"] = max(0, int(self.expires_at - time.time()))
        return out

    # ------------------------------------------------------------------ pairing
    async def start(self) -> dict[str, Any]:
        """Begin pairing (idempotent: a running pairing or an existing link is returned as is)."""
        async with self._lock:
            if self.on_activity:
                self.on_activity()
            if self.pairing() or self.status == "linking":
                return self.view()
            if self.linked():
                st = self._read_state()
                if not st.get("reported"):
                    self._spawn(self._report_connected(st.get("account")))
                return self.view()
            if not Path(self.bridge_script).exists():
                self.status, self.error = "error", "The WhatsApp bridge is not installed in this Hermes image."
                return self.view()
            # A half-finished earlier attempt leaves keys without a login; start clean.
            shutil.rmtree(self.session_dir, ignore_errors=True)
            self.session_dir.mkdir(parents=True, exist_ok=True)
            self.status, self.qr, self.account, self.error = "starting", None, None, None
            self.expires_at = time.time() + self.ttl
            self._tail.clear()
            try:
                self._proc = await asyncio.create_subprocess_exec(
                    self.node, self.bridge_script, "--pair-only", "--pair-json", "--session", str(self.session_dir),
                    cwd=str(Path(self.bridge_script).parent), stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, start_new_session=True,
                    env=child_env(self.home, {"WHATSAPP_MODE": "self-chat", "WHATSAPP_DM_POLICY": "pairing"}),
                    limit=1024 * 1024,
                )
            except OSError as exc:
                self.status, self.error = "error", f"Could not start the WhatsApp bridge: {exc}"
                return self.view()
            log.info("whatsapp pairing started (pid %s, ttl %ss)", self._proc.pid, int(self.ttl))
            self._task = asyncio.create_task(self._watch(self._proc))
            return self.view()

    async def _watch(self, proc: asyncio.subprocess.Process) -> None:
        connected_user: dict[str, Any] | None = None
        try:
            async with asyncio.timeout(self.ttl):
                assert proc.stdout is not None
                async for raw in proc.stdout:
                    line = raw.decode("utf-8", "replace").strip()
                    if not line:
                        continue
                    try:
                        ev = json.loads(line)
                    except ValueError:
                        self._tail.append(line[:300])
                        log.info("whatsapp bridge: %s", line[:300])
                        continue
                    if not isinstance(ev, dict) or "event" not in ev:
                        continue
                    kind = ev.get("event")
                    # Never log the QR payload or the phone number.
                    log.info("whatsapp pairing event: %s%s", kind,
                             f" reason={ev.get('reason')}" if ev.get("reason") is not None else "")
                    if kind == "qr" and ev.get("qr"):
                        self.status, self.qr = "qr", str(ev["qr"])
                    elif kind == "connected":
                        connected_user = ev.get("user") if isinstance(ev.get("user"), dict) else {}
                        self.status, self.qr = "linking", None
                    elif kind == "error":
                        self.status, self.error = "error", _friendly_error(ev.get("error"))
                await proc.wait()
        except TimeoutError:
            await _kill(proc)
            if connected_user is None:
                self.status, self.qr, self.error = "error", None, "The QR code expired. Try again."
                shutil.rmtree(self.session_dir, ignore_errors=True)
                return
        except asyncio.CancelledError:
            await _kill(proc)
            raise
        if connected_user is None:
            if self.status != "error":
                tail = "; ".join(self._tail)
                self.status, self.error = "error", "WhatsApp pairing stopped before the phone was linked." + (
                    f" ({tail[-200:]})" if tail else "")
            self.qr = None
            shutil.rmtree(self.session_dir, ignore_errors=True)
            return
        await self._apply(connected_user)

    async def _apply(self, user: dict[str, Any]) -> None:
        phone = phone_from_jid(user.get("id"))
        if not phone or not (self.session_dir / "creds.json").exists():
            self.status, self.error = "error", "WhatsApp linked but no account number was reported. Try again."
            return
        account = f"+{phone}"
        self.account = account
        # The owner's own ids only: phone number, plus their LID (newer WhatsApp sends self-chat messages from it).
        allowed = [phone]
        try:
            me = json.loads((self.session_dir / "creds.json").read_text(encoding="utf-8")).get("me") or {}
            lid = phone_from_jid(me.get("lid")) if isinstance(me, dict) else None
            if lid and lid != phone:
                allowed.append(lid)
        except (OSError, ValueError, AttributeError):
            pass
        code, out = await self._run([*self.config_cmd, "enable", "--allowed", ",".join(allowed)], timeout=60)
        if code != 0:
            log.warning("whatsapp: enabling the platform failed (%s): %s", code, out[-300:])
            self.status, self.error = "error", "WhatsApp linked, but Vixi could not be configured for it. Try again."
            return
        self._write_state({"phone": phone, "account": account, "name": user.get("name") or None,
                           "linkedAt": int(time.time()), "reported": False})
        self.status, self.error = "connected", None
        self._spawn(self._after_link(account))

    async def _after_link(self, account: str) -> None:
        await self._restart_gateway()
        await self._report_connected(account)

    async def _report_connected(self, account: str | None) -> None:
        for delay in (0, 2, 5, 15):
            await asyncio.sleep(delay)
            if not self.linked():
                return
            if await self.report("connected", account):
                st = self._read_state()
                st["reported"] = True
                self._write_state(st)
                return

    # ------------------------------------------------------------------ unlink
    async def unlink(self) -> dict[str, Any]:
        async with self._lock:
            if self._task and not self._task.done():
                self._task.cancel()
                await asyncio.gather(self._task, return_exceptions=True)
            was_linked = self.linked() or self.status in ("linking", "connected")
            if was_linked:
                code, out = await self._run([*self.config_cmd, "disable"], timeout=60)
                if code != 0:
                    log.warning("whatsapp: disabling the platform failed (%s): %s", code, out[-300:])
            shutil.rmtree(self.session_dir, ignore_errors=True)
            # The local inbox (other chats recorded by the patched bridge) goes with the link.
            for f in (self.state_file, *(self.inbox_file.with_name(self.inbox_file.name + s) for s in ("", "-wal", "-shm"))):
                try:
                    f.unlink()
                except FileNotFoundError:
                    pass
            self.status, self.qr, self.account, self.error, self.expires_at = "idle", None, None, None, None
        if was_linked:
            self._spawn(self._restart_gateway())
        self._spawn(self.report("not_connected", None))
        return self.view()

    async def reconcile(self) -> None:
        """At agent start: re-send an unreported link; drop a link the user removed while the instance slept."""
        if not self.linked():
            return
        st = self._read_state()
        if not st.get("reported"):
            await self._report_connected(st.get("account"))
            return
        if self.fetch_state is None:
            return
        remote = await self.fetch_state()
        if remote and remote.get("state") == "not_connected":
            log.info("whatsapp: disconnected in Settings while asleep; unlinking")
            await self.unlink()

    async def sync_remote(self, c: dict[str, Any]) -> None:
        """Connection applier hook (every poll while awake): drop a link the user removed in Settings."""
        if not self.linked() or self.pairing():
            return
        st = self._read_state()
        if st.get("reported") and c.get("state") == "not_connected":
            log.info("whatsapp: disconnected in Settings; unlinking")
            await self.unlink()
            return
        # Settings shows what the gateway does with the link, not only that a link exists.
        problem = self.gateway_problem()
        want = "needs_attention" if problem else "connected"
        if st.get("reported") and c.get("state") in ("connected", "needs_attention") and c.get("state") != want:
            log.info("whatsapp: reporting %s (gateway: %s)", want, problem or "running")
            await self.report(want, st.get("account"))

    # ------------------------------------------------------------------ helpers
    async def _restart_gateway(self) -> None:
        code, out = await self._run(self.restart_cmd, timeout=120)
        if code != 0:
            log.warning("whatsapp: gateway restart failed (%s): %s", code, out[-300:])

    async def _run(self, cmd: list[str], timeout: float) -> tuple[int, str]:
        try:
            p = await asyncio.create_subprocess_exec(*cmd, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
                                                     stderr=asyncio.subprocess.STDOUT, env=child_env(self.home))
        except OSError as exc:
            return 127, str(exc)
        try:
            out, _ = await asyncio.wait_for(p.communicate(), timeout=timeout)
        except TimeoutError:
            await _kill(p)
            return 124, "timeout"
        return p.returncode or 0, out.decode("utf-8", "replace")

    def _spawn(self, coro: Awaitable[Any]) -> None:
        t = asyncio.ensure_future(coro)
        self._bg.add(t)
        t.add_done_callback(self._bg.discard)

    async def idle(self) -> None:
        """Tests: wait for pairing and background work to settle."""
        while (self._task and not self._task.done()) or self._bg:
            await asyncio.gather(*(x for x in [self._task, *self._bg] if x), return_exceptions=True)

    async def close(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        for t in list(self._bg):
            t.cancel()
        await asyncio.gather(*self._bg, return_exceptions=True)


GATEWAY_PROBLEM = "WhatsApp is linked, but Vixi could not start it. Try unlinking and linking it again."


def _friendly_error(code: Any) -> str:
    c = str(code or "").strip()
    if c == "logged_out":
        return "WhatsApp refused the link (logged out). Try again."
    return f"WhatsApp pairing failed: {c[:200]}" if c else "WhatsApp pairing failed."


async def _kill(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    try:
        proc.terminate()
        await asyncio.wait_for(proc.wait(), timeout=3)
    except (ProcessLookupError, TimeoutError):
        try:
            proc.kill()
            await proc.wait()
        except ProcessLookupError:
            pass
