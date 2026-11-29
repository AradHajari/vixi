"""Fair cloud helper slots: the gateway waits (queued, honest step) instead of failing; the sidecar lease client renews,
releases, and degrades to 'granted' on an old or unreachable control (docs/handoffs/multi-device.md §3)."""
from __future__ import annotations

import asyncio
import time
import types

import pytest

from hermes_cloud.helper_leases import HelperLeases
from hermes_cloud.hermes_plugin import delegation_ext as dx


def _member():
    run = dx.Run(root_session="chat")
    return dx.Member(member_id="sa-1", run=run, goal="g")


def test_waits_queued_until_granted(monkeypatch):
    answers = iter([{"granted": False, "position": 2, "reason": "global"}, {"granted": False, "position": 1, "reason": "global"},
                    {"granted": True}])
    calls, steps = [], []
    fake = types.SimpleNamespace(call=lambda m, p, b=None, timeout=0: (calls.append((p, b)), (200, next(answers)))[1])
    monkeypatch.setattr(dx, "SLOT_POLL_S", 0)
    monkeypatch.setitem(__import__("sys").modules, "hermes_cloud.hermes_plugin.client", fake)
    monkeypatch.setattr(dx, "_st", lambda name, *a, **kw: steps.append((name, kw.get("step"), kw.get("status"))))
    import hermes_cloud.hermes_plugin as pkg
    monkeypatch.setattr(pkg, "client", fake, raising=False)
    m, child = _member(), types.SimpleNamespace(is_interrupted=False)
    dx.wait_for_slot(m, child, "run_x")
    assert m.leased is True and len(calls) == 3
    assert steps[0][1].startswith("Waiting for a free slot (Vixi is busy right now, 2 ahead") and steps[0][2] == "queued"
    assert steps[-1] == ("member_progress", "Starting", "running")


def test_device_or_old_control_does_not_wait(monkeypatch):
    fake = types.SimpleNamespace(call=lambda *a, **k: (200, {"granted": True, "local": True}))
    import hermes_cloud.hermes_plugin as pkg
    monkeypatch.setattr(pkg, "client", fake, raising=False)
    monkeypatch.setitem(__import__("sys").modules, "hermes_cloud.hermes_plugin.client", fake)
    m = _member()
    dx.wait_for_slot(m, types.SimpleNamespace(is_interrupted=False), "r")
    assert m.leased is False


def test_lease_client(monkeypatch):
    monkeypatch.delenv("HERMES_RUNNER_GEN", raising=False)
    log = []

    async def proxy(method, path, body=None, timeout=15.0):
        log.append(path)
        if path.endswith("/lease"):
            return 200, {"granted": True, "ttl_s": 90}
        if path.endswith("/renew"):
            return 200, {"lost": []}
        return 200, {"ok": True}

    async def go():
        hl = HelperLeases(proxy)
        assert (await hl.lease("sa-1", "r"))["granted"] and "sa-1" in hl.held
        assert (await hl.lease("sa-1", "r"))["granted"] and log.count("/internal/instance/helpers/lease") == 1
        await hl.release("sa-1")
        assert not hl.held and log[-1].endswith("/release")

        async def old(method, path, body=None, timeout=15.0):
            return 404, {"error": {"code": "not_found"}}
        hl2 = HelperLeases(old)
        assert (await hl2.lease("sa-2", "r")) == {"granted": True, "local": True} and hl2.unsupported

        async def down(method, path, body=None, timeout=15.0):
            return 502, {"error": {"code": "instance_unavailable"}}
        assert (await HelperLeases(down).lease("sa-3", "r"))["granted"]
    asyncio.run(go())


def test_device_runner_never_asks(monkeypatch):
    monkeypatch.setenv("HERMES_RUNNER_GEN", "7")

    async def proxy(*a, **k):
        raise AssertionError("a computer primary must not take cloud slots")

    assert asyncio.run(HelperLeases(proxy).lease("sa", "r"))["local"]


def test_the_gateway_adapter_carries_the_queued_status(tmp_path, monkeypatch):
    """In the gateway the store is swarm_a2 (positional A2 shapes): its member_progress must accept status=, or the
    'waiting for a free slot' state never reaches the run card (found on staging 2026-11-17)."""
    from hermes_cloud.hermes_plugin import swarm_a2, swarm_store as ss
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    ss.set_default(ss.Store(ss.db_path()))
    rid = swarm_a2.record_child_start(None, "chat", "root", "sa-1", "sess", "goal", None, 1, None, None)
    swarm_a2.member_progress("sa-1", step="Waiting for a free slot (Vixi is busy right now, 1 ahead)", status="queued")
    m = [x for x in ss.default().members(rid) if x["id"] == "sa-1"][0]
    assert m["status"] == "queued" and "free slot" in m["step"]


def test_the_swarm_channel_runs_in_every_gateway():
    from hermes_cloud.hermes_plugin import warmup
    assert warmup.is_any_gateway_process({"HERMES_S6_SUPERVISED_CHILD": "1"}, ["hermes", "gateway", "run"])
    assert warmup.is_any_gateway_process({"HERMES_DESKTOP_RUNNER": "1"}, ["python", "-P", "x/hermes", "gateway", "run", "--replace"])
    assert not warmup.is_any_gateway_process({"HERMES_DESKTOP_RUNNER": "1"}, ["hermes", "chat"])
    assert not warmup.is_any_gateway_process({}, ["hermes", "gateway", "run"])
    assert not warmup.is_gateway_process({"HERMES_DESKTOP_RUNNER": "1"}, ["hermes", "gateway", "run"]), "cloud-only trims stay cloud-only"


def test_leases_of_helpers_that_stopped_running_are_returned_not_renewed(monkeypatch):
    """A gateway that died mid-swarm never sends child_ended's release; renewing those leases forever kept control's
    slots taken. A lease older than PRUNE_AFTER_S whose helper is no longer active in swarm.db is released."""
    from hermes_cloud import helper_leases
    monkeypatch.delenv("HERMES_RUNNER_GEN", raising=False)
    sent = []

    async def proxy(method, path, body):
        sent.append((path, body))
        return 200, {"granted": True}
    hl = HelperLeases(proxy, active=lambda ids: {i for i in ids if i == "sa-live"})

    async def go():
        for mid in ("sa-live", "sa-dead", "sa-new"):
            await hl.lease(mid, "r")
        old = time.time() - helper_leases.PRUNE_AFTER_S - 1
        hl.held["sa-live"] = hl.held["sa-dead"] = old            # sa-new: just granted, its row may not exist yet
        assert await hl.prune() == ["sa-dead"]
    asyncio.run(go())
    assert set(hl.held) == {"sa-live", "sa-new"}
    assert ("/internal/instance/helpers/release", {"member_id": "sa-dead"}) in sent
