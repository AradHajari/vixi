"""QA-014: the plan's daily AI allowance stops the WHOLE chat (turns + research teams) with plain words (usage_guard.py)."""
import importlib.util
import json
import sqlite3
import time
from pathlib import Path

from hermes_cloud import run_supervisor as rs, usage_guard as ug
from hermes_cloud.hands import HandsRouter

UNDER = {"plan": "free", "planName": "Free", "scope": "plan", "limitUsd": 0.5, "usedUsd": 0.1, "fraction": 0.2,
         "reached": False, "resetsAt": None, "upgradeTo": "plus", "policy": "Plan: Vixi AI Free.", "message": None}
MSG = "You've used today's AI allowance on the Free plan, so Vixi stopped this chat and its helpers. It resets in about 2 h."
OVER = {**UNDER, "usedUsd": 0.51, "fraction": 1, "reached": True, "resetsAt": "2026-11-09T14:00:00Z", "message": MSG}


class Control:
    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls = 0

    async def __call__(self):
        self.calls += 1
        a = self.answers[0] if len(self.answers) == 1 else self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a


def guard(control, now=None, **kw):
    t = now if now is not None else [1000.0]
    return ug.UsageGuard(control, clock=lambda: t[0], **kw), t


async def test_new_turns_pass_under_the_limit_and_are_refused_at_it_with_the_reason():
    g, t = guard(Control((200, UNDER)))
    assert await g.gate("POST", "/api/sessions/s1/chat/stream") is None
    g2, _ = guard(Control((200, OVER)))
    await g2.current()                                      # what the tick / the boot read leaves in the cache
    status, headers, body = await g2.gate("POST", "/api/sessions/s1/chat/stream")
    err = json.loads(body)["error"]
    assert status == 429 and headers["content-type"] == "application/json"
    assert err == {"code": "plan_limit", "message": MSG,
                   "details": {"resetsAt": "2026-11-09T14:00:00Z", "upgradeTo": "plus", "plan": "free"}}
    assert (await g2.gate("POST", "/v1/runs"))[0] == 429
    # Not a new turn: approvals, steer, stop, reads, deletes pass.
    for m, p in (("POST", "/v1/runs/r1/approval"), ("POST", "/v1/runs/r1/stop"), ("POST", "/v1/runs/r1/steer"),
                 ("GET", "/api/sessions/s1/messages"), ("DELETE", "/api/sessions/s1")):
        assert await g2.gate(m, p) is None


async def test_the_send_path_never_waits_on_control_below_the_limit_or_before_the_first_read():
    import asyncio
    release = asyncio.Event()

    class Slow:
        calls = 0

        async def __call__(self):
            Slow.calls += 1
            await release.wait()
            return 200, OVER
    g, t = guard(Slow())
    # Never read yet: the turn goes through at once; a read starts in the background (one, not one per turn).
    assert await asyncio.wait_for(g.gate("POST", "/api/sessions/s1/chat/stream"), 0.1) is None
    assert await asyncio.wait_for(g.gate("POST", "/v1/runs"), 0.1) is None
    await asyncio.sleep(0)
    assert Slow.calls == 1
    release.set()
    await asyncio.sleep(0.01)
    assert g.state and g.state["reached"] is True           # the background read landed: the next turn is refused
    assert (await g.gate("POST", "/v1/runs"))[0] == 429
    # Stale but under the limit: peek answers from the cache at once and refreshes behind it.
    g2, t2 = guard(Control((200, UNDER)))
    await g2.current()
    t2[0] += ug.FRESH_S + 1
    assert (await asyncio.wait_for(g2.peek(), 0.1))["reached"] is False


async def test_a_refusal_rereads_control_first_so_a_reset_or_upgrade_lifts_it_at_once():
    c = Control((200, OVER), (200, UNDER))
    g, t = guard(c)
    await g.current()
    t[0] += ug.CONFIRM_S + 1
    assert await g.gate("POST", "/api/sessions/s1/chat") is None and c.calls == 2


async def test_reads_are_cached_shorter_near_the_limit_and_a_failure_blocks_nothing():
    c = Control((200, UNDER))
    g, t = guard(c)
    await g.current()
    t[0] += ug.NEAR_S + 1
    await g.current()
    assert c.calls == 1                                     # well under: the 60 s cache holds
    g.invalidate()
    await g.current()
    assert c.calls == 2                                     # a plan change (refresh) asks again
    bad, t2 = guard(Control(RuntimeError("control down")))
    assert await bad.current() is None and await bad.gate("POST", "/v1/runs") is None
    stale, t3 = guard(Control((200, OVER), (500, {})))
    await stale.current()
    t3[0] += ug.NEAR_S + 1
    assert (await stale.current())["reached"] is True      # a failed re-read keeps the last answer


async def test_at_the_limit_every_running_turn_and_swarm_run_stops_once_with_the_reason():
    stopped_runs, stopped_swarms = [], []

    async def stop_run(session, rid, reason):
        stopped_runs.append((session, rid, reason))

    async def stop_swarm(rid, msg):
        stopped_swarms.append((rid, msg))
    runs, swarms = [("s1", "r1"), ("s2", "r2")], ["run_a"]
    c = Control((200, UNDER), (200, OVER))
    g, t = guard(c, active_runs=lambda: runs, stop_run=stop_run, open_swarm_runs=lambda: swarms, stop_swarm=stop_swarm)
    await g.tick()
    assert stopped_runs == [] and stopped_swarms == []      # under the limit: nothing stops
    t[0] += ug.FRESH_S + 1
    await g.tick()
    assert stopped_runs == [("s1", "r1", ("plan_limit", MSG)), ("s2", "r2", ("plan_limit", MSG))]
    assert stopped_swarms == [("run_a", MSG)]
    await g.tick()
    assert len(stopped_runs) == 2 and len(stopped_swarms) == 1   # once per run
    runs.clear(); swarms.clear()
    calls = c.calls
    await g.tick()
    assert c.calls == calls                                  # nothing running: control is not asked


def _journal(home: Path):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    return db


async def test_a_stopped_turn_ends_run_failed_plan_limit_with_the_message(tmp_path):
    db = _journal(tmp_path)
    with db:
        db.execute("INSERT INTO runs VALUES ('s1', 'r1', 'running', ?)", (time.time(),))
        db.execute("INSERT INTO events VALUES ('s1', 1, 'run.started', ?, ?)", (json.dumps({"seq": 1, "run_id": "r1"}), time.time()))
    db.close()
    now = [10_000.0]
    stops = []

    class Gw:
        async def healthy(self):
            return True

        async def run_status(self, rid):
            return "running"

        async def stop(self, rid):
            stops.append(rid)
            return True

    async def send(_f):
        pass
    sup = rs.RunSupervisor(tmp_path, Gw(), HandsRouter(send, clock=lambda: now[0]), clock=lambda: now[0])
    from hermes_cloud import events_journal
    g, _ = guard(Control((200, OVER)), active_runs=lambda: [(r[0], r[1]) for r in events_journal.active_runs(tmp_path)],
                 stop_run=sup.stop_with)
    await g.tick()
    assert stops == ["r1"]
    db = _journal(tmp_path)
    assert db.execute("SELECT code, message FROM run_flags").fetchone() == ("plan_limit", MSG)
    db.close()
    now[0] += rs.STOP_GRACE_S + 1                            # the gateway did not end it: the verdict is written
    await sup.tick()
    db = _journal(tmp_path)
    name, payload = db.execute("SELECT name, payload FROM events ORDER BY seq DESC LIMIT 1").fetchone()
    db.close()
    assert name == "run.failed" and json.loads(payload)["code"] == "plan_limit" and json.loads(payload)["error"] == MSG


def test_the_proxy_refusing_a_key_over_budget_ends_plan_limit_not_a_raw_error(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    spec = importlib.util.spec_from_file_location(
        "vixi_events_plan", Path(__file__).resolve().parents[3] / "images/hermes-user/patches/vixi_events.py")
    vixi = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vixi)
    raw = "litellm.BudgetExceededError: Budget has been exceeded! Key=abc Current cost: 0.51, Max budget: 0.5"
    code, msg = vixi.terminal_reason("s1", "r1", failed=True, error=raw)
    assert code == "plan_limit" and "allowance" in msg and "Budget has been exceeded" not in msg
    assert vixi.terminal_reason("s1", "r2", failed=True, error="boom") == ("agent_error", "boom")


def test_plain_failure_maps_the_wrapped_provider_422_to_plan_limit(tmp_path, monkeypatch):
    """Pro mid-run wall: upstream wraps the proxy 422 as "custom rejected this request as malformed ... Provider said"."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    spec = importlib.util.spec_from_file_location(
        "vixi_events_pf", Path(__file__).resolve().parents[3] / "images/hermes-user/patches/vixi_events.py")
    vixi = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vixi)
    raw = ("custom rejected this request as malformed, so the model didn't answer.\n\nProvider said: HTTP 422: "
           "Budget has been exceeded! Key=key Current cost: 0.12, Max budget: 0.11")
    code, msg = vixi.plain_failure(raw)
    assert code == "plan_limit" and "allowance" in msg and "422" not in msg and "Provider said" not in msg
    assert vixi.plain_failure("boom") is None and vixi.plain_failure(None) is None


def test_raw_provider_errors_never_reach_the_person(tmp_path, monkeypatch):
    """sf-guard: busy and unknown provider refusals get plain words with no CLI hints, provider names or HTTP codes."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    spec = importlib.util.spec_from_file_location(
        "vixi_events_raw", Path(__file__).resolve().parents[3] / "images/hermes-user/patches/vixi_events.py")
    vixi = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vixi)
    banned = ("hermes", "doctor", "/new", "/model", "HTTP", "custom", "Provider", "litellm", "429", "529")
    for raw, code in (
        ("HTTP 529: overloaded_error", "provider_busy"), ("Error code: 429 - rate limit exceeded", "provider_busy"),
        ("custom rejected this request as malformed, so the model didn't answer. Start a clean session with /new or switch "
         "models with /model; if it keeps happening, run `hermes doctor`. Provider said: HTTP 400: bad", "provider_error"),
        ("custom rejected this request ... Provider said: HTTP 422: Budget has been exceeded!", "plan_limit"),
    ):
        got = vixi.raw_failure(raw)
        assert got and got[0] == code, raw
        assert not any(b in got[1] for b in banned), got
    assert vixi.raw_failure("Here is the summary you asked for.") is None and vixi.raw_failure(None) is None
    assert vixi.terminal_reason("s", "r", failed=True, error="HTTP 529: overloaded")[0] == "provider_busy"
