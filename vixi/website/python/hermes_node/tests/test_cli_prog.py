"""User-facing hints name the command the user actually ran: vixi-node, or the legacy hermes-node script."""
import pytest

from hermes_node import cli


@pytest.fixture(autouse=True)
def _not_under_a_service(monkeypatch):
    """These tests run from a terminal or CI: a launchd/systemd environment would turn `run`'s "not paired" into exit 0."""
    for k in ("XPC_SERVICE_NAME", "INVOCATION_ID", "VIXI_NODE_SUPERVISED"):
        monkeypatch.delenv(k, raising=False)


@pytest.mark.parametrize(("argv0", "expected"), [
    ("/x/vixi-node", "vixi-node"),
    ("/usr/local/bin/hermes-node", "hermes-node"),
    ("/x/python3 -m hermes_node", "vixi-node"),
    ("", "vixi-node"),
])
def test_not_paired_hint_uses_the_invoked_name(tmp_path, monkeypatch, capsys, argv0, expected):
    monkeypatch.setattr(cli.sys, "argv", [argv0])
    assert cli.prog() == expected
    assert cli.main(["--home", str(tmp_path), "run"]) == 2
    assert f"Not paired. Run: {expected} login" in capsys.readouterr().out
    assert cli.build_parser().prog == expected


def test_control_resume_turns_computer_control_back_on_for_a_cli_only_node(monkeypatch, capsys):
    """#39/#46: resume existed only as the app's local op; a CLI-only node stayed stopped for good after an Emergency stop."""
    import asyncio
    import tempfile
    from pathlib import Path

    import pytest

    from hermes_node import cli
    from hermes_node.approver import Approver
    from hermes_node.config import Config
    from hermes_node.local_api import LocalApi, LocalApprovals
    from hermes_node.tools import ToolError
    from hermes_node.tools.computer import Computer
    from test_computer import FakeDriver
    monkeypatch.delenv("VIXI_APP_VERSION", raising=False)
    home = Path(tempfile.mkdtemp(prefix="hn", dir="/tmp"))
    cfg = Config(home=home)
    cfg.save()

    async def go():
        c = Computer(home, driver=FakeDriver())
        c.state.apps = ["com.apple.calculator"]
        api = LocalApi(home, c, LocalApprovals(), approver=Approver(home, cfg.node_id, required=True), config=cfg)
        await api.start()
        try:
            await api.handle({"op": "stop"})
            with pytest.raises(ToolError):
                await c.invoke("list_apps", {})
            assert await cli._control_resume(cfg, ask=lambda q: "n") == 1 and c.state.stopped
            assert await cli._control_resume(cfg, ask=lambda q: "y") == 0
            assert c.state.stopped is False
            await c.invoke("list_apps", {})                 # computer calls are accepted again
            monkeypatch.setattr(Approver, "enrolled", property(lambda self: True))
            await api.handle({"op": "stop"})
            assert await cli._control_resume(cfg, ask=lambda q: "y") == 1 and c.state.stopped
            assert "Vixi AI app" in capsys.readouterr().out
        finally:
            await api.close()
    try:
        asyncio.run(go())
    finally:
        import shutil
        shutil.rmtree(home, ignore_errors=True)
    assert cli.build_parser().parse_args(["control", "resume"]).ccmd == "resume"


def test_control_resume_never_rewrites_the_flag_under_a_running_node_that_does_not_answer(tmp_path, monkeypatch, capsys):
    import asyncio
    import json
    from hermes_node import cli
    from hermes_node.config import Config
    cfg = Config(home=tmp_path)
    cfg.save()
    (tmp_path / "computer.json").write_text(json.dumps({"stopped": True}))

    async def no_answer(*a, **k):
        return None
    monkeypatch.setattr(cli, "call_local", no_answer)
    monkeypatch.setattr(cli, "node_running", lambda home: True)
    assert asyncio.run(cli._control_resume(cfg, ask=lambda q: "y")) == 1
    assert json.loads((tmp_path / "computer.json").read_text())["stopped"] is True
    assert "did not answer" in capsys.readouterr().out


@pytest.mark.parametrize("paired_with_api_only", [False, True])
async def test_run_not_paired_exits_cleanly_under_launchd_but_2_at_a_terminal(tmp_path, monkeypatch, capsys, paired_with_api_only):
    """round4-extra: exit 2 made the LaunchAgent (KeepAlive SuccessfulExit=false) start an unpaired node every 10 s (673 runs)."""
    from hermes_node.config import Config
    cfg = Config(home=tmp_path, api_url="https://control.example" if paired_with_api_only else None,
                 edge_url="https://edge.example" if paired_with_api_only else None, use_keychain=False)
    monkeypatch.setattr(cli.sys, "platform", "darwin")
    monkeypatch.setenv("VIXI_APP_VERSION", "1.0.0")      # the app's own supervisor (supervisor.rs) reads exit 2 as "not paired"
    monkeypatch.setenv("XPC_SERVICE_NAME", "application.ai.vixi.desktop.1234.5678")
    assert await cli._run(cfg) == 2
    monkeypatch.setenv("XPC_SERVICE_NAME", "dev.tavix.node")    # launchd's job label
    assert await cli._run(cfg) == 0
    assert "Not paired" in capsys.readouterr().out
    monkeypatch.delenv("XPC_SERVICE_NAME")
    monkeypatch.setenv("VIXI_NODE_SUPERVISED", "1")
    assert await cli._run(cfg) == 0
