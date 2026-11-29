"""The sidecar resumes a turn a restart cut off (QA 2026-10-29 UX-PERM-6; hermes_cloud/resume.py): the rules, the automatic
pass over the journal's ``interrupted`` table and the Continue endpoint, against a real journal file and a stubbed agent."""
import asyncio
import json
import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from hermes_cloud import events_journal, resume

BOUNDARY = {"role": "assistant", "display_kind": "failed_turn",
            "content": "Vixi restarted while working on this, so this turn stopped early. Send your message again if it still needs doing."}
USER = {"role": "user", "content": "rm -rf ~/qa-resume && echo ok"}
ANSWER = {"role": "assistant", "content": "Done: removed it."}
NOW = 1_000_000.0


def _row(**kw):
    return {"session": "s1", "run_id": "run_1", "reason": "shutdown", "at": NOW - 60, "attempts": 0, **kw}


@pytest.mark.parametrize("row, run, msgs, env, expected", [
    (_row(), ("run_1", "cancelled", NOW - 60), [USER, BOUNDARY], None, True),                  # fresh
    (_row(at=NOW - 16 * 60), ("run_1", "cancelled", 0), [USER, BOUNDARY], None, False),        # stale
    (_row(attempts=2), ("run_1", "cancelled", 0), [USER, BOUNDARY], None, False),              # tried twice
    (_row(), ("run_2", "completed", NOW), [USER, BOUNDARY, USER, ANSWER], None, False),        # the user moved on
    (_row(), ("run_2", "running", NOW), [USER, BOUNDARY], None, False),                        # active run
    (_row(), ("run_1", "cancelled", 0), [USER, ANSWER], None, False),                          # it finished after all
    (_row(), ("run_1", "cancelled", 0), [USER, {"role": "assistant", "tool_calls": [{"id": "c"}]}], None, True),  # killed mid-step
    (_row(), ("run_1", "cancelled", 0), [USER, BOUNDARY], "0", False),                         # control said no
    (_row(), None, [], None, False),                                                           # empty chat
])
def test_should_resume(monkeypatch, row, run, msgs, env, expected):
    if env is None:
        monkeypatch.delenv("HERMES_RESUME_INTERRUPTED", raising=False)
    else:
        monkeypatch.setenv("HERMES_RESUME_INTERRUPTED", env)
    assert resume.should_resume(row, run, msgs, now=NOW) is expected


@pytest.mark.parametrize("row, run, msgs, expected", [
    (_row(at=NOW - 16 * 60), ("run_1", "cancelled", 0), [USER, BOUNDARY], "hold"),       # stale: Continue only
    (_row(attempts=2), ("run_1", "cancelled", 0), [USER, BOUNDARY], "hold"),             # tried twice: Continue only
    (_row(), ("run_2", "completed", NOW), [USER, BOUNDARY, USER, ANSWER], "drop"),       # moved on
    (_row(), ("run_1", "cancelled", 0), [USER, ANSWER], "drop"),                         # finished after all
    (_row(), ("run_1", "cancelled", 0), [USER, BOUNDARY], "resume"),
])
def test_decide(monkeypatch, row, run, msgs, expected):
    monkeypatch.delenv("HERMES_RESUME_INTERRUPTED", raising=False)
    assert resume.decide(row, run, msgs, now=NOW, booted=NOW - 30) == expected


def test_switch_covers_only_the_previous_wake(monkeypatch):
    """HERMES_RESUME_INTERRUPTED=0 (a user-forced sleep ended the last wake): a record from before this container
    started is held for Continue; a restart later in the same wake (record after the container start) still resumes."""
    monkeypatch.setenv("HERMES_RESUME_INTERRUPTED", "0")
    run, msgs = ("run_1", "cancelled", 0), [USER, BOUNDARY]
    assert resume.decide(_row(at=NOW - 60), run, msgs, now=NOW, booted=NOW - 30) == "hold"
    assert resume.decide(_row(at=NOW - 10), run, msgs, now=NOW, booted=NOW - 30) == "resume"


def test_container_started_reads_pid1(tmp_path):
    (tmp_path / "1").mkdir()
    (tmp_path / "stat").write_text("cpu  1 2 3\nbtime 1700000000\n")
    ticks = 100 * __import__("os").sysconf("SC_CLK_TCK")   # 100 s after boot
    (tmp_path / "1" / "stat").write_text("1 (s6-svscan) S " + " ".join(["0"] * 16) + f" {ticks} 0 0")
    assert resume.container_started(tmp_path) == pytest.approx(1_700_000_100.0)
    assert resume.container_started(tmp_path / "missing") > 0   # no /proc: the sidecar's own start


def test_continue_ignores_freshness_attempts_and_switch(monkeypatch):
    monkeypatch.setenv("HERMES_RESUME_INTERRUPTED", "0")
    assert resume.should_resume({}, ("run_1", "cancelled", 0), [USER, BOUNDARY], now=NOW, auto=False)
    assert not resume.should_resume({}, ("run_1", "waiting_for_approval", 0), [USER, BOUNDARY], now=NOW, auto=False)


def test_prompt_is_hidden_by_the_clients():
    assert resume.RESUME_PROMPT.startswith("[VIXI RESUME] ")
    ts = (Path(__file__).resolve().parents[3] / "packages/client/src/activity.ts").read_text(encoding="utf-8")
    assert "VIXI RESUME\\]" in ts


# ---- against a journal file ---------------------------------------------------------------------------------------
def _journal(home: Path, rows, runs, started: float):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    db.execute("CREATE TABLE interrupted (session TEXT PRIMARY KEY, run_id TEXT, reason TEXT, at REAL, attempts INTEGER DEFAULT 0)")
    db.execute("CREATE TABLE vixi_meta (key TEXT PRIMARY KEY, value REAL)")
    db.executemany("INSERT INTO interrupted VALUES (?, ?, ?, ?, ?)", rows)
    db.executemany("INSERT INTO runs VALUES (?, ?, ?, ?)", runs)
    db.execute("INSERT INTO vixi_meta VALUES ('gateway_started', ?)", (started,))
    db.commit()
    db.close()


class _Resp:
    def __init__(self, status, body):
        self.status_code, self._body = status, body

    def json(self):
        return self._body


class _Agent:
    def __init__(self, home: Path, tails: dict, start_status=202):
        self.s = SimpleNamespace(hermes_home=home, api_base="http://gw", local_api_key=lambda: "k")
        self.tails, self.start_status, self.sent = tails, start_status, []
        self.activity: list[bool] = []   # user_activity of each start (only the person's Continue counts)

        self.unknown: dict[str, dict] = {}   # run id -> its fenced admission (a killed process's lost execution)
        self.resolved: list[dict] = []

        async def get(url, **_kw):
            if "/v1/runs/" in url:
                rid = url.split("/v1/runs/")[1]
                if rid in self.unknown:
                    return _Resp(200, {"run_id": rid, "status": "unknown", **self.unknown[rid]})
                return _Resp(404, {})
            sid = url.split("/api/sessions/")[1].split("/")[0]
            if sid not in self.tails:
                return _Resp(404, {})
            return _Resp(200, {"data": self.tails[sid]})

        async def post(url, json=None, **_kw):
            rid = url.split("/v1/runs/")[1].split("/")[0]
            if rid not in self.unknown or json != {"admission_id": self.unknown[rid]["admission_id"],
                                                  "execution_generation": self.unknown[rid]["execution_generation"]}:
                return _Resp(409, {})
            self.resolved.append(json)
            del self.unknown[rid]
            return _Resp(200, {"outcome": "interrupted", "run_id": rid})
        self.http = SimpleNamespace(get=get, post=post)

    async def api_health(self):
        return True, None

    async def start_message(self, sid, body, *, user_activity=True, **kw):
        self.sent.append((sid, json.loads(body)["message"]))
        self.activity.append(user_activity)
        if self.start_status == 202:
            # The gateway admits the turn (202) but a fenced execution in the session fails it in ms (unknown_execution).
            fenced = any(r.get("session") == sid for r in self.unknown.values())
            db = sqlite3.connect(self.s.hermes_home / "vixi-events.sqlite")
            db.execute("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?)",
                       (sid, f"run_r_{sid}", "failed" if fenced else "running", time.time()))
            db.commit()
            db.close()
            return 202, {"runId": f"run_r_{sid}"}
        return self.start_status, {"error": {"code": "run_active"}}


def test_scan_resumes_fresh_records_of_an_earlier_process(tmp_path, monkeypatch):
    monkeypatch.delenv("HERMES_RESUME_INTERRUPTED", raising=False)
    now = time.time()
    _journal(tmp_path, rows=[("s1", "run_1", "shutdown", now - 30, 0),        # resumed
                             ("s2", "run_2", "killed", now - 3600, 0),        # stale: held for Continue
                             ("s3", "run_3", "restart", now + 5, 0)],         # written by THIS process (draining): kept
             runs=[("s1", "run_1", "cancelled", now - 30), ("s2", "run_2", "cancelled", now - 3600),
                   ("s3", "run_3", "cancelled", now)], started=now)
    agent = _Agent(tmp_path, {"s1": [USER, BOUNDARY], "s2": [USER, BOUNDARY], "s3": [USER, BOUNDARY]})
    r = resume.Resumer(agent)

    async def go():
        resumed = await r.scan()
        for t in list(r._tasks):
            t.cancel()
        return resumed
    assert asyncio.run(go()) == ["s1"]
    assert agent.sent == [("s1", resume.RESUME_PROMPT)]
    assert agent.activity == [False]   # review #7: the automatic resume is not the person's activity
    rows = {x["session"]: x for x in events_journal.interrupted_rows(tmp_path)}
    assert set(rows) == {"s1", "s2", "s3"} and rows["s1"]["attempts"] == 1 and rows["s2"]["attempts"] == 0
    assert ("s2", now - 3600) in r._held   # not re-read every pass


def test_scan_drops_a_record_when_the_user_is_already_talking(tmp_path):
    now = time.time()
    _journal(tmp_path, rows=[("s1", "run_1", "shutdown", now - 30, 0)], runs=[("s1", "run_1", "cancelled", now)], started=now)
    agent = _Agent(tmp_path, {"s1": [USER, BOUNDARY]}, start_status=409)
    assert asyncio.run(resume.Resumer(agent).scan()) == []
    assert events_journal.interrupted_rows(tmp_path) == []


def test_watch_drops_the_record_when_the_resumed_run_ends(tmp_path):
    now = time.time()
    _journal(tmp_path, rows=[("s1", "run_1", "shutdown", now - 30, 1)], runs=[("s1", "run_r", "completed", now)], started=now)
    asyncio.run(resume.Resumer(_Agent(tmp_path, {}))._until_done("s1", "run_r", now - 30, every=0.01))
    assert events_journal.interrupted_rows(tmp_path) == []
    # Re-recorded since (the resume was cut off too): kept for the next process.
    _journal_row = ("s1", "run_r", "killed", now + 1, 1)
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    db.execute("INSERT INTO interrupted VALUES (?, ?, ?, ?, ?)", _journal_row)
    db.commit()
    db.close()
    asyncio.run(resume.Resumer(_Agent(tmp_path, {}))._until_done("s1", "run_r", now - 30, every=0.01))
    assert len(events_journal.interrupted_rows(tmp_path)) == 1


@pytest.mark.parametrize("status, expected", [(202, (202, {"runId": "run_r_s1"})), (409, 409)])
def test_resume_now(tmp_path, status, expected):
    now = time.time()
    _journal(tmp_path, rows=[("s1", "run_1", "shutdown", now - 9999, 5)], runs=[("s1", "run_1", "cancelled", now)], started=now)
    agent = _Agent(tmp_path, {"s1": [USER, BOUNDARY]}, start_status=status)
    out = asyncio.run(resume.Resumer(agent).resume_now("s1"))
    if status == 202:
        assert out == expected and events_journal.interrupted_rows(tmp_path) == []  # Continue consumed the record
        assert agent.activity == [True]   # the person pressed Continue
    else:
        assert out[0] == 409


def test_resume_now_refuses_when_nothing_is_left_or_a_run_is_active(tmp_path):
    now = time.time()
    _journal(tmp_path, rows=[], runs=[("s1", "run_1", "completed", now), ("s2", "run_2", "running", now)], started=now)
    agent = _Agent(tmp_path, {"s1": [USER, ANSWER], "s2": [USER, BOUNDARY]})
    r = resume.Resumer(agent)
    assert asyncio.run(r.resume_now("s1"))[1]["error"]["code"] == "nothing_to_resume"
    assert asyncio.run(r.resume_now("s2"))[1]["error"]["code"] == "run_active"
    assert agent.sent == []


def test_state_says_interrupted_until_the_chat_moves_on(tmp_path):
    """/state's ``interrupted``: a record with nothing newer run (a killed run has no boundary row, so this is how the app
    shows its notice and Continue); not while a run is active, and not once a newer run happened."""
    from hermes_cloud import sessions
    now = time.time()
    meta = sessions.SessionMeta(tmp_path)
    _journal(tmp_path, rows=[("s1", "run_1", "killed", now - 30, 0), ("s2", "run_2", "killed", now - 30, 0),
                             ("s3", "run_3", "killed", now - 30, 0)],
             runs=[("s1", "run_1", "cancelled", now), ("s2", "run_x", "running", now), ("s3", "run_y", "completed", now)],
             started=now)
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    db.execute("CREATE TABLE events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.commit()
    db.close()
    assert sessions.state(tmp_path, meta, "s1")["interrupted"] is True
    assert sessions.state(tmp_path, meta, "s2")["interrupted"] is False
    assert sessions.state(tmp_path, meta, "s3")["interrupted"] is False
    assert sessions.state(tmp_path, meta, "nope")["interrupted"] is False


def _killed(now, tmp_path, **kw):
    """QA-095: the container was killed mid-turn; the next gateway fenced the claimed run ``unknown``."""
    _journal(tmp_path, rows=[("s1", "run_1", "killed", now - 30, 0)], runs=[("s1", "run_1", "cancelled", now - 30)], started=now)
    agent = _Agent(tmp_path, {"s1": [USER, {"role": "assistant", "tool_calls": [{"id": "c"}]}]}, **kw)
    agent.unknown["run_1"] = {"session": "s1", "admission_id": "adm_1", "execution_generation": 7}
    return agent


def test_continue_releases_the_killed_runs_execution_first(tmp_path):
    now = time.time()
    agent = _killed(now, tmp_path)
    out = asyncio.run(resume.Resumer(agent).resume_now("s1"))
    assert out == (202, {"runId": "run_r_s1"})
    assert agent.resolved == [{"admission_id": "adm_1", "execution_generation": 7}] and not agent.unknown
    assert events_journal.interrupted_rows(tmp_path) == []


def test_automatic_scan_releases_a_held_killed_execution_so_new_messages_work(tmp_path):
    now = time.time()
    _journal(tmp_path, rows=[("s1", "run_1", "killed", now - 3600, 0)], runs=[("s1", "run_1", "cancelled", now - 3600)], started=now)
    agent = _Agent(tmp_path, {"s1": [USER, BOUNDARY]})   # stale: held for Continue, never resumed automatically
    agent.unknown["run_1"] = {"session": "s1", "admission_id": "adm_1", "execution_generation": 3}
    assert asyncio.run(resume.Resumer(agent).scan()) == [] and not agent.unknown and agent.sent == []


def test_continue_that_fails_at_once_is_not_reported_as_started(tmp_path):
    """The fence cannot be released (the gateway refuses): the run fails in ms, so Continue says so instead of 202."""
    now = time.time()
    agent = _killed(now, tmp_path)

    async def refuse(url, json=None, **_kw):
        return _Resp(409, {})
    agent.http.post = refuse
    out = asyncio.run(resume.Resumer(agent).resume_now("s1"))
    assert out[0] == 502 and out[1]["error"]["code"] == "resume_failed"
    assert len(events_journal.interrupted_rows(tmp_path)) == 1   # kept: the chat still shows Continue


def test_continue_on_an_unknown_chat_is_404_not_502(tmp_path):
    _journal(tmp_path, rows=[], runs=[], started=time.time())
    out = asyncio.run(resume.Resumer(_Agent(tmp_path, {})).resume_now("does-not-exist"))
    assert out[0] == 404 and out[1]["error"]["code"] == "not_found"


def test_second_continue_while_the_first_starts_is_409(tmp_path):
    now = time.time()
    agent = _killed(now, tmp_path)
    gate = asyncio.Event()
    orig = agent.start_message

    async def slow(sid, body, **kw):
        await gate.wait()
        return await orig(sid, body, **kw)
    agent.start_message = slow
    r = resume.Resumer(agent)

    async def go():
        first = asyncio.create_task(r.resume_now("s1"))
        await asyncio.sleep(0.05)
        second = await r.resume_now("s1")
        gate.set()
        return second, await first
    second, first = asyncio.run(go())
    assert second[0] == 409 and second[1]["error"]["code"] == "run_active" and first[0] == 202


def _ledger(home, rows):
    db = sqlite3.connect(home / "state.db")
    db.execute("CREATE TABLE session_admissions (request_id TEXT, admission_id TEXT, target_session_id TEXT, status TEXT, "
               "generation INTEGER, principal_id TEXT)")
    db.executemany("INSERT INTO session_admissions VALUES (?, ?, ?, ?, ?, 'api')", rows)
    db.commit()
    db.close()


def test_release_when_the_api_has_no_such_run_uses_the_ledger(tmp_path):
    """QA-095 staging: the journal's run id is not the API's (404); the fenced admission is found by session."""
    now = time.time()
    agent = _killed(now, tmp_path)
    run_get = agent.http.get

    async def get(url, **kw):
        return _Resp(404, {}) if "/v1/runs/" in url else await run_get(url, **kw)
    agent.http.get = get
    _ledger(tmp_path, [("run_1", "adm_1", "s1", "unknown", 7)])
    out = asyncio.run(resume.Resumer(agent).resume_now("s1"))
    assert out == (202, {"runId": "run_r_s1"}) and agent.resolved == [{"admission_id": "adm_1", "execution_generation": 7}]


def test_release_when_the_run_reads_running_without_a_process(tmp_path):
    now = time.time()
    agent = _killed(now, tmp_path)
    fenced = agent.unknown["run_1"]
    run_get = agent.http.get

    async def get(url, **kw):
        if "/v1/runs/run_1" in url:
            return _Resp(200, {"run_id": "run_1", "status": "running", **fenced})
        return await run_get(url, **kw)
    agent.http.get = get
    _ledger(tmp_path, [("run_1", "adm_1", "s1", "started", 7)])
    assert asyncio.run(resume.Resumer(agent).release_unknown("run_1", sid="s1")) == 1


def test_release_finds_the_fence_when_only_a_later_failed_run_is_known(tmp_path):
    """The runs row now names the failed resume attempt; the killed run's admission is still fenced."""
    now = time.time()
    agent = _killed(now, tmp_path)
    run_get = agent.http.get

    async def get(url, **kw):
        return _Resp(404, {}) if "/v1/runs/" in url else await run_get(url, **kw)
    agent.http.get = get
    _ledger(tmp_path, [("run_1", "adm_1", "s1", "unknown", 7), ("run_r_s1", "adm_2", "s1", "terminal", 1)])
    assert asyncio.run(resume.Resumer(agent).release_unknown("run_r_s1", sid="s1")) == 1
    assert not agent.unknown


def test_release_ignores_a_live_running_run(tmp_path):
    agent = _Agent(tmp_path, {})

    async def get(url, **kw):
        return _Resp(200, {"status": "running", "admission_id": "a", "execution_generation": 1})
    agent.http.get = get
    assert asyncio.run(resume.Resumer(agent).release_unknown("r1")) == 0


def _fenced_ledger_agent(tmp_path, status):
    agent = _Agent(tmp_path, {})
    agent.unknown["run_1"] = {"session": "s1", "admission_id": "adm_1", "execution_generation": 7}
    run_get = agent.http.get

    async def get(url, **kw):   # the API does not know the killed run (restart emptied its memory)
        return _Resp(404, {}) if "/v1/runs/" in url else await run_get(url, **kw)
    agent.http.get = get
    _ledger(tmp_path, [("run_1", "adm_1", "s1", status, 7)])
    return agent


def test_release_before_send_acknowledges_a_fenced_execution(tmp_path):
    """QA-095: after a crash a NEW message in the chat must not fail unknown_execution (it never reaches resume_now)."""
    agent = _fenced_ledger_agent(tmp_path, "unknown")
    assert asyncio.run(resume.Resumer(agent).release_before_send("s1")) == 1
    assert agent.resolved == [{"admission_id": "adm_1", "execution_generation": 7}]


def test_release_before_send_leaves_a_started_run_alone(tmp_path):
    agent = _fenced_ledger_agent(tmp_path, "started")
    assert asyncio.run(resume.Resumer(agent).release_before_send("s1")) == 0
    assert agent.resolved == []


def test_release_retries_while_the_store_still_thinks_the_execution_is_live(tmp_path, monkeypatch):
    """QA-095 second crash: resolve-unknown answered 409 once (lazy fence / dead container's lease) and Continue gave up."""
    monkeypatch.setattr(resume, "RELEASE_RETRY_S", 0)
    agent = _killed(time.time(), tmp_path)
    real_post, calls = agent.http.post, []

    async def post(url, **kw):
        calls.append(url)
        return _Resp(409, {}) if len(calls) < 3 else await real_post(url, **kw)
    agent.http.post = post
    assert asyncio.run(resume.Resumer(agent).release_unknown("run_1", sid="s1")) == 1
    assert len(calls) == 3 and len(agent.resolved) == 1


def test_release_gives_up_after_the_retries(tmp_path, monkeypatch):
    monkeypatch.setattr(resume, "RELEASE_RETRY_S", 0)
    agent = _killed(time.time(), tmp_path)
    calls = []

    async def post(url, **kw):
        calls.append(url)
        return _Resp(409, {})
    agent.http.post = post
    assert asyncio.run(resume.Resumer(agent).release_unknown("run_1", sid="s1")) == 0
    assert len(calls) == resume.RELEASE_RETRIES


@pytest.fixture(autouse=True)
def _no_release_wait(monkeypatch):
    monkeypatch.setattr(resume, "RELEASE_RETRY_S", 0)


# ------------------------------------------------------------- the resume turn says where it stopped and what still runs
CALL = {"id": "toolu_1", "type": "function", "function": {"name": "terminal", "arguments": '{"command": "make deploy"}'}}


def test_last_step_with_no_result_is_named_as_possibly_done():
    rows = [USER, {"role": "assistant", "content": "", "tool_calls": [CALL]}, BOUNDARY]
    step = resume.last_step(rows)
    assert 'terminal({"command": "make deploy"})' in step and "may or may not have taken effect" in step


def test_last_step_with_a_result_is_named_as_done():
    rows = [USER, {"role": "assistant", "content": "", "tool_calls": [CALL]},
            {"role": "tool", "tool_call_id": "toolu_1", "content": "deployed"}, BOUNDARY]
    assert resume.last_step(rows).startswith("Your last recorded step was terminal(")


def test_no_step_yet_says_nothing():
    assert resume.last_step([ANSWER, USER, BOUNDARY]) == ""
    assert resume.last_step(None) == ""


def test_resume_prompt_names_what_is_still_in_flight():
    live = "[Live state: helper 'researcher' still working; wake in 10 min: check the build]"
    p = resume.resume_prompt("s1", [USER, BOUNDARY], live=live)
    assert p.startswith(resume.RESUME_PROMPT + "\n\n") and live in p and "do not start them again" in p
    assert resume.resume_prompt("s1", [USER, BOUNDARY], live="") == resume.RESUME_PROMPT


def test_resume_prompt_reads_live_state_fail_open(monkeypatch):
    from hermes_cloud.hermes_plugin import context_state
    monkeypatch.setattr(context_state, "live_state", lambda sid: f"[Live state: background process proc_1 in {sid}]")
    assert "background process proc_1 in s9" in resume.resume_prompt("s9", [])

    def boom(sid):
        raise RuntimeError("swarm.db locked")
    monkeypatch.setattr(context_state, "live_state", boom)
    assert resume.resume_prompt("s9", []) == resume.RESUME_PROMPT


def test_scan_sends_the_step_and_live_state(tmp_path, monkeypatch):
    from hermes_cloud.hermes_plugin import context_state
    monkeypatch.delenv("HERMES_RESUME_INTERRUPTED", raising=False)
    monkeypatch.setattr(context_state, "live_state", lambda sid: "[Live state: helper 'tests' still running]")
    now = time.time()
    _journal(tmp_path, rows=[("s1", "run_1", "shutdown", now - 30, 0)], runs=[("s1", "run_1", "cancelled", now - 30)],
             started=now)
    agent = _Agent(tmp_path, {"s1": [USER, {"role": "assistant", "content": "", "tool_calls": [CALL]}, BOUNDARY]})
    r = resume.Resumer(agent)

    async def go():
        out = await r.scan()
        for t in list(r._tasks):
            t.cancel()
        return out
    assert asyncio.run(go()) == ["s1"]
    sent = agent.sent[0][1]
    assert sent.startswith("[VIXI RESUME] ") and "make deploy" in sent and "helper 'tests' still running" in sent
