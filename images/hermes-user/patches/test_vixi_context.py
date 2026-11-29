"""Patch p32 (agent/vixi_context.py): context handling in long chats and long tasks, against the real upstream tree.

    HERMES_UPSTREAM_TREE=<hermes-agent v0.23 tree with its .venv> python -m pytest images/hermes-user/patches/test_vixi_context.py

The behaviour tests clone the tree (APFS clonefile where available), apply p32 to the clone, and run
``vixi_context_drive.py`` inside it with the tree's own venv: upstream's real ContextCompressor, prepared-compaction
worker, compaction commit, SessionDB and AIAgent todo hydration; only the summariser's model call is a fake that records
the prompt. Without a tree (default: the desktop runtime pack) they skip; the pure tests below always run.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import install  # noqa: E402
import p32_vixi_context as p32  # noqa: E402
import vixi_context as vc  # noqa: E402

RUNTIME = Path.home() / "Library/Application Support/Tavix/node/runtime"
_RUNTIME_TREES = sorted(RUNTIME.glob("0.23.*/vixi-runtime/hermes")) if RUNTIME.is_dir() else []
TREE = Path(os.environ.get("HERMES_UPSTREAM_TREE") or (_RUNTIME_TREES[-1] if _RUNTIME_TREES else "/nonexistent"))
PY = TREE / ".venv/bin/python"


# ------------------------------------------------------------------------------------------------ pure
def test_registered_in_the_harness():
    assert install.MODULES["vixi_context.py"] == "agent/vixi_context.py"
    for rel in (p32.CC, p32.WIN, p32.CONV, p32.RUN):
        assert rel in install.PATCHED


def test_machine_rows():
    assert vc.is_machine_row({"role": "user", "content": "[VIXI WAKE] check it"})
    assert vc.is_machine_row({"role": "user", "content": "hi", "display_kind": "internal_notification"})
    assert vc.is_machine_row({"role": "user", "content": [{"type": "text", "text": "[VIXI RESUME] go on"}]})
    assert not vc.is_machine_row({"role": "user", "content": "hi", "display_kind": "steer"})
    assert not vc.is_machine_row({"role": "assistant", "content": "[VIXI WAKE]"})
    assert not vc.is_machine_text("I said [VIXI WAKE] earlier")


def test_pinned_blocks_are_not_the_users_words():
    text = f"please continue\n\n{vc.TODO_HEADER}\n- [ ] 1. step\n\n{vc.LIVE_HEADER}\nhelper h1 running"
    assert vc.strip_pinned(text) == "please continue"
    assert vc.strip_pinned("just words") == "just words"


def test_prune_stub_keeps_the_head_and_a_way_back():
    page = json.dumps({"results": [{"url": "https://a.example/x", "content": "Opening line with the key price $19. " * 200}]})
    base = "[web_extract] https://a.example/x (7,600 chars)"
    stub = vc.prune_stub("web_extract", json.dumps({"urls": ["https://a.example/x"]}), page, base)
    note = vc.STUB_NOTE.format(total=len(page))
    assert stub.startswith(base + "\n" + note + "\nOpening line with the key price $19.")
    assert len(stub) < 1_200 and vc.is_vixi_stub(stub)
    assert "Recover: web_extract the same URL again" in stub and stub.endswith(vc.STUB_RECOVER_WHEN + "]")
    assert vc.prune_stub("read_file", json.dumps({"path": "/w/a.py"}), "x" * 5000, "[read_file] /w/a.py").count(
        "read_file(path='/w/a.py')") == 1
    assert vc.prune_stub("web_extract", "{}", "short", base) == base                     # small results: upstream's stub
    assert vc.prune_stub("skill_view", "{}", "x" * 5000, "[SKILL_PRUNED: s] ...") == "[SKILL_PRUNED: s] ..."
    assert not vc.is_vixi_stub("[tool] ok\nHead: x")


def test_prune_stub_says_the_full_result_was_read():
    """F1 (eval task): "Head: <600 chars> [N more chars pruned]" read as what the read had returned; the model deleted
    the notes it wrote from those full reads. The stub says the full result came back and was read, and that what was
    concluded from it stands; the head is not labelled as the result."""
    content = json.dumps({"content": "1|# Doc\n" + "2|line of a long file\n" * 1200})
    stub = vc.prune_stub("read_file", json.dumps({"path": "/w/doc.md"}), content, "[read_file] read /w/doc.md from line 1 (24,000 chars)")
    first, second = stub.split("\n")[:2]
    assert second == vc.STUB_NOTE.format(total=len(content)) and f"({len(content):,} chars)" in second
    assert "you read all of it" in second and "stands, even where the lines behind it are cut here" in second
    assert "Head:" not in stub
    assert "returned only" not in stub and "pruned to save context" in stub
    assert vc.is_vixi_stub(stub) and len(stub) < 1_300
    big = vc.prune_stub("delegate_task", "{}", "helper said: " + "x" * 20_000, "[delegate_task] (20,013 chars)")
    assert vc.is_vixi_stub(big) and len(big) < 3_000                    # the longest head still reads as a stub


def test_prune_stub_never_claims_an_unread_result_was_read():
    """A result stubbed before any model call followed it (an oversized pending round) says so: no invented values."""
    content = "line of a doc\n" * 2000
    stub = vc.prune_stub("read_file", '{"path": "/w/d.md"}', content, "[read_file] read /w/d.md from line 1", seen=False)
    assert stub.split("\n")[1] == vc.STUB_UNSEEN_NOTE.format(total=len(content))
    assert "you read all of it" not in stub and "before you read it" in stub and "Get the rest" in stub
    assert not stub.endswith(vc.STUB_RECOVER_WHEN + "]") and vc.is_vixi_stub(stub)
    rows = [{"role": "assistant"}, {"role": "tool"}, {"role": "tool"}, {"role": "assistant"}, {"role": "tool"}]
    assert vc.read_after(rows, 1) and vc.read_after(rows, 2) and not vc.read_after(rows, 4)
    assert vc.read_after(None, 0)                                         # never raises; the old wording by default


def test_prune_stub_keeps_the_lines_the_reply_used():
    """F1 at the 60K trigger: the model checked "WTP $1,100/month flat, trialling Clarion Desk" against a stub that
    showed only the read's opening ("the 04 read I can see has no $1,100 figure or Clarion mention") and dropped its
    correct values. A seen stub keeps the few lines its next message drew on: line refs, rare numbers and names."""
    lines = [f"{i}|Dara: we talk about the weather and the commute, nothing much else on line {i}." for i in range(1, 401)]
    lines[209] = "210|Dara: For all of it we'd budget $1,100 a month, flat, whatever the seat count."
    lines[149] = "150|Dara: We started a Clarion Desk trial last week."
    lines[261] = "262|Dara: The account-creation morning is the one that matters."
    lines[99] = "100|Dara: Today we pay $22 per user for the old tool."
    content = json.dumps({"content": "\n".join(lines)})
    rows = [{"role": "assistant", "tool_calls": [{"function": {"name": "read_file", "arguments": '{"path": "/w/04.md"}'}}]},
            {"role": "tool", "content": content},
            {"role": "assistant", "content": "Interview 04: top request is the account-creation morning (line 262), "
             "WTP $1,100/month flat, the $22/user is today's tool, and they're trialling Clarion Desk. Next, 05."}]
    reply = vc.reply_after(rows, 1)
    assert "Clarion Desk" in reply and vc.reply_after(rows, 2) == ""
    stub = vc.prune_stub("read_file", '{"path": "/w/04.md"}', content, "[read_file] read /w/04.md from line 1", True, reply)
    kept = stub.split(vc.STUB_CITED_NOTE + "\n", 1)[1].rsplit("\n[", 1)[0].split("\n")
    assert kept == [lines[99], lines[149], lines[209], lines[261]]          # in file order, nothing else
    assert vc.is_vixi_stub(stub) and len(stub) < 2_200 and stub.endswith(vc.STUB_RECOVER_WHEN + "]")
    assert vc.prune_stub("read_file", "{}", content, "[read_file] x", True, reply) == \
        vc.prune_stub("read_file", "{}", content, "[read_file] x", True, reply)              # deterministic
    plain = vc.prune_stub("read_file", "{}", content, "[read_file] x", True, "Next, 05.")
    assert vc.STUB_CITED_NOTE not in plain                                   # nothing cited: the plain stub
    unseen = vc.prune_stub("read_file", "{}", content, "[read_file] x", False, reply)
    assert vc.STUB_CITED_NOTE not in unseen                                  # never for an unread result
    # common tokens (a name on every line, small numbers) never pull lines in; the cap keeps it a stub
    noisy = "Dara said 1, 2 and 3 about the weather and the commute. " + " ".join(f"${i}0" for i in range(10, 90))
    many = vc.prune_stub("delegate_task", "{}", "x " * 4000 + "\n" + "\n".join(f"${i}0 here" for i in range(10, 90)),
                         "[delegate_task] (9,000 chars)", True, noisy)
    assert vc.is_vixi_stub(many) and len(many) < 3_000
    assert vc.cited_lines(content, "Dara talked about the weather on line 999.") == ""


def test_summariser_cut_says_only_its_copy_is_short():
    """F1: the summariser read upstream's "N of M chars omitted here by Hermes's context compressor" as text the
    assistant never saw and filed the assistant's extracted values as unverified."""
    class C:
        _CONTENT_MAX = 6000
        _vixi_tool_cap = 6000
    text = "start " + "y" * 20_000 + " end"
    rec = vc.summary_record(C(), {"role": "tool", "tool_call_id": "c1"}, text, {"c1": ("read_file", '{"path": "/w/a.md"}')})
    assert rec.startswith("(read_file /w/a.md) start ") and rec.endswith(" end")
    assert "left out of this summary input only; the assistant received and read the full text" in rec
    assert "omitted here by Hermes's context compressor" not in rec and len(rec) <= 6_000 + 40
    assert rec.count("\u27ea") == 1 and "HERMES-CONTEXT-COMPRESSION: " in rec   # one cut, the guard's prefix kept
    assert vc.summary_record(C(), {"role": "assistant"}, "short", {}) == "short"
    long_user = vc.summary_record(C(), {"role": "user"}, "u" * 9_000, {})
    assert "summary input only" in long_user and len(long_user) <= 6_000
    rules = vc.summary_rules(None)
    assert "ONLY YOUR COPY IS SHORT" in rules and "established findings" in rules and "verbatim" in rules
    assert "never present them as its full or key content" in rules and "doubts of your own" in rules
    assert "RECENT MESSAGES STAY" in rules and "re-extracted only because your input does not show it" in rules
    # a cut thread's middle held the agreed refund: the summary wrote "refund 0" and drafted rows, the model reverted
    # its own right values to them (long-task c4 task2 60K #3)
    assert "NO ABSENCE FROM A CUT" in rules and "none or zero" in rules and "did not state or write" in rules


def test_cited_lines_ignore_dates_times_and_ids():
    """A progress line ("23 of 30 read; next T-1144") is not evidence: dates, clock times and ids never pull lines in."""
    lines = [f"{i}|**Sent:** Fri 23 Oct 2026, 13:30" if i % 7 == 0 else f"{i}|Hi, about ticket T-1144 again, see below."
             for i in range(1, 300)]
    lines[150] = "151|We agreed a $145 refund on 20 Oct."
    content = "\n".join(lines)
    assert vc.cited_lines(content, "I've now read 23 of 30. Seven remain: T-1144 and T-1160.") == ""
    assert vc.cited_lines(content, "T-1106: $145 agreed on 20 Oct, still open.") == lines[150]


def test_cited_lines_show_the_last_mention_of_a_value():
    """Threads repeat a value (asked "$180 would be fair", later "I've put a $180 refund through"): the last mention is
    the outcome, so it is kept next to the first."""
    lines = [f"{i}|Filler about the week and the weather." for i in range(1, 300)]
    lines[100] = "101|Customer: $180 would feel fair to us."
    lines[250] = "251|Agent: I've put a $180 refund through to your card."
    out = vc.cited_lines("\n".join(lines), "T-1100: Performance, $180 agreed, still open.").split("\n")
    assert out == [lines[100], lines[250]]


def test_cited_lines_match_a_notes_table_value_to_the_money_in_the_text():
    """Notes written as a table ("T-1023 | Data loss | Enterprise | 410 | Open") carry no "$": a bare 3-digit value
    still finds the "$410" line; a bare small count does not."""
    lines = [f"{i}|Filler about the week, 22 jobs and the weather." for i in range(1, 300)]
    lines[120] = "121|Honestly, $205 feels low. Would $410 be possible?"
    lines[200] = "201|Agreed: $410 refund going back to your card."
    lines[150] = "151|We pay $22 a month."
    notes = "T-1023 | Lakeside | Data loss | Enterprise | 410 | Open\nT-1099 | 22 of 30 done"
    out = vc.cited_lines("\n".join(lines), notes).split("\n")
    assert out == [lines[120], lines[200]]


def test_summariser_copy_keeps_the_lines_the_reply_used():
    """F1 via the summary: a 65K read was summarised from its 6K head and tail while the assistant's values for it
    ("offline mode, $12 per user, 27 users") sat in the kept tail; it called them "never verified" and dropped them.
    The summariser's copy keeps, next to the cut, the cut lines the assistant's next message drew on."""
    lines = [f"{i}|Aisha: small talk about the weather and the commute again." for i in range(1, 1500)]
    lines[700] = "701|Aisha: The technicians have no signal on site; offline mode is the one that matters."
    lines[900] = "901|Aisha: We'd pay $12 per user, and 27 people would use it."
    lines[1200] = "1201|Aisha: Honestly, fixing that alone would get us to switch."
    content = "\n".join(lines)
    reply = {"role": "assistant", "content": "Interview 07: offline mode is the top request (line 701); $12 per user x 27; "
             '"fixing that alone would get us to switch".'}
    msgs = [{"role": "assistant", "tool_calls": [{"id": "c7", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "c7", "content": content}, reply]

    class C:
        _CONTENT_MAX = 6000
        _vixi_tool_cap = 6000
        _vixi_canon = {"messages": msgs}
    rec = vc.summary_record(C(), msgs[1], content, {"c7": ("read_file", '{"path": "/w/07.md"}')})
    assert vc.SUMMARY_CITED_NOTE in rec and lines[700] in rec and lines[900] in rec and lines[1200] in rec
    assert rec.index("left out of this summary input only") < rec.index(vc.SUMMARY_CITED_NOTE) < rec.index(lines[700])
    assert len(rec) <= 6_000 + 40 and rec.count("\u27ea") == 1
    plain = vc.summary_record(type("D", (), {"_CONTENT_MAX": 6000, "_vixi_tool_cap": 6000})(), msgs[1], content, {})
    assert vc.SUMMARY_CITED_NOTE not in plain                       # no chat to look in: the plain cut


def test_trust_note_says_own_results_stand():
    t = vc.TRUST_TEXT
    assert "Your own results are part of this record" in t and "do not re-read their sources" in t
    assert "read in full when it arrived" in t and t.startswith(vc.TRUST_HEADING + "\n")
    assert "your message or file wins" in t                              # a summary that omits a value never overrules it
    assert "omits or contradicts" in t and "newer than this summary" in t   # nor one that states a wrong value


def test_archived_twins_include_carried_originals():
    """An in-place compaction leaves the carried originals active=0, compacted=0; the compacted copies are stubs."""
    import contextlib
    import sqlite3
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, tool_call_id TEXT, "
                 "content TEXT, active INT, compacted INT)")
    full = "full text " * 500
    stub = vc.prune_stub("read_file", '{"path": "/w/a"}', full, "[read_file] read /w/a from line 1 (5,000 chars)")
    rows = [("s", "tool", "c1", full, 0, 0), ("s", "tool", "c1", stub, 0, 1), ("s", "tool", "c2", stub, 1, 0),
            ("other", "tool", "c3", full, 0, 0)]
    conn.executemany("INSERT INTO messages (session_id, role, tool_call_id, content, active, compacted) "
                     "VALUES (?,?,?,?,?,?)", rows)

    class DB:
        def _read_ctx(self):
            return contextlib.nullcontext(conn)

        def _resume_lineage_ids(self, sid):
            return [sid]
    assert vc._archived_twins(DB(), "s", ["c1", "c2", "c3"]) == {"c1": full}   # stubs never, other chats never


def test_live_state_pin():
    class A:
        session_id = "s1"
    vc._BOUND.pop("live_state", None)
    assert vc.with_live_state(A(), "plan") == "plan"                                       # nothing bound: unchanged
    vc.bind("live_state", lambda sid: "")
    assert vc.with_live_state(A(), "plan") == "plan"                                       # "" = nothing in flight
    vc.bind("live_state", lambda sid: f"helper h1 running for {sid}")
    assert vc.with_live_state(A(), "plan").endswith(f"{vc.LIVE_HEADER}\nhelper h1 running for s1")
    assert vc.with_live_state(A(), None).startswith(vc.TODO_HEADER + "\n(no open plan items)")
    vc.bind("live_state", lambda sid: "[Your work so far]\n- your file notes.csv")                # brings its own header
    assert vc.with_live_state(A(), "plan") == "plan\n\n[Your work so far]\n- your file notes.csv"
    assert vc.LIVE_HEADER not in vc.with_live_state(A(), None)
    vc.bind("live_state", lambda sid: "x" * 5000)
    assert len(vc.with_live_state(A(), "plan")) < 1700
    vc.bind("live_state", lambda sid: 1 / 0)
    assert vc.with_live_state(A(), "plan") == "plan"                                       # a plugin bug never breaks it
    vc._BOUND.pop("live_state", None)


def test_plan_snapshot_keeps_finished_items():
    """Upstream's snapshot lists only open items: a 6-item plan read back as 2, and a model that rewrote the list from it
    (todo_list without merge) replaced the plan with those 2 (owner chat 2026-11-25). The pin names the finished ones."""
    class Store:
        def read(self):
            return [{"id": str(i), "content": f"step {i}", "status": "completed" if i < 5 else "pending"} for i in range(1, 7)]

    class A:
        session_id = "s1"
        _todo_store = Store()
    vc._BOUND.pop("live_state", None)
    out = vc.with_live_state(A(), "[Your active task list was preserved across context compression]\n- [ ] 5. step 5")
    assert out.startswith("[Your active task list") and "4 of 6 done" in out
    assert "1. step 1" in out and "4. step 4" in out and "merge=true" in out
    class Empty:
        def read(self):
            return []
    A._todo_store = Empty()
    assert vc.with_live_state(A(), "plan") == "plan"          # nothing finished: unchanged
    A._todo_store = None
    assert vc.with_live_state(A(), "plan") == "plan"


def test_summary_rules():
    assert "LATEST VALUES WIN" in vc.summary_rules(None) and "RECENT FOCUS" not in vc.summary_rules(None)
    auto = vc.summary_rules("Recent user focus:\n- prices")
    assert "never drop decisions" in auto and "omit" not in auto
    assert vc.is_auto_focus("Recent user focus:\n- x") and not vc.is_auto_focus("the user's own /compress focus")
    assert "under about 6,000 words" in vc.summary_rules(None, 10_000)
    assert "under about 1,500 words" in vc.summary_rules(None, 2_000)
    assert "under about 6,000 words" in vc.summary_rules(None, "bad")


def test_trust_note_once_and_strippable():
    body = "## Active Task\nNone.\n\n## Critical Context\nCodename Juniper."
    once = vc.with_trust(body)
    assert once.startswith(vc.TRUST_HEADING) and once.endswith("Codename Juniper.")
    assert vc.with_trust(once) == once and vc.strip_trust(once) == body
    assert vc.with_trust("") == ""


def test_todo_from_db():
    class DB:
        def __init__(self, raw):
            self.raw = raw

        def get_latest_todo_result(self, sid):
            return self.raw

    class A:
        session_id = "s"
    a = A()
    a._session_db = DB(json.dumps({"todos": [{"id": "1"}], "revision": 3}))
    assert vc.todo_from_db(a) == ([{"id": "1"}], 3)
    a._session_db = DB("not json")
    assert vc.todo_from_db(a) is None
    a._session_db = None
    assert vc.todo_from_db(a) is None


# ------------------------------------------------------------------------------------------------ against upstream
def _clone(dst: Path, patched: bool) -> Path:
    dst.mkdir(parents=True)
    for e in TREE.iterdir():
        if e.name == ".venv":
            os.symlink(e, dst / e.name)
        elif e.name not in ("__pycache__", ".git"):
            if sys.platform == "darwin":
                subprocess.run(["cp", "-cR", str(e), str(dst / e.name)], check=True)
            elif e.is_dir():
                shutil.copytree(e, dst / e.name, symlinks=True, ignore=shutil.ignore_patterns("__pycache__"))
            else:
                shutil.copy2(e, dst / e.name)
    if patched:
        shutil.copy(HERE / "vixi_context.py", dst / install.MODULES["vixi_context.py"])
        p32.apply(dst)
        p32.verify(dst)
        once = {rel: (dst / rel).read_text() for rel in (p32.CC, p32.WIN, p32.CONV, p32.RUN, p32.INIT, p32.COV, p32.PREP, p32.MSGS)}
        p32.apply(dst)   # a second apply is a no-op (install.replace skips applied seams)
        assert once == {rel: (dst / rel).read_text() for rel in once}
    return dst


def _drive(tree: Path, tmp: Path, *scenarios: str) -> dict:
    home = tmp / f"home-{tree.name}"
    home.mkdir()
    env = {**os.environ, "HERMES_HOME": str(home), "PYTHONDONTWRITEBYTECODE": "1"}
    env.pop("PYTHONPATH", None)
    out = subprocess.run([str(PY), str(HERE / "vixi_context_drive.py"), *scenarios], cwd=tree, env=env,
                         capture_output=True, text=True, timeout=300)
    line = next((ln for ln in out.stdout.splitlines() if ln.startswith("VIXI-DRIVE ")), None)
    assert line, out.stderr[-3000:]
    data = json.loads(line[len("VIXI-DRIVE "):])
    errors = {k: v["error"] + "\n" + v.get("trace", "") for k, v in data.items() if isinstance(v, dict) and "error" in v}
    assert not errors, errors
    return data


@pytest.fixture(scope="module")
def drive(tmp_path_factory):
    if not PY.exists() or not (TREE / "agent/context_compressor.py").exists():
        pytest.skip(f"no upstream hermes-agent tree with a venv at {TREE}")
    tmp = tmp_path_factory.mktemp("p32")
    return _drive(_clone(tmp / "patched", True), tmp)


def test_triggers_per_model_family(drive):
    t = drive["triggers"]
    assert t["gemini-3.8-flash"] == {"context_length": 200_000, "trigger": 130_000, "preview": 130_000}
    for m in ("gemini-4-carbon", "gemini-4-neon", "gemini-4-future", "some-other-model"):
        assert t[m]["context_length"] == 200_000 and t[m]["trigger"] == 150_000, m
    assert t["forced_40k_sonnet"] == 40_000            # the eval's lower global cap still wins
    assert t["switch_to_haiku"] == 130_000             # a model switch re-derives the family trigger


def test_no_aux_window_notice_or_lowering(drive):
    for model, f in drive["feasibility"].items():
        assert f["notices"] == [] and f["trigger_after"] == f["trigger_before"], (model, f)


def test_summariser_reads_full_tool_output_inline_prepared_and_archived(drive):
    for name in ("summariser_sees_tool_content", "prepared_path_sees_tool_content", "archived_twins", "carried_twins"):
        seen = drive[name]
        assert seen["pages_in_window"] >= 3 and seen["pages_with_content"] == seen["pages_in_window"], (name, seen)
    seen = drive["summariser_sees_tool_content"]
    assert seen["labelled_tool"] and seen["cut_says_input_only"] and seen["only_your_copy_rule"]
    assert not seen["upstream_cut_in_records"]
    assert drive["prepared_path_sees_tool_content"]["stubbed_rows_in_window"] >= 3   # the window really was pruned
    assert not drive["prepared_path_sees_tool_content"]["omit_in_prompt"]


def test_long_agentic_turn_keeps_every_record_under_the_sampling_bound(drive):
    w = drive["big_window"]
    assert not w["records_elided"] and w["prompt_chars"] < 160_000
    assert w["pages_in_prompt"] == w["pages_with_heading"] >= 30


def test_async_helper_batch_and_machine_rows(drive):
    b = drive["async_banner"]
    assert b["helpers_in_prompt"] == 6
    assert b["wake_labelled"] and not b["wake_quoted_as_user"] and not b["banner_quoted_as_user"]


def test_quotes_are_cumulative_across_compactions(drive):
    r = drive["repeated_compactions"]
    for rnd in r["rounds"]:
        assert rnd["quoted"] == rnd["compacted"] > 0 and rnd["newest_first"], rnd
        assert rnd["wakes_quoted"] == 0 and not rnd["stale_echo"], rnd
        assert rnd["trust_notes"] == 1 and rnd["trust_first"] and rnd["trust_in_prompt"] == 0, rnd   # once, first, not re-summarised
    assert r["fallback_used"] and r["fallback_keeps_previous_body"] and r["fallback_quotes_kept"] >= 24
    assert r["fallback_trust_notes"] == 1
    assert r["latest_value_rule"] and r["length_rule"] and not r["auto_focus_says_omit"]


def test_prune_stub_on_upstream(drive):
    p = drive["prune_stubs"]
    assert p["has_head"] and p["has_url"] and p["recognised_as_stub"] and p["idempotent"]
    assert p["stub_chars"] < 1300 < p["orig_chars"]


def test_oversized_pending_round_stubs_say_unread(drive):
    u = drive["unseen_stubs"]
    assert u["pending_stubbed"] >= 1 and u["unseen_wording"] and u["unseen_recognised"]   # too big: some give way
    assert u["newest_kept"] >= 1 and u["kept_are_newest"] and u["kept_within_share"]   # not all: the newest stay whole
    assert u["first_stubbed"] and u["first_seen_wording"]


def test_plan_survives_compaction_into_a_new_agent(drive):
    assert drive["todo_hydration"] == {"restored": 8, "revision": 5, "db_has_it": True, "merge_ok": True}


def test_live_state_pinned_at_commit(drive):
    assert drive["live_state_fold"] == {"once": True, "refreshed_not_stacked": True, "error_fail_open": True,
                                        "user_words_first": True}


def test_prepared_summary_survives_into_the_next_request(drive):
    """api_server: a fresh agent per request; the next request's compaction splices the pass the previous one ran."""
    r = drive["prepared_across_requests"]
    assert r["pass_started"] and r["same_state"] and r["compacted"] and r["prepared_summary"]
    assert r["calls_after_pass"] == 1 and r["summary_calls"] == 1   # one summary per compaction, none inline


def test_shared_prepared_registry():
    made = []

    class State:
        def __init__(self):
            self.dropped = None
            made.append(self)

        def discard(self, reason, code="session_boundary"):
            self.dropped = code

    assert vc.shared_prepared("s1", State) is vc.shared_prepared("s1", State)
    assert vc.shared_prepared("", State) is not vc.shared_prepared("", State)   # no session: private, never shared
    first = vc.shared_prepared("s-evict-0", State)
    for i in range(1, vc.PREPARED_MAX_SESSIONS + 1):
        vc.shared_prepared(f"s-evict-{i}", State)
    assert first.dropped == "agent_released" and vc.shared_prepared("s-evict-0", State) is not first


def test_breaker_reopens_past_the_floor(drive):
    r = drive["breaker_reopens"]
    assert r["threshold"] == 60000 and r["count"] >= 2
    # upstream blocks every size; patched: blocked near the floor, reopened past floor + 35 % of the trigger (87.5K)
    assert not r["compress_at_70k"] and not r["compress_at_80k"] and not r["compress_at_86k"]
    assert r["compress_at_95k"] and r["compress_at_140k"] and r["fresh_agent_compresses_at_140k"]
    assert not r["after_reopen_at_90k"] and r["after_reopen_at_95k"]   # one compaction per ~21K of growth, no thrash


def test_prepared_pass_band_follows_the_held_breaker(drive):
    r = drive["breaker_reopens"]
    assert r["band_before_trip_at_55k"]                                 # upstream band: 0.88 x 60K = 52.8K
    # tripped, floor ~66.5K: reopen at 87.5K, so the pass starts at ~80K (not right after the compaction at 67K)
    assert not r["pass_at_67k"] and not r["pass_at_75k"] and not r["pass_at_79k"] and r["pass_at_81k"]


def test_prepare_band_floor_rule():
    class C:
        threshold_tokens = 60000
        _ineffective_compression_count = 0
        _session_id = "s-band"
    c = C()
    assert vc.prepare_band_floor(c, 52800, 0.12) == 52800               # breaker not tripped: upstream band
    c._ineffective_compression_count = 2
    vc.note_real_prompt(c, 66000, True)
    assert vc.reopen_at(c) == 66000 + 21000
    assert vc.prepare_band_floor(c, 52800, 0.12) == 87000 - 7200
    c._ineffective_compression_count = "bad"
    assert vc.prepare_band_floor(c, 52800, 0.12) == 52800               # never raises


def test_breaker_reopen_rule():
    class C:
        threshold_tokens = 60000
        last_prompt_tokens = last_real_prompt_tokens = 0
        _session_id = "s-rule"
    c = C()
    vc.note_real_prompt(c, 66000, True)
    c.last_prompt_tokens = 80000
    assert not vc.breaker_reopens(c)
    c.last_prompt_tokens = 88000
    assert vc.breaker_reopens(c)
    c._session_id = ""   # no chat: the floor defaults to the trigger, reopen at 1.25 x
    c.last_prompt_tokens = 74000
    assert not vc.breaker_reopens(c)
    c.last_prompt_tokens = 81000
    assert vc.breaker_reopens(c)


def test_quotes_fair_share(drive):
    r = drive["quotes_fair_share"]
    assert r["fact_quoted"] and r["notes_quoted"] == 12          # the short early fact survives the long pastes
    assert r["chars"] <= r["budget"] + 2_000                        # inside the budget (+ quote markers and note)


def test_quote_cap():
    assert vc.quote_cap([100, 200], 24_000, 4_000, 300) == 4_000
    cap = vc.quote_cap([30_000] * 12 + [334], 24_000, 4_000, 300)
    assert 1_800 <= cap <= 2_000 and 12 * cap + 334 <= 24_000
    assert vc.quote_cap([30_000] * 200, 24_000, 4_000, 300) == 300


def test_carried_message_is_not_cloned_twice(drive):
    """device2: a message re-sequenced by one in-place compaction, held by the next under its old row id."""
    r = drive["uid_claims_live_copy"]
    assert r["after_first"] == 1 and r["live_copies"] == 1 and r["fresh_live"] == 1 and r["other_kept"]



def test_helper_values_survive_every_compaction(drive):
    r = drive["helper_values_survive"]
    assert r["banner_compacted"] and r["codes_live"] == 6            # the row itself is gone from the live tail
    # the summariser named none of them; the cumulative helper section keeps all six through both compactions
    assert r["codes_after_first"] == 6 and r["codes_after_second"] == 6 and r["section_once"] == 1
    assert not r["transcript_paths"]


def test_carried_row_keeps_its_display_kind(drive):
    r = drive["display_kind_carried"]
    assert r["live_copies"] == 1 and r["display_kind"] == "async_delegation_complete" and r["has_delegation_id"]
    assert r["summary_kind"] in (None, "absent")                      # never handed to the summary row


def test_helper_entries_parse_batches_and_singles():
    batch = ("[ASYNC DELEGATION BATCH COMPLETE \u2014 deleg_1]\nintro\n\n--- \u2713 TASK 1/2: read a.md (x)  (status=completed, 3s) ---\n"
             '{"status":"done","summary":"A: code VX-1","findings":["vendor_code: VX-1"]}\nFull live transcript (complete): /x/task-0.log\n\n'
             "--- \u2717 TASK 2/2: read b.md  (status=failed) ---\n(no summary \u2014 status=failed: boom)")
    e = vc.helper_entries(batch)
    assert [k for k, _ in e] == [("deleg_1", "1/2"), ("deleg_1", "2/2")]
    assert "VX-1" in e[0][1] and "read a.md (x)" in e[0][1] and "task-0.log" not in e[0][1]
    assert "[failed]" in e[1][1] and "boom" in e[1][1]
    single = "[ASYNC DELEGATION COMPLETE \u2014 deleg_2]\nA helper finished.\nStatus: completed\n--- RESULT ---\nThe answer is 42."
    assert vc.helper_entries(single) == [(("deleg_2", "1/1"), "- deleg_2 task 1/1 [done]: The answer is 42.")]
    assert vc.helper_entries("[ASYNC DELEGATION TASK FAILED \u2014 deleg_3, task 1/2]\nearly warning") == []


def test_every_compaction_path_emits_once_and_shows_p32s_summary(drive):
    """context-ux contract (p35 + the post_compaction hook) on each path p32 touches, with a real AIAgent."""
    r = drive["compaction_events"]
    for path in ("inline", "prepared_same", "prepared_next_request", "fallback", "retry_after_abort"):
        e = r[path]
        assert e["committed"] and e["hooks"] == 1 and e["dones"] == 1 and e["starts"] >= 1, (path, e)
        assert e["carriers"] == 1 and e["has_body"] and e["raw_trust"], (path, e)
        assert not e["trust_note"] and not e["quotes"], (path, e)   # the model-only note and quotes stay out
        assert e["fallback"] == (path == "fallback"), (path, e)
    assert r["_prepared_started"] == [True, True]
    a = r["_abort"]   # the aborted commit fired nothing, armed upstream's 60 s backoff, and the retry committed once
    assert not a["first_compacted"] and a["hooks_after_abort"] == 0 and a["guard_armed"] and a["commit_calls"] == 2


def test_compaction_waits_one_call_for_unrecorded_reads():
    """CTX-13: over the trigger, a compaction waits while the latest reads are unrecorded - for those reads only, once
    per write epoch, and never past DEFER_WINDOW of the window (DEFER_MAX x trigger without one)."""
    class C:
        threshold_tokens = 60000
        context_length = 200000
        _session_id = "s-defer"
    c = C()
    state = {"v": (4, 10, 3)}   # 4 large reads since the last write; reads stamp 10; write epoch 3
    vc._BOUND.pop("unrecorded_reads", None)
    assert not vc.defer_for_unrecorded(c, 65000)                          # nothing bound: upstream behaviour
    vc.bind("unrecorded_reads", lambda sid: state["v"])
    try:
        assert vc.defer_for_unrecorded(c, 65000)                          # waits for the batch of reads
        assert vc.defer_for_unrecorded(c, 66000)                          # same state (a second check this round)
        assert vc.defer_for_unrecorded(c, 100000)                         # a high floor still leaves room in the window
        assert not vc.defer_for_unrecorded(c, 160000)                     # 0.8 x the window: compacts
        state["v"] = (5, 11, 3)
        assert not vc.defer_for_unrecorded(c, 72000)                      # read on instead of writing: compacts
        state["v"] = (0, 11, 7)
        assert not vc.defer_for_unrecorded(c, 72000)                      # recorded: nothing to wait for
        state["v"] = (2, 13, 7)
        assert vc.defer_for_unrecorded(c, 70000)                          # a new epoch may wait once again
        c.context_length = 80000
        state["v"] = (2, 15, 9)
        assert not vc.defer_for_unrecorded(c, 65000)                      # past 0.8 x a small window
        c.context_length = 0
        state["v"] = (2, 17, 11)
        assert vc.defer_for_unrecorded(c, 85000) and not vc.defer_for_unrecorded(c, 90000)   # no window: 1.5 x trigger
        c.context_length = 200000
        vc.bind("unrecorded_reads", lambda sid: 1 / 0)
        assert not vc.defer_for_unrecorded(c, 65000)                      # a plugin bug never blocks a compaction
    finally:
        vc._BOUND.pop("unrecorded_reads", None)
def test_model_threshold_cap_honors_per_session_override(tmp_path, monkeypatch):
    import json, types
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    p = tmp_path / ".hermes-cloud" / "compaction_overrides.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps({"chat-a": 500_000, "chat-low": 150_000}), encoding="utf-8")
    assert vc.model_threshold_cap(250_000, "gemini-4-neon-high", "chat-a") == 500_000
    assert vc.model_threshold_cap(250_000, "gemini-4-neon-high", "chat-b") == 250_000
    c_hi = types.SimpleNamespace(_session_id="chat-a", context_length=1_048_576, _threshold_tokens=250_000, threshold_tokens=250_000)
    assert vc.defer_for_unrecorded(c_hi, 300_000) is True
    assert c_hi._threshold_tokens == 500_000
    assert vc.defer_for_unrecorded(c_hi, 510_000) is False
    c_lo = types.SimpleNamespace(_session_id="chat-low", context_length=1_048_576, _threshold_tokens=250_000, threshold_tokens=250_000)
    assert vc.apply_session_override(c_lo) == 150_000 and c_lo._threshold_tokens == 150_000
