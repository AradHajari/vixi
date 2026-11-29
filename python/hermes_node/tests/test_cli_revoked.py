from hermes_node.cli import _clear_revoked, _mark_revoked


def test_revoked_marker_roundtrip(tmp_path):
    _mark_revoked(tmp_path, "Device revoked")
    assert (tmp_path / "revoked.json").exists()
    _clear_revoked(tmp_path)
    assert not (tmp_path / "revoked.json").exists()
    _clear_revoked(tmp_path)  # absent: no error


def test_logout_exits_4_when_the_server_cannot_be_reached(tmp_path, capsys):
    import asyncio
    import time

    import httpx

    from hermes_node import cli
    from hermes_node.config import Config
    from hermes_node.control import TokenManager
    from conftest import make_jwt

    cfg = Config(api_url="https://control.example", edge_url="https://edge.example", home=tmp_path)
    cfg.save()
    TokenManager.save_new(tmp_path, "dev-1", make_jwt(time.time() + 900), "rt-xxxxxxxxxx")

    async def boom(self, token):
        raise httpx.ConnectError("down")
    from hermes_node.control import Control
    orig = Control.logout
    Control.logout = boom       # type: ignore[method-assign]
    try:
        code = asyncio.run(cli._logout(cfg))
    finally:
        Control.logout = orig   # type: ignore[method-assign]
    assert code == 4 and "could not be reached" in capsys.readouterr().out
    assert not TokenManager(tmp_path, Control("https://control.example"), cli.load_or_create(tmp_path, use_keychain=False), use_keychain=False).tokens


def test_logout_forgets_the_accounts_local_agent_state(tmp_path, capsys):
    """Signing out left state.db, .pre-import, runner logs and folder grants for the next account paired here."""
    import asyncio
    from hermes_node import cli
    from hermes_node.config import Config
    ws = tmp_path / "proj"
    ws.mkdir()
    (ws / "keep.txt").write_text("the person's own file")
    cfg = Config(api_url="https://control.example", edge_url="https://edge.example", home=tmp_path / "home")
    cfg.home.mkdir()
    cfg.add_workspace(str(ws))
    cfg.save()
    for f in ("runtime-home/state.db", "runtime-home/.pre-import/state.db", "rt/logs/gateway.log", "helpers/m1/helper.log",
              "runtime/v1/vixi-runtime/VERSION"):
        (cfg.home / f).parent.mkdir(parents=True, exist_ok=True)
        (cfg.home / f).write_text("x")
    assert asyncio.run(cli._logout(cfg)) == 0          # no tokens: nothing to tell the server
    for d in ("runtime-home", "rt", "helpers"):
        assert not (cfg.home / d).exists(), d
    assert (cfg.home / "runtime/v1/vixi-runtime/VERSION").exists()      # the pack is not account data
    assert Config.load(cfg.home).workspaces == [] and (ws / "keep.txt").exists()


def test_run_refuses_a_home_paired_with_the_other_cloud(tmp_path, capsys, monkeypatch):
    """Item 30: a staging build launching a node whose home holds production tokens ran with them. With the launching
    app's API given (--expect-api / $VIXI_EXPECT_API_URL), `run` refuses (exit 7, wrong_cloud) before touching tokens."""
    from hermes_node import cli
    from hermes_node.config import Config
    cfg = Config(api_url="https://api.tavix.dev", edge_url="https://edge.tavix.dev", home=tmp_path)
    cfg.save()
    assert cli.wrong_cloud(cfg, "https://api.tavix.dev/") is None and cli.wrong_cloud(cfg, None) is None
    assert cli.wrong_cloud(cfg, "HTTPS://API.tavix.dev") is None
    monkeypatch.setenv("VIXI_EXPECT_API_URL", "https://api-staging.vixi.example")
    assert cli._main(["--home", str(tmp_path), "run"]) == cli.EXIT_WRONG_CLOUD
    out = capsys.readouterr().out
    assert "api.tavix.dev" in out and "api-staging.vixi.example" in out and "login --force" in out


def test_supervised_run_waits_for_pairing_instead_of_exiting(tmp_path, monkeypatch):
    """launchd KeepAlive respawned an unpaired/revoked `run` (exit 2) every 10 s; supervised, it now waits idle for login."""
    import time as _t
    from hermes_node import cli
    from hermes_node.config import Config
    from hermes_node.control import TokenManager
    from conftest import make_jwt

    monkeypatch.delenv("INVOCATION_ID", raising=False)
    monkeypatch.delenv("XPC_SERVICE_NAME", raising=False)
    monkeypatch.delenv("VIXI_NODE_SUPERVISED", raising=False)
    assert not cli.supervised()
    monkeypatch.setenv("XPC_SERVICE_NAME", "dev.tavix.node")
    assert cli.supervised()

    cfg = Config(api_url="https://control.example", edge_url="https://edge.example", home=tmp_path, use_keychain=False)
    cfg.save()
    assert not cli.paired_to_run(cfg)                   # no tokens
    sleeps: list[float] = []
    assert cli.wait_for_pairing(tmp_path, poll_s=7, sleep=sleeps.append, max_polls=3) is None
    assert sleeps == [7, 7, 7]                          # idle polling, never an exit

    TokenManager.save_new(tmp_path, "dev-1", make_jwt(_t.time() + 900), "rt-xxxxxxxxxx", use_keychain=False)
    cli._mark_revoked(tmp_path, "4003")
    assert not cli.paired_to_run(Config.load(tmp_path))  # revoked: still waits

    def pair_on_sleep(_s):
        cli._clear_revoked(tmp_path)                    # what `login` does
    got = cli.wait_for_pairing(tmp_path, poll_s=1, sleep=pair_on_sleep, max_polls=5)
    assert got is not None and cli.paired_to_run(got)

    # main(): supervised and unpaired never returns 2
    monkeypatch.setattr(cli, "wait_for_pairing", lambda home: None)
    empty = tmp_path / "empty"
    empty.mkdir()
    assert cli.main(["--home", str(empty), "run"]) == 0


def test_logout_boots_out_this_homes_launch_agent(tmp_path, monkeypatch):
    import sys
    from hermes_node import cli
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(cli.Path, "home", classmethod(lambda c: tmp_path))
    agents = tmp_path / "Library" / "LaunchAgents"
    agents.mkdir(parents=True)
    home = tmp_path / "node"
    home.mkdir()
    calls: list[list[str]] = []
    run = lambda cmd: calls.append(cmd) or True
    assert cli.stop_supervisor(home, run=run) is False          # no agent
    (agents / "dev.tavix.node.plist").write_text("<string>/other/home</string>")
    assert cli.stop_supervisor(home, run=run) is False and not calls   # another home's agent: untouched
    (agents / "dev.tavix.node.plist").write_text(f"<string>--home</string><string>{home}</string>")
    assert cli.stop_supervisor(home, run=run) is True
    assert calls and calls[0][:2] == ["/bin/launchctl", "bootout"] and calls[0][2].endswith("/dev.tavix.node")
