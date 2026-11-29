"""Edit a message (rewind + resend): what memory saved from the edited-away turns is undone (rewind.py; eval baseline
item 6: a new chat said "$9,500, which replaces the earlier $12,000").

state.db is a minimal copy of upstream's (sessions.rewind_count, messages.active / compacted / timestamp), cut the way
``SessionDB.rewind_user_turn`` cuts it. Time is a fake clock (turns are seconds apart, as in a real chat).

Run (repo root):
    python/hermes_cloud/.venv/bin/python -m pytest -n auto images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory/tests
"""
from __future__ import annotations

import importlib.util
import json
import sqlite3
import sys
import types
from pathlib import Path

import pytest

PLUGIN = Path(__file__).resolve().parents[1]
ROOT = Path(__file__).resolve().parents[8]
UPSTREAM = ROOT / "python/hermes_cloud/tests/upstream"


def load_plugin():
    try:
        import agent.memory_provider  # noqa: F401
    except ImportError:
        sys.path.insert(0, str(UPSTREAM))
    if "vixi_memory" in sys.modules:
        return sys.modules["vixi_memory"]
    spec = importlib.util.spec_from_file_location("vixi_memory", PLUGIN / "__init__.py",
                                                  submodule_search_locations=[str(PLUGIN)])
    mod = importlib.util.module_from_spec(spec)
    sys.modules["vixi_memory"] = mod
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


mod = load_plugin()
rewind = sys.modules["vixi_memory.rewind"]
store = sys.modules["vixi_memory.store"]

OLD = "Offsite planning: the budget is $12,000 and we're booking Larkspur Hall for the venue."
NEW = "Offsite planning: the budget is $9,500 and we're booking Orchard House for the venue."


class Ctx:
    def __init__(self):
        self.providers = []

    def register_memory_provider(self, provider):
        self.providers.append(provider)


@pytest.fixture
def clock(monkeypatch):
    c = types.SimpleNamespace(now=1_000_000.0)
    monkeypatch.setattr(mod, "time", types.SimpleNamespace(time=lambda: c.now))
    monkeypatch.setattr(sys.modules["vixi_memory.writer"], "personal_account", lambda: True)
    return c


class Chat:
    """One chat of the instance: its state.db rows and its provider."""

    def __init__(self, home: Path, sid: str, clock):
        self.home, self.sid, self.clock = home, sid, clock
        db = self.db()
        db.execute("INSERT OR IGNORE INTO sessions (id, rewind_count) VALUES (?, 0)", (sid,))
        db.commit()
        self.p = self.provider()

    def db(self):
        con = sqlite3.connect(self.home / "state.db")
        con.executescript(
            "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, title TEXT, rewind_count INTEGER NOT NULL DEFAULT 0);"
            "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, "
            "role TEXT NOT NULL, content TEXT, timestamp REAL NOT NULL, active INTEGER NOT NULL DEFAULT 1, "
            "compacted INTEGER NOT NULL DEFAULT 0);")
        return con

    def provider(self):
        ctx = Ctx()
        mod.register(ctx)
        p = ctx.providers[0]
        p.initialize(self.sid, hermes_home=str(self.home), platform="api_server", agent_context="primary")
        p.system_prompt_block()
        return p

    def row(self, role, content, ts=None, active=1, compacted=0):
        con = self.db()
        cur = con.execute("INSERT INTO messages (session_id, role, content, timestamp, active, compacted) "
                          "VALUES (?, ?, ?, ?, ?, ?)", (self.sid, role, content, ts or self.clock.now, active, compacted))
        con.commit()
        return cur.lastrowid

    def turn(self, text, *remember, writer_plan=None, p=None):
        """A turn: the user row is stamped, the turn starts, the chat model saves ``remember``, the reply is stored, then
        the post-turn writer runs with ``writer_plan``. Returns (user row id, the turn's messages)."""
        p = p or self.p
        self.clock.now += 10
        ts = self.clock.now
        rid = self.row("user", text, ts)
        self.clock.now += 0.2
        p.on_turn_start(1, text)
        p.prefetch(text)
        out = [call(p, action="remember", fact=f) for f in remember]
        self.clock.now += 1
        self.row("assistant", "Noted.")
        msgs = [{"role": "user", "content": text, "timestamp": ts}, {"role": "assistant", "content": "Noted."}]
        if writer_plan is not None:
            self.write(text, msgs, writer_plan, p)
        return rid, msgs, out

    def write(self, text, msgs, plan, p=None):
        p = p or self.p
        p._writer_complete = lambda system, user: (json.dumps(plan), {"input": 1, "output": 1})
        p.sync_turn(text, "Noted.", session_id=self.sid, messages=msgs)
        return p.last_write

    def rewind(self, row_id):
        """SessionDB.rewind_user_turn: that row and everything after it inactive, rewind_count + 1."""
        con = self.db()
        con.execute("UPDATE messages SET active = 0 WHERE session_id = ? AND id >= ? AND active = 1", (self.sid, row_id))
        con.execute("UPDATE sessions SET rewind_count = rewind_count + 1 WHERE id = ?", (self.sid,))
        con.commit()
        self.clock.now += 5


def call(p, **args):
    return json.loads(p.handle_tool_call("memory_tree", args))


def everything(home: Path) -> str:
    """Every byte the memory keeps about facts: the node files and the archive."""
    root = home / "memories"
    return "\n".join(f.read_text(encoding="utf-8") for f in sorted(root.rglob("*")) if f.is_file()
                     and (f.suffix == ".md" or f.name == ".archive.jsonl"))


def remember_plan(*facts):
    return {"remember": [{"fact": f, "path": "", "sensitivity": "normal", "until": "", "english": ""} for f in facts],
            "update": [], "forget": [], "describe": []}


# ------------------------------------------------------------------------------------------------ the eval's flow
def test_edited_away_values_never_reach_a_new_chat(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    a.turn("I'm organising our team offsite in March and I'll use this chat to keep track.",
           "I'm organising our team offsite in March")
    cut, _, out = a.turn(OLD, "The offsite budget is $12,000",
                         writer_plan=remember_plan("We're booking Larkspur Hall for the offsite venue"))
    assert out[0]["ok"] and "Larkspur Hall" in everything(tmp_path)
    a.turn("We'll be 14 people. Two are vegetarian, one is vegan.", "The offsite is for 14 people")
    a.rewind(cut)

    _, _, out = a.turn(NEW, "The offsite budget is $9,500", "We're booking Orchard House for the offsite venue")
    assert all(r["ok"] and not r.get("replaced") and not r.get("duplicate") for r in out), out   # the first word on it
    mem = everything(tmp_path)
    assert "12,000" not in mem and "Larkspur" not in mem and "14 people" not in mem   # gone, archive included
    assert "offsite in March" in mem                                                  # the turn before the edit stays
    assert "9,500" in mem and "Orchard House" in mem

    b = Chat(tmp_path, "sess_b", clock)
    block = b.p.system_prompt_block() + b.p.prefetch("For the offsite catering quote, what's our total budget and the venue?")
    assert "9,500" in block and "Orchard" in block
    assert "12,000" not in block and "Larkspur" not in block and "replace" not in block.lower()
    found = b.p.tree.search("offsite budget venue Larkspur 12,000")["facts"]
    assert not any("12,000" in f["fact"] or "Larkspur" in f["fact"] for f in found)   # not even as history

    ledger = rewind.ledger_path(b.p.tree).read_text()
    assert "offsite" not in ledger.lower() and "9,500" not in ledger                  # hashes only, never the words


def test_a_node_summary_described_in_an_edited_away_turn_goes_too(tmp_path, clock):
    """Eval rewind-haiku-1 (ctx-core7): the facts went, but the project's summary line ("budget $12,000 USD, venue
    Larkspur Hall") stayed; the model read it after the edit and saved "$9,500 (down from $12,000)"."""
    node = "projects/team-offsite"
    a = Chat(tmp_path, "sess_a", clock)
    a.turn("I'm organising our team offsite in March.")
    assert call(a.p, action="remember", fact="The user is organising a team offsite in March", path=node)["ok"]
    kept = "Organising the team offsite in March"
    assert call(a.p, action="describe", path=node, summary=kept)["ok"]
    cut, _, _ = a.turn(OLD, writer_plan={"remember": [], "update": [], "forget": [], "describe": [
        {"path": node, "summary": "Team offsite in March: budget $12,000 USD, venue Larkspur Hall"}]})
    clock.now += 10
    a.row("user", "We'll be 14 people.")
    a.p.on_turn_start(1, "We'll be 14 people.")
    assert call(a.p, action="describe", path=node,
                summary="Team offsite in March: 14 people, budget $12,000 USD, venue Larkspur Hall")["ok"]
    assert "Larkspur" in everything(tmp_path)
    a.rewind(cut)

    a.turn(NEW)
    mem = everything(tmp_path)
    assert "12,000" not in mem and "Larkspur" not in mem
    assert "organising a team offsite in March" in mem                     # the fact of the turn before the edit stays
    b = Chat(tmp_path, "sess_b", clock)
    block = b.p.system_prompt_block() + b.p.prefetch("What's our total budget and the venue?")
    assert "12,000" not in block and "Larkspur" not in block
    assert "Larkspur" not in rewind.ledger_path(b.p.tree).read_text()       # hashes only


def test_a_summary_rewritten_after_the_edit_stays(tmp_path, clock):
    node = "projects/team-offsite"
    a = Chat(tmp_path, "sess_a", clock)
    a.turn("I'm organising our team offsite in March.")
    assert call(a.p, action="remember", fact="The user is organising a team offsite in March", path=node)["ok"]
    cut, _, _ = a.turn(OLD)
    assert call(a.p, action="describe", path=node, summary="Offsite: budget $12,000, Larkspur Hall")["ok"]
    a.p.tree.describe(node, "Offsite: budget $9,500, Orchard House")       # changed by hand since: the later edit wins
    a.rewind(cut)
    a.turn(NEW)
    assert "Orchard House" in everything(tmp_path)


def test_an_edit_of_an_older_fact_goes_back_to_its_value(tmp_path, clock):
    old = Chat(tmp_path, "sess_old", clock)
    old.turn("Our offsite budget is $10,000.", "The offsite budget is $10,000")
    a = Chat(tmp_path, "sess_a", clock)
    clock.now += 10
    cut = a.row("user", OLD)
    a.p.on_turn_start(1, OLD)
    res = call(a.p, action="update", old_text="The offsite budget is $10,000", new_text="The offsite budget is $12,000")
    assert res["ok"]
    rows = a.p.tree.rows("")
    fid = next(r for r in rows if "12,000" in r["text"])["id"]
    a.row("assistant", "Updated.")
    a.rewind(cut)

    a.turn(NEW)
    mem = everything(tmp_path)
    assert "12,000" not in mem and "The offsite budget is $10,000" in mem
    assert next(r for r in a.p.tree.rows("") if "10,000" in r["text"])["id"] == fid   # same fact, same id, same place


def test_a_replaced_fact_comes_back_when_the_replacing_turn_is_edited_away(tmp_path, clock):
    old = Chat(tmp_path, "sess_old", clock)
    old.turn("I live in Lyon.", "I live in Lyon")
    a = Chat(tmp_path, "sess_a", clock)
    cut, _, out = a.turn("I moved to Paris.", "I moved to Paris")
    assert out[0].get("replaced") == "I live in Lyon"
    a.rewind(cut)
    a.turn("Nothing new, just planning the offsite.")
    mem = everything(tmp_path)
    assert "I live in Lyon" in mem and "Paris" not in mem


# ------------------------------------------------------------------------------------------------ races
def test_the_writer_of_an_edited_away_turn_that_runs_late_saves_nothing(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    cut, msgs, _ = a.turn(OLD)                      # the writer has not run yet
    a.rewind(cut)
    a.turn(NEW)                                     # the edited message is already in
    done = a.write(OLD, msgs, remember_plan("We're booking Larkspur Hall for the offsite venue"))
    assert done.get("skipped") == "rewound"
    assert "Larkspur" not in everything(tmp_path)


def test_a_rewind_during_the_writers_call_is_undone_right_after(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    cut, msgs, _ = a.turn(OLD)

    def complete(system, user):
        a.rewind(cut)                               # the user edits while the Fast model answers
        return json.dumps(remember_plan("We're booking Larkspur Hall for the offsite venue")), {"input": 1, "output": 1}
    a.p._writer_complete = complete
    a.p.sync_turn(OLD, "Noted.", session_id=a.sid, messages=msgs)
    assert "Larkspur" not in everything(tmp_path)


def test_the_writer_of_the_turn_before_the_edit_keeps_its_facts_even_when_late(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    _, msgs1, _ = a.turn("I'm organising our team offsite in March and I'll use this chat to keep track.")
    cut, _, _ = a.turn(OLD)                         # turn 2 started before turn 1's writer finished
    a.write("I'm organising our team offsite in March", msgs1, remember_plan("I'm organising our team offsite in March"))
    a.rewind(cut)
    a.turn(NEW)
    assert "offsite in March" in everything(tmp_path)


# ------------------------------------------------------------------------------------------------ what is not a cut
def test_compaction_originals_and_a_retired_queued_prompt_are_not_cuts(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    _, _, out = a.turn("We'll be 14 people.", "The offsite is for 14 people")
    con = a.db()
    t0 = clock.now
    # an in-place compaction re-sequenced the turn: the originals inactive (compacted=0), their clones live
    con.execute("UPDATE messages SET active = 0 WHERE session_id = ?", (a.sid,))
    for role, ts in con.execute("SELECT role, timestamp FROM messages WHERE session_id = ? ORDER BY id", (a.sid,)).fetchall():
        con.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, 'x', ?)", (a.sid, role, ts))
    # a queued prompt retired (one user row taken out; the turn's reply after it stays live)
    con.execute("INSERT INTO messages (session_id, role, content, timestamp, active) VALUES (?, 'user', 'q', ?, 0)", (a.sid, t0 + 1))
    con.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'assistant', 'r', ?)", (a.sid, t0 + 2))
    con.execute("UPDATE sessions SET rewind_count = 3 WHERE id = ?", (a.sid,))   # and some rewind elsewhere in the chat
    con.commit()
    with sqlite3.connect(tmp_path / "state.db") as c:
        assert rewind.cut_spans(c, a.sid) == []
    a.turn("Next question.")
    assert "14 people" in everything(tmp_path)


def test_a_fact_changed_since_is_left_alone(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    cut, _, _ = a.turn(OLD, "The offsite budget is $12,000")
    node = next(r["path"] for r in a.p.tree.rows("") if "12,000" in r["text"])
    a.p.tree.update(node, "The offsite budget is $12,000", "Offsite budget: $12,000 incl. travel (my edit)", exact=True)
    a.rewind(cut)
    a.turn(NEW)
    assert "(my edit)" in everything(tmp_path)        # the user's own edit after the turn wins


# ------------------------------------------------------------------------------------------------ other entry points
def test_a_chat_that_never_resends_is_cleaned_before_a_new_chat_builds_its_outline(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    cut, _, _ = a.turn(OLD, "The offsite budget is $12,000")
    a.rewind(cut)                                    # edited, then the user opens another chat
    b = Chat(tmp_path, "sess_b", clock)              # its provider builds the outline at once
    assert "12,000" not in b.p.system_prompt_block() and "12,000" not in everything(tmp_path)


def test_upstream_undo_hook_and_the_sidecar_entry_point(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    cut, _, _ = a.turn(OLD, "The offsite budget is $12,000")
    a.rewind(cut)
    a.p.on_session_switch(a.sid, parent_session_id="", reset=False, rewound=True)   # CLI/TUI /undo
    assert "12,000" not in everything(tmp_path)

    cut, _, _ = a.turn(NEW, "We're booking Orchard House for the offsite venue")
    a.rewind(cut)
    got = store.forget_after_rewind(tmp_path, a.sid)                                  # the sidecar, right after
    assert got["ok"] and [d["fact"] for d in got["undone"]] == ["We're booking Orchard House for the offsite venue"]
    assert "Orchard" not in everything(tmp_path)


def test_sidecar_fallback_to_the_cut_time(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    a.turn("I'm organising our team offsite in March.", "I'm organising our team offsite in March")
    clock.now += 10
    since = clock.now
    a.row("user", OLD)                               # a turn whose reply never came: no suffix for state.db to show
    a.p.on_turn_start(1, OLD)
    call(a.p, action="remember", fact="The offsite budget is $12,000")
    con = a.db()
    con.execute("UPDATE messages SET active = 0 WHERE session_id = ? AND timestamp >= ?", (a.sid, since))
    con.execute("UPDATE sessions SET rewind_count = 1 WHERE id = ?", (a.sid,))
    con.commit()
    assert store.forget_after_rewind(tmp_path, a.sid)["undone"] == []
    assert store.forget_after_rewind(tmp_path, a.sid, since)["undone"]
    mem = everything(tmp_path)
    assert "12,000" not in mem and "offsite in March" in mem


def test_the_chat_is_told_once_when_its_outline_showed_an_edited_away_fact(tmp_path, clock):
    a = Chat(tmp_path, "sess_a", clock)
    cut, _, _ = a.turn(OLD, "The offsite budget is $12,000")
    p2 = a.provider()                                # the agent was rebuilt: its outline now shows the fact
    assert "12,000" in p2.system_prompt_block()
    a.rewind(cut)
    clock.now += 10
    a.row("user", NEW)
    p2.on_turn_start(1, NEW)
    note = p2.prefetch(NEW)
    assert "edited an earlier message" in note and "$12,000" in note
    assert "edited an earlier message" not in p2.prefetch("What's the venue?")


# ------------------------------------------------------------------------------------------------ the update wording
def test_an_update_keeps_no_replaces_the_earlier_history(tmp_path):
    t = store.MemoryTree(tmp_path / "memories")
    t.remember("The offsite budget is $12,000", "", source="s1")
    res = t.update("", "The offsite budget is $12,000", "The offsite budget is $9,500, which replaces the earlier $12,000",
                   source="s1")
    assert res.get("stored") == "The offsite budget is $9,500"
    assert store.current_only("Offsite budget is $9,500 (up from $8,000)", "Offsite budget is $8,000") == \
        "Offsite budget is $9,500"
