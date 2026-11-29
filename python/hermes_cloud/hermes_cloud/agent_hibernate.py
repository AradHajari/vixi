"""Backup, hibernate, checkpoint/restore, and chat-screenshot sweep mixin for Agent (PY-19)."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import time
from urllib.parse import quote

import httpx
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from . import backup
from .activity import compute_snapshot, iso_z, live_subagents
from .flush import checkpoint_all
from .hermes_plugin import swarm_wake
from .whatsapp import child_env

log = logging.getLogger("hermes_cloud.agent")

HIBERNATE_BUDGET_S = 55.0
HIBERNATE_PAUSE_MAX_S = 180.0
BUSY_REASONS = (("activeRuns", "active_runs"), ("activeSubagents", "active_subagents"),
                ("backgroundProcesses", "background_processes"), ("kanbanRunning", "kanban_running"),
                ("browserBusy", "browser_busy"), ("voiceOpen", "voice_open"))
INSTANCE_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{1,256}")
SHOT_FORGET_DELAY = 2.0
SHOT_SWEEP_FIRST = 600.0
SHOT_SWEEP_EVERY = 6 * 3600.0


def _bad_method() -> tuple[int, Any]:
    return 405, {"error": {"code": "invalid", "message": "method not allowed"}}


class AgentHibernateMixin:
    """Backup, hibernate, and screenshot-sweep mixin for :class:`hermes_cloud.agent.Agent`."""

    def backup_configured(self) -> bool:
        return (os.environ.get("HERMES_BACKUP") == "1"
                or bool(os.environ.get("RESTIC_REPOSITORY") or os.environ.get("RESTIC_REPOSITORY_FILE")))

    async def backup_env(self) -> dict[str, str] | None:
        """restic's whole environment: the scrubbed child env (no instance token, no API server key) plus the restic
        settings. With HERMES_BACKUP=1 control hands out a repository, password and R2 temporary credentials that reach
        only this instance's own prefix and expire (security audit 2026-11-11, Gateways #1): restic's environment is
        readable from the model's terminal while it runs, so nothing bucket-wide or long-lived may be in it. Without
        the flag (drills, one-shot containers) the RESTIC_*/AWS_* variables of this process are passed on as before."""
        extra = {k: v for k, v in os.environ.items()
                 if k.startswith("HERMES_BACKUP_") or k in ("HERMES_INSTANCE_ID", "RESTIC_CACHE_DIR", "RESTIC_PROGRESS_FPS")}
        if os.environ.get("HERMES_BACKUP") == "1":
            status, payload = await self.control_proxy("GET", "/internal/instance/backup-credentials", timeout=20.0)
            if status != 200 or not isinstance(payload, dict) or not all(
                    isinstance(payload.get(k), str) and payload.get(k)
                    for k in ("repository", "password", "accessKeyId", "secretAccessKey", "sessionToken")):
                log.warning("backup: credentials unavailable (control answered %s)", status)
                return None
            extra.update(RESTIC_REPOSITORY=payload["repository"], RESTIC_PASSWORD=payload["password"],
                         AWS_ACCESS_KEY_ID=payload["accessKeyId"], AWS_SECRET_ACCESS_KEY=payload["secretAccessKey"],
                         AWS_SESSION_TOKEN=payload["sessionToken"])
        else:
            extra.update({k: v for k, v in os.environ.items() if k.startswith(("RESTIC_", "AWS_"))})
        return child_env(self.s.hermes_home, extra)

    async def run_backup(self, reason: str, timeout: float) -> dict[str, Any]:
        if not self.backup_configured():
            return {"status": "skipped", "reason": "RESTIC_REPOSITORY not set"}
        async with self._backup_lock:
            started = time.monotonic()
            restic = shutil.which("restic") if self.s.backup_cmd == "hermes-backup" else None
            if restic:
                env = await self.backup_env()
                if env is None:
                    res = {"status": "error", "error": "backup credentials unavailable", "at": iso_z(time.time()), "reason": reason}
                    self.last_backup = res
                    return res
                try:
                    code, tail = await asyncio.wait_for(backup.run(self.s.hermes_home, reason, env, restic), timeout)
                except asyncio.TimeoutError:
                    res = {"status": "timeout", "seconds": round(time.monotonic() - started, 1)}
                    self.last_backup = res
                    return res
                except OSError as exc:
                    return {"status": "error", "error": str(exc)}
                for line in tail.strip().splitlines()[-5:]:
                    log.info("backup: %s", line)
                if code == 3:
                    log.warning("backup: snapshot made, some files could not be read (restic exit 3)")
                res = {"status": "ok" if code in (0, 3) else "error", "exit": code,
                       "seconds": round(time.monotonic() - started, 1), "at": iso_z(time.time()), "reason": reason}
                self.last_backup = res
                return res
            # A custom HERMES_BACKUP_CMD (or no restic on PATH): the command gets the environment as before.
            env = dict(os.environ, HERMES_BACKUP_REASON=reason)
            try:
                proc = await asyncio.create_subprocess_exec(self.s.backup_cmd, "backup", env=env,
                                                            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
            except OSError as exc:
                return {"status": "error", "error": str(exc)}
            try:
                out, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
                res = {"status": "timeout", "seconds": round(time.monotonic() - started, 1)}
                self.last_backup = res
                return res
            tail = out.decode(errors="replace").strip().splitlines()[-5:]
            for line in tail:
                log.info("backup: %s", line)
            res = {"status": "ok" if proc.returncode == 0 else "error", "exit": proc.returncode,
                   "seconds": round(time.monotonic() - started, 1), "at": iso_z(time.time()), "reason": reason}
            self.last_backup = res
            return res

    async def flush(self, *, backup: bool, reason: str) -> dict[str, Any]:
        ck = await asyncio.to_thread(checkpoint_all, self.s.hermes_home)
        reported = await self.report_once(force=True)
        out: dict[str, Any] = {"checkpoint": ck, "reported": reported}
        if backup:
            out["backup"] = await self.run_backup(reason, timeout=float(os.environ.get("HERMES_BACKUP_TIMEOUT", "600")))
        return out

    async def hibernate_busy(self) -> list[str]:
        """Why the sandbox must not be frozen now: control's busyReasons over a fresh snapshot, plus what only this process
        sees (a chat stream in flight, a command on a computer, a backup uploading). Parked swarm helpers do not count: the
        checkpoint keeps their threads (protocol liveSubagents with parkedMaySleep, the rule control applies to a sleep
        that hibernates; review #24). Refusing for them made the driver fall back to a plain stop, which ends them."""
        snap = await self.snapshot()
        out = [name for key, name in BUSY_REASONS
               if (live_subagents(snap, parked_may_sleep=True) if key == "activeSubagents" else snap.get(key))]
        if self.state.inflight_user_streams:
            out.append("streams")
        if self.node_jobs.running():
            out.append("device_jobs")
        if self._backup_lock.locked():
            out.append("backup_running")
        return out

    async def hibernate_prepare(self, data: Any) -> tuple[int, Any]:
        """``POST /hibernate/prepare {backup?: bool, force?: bool}``: 409 busy, 500 when the tunnel would not pause (it is
        resumed again), else 200 with each flush step's outcome (``errors`` lists the ones that failed)."""
        t0 = time.monotonic()
        budget = float(os.environ.get("HERMES_HIBERNATE_BUDGET_S", str(HIBERNATE_BUDGET_S)))
        left = lambda: budget - (time.monotonic() - t0)  # noqa: E731
        ms = lambda: int((time.monotonic() - t0) * 1000)  # noqa: E731
        d = data if isinstance(data, dict) else {}
        backup, force = d.get("backup") is not False, d.get("force") is True

        def busy_reply(reasons: list[str]) -> tuple[int, Any]:
            log.info("hibernate: refused, busy (%s)", ", ".join(reasons))
            return 409, {"error": {"code": "busy", "message": f"Vixi is busy ({', '.join(reasons)})", "reasons": reasons}}

        if self._hibernate_lock.locked():
            return busy_reply(["hibernate_prepare"])
        async with self._hibernate_lock:
            if not force and (busy := await self.hibernate_busy()):
                return busy_reply(busy)
            if self.tunnel and not await self.tunnel.pause(timeout=max(1.0, min(20.0, left() - 25))):
                self.tunnel.resume()   # the instance stays reachable; the caller decides what next
                log.warning("hibernate: the tunnel did not pause")
                return 500, {"error": {"code": "tunnel_pause_failed", "message": "The tunnel did not pause."}, "ms": ms()}
            # Work that slipped in before the tunnel closed (a chat sent a moment ago, a cron run): stay up after all.
            if not force and (busy := await self.hibernate_busy()):
                if self.tunnel:
                    self.tunnel.resume()
                return busy_reply(busy)
            self._arm_pause_watchdog()
            out = await self._hibernate_flush(backup=backup, left=left)
            log.info("hibernate: prepared in %d ms%s", ms(), f" ({'; '.join(out['errors'])})" if out["errors"] else "")
            return 200, {"ok": True, "ms": ms(), "tunnelPaused": bool(self.tunnel), **out}

    async def _hibernate_flush(self, *, backup: bool, left: Any) -> dict[str, Any]:
        """A stop's durability work without the stop (shutdown()): WAL checkpoint, the state upload, the final activity
        report and a backup when asked and configured. Each step gets what is left of the budget; a failure is noted."""
        errors: list[str] = []

        async def step(name: str, aw: Any, cap: float) -> Any:
            room = min(cap, left() - 1)
            if room < 1:
                aw.close()
                errors.append(f"{name}: no time left")
                return None
            try:
                return await asyncio.wait_for(aw, room)
            except asyncio.TimeoutError:
                errors.append(f"{name}: timeout")
            except Exception as exc:  # noqa: BLE001 - noted; the caller decides
                log.warning("hibernate: %s failed: %s", name, exc)
                errors.append(f"{name}: {type(exc).__name__}")
            return None

        ck = await step("checkpoint", asyncio.to_thread(checkpoint_all, self.s.hermes_home), 20.0)
        errors += [f"checkpoint: {db} {st}" for db, st in (ck or {}).items() if st.startswith("error")]
        upload: str = "off"
        if self.checkpointer:
            stored = await step("upload", self.checkpointer.upload("hibernate"), 30.0)
            upload = "ok" if stored else "failed"
            if stored is False:
                errors.append("upload: not stored")
        reported = bool(await step("report", self.report_once(force=True), 8.0))
        if not reported and not any(e.startswith("report:") for e in errors):
            errors.append("report: not sent")
        bk: dict[str, Any] = {"status": "skipped", "reason": "not requested" if not backup else "not configured"}
        if backup and self.backup_configured():
            room = min(float(os.environ.get("HERMES_BACKUP_STOP_TIMEOUT", "45")), left() - 1)
            if self._backup_lock.locked():
                bk = {"status": "skipped", "reason": "a backup is already running"}
            elif room < 10:
                bk = {"status": "skipped", "reason": "no time left"}
                errors.append("backup: no time left")
            else:
                bk = await self.run_backup("hibernate", timeout=room)
                if bk.get("status") != "ok":
                    errors.append(f"backup: {bk.get('status')}")
        return {"checkpoint": ck, "upload": upload, "reported": reported, "backup": bk, "errors": errors}

    def _arm_pause_watchdog(self) -> None:
        """No resume this long after prepare means the freeze never happened: dial the edge again with the current token."""
        if self._pause_watchdog and not self._pause_watchdog.done():
            self._pause_watchdog.cancel()
        limit = float(os.environ.get("HERMES_HIBERNATE_PAUSE_MAX_S", str(HIBERNATE_PAUSE_MAX_S)))

        async def watch() -> None:
            await asyncio.sleep(limit)
            if self.tunnel and self.tunnel.paused:
                log.warning("hibernate: no resume %.0f s after prepare; the tunnel dials again", limit)
                self.tunnel.resume()

        self._pause_watchdog = asyncio.create_task(watch())

    def set_instance_token(self, token: str) -> None:
        """Every copy of the instance token but the tunnel's, which tunnel.resume(token) swaps (it also redials a socket
        opened with the old one). Everything else reads ``self.s.instance_token`` (control_proxy, swarm, time, files)."""
        self.s.instance_token = token
        if self.checkpointer:
            self.checkpointer.token = token
            self.checkpointer.failures, self.checkpointer.retry_at, self.checkpointer.refused_fp = 0, 0.0, None
        self.edu.token = token
        if "HERMES_INSTANCE_TOKEN" in os.environ:   # load_fd_secrets put it there; this process is not dumpable
            os.environ["HERMES_INSTANCE_TOKEN"] = token

    def hibernate_resume(self, data: Any) -> tuple[int, Any]:
        """``POST /hibernate/resume {token}``: the rotated instance token everywhere, the tunnel dials now (out of a pause
        or a backoff after a 401 with the revoked one), then a report and the wake-time syncs in the background."""
        token = data.get("token") if isinstance(data, dict) else None
        if not isinstance(token, str) or not INSTANCE_TOKEN_RE.fullmatch(token):
            return 400, {"error": {"code": "invalid", "message": "token must be 1-256 characters: letters, digits, _ or -"}}
        rotated = token != self.s.instance_token
        self.set_instance_token(token)
        if self._pause_watchdog and not self._pause_watchdog.done():
            self._pause_watchdog.cancel()
        if self.tunnel:
            self.tunnel.resume(token)
        # Control calls since the restore failed with the revoked token: the next report goes now, not after a back-off.
        self._post_failures, self._post_retry_at = 0, 0.0
        if self.s.api_url:
            self._spawn(self._after_resume())
        log.info("hibernate: resumed (token %s)", "rotated" if rotated else "unchanged")
        return 200, {"ok": True}

    async def _after_resume(self) -> None:
        """What a cold boot does on its own: report, then catch up on what changed while frozen (signed-out computers,
        plan / org / approval settings, connections)."""
        try:
            await self.report_once(force=True)
        except Exception:  # noqa: BLE001
            log.exception("hibernate: activity report after resume failed")
        if self.tunnel:
            self.reconcile_nodes_soon(force=True)
        self.connections.kick.set()
        await self.refresh_work("hibernate")

    async def _session_exists(self, session_id: str) -> bool | None:
        """Upstream still has this chat: True, False (404), or None when it can't tell (down, other errors)."""
        key = self.s.local_api_key()
        try:
            r = await self.http.get(self.s.api_base + f"/api/sessions/{quote(session_id, safe='')}", timeout=5.0,
                                    headers={"Authorization": f"Bearer {key}"} if key else {})
        except httpx.HTTPError:
            return None
        return True if r.status_code == 200 else False if r.status_code == 404 else None

    async def forget_chat_shots(self, session_id: str, *, delay: float = 0.0) -> int:
        """Delete a deleted chat's computer screenshots. Waits ``delay`` for the delete to land upstream, and keeps
        them when the chat still exists or upstream can't say. Never raises."""
        try:
            if delay:
                await asyncio.sleep(delay)
            if await self._session_exists(session_id) is not False:
                return 0
            gone = await asyncio.to_thread(self.files.forget_shots, session_id)
            if gone:
                log.info("files: removed %d screenshot(s) of a deleted chat", gone)
            return gone
        except Exception as exc:  # noqa: BLE001
            log.info("files: screenshots of a deleted chat not removed yet: %s", exc)
            return 0

    async def forget_chat_wakes(self, session_id: str, *, delay: float = 0.0) -> int:
        """Cancel a deleted chat's pending wake-ups (``wake_me``): nothing must fire into a chat that is gone (review #8).
        Waits ``delay`` for the delete to land upstream and keeps them when the chat still exists or upstream can't say
        (a wake that then meets the deleted chat fails at once on its 404). Never raises; never creates swarm.db."""
        try:
            if delay:
                await asyncio.sleep(delay)
            store = self.swarm.store
            if not await asyncio.to_thread(lambda: store.exists() and bool(swarm_wake.pending(store, session_id))):
                return 0
            if await self._session_exists(session_id) is not False:
                return 0
            ids = await asyncio.to_thread(swarm_wake.cancel_chat, store, session_id, reason="the chat was deleted")
            if ids:
                log.info("swarm: cancelled %d wake-up(s) of a deleted chat", len(ids))
            return len(ids)
        except Exception as exc:  # noqa: BLE001
            log.info("swarm: wake-ups of a deleted chat not cancelled: %s", exc)
            return 0

    async def sweep_chat_shots(self) -> int:
        """Screenshots whose chat is gone (deleted while the agent was down, or by another path) go too."""
        gone = 0
        for sid in await asyncio.to_thread(self.files.shot_sessions):
            gone += await self.forget_chat_shots(sid)
        return gone

    async def shot_sweep_loop(self) -> None:
        await asyncio.sleep(SHOT_SWEEP_FIRST)
        while True:
            await self.sweep_chat_shots()
            await asyncio.sleep(SHOT_SWEEP_EVERY)

    async def nightly_backup_loop(self) -> None:
        # Spread instances over the hour by a stable hash of the instance id.
        jitter = (sum(self.s.instance_id.encode()) % 60) if self.s.instance_id else 0
        while True:
            now = datetime.now(timezone.utc)
            target = now.replace(hour=self.s.backup_hour_utc % 24, minute=jitter, second=0, microsecond=0)
            if target <= now:
                target += timedelta(days=1)
            await asyncio.sleep((target - now).total_seconds())
            await asyncio.to_thread(checkpoint_all, self.s.hermes_home)
            res = await self.run_backup("nightly", timeout=3600)
            log.info("backup: nightly %s", res)

    async def hibernate_socket(self, method: str, p: str, body: bytes, peer: Any) -> tuple[int, Any]:
        # Root in the sandbox only: control's `docker exec -u 0 … vixi-hibernate`. Never the gateway, never the model's
        # terminal (both run as hermes), never an in-process call (peer None).
        if getattr(peer, "kind", None) != "root":
            log.warning("socket: refused %s %s from %s pid %s", method, p, getattr(peer, "kind", "internal"),
                        getattr(peer, "pid", None))
            return 403, {"error": {"code": "forbidden", "message": "Only root in the sandbox may hibernate this instance."}}
        if p not in ("/hibernate/prepare", "/hibernate/resume"):
            return 404, {"error": {"code": "not_found", "message": p}}
        if method != "POST":
            return _bad_method()
        try:
            data = json.loads(body) if body else {}
        except ValueError:
            return 400, {"error": {"code": "invalid", "message": "invalid JSON"}}
        # vixi-hibernate cannot be sure who listens on this socket's path (its dir is writable by the model's uid), so it
        # sends a nonce, the new token sealed under the current one, and trusts a 200 only with this proof of that key.
        key = None
        if isinstance(data, dict) and isinstance(nonce := data.get("nonce"), str) and re.fullmatch(r"[0-9a-f]{32}", nonce):
            key = self._hib_key(self.s.instance_token, nonce)
        if p == "/hibernate/resume" and isinstance(data, dict) and "sealed" in data:
            token = self._hib_unseal(key, data.get("sealed"))
            if token is None:
                return 400, {"error": {"code": "invalid", "message": "the sealed token does not open with this instance's token"}}
            data = {"token": token}
        status, out = await self.hibernate_prepare(data) if p == "/hibernate/prepare" else self.hibernate_resume(data)
        if key is not None and status == 200 and isinstance(out, dict):
            import hashlib, hmac  # noqa: E401, PLC0415
            out = {**out, "proof": hmac.new(key, b"ok " + p.encode(), hashlib.sha256).hexdigest()}
        return status, out

    @staticmethod
    def _hib_key(token: str, nonce: str) -> bytes:
        """The seal's key for one vixi-hibernate call (the same construction as the helper's)."""
        import hashlib, hmac  # noqa: E401, PLC0415
        return hmac.new(token.encode(), b"vixi-hibernate v1 " + nonce.encode(), hashlib.sha256).digest()

    @staticmethod
    def _hib_unseal(key: bytes | None, sealed: Any) -> str | None:
        """``{ct, tag}`` (hex): the token XOR an HMAC-SHA256 keystream, authenticated; None when it does not open."""
        import hashlib, hmac  # noqa: E401, PLC0415
        if key is None or not isinstance(sealed, dict) or not all(isinstance(sealed.get(k), str) for k in ("ct", "tag")):
            return None
        try:
            ct = bytes.fromhex(sealed["ct"])
        except ValueError:
            return None
        tag = hmac.new(key, b"tag " + ct, hashlib.sha256).hexdigest().encode()
        if len(ct) > 256 or not hmac.compare_digest(sealed["tag"].encode(), tag):
            return None
        ks = b"".join(hmac.new(key, b"enc %d" % i, hashlib.sha256).digest() for i in range((len(ct) + 31) // 32))
        try:
            return bytes(a ^ b for a, b in zip(ct, ks)).decode("ascii")
        except UnicodeDecodeError:
            return None
