"""Connection applier: Telegram bot, Claude Code, Codex, saved site logins, remote unlink hooks; helper scripts."""
from __future__ import annotations

import importlib.util
import io
import json
import stat
import sys
from pathlib import Path

import pytest

from hermes_cloud.connections_apply import ConnectionManager

ROOT = Path(__file__).resolve().parents[3]
BOT = "123456789:AAEhBP0av18XXXXXXXXXXXXXXXXXXXXXXXX_x"
OAT = "sk-ant-oat01-" + "a" * 40


class World:
    def __init__(self, home: Path):
        self.home = home
        self.list: list[dict] = []
        self.vault: dict[str, dict] = {}
        self.vault_reads: list[str] = []
        self.runs: list[tuple[list[str], bytes | None]] = []
        self.restarts = 0
        self.remote: list[tuple[str, str]] = []
        self.fail_list = False

    async def fetch_list(self):
        return None if self.fail_list else [dict(c) for c in self.list]

    async def vault_get(self, ref):
        self.vault_reads.append(ref)
        return self.vault.get(ref)

    async def run(self, cmd, stdin, timeout):
        self.runs.append((cmd, stdin))
        if cmd[-1] == "vault_sync":
            return 0, json.dumps({"added": len(json.loads(stdin)["logins"]), "kept": 0, "removed": 0}) + "\n"
        return 0, "ok"

    async def restart(self):
        self.restarts += 1

    async def bot_info(self, token):
        assert token == BOT
        return {"username": "alex_hermes_bot"}

    def manager(self):
        async def remote(c):
            self.remote.append((c["id"], c["state"]))
        return ConnectionManager(home=self.home, fetch_list=self.fetch_list, vault_get=self.vault_get, run=self.run,
                                 restart_gateway=self.restart, telegram_cmd=["tg"], vault_sync_cmd=["vault_sync"],
                                 bot_info=self.bot_info, on_remote={"whatsapp": remote},
                                 codex_home=self.home / ".codex", max_age=0)


def conn(cid, state="connected", rev="r1", **kw):
    return {"id": cid, "name": cid.title(), "kind": "secret", "state": state, "account": None, "unlocks": [],
            **({"credentialRev": rev} if rev else {}), **kw}


def mode(p: Path) -> int:
    return stat.S_IMODE(p.stat().st_mode)


async def test_applies_each_connection_once_and_removes_on_disconnect(tmp_path):
    w = World(tmp_path)
    m = w.manager()
    w.list = [conn("telegram"), conn("claude_code"), conn("codex"), conn("site_logins"), conn("whatsapp", rev=None),
              conn("github", rev="g1")]
    w.vault = {"connection:telegram": {"bot_token": BOT}, "connection:claude_code": {"CLAUDE_CODE_OAUTH_TOKEN": OAT},
               "connection:codex": {"auth.json": json.dumps({"tokens": {"access_token": "x"}})},
               "connection:site_logins": {"site": "uber.com", "username": "a@b.c", "password": "pw-secret"}}
    done = await m.sync()
    assert done == {"telegram": "applied", "claude_code": "applied", "codex": "applied", "site_logins": "applied"}
    # telegram: token only on stdin, never argv; gateway restarted; bot name kept for the prompt
    tg = [r for r in w.runs if r[0][0] == "tg"]
    assert tg == [(["tg", "enable"], BOT.encode())] and w.restarts == 1
    assert all(BOT not in " ".join(cmd) for cmd, _ in w.runs)
    lst = await m.connections()
    assert next(c for c in lst if c["id"] == "telegram")["detail"] == {"bot": "@alex_hermes_bot", "paired": False, "active": True}
    assert "credentialRev" not in json.dumps(lst)
    # claude / codex files are private
    assert m.claude_env.read_text() == f"CLAUDE_CODE_OAUTH_TOKEN={OAT}\n" and mode(m.claude_env) == 0o600
    assert json.loads(m.codex_auth.read_text())["tokens"]["access_token"] == "x" and mode(m.codex_auth) == 0o600
    assert mode(m.claude_env.parent) == 0o700
    # site login handed to vault_sync on stdin
    sync_in = json.loads(next(s for c, s in w.runs if c == ["vault_sync"]))
    assert sync_in == {"logins": [{"site": "uber.com", "username": "a@b.c", "password": "pw-secret"}]}
    assert w.remote == [("whatsapp", "connected")]
    applied = json.loads(m.state_file.read_text())
    assert "pw-secret" not in m.state_file.read_text() and BOT not in m.state_file.read_text()
    assert applied["claude_code"]["kind"] == "CLAUDE_CODE_OAUTH_TOKEN"

    # same revs: nothing re-applied, no further (audited) vault reads
    reads, runs = len(w.vault_reads), len(w.runs)
    assert await m.sync() == {}
    assert len(w.vault_reads) == reads and len(w.runs) == runs

    # new credential → re-applied
    w.list[1] = conn("claude_code", rev="r2")
    w.vault["connection:claude_code"] = {"ANTHROPIC_API_KEY": "sk-ant-api03-" + "b" * 40}
    assert await m.sync() == {"claude_code": "applied"}
    assert m.claude_env.read_text().startswith("ANTHROPIC_API_KEY=")

    # disconnect everything
    w.list = [conn("telegram", "not_connected", rev=None), conn("claude_code", "not_connected", rev=None),
              conn("codex", "not_connected", rev=None), conn("site_logins", "not_connected", rev=None),
              conn("whatsapp", "not_connected", rev=None)]
    done = await m.sync()
    assert done == {"telegram": "removed", "claude_code": "removed", "codex": "removed", "site_logins": "removed"}
    assert (["tg", "disable"], None) in w.runs and w.restarts == 2
    assert not m.claude_env.exists() and not m.codex_auth.exists()
    assert any(c == ["vault_sync"] and json.loads(s) == {"logins": []} for c, s in w.runs)
    assert w.remote[-1] == ("whatsapp", "not_connected")
    assert json.loads(m.state_file.read_text()) == {}
    assert await m.sync() == {}


async def test_every_saved_site_login_is_mirrored_not_just_the_newest(tmp_path):
    w = World(tmp_path)
    m = w.manager()
    w.list = [conn("site_logins")]
    logins = [{"site": "uber.com", "username": "a@b.c", "password": "pw1"}, {"site": "lyft.com", "username": "me", "password": "pw2"}]
    w.vault = {"connection:site_logins": {**logins[1], "logins": json.dumps(logins)}}
    assert await m.sync() == {"site_logins": "applied"}
    assert json.loads(next(s for c, s in w.runs if c == ["vault_sync"])) == {"logins": logins}


async def test_transient_failures_retry_and_bad_values_do_not_apply(tmp_path):
    w = World(tmp_path)
    m = w.manager()
    w.list = [conn("telegram"), conn("codex")]
    w.vault = {"connection:codex": {"auth.json": "not json"}}  # telegram vault read fails (None)
    assert await m.sync() == {"codex": "invalid"}
    assert not m.codex_auth.exists() and w.restarts == 0
    w.vault["connection:telegram"] = {"bot_token": BOT}
    assert (await m.sync())["telegram"] == "applied"
    w.fail_list = True
    assert await m.sync() == {}
    # cached list still served to the prompt section when control is unreachable
    assert [c["id"] for c in await m.connections(max_age=0)] == ["telegram", "codex"]


async def test_telegram_paired_detail(tmp_path):
    w = World(tmp_path)
    m = w.manager()
    w.list = [conn("telegram")]
    w.vault = {"connection:telegram": {"bot_token": BOT}}
    await m.sync()
    f = tmp_path / "platforms" / "pairing" / "telegram-approved.json"
    f.parent.mkdir(parents=True)
    f.write_text(json.dumps({"42": {"user_name": "Alex"}}))
    assert (await m.connections())[0]["detail"]["paired"] is True


# --------------------------------------------------------------------------- helper scripts
class JsonYaml:
    def load(self, text):
        return json.loads(text)

    def dump(self, data, stream):
        stream.write(json.dumps(data, indent=1))


def load_script(name):
    d = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud"
    sys.path.insert(0, str(d))
    try:
        spec = importlib.util.spec_from_file_location(name, d / f"{name}.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path.remove(str(d))


def test_telegram_config_enable_disable(tmp_path, monkeypatch):
    mod = load_script("telegram_config")
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / ".env").write_text("API_SERVER_KEY=k\nTELEGRAM_ALLOWED_USERS=42\n")
    (tmp_path / "config.yaml").write_text(json.dumps({"plugins": {"enabled": ["hermes-cloud"], "disabled": ["telegram-platform", "whatsapp-platform"]}}))
    assert mod.main(["enable"], yaml=JsonYaml(), stdin=io.StringIO("not-a-token")) == 2
    assert mod.main(["enable"], yaml=JsonYaml(), stdin=io.StringIO(BOT + "\n")) == 0
    env = (tmp_path / ".env").read_text()
    assert env == f"API_SERVER_KEY=k\nTELEGRAM_ALLOWED_USERS=42\nTELEGRAM_BOT_TOKEN={BOT}\nTELEGRAM_ALLOW_ALL_USERS=false\n"
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["plugins"] == {"enabled": ["hermes-cloud", "telegram-platform"], "disabled": ["whatsapp-platform"]}
    assert cfg["platforms"]["telegram"] == {"enabled": True}
    assert mod.main(["enable"], yaml=JsonYaml(), stdin=io.StringIO(BOT)) == 0  # idempotent
    assert (tmp_path / ".env").read_text() == env
    assert mod.main(["disable"], yaml=JsonYaml()) == 0
    env = (tmp_path / ".env").read_text()
    assert "TELEGRAM_BOT_TOKEN" not in env and "TELEGRAM_ALLOWED_USERS=42" in env
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert "telegram-platform" in cfg["plugins"]["disabled"] and cfg["platforms"]["telegram"]["enabled"] is False


def test_telegram_config_owner_preset(tmp_path, monkeypatch):
    mod = load_script("telegram_config")
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / ".env").write_text("API_SERVER_KEY=k\n")
    (tmp_path / "config.yaml").write_text(json.dumps({}))
    assert mod.main(["enable"], yaml=JsonYaml(), stdin=io.StringIO(json.dumps({"token": BOT, "owner_id": "4242"}))) == 0
    env = (tmp_path / ".env").read_text()
    assert f"TELEGRAM_BOT_TOKEN={BOT}\n" in env and "TELEGRAM_ALLOWED_USERS=4242\n" in env and "TELEGRAM_ALLOW_ALL_USERS=false" in env
    approved = json.loads((tmp_path / "platforms/pairing/telegram-approved.json").read_text())
    assert list(approved) == ["4242"] and set(approved["4242"]) == {"user_name", "approved_at"}
    # a bad owner id is ignored (token still applied, legacy pairing), bad JSON is refused
    (tmp_path / "platforms/pairing/telegram-approved.json").unlink()
    assert mod.main(["enable"], yaml=JsonYaml(), stdin=io.StringIO(json.dumps({"token": BOT, "owner_id": "x1"}))) == 0
    assert not (tmp_path / "platforms/pairing/telegram-approved.json").exists()
    assert mod.main(["enable"], yaml=JsonYaml(), stdin=io.StringIO("{nope")) == 2


async def test_telegram_owner_from_guided_flow(tmp_path):
    w = World(tmp_path)
    m = w.manager()
    w.list = [conn("telegram")]
    w.vault = {"connection:telegram": {"bot_token": BOT, "owner_id": "4242", "bot_username": "vixi_abc_bot", "managed": "1"}}
    assert (await m.sync()) == {"telegram": "applied"}
    (cmd, stdin), = [r for r in w.runs if r[0][0] == "tg"]
    assert cmd == ["tg", "enable"] and json.loads(stdin) == {"token": BOT, "owner_id": "4242"}
    assert BOT not in " ".join(cmd)
    assert (await m.connections())[0]["detail"] == {"bot": "@vixi_abc_bot", "paired": True, "active": True}


class FakeVault:
    def __init__(self):
        self.items = {}
        self.n = 0

    def list_items(self):
        from types import SimpleNamespace
        return [SimpleNamespace(id=i, kind=r["kind"], label=r["label"], origin=r["origin"], identifier=r["identifier"])
                for i, r in self.items.items()]

    def add_item(self, kind, label, secret, origin=None):
        self.n += 1
        self.items[f"v{self.n}"] = {"kind": kind, "label": label, "origin": origin, "identifier": secret["identifier"],
                                    "type": secret["identifier_type"], "password": secret["password"]}

    def remove_item(self, i):
        return self.items.pop(i, None) is not None

    def resolve_secret(self, i):
        return {"password": self.items[i]["password"]}


def test_vault_sync_owns_only_its_items():
    mod = load_script("vault_sync")
    assert mod.origins_for("uber.com") == ["https://uber.com", "https://www.uber.com"]
    assert mod.origins_for("https://auth.uber.com/login") == ["https://auth.uber.com"]
    assert mod.origins_for("") == [] and mod.origins_for("ftp://x.y") == []
    # junk never raises (it used to kill the whole vault sync)
    assert mod.origins_for("http://[bad") == [] and mod.origins_for("https://uber.com:notaport") == []
    assert [mod.identifier_type(x) for x in ("a@b.c", "+1 555 123 4567", "alex")] == ["email", "phone", "username"]
    v = FakeVault()
    v.items["mine"] = {"kind": "login", "label": "My own", "origin": "https://x.com", "identifier": "me", "type": "username", "password": "p"}
    assert mod.sync(v, [{"site": "uber.com", "username": "a@b.c", "password": "pw1"}]) == {"kept": 0, "added": 2, "removed": 0}
    assert sorted(r["origin"] for r in v.items.values() if r["label"].startswith(mod.PREFIX)) == ["https://uber.com", "https://www.uber.com"]
    assert mod.sync(v, [{"site": "uber.com", "username": "a@b.c", "password": "pw1"}]) == {"kept": 2, "added": 0, "removed": 0}
    assert mod.sync(v, [{"site": "uber.com", "username": "a@b.c", "password": "pw2"}]) == {"kept": 0, "added": 2, "removed": 2}
    assert mod.sync(v, []) == {"kept": 0, "added": 0, "removed": 2}
    assert list(v.items) == ["mine"]


@pytest.fixture(autouse=True)
def _no_real_home(monkeypatch, tmp_path):
    monkeypatch.delenv("CODEX_HOME", raising=False)


def test_vault_sync_add_keeps_dialog_logins_apart_from_the_connections_sync():
    mod = load_script("vault_sync")
    v = FakeVault()
    one = [{"site": "the-internet.herokuapp.com", "username": "tomsmith", "password": "pw1"}]
    assert mod.add(v, one) == {"kept": 0, "added": 1, "updated": 0}
    assert mod.add(v, one) == {"kept": 1, "added": 0, "updated": 0}
    assert mod.add(v, [{**one[0], "password": "pw2"}]) == {"kept": 0, "added": 1, "updated": 1}
    assert all(r["label"].startswith(mod.ADDED_PREFIX) for r in v.items.values())
    # the Saved site logins sync neither removes nor adopts them
    assert mod.sync(v, []) == {"kept": 0, "added": 0, "removed": 0}
    assert len(v.items) == 1


async def test_a_chat_turn_gets_the_stale_list_at_once_and_the_loop_refreshes_it(tmp_path, monkeypatch):
    from hermes_cloud import connections_apply as ca
    w = World(tmp_path)
    m = w.manager()
    m.max_age = 30
    w.list = [conn("telegram")]
    assert [c["id"] for c in await m.connections()] == ["telegram"]           # empty cache: fetched
    clock = [m._cache_at]
    monkeypatch.setattr(ca.time, "monotonic", lambda: clock[0])
    w.list = [conn("telegram"), conn("codex")]
    clock[0] += 45                                                              # older than max_age, newer than STALE_MAX_S
    m.kick.clear()
    assert [c["id"] for c in await m.connections(serve_stale=True)] == ["telegram"]   # served without a control round trip
    assert m.kick.is_set()                                                      # and the sync loop was asked to refresh
    assert [c["id"] for c in await m.connections(max_age=0)] == ["telegram", "codex"]  # fresh=1 still goes to control
    clock[0] += ca.STALE_MAX_S + 1
    w.list = [conn("github")]
    assert [c["id"] for c in await m.connections(serve_stale=True)] == ["github"]     # too old to serve: fetched
