"""Work tools follow the org context while the gateway runs: reconciler, watcher, daemon revision and ready probe."""
from __future__ import annotations

import asyncio

import pytest

from hermes_cloud.hermes_plugin import org, prompt, work, work_watch
from test_agent import short_dir, stack  # noqa: F401  (fixtures)
from test_work import AGENT_CTX, PERSON_CTX, Ctx, call, install_work


@pytest.fixture(autouse=True)
def _clean():
    # a watcher another test file started (hermes_plugin.register starts one) long-polls whichever daemon the env names
    # and would ack THIS test's revisions: stop it first
    work_watch.stop(join=30)
    org.reset()
    yield
    # a watcher thread that outlives its test would ack the NEXT test's daemon (a loaded machine can take > 5 s)
    work_watch.stop(join=30)
    assert work_watch._thread is None or not work_watch._thread.is_alive()
    org.reset()


async def test_tools_follow_the_context_in_both_directions(stack):
    agent, _, control, _ = stack
    install_work(control, ctx=None)
    c = Ctx()
    assert await call(work.register, c, {}) is False
    assert not c.tools
    assert await call(work.sync, PERSON_CTX) is True
    assert "report_to_owner" in c.tools and "company_answer" in c.tools and "send_email" not in c.tools
    n_person = len(c.tools)
    await call(work.sync, AGENT_CTX)
    assert "send_email" in c.tools and len(c.tools) > n_person
    await call(work.sync, PERSON_CTX)
    assert "send_email" not in c.tools
    assert await call(work.sync, {"org": None}) is False
    assert not c.tools and not work.registered()


async def test_a_failed_first_read_heals_through_the_watcher(stack, monkeypatch):
    agent, _, control, _ = stack
    install_work(control, ctx=None)
    control.work["down"] = True
    c = Ctx()
    await call(work.register, c, org.context() or {})
    assert not c.tools
    monkeypatch.setattr(work_watch, "WAIT_S", 1)
    work_watch.start()
    await asyncio.sleep(0.3)
    assert not c.tools
    control.work["down"] = False
    control.work["context"] = PERSON_CTX
    for _ in range(300):   # the watcher retries every WAIT_S; a loaded machine (xdist) slows the in-process sidecar
        if "report_to_owner" in c.tools:
            break
        await asyncio.sleep(0.1)
    assert "report_to_owner" in c.tools


async def test_daemon_revision_wait_and_ready(stack):
    agent, _, control, _ = stack
    install_work(control, ctx=None)
    w = agent.work
    s, ctx = await w.context(fresh=True)
    assert (s, ctx) == (200, {"org": None}) and w.rev == 1
    await w.context(fresh=True)
    assert w.rev == 1  # same org and kind: no churn
    # a 404 is cached 5 s, not 60
    calls = control.work["context_calls"]
    await w.context()
    assert control.work["context_calls"] == calls
    # wait returns on timeout with the same rev, and as soon as the context changes
    out = await w.wait(1, 1)
    assert out["rev"] == 1
    waiter = asyncio.create_task(w.wait(1, 10))
    await asyncio.sleep(0.1)
    control.work["context"] = PERSON_CTX
    await w.context(fresh=True)
    got = await asyncio.wait_for(waiter, 3)
    assert got["rev"] == 2 and got["context"]["org"]["id"] == "org_1"
    # ready is false until the plugin acknowledges the revision
    r = await w.ready(0.2)
    assert r["inOrg"] is True and r["applied"] is False and r["kind"] == "person"
    assert (await w.handle("POST", "/work/applied", {"rev": 2}))[0] == 200
    assert (await w.ready(0.2))["applied"] is True
    control.work["context"] = AGENT_CTX
    await w.context(fresh=True)
    assert w.rev == 3  # person -> agent changes the tool set


async def test_work_section_is_always_registered_and_renders_after_a_flip(stack):
    from hermes_cloud import hermes_plugin
    agent, _, control, _ = stack
    install_work(control, ctx=None)
    c = Ctx()
    await call(hermes_plugin.register, c)
    content, _ = c.sections[prompt.WORK_SECTION_ID]
    assert await call(content, None) == ""
    control.work["context"] = AGENT_CTX
    org.seed(AGENT_CTX)
    assert "Scout" in await call(content, None)
