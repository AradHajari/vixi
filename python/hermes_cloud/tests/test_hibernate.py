"""Hibernate tier (gVisor checkpoint/restore): the root-only socket endpoints and the image's vixi-hibernate helper."""
from __future__ import annotations

import asyncio
import json
import importlib.machinery
import importlib.util
import os
import pwd
import shutil
import sqlite3
import stat
import sys
import tempfile
from pathlib import Path

import pytest

from hermes_cloud import localapi
from hermes_cloud.agent import Agent
from hermes_cloud.config import Settings
from hermes_cloud.localapi import LocalAPI, Peer
from fakes import API_KEY, TOKEN, FakeEdge, make_fake_api, make_fake_control, send_json

ROOT = Peer(1, 0, "root")
NEW = "rotated_Token-0123456789"
SCRIPT = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "rootfs" / "usr" / "local" / "bin" / "vixi-hibernate"


async def _until(cond, timeout: float = 3.0) -> None:
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while not cond():
        assert loop.time() < end, "condition not met in time"
        await asyncio.sleep(0.01)


@pytest.fixture
def short_dir():
    d = Path(tempfile.mkdtemp(prefix="hb", dir="/tmp"))  # AF_UNIX paths are short on macOS
    yield d
    shutil.rmtree(d, ignore_errors=True)


@pytest.fixture
def backoff():
    return 0.05, 0.2   # the tunnel's (backoff_min, backoff_max); a test parametrizes "backoff" to override


@pytest.fixture
async def hib(short_dir, monkeypatch, backoff):
    """A real agent: its tunnel connected to a fake edge, control and the Hermes API faked, the socket served to root."""
    for k in ("RESTIC_REPOSITORY", "RESTIC_REPOSITORY_FILE", "HERMES_BACKUP", "HERMES_INSTANCE_TOKEN"):
        monkeypatch.delenv(k, raising=False)
    api = await make_fake_api().start()
    control = await make_fake_control().start()
    control.uploads = []

    async def checkpoint_put(req, w):
        if req.headers.get("authorization") != f"Instance {control.token}":
            await send_json(w, 401, {"error": {"code": "unauthorized", "message": "bad token"}})
            return
        control.uploads.append(len(req.body))
        await send_json(w, 200, {"ok": True})

    control.route("PUT", "/internal/instance/runner/checkpoint", checkpoint_put)
    edge = await FakeEdge().start()
    home = short_dir / "data"
    home.mkdir()
    (home / ".env").write_text(f"API_SERVER_KEY={API_KEY}\n")
    sock = short_dir / "a.sock"
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(sock))
    s = Settings(api_url=control.base, edge_url=edge.url, instance_token=TOKEN, instance_id="inst_h", hermes_home=home,
                 api_host="127.0.0.1", api_port=api.port, socket_path=sock, report_interval=60, poll_interval=0.2)
    agent = Agent(s, proc=short_dir / "noproc")
    agent.tunnel.ready = None          # no boot warm-up gate against the fake API
    agent.tunnel.on_replaced = None    # never the container halt
    agent.tunnel.backoff_min, agent.tunnel.backoff_max = backoff
    agent.local.classify = lambda pid, uid: Peer(pid, uid, "root")
    await agent.local.start()
    task = asyncio.create_task(agent.tunnel.run_forever())
    conn = await edge.next_conn()
    await asyncio.wait_for(agent.tunnel.connected.wait(), 3)
    yield agent, api, control, edge, conn
    await agent.tunnel.stop()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    if agent._pause_watchdog:
        agent._pause_watchdog.cancel()
    await asyncio.gather(*agent._message_tasks, *agent._tasks, return_exceptions=True)
    await agent.local.stop()
    await agent.http.aclose()
    await edge.stop()
    await control.stop()
    await api.stop()


def _wal_db(home: Path) -> sqlite3.Connection:
    db = sqlite3.connect(home / "state.db")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA wal_autocheckpoint=0")
    db.execute("CREATE TABLE t (x)")
    db.executemany("INSERT INTO t VALUES (?)", [(i,) for i in range(500)])
    db.commit()
    return db


# ---------------------------------------------------------------------------------------------------- endpoints
@pytest.mark.parametrize("kind", ["gateway", "untrusted", "self", "unknown", None])
async def test_hibernate_endpoints_are_root_only(hib, kind):
    agent, *_ = hib
    peer = Peer(5, 1000, kind) if kind else None
    for path, body in (("/hibernate/prepare", b'{"backup": false}'), ("/hibernate/resume", json.dumps({"token": NEW}).encode())):
        st, out = await agent.handle_socket("POST", path, body, peer=peer)
        assert st == 403 and out["error"]["code"] == "forbidden"
    assert not agent.tunnel.paused and agent.tunnel.connected.is_set()
    assert agent.s.instance_token == TOKEN and agent.tunnel.token == TOKEN


async def test_hibernate_routes_for_root(hib):
    agent, *_ = hib
    assert (await agent.handle_socket("GET", "/hibernate/prepare", b"", peer=ROOT))[0] == 405
    assert (await agent.handle_socket("POST", "/hibernate/other", b"{}", peer=ROOT))[0] == 404
    assert (await agent.handle_socket("POST", "/hibernate/resume", b"{nope", peer=ROOT))[0] == 400


async def test_prepare_pauses_the_tunnel_and_flushes(hib):
    agent, api, control, edge, conn = hib
    home = agent.s.hermes_home
    db = _wal_db(home)
    reports = len(control.activity)
    try:
        assert (home / "state.db-wal").stat().st_size > 0
        st, out = await agent.handle_socket("POST", "/hibernate/prepare", b'{"backup": false}', peer=ROOT)
        assert st == 200, out
        assert out["ok"] is True and isinstance(out["ms"], int) and out["errors"] == []
        assert out["tunnelPaused"] is True and out["checkpoint"]["state.db"] == "ok" and out["reported"] is True
        assert out["upload"] == "ok" and control.uploads
        assert out["backup"] == {"status": "skipped", "reason": "not requested"}
        assert (home / "state.db-wal").stat().st_size == 0   # WAL checkpointed
        assert len(control.activity) == reports + 1          # the final report
        await _until(lambda: edge.closes)
        assert edge.closes == [(4002, "hibernating")]
        assert agent.tunnel.paused and not agent.tunnel.connected.is_set()
        await asyncio.sleep(0.4)  # backoff is 0.05-0.2 s: a redial would have shown up by now
        assert edge.conns.empty()
    finally:
        db.close()


async def test_prepare_runs_the_backup_when_asked(hib, monkeypatch, short_dir):
    agent, *_ = hib
    marker = short_dir / "backup-ran"
    script = short_dir / "fake-backup"
    script.write_text(f"#!/bin/sh\necho \"$HERMES_BACKUP_REASON\" > {marker}\n")
    script.chmod(0o755)
    agent.s.backup_cmd = str(script)
    monkeypatch.setenv("RESTIC_REPOSITORY", "/tmp/not-used")
    st, out = await agent.handle_socket("POST", "/hibernate/prepare", b"{}", peer=ROOT)   # backup defaults to true
    assert st == 200 and out["backup"]["status"] == "ok" and out["errors"] == []
    assert marker.read_text().strip() == "hibernate"


async def test_prepare_is_refused_while_busy(hib):
    agent, api, control, edge, conn = hib
    api.state["runs"] = 1
    reports = len(control.activity)
    st, out = await agent.handle_socket("POST", "/hibernate/prepare", b'{"backup": false}', peer=ROOT)
    assert st == 409 and out["error"]["code"] == "busy" and out["error"]["reasons"] == ["active_runs"]
    assert not agent.tunnel.paused and agent.tunnel.connected.is_set() and not edge.closes
    assert len(control.activity) == reports   # nothing flushed or reported
    st, out = await agent.handle_socket("POST", "/hibernate/prepare", b'{"backup": false, "force": true}', peer=ROOT)
    assert st == 200 and agent.tunnel.paused


async def test_work_that_slipped_in_before_the_pause_keeps_the_instance_up(hib, monkeypatch):
    agent, api, control, edge, conn = hib
    answers = iter([[], ["active_runs"]])

    async def busy():
        return next(answers)

    monkeypatch.setattr(agent, "hibernate_busy", busy)
    st, out = await agent.handle_socket("POST", "/hibernate/prepare", b'{"backup": false}', peer=ROOT)
    assert st == 409 and out["error"]["reasons"] == ["active_runs"]
    assert not agent.tunnel.paused
    await edge.next_conn(timeout=2)   # back on the edge at once
    await asyncio.wait_for(agent.tunnel.connected.wait(), 2)


async def test_resume_swaps_the_token_everywhere_and_redials_at_once(hib, monkeypatch):
    agent, api, control, edge, conn = hib
    monkeypatch.setenv("HERMES_INSTANCE_TOKEN", TOKEN)   # load_fd_secrets puts it in the environment
    st, _ = await agent.handle_socket("POST", "/hibernate/prepare", b'{"backup": false}', peer=ROOT)
    assert st == 200 and agent.tunnel.paused
    # Control revoked the old token at sleep and rotates it on wake.
    edge.token = control.token = NEW
    agent.tunnel.backoff_min = agent.tunnel.backoff_max = 30.0   # any backoff wait would fail the timing below
    reports = len(control.activity)
    loop = asyncio.get_running_loop()
    t0 = loop.time()
    st, out = await agent.handle_socket("POST", "/hibernate/resume", json.dumps({"token": NEW}).encode(), peer=ROOT)
    assert st == 200 and out == {"ok": True}
    assert loop.time() - t0 < 0.5   # answers at once, never waits for the tunnel
    assert agent.s.instance_token == NEW and agent.tunnel.token == NEW and agent.checkpointer.token == NEW
    assert agent.edu.token == NEW and os.environ["HERMES_INSTANCE_TOKEN"] == NEW
    assert agent._control_headers() == {"Authorization": f"Instance {NEW}"} and agent.swarm.instance_token() == NEW
    await asyncio.sleep(0)
    assert not agent.tunnel.paused and agent._pause_watchdog.cancelled()
    await edge.next_conn(timeout=1.5)
    await asyncio.wait_for(agent.tunnel.connected.wait(), 2)
    assert edge.auth_headers[-1] == f"Instance {NEW}"
    await _until(lambda: len(control.activity) > reports)   # the kicked report, accepted with the new token


@pytest.mark.parametrize("backoff", [(30.0, 60.0)])
async def test_resume_without_prepare_cuts_the_401_backoff(hib):
    """Restored without prepare: the loop dialed with the revoked token, got refused, and sits in a long backoff."""
    agent, api, control, edge, conn = hib
    edge.token = control.token = NEW   # revoked at sleep, rotated on wake
    await conn.ws.close()
    await _until(lambda: not agent.tunnel.connected.is_set())
    agent.tunnel.resume()   # (no new token) dial now: refused, then a 15-30 s backoff
    await _until(lambda: edge.rejected >= 1)
    await asyncio.sleep(0.2)
    loop = asyncio.get_running_loop()
    t0 = loop.time()
    st, _ = await agent.handle_socket("POST", "/hibernate/resume", json.dumps({"token": NEW}).encode(), peer=ROOT)
    assert st == 200
    await edge.next_conn(timeout=1.5)
    assert loop.time() - t0 < 1.5 and edge.rejected == 1


@pytest.mark.parametrize("body", [b"", b"{}", b'{"token": ""}', b'{"token": "has space"}', b'{"token": "a;b"}',
                                  b'{"token": "tok\\n"}', json.dumps({"token": "x" * 257}).encode(), b'{"token": 123}',
                                  b'{"token": null}', b'["tok"]'])
async def test_resume_validates_the_token(hib, body):
    agent, *_ = hib
    st, out = await agent.handle_socket("POST", "/hibernate/resume", body, peer=ROOT)
    assert st == 400 and out["error"]["code"] == "invalid"
    assert agent.s.instance_token == TOKEN and agent.tunnel.token == TOKEN


async def test_resume_takes_a_256_character_token(hib):
    agent, *_ = hib
    tok = "A_-9" * 64
    st, _ = await agent.handle_socket("POST", "/hibernate/resume", json.dumps({"token": tok}).encode(), peer=ROOT)
    assert st == 200 and agent.s.instance_token == tok


async def test_no_resume_after_prepare_dials_again(hib, monkeypatch):
    """The freeze never happened (no resume): the tunnel does not stay dark."""
    agent, api, control, edge, conn = hib
    monkeypatch.setenv("HERMES_HIBERNATE_PAUSE_MAX_S", "0.3")
    st, _ = await agent.handle_socket("POST", "/hibernate/prepare", b'{"backup": false}', peer=ROOT)
    assert st == 200 and agent.tunnel.paused
    await edge.next_conn(timeout=3)
    assert not agent.tunnel.paused and agent.tunnel.token == TOKEN


# ---------------------------------------------------------------------------------------------------- the seal
def _helper_module():
    """vixi-hibernate's own seal/proof functions (the file has no .py suffix)."""
    loader = importlib.machinery.SourceFileLoader("vixi_hibernate", str(SCRIPT))
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("vixi_hibernate", loader))
    loader.exec_module(mod)
    return mod


async def test_resume_opens_the_sealed_token_and_proves_the_key(hib):
    agent, *_ = hib
    h = _helper_module()
    nonce = os.urandom(16).hex()
    key = h.hib_key(TOKEN, nonce)   # the key both sides derive from the current token
    body = {"nonce": nonce, "sealed": h.seal(key, NEW)}
    assert NEW not in json.dumps(body)
    st, out = await agent.handle_socket("POST", "/hibernate/resume", json.dumps(body).encode(), peer=ROOT)
    assert st == 200 and out == {"ok": True, "proof": h.proof(key, "/hibernate/resume")}
    assert agent.s.instance_token == NEW and agent.tunnel.token == NEW


async def test_resume_refuses_a_seal_it_cannot_open(hib):
    agent, *_ = hib
    h = _helper_module()
    nonce = os.urandom(16).hex()
    wrong = h.seal(h.hib_key("not_the_instance_token", nonce), NEW)
    good = h.seal(h.hib_key(TOKEN, nonce), NEW)
    for body in ({"nonce": nonce, "sealed": wrong}, {"sealed": good}, {"nonce": "zz", "sealed": good},
                 {"nonce": nonce, "sealed": {**good, "tag": "0" * 64}}, {"nonce": nonce, "sealed": {**good, "tag": "\u00e9" * 64}},
                 {"nonce": nonce, "sealed": {"ct": "nothex", "tag": good["tag"]}},
                 {"nonce": nonce, "sealed": "x"}):
        st, out = await agent.handle_socket("POST", "/hibernate/resume", json.dumps(body).encode(), peer=ROOT)
        assert st == 400 and out["error"]["code"] == "invalid", body
    assert agent.s.instance_token == TOKEN and agent.tunnel.token == TOKEN


async def test_prepare_proves_the_key_only_when_asked(hib):
    agent, *_ = hib
    h = _helper_module()
    nonce = os.urandom(16).hex()
    st, out = await agent.handle_socket("POST", "/hibernate/prepare", json.dumps({"backup": False, "nonce": nonce}).encode(), peer=ROOT)
    assert st == 200 and out["proof"] == h.proof(h.hib_key(TOKEN, nonce), "/hibernate/prepare")
    agent.tunnel.resume()
    st, out = await agent.handle_socket("POST", "/hibernate/prepare", b'{"backup": false}', peer=ROOT)
    assert st == 200 and "proof" not in out


# ---------------------------------------------------------------------------------------------------- vixi-hibernate
def _svstat(short_dir: Path, pid: int | str) -> tuple[Path, Path, Path]:
    """A stand-in for s6-svstat: prints the 'supervised' pid from a file and logs its argv and environment."""
    tool, log, pidf = short_dir / "s6-svstat", short_dir / "svstat.log", short_dir / "svstat.pid"
    pidf.write_text(str(pid))
    tool.write_text(f'#!/bin/sh\nprintf "argv: %s\\n" "$*" >> "{log}"\nenv >> "{log}"\ncat "{pidf}"\n')
    tool.chmod(0o755)
    return tool, log, pidf


def _helper_env(agent, short_dir: Path, secrets: bool = True) -> dict[str, str]:
    """The helper pointed at this test's socket and secrets; the 'supervised sidecar' is this process (it serves the socket)."""
    tool, _, _ = _svstat(short_dir, os.getpid())
    sec = short_dir / "secrets"
    if secrets:
        sec.mkdir(mode=0o700, exist_ok=True)
        (sec / "HERMES_INSTANCE_TOKEN").write_text(TOKEN + "\n")   # cont-init's copy ends with a newline
    return {"PATH": "/usr/bin:/bin", "HERMES_CLOUD_SOCKET": str(agent.s.socket_path), "HERMES_CLOUD_SECRETS_DIR": str(sec),
            "VIXI_HIBERNATE_SVSTAT": str(tool), "VIXI_HIBERNATE_SERVICE": "/run/service/hermes-cloud-agent",
            "VIXI_HIBERNATE_USER": pwd.getpwuid(os.getuid()).pw_name}


async def _run(args: list[str], env: dict[str, str]) -> tuple[int, str, str]:
    # The shebang's flags (-I -S) with this interpreter: the image's /usr/local/bin/python3 is not on every laptop.
    p = await asyncio.create_subprocess_exec(sys.executable, "-I", "-S", str(SCRIPT), *args, env=env,
                                             stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    out, err = await asyncio.wait_for(p.communicate(), 30)
    return p.returncode, out.decode(), err.decode()


def test_helper_is_isolated_python():
    assert SCRIPT.read_text().startswith("#!/usr/local/bin/python3 -IS\n")
    assert os.stat(SCRIPT).st_mode & 0o111 == 0o111


async def test_helper_prepare_and_resume_against_the_real_socket(hib, short_dir):
    agent, api, control, edge, conn = hib
    env = _helper_env(agent, short_dir)
    secrets, svstat_log = short_dir / "secrets", short_dir / "svstat.log"

    rc, out, err = await _run(["prepare", "--no-backup"], env)
    assert rc == 0, err
    body = json.loads(out)
    assert body["ok"] is True and body["backup"]["reason"] == "not requested" and "proof" not in body
    assert agent.tunnel.paused
    await _until(lambda: edge.closes)
    assert edge.closes == [(4002, "hibernating")]

    edge.token = control.token = NEW
    rc, out, err = await _run(["resume"], {**env, "HERMES_INSTANCE_TOKEN": NEW})
    assert rc == 0, err
    assert json.loads(out) == {"ok": True}
    assert NEW not in out + err
    assert agent.s.instance_token == NEW and agent.tunnel.token == NEW
    tok_file = secrets / "HERMES_INSTANCE_TOKEN"
    assert tok_file.read_text() == NEW and stat.S_IMODE(tok_file.stat().st_mode) == 0o600
    assert sorted(p.name for p in secrets.iterdir()) == ["HERMES_INSTANCE_TOKEN"]   # no temp file left
    await edge.next_conn(timeout=2)
    # The only child: s6-svstat, asked for the service's pid, with neither token in its argv or environment.
    log = svstat_log.read_text()
    assert log.count("argv: -o pid /run/service/hermes-cloud-agent") == 2
    assert NEW not in log and TOKEN not in log

    # The next wake seals under the token this one installed (root's file and the sidecar agree).
    rc, out, err = await _run(["resume"], {**env, "HERMES_INSTANCE_TOKEN": "third_" + NEW})
    assert rc == 0, err
    assert agent.s.instance_token == "third_" + NEW


_FAKE_LISTENER = r"""
import os, socket, sys
path, log = sys.argv[1], sys.argv[2]
L = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); L.bind(path); L.listen(8)
print("ready", flush=True)
while True:
    c, _ = L.accept(); c.settimeout(2); data = b""
    try:
        while True:
            b = c.recv(65536)
            if not b: break
            data += b
            if b"\r\n\r\n" in data and len(data.partition(b"\r\n\r\n")[2]) >= 1: break
    except OSError:
        pass
    with open(log, "ab") as f: f.write(data)
    try: c.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\n{"ok": true}')
    except OSError: pass
    c.close()
"""


async def test_helper_refuses_a_listener_that_is_not_the_sidecar(hib, short_dir):
    """Review #8: the model's uid moves agent.sock aside and listens at its path. Nothing may reach that listener."""
    agent, api, control, edge, conn = hib
    env = _helper_env(agent, short_dir)
    sock, aside, got = agent.s.socket_path, short_dir / "aside.sock", short_dir / "fake.log"
    got.write_bytes(b"")
    os.rename(sock, aside)
    fake = await asyncio.create_subprocess_exec(sys.executable, "-I", "-c", _FAKE_LISTENER, str(sock), str(got),
                                                stdout=asyncio.subprocess.PIPE)
    try:
        assert (await asyncio.wait_for(fake.stdout.readline(), 10)).strip() == b"ready"
        for args, extra in ((["resume"], {"HERMES_INSTANCE_TOKEN": NEW}), (["prepare"], {}), (["prepare", "--force"], {})):
            rc, out, err = await _run(args, {**env, **extra})
            assert rc == 1 and "refused" in err and f"pid {fake.pid}" in err and "nothing sent" in err, err
            assert out == "" and NEW not in err
        assert got.read_bytes() == b""   # the listener got connections, never a byte
    finally:
        fake.kill()
        await fake.wait()
        sock.unlink(missing_ok=True)
        os.rename(aside, sock)
    assert agent.s.instance_token == TOKEN and not agent.tunnel.paused
    assert (short_dir / "secrets" / "HERMES_INSTANCE_TOKEN").read_text().strip() == TOKEN

    # The right pid with the wrong uid, and a sidecar that s6 reports down: refused too.
    rc, out, err = await _run(["resume"], {**env, "HERMES_INSTANCE_TOKEN": NEW, "VIXI_HIBERNATE_USER": "nobody"})
    assert rc == 1 and "refused" in err
    (short_dir / "svstat.pid").write_text("-1")
    rc, out, err = await _run(["prepare"], env)
    assert rc == 1 and "refused" in err and "s6 pid none" in err
    assert agent.s.instance_token == TOKEN and not agent.tunnel.paused


@pytest.mark.parametrize("answer", [b'{"ok": true}', b'{"ok": true, "proof": "' + b"0" * 64 + b'"}',
                                    '{"ok": true, "proof": "\u00e9"}'.encode(), b"not json"])
async def test_helper_trusts_only_the_sidecars_proof(hib, short_dir, answer):
    """A listener that passes the pid check anyway (a recycled pid: the kernel keeps the pid of a listener whose creator
    exited) reads only the sealed token and cannot fake a success."""
    agent, *_ = hib
    seen: list[bytes] = []

    async def serve(reader, writer):
        head = await reader.readuntil(b"\r\n\r\n")
        n = int(next(l.split(b":")[1] for l in head.split(b"\r\n") if l.lower().startswith(b"content-length")))
        seen.append(head + await reader.readexactly(n))
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(answer) + answer)
        await writer.drain()
        writer.close()

    path = short_dir / "f.sock"
    server = await asyncio.start_unix_server(serve, path=str(path))   # served by this process: the 'supervised' pid
    try:
        env = {**_helper_env(agent, short_dir), "HERMES_CLOUD_SOCKET": str(path)}
        rc, out, err = await _run(["resume"], {**env, "HERMES_INSTANCE_TOKEN": NEW})
        assert rc == 1 and "proof" in err and out == ""
        rc, out, err = await _run(["prepare"], env)
        assert rc == 1 and "proof" in err and out == ""
    finally:
        server.close()
        await server.wait_closed()
    assert len(seen) == 2 and b'"sealed"' in seen[0] and b'"nonce"' in seen[1]
    assert not any(NEW.encode() in s or TOKEN.encode() in s for s in seen)
    assert (short_dir / "secrets" / "HERMES_INSTANCE_TOKEN").read_text().strip() == TOKEN   # not rewritten
    assert agent.s.instance_token == TOKEN


async def test_helper_exit_codes(hib, short_dir, monkeypatch):
    agent, *_ = hib
    env = _helper_env(agent, short_dir)
    svstat_log = short_dir / "svstat.log"

    async def busy():
        return ["active_runs"]

    monkeypatch.setattr(agent, "hibernate_busy", busy)
    rc, out, err = await _run(["prepare"], env)
    assert rc == 3 and "busy" in err and not agent.tunnel.paused

    # The sidecar's own refusal (here: a caller it does not take for root): 403.
    gw_sock = short_dir / "g.sock"
    gw = LocalAPI(gw_sock, agent.handle_socket, classify=lambda pid, uid: Peer(pid, uid, "gateway"))
    await gw.start()
    try:
        rc, out, err = await _run(["resume"], {**env, "HERMES_CLOUD_SOCKET": str(gw_sock), "HERMES_INSTANCE_TOKEN": NEW})
        assert rc == 1 and "HTTP 403" in err and NEW not in err and agent.s.instance_token == TOKEN
    finally:
        await gw.stop()

    rc, out, err = await _run(["prepare"], {**env, "HERMES_CLOUD_SOCKET": str(short_dir / "missing.sock")})
    assert rc == 1 and "no answer" in err

    svstat_log.unlink(missing_ok=True)
    for bad in ("", "has space", "semi;colon", "x" * 257):
        rc, out, err = await _run(["resume"], {**env, "HERMES_INSTANCE_TOKEN": bad} if bad else env)
        assert rc == 1 and "HERMES_INSTANCE_TOKEN" in err
    # No root copy of the current token: nothing to check the sidecar's answer with.
    shutil.rmtree(short_dir / "secrets")
    for args, extra in ((["prepare"], {}), (["resume"], {"HERMES_INSTANCE_TOKEN": NEW})):
        rc, out, err = await _run(args, {**env, **extra})
        assert rc == 1 and "no current instance token" in err
    assert not svstat_log.exists()   # refused before connecting or running anything
    assert agent.s.instance_token == TOKEN and not agent.tunnel.paused

    for args in ([], ["sleep"], ["prepare", "--bogus"], ["resume", "extra"]):
        rc, out, err = await _run(args, env)
        assert rc == 2 and "usage" in err


@pytest.mark.parametrize("helpers,subagents,busy", [
    ({"live": 0, "parked": 2}, 2, []),                     # a fully parked swarm: the checkpoint keeps its threads
    ({"live": 1, "parked": 1}, 2, ["active_subagents"]),   # one helper works now
    ({"live": 0, "parked": 1}, 3, ["active_subagents"]),   # delegations outside any swarm run still count
    (None, 1, ["active_subagents"]),                       # no swarm.db: every delegation counts
])
async def test_parked_swarm_helpers_do_not_block_a_hibernate(hib, monkeypatch, helpers, subagents, busy):
    """Review #24 (with control's sleepHibernates): a parked helper is a thread blocked in the gateway, which a gVisor
    checkpoint keeps. Refusing prepare for it made the driver fall back to a plain stop, which is what ends it."""
    agent, api, control, edge, conn = hib
    real = agent.snapshot

    async def snap():
        s = dict(await real())
        s["activeSubagents"] = subagents
        if helpers is None:
            s.pop("helpers", None)
        else:
            s["helpers"] = helpers
        return s

    monkeypatch.setattr(agent, "snapshot", snap)
    assert await agent.hibernate_busy() == busy
