import pytest


def test_closing_leaves_a_newer_nodes_socket_alone(tmp_path):
    import asyncio as _a
    from hermes_node.local_api import LocalApi
    import tempfile
    from pathlib import Path
    short = Path(tempfile.mkdtemp(prefix="la", dir="/tmp"))      # AF_UNIX paths are short
    api = LocalApi(short, computer=None, approvals=None)
    _a.run(api.start())
    api.path.unlink()
    api.path.write_text("")          # a restarted node made its own socket at the same path meanwhile
    _a.run(api.close())
    assert api.path.exists()


def test_a_live_nodes_socket_is_never_taken_over():
    import asyncio as _a
    import tempfile
    from pathlib import Path

    import pytest

    from hermes_node.local_api import LocalApi, SocketInUse
    short = Path(tempfile.mkdtemp(prefix="la", dir="/tmp"))

    async def go():
        first = LocalApi(short, computer=None, approvals=None)
        await first.start()
        ino = first.path.stat().st_ino
        with pytest.raises(SocketInUse):
            await LocalApi(short, computer=None, approvals=None).start()
        assert first.path.stat().st_ino == ino           # still the first node's socket
        await first.close()
        first.path.write_text("")                        # a crashed node's leftover: replaced
        again = LocalApi(short, computer=None, approvals=None)
        await again.start()
        await again.close()
    _a.run(go())


def test_long_home_gets_a_clear_error_not_an_af_unix_traceback(tmp_path):
    import asyncio
    import sys
    import pytest
    from hermes_node.local_api import LocalApi, LocalApprovals, SocketPathTooLong
    from hermes_node.tools.computer import Computer
    if sys.platform == "win32":
        pytest.skip("loopback TCP on Windows")
    home = tmp_path / ("h" * 120)
    home.mkdir()
    api = LocalApi(home, Computer(home), LocalApprovals())
    with pytest.raises(SocketPathTooLong, match="shorter --home"):
        asyncio.run(api.start())


def test_status_fresh_false_reuses_the_last_permission_probe(tmp_path, monkeypatch):
    """The app's background poll asks status {fresh:false}: it must not start a `_tcc-probe` child every poll (it reuses a probe up to a
    minute old). A status without the flag (older apps, the Computer page) still asks afresh after a few seconds."""
    import asyncio
    import sys
    import time
    from hermes_node.local_api import LocalApi, LocalApprovals
    from hermes_node.tools.computer import Computer
    from hermes_node.tools.computer import driver as cm
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(cm, "helper_host_problem", lambda *a: None)
    probes = []

    async def probe():
        probes.append(1)
        return {"accessibility": False, "screen_recording": True}
    monkeypatch.setattr(cm, "_tcc_probe", probe)
    monkeypatch.setattr(cm, "_tcc_here", lambda: (_ for _ in ()).throw(AssertionError("in-process probe")))
    monkeypatch.setattr(cm, "_tcc_cache", (time.monotonic() - 20, {"accessibility": False, "screen_recording": True}))
    drv = cm.LocalDriver(tmp_path / "cua", tmp_path / "cua.sock")
    api = LocalApi(tmp_path, Computer(tmp_path, driver=drv), LocalApprovals())

    async def go():
        for _ in range(5):
            st = await api.handle({"op": "status", "fresh": False})
            assert st["computer"]["permissions"]["accessibility"] is False
        assert probes == []                       # a 20 s old probe answers the background poll
        await api.handle({"op": "status"})        # no flag: as before, a fresh probe
        assert probes == [1]
    asyncio.run(go())


def _fake_store(monkeypatch):
    from hermes_node.coders import registry as reg
    mem: dict[str, str] = {}

    class B:
        def set(self, a, v): mem[a] = v
        def get(self, a): return mem.get(a)
        def delete(self, a): mem.pop(a, None)
    monkeypatch.setattr(reg, "_store", lambda: B())
    return mem


@pytest.fixture(autouse=True)
def _node_home_for_keys(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_NODE_HOME", str(tmp_path / "nodehome"))


def test_coder_key_ops_store_check_clear_and_never_echo(monkeypatch, tmp_path):
    import asyncio, stat, pytest
    from hermes_node.local_api import _coder_key_op
    from hermes_node.tools import ToolError
    mem = _fake_store(monkeypatch)
    secret = "sk-ant-test-SECRET123"
    exe = tmp_path / "claude"
    exe.write_text('#!/bin/sh\nif [ "$ANTHROPIC_API_KEY" = "%s" ]; then echo OK; else echo "401 unauthorized api key"; exit 1; fi\n' % secret)
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{tmp_path}:/usr/bin:/bin")
    run = lambda op, **k: asyncio.run(_coder_key_op(op, {"op": op, **k}))
    assert run("coder.keys")["claude-code"] is False
    assert run("coder.check", agent="claude-code")["ok"] is False          # no key yet
    r = run("coder.set_key", agent="claude-code", key=secret)
    assert r == {"stored": True} and secret not in repr(r)
    assert run("coder.keys")["claude-code"] is True
    ok = run("coder.check", agent="claude-code")
    assert ok["ok"] is True and secret not in repr(ok)                       # injected into the child's env only
    run("coder.set_key", agent="claude-code", key="wrong-key")
    bad = run("coder.check", agent="claude-code")
    assert bad["ok"] is False and "wrong-key" not in repr(bad)
    assert run("coder.clear_key", agent="claude-code") == {"cleared": True} and not mem
    with pytest.raises(ToolError):
        run("coder.set_key", agent="hermes", key="x")
    with pytest.raises(ToolError):
        run("coder.set_key", agent="codex", key="has space")


def test_factory_bridge_ensure_is_stable_and_follows_folders(tmp_path):
    import json, urllib.request
    from hermes_node import factory_bridge as fb
    a = tmp_path / "a"; a.mkdir()
    b = tmp_path / "b"; b.mkdir()
    r1 = fb.ensure([str(a)], ["http://localhost:3000"], tmp_path)
    assert r1 == fb.ensure([str(a)], ["http://localhost:3000"], tmp_path)
    r2 = fb.ensure([str(a), str(b)], ["http://localhost:3000"], tmp_path)
    assert r2["token"] == r1["token"] and r2["url"] == r1["url"]
    assert json.load(urllib.request.urlopen(r2["url"] + "/ping"))["bridge"] == 1
    assert (tmp_path / "factory-bridge.json").stat().st_mode & 0o777 == 0o600     # holds the bearer token
    fb._RUNNING["srv"].shutdown()


def test_bridge_origins_accept_the_desktop_webview():
    from hermes_node.local_api import bridge_origins
    got = bridge_origins(["tauri://localhost", "http://tauri.localhost", "https://app.tavix.dev", "http://localhost:3000", "file://x", "tauri://a b", 5, None])
    assert got == ["tauri://localhost", "http://tauri.localhost", "https://app.tavix.dev", "http://localhost:3000"]
    assert bridge_origins(None) == []
