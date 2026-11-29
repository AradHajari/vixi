"""Telegram account linking (QR + 2FA) and tools, against a fake Telethon client; agent routes."""
from __future__ import annotations

import asyncio
import json
import stat
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from hermes_cloud.telegram_account import TelegramAccount


class PwNeeded(Exception):
    pass


class PwInvalid(Exception):
    pass


ERRORS = {"password_needed": PwNeeded, "password_invalid": PwInvalid}
ME = SimpleNamespace(id=777, username="alex", first_name="Alex", last_name=None)
SAM = SimpleNamespace(id=1001, username="sam", first_name="Sam", last_name="Lee", phone="15551112222", bot=False)


class World:
    def __init__(self):
        self.script: list = []  # qr.wait outcomes: "timeout" | "password" | "ok"
        self.passwords: list[str] = []
        self.clients: list["FakeClient"] = []
        self.sent: list = []
        self.logged_out = 0
        self.authorized = True


class FakeQR:
    def __init__(self, w: World):
        self.w, self.n = w, 0
        self.url = "tg://login?token=AAA0"
        self.expires = datetime.now(timezone.utc) + timedelta(seconds=30)

    async def wait(self, timeout):
        await asyncio.sleep(0.01)
        step = self.w.script.pop(0) if self.w.script else "hang"
        if step == "timeout":
            raise asyncio.TimeoutError()
        if step == "password":
            raise PwNeeded()
        if step == "hang":
            await asyncio.sleep(3600)
        return ME

    async def recreate(self):
        self.n += 1
        self.url = f"tg://login?token=AAA{self.n}"


class FakeClient:
    def __init__(self, w: World, session: str):
        self.w, self.session_str = w, session
        self.session = SimpleNamespace(save=lambda: "SESSION-STRING")
        w.clients.append(self)

    async def connect(self):
        pass

    async def disconnect(self):
        pass

    async def qr_login(self):
        return FakeQR(self.w)

    async def sign_in(self, password=None):
        self.w.passwords.append(password)
        if password != "correct horse":
            raise PwInvalid()
        return ME

    async def get_me(self):
        return ME

    async def log_out(self):
        self.w.logged_out += 1

    async def is_user_authorized(self):
        return self.w.authorized

    async def get_dialogs(self, limit=20):
        msg = SimpleNamespace(message="see you at 7", date=datetime(2026, 10, 16, 9, tzinfo=timezone.utc), out=False, media=None)
        return [SimpleNamespace(id=1001, name="Sam Lee", entity=SAM, unread_count=2, message=msg)]

    async def get_entity(self, key):
        if key in (1001, "@sam", "sam"):
            return SAM
        raise ValueError("Could not find the input entity")

    async def get_messages(self, ent, limit=30):
        d = datetime(2026, 10, 16, 9, tzinfo=timezone.utc)
        return [SimpleNamespace(id=3, message="see you at 7", date=d, out=False, sender=SAM, media=None),
                SimpleNamespace(id=2, message="ok", date=d - timedelta(hours=1), out=True, sender=ME, media=None),
                SimpleNamespace(id=1, message="", date=d - timedelta(days=3), out=False, sender=SAM,
                                media=SimpleNamespace(), voice=True)]

    async def send_message(self, ent, text):
        self.w.sent.append((ent.id, text))
        return SimpleNamespace(id=99)


@pytest.fixture
def world():
    return World()


@pytest.fixture
def tg(tmp_path, world):
    reports = []

    async def report(state, account):
        reports.append((state, account))
        return True
    t = TelegramAccount(home=tmp_path, api_id="123456", api_hash="0" * 32, report=report, ttl=5,
                        client_factory=lambda s: FakeClient(world, s), errors=ERRORS)
    t.reports = reports
    return t


async def wait_status(t, *want, n=200):
    for _ in range(n):
        if t.view()["status"] in want:
            return t.view()
        await asyncio.sleep(0.01)
    raise AssertionError(f"status {t.view()} not in {want}")


async def test_qr_link_rotates_and_connects(tg, world, tmp_path):
    world.script = ["timeout", "ok"]
    v = await tg.start()
    assert v["status"] in ("starting", "qr")
    v = await wait_status(tg, "connected")
    assert v == {"status": "connected", "account": "@alex"}
    await tg.idle()
    assert tg.reports == [("connected", "@alex")]
    sess = tmp_path / "platforms" / "telegram_account" / "session"
    assert sess.read_text() == "SESSION-STRING" and stat.S_IMODE(sess.stat().st_mode) == 0o600
    assert json.loads((tmp_path / ".hermes-cloud" / "telegram_account.json").read_text())["reported"] is True
    # idempotent start once linked
    assert (await tg.start())["status"] == "connected"


async def test_two_factor_password_once_never_stored(tg, world, tmp_path):
    world.script = ["password"]
    await tg.start()
    v = await wait_status(tg, "password")
    assert "qr" not in v
    v = await tg.submit_password("wrong")
    assert v["status"] == "password" and "not right" in v["error"]
    v = await tg.submit_password("correct horse")
    v = await wait_status(tg, "connected")
    assert world.passwords == ["wrong", "correct horse"]
    on_disk = "".join(p.read_text(errors="ignore") for p in tmp_path.rglob("*") if p.is_file())
    assert "correct horse" not in on_disk and "wrong" not in on_disk
    assert (await tg.submit_password("again"))["status"] == "connected"  # ignored outside the password step
    assert (await tg.submit_password(""))["error"]


async def test_qr_expiry_and_unconfigured(tmp_path, world):
    async def report(*a):
        return True
    t = TelegramAccount(home=tmp_path, api_id="1", api_hash="x" * 32, report=report, ttl=0.2,
                        client_factory=lambda s: FakeClient(world, s), errors=ERRORS)
    await t.start()  # script empty → the QR is never scanned
    v = await wait_status(t, "error")
    assert "expired" in v["error"]
    u = TelegramAccount(home=tmp_path, api_id="", api_hash="", report=report)
    assert (await u.start())["status"] == "error" and "not set up" in u.view()["error"]


async def test_tools_and_unlink(tg, world, tmp_path):
    world.script = ["ok"]
    await tg.start()
    await wait_status(tg, "connected")
    chats = await tg.chats(5)
    assert chats["chats"][0] == {"id": 1001, "name": "Sam Lee", "type": "user", "username": "sam", "unread": 2,
                                 "last": {"text": "see you at 7", "at": "2026-10-16T09:00:00Z", "fromMe": False}}
    r = await tg.read("1001", 10, since="2026-10-15T00:00:00Z")
    assert [(m["sender"], m["text"]) for m in r["messages"]] == [("me", "ok"), ("Sam Lee", "see you at 7")]
    full = await tg.read("@sam")
    assert full["messages"][0]["text"] == "[voice message]"
    assert (await tg.read("@sam", since="bad"))["error"]["code"] == "invalid"
    found = await tg.find_contact("lee")
    assert found["matches"][0]["username"] == "sam" and found["matches"][0]["phone"] == "15551112222"
    assert await tg.send("@sam", "on my way") == {"ok": True, "sent": {"to": "Sam Lee", "chatId": 1001, "messageId": 99}}
    assert world.sent == [(1001, "on my way")]
    with pytest.raises(ValueError):
        await tg.send("@nobody", "x")
    # disconnected in Settings → log out and forget the session
    await tg.sync_remote({"id": "telegram_account", "state": "connected"})
    assert world.logged_out == 0
    await tg.sync_remote({"id": "telegram_account", "state": "not_connected"})
    await tg.idle()
    assert world.logged_out == 1 and not (tmp_path / "platforms" / "telegram_account" / "session").exists()
    assert tg.reports[-1] == ("not_connected", None)
    with pytest.raises(LookupError):
        await tg.chats()


async def test_restored_session_reconnects_for_tools(tg, world, tmp_path):
    (tmp_path / "platforms" / "telegram_account").mkdir(parents=True)
    (tmp_path / "platforms" / "telegram_account" / "session").write_text("SAVED")
    (tmp_path / ".hermes-cloud").mkdir()
    (tmp_path / ".hermes-cloud" / "telegram_account.json").write_text(json.dumps({"account": "@alex", "reported": True}))
    assert tg.view() == {"status": "connected", "account": "@alex"}
    assert (await tg.chats())["ok"] and world.clients[-1].session_str == "SAVED"
    world.authorized = False
    tg._client = None
    with pytest.raises(LookupError):
        await tg.chats()


async def test_agent_routes(tmp_path, monkeypatch, world):
    from hermes_cloud.agent import Agent
    from hermes_cloud.config import Settings
    s = Settings(hermes_home=tmp_path, socket_path=tmp_path / "a.sock", telegram_api_id="1", telegram_api_hash="f" * 32)
    agent = Agent(s, proc=tmp_path / "noproc")
    agent.telegram._factory = lambda sess: FakeClient(world, sess)
    agent.telegram._errors = ERRORS
    try:
        world.script = ["password"]
        code, _, body = await agent.handle_tunnel_local("POST", "/hermes-cloud/telegram/link", {}, b"{}")
        assert code == 200
        await wait_status(agent.telegram, "password")
        code, _, body = await agent.handle_tunnel_local("POST", "/hermes-cloud/telegram/link/password", {},
                                                        json.dumps({"password": "correct horse"}).encode())
        await wait_status(agent.telegram, "connected")
        code, _, body = await agent.handle_tunnel_local("GET", "/hermes-cloud/telegram/link", {}, b"")
        assert json.loads(body)["status"] == "connected"
        st, out = await agent.handle_socket("POST", "/telegram/chats", b'{"limit": 3}')
        assert st == 200 and out["chats"][0]["name"] == "Sam Lee"
        st, out = await agent.handle_socket("POST", "/telegram/send", b'{"to": "@nobody", "text": "x"}')
        assert out["error"]["code"] == "invalid"
        st, out = await agent.handle_socket("POST", "/telegram/bogus", b"{}")
        assert st == 404
        code, _, body = await agent.handle_tunnel_local("PUT", "/hermes-cloud/telegram/link", {}, b"")
        assert code == 405
    finally:
        await agent.telegram.close()
        await agent.http.aclose()
