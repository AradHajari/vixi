"""Make the Connections tab take effect inside the instance (connection applier).

Control lists the user's connections (``GET /internal/instance/connections``: states + a ``credentialRev``
per stored credential, never secrets). The agent polls it while awake (and at boot), and for each connection
that lives *in* the instance applies or removes it, idempotently:

* ``telegram`` (bot token): ``telegram_config.py enable`` (token on stdin) → TELEGRAM_BOT_TOKEN in
  ``$HERMES_HOME/.env``, ``telegram-platform`` plugin on, gateway restart. Bots connected through the guided flow carry
  the owner's Telegram id (``owner_id``): it is preset as the only allowed user, no pairing code. Older bots stay
  owner-only via upstream pairing (see telegram_config.py). Disconnect → token removed, plugin off, restart.
* ``claude_code``: ``$HERMES_HOME/.hermes-cloud/coding/claude.env`` (0600) read by the image's ``claude`` wrapper.
* ``codex``: ``~/.codex/auth.json`` (0600) for the ``codex`` CLI.
* ``site_logins``: mirrored into upstream's model-blind browser vault (``vault_sync.py``).
* ``whatsapp`` / ``telegram_account``: disconnected in Settings while linked here → unlink locally.

The vault is read (an audited control call) only when ``credentialRev`` differs from what was applied.
Secret values are never logged; exceptions from calls that carry a token are logged by type only.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.connections")

ListFetcher = Callable[[], Awaitable["list[dict[str, Any]] | None"]]
VaultGetter = Callable[[str], Awaitable["dict[str, str] | None"]]
Runner = Callable[[list[str], "bytes | None", float], Awaitable["tuple[int, str]"]]

ACTIVE = ("connected", "needs_attention")
MANAGED = ("telegram", "claude_code", "codex", "site_logins")
CLAUDE_KEYS = ("CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY")


def _write_private(path: Path, data: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(path.parent, 0o700)
    except OSError:
        pass
    tmp = path.with_name(path.name + ".hermes-cloud.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(data)
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def _remove(path: Path) -> bool:
    try:
        path.unlink()
        return True
    except FileNotFoundError:
        return False


# A list this old is still served to a chat turn while the sync loop refreshes it (the loop runs every minute).
STALE_MAX_S = 180.0

class ConnectionManager:
    def __init__(self, *, home: Path, fetch_list: ListFetcher, vault_get: VaultGetter, run: Runner,
                 restart_gateway: Callable[[], Awaitable[None]], telegram_cmd: list[str], vault_sync_cmd: list[str],
                 bot_info: Callable[[str], Awaitable["dict[str, Any] | None"]] | None = None,
                 on_remote: dict[str, Callable[[dict[str, Any]], Awaitable[None]]] | None = None,
                 interval: float = 60.0, max_age: float = 30.0, codex_home: Path | None = None) -> None:
        self.home = home
        self.fetch_list = fetch_list
        self.vault_get = vault_get
        self.run = run
        self.restart_gateway = restart_gateway
        self.telegram_cmd = telegram_cmd
        self.vault_sync_cmd = vault_sync_cmd
        self.bot_info = bot_info
        self.on_remote = on_remote or {}
        self.interval = interval
        self.max_age = max_age
        self.codex_home = codex_home or Path(os.environ.get("CODEX_HOME") or (home / ".codex"))
        self._cache: list[dict[str, Any]] | None = None
        self._cache_at = 0.0
        self._lock = asyncio.Lock()
        self.kick = asyncio.Event()

    # ------------------------------------------------------------------ paths/state
    @property
    def state_file(self) -> Path:
        return self.home / ".hermes-cloud" / "connections-applied.json"

    @property
    def claude_env(self) -> Path:
        return self.home / ".hermes-cloud" / "coding" / "claude.env"

    @property
    def codex_auth(self) -> Path:
        return self.codex_home / "auth.json"

    def applied(self) -> dict[str, Any]:
        try:
            d = json.loads(self.state_file.read_text(encoding="utf-8"))
            return d if isinstance(d, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save(self, d: dict[str, Any]) -> None:
        _write_private(self.state_file, json.dumps(d))

    def telegram_paired(self) -> bool:
        f = self.home / "platforms" / "pairing" / "telegram-approved.json"
        try:
            return bool(json.loads(f.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            return False

    # ------------------------------------------------------------------ list (socket /connections)
    async def connections(self, max_age: float | None = None, *, serve_stale: bool = False) -> list[dict[str, Any]] | None:
        """The cached list. Past ``max_age`` it is fetched from control, unless ``serve_stale`` and a list newer than
        STALE_MAX_S exists: that list is returned at once and the sync loop is kicked to refresh it. A chat turn reads
        this on its critical path (system prompt, Connect-card note), so it must not wait for a control round trip."""
        age = self.max_age if max_age is None else max_age
        waited = time.monotonic() - self._cache_at
        if self._cache is not None and waited > age and serve_stale and waited <= STALE_MAX_S:
            self.kick.set()
        elif self._cache is None or waited > age:
            fresh = await self.fetch_list()
            if fresh is not None:
                self._cache, self._cache_at = fresh, time.monotonic()
        if self._cache is None:
            return None
        return [self._with_detail(c) for c in self._cache]

    def _with_detail(self, c: dict[str, Any]) -> dict[str, Any]:
        out = {k: c[k] for k in ("id", "name", "kind", "state", "account", "unlocks", "configured",
                                 "access", "limited", "needsReconnect", "missingScopes", "connectUrl") if k in c}
        if c.get("id") == "telegram" and c.get("state") in ACTIVE:
            st = self.applied().get("telegram") or {}
            out["detail"] = {"bot": st.get("bot"), "paired": bool(st.get("owner")) or self.telegram_paired(), "active": bool(st.get("rev"))}
        return out

    # ------------------------------------------------------------------ apply
    async def sync(self) -> dict[str, str]:
        """Fetch the list and apply every managed connection; returns {id: action} for what changed."""
        async with self._lock:
            lst = await self.fetch_list()
            if lst is None:
                return {}
            self._cache, self._cache_at = lst, time.monotonic()
            by_id = {c.get("id"): c for c in lst if isinstance(c, dict)}
            done: dict[str, str] = {}
            for cid in MANAGED:
                try:
                    act = await self._apply_one(cid, by_id.get(cid) or {})
                except Exception as exc:  # noqa: BLE001 - one connection never blocks the others
                    log.warning("connections: applying %s failed (%s)", cid, type(exc).__name__)
                    act = "error"
                if act:
                    done[cid] = act
            for cid, cb in self.on_remote.items():
                if cid in by_id:
                    try:
                        await cb(by_id[cid])
                    except Exception as exc:  # noqa: BLE001
                        log.warning("connections: %s reconcile failed (%s)", cid, type(exc).__name__)
            if done:
                log.info("connections: %s", ", ".join(f"{k}={v}" for k, v in sorted(done.items())))
            return done

    async def _apply_one(self, cid: str, c: dict[str, Any]) -> str | None:
        applied = self.applied()
        cur = applied.get(cid) or {}
        rev = c.get("credentialRev")
        want = c.get("state") in ACTIVE and bool(rev)
        if want and cur.get("rev") == rev:
            return None
        if not want:
            if not cur:
                return None
            await getattr(self, f"_remove_{cid}")()
            applied.pop(cid, None)
            self._save(applied)
            return "removed"
        values = await self.vault_get(f"connection:{cid}")
        if not values:
            return None  # transient (control unreachable) or nothing stored: retry next round
        extra = await getattr(self, f"_apply_{cid}")(values)
        if extra is None:
            return "invalid"
        applied = self.applied()
        applied[cid] = {"rev": rev, "at": int(time.time()), **extra}
        self._save(applied)
        return "applied"

    # telegram bot ---------------------------------------------------------
    async def _apply_telegram(self, v: dict[str, str]) -> dict[str, Any] | None:
        token = (v.get("bot_token") or "").strip()
        if not token:
            return None
        owner = (v.get("owner_id") or "").strip()
        owner = owner if owner.isdigit() else ""
        stdin = json.dumps({"token": token, "owner_id": owner}) if owner else token
        code, out = await self.run([*self.telegram_cmd, "enable"], stdin.encode(), 60)
        if code != 0:
            log.warning("telegram: enabling the bot failed (%s): %s", code, out.replace(token, "[token]")[-300:])
            raise RuntimeError("telegram enable failed")
        await self.restart_gateway()
        extra: dict[str, Any] = {"owner": True} if owner else {}
        if (v.get("bot_username") or "").strip():
            extra["bot"] = "@" + v["bot_username"].strip().lstrip("@")
        elif self.bot_info:
            info = await self.bot_info(token)
            if info and info.get("username"):
                extra["bot"] = "@" + str(info["username"])
        return extra

    async def _remove_telegram(self) -> None:
        code, out = await self.run([*self.telegram_cmd, "disable"], None, 60)
        if code != 0:
            log.warning("telegram: disabling the bot failed (%s): %s", code, out[-300:])
        await self.restart_gateway()

    # claude code ------------------------------------------------------------
    async def _apply_claude_code(self, v: dict[str, str]) -> dict[str, Any] | None:
        lines = [f"{k}={v[k].strip()}" for k in CLAUDE_KEYS if v.get(k, "").strip() and "\n" not in v[k].strip()]
        if not lines:
            return None
        _write_private(self.claude_env, "\n".join(lines[:1]) + "\n")
        return {"kind": lines[0].split("=", 1)[0]}

    async def _remove_claude_code(self) -> None:
        _remove(self.claude_env)

    # codex ------------------------------------------------------------------
    async def _apply_codex(self, v: dict[str, str]) -> dict[str, Any] | None:
        raw = v.get("auth.json") or ""
        try:
            json.loads(raw)
        except ValueError:
            return None
        _write_private(self.codex_auth, raw)
        return {}

    async def _remove_codex(self) -> None:
        _remove(self.codex_auth)

    # saved site logins -------------------------------------------------------
    async def _sync_logins(self, logins: list[dict[str, str]]) -> dict[str, Any]:
        code, out = await self.run(self.vault_sync_cmd, json.dumps({"logins": logins}).encode(), 60)
        if code != 0:
            log.warning("site logins: vault sync failed (%s): %s", code, out[-200:])
            raise RuntimeError("vault sync failed")
        try:
            return json.loads(out.strip().splitlines()[-1])
        except (ValueError, IndexError):
            return {}

    async def _apply_site_logins(self, v: dict[str, str]) -> dict[str, Any] | None:
        logins: list[dict[str, str]] = []
        try:  # control sends every saved site as JSON in `logins`; older control only the newest as plain fields
            parsed = json.loads(v.get("logins") or "[]")
            logins = [x for x in parsed if isinstance(x, dict) and x.get("site") and x.get("username") and x.get("password")]
        except ValueError:
            pass
        if not logins and v.get("site") and v.get("username") and v.get("password"):
            logins = [{"site": v["site"], "username": v["username"], "password": v["password"]}]
        if not logins:
            return None
        await self._sync_logins([{"site": x["site"], "username": x["username"], "password": x["password"]} for x in logins])
        return {"sites": [x["site"] for x in logins]}

    async def _remove_site_logins(self) -> None:
        await self._sync_logins([])

    # ------------------------------------------------------------------ loop
    async def loop(self) -> None:
        while True:
            try:
                await self.sync()
            except Exception:  # noqa: BLE001
                log.exception("connections: sync failed")
            self.kick.clear()
            try:
                await asyncio.wait_for(self.kick.wait(), timeout=self.interval)
            except asyncio.TimeoutError:
                pass
