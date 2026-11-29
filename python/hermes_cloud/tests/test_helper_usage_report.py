"""Helper sessions are reported to control once (Settings → Usage counts their calls as helpers)."""
from __future__ import annotations

import asyncio

from hermes_cloud.hermes_plugin import swarm_events
from hermes_cloud.swarm import store as st
from hermes_cloud.swarm.usage_report import HelperUsageReporter


def test_reports_helper_sessions_once_and_retries_on_failure(tmp_path):
    s = st.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    run = s.ensure_run("chat1")["id"]
    s.record_child_start("chat1", "sa_1", child_session_id="k1", goal="Build on the Mac")
    s.record_child_start("chat1", "sa_2", child_session_id="k2", goal="Test it")
    calls: list[dict] = []
    status = {"v": 503}

    async def proxy(method, path, body, timeout=0):
        calls.append({"method": method, "path": path, "body": body})
        return status["v"], {}

    r = HelperUsageReporter(s, proxy, tmp_path / "state.json")
    assert asyncio.run(r.tick()) == 0                     # control down: nothing marked sent
    status["v"] = 200
    assert asyncio.run(r.tick()) == 2
    assert calls[-1]["path"] == "/internal/instance/usage/sessions"
    assert calls[-1]["body"]["sessions"][0] == {"id": "k1", "kind": "helper", "parentId": "chat1", "runId": run, "label": "Build on the Mac"}
    n = len(calls)
    assert asyncio.run(r.tick()) == 0 and len(calls) == n   # already sent: no call
    again = HelperUsageReporter(s, proxy, tmp_path / "state.json")   # after a restart the state file remembers
    assert asyncio.run(again.tick()) == 0
