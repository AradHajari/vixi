"""Sidecar actions of durable coding runs (agent_hands.coder_durable): start goes through device_call (device choice and
refusals), every later call goes straight to the run's device with a short deadline, and an old node falls back."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from hermes_cloud.agent import Agent


def fake_agent(caps=("coder.durable",)):
    calls = []
    node = SimpleNamespace(device_id="dev1", label="Mac", has_cap=lambda c: c in caps)

    async def agent_refusal(s, a, **k):
        return None

    async def pick_device(sid, ref, cap):
        return node

    async def device_call(**kw):
        calls.append(("device_call", kw))
        return {"ok": True, "result": {"run_id": "nr1"}}

    async def invoke(dev, tool, args, **kw):
        calls.append(("invoke", dev, tool, dict(args), kw))
        return {"ok": True, "result": {"events": [], "cursor": 0, "state": "running"}}
    a = SimpleNamespace(agent_refusal=agent_refusal, pick_device=pick_device, device_call=device_call,
                        hands=SimpleNamespace(invoke=invoke))
    a.coder_durable = lambda action, d: Agent.coder_durable(a, action, d)
    return a, calls


@pytest.mark.asyncio
async def test_start_then_poll():
    a, calls = fake_agent()
    st, res = await a.coder_durable("coder-start", {"session_id": "c1", "args": {"agent": "claude_code", "prompt": "x", "cwd": "/s"}})
    assert st == 200 and res["ok"] and res["node_id"] == "dev1" and calls[0][1]["tool"] == "coder.start"
    st, res = await a.coder_durable("coder-events", {"node_id": "dev1", "args": {"run_id": "nr1", "after": 3, "wait_s": 99}})
    _, dev, tool, args, kw = calls[1]
    assert (dev, tool, args["wait_s"]) == ("dev1", "coder.events", 25.0) and kw["timeout_s"] == 55.0


@pytest.mark.asyncio
async def test_old_node_says_no_durable():
    a, calls = fake_agent(caps=())
    st, res = await a.coder_durable("coder-start", {"args": {"agent": "codex", "prompt": "x"}})
    assert res["error"]["code"] == "no_durable" and not calls
