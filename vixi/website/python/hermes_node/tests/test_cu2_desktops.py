"""Vixi's own desktops (docs/COMPUTER-USE-V2.md §2.5): the governor, open/up, garbage collection, crash recovery, and agents working on a
desktop through the Computer tool. Lume and the guest's driver are fakes; the live run is evals/cu_eval.py."""

from __future__ import annotations

import asyncio

import pytest

from hermes_node.tools import ToolError
from pathlib import Path

from hermes_node.tools.computer import desk_mac as dm
from hermes_node.tools.computer import desktops as dk
from hermes_node.tools.computer.desktops import DesktopManager, Machine, admission, capacity
from test_computer import FakeDriver, make, run

GB = 1 << 30
BE = dm.LumeBackend(Path("."))


class FakeLume:
    available = True

    def __init__(self, vms=None):
        self.vms = {n: dict(v) for n, v in (vms or {dm.TEMPLATE: {"status": "stopped"}}).items()}
        self.log: list[str] = []
        self.ip = 10

    async def ls(self):
        return [{"name": n, **v} for n, v in self.vms.items()]

    async def get(self, name):
        v = self.vms.get(name)
        return {"name": name, **v} if v else None

    async def clone(self, src, dst):
        assert src in self.vms
        self.vms[dst] = {"status": "stopped"}
        self.log.append(f"clone {dst}")

    async def run(self, name, shares, log_file):
        self.ip += 1
        self.vms[name].update(status="running", ipAddress=f"192.168.64.{self.ip}")
        self.log.append(f"run {name} {shares}")

    async def stop(self, name, force=False):
        if name in self.vms:
            self.vms[name].update(status="stopped", ipAddress=None)
        self.log.append(f"stop {name}")

    async def delete(self, name):
        assert name.startswith(dk.CLONE_PREFIX)
        self.vms.pop(name, None)
        self.log.append(f"delete {name}")


class FakeRemote(FakeDriver):
    def __init__(self, ip, key, name):
        super().__init__()
        self.ip, self.name = ip, name
        self.up = False

    lume = None                                                            # the FakeLume this guest runs in (set by the fixtures)
    shutdowns: list = []

    async def sh(self, command, stdin=None, timeout=30.0):
        if command.startswith("ps "):
            return 0, "12"                                                 # an idle guest: total CPU 12 %
        if "shutdown -h now" in command:
            FakeRemote.shutdowns.append(self.name)
            if FakeRemote.lume is not None and self.name in FakeRemote.lume.vms:
                FakeRemote.lume.vms[self.name].update(status="stopped", ipAddress=None)   # shut down from inside
        return 0, "ok"

    def running(self):
        return self.up

    async def start(self, manifest_path):
        self.up = True
        self.manifest = manifest_path.read_text()

    async def stop(self):
        self.up = False

    async def close_link(self, name):
        pass


def lume_mgr(tmp_path, lume, **kw):
    m = DesktopManager(tmp_path, backend=dm.LumeBackend(tmp_path, lume=lume), **kw)
    m.lume = lume
    return m


def machine(ram=32, avail=12, disk=100, pressure=1, battery=None, hot=False):
    return Machine(ram=lambda: ram * GB, available=lambda: avail * GB, pressure=lambda: pressure, disk=lambda _p: disk * GB,
                   power=lambda: {"on_battery": battery is not None, "percent": battery, "thermal_limited": hot})


@pytest.fixture
def mgr(tmp_path, monkeypatch):
    monkeypatch.setattr(dm, "RemoteDriver", FakeRemote)
    FakeRemote.lume, FakeRemote.shutdowns = FakeLume(), []
    m = lume_mgr(tmp_path, FakeRemote.lume, machine=machine(), clock=lambda: now[0])
    m.dir.mkdir(parents=True)
    m.be.key.write_text("k")
    return m


now = [1000.0]


@pytest.mark.parametrize("ram,cap", [(8, 0), (12, 1), (16, 2), (24, 2), (64, 2)])
def test_running_vms_follow_the_macs_memory_and_apples_limit(ram, cap):
    assert capacity(dm.LumeBackend(Path(".")), ram * GB) == cap


@pytest.mark.parametrize("kw,running,word", [
    (dict(ram=8), 0, "memory"), (dict(), 2, "already running"), (dict(avail=4), 0, "free"), (dict(disk=10), 0, "disk"),
    (dict(battery=20), 0, "battery"), (dict(hot=True), 0, "hot"), (dict(pressure=4), 0, "short of memory"),
    (dict(pressure=2), 0, "short of memory")])
def test_admission_says_why_not(kw, running, word):
    assert word in (admission(machine(**kw), BE, running, "/") or "")


def test_admission_lets_a_healthy_mac_start_one(tmp_path):
    assert admission(machine(), BE, 0, str(tmp_path)) is None and admission(machine(battery=80), BE, 1, "/") is None


def test_open_makes_main_from_the_template_and_shares_apps_read_only(mgr, tmp_path):
    folder = tmp_path / "Projects"
    folder.mkdir()
    mgr.folders = lambda: [str(folder)]
    rec = run(mgr.open())
    assert rec.id == "vm-main" and rec.state == "running" and mgr.driver("vm-main") is not None
    assert mgr.lume.log[0] == f"clone {dk.MAIN}" and "/Applications:ro" in mgr.lume.log[1] and str(folder) in mgr.lume.log[1]
    again = run(mgr.open())
    assert again is rec and sum(1 for x in mgr.lume.log if x.startswith("run")) == 1


def test_parallel_opens_share_one_boot(mgr):
    async def go():
        return await asyncio.gather(mgr.open(), mgr.open(), mgr.open())
    recs = run(go())
    assert len({id(r) for r in recs}) == 1 and sum(1 for x in mgr.lume.log if x.startswith("run")) == 1


def test_fresh_desktops_are_clones_and_the_governor_caps_them(mgr):
    mgr.machine = machine(ram=16)              # two at most
    a = run(mgr.open())
    b = run(mgr.open(fresh=True))
    assert b.kind == "clone" and b.name.startswith(dk.CLONE_PREFIX)
    with pytest.raises(ToolError) as e:
        run(mgr.open(fresh=True))
    assert e.value.code == "no_room_for_desktop" and len([r for r in mgr.recs.values() if r.state == "running"]) == 2
    assert not any(n.startswith(dk.CLONE_PREFIX) and n != b.name for n in mgr.lume.vms)        # the refused clone was never made
    out = run(mgr.close(b.id))
    assert out["deleted"] and b.name not in mgr.lume.vms and a.state == "running"


def test_not_set_up_is_said_plainly(tmp_path):
    m = lume_mgr(tmp_path, FakeLume())
    with pytest.raises(ToolError) as e:
        run(m.open())
    assert e.value.code == "desktops_unavailable"


def test_idle_desktops_stop_and_idle_clones_are_deleted(mgr):
    main = run(mgr.open())
    c = run(mgr.open(fresh=True))
    now[0] += dk.STOP_IDLE_S + 1
    did = run(mgr.sweep())
    assert {"idle:vm-main", f"idle:{c.id}"} <= set(did) and main.state == "stopped" and c.id in mgr.recs
    now[0] += dk.CLONE_IDLE_S
    did = run(mgr.sweep())
    assert f"gc:{c.id}" in did and c.id not in mgr.recs and c.name not in mgr.lume.vms and dk.MAIN in mgr.lume.vms


def test_a_busy_desktop_is_never_stopped_under_an_agent(mgr):
    run(mgr.open())
    mgr.busy = lambda desk_id: True
    now[0] += dk.STOP_IDLE_S + 1
    assert run(mgr.sweep()) == []


def test_memory_pressure_stops_the_least_recently_used_desktop(mgr):
    a = run(mgr.open())
    now[0] += 5
    b = run(mgr.open(fresh=True))
    mgr.machine = machine(pressure=4)
    did = run(mgr.sweep())
    assert did[0] == "pressure:vm-main" and a.state == "stopped" and b.state == "running"


def test_low_disk_deletes_clones(mgr):
    run(mgr.open())
    b = run(mgr.open(fresh=True))
    mgr.machine = machine(disk=5)
    assert f"disk:{b.id}" in run(mgr.sweep()) and b.name not in mgr.lume.vms


def test_leftovers_from_a_crash_are_stopped_and_clones_deleted(tmp_path, monkeypatch):
    monkeypatch.setattr(dm, "RemoteDriver", FakeRemote)
    lume = FakeLume({dm.TEMPLATE: {"status": "stopped"}, dk.MAIN: {"status": "running"}, "vixi-c-dead": {"status": "running"},
                     "someone-else": {"status": "running"}})
    FakeRemote.lume = lume
    m = lume_mgr(tmp_path, lume, machine=machine())
    m.dir.mkdir(parents=True)
    m.be.key.write_text("k")
    run(m.reap())
    assert lume.vms[dk.MAIN]["status"] == "stopped" and "vixi-c-dead" not in lume.vms and lume.vms["someone-else"]["status"] == "running"
    assert lume.vms[dm.TEMPLATE]["status"] == "stopped" and list(m.recs) == ["vm-main"]


def test_shutdown_leaves_nothing_running(mgr):
    run(mgr.open())
    c = run(mgr.open(fresh=True))
    run(mgr.shutdown())
    assert all(v["status"] == "stopped" for v in mgr.lume.vms.values()) and c.name not in mgr.lume.vms


def test_the_template_and_main_are_never_deleted(mgr):
    with pytest.raises(ToolError):
        run(mgr.lume.delete(dk.MAIN)) if False else run(dm.Lume(binary="/bin/true").delete(dk.MAIN))


# ------------------------------------------------------------------ agents on a desktop, through Computer
def _computer(tmp_path, mgr):
    c, d, _ = make(tmp_path)
    c.desktops = mgr
    mgr.on_stop = c._desk_stopped
    mgr.busy = lambda desk_id: any(x.lock.locked() for x in c._ctxs.values() if x.desk.id == desk_id)
    c.set_approval(False)
    return c, d


def test_an_agent_opens_a_desktop_and_works_there_without_touching_the_host(tmp_path, mgr):
    c, host = _computer(tmp_path, mgr)
    out = run(c.invoke("open_desktop", {"agent": "chat-a"}))["result"]
    assert out["desktop"] == "vm-main"
    run(c.invoke("list_apps", {"agent": "chat-a", "desktop": "vm-main"}))
    vm = mgr.driver("vm-main")
    assert [t for t, _ in vm.calls][:2] == ["start_session", "set_agent_cursor_motion"] and "list_apps" in [t for t, _ in vm.calls]
    assert "com.apple.calculator" in vm.manifest                 # the same allowed apps as the host
    assert host.calls == []                                      # nothing went to the user's Mac


def test_the_host_and_a_desktop_work_at_the_same_time(tmp_path, mgr):
    c, host = _computer(tmp_path, mgr)
    run(c.invoke("open_desktop", {}))

    async def go():
        await asyncio.gather(c.invoke("list_apps", {"agent": "a"}), c.invoke("list_apps", {"agent": "b", "desktop": "vm-main"}))
    run(go())
    assert "list_apps" in [t for t, _ in host.calls] and "list_apps" in [t for t, _ in mgr.driver("vm-main").calls]
    assert {(a["desktop"], a["agent"]) for a in c.agents()} >= {("host", "a"), ("vm-main", "b")}


def test_a_stopped_desktop_comes_back_on_the_next_call(tmp_path, mgr):
    c, _ = _computer(tmp_path, mgr)
    run(c.invoke("open_desktop", {}))
    run(c.invoke("list_apps", {"agent": "a", "desktop": "vm-main"}))
    now[0] += dk.STOP_IDLE_S + 1
    run(mgr.sweep())
    assert ("vm-main", "a") not in c._ctxs and mgr.driver("vm-main") is None
    run(c.invoke("list_apps", {"agent": "a", "desktop": "vm-main"}))
    assert mgr.recs["vm-main"].state == "running" and mgr.driver("vm-main").up


def test_closing_a_desktop_drops_its_agents(tmp_path, mgr):
    c, _ = _computer(tmp_path, mgr)
    out = run(c.invoke("open_desktop", {"fresh": True}))["result"]
    run(c.invoke("list_apps", {"agent": "a", "desktop": out["desktop"]}))
    run(c.invoke("close_desktop", {"desktop": out["desktop"]}))
    assert not any(x.desk.id == out["desktop"] for x in c._ctxs.values())
    with pytest.raises(ToolError) as e:
        run(c.invoke("list_apps", {"agent": "a", "desktop": out["desktop"]}))
    assert e.value.code == "unknown_desktop"


def test_the_desktop_list_names_the_host_and_why_not_more(tmp_path, mgr):
    c, _ = _computer(tmp_path, mgr)
    mgr.machine = machine(ram=12)
    run(c.invoke("open_desktop", {}))
    out = run(c.invoke("desktops", {}))["result"]
    assert [d["id"] for d in out["desktops"]] == ["host", "vm-main"] and out["can_open_more"] is False and "already running" in out["why_not"]


def test_stop_also_stops_desktop_work(tmp_path, mgr):
    c, _ = _computer(tmp_path, mgr)
    run(c.invoke("open_desktop", {}))
    run(c.emergency_stop())
    with pytest.raises(ToolError) as e:
        run(c.invoke("list_apps", {"desktop": "vm-main"}))
    assert e.value.code == "stopped"
    with pytest.raises(ToolError):
        run(c.invoke("open_desktop", {}))


def test_critical_pressure_stops_a_desktop_even_mid_task(mgr):
    run(mgr.open())
    mgr.busy = lambda desk_id: True
    mgr.machine = machine(pressure=4)
    assert run(mgr.sweep()) == ["pressure:vm-main"] and mgr.recs["vm-main"].state == "stopped"


def test_a_lasting_warning_stops_an_idle_desktop(mgr):
    run(mgr.open())
    mgr.machine = machine(pressure=2)
    assert run(mgr.sweep()) == []                      # one warning: wait
    assert run(mgr.sweep()) == ["pressure:vm-main"]    # still warning on the next sweep: stop it


def test_a_kept_desktop_is_shut_down_from_inside_and_a_clone_is_not(mgr):
    main = run(mgr.open())
    run(mgr.close(main.id) if hasattr(main, "id") else mgr.close("vm-main"))
    assert FakeRemote.shutdowns == ["vixi-main"]                   # apps quit normally: no "restore pages?" next time
    c = run(mgr.open(fresh=True))
    cid = c.id if hasattr(c, "id") else c["desktop"]
    run(mgr.close(cid))
    assert FakeRemote.shutdowns == ["vixi-main"]                   # a clone is deleted anyway: no waiting for it
