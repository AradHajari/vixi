import io
import time
import tarfile
from pathlib import Path

from hermes_node.runner import PackStore, sock_path


def test_sock_path_short_and_long(tmp_path: Path) -> None:
    assert sock_path(tmp_path) == tmp_path / "agent.sock" or len(str(tmp_path)) > 90
    long = tmp_path / ("x" * 120)
    p = sock_path(long)
    assert len(str(p).encode()) <= 100 and p.parent.name.startswith("vixi-")
    assert sock_path(long) == p   # stable per run dir


def test_install_drops_appledouble(tmp_path: Path) -> None:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data in (("vixi-runtime/VERSION", b"t1"), ("vixi-runtime/hermes/tools/a.py", b"x=1\n"), ("vixi-runtime/hermes/tools/._a.py", b"\x00\x05\x16\x07\xa3")):
            ti = tarfile.TarInfo(name)
            ti.size = len(data)
            tar.addfile(ti, io.BytesIO(data))
    store = PackStore(tmp_path, "staging")
    pack = store._install(buf.getvalue(), "t1")
    tools = pack.root / "hermes" / "tools"
    assert (tools / "a.py").exists() and not (tools / "._a.py").exists()


class _Cfg:
    def __init__(self, home: Path) -> None:
        home.mkdir(parents=True, exist_ok=True)
        self.home = home
        self.api_url = "https://api.staging.example"
        self.workspaces: list[str] = []
        self.local_runner = True

        class P:
            terminal_confinement = "strict"
        self.policy = P()


def _runner(tmp_path: Path, monkeypatch):
    from hermes_node.runner import DeviceRunner
    monkeypatch.delenv("VIXI_RUNTIME_HOME", raising=False)
    monkeypatch.delenv("VIXI_RUNTIME_PACK", raising=False)
    return DeviceRunner(_Cfg(tmp_path / "node"), tokens=None)   # type: ignore[arg-type]


def test_next_node_reaps_children_a_crashed_node_left(tmp_path: Path, monkeypatch) -> None:
    """kill -9 / a launchd restart left the gateway + sidecar running (own sessions, ppid 1): the next node must stop them
    before it claims and imports state under them ('state.db was replaced'). An unrelated group is never touched."""
    import subprocess
    import sys
    from hermes_node.runner import Pack
    pack_root = tmp_path / "rt" / "v1" / "vixi-runtime"
    pack_root.mkdir(parents=True)
    r = _runner(tmp_path, monkeypatch)
    trap = "import signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)"
    ours = subprocess.Popen([sys.executable, "-c", trap, str(pack_root)], start_new_session=True)
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", "unrelated"], start_new_session=True)
    try:
        r.gen = 7
        r.procs = {"gateway": ours, "sidecar": other}
        r._record_children(Pack(pack_root, "v1"))
        r.procs = {}                                   # ... and the node dies here
        r2 = _runner(tmp_path, monkeypatch)
        time.sleep(0.3)                                # the child has installed its SIGTERM trap
        killed = r2._reap_orphans(wait_s=0.5)
        assert killed == [ours.pid]                    # ignored SIGTERM, so it took the SIGKILL
        assert ours.wait(5) == -9
        assert other.poll() is None                    # not a runtime-pack command line: left alone
        assert not (r2.cfg.home / "runner.pgids").exists()
    finally:
        for p in (ours, other):
            if p.poll() is None:
                p.kill()
                p.wait()


async def test_no_published_pack_is_unsupported_not_a_traceback_loop(tmp_path: Path, monkeypatch, caplog) -> None:
    """linux-aarch64: the feed answers 404 for the manifest. One line, an error state with the reason, a long sleep."""
    import httpx
    from hermes_node import runner as rmod
    monkeypatch.setattr(rmod, "pack_platform", lambda: "linux-aarch64")
    real = httpx.AsyncClient
    monkeypatch.setattr(rmod.httpx, "AsyncClient", lambda **k: real(transport=httpx.MockTransport(lambda req: httpx.Response(404)), **k))
    r = _runner(tmp_path, monkeypatch)
    import pytest
    with pytest.raises(rmod.NoRuntime, match="linux-aarch64"):
        await r.packs.ensure()
    slept = []

    async def sleep(s):
        slept.append(s)
        r.stop()
    facts = []

    async def api(method, path, **kw):
        facts.append((path, kw.get("json")))
        return httpx.Response(200, json={"role": "ineligible"})
    r._sleep, r._api = sleep, api
    await r.run_forever()
    assert slept == [rmod.UNSUPPORTED_RETRY_S]
    assert r.status.state == "unsupported" and not any(rec.exc_info for rec in caplog.records)
    # item 26: control (and through it the apps) learns there is no runtime here, so "run Vixi here" can be hidden
    assert [p for p, _ in facts] == ["/v1/runner/facts"]
    assert facts[0][1]["runtime"] == "unsupported" and facts[0][1]["pack"] is False


def test_linux_bwrap_that_cannot_run_is_no_sandbox(tmp_path: Path, monkeypatch) -> None:
    """bwrap found but unable to create namespaces: the pre-claim box check must fail (it only built an argv before)."""
    import sys
    import pytest
    from hermes_node import runner as rmod
    from hermes_node.runner import Pack
    from hermes_node.tools import confine
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(confine, "landlock_ruleset", lambda p: None)
    monkeypatch.setattr(confine.shutil, "which", lambda n: "/usr/bin/bwrap")
    monkeypatch.setattr(confine, "bwrap_works", lambda: (False, "bwrap: Can't mkdir parents for /: Function not implemented"))
    r = _runner(tmp_path, monkeypatch)
    with pytest.raises(rmod.NoSandbox, match="may not create .*namespaces.*Function not implemented"):
        r._box(["true"], Pack(tmp_path, "v"))
    monkeypatch.setattr(confine, "bwrap_works", lambda: (True, ""))
    assert r._box(["true"], Pack(tmp_path, "v")).argv[0] == "/usr/bin/bwrap"


def test_bwrap_works_really_runs_the_probe(monkeypatch) -> None:
    from hermes_node.tools import confine
    monkeypatch.setattr(confine, "_bwrap_ok", None)
    monkeypatch.setattr(confine, "bwrap_argv", lambda a, p: ["/bin/sh", "-c", "echo 'bwrap: No permissions to create new namespace' >&2; exit 1"])
    assert confine.bwrap_works() == (False, "bwrap: No permissions to create new namespace")
    monkeypatch.setattr(confine, "_bwrap_ok", None)
    monkeypatch.setattr(confine, "bwrap_argv", lambda a, p: ["/usr/bin/true"])
    assert confine.bwrap_works()[0] is True


def _pack_tgz(version: str) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        ti = tarfile.TarInfo("vixi-runtime/VERSION")
        ti.size = len(version)
        tar.addfile(ti, io.BytesIO(version.encode()))
    return buf.getvalue()


async def test_pack_store_single_flight_streams_and_keeps_versions_in_use(tmp_path: Path, monkeypatch) -> None:
    """A new version installed by a helper.start must not rmtree the pack the primary runs from; concurrent ensure()
    share one download; the tarball is streamed to disk (it used to sit in RAM: RSS 250-400 MB)."""
    import asyncio
    import hashlib
    import httpx
    from hermes_node import runner as rmod
    monkeypatch.delenv("VIXI_RUNTIME_PACK", raising=False)
    monkeypatch.setattr(rmod, "pack_platform", lambda: "darwin-aarch64")
    feed = {"version": "v1"}
    hits = {"manifest": 0, "file": 0}

    def handler(req: httpx.Request) -> httpx.Response:
        v = feed["version"]
        data = _pack_tgz(v)
        if req.url.path.endswith(".json"):
            hits["manifest"] += 1
            return httpx.Response(200, json={"version": v, "file": f"{v}.tgz", "sha256": hashlib.sha256(data).hexdigest()})
        hits["file"] += 1
        return httpx.Response(200, content=data)
    real = httpx.AsyncClient
    monkeypatch.setattr(rmod.httpx, "AsyncClient", lambda **k: real(transport=httpx.MockTransport(handler), **k))
    store = PackStore(tmp_path, "staging")
    a, b, c = await asyncio.gather(store.ensure(), store.ensure(), store.ensure())
    assert a.version == b.version == c.version == "v1" and hits["file"] == 1
    assert not list(store.dir.glob(".*.part"))
    store.hold("v1")                                   # the primary runs from v1
    feed["version"] = "v2"
    store._manifest = None                             # (the 10 min manifest cache has run out)
    p2 = await store.ensure()                          # e.g. a helper.start
    assert p2.version == "v2" and (store.dir / "v1" / "vixi-runtime" / "VERSION").exists()
    store.release("v1")                                # the primary stopped: the old version goes now
    assert not (store.dir / "v1").exists() and (store.dir / "v2").exists()
    n = hits["manifest"]
    await store.ensure()
    assert hits["manifest"] == n                       # cached manifest + installed pack: no request at all


def test_total_mem_gb_windows_uses_global_memory_status(monkeypatch) -> None:
    """os.sysconf does not exist on Windows: facts reported mem_gb 0 and control ranked every Windows computer last."""
    import ctypes
    from types import SimpleNamespace
    from hermes_node import runner as rmod
    assert rmod.total_mem_gb() > 0
    monkeypatch.setattr(rmod, "is_windows", lambda: True)

    def gms(p):
        ctypes.cast(p, ctypes.POINTER(ctypes.c_uint64 * 2))[0][1] = 16 * 2**30   # ullTotalPhys (after 2 DWORDs)
        return 1
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(kernel32=SimpleNamespace(GlobalMemoryStatusEx=gms)), raising=False)
    assert rmod.total_mem_gb() == 16.0


async def test_standby_stays_put_while_control_says_standby(tmp_path: Path, monkeypatch) -> None:
    from hermes_node.runner import Pack
    r = _runner(tmp_path, monkeypatch)
    roles = iter(["standby", "standby", "standby", "standby", "primary"])
    posts = []

    async def post_facts(pack):
        posts.append(1)
        r.role = next(roles)

    async def sleep(s):
        pass
    r._post_facts, r._sleep = post_facts, sleep
    r.role = "standby"
    await r._standby(0, Pack(tmp_path, "v"))       # the old loop returned at once (deadline passed) -> a new claim
    assert len(posts) == 5 and r.role == "primary"


async def test_a_standby_or_helper_host_does_not_cycle_through_preparing_and_claiming(tmp_path: Path, monkeypatch) -> None:
    """#29: claim 409 runner_standby (retry 40 s) + facts role "helper": the loop left _standby after 40 s, re-ran the whole
    prepare + claim and published preparing -> claiming -> standby about every 40 s. Three minutes of it here."""
    import asyncio
    import httpx
    from types import SimpleNamespace
    from hermes_node import runner as rmod
    from hermes_node.runner import Pack
    r = _runner(tmp_path, monkeypatch)
    clock = [1000.0]
    monkeypatch.setattr(rmod, "time", SimpleNamespace(monotonic=lambda: clock[0], time=time.time, sleep=time.sleep))
    claims, facts, states = [], [], []

    async def api(method, path, **kw):
        claims.append(path)
        return httpx.Response(409, json={"error": {"code": "runner_standby", "details": {"retryAfterSec": 40}}})

    async def post_facts(pack):
        facts.append(clock[0])
        r.role = "helper"
        if clock[0] - 1000.0 >= 180:
            r.stop()

    async def sleep(s):
        clock[0] += s

    async def ensure():
        return Pack(tmp_path, "v1")

    real_set = r._set

    def record(state, detail=""):
        states.append(state)
        real_set(state, detail)
    r._api, r._post_facts, r._sleep, r._set = api, post_facts, sleep, record
    r._reap_orphans = lambda *a: []
    r._probe_sandbox = lambda: None
    r._box = lambda argv, pack: SimpleNamespace(cleanup=lambda: None)
    r.packs = SimpleNamespace(ensure=ensure, hold=lambda v: None, release=lambda v: None)
    r._shutdown_children = lambda **kw: asyncio.sleep(0)
    await asyncio.wait_for(r.run_forever(), 10)
    assert len(claims) <= 2 and len(facts) >= 6
    first = states.index("standby")
    assert "preparing" not in states[first:] and "claiming" not in states[first:]


async def test_heartbeat_refused_after_refresh_stops_the_runtime_as_revoked(tmp_path: Path, monkeypatch) -> None:
    """Item 1: a revoked device's heartbeat answers 401. Before, only 409 stopped the runtime; a 401/403 fell through to
    facts and the runtime kept running. Now: one forced refresh; refused again (or the refresh says revoked) -> children
    stopped without a release, state 'revoked', runner token forgotten, the node told, no new claim."""
    import httpx
    from hermes_node.control import Revoked
    from hermes_node.runner import Pack

    class Tokens:
        device_id = "dev1"

        def __init__(self, revoke: bool) -> None:
            self.revoke, self.forced = revoke, 0

        async def access_token(self) -> str:
            return "t"

        async def refresh(self, force: bool = False) -> None:
            self.forced += 1
            if self.revoke:
                raise Revoked("device revoked")

    for revoke_on_refresh in (True, False):
        r = _runner(tmp_path, monkeypatch)
        r.tokens = Tokens(revoke_on_refresh)
        calls: list[str] = []

        async def api(method, path, **kw):
            calls.append(path)
            return httpx.Response(403 if not revoke_on_refresh else 401, json={"error": {"code": "device_scope"}})

        async def sleep(s):
            pass

        async def post_facts(pack):
            raise AssertionError("a refused heartbeat must not go on to facts")
        told: list[str] = []
        r._api, r._sleep, r._post_facts, r.on_revoked = api, sleep, post_facts, told.append
        r.gen, r.env, r.api_key = 4, {"HERMES_RUNNER_TOKEN": "secret"}, "k"
        await r._supervise(Pack(tmp_path, "v"))
        assert r.tokens.forced == 1 and r.gen is None
        if revoke_on_refresh:
            assert r.status.state == "revoked" and r.revoked and told == [r.revoked]
            assert "/v1/runner/release" not in calls and r.env == {} and r.api_key == ""
            assert calls.count("/v1/runner/heartbeat") == 1
        else:
            # The refresh worked (the device is paired): a fresh token refused too is not a revocation. The runtime
            # stops (no lease without heartbeats) and claims again later, but the node is never told to unpair.
            assert r.status.state == "error" and r.revoked is None and told == [] and r._refused
            assert calls.count("/v1/runner/heartbeat") == 2


async def test_heartbeat_401_then_fine_after_refresh_keeps_running(tmp_path: Path, monkeypatch) -> None:
    import httpx
    from hermes_node.runner import Pack
    r = _runner(tmp_path, monkeypatch)

    class Tokens:
        device_id = "dev1"

        async def access_token(self) -> str:
            return "t"

        async def refresh(self, force: bool = False) -> None:
            pass
    r.tokens = Tokens()
    answers = iter([401, 200, 200])

    async def api(method, path, **kw):
        return httpx.Response(next(answers), json={})
    beats = 0

    async def post_facts(pack):
        nonlocal beats
        beats += 1
        r.stop()

    async def sleep(s):
        pass
    monkeypatch.setattr("hermes_node.runner.HEARTBEAT_S", 0.0)
    r._api, r._sleep, r._post_facts = api, sleep, post_facts
    await r._supervise(Pack(tmp_path, "v"))
    assert beats == 1 and r.revoked is None and r.status.state != "revoked"


def test_facts_never_offer_a_windows_computer_as_a_helper_host(tmp_path: Path, monkeypatch) -> None:
    """A Windows PC runs no helper loops yet (HelperHost.available()), so its facts must not say helper_host: control's
    placement showed it as role "helper" while every helper named for it ran in the primary's loop (e2e 2026-11-19)."""
    from hermes_node import helper_host as hh
    r = _runner(tmp_path, monkeypatch)
    monkeypatch.setattr(r, "sandbox_kind", lambda: "appcontainer")
    r.sandbox_probe = "ok"
    monkeypatch.setattr(hh.sys, "platform", "win32")
    assert r.facts(None)["helper_host"] is False
    monkeypatch.setattr(hh.sys, "platform", "darwin")
    monkeypatch.setattr(r, "sandbox_kind", lambda: "seatbelt")
    assert r.facts(None)["helper_host"] is True


def test_facts_say_ready_once_a_pack_exists_after_no_runtime(tmp_path: Path, monkeypatch) -> None:
    """A pack published after a NoRuntime: facts must not keep saying runtime 'unsupported' while it runs."""
    from hermes_node.runner import Pack
    r = _runner(tmp_path, monkeypatch)
    r.no_runtime = True
    assert r.facts(None)["runtime"] == "unsupported"
    f = r.facts(Pack(tmp_path, "v"))
    assert f["runtime"] == "ready" and f["pack"] is True
    r.no_runtime = False
    assert r.facts(None)["runtime"] == "missing"


async def test_no_sandbox_posts_facts_before_any_pack_download_with_the_right_remedy(tmp_path: Path, monkeypatch) -> None:
    """#73/#76: the box check ran after the pack download and NoSandbox never posted facts (placement said no_facts), and the
    remedy always said "install bubblewrap", also when bwrap is installed but may not create namespaces."""
    import sys
    import httpx
    from hermes_node import runner as rmod
    from hermes_node.tools import confine
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(rmod, "_in_container", lambda: False)
    monkeypatch.setattr(confine, "landlock_ruleset", lambda p: None)
    monkeypatch.setattr(confine, "landlock_abi", lambda: 0)
    for which, remedy in (("/usr/bin/bwrap", "kernel.unprivileged_userns_clone"), (None, "install bubblewrap")):
        monkeypatch.setattr(confine.shutil, "which", lambda n, w=which: w)
        monkeypatch.setattr(rmod.shutil, "which", lambda n, w=which: w)
        monkeypatch.setattr(confine, "bwrap_works", lambda: (False, "bwrap: No permissions to create new namespace " + "x" * 300))
        r = _runner(tmp_path, monkeypatch)

        async def ensure():
            raise AssertionError("the pack must not be downloaded on a computer that cannot box it")
        r.packs.ensure = ensure
        facts = []

        async def api(method, path, **kw):
            facts.append((path, kw.get("json")))
            return httpx.Response(200, json={"role": "ineligible", "reason": "no_sandbox"})

        async def sleep(s):
            r.stop()
        r._api, r._sleep = api, sleep
        await r.run_forever()
        assert [p for p, _ in facts] == ["/v1/runner/facts"]
        f = facts[0][1]
        assert f["sandbox"] == "none" and f["sandbox_probe"] == "failed" and f["pack"] is False and f["helper_host"] is False
        assert r.status.state == "error" and r.status.detail.startswith("no sandbox: ") and remedy in r.status.detail
        assert len(r.status.detail) <= rmod.DETAIL_MAX


async def test_gateway_crash_loop_is_sent_in_the_facts(tmp_path: Path, monkeypatch) -> None:
    import pytest
    from hermes_node.runner import Pack
    monkeypatch.setattr("hermes_node.runner.HEARTBEAT_S", 1e12)
    r = _runner(tmp_path, monkeypatch)

    class Dead:
        returncode = 1

        def poll(self):
            return 1
    r.procs = {"gateway": Dead()}
    r._spawn = lambda name, pack: Dead()
    r._record_children = lambda pack: None
    posted = []

    async def post_facts(pack):
        posted.append(r.facts(pack))

    async def sleep(s):
        pass
    r._post_facts, r._sleep = post_facts, sleep
    with pytest.raises(RuntimeError, match="keeps exiting"):
        await r._supervise(Pack(tmp_path, "v"))
    loop = posted[-1]["gateway_crash_loop"]
    assert loop["count"] == 6 and loop["since"].endswith("Z")


async def test_offline_after_an_outage_reconnects_the_edge_instead_of_releasing(tmp_path: Path, monkeypatch) -> None:
    """#72: after a >45 s outage the first heartbeat worked but placement said ineligible/offline (the edge socket was still in
    backoff) and the primary released. Now: reconnect the edge, ask again, keep running when it says primary."""
    import httpx
    from hermes_node.runner import Pack
    monkeypatch.setattr("hermes_node.runner.HEARTBEAT_S", 0.0)
    r = _runner(tmp_path, monkeypatch)
    calls: list[str] = []
    answers = iter([{"role": "ineligible", "reason": "offline"}, {"role": "primary"}])

    async def api(method, path, **kw):
        calls.append(path)
        if path == "/v1/runner/facts":
            d = next(answers)
            if d["role"] == "primary":
                r.stop()
            return httpx.Response(200, json=d)
        return httpx.Response(200, json={})
    reconnects: list[float] = []

    async def edge(timeout):
        reconnects.append(timeout)
        return True

    async def sleep(s):
        pass
    r._api, r._sleep, r.edge_reconnect = api, sleep, edge
    r.gen = 3
    r._shutdown_children = lambda **kw: _released(kw)   # type: ignore[assignment]
    released: list[dict] = []

    async def _released(kw):
        released.append(kw)
    await r._supervise(Pack(tmp_path, "v"))
    assert reconnects == [30.0] and calls.count("/v1/runner/facts") == 2
    assert all(k.get("why") != "ineligible" for k in released) and r.role == "primary"


async def test_crash_loop_since_is_the_burst_not_an_old_exit(tmp_path: Path, monkeypatch) -> None:
    """One exit days ago plus a burst now: `since` must be the burst (control's cooldown counts from it; an old `since`
    reads as a loop already over and the computer would stay primary)."""
    import pytest
    from hermes_node import runner as rmod
    from hermes_node.runner import Pack
    monkeypatch.setattr("hermes_node.runner.HEARTBEAT_S", 1e12)
    r = _runner(tmp_path, monkeypatch)
    clock = [1_000_000.0]
    monkeypatch.setattr(rmod.time, "time", lambda: clock[0])

    class Dead:
        returncode = 1

        def poll(self):
            return 1
    r.procs = {"gateway": Dead()}
    r._spawn = lambda name, pack: Dead()
    r._record_children = lambda pack: None
    posted = []

    async def post_facts(pack):
        posted.append(r.facts(pack))
    ticks = iter([0.0, 3 * 86400.0] + [1.0] * 20)    # the first exit, then three days later a burst a second apart

    async def sleep(s):
        clock[0] += next(ticks)
    r._post_facts, r._sleep = post_facts, sleep
    with pytest.raises(RuntimeError, match="keeps exiting"):
        await r._supervise(Pack(tmp_path, "v"))
    loop = posted[-1]["gateway_crash_loop"]
    assert loop["count"] == 6
    assert loop["since"] == rmod._iso(clock[0] - 5.0)


async def test_edge_reconnect_wait_ends_when_the_runner_stops(tmp_path: Path, monkeypatch) -> None:
    import asyncio
    import time as _t
    r = _runner(tmp_path, monkeypatch)

    async def slow(timeout):
        await asyncio.sleep(timeout)
        return False
    r.edge_reconnect = slow
    asyncio.get_running_loop().call_later(0.1, r.stop)
    t0 = _t.monotonic()
    await r._await_edge()
    assert _t.monotonic() - t0 < 5


# ---- the owner's own stop is told to the agent before it is signalled (hermes_cloud/stop_reason.py) -------------------
def _app_marker(r, reason: str, at: float | None = None) -> None:
    import json
    (r.cfg.home / "stop-reason.json").write_text(json.dumps({"reason": reason, "at": time.time() if at is None else at}))


def test_the_apps_reason_is_copied_next_to_the_agents_state(tmp_path: Path, monkeypatch) -> None:
    import json
    r = _runner(tmp_path, monkeypatch)
    _app_marker(r, "signed_out")
    assert r._note_stop_reason("quit") == "signed_out"
    data = json.loads((r.home / "vixi-stop-reason.json").read_text())
    assert data["reason"] == "signed_out" and abs(data["at"] - time.time()) < 5


def test_a_revoked_device_is_a_sign_out_and_an_unknown_stop_is_not_named(tmp_path: Path, monkeypatch) -> None:
    r = _runner(tmp_path, monkeypatch)
    assert r._note_stop_reason("revoked") == "signed_out"
    (r.home / "vixi-stop-reason.json").unlink()
    for why in ("error", "ineligible", "superseded", "refused", "quit"):
        assert r._note_stop_reason(why) is None
    assert not (r.home / "vixi-stop-reason.json").exists()


def test_a_stale_or_unknown_app_reason_is_ignored(tmp_path: Path, monkeypatch) -> None:
    r = _runner(tmp_path, monkeypatch)
    _app_marker(r, "app_quit", at=time.time() - 3600)
    assert r._note_stop_reason("quit") is None
    _app_marker(r, "crashed")
    assert r._note_stop_reason("quit") is None


async def test_shutdown_tells_the_agent_why_only_while_a_turn_runs(tmp_path: Path, monkeypatch) -> None:
    r = _runner(tmp_path, monkeypatch)
    r.home.mkdir(parents=True, exist_ok=True)

    class Dead:
        pid = 1

        def poll(self):
            return 0
    for busy, written in ((False, False), (True, True)):
        _app_marker(r, "app_restarted")
        r.procs = {"gateway": Dead()}   # type: ignore[dict-item]
        r._busy = lambda timeout=5.0, b=busy: b   # type: ignore[assignment]
        await r._shutdown_children(release=False, why="quit")
        assert (r.home / "vixi-stop-reason.json").exists() is written
        (r.home / "vixi-stop-reason.json").unlink(missing_ok=True)


async def test_claim_polls_runner_preparing_quickly_without_the_loop_backoff(tmp_path: Path, monkeypatch) -> None:
    """cs-wake: claim 409 runner_preparing (hint 5 s) used to leave the claim, wait the hint, then the loop's 10 s backoff
    (a 6-10 s idle gap after the cloud was already asleep). Now the claim is asked again every PREPARING_RETRY_S."""
    import asyncio
    import httpx
    from types import SimpleNamespace
    from hermes_node import runner as rmod
    from hermes_node.runner import Pack
    r = _runner(tmp_path, monkeypatch)
    clock = [1000.0]
    monkeypatch.setattr(rmod, "time", SimpleNamespace(monotonic=lambda: clock[0], time=time.time, sleep=time.sleep))
    calls: list[float] = []

    async def api(method, path, **kw):
        calls.append(clock[0])
        if len(calls) < 4:
            return httpx.Response(409, json={"error": {"code": "runner_preparing", "details": {"retryAfterSec": 5}}})
        return httpx.Response(500, json={"error": {"code": "stop"}})

    async def sleep(s):
        clock[0] += s
    r._api, r._sleep, r._post_facts = api, sleep, lambda pack: asyncio.sleep(0)
    r._box = lambda argv, pack: SimpleNamespace(cleanup=lambda: None)
    assert await r._claim_and_run(Pack(tmp_path, "v")) is False
    assert len(calls) == 4 and calls[-1] - calls[0] <= 3 * rmod.PREPARING_RETRY_S + 0.01


async def test_import_state_fetches_layers_in_parallel(tmp_path: Path, monkeypatch) -> None:
    import asyncio
    import hashlib
    import json
    import httpx
    from types import SimpleNamespace
    from hermes_node.runner import Pack
    r = _runner(tmp_path, monkeypatch)
    manifest = json.dumps({"files": {}, "chunks": {f"c{i}": f"layer{i}" for i in range(12)}}).encode()
    live = [0]
    peak = [0]

    async def api(method, path, **kw):
        if path.endswith("/checkpoint"):
            return httpx.Response(200, content=manifest, request=httpx.Request("GET", "http://x"))
        live[0] += 1
        peak[0] = max(peak[0], live[0])
        await asyncio.sleep(0.05)
        live[0] -= 1
        return httpx.Response(200, content=b"x", request=httpx.Request("GET", "http://x"))
    r._api = api
    monkeypatch.setattr("hermes_node.runner.subprocess.run", lambda *a, **k: SimpleNamespace(returncode=0, stdout="{}", stderr=""))
    r._base_env = lambda pack: {}
    t0 = time.perf_counter()
    await r._import_state(SimpleNamespace(sidecar_python=Path("py")), {"sha256": hashlib.sha256(manifest).hexdigest()})  # type: ignore[arg-type]
    took = time.perf_counter() - t0
    assert peak[0] > 1 and took < 12 * 0.05 * 0.6   # 12 sequential fetches would take 0.6 s


def test_spawn_closes_log_file_descriptor_in_parent(tmp_path: Path, monkeypatch) -> None:
    """PY-09: runner._spawn closes its parent log file handle right after Popen() returns."""
    import sys
    if sys.platform == "win32":
        pytest.skip("POSIX spawn path")
    from types import SimpleNamespace
    from hermes_node import runner as R

    captured = {}

    class FakePopen:
        def __init__(self, argv, **kw):
            captured["stdout"] = kw["stdout"]
            assert not kw["stdout"].closed
            self.pid = 12345

    monkeypatch.setattr(R.subprocess, "Popen", FakePopen)

    inst = R.DeviceRunner.__new__(R.DeviceRunner)
    inst.home = tmp_path / "home"
    inst.home.mkdir()
    inst.run_dir = tmp_path / "run"
    inst.run_dir.mkdir()
    inst.env = {"HERMES_INSTANCE_TOKEN": "tok"}
    inst.api_key = "key"
    inst.hands_link = None
    inst._base_env = lambda _pack: {"PATH": "/usr/bin"}

    pack = SimpleNamespace(sidecar_python=Path("/usr/bin/python3"), agent_python=Path("/usr/bin/python3"), agent_root=tmp_path)
    proc = inst._spawn("sidecar", pack)
    assert proc.pid == 12345
    assert captured["stdout"].closed, "Parent log file handle leaked open after Popen!"


def test_wake_holds_local_calls_until_the_lease_is_checked(tmp_path):
    """H1: after a wake the runner's gate holds this computer's tool calls; 200 lets them run, 409 refuses them."""
    import asyncio as _a
    from hermes_node.runner import DeviceRunner

    async def go():
        r = DeviceRunner.__new__(DeviceRunner)
        r._fence_open, r._fence_ok, r._beat_now, r._wake = _a.Event(), True, False, _a.Event()
        r._fence_open.set()
        r.gen, r.procs = 3, {"gateway": object()}
        assert await r.local_gate() is True
        r.on_wake()
        assert r._beat_now and not r._fence_open.is_set()
        waiting = _a.ensure_future(r.local_gate(timeout=5))
        await _a.sleep(0.05)
        assert not waiting.done()
        r._fence(True)
        assert await waiting is True
        r.on_wake()
        waiting = _a.ensure_future(r.local_gate(timeout=5))
        r._fence(False)
        assert await waiting is False
        r.on_wake()
        assert await r.local_gate(timeout=0.05) is False      # no verdict in time: refused, never run unchecked
    asyncio_run = _a.run
    asyncio_run(go())


def test_busy_unknown_counts_as_busy(monkeypatch):
    """H4: a health check that fails (gateway slow, port gone) is busy, never 'idle' (no hand-over mid-turn)."""
    import httpx as _h
    from hermes_node.runner import DeviceRunner
    r = DeviceRunner.__new__(DeviceRunner)
    r.env, r.api_key = {"API_SERVER_PORT": "1"}, "k"

    def boom(*a, **k):
        raise _h.ConnectError("refused")
    monkeypatch.setattr(_h, "get", boom)
    assert r._busy(timeout=0.1) is True


def test_facts_report_real_thermal_and_perf_cores_or_unknown():
    from hermes_node import runner as R
    assert R.thermal_state() in ("nominal", "fair", "serious", "critical", "unknown")
    import os as _os
    n = _os.cpu_count() or 1
    assert 1 <= R.perf_cores(n) <= n


def test_apple_perf_cores_counts_every_non_efficiency_level():
    """M5 Pro/Max: levels "Super" (6) + "Performance" (12), no efficiency cores -> 18; M1-M4: P + E -> P only."""
    from types import SimpleNamespace as NS
    from hermes_node import runner as R

    def fake(values):
        return lambda name: NS(returncode=0 if name in values else 1, stdout=str(values.get(name, "")))
    m5 = {"hw.nperflevels": 2, "hw.perflevel0.physicalcpu": 6, "hw.perflevel0.name": "Super",
          "hw.perflevel1.physicalcpu": 12, "hw.perflevel1.name": "Performance"}
    m4 = {"hw.nperflevels": 2, "hw.perflevel0.physicalcpu": 10, "hw.perflevel0.name": "Performance",
          "hw.perflevel1.physicalcpu": 4, "hw.perflevel1.name": "Efficiency"}
    old_os = {"hw.nperflevels": 2, "hw.perflevel0.physicalcpu": 8, "hw.perflevel1.physicalcpu": 4}
    assert R._apple_perf_cores(fake(m5)) == 18
    assert R._apple_perf_cores(fake(m4)) == 10
    assert R._apple_perf_cores(fake(old_os)) == 8
    assert R._apple_perf_cores(fake({})) is None
