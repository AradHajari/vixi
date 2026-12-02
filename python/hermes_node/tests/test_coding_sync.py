import asyncio, os, stat, textwrap
from hermes_node import coding_sync as cs


def _bin(d, name, body):
    p = d / name
    p.write_text("#!/bin/sh\n" + textwrap.dedent(body))
    p.chmod(p.stat().st_mode | stat.S_IEXEC)


def test_report_has_only_coarse_facts(tmp_path):
    d = {"claude_code": {"installed": True, "version": "2.1", "logged_in": True, "auth_method": "claude.ai", "subscription": "max", "email": "a@b.c"},
         "codex": {"installed": False, "version": None, "logged_in": False, "auth_method": None}}
    r = cs.build_report(d, "Mac")
    assert r["agents"]["claude-code"]["auth"] == "subscription" and r["agents"]["claude-code"]["plan"] == "max"
    assert r["agents"]["codex"]["installHint"] and "a@b.c" not in repr(r)


def test_check_ok_and_signed_out(tmp_path):
    _bin(tmp_path, "claude", 'echo OK\n')
    _bin(tmp_path, "codex", 'echo "Not logged in, run codex login"; exit 1\n')
    env = {"PATH": str(tmp_path)}
    ok = asyncio.run(cs.run_check("claude-code", env))
    assert ok["ok"] and ok["ms"] is not None
    bad = asyncio.run(cs.run_check("codex", env))
    assert not bad["ok"] and "Connect" in bad["message"]
    assert "installed" in asyncio.run(cs.run_check("claude-code", {"PATH": "/nonexistent"}))["message"]


def test_sync_once_reports_and_answers(tmp_path):
    _bin(tmp_path, "claude", 'case "$1" in --version) echo 2.1.0;; auth) echo \'{"loggedIn": true}\';; *) echo OK;; esac\n')
    calls = []
    def http(m, p, b):
        calls.append((m, p, b))
        if p == "/v1/coding/requests":
            return {"requests": [{"id": "r1", "agent": "claude-code", "kind": "check"}]}
        return {}
    out = asyncio.run(cs.sync_once(http, "Mac", {"PATH": f"{tmp_path}:/usr/bin:/bin"}))
    assert out["handled"] == [("claude-code", "check", True)]
    assert calls[0][1] == "/v1/coding/report" and calls[-1][1] == "/v1/coding/requests/r1/done" and calls[-1][2]["ok"]


def test_connect_cli_refuses_agent_that_is_not_installed():
    import asyncio, pytest
    with pytest.raises(OSError):
        asyncio.run(cs.connect_cli("opencode", {"PATH": ""}))
    with pytest.raises(OSError):
        asyncio.run(cs.connect_cli("antigravity", {"PATH": ""}))


def test_connect_cli_antigravity_opens_terminal_with_plain_agy(monkeypatch, tmp_path):
    from hermes_node.coders import registry
    seen = []

    async def fake(exe, argv, env=None):
        seen.append((exe, argv))
    monkeypatch.setattr(registry, "open_terminal_login", fake)
    _bin(tmp_path, "agy", "exit 0\n")
    r = asyncio.run(cs.connect_cli("antigravity", {"PATH": str(tmp_path)}))
    assert seen == [(str(tmp_path / "agy"), [])] and r["method"] == "terminal" and r["command"] == "agy"


def test_connect_cli_browser_login_returns_the_link_the_tool_printed(tmp_path):
    _bin(tmp_path, "cursor-agent", 'echo "Waiting for browser authentication..."; echo "use this link:"; echo "https://cursor.com/login?x=1"; sleep 30\n')
    r = asyncio.run(cs.connect_cli("cursor", {"PATH": f"{tmp_path}:/usr/bin:/bin"}))
    assert r["method"] == "browser" and r["url"] == "https://cursor.com/login?x=1" and r["command"] == "cursor-agent login"
    import subprocess
    subprocess.run(["pkill", "-f", str(tmp_path / "cursor-agent")])


def test_connect_cli_login_that_dies_at_once_is_a_failure(tmp_path):
    import pytest
    _bin(tmp_path, "codex", "echo boom; exit 1\n")
    with pytest.raises(OSError):
        asyncio.run(cs.connect_cli("codex", {"PATH": f"{tmp_path}:/usr/bin:/bin"}))


def test_backoff_doubles_and_caps():
    assert [cs.backoff_s(n) for n in (1, 2, 3)] == [15.0, 30.0, 60.0]
    assert cs.backoff_s(30) == cs.MAX_BACKOFF_S


def test_loop_keeps_trying_after_repeated_403_and_recovers(monkeypatch):
    import urllib.error
    calls, waits = [], []
    stop = asyncio.Event()

    async def tok():
        return "t"

    async def sync(*a, **k):
        calls.append(k.get("report"))
        if len(calls) <= cs.GIVE_UP_AFTER + 2:
            raise urllib.error.HTTPError("u", 403, "Forbidden", {}, None)
        stop.set()      # control accepts this computer after its deploy: the next round reports
        return {"reported": True, "handled": []}

    async def fake_wait_for(aw, timeout):
        waits.append(timeout)
        aw.close() if hasattr(aw, "close") else None
        raise asyncio.TimeoutError

    monkeypatch.setattr(cs, "sync_once", sync)
    monkeypatch.setattr(asyncio, "wait_for", fake_wait_for)
    asyncio.run(cs.sync_loop("http://x", tok, "Mac", stop=stop))
    assert len(calls) == cs.GIVE_UP_AFTER + 3 and calls[-1] is True
    assert waits[:4] == [15.0, 30.0, 60.0, 120.0] and all(w >= cs.DENIED_RETRY_S for w in waits[4:6])


def test_sync_once_reports_every_installed_agent(tmp_path, monkeypatch):
    """Control offers Vixi only agents the report lists: OpenCode/Antigravity/... must be in it, not just Claude Code and Codex."""
    from hermes_node.coders import registry
    monkeypatch.setattr(registry, "has_key", lambda agent: False)
    _bin(tmp_path, "opencode", 'case "$1" in --version) echo 2.3.2;; auth) echo "Anthropic oauth";; *) echo OK;; esac\n')
    _bin(tmp_path, "agy", 'echo 1.5.12\n')
    monkeypatch.setattr(registry, "_agy_signed_in", lambda: True)
    calls = []

    def http(m, p, b):
        calls.append((m, p, b))
        return {"requests": []} if p == "/v1/coding/requests" else {}
    asyncio.run(cs.sync_once(http, "Mac", {"PATH": f"{tmp_path}:/usr/bin:/bin"}))
    agents = calls[0][2]["agents"]
    assert {"claude-code", "codex", "opencode", "antigravity", "cursor", "gemini"} <= set(agents)
    assert agents["opencode"]["installed"] and agents["antigravity"]["installed"] and agents["antigravity"]["loggedIn"]
    assert not agents["cursor"]["installed"]
