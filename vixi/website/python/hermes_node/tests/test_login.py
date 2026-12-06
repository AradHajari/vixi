import json
import stat
import time

import pytest

from hermes_node import cli
from hermes_node.config import Config
from hermes_node.control import Control, Revoked, TokenManager
from hermes_node.keys import load_or_create, refresh_signing_string, verify

from conftest import DEVICE_ID, FakeControl, make_jwt


async def test_login_pairs_prints_code_and_stores_tokens_0600(home, fake_control, capsys, monkeypatch):
    cfg = Config(home=home)
    rc = await cli._login(cfg, "http://control", "My Box", False, transport=fake_control.transport(), poll_interval=0)
    assert rc == 0
    out = capsys.readouterr().out
    assert "Approve in Vixi AI: Devices › Add a computer → code ABCD-2345" in out
    assert "http://web/app/devices?pair=ABCD-2345" in out
    assert "hermes" not in out.lower() and "vixi-node run" in out
    assert fake_control.polls >= 2
    tok = json.loads((home / "tokens.json").read_text())
    assert tok["deviceId"] == DEVICE_ID and tok["refreshToken"] == fake_control.refresh_token
    assert stat.S_IMODE((home / "tokens.json").stat().st_mode) == 0o600
    # tokens must never be printed
    assert tok["accessToken"] not in out and tok["refreshToken"] not in out
    saved = Config.load(home)
    assert saved.api_url == "http://control" and saved.edge_url == "http://edge" and saved.name == "My Box"
    # the key sent at pair/start is the stored device key
    assert fake_control.public_key == load_or_create(home).public_key


def test_login_defaults_api(home, monkeypatch):
    args = cli.build_parser().parse_args(["login"])
    assert args.api is None
    monkeypatch.delenv("VIXI_API_URL", raising=False)
    assert cli.resolve_api(Config(home=home), args.api) == "https://api.tavix.dev"
    monkeypatch.setenv("VIXI_API_URL", "https://api-staging.example/")
    assert cli.resolve_api(Config(home=home), None) == "https://api-staging.example"
    assert cli.resolve_api(Config(home=home, api_url="http://saved"), None) == "http://saved"
    assert cli.resolve_api(Config(home=home, api_url="http://saved"), "http://flag/") == "http://flag"


def test_prog_name():
    assert cli.build_parser().prog == "vixi-node"


async def test_login_expired_code(home, capsys, monkeypatch):
    fc = FakeControl()
    orig = fc.handler

    def handler(req):
        if req.url.path == "/v1/nodes/pair/poll":
            import httpx
            return httpx.Response(200, json={"state": "expired"})
        return orig(req)

    fc.handler = handler  # type: ignore[method-assign]
    rc = await cli._login(Config(home=home), "http://control", None, False, transport=fc.transport(), poll_interval=0)
    assert rc == 2
    assert "expired" in capsys.readouterr().out
    assert not (home / "tokens.json").exists()


async def test_refresh_signature_verifies_and_rotates(home, fake_control):
    key = load_or_create(home)
    fake_control.public_key = key.public_key
    TokenManager.save_new(home, DEVICE_ID, make_jwt(time.time() + 30), fake_control.refresh_token)  # about to expire
    tm = TokenManager(home, Control("http://control", transport=fake_control.transport()), key)
    old_refresh = tm.tokens.refresh_token
    access = await tm.access_token()  # < 90 s left → refresh first
    assert len(fake_control.refresh_calls) == 1
    call = fake_control.refresh_calls[0]
    assert call["deviceId"] == DEVICE_ID and isinstance(call["ts"], int)
    assert verify(key.public_key, refresh_signing_string(DEVICE_ID, call["ts"]), call["sig"])
    assert tm.tokens.refresh_token != old_refresh
    assert json.loads((home / "tokens.json").read_text())["accessToken"] == access
    # a fresh token is not refreshed again
    await tm.access_token()
    assert len(fake_control.refresh_calls) == 1


async def test_refresh_401_means_revoked(paired, fake_control):
    fake_control.revoked = True
    with pytest.raises(Revoked):
        await paired.refresh(force=True)


# ---- login --json, already paired, --force
async def test_login_json_prints_one_event_per_line_and_nothing_else(home, fake_control, capsys):
    rc = await cli._login(Config(home=home), "http://control", "My Box", False, transport=fake_control.transport(), poll_interval=0, as_json=True)
    assert rc == 0
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert lines == [{"event": "code", "code": "ABCD-2345", "url": "http://web", "expiresIn": 600, "pairingId": "9b2f7c1e-0000-4000-8000-000000000001"},
                     {"event": "approved", "deviceId": DEVICE_ID}]


async def test_login_json_reports_errors(home, capsys):
    fc = FakeControl()
    orig = fc.handler

    def handler(req):
        if req.url.path == "/v1/nodes/pair/start":
            import httpx
            return httpx.Response(402, json={"error": {"code": "upgrade_required", "message": "Your plan has no room for another computer."}})
        return orig(req)
    fc.handler = handler  # type: ignore[method-assign]
    rc = await cli._login(Config(home=home), "http://control", None, False, transport=fc.transport(), poll_interval=0, as_json=True)
    assert rc == 1
    assert json.loads(capsys.readouterr().out.strip()) == {"event": "error", "code": "upgrade_required", "message": "Your plan has no room for another computer."}


async def test_login_on_a_paired_home_needs_force(home, fake_control, capsys):
    assert await cli._login(Config(home=home), "http://control", "My Box", False, transport=fake_control.transport(), poll_interval=0) == 0
    first = json.loads((home / "tokens.json").read_text())
    capsys.readouterr()
    fake_control.polls = 0
    rc = await cli._login(Config.load(home), "http://control", None, False, transport=fake_control.transport(), poll_interval=0)
    out = capsys.readouterr().out
    assert rc == cli.EXIT_ALREADY_PAIRED == 6 and "already connected" in out and "login --force" in out
    assert fake_control.polls == 0 and json.loads((home / "tokens.json").read_text()) == first      # no second device was created
    rc = await cli._login(Config.load(home), "http://control", None, False, transport=fake_control.transport(), poll_interval=0, as_json=True)
    assert rc == 6 and json.loads(capsys.readouterr().out.strip())["code"] == "already_paired"
    # a revoked computer pairs again without --force (the apps' "Reconnect" runs plain login)
    (home / "revoked.json").write_text("{}")
    assert await cli._login(Config.load(home), "http://control", None, False, transport=fake_control.transport(), poll_interval=0) == 0
    assert not (home / "revoked.json").exists()


async def test_login_force_signs_the_old_device_out_first(home, fake_control, capsys, monkeypatch):
    assert await cli._login(Config(home=home), "http://control", "My Box", False, transport=fake_control.transport(), poll_interval=0) == 0
    order = []
    orig = fake_control.handler

    def handler(req):
        order.append(req.url.path)
        return orig(req)
    fake_control.handler = handler  # type: ignore[method-assign]
    real = Control.__init__
    monkeypatch.setattr(Control, "__init__", lambda self, api_url, transport=None, timeout=20.0: real(self, api_url, transport=fake_control.transport(), timeout=timeout))
    rc = await cli._login(Config.load(home), "http://control", None, False, transport=fake_control.transport(), poll_interval=0, force=True)
    assert rc == 0
    assert order[0] == "/v1/auth/logout" and "/v1/nodes/pair/start" in order[1:]


def test_default_home_prefers_the_apps_paired_home_on_macos(tmp_path, monkeypatch):
    import sys
    from pathlib import Path

    from hermes_node import osutil
    monkeypatch.delenv("HERMES_NODE_HOME", raising=False)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    monkeypatch.setattr(sys, "platform", "darwin")
    legacy, app = tmp_path / ".hermes-node", tmp_path / "Library" / "Application Support" / "Tavix" / "node"
    assert osutil.default_home() == legacy                   # nothing paired anywhere: the node's own folder
    app.mkdir(parents=True)
    assert osutil.default_home() == legacy                   # the app's folder exists but is not paired
    (app / "paired.json").write_text("{}")
    assert osutil.default_home() == app                      # the app paired this Mac: `vixi-node chat` finds it
    legacy.mkdir()
    (legacy / "tokens.json").write_text("{}")
    assert osutil.default_home() == legacy                   # a paired legacy home keeps winning; nothing is moved
    assert app.exists() and legacy.exists()
    monkeypatch.setenv("HERMES_NODE_HOME", str(tmp_path / "x"))
    assert osutil.default_home() == tmp_path / "x"
    monkeypatch.delenv("HERMES_NODE_HOME")
    monkeypatch.setattr(sys, "platform", "linux")
    (legacy / "tokens.json").unlink()
    assert osutil.default_home() == legacy                   # only macOS has the app folder


def test_logging_to_a_file_rotates(tmp_path):
    import logging
    import logging.handlers
    root = logging.getLogger()
    before, level = list(root.handlers), root.level
    try:
        path = cli.setup_logging(False, str(tmp_path / "logs" / "node.log"), "run")
        added = [h for h in root.handlers if h not in before]
        assert path == str(tmp_path / "logs" / "node.log") and len(added) == 1
        h = added[0]
        assert isinstance(h, logging.handlers.RotatingFileHandler) and h.maxBytes == 5 * 1024 * 1024 and h.backupCount == 3
    finally:
        for h in [h for h in root.handlers if h not in before]:
            root.removeHandler(h)
            h.close()
        root.setLevel(level)


async def test_login_wipes_an_earlier_accounts_leftover_agent_state(home, fake_control):
    """#75: a sign-out while the node ran kept runtime-home; the next login (no tokens left to sign out) kept it for the new
    account (relogin-leftover.json leftover_survives_login=true)."""
    marker = home / "runtime-home" / "workspaces" / "leftover.txt"
    marker.parent.mkdir(parents=True)
    marker.write_text("old account")
    (home / "rt" / "logs").mkdir(parents=True)
    (home / "runtime" / "v1").mkdir(parents=True)
    # ... and the earlier account's shared folders went to the next account too (round 3: workspaces=[".../qa-work"])
    old = Config(home=home, workspaces=[str(home / "qa-work")], paused_workspaces=[str(home / "paused")])
    old.save()
    rc = await cli._login(Config.load(home), "http://control", "Box", False, transport=fake_control.transport(), poll_interval=0)
    assert rc == 0
    assert not marker.exists() and not (home / "runtime-home").exists() and not (home / "rt").exists()
    assert (home / "runtime" / "v1").exists()          # the runtime pack is not account data
    after = Config.load(home)
    assert after.workspaces == [] and after.paused_workspaces == [] and after.api_url == "http://control"


async def test_login_with_a_too_long_home_fails_before_pairing(tmp_path, capsys):
    """#47: the socket limit only showed at `run`, after login had already added the device to the account."""
    import sys
    if sys.platform == "win32":
        pytest.skip("loopback TCP on Windows")
    home = tmp_path / ("h" * 120)
    home.mkdir()
    fc = FakeControl()
    seen = []
    orig = fc.handler

    def handler(req):
        seen.append(req.url.path)
        return orig(req)
    fc.handler = handler  # type: ignore[method-assign]
    rc = await cli._login(Config(home=home), "http://control", None, False, transport=fc.transport(), poll_interval=0)
    assert rc == 2 and seen == []
    assert "shorter --home" in capsys.readouterr().out
    assert not (home / "tokens.json").exists()


# ---- md-pair: who approved, "Not now", cancel
def _poll_override(fc, answer):
    import httpx
    orig = fc.handler
    seen = []

    def handler(req):
        seen.append(req.url.path)
        if req.url.path == "/v1/nodes/pair/poll":
            return httpx.Response(200, json=answer(req))
        if req.url.path == "/v1/nodes/pair/cancel":
            return httpx.Response(200, json={"ok": True})
        return orig(req)
    fc.handler = handler  # type: ignore[method-assign]
    return seen


async def test_login_names_the_account_that_approved(home, capsys):
    fc = FakeControl()
    _poll_override(fc, lambda req: {"state": "approved", "deviceId": DEVICE_ID, "accessToken": make_jwt(time.time() + 900),
                                    "refreshToken": fc.refresh_token, "approvedBy": {"email": "a•••@d.com", "name": "Ann"}})
    rc = await cli._login(Config(home=home), "http://control", "My Box", False, transport=fc.transport(), poll_interval=0)
    assert rc == 0
    out = capsys.readouterr().out
    assert "Connected to a•••@d.com. Not you? Run `vixi-node logout`." in out
    assert json.loads((home / "account.json").read_text())["approvedBy"] == {"email": "a•••@d.com", "name": "Ann"}
    assert stat.S_IMODE((home / "account.json").stat().st_mode) == 0o600
    assert cli._account(home) == {"email": "a•••@d.com", "name": "Ann"}


async def test_login_json_reports_approved_by(home, capsys):
    fc = FakeControl()
    _poll_override(fc, lambda req: {"state": "approved", "deviceId": DEVICE_ID, "accessToken": make_jwt(time.time() + 900),
                                    "refreshToken": fc.refresh_token, "approvedBy": {"email": "a•••@d.com"}})
    assert await cli._login(Config(home=home), "http://control", None, False, transport=fc.transport(), poll_interval=0, as_json=True) == 0
    last = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert last == {"event": "approved", "deviceId": DEVICE_ID, "approvedBy": {"email": "a•••@d.com"}}


async def test_login_denied_on_the_other_device(home, capsys):
    fc = FakeControl()
    _poll_override(fc, lambda req: {"state": "expired", "reason": "denied"})
    rc = await cli._login(Config(home=home), "http://control", None, False, transport=fc.transport(), poll_interval=0, as_json=True)
    assert rc == 2
    ev = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert ev["event"] == "error" and ev["code"] == "denied" and "declined on your other device" in ev["message"]
    assert not (home / "tokens.json").exists()


async def test_cancelling_the_login_withdraws_the_code(home, capsys):
    import asyncio
    fc = FakeControl()
    seen = _poll_override(fc, lambda req: {"state": "pending"})
    task = asyncio.ensure_future(cli._login(Config(home=home), "http://control", None, False, transport=fc.transport(), poll_interval=0.01, as_json=True))
    while "/v1/nodes/pair/poll" not in seen:
        await asyncio.sleep(0.01)
    task.cancel()   # what Ctrl-C (asyncio.run) and the SIGTERM handler do
    rc = await task
    assert rc == 130
    assert "/v1/nodes/pair/cancel" in seen
    assert json.loads(capsys.readouterr().out.splitlines()[-1])["code"] == "cancelled"
    assert not (home / "tokens.json").exists()


def test_user_agent_says_app_or_command_line(monkeypatch):
    from hermes_node.control import user_agent
    monkeypatch.delenv("VIXI_APP_VERSION", raising=False)
    assert user_agent().startswith("vixi-cli/")
    monkeypatch.setenv("VIXI_APP_VERSION", "1.4.0")
    assert user_agent().startswith("vixi-app/") and "hermes-node/" in user_agent()
