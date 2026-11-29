"""HLP-2 (docs/handoffs/context/DESIGN.md): a helper's context pack names the person's real request (never a Vixi or
upstream machine row), and a re-dispatched helper (``resume_of``) gets past upstream's route gate and continues from
where its predecessor stopped (bounded WHERE YOU LEFT OFF block)."""
from __future__ import annotations

import importlib.util
import json
import shutil
import sqlite3
import sys
from pathlib import Path

import pytest

from hermes_cloud import activity, delegation
from hermes_cloud.hermes_plugin import delegation_ext as dx
from hermes_cloud.swarm import watcher

from test_delegation_ext import Agent, Child, FakeStore, env  # noqa: F401 - the shared fixture

ROOT = Path(__file__).resolve().parents[3]
PATCHES = ROOT / "images/hermes-user/patches"
PKG = Path(activity.__file__).resolve().parent
REAL = "Compare the pricing pages of Linear, Jira and Asana and tell me which is cheapest for 12 people"


def _history() -> list[dict]:
    return [{"role": "user", "content": REAL},
            {"role": "assistant", "content": "I'll send helpers to read each page."},
            {"role": "user", "content": "[ASYNC DELEGATION BATCH COMPLETE — d1]\nA background fan-out ... x" * 40},
            {"role": "user", "content": delegation.PROMPT + " merge them"},
            {"role": "assistant", "content": "Linear is cheapest so far; checking Asana again."},
            {"role": "user", "content": "[VIXI WAKE] The wake-up w3 fired: re-check Asana"},
            {"role": "user", "content": "[VIXI RESUME] Vixi restarted while helpers were working on run run_x"},
            {"role": "user", "content": "the injected notice", "display_kind": "internal_notification"}]


def test_machine_rows_are_neither_the_request_nor_turns():
    req, recent = dx.recent_turns(_history())
    assert req == REAL
    assert [r for r, _ in recent] == ["user", "assistant", "assistant"]
    assert not any(t.startswith(("[VIXI", "[ASYNC", "The background subagents")) for _, t in recent)


def test_a_pack_built_on_a_wake_turn_shows_the_real_request(env):
    long_real = REAL + " " + "and keep the per-seat price, annual discount and free tier for each." * 40
    parent = Agent("root-1", messages=[{"role": "user", "content": long_real},
                                       {"role": "user", "content": "[VIXI WAKE] The wake-up w1 fired"}])
    assert dx.prepare(parent, [{"goal": "Read Asana pricing"}]) is None
    c = Child("child-0", "sa-0-w")
    dx.child_built(parent, c, {"goal": "Read Asana pricing"})
    goal = dx.child_started(c, parent, "Read Asana pricing")
    assert "The user's request in the main chat: " + long_real[:1999] + "…" in goal   # 2,000 chars now, not 800
    assert "[VIXI WAKE]" not in goal


def test_a_todo_snapshot_folded_into_the_request_is_not_the_persons_words():
    row = {"role": "user", "content": REAL + "\n\n" + dx.TODO_SNAPSHOT_HEADER + "\n- [>] 1. Read pages (in_progress)"}
    assert dx.recent_turns([row])[0] == REAL


def test_the_gateway_loads_activity_by_path(monkeypatch, tmp_path):
    """The gateway has no hermes_cloud package: the sidecar's activity.py is the one rule, loaded by path, with the
    merge prompt read from delegation.py without importing it (httpx, the plugin)."""
    site = tmp_path / "venv/lib/python3.12/site-packages/hermes_cloud"
    site.mkdir(parents=True)
    for name in ("activity.py", "delegation.py"):
        shutil.copy(PKG / name, site / name)
    monkeypatch.setenv("HERMES_CLOUD_ROOT", str(tmp_path))
    monkeypatch.setitem(sys.modules, "hermes_cloud.activity", None)   # import fails, as in the gateway
    for k in ("vixi_sidecar", "vixi_sidecar.activity", "vixi_sidecar.delegation"):
        monkeypatch.delitem(sys.modules, k, raising=False)
    monkeypatch.setattr(dx, "_MACHINE", [])
    fn = dx._machine_text()
    assert fn is not None and fn is not activity.is_machine_text
    assert fn("[VIXI WAKE] x") and fn(delegation.PROMPT) and fn("[Vixi automation: daily · run 1] go")
    assert fn("New task t1: do x. report_to_owner when done") and not fn("New task for you, Vixi")
    assert not fn(REAL)


def test_resume_of_is_a_core_owned_task_field():
    spec = importlib.util.spec_from_file_location("vixi_swarm_r", PATCHES / "vixi_swarm.py")
    vs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vs)
    assert vs.TASK_FIELDS["resume_of"]["type"] == "string"
    # p08 makes TASK_FIELDS reserved (core-owned) in upstream's route gate: frozenset(...) | frozenset(TASK_FIELDS)
    assert {"node", "board_item", "budget_usd", "timeout_s", "resume_of"} <= set(vs.TASK_FIELDS)


def _state_db(home: Path, sid: str, rows: list[tuple[str, str, str | None]]) -> None:
    con = sqlite3.connect(home / "state.db")
    con.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, "
                "tool_name TEXT)")
    con.executemany("INSERT INTO messages (session_id, role, content, tool_name) VALUES (?,?,?,?)",
                    [(sid, r, c, t) for r, c, t in rows])
    con.commit()
    con.close()


class ResumeStore(FakeStore):
    def get_run(self, run_id):
        return {"run": {"id": run_id},
                "members": [{"id": "sa-old", "session_id": "child-old", "status": "interrupted", "board_item": "b2",
                             "step": "web_extract https://asana.com/pricing", "summary": None}],
                "board": [{"id": "b2", "title": "Asana pricing", "status": "doing", "owner": "sa-old",
                           "notes": [{"by": "sa-old", "text": "opened pricing page"},
                                     {"by": "sa-old", "text": "Starter $10.99/seat, Advanced $24.99/seat " + "x" * 900}]}]}


def test_a_resumed_helper_starts_where_its_predecessor_stopped(env):
    st = ResumeStore()
    dx.set_store(st)
    _state_db(env.tmp, "child-old", [("user", "Read Asana pricing", None),
                                     ("assistant", "Opening the pricing page now.", None),
                                     ("tool", "PRICING " + "y" * 9000 + " Enterprise: contact sales", "web_extract"),
                                     ("assistant", "Starter is $10.99 per seat. Next: the annual discount. " * 60, None)])
    parent = Agent("root-1", messages=[{"role": "user", "content": REAL}])
    task = {"goal": "Read Asana pricing", "board_item": "b2", "resume_of": "sa-old"}
    assert dx.prepare(parent, [task]) is None and task["resume_of"] == "sa-old"
    c = Child("child-new", "sa-new")
    dx.child_built(parent, c, task)
    goal = dx.child_started(c, parent, "Read Asana pricing")
    block = goal[goal.index("WHERE YOU LEFT OFF"):goal.index("YOUR TASK:")]
    assert "you continue helper sa-old" in block and "Its last step: web_extract https://asana.com/pricing" in block
    assert "Starter $10.99/seat" in block and "opened pricing page" in block
    assert "Its last words: Starter is $10.99 per seat." in block and "Enterprise: contact sales" in block
    assert len(block) <= dx.RESUME_MAX_CHARS + 2
    plain = Child("child-plain", "sa-plain")
    dx.child_built(parent, plain, {"goal": "Read Jira pricing"})
    assert "WHERE YOU LEFT OFF" not in dx.child_started(plain, parent, "Read Jira pricing")


def test_resume_block_without_a_state_db_uses_what_the_store_knows(env):
    dx.set_store(ResumeStore())
    m = dx.Member(member_id="sa-new", run=dx.Run(root_session="root-1", run_id="run_x"), goal="g", resume_of="sa-old")
    text = dx.where_you_left_off(m, home=env.tmp)
    assert "Its last step" in text and "Board item b2 (doing)" in text and "Its last words" not in text
    m.resume_of = "sa-unknown"
    dx.set_store(FakeStore())
    assert dx.where_you_left_off(m, home=env.tmp) == ""


def test_the_resume_prompt_lists_each_helpers_last_progress_note():
    board = ResumeStore().get_run("run_x")["board"]
    text = watcher.resume_prompt({"id": "run_x", "title": "Pricing"},
                                 [{"id": "sa-old", "goal": "Read Asana pricing", "board_item": "b2", "step": "web_extract"}],
                                 board)
    line = next(ln for ln in text.splitlines() if ln.startswith("- sa-old"))
    assert "last progress note: Starter $10.99/seat, Advanced $24.99/seat" in line and len(line) < 700
    assert "resume_of set to the member id above" in text


def test_helpers_are_asked_for_progress_notes():
    assert "progress note" in dx.COORDINATION and "picks your work back up" in dx.COORDINATION
    assert json.dumps(dx.COORDINATION)
