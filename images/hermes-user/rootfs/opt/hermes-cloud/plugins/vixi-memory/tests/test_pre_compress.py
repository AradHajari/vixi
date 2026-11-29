"""CON-2 in the vixi-memory plugin: the deterministic task-state digest (digest.py), on_pre_compress (saves the digest
of a multi-turn plan chat to projects/<chat>, always returns "" so upstream keeps prepare_ahead on), preferences_brief
and the agent.vixi_context binding in register().

Run (repo root; the vendored upstream MemoryProvider ABC comes from python/hermes_cloud/tests/upstream):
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
    """The plugin as the gateway loads it: a package (relative imports), under the name test_vixi_memory uses."""
    try:
        import agent.memory_provider  # noqa: F401  (the real hermes tree, when present)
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
digest = sys.modules["vixi_memory.digest"]


class Ctx:
    def __init__(self):
        self.providers = []

    def register_memory_provider(self, provider):
        self.providers.append(provider)


@pytest.fixture
def no_context_module(monkeypatch):
    """No agent.vixi_context (an image without patch p32)."""
    import agent
    monkeypatch.delitem(sys.modules, "agent.vixi_context", raising=False)
    monkeypatch.delattr(agent, "vixi_context", raising=False)


@pytest.fixture
def vixi_context(monkeypatch):
    """A stub of the lane lead's agent/vixi_context.py contract: bind(name, fn)."""
    import agent
    stub = types.ModuleType("agent.vixi_context")
    stub.bound = {}
    stub.bind = lambda name, fn: stub.bound.__setitem__(name, fn)
    monkeypatch.setitem(sys.modules, "agent.vixi_context", stub)
    monkeypatch.setattr(agent, "vixi_context", stub, raising=False)
    return stub


@pytest.fixture
def writer_on(monkeypatch):
    monkeypatch.setattr(sys.modules["vixi_memory.writer"], "personal_account", lambda: True)


def make_provider(home, session="sess_42", **kw):
    ctx = Ctx()
    mod.register(ctx)
    p = ctx.providers[0]
    p.initialize(session, hermes_home=str(home), platform="api_server", agent_context=kw.pop("agent_context", "primary"), **kw)
    return p


def user(text, **extra):
    return {"role": "user", "content": text, **extra}


def assistant(text="", calls=None):
    m = {"role": "assistant", "content": text}
    if calls:
        m["tool_calls"] = calls
    return m


def todo_call(cid, todos, revision):
    return [assistant("", [{"id": cid, "type": "function", "function": {"name": "todo_list", "arguments": "{}"}}]),
            {"role": "tool", "tool_call_id": cid,
             "content": json.dumps({"todos": todos, "revision": revision, "summary": {"total": len(todos)}})}]


TODOS = [{"id": "1", "content": "Research hotels", "status": "completed"},
         {"id": "2", "content": "Draft the itinerary", "status": "in_progress"},
         {"id": "3", "content": "Book the flights", "status": "pending"},
         {"id": "4", "content": "Dropped idea", "status": "cancelled"}]


def trip_chat(final="Great. Now draft the day-by-day itinerary and save it to ~/trips/lisbon.md."):
    return [
        {"role": "system", "content": "You are Vixi."},
        user("Plan a 4-day trip to Lisbon for me and Dana in March. The budget must be at most $1500. "
             "The hotel must be in Alfama. Never book flights before 9am."),
        *todo_call("c1", TODOS, 3),
        assistant("Here is a first plan."),
        user("[VIXI WAKE] Reminder you set: check the budget of $999 for zanzibar"),
        user("The background subagents you started have finished; their results are in the message above. "
             "Now give the user the final, merged answer to what they asked."),
        user("[ASYNC DELEGATION BATCH COMPLETE — b1] helper found quokka hostels"),
        assistant("Merged answer."),
        user("Actually, change the budget to $2000 and the hotel should be in Baixa instead of Alfama."),
        assistant("Updated."),
        user("[VIXI RESUME] The gateway restarted; continue the narwhal task."),
        user(final + "\n\n[Your active task list was preserved across context compression]\n"
             "- [>] 2. Draft the itinerary (in_progress)"),
        assistant("On it."),
        user("ok"),
    ]


# ------------------------------------------------------------------------------------------------------- the digest
def test_latest_value_wins_after_a_correction(no_context_module):
    out = mod.task_digest(trip_chat(), "sess_42")
    assert "$2000" in out and "Baixa" in out and "(changed)" in out
    assert "$1500" not in out and "Alfama." not in out.split("Decisions")[0]    # the replaced budget and hotel are gone
    assert "Never book flights before 9am" in out                              # an unrelated constraint stays
    assert out.startswith("Open goal: Great. Now draft the day-by-day itinerary")   # "ok" is not a goal


def test_machine_rows_and_scaffolding_are_never_quoted(no_context_module):
    msgs = trip_chat() + [
        user("[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted: the walrus budget"),
        user("[System: Your previous response was truncated. platypus]"),
        user("New task from the owner: compile the yak report. Call report_to_owner when done."),
        user("[Message from another of your chats (s9)] the ibex numbers"),
        user("hidden notice about the okapi", display_kind="hidden"),
    ]
    out = mod.task_digest(msgs)
    for word in ("zanzibar", "$999", "merged answer", "quokka", "narwhal", "walrus", "platypus", "yak", "ibex",
                 "okapi", "VIXI", "subagents", "active task list"):
        assert word.lower() not in out.lower(), word
    st = digest.analyze(msgs)
    assert st.user_turns == 4          # the three real requests and "ok"


def test_a_steer_is_the_persons_words(no_context_module):
    steer = ("[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool "
             "output and not a new delivery when replayed from conversation history]\nActually, switch the flight to "
             "TAP instead of Ryanair.\n[/OUT-OF-BAND USER MESSAGE]")
    out = mod.task_digest([user("Book me a flight to Lisbon on Ryanair."), user(steer)])
    assert "switch the flight to TAP" in out and "OUT-OF-BAND" not in out


def test_a_change_drops_only_what_it_replaces(no_context_module):
    out = mod.task_digest([
        user("Never book flights before 9am. No more than 3 hotels to compare. At most 4 people in the group."),
        user("Fly with Ryanair. The deadline is Thursday."),
        user("Switch the flight to TAP instead. Actually make it 5 days instead of 4. The deadline is now Friday."),
    ])
    keep, changed = out.split("Decisions / latest values:")
    assert "Never book flights before 9am" in keep and "No more than 3 hotels" in keep and "At most 4 people" in keep
    assert "Ryanair" not in out and "Thursday" not in out
    assert "Switch the flight to TAP" in changed and "deadline is now Friday" in changed and "5 days" in changed


def test_bound_is_machine_text_is_used(vixi_context):
    vixi_context.is_machine_text = lambda t: isinstance(t, str) and t.startswith("[CUSTOM ROW]")
    out = mod.task_digest([user("Find me a dentist in Montreal."), user("[CUSTOM ROW] look for a vet in Laval")])
    assert "dentist" in out and "vet" not in out


def test_plan_is_counted_from_the_newest_todo_result(no_context_module):
    msgs = trip_chat()
    out = mod.task_digest(msgs)
    assert "Plan: 1/3 done (rev 3)" in out                       # cancelled items are not counted
    assert "[>] 2. Draft the itinerary" in out and "[ ] 3. Book the flights" in out and "Dropped idea" not in out
    newer = [dict(t, status="completed") if t["id"] == "2" else t for t in TODOS]
    out2 = mod.task_digest(msgs + todo_call("c2", newer, 4))
    assert "Plan: 2/3 done (rev 4)" in out2 and "Draft the itinerary" not in out2
    # after a compaction only the snapshot is left: its open items
    carried = [m for m in msgs if m.get("role") != "tool"]
    assert "Plan (open items carried over). Open: [>] 2. Draft the itinerary" in mod.task_digest(carried)
    assert digest.analyze([user("hi"), user("what is 2+2")]).plan is None


def test_identifiers_newest_first_and_the_replaced_one_dropped(no_context_module):
    msgs = [user("The order number is 48213-AX, see https://shop.example.com/orders/48213 and src/app/main.tsx."),
            user("Check commit 9f3c2ab1 and /var/log/app/error.log too."),
            user("Sorry, not ticket ABC-1234 but ABC-1240.")]
    out = mod.task_digest(msgs)
    ids = out.split("Identifiers: ", 1)[1]
    assert ids.index("ABC-1240") < ids.index("9f3c2ab1") < ids.index("https://shop.example.com/orders/48213")
    assert "/var/log/app/error.log" in ids and "src/app/main.tsx" in ids and "48213-AX" in ids
    assert "ABC-1234" not in ids


def test_digest_is_bounded_and_never_carries_a_secret(no_context_module):
    secrets = ["sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX1234", "AKIAIOSFODNN7EXAMPLE", "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
               "hunter2hunter2", "3f9a1c2b4d5e6f708192a3b4c5d6e7f8091a2b3c", "xoxb-1234567890-abcdefghij",
               "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
               "4111 1111 1111 1111", "tok_live_secret_value_123"]
    msgs = [user(f"Step {i}: you must never skip the {i}th audit of the payroll export and the deadline is day {i}. "
                 f"Actually change the report format {i} to PDF instead of CSV {i}. See https://example.com/r/{i}. " * 3)
            for i in range(30)]
    msgs.append(user(f"My OpenAI key is {secrets[0]} and the AWS one {secrets[1]}; github token: {secrets[2]}. "
                     f"Password is {secrets[3]}. The api key 0x {secrets[4]} works. Slack {secrets[5]} and jwt "
                     f"{secrets[6]}. Card {secrets[7]}. Link https://api.example.com/v1?token={secrets[8]}&x=1 "
                     f"Now must finish the payroll audit by Friday."))
    msgs += todo_call("c9", [{"id": str(i), "content": f"Audit part {i} with {secrets[0]}", "status": "pending"}
                             for i in range(20)], 7)
    out = mod.task_digest(msgs, "s")
    assert 0 < len(out) <= 1200
    for s in secrets:
        assert s not in out, s
    assert "Open goal:" in out and "Plan: 0/20 done (rev 7)" in out
    st = digest.analyze(msgs)
    line = digest.store_line(st)
    assert len(line) <= 400 and line.startswith("Task state:") and all(s not in line for s in secrets)
    assert "[redacted]" not in line


def test_digest_never_raises_and_is_empty_without_user_words(no_context_module):
    assert mod.task_digest([]) == "" and mod.task_digest(None) == ""
    assert mod.task_digest([{"role": "user", "content": None}, "junk", {"role": "tool", "content": "{bad json"}]) == ""
    assert mod.task_digest([user([{"type": "text", "text": "Plan my move to Berlin"}, {"type": "image_url"}])]) \
        == "Open goal: Plan my move to Berlin"


# --------------------------------------------------------------------------------------------------- on_pre_compress
def _digests(p, node):
    rows = p.tree.rows(node)
    return [r for r in rows if r["text"].startswith("Task state:")]


def test_on_pre_compress_returns_empty_and_saves_a_plan_chat(tmp_path, writer_on, no_context_module):
    p = make_provider(tmp_path, session_title="Lisbon trip planning")
    assert p.on_pre_compress(trip_chat()) == ""          # never context for upstream (prepare_ahead stays on)
    assert p.last_digest["saved"] and p.last_digest["path"] == "projects/lisbon-trip-planning"
    rows = _digests(p, "projects/lisbon-trip-planning")
    assert len(rows) == 1 and rows[0]["source"] == "sess_42" and "$2000" in rows[0]["text"] and len(rows[0]["text"]) <= 400
    assert not rows[0]["user_edited"]                     # an idle project is still archived as a whole
    assert "Summary: Lisbon trip planning\n" in p.tree.read("projects/lisbon-trip-planning")["content"]
    # the next compaction replaces this chat's digest in place (same fact id), it never adds a second one
    msgs = trip_chat() + [user("Change the budget to $2500 please."), *todo_call("c3", TODOS[:1], 9)]
    assert p.on_pre_compress(msgs) == ""
    again = _digests(p, "projects/lisbon-trip-planning")
    assert len(again) == 1 and "$2500" in again[0]["text"] and "$2000" not in again[0]["text"]
    assert again[0]["id"] == rows[0]["id"]
    # a later compaction sees only the summary and the tail: the chat's note is still kept current, in the same node
    tail = [user("[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted ..."),
            user("Now move the museum day to Sunday instead of Saturday."), *todo_call("c4", TODOS[:2], 10)]
    assert p.on_pre_compress(tail) == "" and p.last_digest["saved"]
    latest = _digests(p, "projects/lisbon-trip-planning")
    assert len(latest) == 1 and "Sunday" in latest[0]["text"]
    # another chat with the same title keeps its own digest beside it
    q = make_provider(tmp_path, session="sess_77", session_title="Lisbon trip planning")
    assert q.on_pre_compress(trip_chat()) == ""
    assert sorted(r["source"] for r in _digests(q, "projects/lisbon-trip-planning")) == ["sess_42", "sess_77"]


def test_on_pre_compress_saves_nothing_for_a_short_or_planless_chat(tmp_path, writer_on, no_context_module):
    p = make_provider(tmp_path)
    two_turns = [user("Plan a trip to Rome."), *todo_call("c1", TODOS, 1), user("Make it 5 days instead of 4.")]
    assert p.on_pre_compress(two_turns) == "" and not p.last_digest["saved"]
    no_plan = [user(f"Question {i} about the Rome trip, must be cheap.") for i in range(5)]
    assert p.on_pre_compress(no_plan) == "" and not p.last_digest["saved"]
    machine_padded = [user("Plan a trip to Rome."), *todo_call("c1", TODOS, 1), user("[VIXI WAKE] tick"),
                      user("[VIXI RESUME] go"), user("Make it 5 days.")]
    assert p.on_pre_compress(machine_padded) == "" and not p.last_digest["saved"]   # 2 real turns, not 4
    assert not [n for n in p.tree.rows() if n["path"].startswith("projects/")]


def test_on_pre_compress_node_from_first_request_and_state_db_title(tmp_path, writer_on, no_context_module):
    p = make_provider(tmp_path, session="s_db")
    db = sqlite3.connect(tmp_path / "state.db")
    db.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT)")
    db.execute("INSERT INTO sessions VALUES ('s_db', 'Kitchen renovation quotes')")
    db.commit()
    db.close()
    assert p.on_pre_compress(trip_chat()) == "" and p.last_digest["path"] == "projects/kitchen-renovation-quotes"
    q = make_provider(tmp_path, session="s_untitled")
    assert q.on_pre_compress(trip_chat()) == ""
    assert q.last_digest["path"] == "projects/plan-4-day-trip-lisbon"       # the first real request's words
    # an effort the model already keeps under projects/ (its words all in the title) is reused
    r = make_provider(tmp_path, session="s_job", session_title="My job search in Berlin")
    r.tree.remember("Applied to Acme on 2026-11-02", "projects/job-search", source="s_old")
    chat = [user("Help me with my job search in Berlin."), *todo_call("c1", TODOS, 1), user("Add Zalando."),
            user("Also never apply to agencies.")]
    assert r.on_pre_compress(chat) == "" and r.last_digest["path"] == "projects/job-search"


def test_on_pre_compress_fail_soft_and_off_for_helpers(tmp_path, writer_on, no_context_module, monkeypatch):
    helper = make_provider(tmp_path, agent_context="subagent")
    assert helper.on_pre_compress(trip_chat()) == "" and helper.last_digest == {"saved": False, "why": "off"}
    p = make_provider(tmp_path)

    def boom(*a, **k):
        raise OSError("disk full")
    monkeypatch.setattr(mod, "put_digest", boom)
    assert p.on_pre_compress(trip_chat()) == "" and "disk full" in p.last_digest["error"]
    assert p.on_pre_compress([]) == "" and p.on_pre_compress(None) == ""


def test_on_pre_compress_off_without_a_personal_account(tmp_path, no_context_module, monkeypatch):
    monkeypatch.setattr(sys.modules["vixi_memory.writer"], "personal_account", lambda: False)
    p = make_provider(tmp_path)
    assert p.on_pre_compress(trip_chat()) == "" and not p.last_digest["saved"]


def test_the_manager_still_gets_no_provider_context(tmp_path, writer_on, no_context_module):
    """Through upstream's MemoryManager (v1 provider call shape) the combined pre-compress context stays empty."""
    try:
        from agent.memory_manager import MemoryManager  # the real hermes tree only
    except ImportError:
        pytest.skip("no upstream MemoryManager in the vendored ABC")
    mm = MemoryManager()
    p = make_provider(tmp_path)
    mm.add_provider(p)
    assert mm.on_pre_compress(trip_chat()) == ""


# ------------------------------------------------------------------------------------------------ preferences_brief
def call(p, **args):
    return json.loads(p.handle_tool_call("memory_tree", args))


def test_preferences_brief(tmp_path, no_context_module):
    assert mod.preferences_brief(home=tmp_path) == ""            # nothing remembered
    p = make_provider(tmp_path)
    assert call(p, action="remember", fact="I prefer metric units", path="preferences")["ok"]
    assert call(p, action="remember", fact="Likes window seats on flights", path="preferences/travel")["ok"]
    assert call(p, action="remember", fact="I want answers short and in bullet points", path="preferences")["ok"]
    assert call(p, action="remember", fact="Prefers the pharmacy on King St for my insulin", path="preferences/health",
                sensitivity="sensitive")["ok"]
    assert call(p, action="remember", fact="Lives in Montreal", path="about")["ok"]
    brief = mod.preferences_brief()                               # the home the provider was bound to
    assert brief == mod.preferences_brief(home=tmp_path) and len(brief) <= 600
    assert "metric units" in brief and "window seats" in brief and "bullet points" in brief
    assert "insulin" not in brief and "Montreal" not in brief     # sensitive left out; only preferences/*
    for i in range(40):
        call(p, action="remember", fact=f"Prefers brand number {i} of sparkling water for the office fridge",
             path=f"preferences/drinks{i % 4}")
    big = mod.preferences_brief()
    assert 0 < len(big) <= 600 and big.startswith("The person's standing preferences")
    assert 0 < len(mod.preferences_brief(200)) <= 200
    assert mod.preferences_brief(home=tmp_path / "nowhere") == ""


# ---------------------------------------------------------------------------------------------------------- binding
def test_register_binds_both_names(vixi_context):
    ctx = Ctx()
    mod.register(ctx)
    assert len(ctx.providers) == 1
    assert set(vixi_context.bound) == {"task_digest", "preferences_brief"}
    assert vixi_context.bound["task_digest"](trip_chat(), "sess_42").startswith("Open goal:")
    assert isinstance(vixi_context.bound["preferences_brief"](), str)


def test_register_without_vixi_context_still_registers(no_context_module):
    ctx = Ctx()
    mod.register(ctx)
    assert len(ctx.providers) == 1 and mod.bind_context_hooks() is False


def test_register_survives_a_broken_bind(monkeypatch, vixi_context):
    def bad(name, fn):
        raise RuntimeError("contract changed")
    vixi_context.bind = bad
    ctx = Ctx()
    mod.register(ctx)
    assert len(ctx.providers) == 1 and mod.bind_context_hooks() is False
