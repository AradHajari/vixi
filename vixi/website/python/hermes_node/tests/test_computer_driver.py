"""The persistent cua-driver connection: one `mcp` stdio session for every call (fake driver in tests/fakes/fake_cua.py)."""
import asyncio
import logging
import os
import subprocess
import time
from pathlib import Path

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.computer import CliDriver, Computer, LocalDriver
from hermes_node.tools.computer.mcp_stdio import flatten

FAKE = Path(__file__).parent / "fakes" / "fake_cua.py"


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def fake(tmp_path, monkeypatch):
    log = tmp_path / "fake.log"
    monkeypatch.setenv("FAKE_LOG", str(log))
    monkeypatch.delenv("FAKE_NO_MCP", raising=False)
    monkeypatch.delenv("HERMES_NODE_CUA_TRANSPORT", raising=False)
    mp = tmp_path / "manifest.yaml"
    mp.write_text("x")
    return LocalDriver(FAKE, tmp_path / "c" / "cua.sock"), mp, log


def events(log):
    return log.read_text().split() if log.exists() else []


def test_mcp_session_is_started_once_for_many_calls(fake):
    d, mp, log = fake

    async def go():
        await d.start(mp)
        for i in range(20):
            assert (await d.call("click", {"i": i}, 5))["ok"] is True
        await d.stop()
    run(go())
    ev = events(log)
    assert ev.count("start") == 1 and ev.count("initialize") == 1 and "call" not in ev and d.mode == "mcp"


def test_window_reads_ask_for_the_structured_elements(fake):
    """cua-driver 0.38 returns only a Markdown tree unless get_window_state carries full_output (live, 2026-11-02: without it the node saw no elements)."""
    d, mp, _ = fake

    async def go():
        await d.start(mp)
        a = await d.call("get_window_state", {"pid": 1}, 5)
        b = await d.call("click", {"i": 1}, 5)
        await d.stop()
        return a, b
    a, b = run(go())
    assert a["args"].get("full_output") is True and "full_output" not in b["args"]


def test_concurrent_calls_are_matched_by_id(fake):
    d, mp, _ = fake

    async def go():
        await d.start(mp)
        a, b = await asyncio.gather(d.call("sleep", {"s": 0.4, "tag": "slow"}, 5), d.call("click", {"tag": "fast"}, 5))
        await d.stop()
        return a, b
    a, b = run(go())
    assert a["args"]["tag"] == "slow" and b["args"]["tag"] == "fast"


def test_flatten_real_error_keeps_the_reason():
    r = flatten({"isError": True, "content": [{"type": "text", "text": "Missing required integer field: pid"}],
                 "structuredContent": {"code": "tool_invocation_failed"}})
    assert r["refusal"]["code"] == "driver_error" and "pid" in r["refusal"]["message"] and "code" not in r


def test_flatten_matches_the_cli_shape(fake):
    assert flatten({"structuredContent": {"a": 1}, "content": []}) == {"a": 1}
    assert flatten({"content": [{"type": "text", "text": '{"b": 2}'}]}) == {"b": 2}
    img = flatten({"content": [{"type": "text", "text": "{}"}, {"type": "image", "data": "QQ==", "mimeType": "image/jpeg"}]})
    assert img == {"screenshot_jpeg_b64": "QQ=="}
    refused = flatten({"isError": True, "content": [{"type": "text", "text": "tool  turned\ndown"}]})
    assert refused == {"refusal": {"code": "driver_error", "message": "tool turned down"}}
    # the per-call runner reports the same refusal for the same text
    d, mp, _ = fake

    async def go():
        r = CliDriver(FAKE, d.sock)
        await r.start(mp)
        out = await r.call("bad", {}, 5)
        await r.stop()
        return out
    assert run(go()) == {"refusal": {"code": "driver_error", "message": "tool turned down"}}


def test_transport_close_fails_pending_and_running_goes_false(fake):
    d, mp, _ = fake

    async def go():
        await d.start(mp)
        with pytest.raises(ToolError) as e:
            await d.call("crash", {}, 5)
        assert e.value.code == "driver_failed" and not d.running()
        with pytest.raises(ToolError) as e2:
            await d.call("click", {}, 5)
        assert e2.value.code == "driver_not_running"
        await d.start(mp)                 # the next start brings everything back
        assert d.running() and (await d.call("click", {}, 5))["ok"]
        await d.stop()
    run(go())


def test_computer_turns_a_lost_connection_into_reconnecting(fake, tmp_path):
    d, _, log = fake
    c = Computer(tmp_path / "home", driver=d)
    c.state.apps = ["com.apple.calculator"]
    (tmp_path / "home" / "computer").mkdir(parents=True)

    async def go():
        await c.driver.start(tmp_path / "manifest.yaml")
        c.state.session = "s"
        with pytest.raises(ToolError) as e:
            await c._driver_call("crash", {}, 5)
        assert e.value.code == "computer_reconnecting" and c.state.session is None
        await d.stop()
    run(go())


def test_timeout_with_live_ping_keeps_the_connection(fake):
    d, mp, _ = fake

    async def go():
        await d.start(mp)
        with pytest.raises(ToolError) as e:
            await d.call("sleep", {"s": 1}, 0.2)
        assert e.value.code == "timeout" and d.running()
        assert (await d.call("click", {}, 5))["ok"]
        await d.stop()
    run(go())


def test_timeout_with_dead_ping_restarts(fake, monkeypatch):
    d, mp, _ = fake
    monkeypatch.setattr("hermes_node.tools.computer.driver.PING_S", 0.3)

    async def go():
        await d.start(mp)
        with pytest.raises(ToolError) as e:
            await d.call("hang", {}, 0.2)
        assert e.value.code == "driver_failed" and not d.running()
        await d.stop()
    run(go())


def test_falls_back_to_cli_when_mcp_is_missing(fake, monkeypatch):
    d, mp, log = fake
    monkeypatch.setenv("FAKE_NO_MCP", "1")

    async def go():
        await d.start(mp)
        assert d.mode == "cli" and d.running()
        out = await d.call("click", {}, 5)
        await d.stop()
        return out
    assert run(go())["ok"] is True and "call" in events(log)


def test_stop_closes_stdio_and_is_idempotent(fake):
    d, mp, _ = fake

    async def go():
        await d.start(mp)
        proc = d._mcp._proc
        await d.stop()
        await d.stop()
        assert proc.returncode is not None and not d.running() and not d.sock.exists()
    run(go())


def test_idle_task_ends_the_session(fake, tmp_path, monkeypatch):
    d, _, _ = fake
    monkeypatch.setattr("hermes_node.tools.computer.session.SESSION_IDLE_S", 0.3)
    c = Computer(tmp_path / "home", driver=d)
    c.state.apps = ["com.apple.calculator"]
    monkeypatch.setattr(d, "permissions", lambda: _ok())

    async def go():
        await c._ensure_session()
        assert d.running() and c._idle_task is not None
        await asyncio.sleep(1.0)
        assert not d.running() and c.state.session is None
    run(go())


async def _ok():
    return {"accessibility": True, "screen_recording": True}


def test_ledger_has_phases_and_call_counts(tmp_path, caplog):
    from test_computer import make
    c, d, _ = make(tmp_path)
    with caplog.at_level(logging.INFO, logger="hermes_node.computer"):
        run(c.invoke("click", {"pid": 1, "element_index": 1, "approval_mode": "auto"}))
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("computer.click"))
    assert " phases=" in line and "session:" in line and "driver:" in line and "look:" in line
    assert " calls=" in line and " driver_ms=" in line


def test_kill_stale_also_matches_our_mcp_client_and_nobody_elses(tmp_path):
    sock, other = tmp_path / "computer" / "cua.sock", tmp_path / "other" / "cua.sock"
    mine = subprocess.Popen(["/bin/bash", "-c", f"exec -a 'cua-driver mcp --embedded --socket {sock}' sleep 60"], start_new_session=True)
    theirs = subprocess.Popen(["/bin/bash", "-c", f"exec -a 'cua-driver mcp --socket {other}' sleep 60"], start_new_session=True)
    try:
        time.sleep(0.5)
        run(LocalDriver(FAKE, sock)._kill_stale())
        mine.wait(timeout=5)
        assert theirs.poll() is None
    finally:
        for p in (mine, theirs):
            if p.poll() is None:
                p.kill()


def _lose_stdio(d):
    """Kill only the stdio child (the daemon stays up), the way a crash or an OOM kill of the client would."""
    d._mcp._proc.kill()


def test_stop_after_stdio_loss_still_kills_the_daemon(fake, tmp_path):
    d, mp, _ = fake
    c = Computer(tmp_path / "home", driver=d)

    async def go():
        await d.start(mp)
        daemon = d._proc
        _lose_stdio(d)
        await asyncio.sleep(0.3)
        assert not d.running() and daemon.returncode is None      # the case that used to leak the daemon
        await c.emergency_stop_driver()
        assert daemon.returncode is not None and d._proc is None and not d.sock.exists()
    run(go())


def test_transport_error_stops_the_daemon_too(fake):
    d, mp, _ = fake

    async def go():
        await d.start(mp)
        daemon = d._proc
        with pytest.raises(ToolError):
            await d.call("crash", {}, 5)
        assert daemon.returncode is not None and d._proc is None
    run(go())


def test_manifest_change_after_stdio_loss_gets_a_fresh_daemon(fake):
    d, mp, _ = fake

    async def go():
        await d.start(mp)
        old = d._proc
        _lose_stdio(d)
        await asyncio.sleep(0.3)
        mp.write_text("new manifest")
        await d.start(mp)
        assert d._proc is not old and old.returncode is not None and d.running()
        await d.stop()
    run(go())


def test_cli_transport_env_uses_per_call_mode(fake, monkeypatch):
    d, mp, log = fake
    monkeypatch.setenv("HERMES_NODE_CUA_TRANSPORT", "cli")

    async def go():
        await d.start(mp)
        assert d.mode == "cli" and d._mcp is None and d.running()
        assert (await d.call("click", {}, 5))["ok"]
        await d.stop()
    run(go())
    assert "initialize" not in events(log)


def test_warm_starts_the_driver_connection_before_the_first_request(fake, tmp_path, monkeypatch):
    d, _, _ = fake
    c = Computer(tmp_path / "home", driver=d)
    c.state.apps = ["com.apple.calculator"]
    monkeypatch.setattr(d, "permissions", lambda fresh=False: _ok())

    async def ready():
        return {"ready": True}
    monkeypatch.setattr(c, "status", ready)

    async def go():
        c.warm()
        await c._warming
        assert d.running() and c.state.session and d.mode == "mcp"
        await c._end_session()
        assert not d.running()
    run(go())


def test_logout_reap_ends_leftover_driver_processes(tmp_path, monkeypatch):
    from hermes_node import cli
    from hermes_node.config import Config
    sock = tmp_path / "computer" / "cua.sock"
    mine = subprocess.Popen(["/bin/bash", "-c", f"exec -a 'cua-driver serve --socket {sock}' sleep 60"], start_new_session=True)
    try:
        time.sleep(0.5)
        monkeypatch.setattr("hermes_node.tools.computer.driver.find_driver_binary", lambda home: FAKE)
        run(cli._reap_driver(Config(home=tmp_path)))
        assert mine.wait(5) is not None
    finally:
        mine.kill()
        mine.wait()


def test_rpc_error_is_a_refusal_with_its_reason_and_never_restarts(fake):
    d, mp, log = fake

    async def go():
        await d.start(mp)
        daemon, proc = d._proc, d._mcp._proc
        out = await d.call("rpcerr", {}, 5)
        assert out["refusal"]["code"] == "driver_error" and "pid" in out["refusal"]["message"]
        assert d.running() and d._proc is daemon and d._mcp._proc is proc and (await d.call("click", {}, 5))["ok"]
        await d.stop()
    run(go())
    assert events(log).count("start") == 1
