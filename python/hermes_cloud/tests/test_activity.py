"""ActivitySnapshot from a synthetic HERMES_HOME laid out like hermes-agent v0.22.2."""
from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import subprocess
import time
from pathlib import Path

import pytest

from hermes_cloud.activity import SNAPSHOT_KEYS, ActivityState, compute_snapshot, iso_z, material

# zod z.string().datetime(): RFC 3339 UTC with Z, optional fraction.
DT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")
REPO = Path(__file__).resolve().parents[3]


def validate_snapshot(s: dict) -> None:
    """Python mirror of packages/protocol ActivitySnapshot (strict)."""
    assert set(s) == set(SNAPSHOT_KEYS), set(s) ^ set(SNAPSHOT_KEYS)
    assert isinstance(s["instanceId"], str)
    assert isinstance(s["at"], str) and DT.match(s["at"])
    for k in ("lastUserActivityAt", "nextCronFireAt", "pinnedAwakeUntil"):
        assert s[k] is None or (isinstance(s[k], str) and DT.match(s[k])), (k, s[k])
    for k in ("activeRuns", "activeSubagents", "backgroundProcesses", "kanbanRunning"):
        assert isinstance(s[k], int) and not isinstance(s[k], bool) and s[k] >= 0, (k, s[k])
    for k in ("browserBusy", "voiceOpen"):
        assert isinstance(s[k], bool)
    assert s["nextWakeKind"] in (None, "wake_me", "cron") and (s["nextWakeKind"] is None) == (s["nextCronFireAt"] is None)
    assert set(s["helpers"]) == {"live", "parked"} and all(isinstance(v, int) and v >= 0 for v in s["helpers"].values())


def make_home(tmp: Path, now: float) -> tuple[Path, subprocess.Popen]:
    home = tmp / "data"
    home.mkdir()
    db = sqlite3.connect(home / "state.db")
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript("""
        CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
        CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
    """)
    db.executemany("INSERT INTO sessions VALUES (?,?,?,NULL)", [
        ("u1", "api_server", now - 9000), ("c1", "cron", now - 100), ("t1", "telegram", now - 8000), ("w1", "webhook", now - 50)])
    db.executemany("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)", [
        ("u1", "user", "hi", now - 7200.5),
        ("u1", "assistant", "hello", now - 7100),
        ("t1", "user", "from telegram", now - 3600.25),  # newest human message
        ("c1", "user", "cron prompt", now - 60),         # cron: not user activity
        ("w1", "user", "webhook payload", now - 30),     # webhook: not user activity
    ])
    db.execute("INSERT INTO session_turn_leases VALUES ('u1','gw',?,?)", (now - 5, now + 60))
    db.commit()
    db.close()

    (home / "cron").mkdir()
    (home / "cron" / "jobs.json").write_text(json.dumps({"jobs": [
        {"id": "a", "enabled": True, "state": "scheduled", "next_run_at": "2030-01-02T08:00:00-04:00"},
        {"id": "b", "enabled": False, "state": "paused", "next_run_at": "2029-01-01T00:00:00+00:00"},
        {"id": "c", "enabled": True, "state": "scheduled", "paused_at": "x", "next_run_at": "2029-06-01T00:00:00Z"},
    ], "updated_at": "now"}))
    prof = home / "profiles" / "coder" / "cron"
    prof.mkdir(parents=True)
    (prof / "jobs.json").write_text(json.dumps({"jobs": [
        {"id": "p", "enabled": True, "state": "scheduled", "next_run_at": "2030-01-01T12:00:00+00:00"}]}))

    alive = subprocess.Popen(["sleep", "30"])
    (home / "processes.json").write_text(json.dumps([
        {"session_id": "p1", "pid": alive.pid, "command": "npm run dev", "parent_session_id": "chat-1",
         "started_at": 1767225600.0},
        {"session_id": "p2", "pid": 999999, "command": "gone"},
    ]))
    k = sqlite3.connect(home / "kanban.db")
    k.execute("CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT)")
    k.executemany("INSERT INTO tasks (status) VALUES (?)", [("running",), ("done",), ("blocked",)])
    k.commit()
    k.close()
    board = home / "kanban" / "boards" / "work"
    board.mkdir(parents=True)
    k = sqlite3.connect(board / "kanban.db")
    k.execute("CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT)")
    k.executemany("INSERT INTO tasks (status) VALUES (?)", [("running",), ("running",)])
    k.commit()
    k.close()
    return home, alive


@pytest.fixture
def home(tmp_path):
    now = time.time()
    h, alive = make_home(tmp_path, now)
    yield h, now
    alive.kill()
    alive.wait()


def fake_proc(tmp: Path, comms: list[str]) -> Path:
    proc = tmp / "proc"
    for i, c in enumerate(comms, start=100):
        d = proc / str(i)
        d.mkdir(parents=True)
        (d / "comm").write_text(c + "\n")
    proc.mkdir(exist_ok=True)
    return proc


def test_snapshot_from_hermes_state(home, tmp_path):
    h, now = home
    health = {"active_agents": 1, "api_server": {"active_runs": 2},
              "readiness": {"checks": {"background_queues": {"active_api_runs": 2, "active_delegations": 1}}}}
    snap = compute_snapshot(instance_id="inst_1", home=h, state=ActivityState(), health=health, now=now,
                            proc=fake_proc(tmp_path, ["python3", "chrome"]))
    validate_snapshot(snap)
    assert snap["instanceId"] == "inst_1"
    assert snap["lastUserActivityAt"] == iso_z(now - 3600.25)  # telegram, not cron/webhook
    assert snap["activeRuns"] == 2
    assert snap["activeSubagents"] == 1
    assert snap["backgroundProcesses"] == 1
    assert snap["kanbanRunning"] == 3
    assert snap["browserBusy"] is True
    assert snap["voiceOpen"] is False
    assert snap["nextCronFireAt"] == "2030-01-01T12:00:00.000Z"  # profile job beats 2030-01-02T12:00Z
    assert snap["pinnedAwakeUntil"] is None


def test_fallbacks_without_api_server(home, tmp_path):
    h, now = home
    st = ActivityState()
    st.bump(now - 10)
    st.inflight_user_streams.update({"a", "b"})
    snap = compute_snapshot(instance_id="i", home=h, state=st, health=None, now=now, proc=fake_proc(tmp_path, ["bash"]))
    validate_snapshot(snap)
    assert snap["lastUserActivityAt"] == iso_z(now - 10)  # tunnel bump is newer than state.db
    assert snap["activeRuns"] == 2  # max(1 lease, 2 inflight streams)
    assert snap["browserBusy"] is False


def test_pin_and_empty_home(tmp_path):
    h = tmp_path / "empty"
    (h / ".hermes-cloud").mkdir(parents=True)
    now = time.time()
    (h / ".hermes-cloud" / "pin.json").write_text(json.dumps({"until": iso_z(now + 600)}))
    snap = compute_snapshot(instance_id="", home=h, state=ActivityState(), health=None, now=now, proc=tmp_path / "noproc")
    validate_snapshot(snap)
    assert snap["pinnedAwakeUntil"] == iso_z(now + 600)
    assert snap["lastUserActivityAt"] is None and snap["nextCronFireAt"] is None
    assert snap["activeRuns"] == snap["kanbanRunning"] == snap["backgroundProcesses"] == 0
    (h / ".hermes-cloud" / "pin.json").write_text(json.dumps({"until": iso_z(now - 1)}))
    assert compute_snapshot(instance_id="", home=h, state=ActivityState(), health=None, now=now,
                            proc=tmp_path / "noproc")["pinnedAwakeUntil"] is None


def test_material_ignores_timestamp():
    a = {"at": "1", "activeRuns": 0}
    assert material(a) == material({"at": "2", "activeRuns": 0})
    assert material(a) != material({"at": "1", "activeRuns": 1})


@pytest.mark.skipif(not (shutil.which("node") and (REPO / "node_modules" / "zod").exists()),
                    reason="needs node + `pnpm install` at the repo root for the zod contract check")
def test_snapshot_validates_against_protocol_zod(home, tmp_path):
    """Contract test: parse the snapshot with packages/protocol's own zod schema."""
    h, now = home
    snaps = [
        compute_snapshot(instance_id="inst_1", home=h, state=ActivityState(), health={"active_agents": 3}, now=now,
                         proc=fake_proc(tmp_path, ["chromium"])),
        compute_snapshot(instance_id="x", home=tmp_path / "nothing", state=ActivityState(), health=None, now=now,
                         proc=tmp_path / "nothing"),
    ]
    script = tmp_path / "check.mts"
    proto = REPO / "packages" / "protocol" / "src" / "index.ts"
    script.write_text(
        f'import {{ ActivitySnapshot, isStale }} from {json.dumps(str(proto))};\n'
        'const snaps = JSON.parse(process.argv[2]);\n'
        'for (const s of snaps) { const r = ActivitySnapshot.safeParse(s); if (!r.success) { console.error(JSON.stringify(r.error.issues)); process.exit(1); } }\n'
        'console.log(JSON.stringify(snaps.map((s) => isStale(s, Date.now()))));\n'
    )
    env = dict(os.environ, NODE_PATH=str(REPO / "node_modules"))
    out = subprocess.run(["node", "--experimental-strip-types", "--no-warnings", str(script), json.dumps(snaps)],
                         capture_output=True, text=True, cwd=REPO, env=env, timeout=60)
    assert out.returncode == 0, out.stderr
    stale = json.loads(out.stdout.strip().splitlines()[-1])
    assert stale[0]["stale"] is False and "active_runs" in stale[0]["reasons"]


def test_background_process_list_names_the_chat(home):
    from hermes_cloud.activity import background_process_list
    h, _ = home
    assert background_process_list(h) == [
        {"id": "p1", "sessionId": "chat-1", "command": "npm run dev", "startedAt": "2026-01-01T00:00:00.000Z"}]
    (h / "processes.json").write_text(json.dumps([{"session_id": "p3", "pid": os.getpid(), "command": "x  " * 100}]))
    [only] = background_process_list(h)
    assert only["sessionId"] is None and only["startedAt"] is None and len(only["command"]) == 120


def test_vixi_system_turns_are_not_user_activity(tmp_path):
    """A wake_me firing, a resume or a background report is stored as a 'user' message in the person's chat; it must not
    reset lastUserActivityAt, or every scheduled wake keeps the instance awake for the whole idle window."""
    import sqlite3
    from hermes_cloud.activity import last_user_message_at

    db_path = tmp_path / "state.db"
    db = sqlite3.connect(db_path)
    db.executescript("""
        CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
    """)
    db.execute("INSERT INTO sessions VALUES ('chat', 'api_server', 1, NULL)")
    db.executemany("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)", [
        ("chat", "user", "fix my build", 1000.0),
        ("chat", "assistant", "on it", 1001.0),
        ("chat", "user", "[VIXI WAKE] check the deploy — 30 s passed", 2000.0),
        ("chat", "user", "[VIXI RESUME] Vixi restarted while you were working", 3000.0),
        ("chat", "user", "[VIXI BACKGROUND] the job finished", 4000.0),
        ("chat", "user", None, 500.0),
    ])
    db.commit()
    db.close()
    assert last_user_message_at(db_path) == 1000.0


def test_a_background_batch_finishing_is_not_user_activity(tmp_path):
    """Lane F: upstream writes its '[ASYNC DELEGATION BATCH COMPLETE …]' / '[ASYNC DELEGATION TASK FAILED …]' result row and
    DelegationWatcher sends delegation.PROMPT (straight to the gateway) as 'user' rows of the person's chat. Counting them
    kept the instance awake for the whole idle window after every background batch."""
    import sqlite3
    from hermes_cloud.activity import last_user_message_at
    from hermes_cloud.delegation import PROMPT

    db_path = tmp_path / "state.db"
    db = sqlite3.connect(db_path)
    db.executescript("""
        CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
    """)
    db.execute("INSERT INTO sessions VALUES ('chat', 'api_server', 1, NULL)")
    db.executemany("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)", [
        ("chat", "user", "research these three companies in the background", 1000.0),
        ("chat", "user", "[ASYNC DELEGATION BATCH COMPLETE — d_1]\n[1] Company A: ...", 2000.0),
        ("chat", "user", "[ASYNC DELEGATION TASK FAILED — d_2, sa-1] timeout", 2500.0),
        ("chat", "user", PROMPT, 3000.0),
    ])
    db.commit()
    db.close()
    assert last_user_message_at(db_path) == 1000.0


def test_automation_and_task_turns_are_not_user_activity(tmp_path):
    """review-ui-idle-hibernate: an automation run's prompt ([Vixi automation: …], its retry) and a workflow / teammate
    task (New task …, the report nudge) are control's, stored as 'user' rows (upstream rewrites source to api_server).
    The person's own answer in that chat still counts."""
    import sqlite3
    from hermes_cloud.activity import last_user_message_at

    db_path = tmp_path / "state.db"
    db = sqlite3.connect(db_path)
    db.executescript("""
        CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
    """)
    db.executemany("INSERT INTO sessions VALUES (?, 'api_server', 1, NULL)", [("chat",), ("vixiauto_r1",), ("task",)])
    rows = [
        ("chat", "user", "New task for you: tidy my inbox", 1000.0),
        ("vixiauto_r1", "user", "[Vixi automation: Digest · run r1] Trigger: schedule. Previous run: none.", 2000.0),
        ("vixiauto_r1", "user", "[Vixi automation retry 1] The previous attempt of this run stopped.", 2100.0),
        ("task", "user", "New task (via workflow): Report\n\nTask id: t1. When you finish, call report_to_owner.", 2200.0),
        ("task", "user", "You haven't reported the result of task t1 yet. Call report_to_owner now.", 2300.0),
    ]
    db.executemany("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)", rows)
    db.commit()
    assert last_user_message_at(db_path) == 1000.0
    db.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('vixiauto_r1', 'user', 'yes', 3000)")
    db.commit()
    db.close()
    assert last_user_message_at(db_path) == 3000.0


def test_a_message_from_another_chat_is_not_user_activity(tmp_path):
    """review-instance-fixes #8/#21: session_send stores '[Message from another of your chats (<sid>)] …' as a 'user' row in
    the target chat. It is the model's (often an automation's or a wake's), so it must neither hold the instance awake for
    the whole idle window, nor count as a machine-free request, nor title the chat or route its workspace."""
    import sqlite3
    from hermes_cloud.activity import is_machine_request, is_machine_text, last_user_message_at
    from hermes_cloud.hermes_plugin import title_prompt, workspaces
    from hermes_cloud.swarm.http import SESSION_PREFIX

    sent = SESSION_PREFIX.format(sid="vixiauto_x") + "here is the report"
    db_path = tmp_path / "state.db"
    db = sqlite3.connect(db_path)
    db.executescript("""
        CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
    """)
    db.executemany("INSERT INTO sessions VALUES (?, 'api_server', 1, NULL)", [("chat",), ("vixiauto_x",)])
    db.executemany("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)", [
        ("chat", "user", "hello", 1000.0),
        ("chat", "user", "[VIXI WAKE] check the deploy", 2002.0),
        ("vixiauto_x", "user", "[Vixi automation: daily · run r1] go", 2003.0),
        ("chat", "user", sent, 2004.0),
    ])
    db.commit()
    db.close()
    assert last_user_message_at(db_path) == 1000.0
    assert is_machine_text(sent) is True
    assert is_machine_request(json.dumps({"message": sent}).encode()) is True
    assert sent.startswith(title_prompt.MACHINE_PREFIXES) and workspaces.is_internal(sent)
    assert is_machine_text("[Message from me] hi") is False
