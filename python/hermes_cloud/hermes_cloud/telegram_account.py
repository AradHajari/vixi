"""Telegram *account* (the user's own, not a bot) for the Connections tab → Telegram account.

Linking is Telethon's QR login: the instance shows ``tg://login?token=…`` as a QR, the user scans it in
Telegram → Settings → Devices → Link Desktop Device. Accounts with a cloud password (2FA) then need that
password: the client sends it straight to this instance over the edge (``POST …/telegram/link/password``);
it is used once for the SRP check and never stored, logged, sent to control or shown to the model.

The session string lives only here: ``$HERMES_HOME/platforms/telegram_account/session`` (0600). The client is
created with ``receive_updates=False`` and has no event handlers, so incoming messages never trigger anything;
the model reads and sends only through the telegram_* tools (plugin → agent socket → this module).

Needs the deployment's Telegram API app (TELEGRAM_API_ID / TELEGRAM_API_HASH, given to the agent only).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.telegram_account")


class SignedOut(LookupError):
    """The linked Telegram session was signed out (the tool result asks for a Reconnect, not a Connect)."""

Reporter = Callable[[str, "str | None"], Awaitable[bool]]
MAX_TEXT = 4000


def _iso(d: Any) -> str | None:
    if isinstance(d, datetime):
        return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    return None


def _name(entity: Any) -> str:
    if entity is None:
        return ""
    title = getattr(entity, "title", None)
    if title:
        return str(title)
    parts = [getattr(entity, "first_name", None) or "", getattr(entity, "last_name", None) or ""]
    n = " ".join(p for p in parts if p).strip()
    return n or (("@" + entity.username) if getattr(entity, "username", None) else str(getattr(entity, "id", "")))


def _kind(entity: Any) -> str:
    cls = type(entity).__name__.lower()
    if "channel" in cls:
        return "group" if getattr(entity, "megagroup", False) else "channel"
    if "chat" in cls:
        return "group"
    return "bot" if getattr(entity, "bot", False) else "user"


def _text(msg: Any) -> str:
    t = getattr(msg, "message", None) or ""
    media = getattr(msg, "media", None)
    if media is not None:
        label = {"MessageMediaPhoto": "[photo]", "MessageMediaDocument": "[file]", "MessageMediaGeo": "[location]",
                 "MessageMediaContact": "[contact]", "MessageMediaPoll": "[poll]", "MessageMediaWebPage": ""}.get(
            type(media).__name__, "[media]")
        if getattr(msg, "voice", None):
            label = "[voice message]"
        elif getattr(msg, "video", None):
            label = "[video]"
        elif getattr(msg, "sticker", None):
            label = "[sticker]"
        t = (label + (" " + t if t else "")).strip() if label else t
    return t[:MAX_TEXT]


class TelegramAccount:
    def __init__(self, *, home: Path, api_id: str, api_hash: str, report: Reporter, ttl: float = 300.0,
                 client_factory: Callable[..., Any] | None = None, errors: dict[str, type] | None = None,
                 on_activity: Callable[[], None] | None = None) -> None:
        self.home = home
        self.api_id = api_id
        self.api_hash = api_hash
        self.report = report
        self.ttl = ttl
        self._factory = client_factory
        self._errors = errors
        self.on_activity = on_activity
        self.status = "idle"
        self.qr: str | None = None
        self.qr_expires: float | None = None
        self.account: str | None = None
        self.error: str | None = None
        self.hint: str | None = None
        self.expires_at: float | None = None
        self._pending: Any = None  # client during linking
        self._client: Any = None   # connected client for tools
        self._task: asyncio.Task | None = None
        self._bg: set[asyncio.Task] = set()
        self._lock = asyncio.Lock()
        self._password: asyncio.Future | None = None

    # ------------------------------------------------------------------ setup
    @property
    def configured(self) -> bool:
        return bool(self.api_id and self.api_hash)

    @property
    def session_file(self) -> Path:
        return self.home / "platforms" / "telegram_account" / "session"

    @property
    def state_file(self) -> Path:
        return self.home / ".hermes-cloud" / "telegram_account.json"

    def _err(self, name: str) -> type:
        if self._errors is None:
            from telethon import errors as te  # noqa: PLC0415
            self._errors = {"password_needed": te.SessionPasswordNeededError,
                            "password_invalid": te.PasswordHashInvalidError}
        return self._errors[name]

    def _new_client(self, session: str = "") -> Any:
        if self._factory is not None:
            return self._factory(session)
        from telethon import TelegramClient  # noqa: PLC0415
        from telethon.sessions import StringSession  # noqa: PLC0415
        return TelegramClient(StringSession(session or None), int(self.api_id), self.api_hash,
                              device_model="Vixi AI", system_version="Linux", app_version="Vixi AI 0.1",
                              receive_updates=False)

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

    def _save_session(self, s: str) -> None:
        self.session_file.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(self.session_file.parent, 0o700)
        tmp = self.session_file.with_name("session.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(s)
        tmp.replace(self.session_file)

    def linked(self) -> bool:
        return self.session_file.exists() and bool(self._read_state().get("account"))

    def linking(self) -> bool:
        return self._task is not None and not self._task.done()

    def view(self) -> dict[str, Any]:
        if not self.configured:
            return {"status": "error", "error": "Telegram is not set up on this Vixi AI server yet."}
        if not self.linking() and self.status not in ("error",) and self.linked():
            self.status, self.account, self.qr = "connected", self._read_state().get("account"), None
        out: dict[str, Any] = {"status": self.status}
        if self.status == "qr" and self.qr:
            out["qr"] = self.qr
            if self.qr_expires:
                out["qrExpiresIn"] = max(0, int(self.qr_expires - time.time()))
        if self.status == "password" and self.hint:
            out["hint"] = self.hint
        if self.account:
            out["account"] = self.account
        if self.error and self.status in ("error", "password"):
            out["error"] = self.error
        if self.expires_at and self.status in ("starting", "qr", "password"):
            out["expiresIn"] = max(0, int(self.expires_at - time.time()))
        return out

    # ------------------------------------------------------------------ linking
    async def start(self) -> dict[str, Any]:
        async with self._lock:
            if self.on_activity:
                self.on_activity()
            if not self.configured or self.linking():
                return self.view()
            if self.linked():
                st = self._read_state()
                if not st.get("reported"):
                    self._spawn(self._report_connected(st.get("account")))
                return self.view()
            self.status, self.qr, self.account, self.error, self.hint = "starting", None, None, None, None
            self.expires_at = time.time() + self.ttl
            self._task = asyncio.create_task(self._link())
            await asyncio.sleep(0)
            return self.view()

    async def _link(self) -> None:
        client = self._new_client()
        self._pending = client
        try:
            async with asyncio.timeout(self.ttl):
                await client.connect()
                qr = await client.qr_login()
                user = None
                while user is None:
                    self.status, self.qr = "qr", qr.url
                    exp = getattr(qr, "expires", None)
                    self.qr_expires = exp.timestamp() if isinstance(exp, datetime) else time.time() + 30
                    try:
                        user = await qr.wait(max(5.0, min(60.0, self.qr_expires - time.time() + 1)))
                    except asyncio.TimeoutError:
                        await qr.recreate()
                    except self._err("password_needed"):
                        user = await self._password_step(client)
                self.status, self.qr = "linking", None
                await self._finish(client, user)
        except TimeoutError:
            waiting_pw = self.status == "password"
            self.status, self.qr = "error", None
            self.error = "Timed out waiting for the password. Try again." if waiting_pw else "The QR code expired. Try again."
            await self._drop(client)
        except asyncio.CancelledError:
            await self._drop(client)
            raise
        except Exception as exc:  # noqa: BLE001 - Telethon RPC errors; never include a password
            log.warning("telegram account: linking failed (%s)", type(exc).__name__)
            self.status, self.qr, self.error = "error", None, f"Telegram linking failed ({type(exc).__name__}). Try again."
            await self._drop(client)
        finally:
            self._pending = None
            self._password = None

    async def _password_step(self, client: Any) -> Any:
        """2FA: wait for the client app to send the cloud password (several tries allowed)."""
        try:
            pw = await client(self._password_request()) if self._factory is None else None
            self.hint = getattr(pw, "hint", None) or None
        except Exception:  # noqa: BLE001 - the hint is cosmetic
            self.hint = None
        self.status, self.qr, self.error = "password", None, None
        while True:
            self._password = asyncio.get_running_loop().create_future()
            password = await self._password
            try:
                return await client.sign_in(password=password)
            except self._err("password_invalid"):
                self.error = "That password is not right. Try again."
            finally:
                password = None  # noqa: F841 - drop the reference

    @staticmethod
    def _password_request():
        from telethon.tl.functions.account import GetPasswordRequest  # noqa: PLC0415
        return GetPasswordRequest()

    async def submit_password(self, password: Any) -> dict[str, Any]:
        if not isinstance(password, str) or not password or len(password) > 256:
            return {**self.view(), "error": "Enter your Telegram password."}
        if self.status != "password" or self._password is None or self._password.done():
            return self.view()
        self.error = None
        self._password.set_result(password)
        del password
        for _ in range(100):  # let the SRP check run (bounded wait so the HTTP call returns promptly)
            await asyncio.sleep(0.05)
            if self.status != "password" or (self._password is not None and not self._password.done() and self.error):
                break
        return self.view()

    async def _finish(self, client: Any, user: Any) -> None:
        me = user or await client.get_me()
        username = getattr(me, "username", None)
        account = f"@{username}" if username else (_name(me) or "Telegram")
        self._save_session(client.session.save())
        self._write_state({"account": account, "userId": getattr(me, "id", None), "linkedAt": int(time.time()), "reported": False})
        self.status, self.account, self.error = "connected", account, None
        self._client = client  # keep the authorized connection for the tools
        self._spawn(self._report_connected(account))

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
            was = self.linked()
            client = self._client
            self._client = None
            if was:
                try:
                    if client is None:
                        client = self._new_client(self.session_file.read_text(encoding="utf-8"))
                        await client.connect()
                    await client.log_out()  # ends the session on Telegram's side too
                except Exception as exc:  # noqa: BLE001
                    log.warning("telegram account: log_out failed (%s); removing the local session", type(exc).__name__)
                    await self._drop(client)
            for f in (self.session_file, self.state_file):
                try:
                    f.unlink()
                except FileNotFoundError:
                    pass
            self.status, self.qr, self.account, self.error, self.expires_at, self.hint = "idle", None, None, None, None, None
        self._spawn(self.report("not_connected", None))
        return self.view()

    async def sync_remote(self, c: dict[str, Any]) -> None:
        """Connection applier hook: disconnected in the Connections tab while linked here → log out."""
        if not self.linked():
            return
        st = self._read_state()
        if not st.get("reported"):
            await self._report_connected(st.get("account"))
        elif c.get("state") == "not_connected":
            log.info("telegram account: disconnected in Connections; logging out")
            await self.unlink()

    # ------------------------------------------------------------------ tools
    async def _ready(self) -> Any:
        if not self.configured:
            raise LookupError("Telegram is not set up on this Vixi AI server.")
        if not self.linked():
            raise LookupError("No Telegram account is connected.")
        if self._client is None:
            client = self._new_client(self.session_file.read_text(encoding="utf-8"))
            await client.connect()
            if not await client.is_user_authorized():
                await self._drop(client)
                raise SignedOut("The Telegram session was signed out.")
            self._client = client
        return self._client

    async def _entity(self, client: Any, ref: Any) -> Any:
        r = str(ref or "").strip()
        if not r:
            raise ValueError("chat is required")
        key: Any = int(r) if r.lstrip("-").isdigit() and not r.startswith("+") else r
        try:
            return await client.get_entity(key)
        except (ValueError, TypeError):
            await client.get_dialogs(limit=200)  # fills the entity cache for ids seen in dialogs
            return await client.get_entity(key)

    async def chats(self, limit: int = 20) -> dict[str, Any]:
        client = await self._ready()
        out = []
        for d in await client.get_dialogs(limit=max(1, min(int(limit or 20), 100))):
            ent = getattr(d, "entity", None)
            msg = getattr(d, "message", None)
            out.append({"id": getattr(d, "id", None), "name": getattr(d, "name", None) or _name(ent),
                        "type": _kind(ent), "username": getattr(ent, "username", None),
                        "unread": getattr(d, "unread_count", 0),
                        "last": {"text": _text(msg)[:200], "at": _iso(getattr(msg, "date", None)),
                                 "fromMe": bool(getattr(msg, "out", False))} if msg is not None else None})
        return {"ok": True, "chats": out}

    async def read(self, chat: Any, limit: int = 30, since: str | None = None) -> dict[str, Any]:
        client = await self._ready()
        ent = await self._entity(client, chat)
        cutoff = None
        if since:
            try:
                cutoff = datetime.fromisoformat(str(since).replace("Z", "+00:00"))
                if cutoff.tzinfo is None:
                    cutoff = cutoff.replace(tzinfo=timezone.utc)
            except ValueError:
                return {"ok": False, "error": {"code": "invalid", "message": "since must be an ISO date/time"}}
        msgs = []
        for m in await client.get_messages(ent, limit=max(1, min(int(limit or 30), 200))):
            d = getattr(m, "date", None)
            if cutoff and isinstance(d, datetime) and (d if d.tzinfo else d.replace(tzinfo=timezone.utc)) < cutoff:
                break
            sender = getattr(m, "sender", None)
            msgs.append({"id": getattr(m, "id", None), "at": _iso(d), "fromMe": bool(getattr(m, "out", False)),
                         "sender": "me" if getattr(m, "out", False) else _name(sender) or None, "text": _text(m)})
        msgs.reverse()
        return {"ok": True, "chat": {"id": getattr(ent, "id", None), "name": _name(ent), "type": _kind(ent)},
                "messages": msgs}

    async def find_contact(self, query: str) -> dict[str, Any]:
        client = await self._ready()
        q = str(query or "").strip().lstrip("@").lower()
        if not q:
            return {"ok": False, "error": {"code": "invalid", "message": "query is required"}}
        seen: dict[Any, dict[str, Any]] = {}
        for d in await client.get_dialogs(limit=200):
            ent = getattr(d, "entity", None)
            name = getattr(d, "name", None) or _name(ent)
            uname = (getattr(ent, "username", None) or "")
            if q in name.lower() or (uname and q in uname.lower()):
                seen[getattr(d, "id", None)] = {"id": getattr(d, "id", None), "name": name, "type": _kind(ent),
                                                "username": uname or None, "phone": getattr(ent, "phone", None)}
        try:
            from telethon.tl.functions.contacts import SearchRequest  # noqa: PLC0415
            res = await client(SearchRequest(q=q, limit=10)) if self._factory is None else None
            for u in getattr(res, "users", []) or []:
                seen.setdefault(getattr(u, "id", None), {"id": getattr(u, "id", None), "name": _name(u), "type": _kind(u),
                                                         "username": getattr(u, "username", None),
                                                         "phone": getattr(u, "phone", None)})
        except Exception:  # noqa: BLE001 - dialog matches are enough
            pass
        return {"ok": True, "matches": list(seen.values())[:15]}

    async def send(self, to: Any, text: str) -> dict[str, Any]:
        client = await self._ready()
        if not isinstance(text, str) or not text.strip():
            return {"ok": False, "error": {"code": "invalid", "message": "text is required"}}
        ent = await self._entity(client, to)
        m = await client.send_message(ent, text[:MAX_TEXT])
        return {"ok": True, "sent": {"to": _name(ent), "chatId": getattr(ent, "id", None), "messageId": getattr(m, "id", None)}}

    # ------------------------------------------------------------------ helpers
    async def _drop(self, client: Any) -> None:
        if client is None:
            return
        try:
            await client.disconnect()
        except Exception:  # noqa: BLE001
            pass

    def _spawn(self, coro: Awaitable[Any]) -> None:
        t = asyncio.ensure_future(coro)
        self._bg.add(t)
        t.add_done_callback(self._bg.discard)

    async def idle(self) -> None:
        while (self._task and not self._task.done()) or self._bg:
            await asyncio.gather(*(x for x in [self._task, *self._bg] if x), return_exceptions=True)

    async def close(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        for t in list(self._bg):
            t.cancel()
        await asyncio.gather(*self._bg, return_exceptions=True)
        await self._drop(self._client)
        self._client = None
