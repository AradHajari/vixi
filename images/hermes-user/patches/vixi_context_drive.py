"""Scenario driver for test_vixi_context.py: runs INSIDE a hermes-agent tree (p32 applied, or not for a before/after) with
that tree's own venv, and prints one JSON object of observations. Not a test module (pytest does not collect it).

    cd <tree> && HERMES_HOME=$(mktemp -d) <venv python> <patches>/vixi_context_drive.py
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import types
from pathlib import Path

sys.path.insert(0, os.getcwd())
HOME = Path(os.environ["HERMES_HOME"])
PROXY = "http://models.test"
PATCHED = Path("agent/vixi_context.py").exists()

CONFIG = {
    "model": {"provider": "custom:hermes-cloud", "default": "gemini-4-carbon"},
    "providers": {"hermes-cloud": {"name": "Vixi AI", "api": PROXY, "transport": "anthropic_messages", "context_length": 200000,
                                   "models": {m: {"prompt_caching": False} for m in ("gemini-4-neon", "gemini-4-carbon",
                                                                                   "gemini-3.8-flash")}}},
    "compression": {"prepare_ahead": True, "threshold_tokens": 150000,
                    "vixi_model_threshold_tokens": {"gemini-3.8-flash": 130000, "gemini-4-carbon": 150000, "gemini-4-neon": 150000,
                                                    "gemini-4-future": 150000}},
    "auxiliary": {"compression": {"model": "gemini-3.8-flash"}},
}
if os.environ.get("VIXI_DRIVE_OLD_CONFIG"):   # feat before CFG-1 / CTX-2: no window pin, no absolute trigger
    del CONFIG["providers"]["hermes-cloud"]["context_length"]
    CONFIG["compression"] = {"prepare_ahead": True}
(HOME / "config.yaml").write_text(json.dumps(CONFIG))   # JSON is YAML

from agent.context_compressor import ContextCompressor  # noqa: E402

OUT: dict = {"patched": PATCHED}
PROMPTS: list[str] = []
REPLY = {"text": None, "fail": False}


def fake_llm(self, prompt, started):
    if isinstance(prompt, list):   # v0.23.6: the [system, user] pair from _build_summary_prompt
        prompt = "\n\n".join(str(m.get("content") or "") for m in prompt)
    PROMPTS.append(prompt)
    if REPLY["fail"]:
        raise RuntimeError("summariser unavailable (test)")
    return REPLY["text"] or ("## Active Task\nNone.\n\n## Goal\nTest goal.\n\n## Critical Context\nSummary body #%d.\n" % len(PROMPTS))


ContextCompressor._call_summary_llm = fake_llm


def comp(model="gemini-3.8-flash", cap=150000, **kw):
    c = ContextCompressor(model=model, threshold_percent=0.5, quiet_mode=True, base_url=PROXY, provider="custom",
                          config_context_length=None, threshold_tokens_cap=cap, **kw)
    c.bind_session_state(None, "sess-1")
    return c


# ------------------------------------------------------------------------------------------------ CTX-2 + context pin
def triggers():
    from agent.model_metadata import get_model_context_length
    from hermes_cli.config import get_compatible_custom_providers, load_config_readonly
    cps = get_compatible_custom_providers(load_config_readonly())
    out = {}
    for m in ("gemini-3.8-flash", "gemini-4-carbon", "gemini-4-neon", "gemini-4-future", "some-other-model"):
        ctx = get_model_context_length(m, base_url=PROXY, provider="custom", custom_providers=cps)
        c = ContextCompressor(model=m, threshold_percent=0.5, quiet_mode=True, base_url=PROXY, provider="custom",
                              threshold_tokens_cap=150000, custom_providers=cps)
        out[m] = {"context_length": ctx, "trigger": c.threshold_tokens, "preview": c.preview_threshold_tokens(m, ctx, "custom")}
    forced = ContextCompressor(model="gemini-4-carbon", threshold_percent=0.5, quiet_mode=True, base_url=PROXY,
                               provider="custom", threshold_tokens_cap=40000, custom_providers=cps)
    out["forced_40k_sonnet"] = forced.threshold_tokens
    # a switch sonnet -> haiku re-derives the family trigger
    sw = ContextCompressor(model="gemini-4-carbon", threshold_percent=0.5, quiet_mode=True, base_url=PROXY, provider="custom",
                           threshold_tokens_cap=150000, custom_providers=cps)
    _ = sw.threshold_tokens
    sw.update_model("gemini-3.8-flash", 200000, base_url=PROXY, provider="custom")
    out["switch_to_haiku"] = sw.threshold_tokens
    return out


def feasibility():
    """Upstream's aux-window check: Haiku summarises every chat; does it lower the Smart chats' trigger and tell the user
    to fix their config?"""
    import agent.auxiliary_client as ac
    from agent.conversation_compression import check_compression_model_feasibility
    from hermes_cli.config import get_compatible_custom_providers, load_config_readonly
    cps = get_compatible_custom_providers(load_config_readonly())
    ac.get_text_auxiliary_client = lambda task, main_runtime=None: (types.SimpleNamespace(base_url=PROXY, api_key="k"), "gemini-3.8-flash")
    ac._resolve_task_provider_model = lambda task: ("auto", "gemini-3.8-flash", None, None, None)
    out = {}
    for m in ("gemini-4-neon", "gemini-4-carbon", "gemini-3.8-flash"):
        notes = []
        c = ContextCompressor(model=m, threshold_percent=0.5, quiet_mode=True, base_url=PROXY, provider="custom",
                              threshold_tokens_cap=(load_config_readonly().get("compression") or {}).get("threshold_tokens"),
                              custom_providers=cps)
        before = c.threshold_tokens
        agent = types.SimpleNamespace(compression_enabled=True, context_compressor=c, model=m, base_url=PROXY, provider="custom",
                                      _current_main_runtime=lambda: None, _emit_diagnostic_status=notes.append,
                                      _last_feasibility_notice=None, _compression_warning=None, _custom_providers=cps)
        check_compression_model_feasibility(agent)
        out[m] = {"trigger_before": before, "trigger_after": c.threshold_tokens, "notices": notes}
    return out


# ------------------------------------------------------------------------------------------------ transcripts
NEEDLES = ["ZEBRA-7741-QUARTZ", "https://docs.example.com/pricing/tier-gold-9931", "invoice #48213", "SHA 3f9c2a1b7e"]


def page(i: int) -> str:
    body = (f"Page {i} heading. " + "Lorem ipsum dolor sit amet, filler text about nothing at all. " * 60)
    mid = f" The secret code on page {i} is {NEEDLES[i % len(NEEDLES)]} and the price is ${100 + i}.99 per seat. "
    return json.dumps({"results": [{"url": f"https://site{i}.example.com/doc", "title": f"Doc {i}",
                                    "content": body + mid + body}]})


def long_task(n_reads=10, user_msgs=None, extra=None):
    msgs = [{"role": "system", "content": "You are Vixi."}]
    users = user_msgs or ["Research the ten vendor pages and tell me which is cheapest."]
    msgs.append({"role": "user", "content": users[0]})
    for i in range(n_reads):
        cid = f"call_{i}"
        msgs.append({"role": "assistant", "content": "", "tool_calls": [
            {"id": cid, "type": "function", "function": {"name": "web_extract",
                                                          "arguments": json.dumps({"urls": [f"https://site{i}.example.com/doc"]})}}]})
        msgs.append({"role": "tool", "tool_call_id": cid, "content": page(i)})
        if i + 1 < len(users):
            msgs.append({"role": "assistant", "content": f"Read page {i}."})
            msgs.append({"role": "user", "content": users[i + 1]})
    msgs.extend(extra or [])
    msgs.append({"role": "assistant", "content": "Still working on it."})
    msgs.append({"role": "user", "content": "What did you find so far?"})
    return msgs


def _pages_seen(prompt: str) -> dict:
    """Pages the summariser was shown (their URL is in the prompt, stub or not) and how many of those with their content."""
    shown = [i for i in range(10) if f"https://site{i}.example.com/doc" in prompt]
    full = [i for i in shown if f"The secret code on page {i} is" in prompt]
    return {"pages_in_window": len(shown), "pages_with_content": len(full)}


def summariser_sees_tool_content():
    c = comp()
    PROMPTS.clear()
    msgs = long_task()
    out = c.compress(msgs, current_tokens=120000)
    prompt = PROMPTS[-1] if PROMPTS else ""
    summ = c._previous_summary or ""
    return {**_pages_seen(prompt), "needles_in_anchor_index": [n for n in NEEDLES if n in summ],
            "compressed_len": len(out), "input_len": len(msgs), "labelled_tool": "(web_extract https://site" in prompt,
            "cut_says_input_only": "chars left out of this summary input only; the assistant received and read" in prompt,
            "upstream_cut_in_records": "omitted here by Hermes's context compressor" in prompt,
            "only_your_copy_rule": "ONLY YOUR COPY IS SHORT" in prompt}


def big_window():
    """60 page reads in one turn (a long agentic task): full text for every page, but the summariser input stays under
    upstream's 160K sampling bound, so no record (no user or assistant word) is dropped from it."""
    c = comp()
    PROMPTS.clear()
    msgs = long_task(n_reads=60, user_msgs=["Read all sixty pages."] + [""] * 0)
    c.compress(msgs, current_tokens=140000)
    prompt = PROMPTS[-1] if PROMPTS else ""
    shown = sum(1 for i in range(60) if f"https://site{i}.example.com/doc" in prompt)
    return {"records_elided": "chars elided — recover via session_search" in prompt, "pages_in_prompt": shown,
            "pages_with_heading": sum(1 for i in range(60) if f"Page {i} heading" in prompt), "prompt_chars": len(prompt)}


def prepared_path_sees_tool_content():
    """What maybe_prepare does: plan on the live compressor, summarise on a worker copy in the background."""
    from agent.prepared_compaction import _worker_copy
    c = comp()
    PROMPTS.clear()
    msgs = long_task()
    working, _pruned, start, end = c._plan_compaction_window(msgs)
    worker = _worker_copy(c)
    scan = worker._scan_window_handoffs(working, start, end, working[start:end])
    stubbed = sum(1 for m in scan.turns_to_summarize if m.get("role") == "tool" and len(str(m.get("content"))) < 3000)
    worker._generate_summary(scan.turns_to_summarize, focus_topic=worker._derive_auto_focus_topic(working))
    prompt = PROMPTS[-1] if PROMPTS else ""
    return {"stubbed_rows_in_window": stubbed, **_pages_seen(prompt),
            "omit_in_prompt": "omit if truly irrelevant" in prompt}


def archived_twins(carried: bool = False):
    """A prune already committed stubs into the live list (and state.db keeps the originals as compacted twins).
    ``carried``: the originals are the rows an in-place compaction carried (``active=0, compacted=0``) and the only
    compacted copies are the stubbed ones (what the second compaction of a long task sees)."""
    from agent.context_compressor import _summarize_tool_result
    from agent.vixi_context import prune_stub
    c = comp()
    msgs = long_task()
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, tool_call_id TEXT, content TEXT, "
                 "active INT, compacted INT)")
    for m in msgs:
        if m["role"] == "tool":
            conn.execute("INSERT INTO messages (session_id, role, tool_call_id, content, active, compacted) VALUES (?,?,?,?,0,?)",
                         ("sess-1", "tool", m["tool_call_id"], m["content"], 0 if carried else 1))
            args = json.dumps({"urls": ["https://x"]})
            stub = _summarize_tool_result("web_extract", args, m["content"])
            if carried:
                stub = prune_stub("web_extract", args, m["content"], stub)
                conn.execute("INSERT INTO messages (session_id, role, tool_call_id, content, active, compacted) "
                             "VALUES (?,?,?,?,0,1)", ("sess-1", "tool", m["tool_call_id"], stub))
            m["content"] = stub  # the live row is now a stub

    class DB:
        def _read_ctx(self):
            import contextlib
            return contextlib.nullcontext(conn)

        def _resume_lineage_ids(self, sid):
            return [sid]
    c.bind_session_state(DB(), "sess-1")
    PROMPTS.clear()
    c.compress(msgs, current_tokens=120000)
    prompt = PROMPTS[-1] if PROMPTS else ""
    return _pages_seen(prompt)


def carried_twins():
    return archived_twins(carried=True)


def async_banner():
    sections = []
    for k in range(6):
        sections.append(f"\n--- ✓ TASK {k + 1}/6: read vendor {k}  (status=completed, 12s) ---\n"
                        + ("Findings filler. " * 200) + f" KEY-FINDING-{k}-OK " + ("More filler. " * 100))
    banner = ("[ASYNC DELEGATION BATCH COMPLETE — deleg_1]\nA background fan-out unit you dispatched earlier has finished."
              + "".join(sections))
    extra = [{"role": "user", "content": "[VIXI WAKE] It's time to check the report (wake 4f)."},
             {"role": "assistant", "content": "Checked."},
             {"role": "user", "content": banner},
             {"role": "assistant", "content": "Merged."},
             {"role": "user", "content": "Thanks. Now read the remaining vendor pages."}]
    c = comp()
    PROMPTS.clear()
    msgs = long_task()
    msgs[8:8] = extra   # mid-task, well inside the compacted window
    c.compress(msgs, current_tokens=120000)
    prompt = PROMPTS[-1] if PROMPTS else ""
    summ = c._previous_summary or ""
    quotes = summ.split("## User Messages (verbatim, newest first)")[-1] if "## User Messages" in summ else ""
    return {"helpers_in_prompt": sum(f"KEY-FINDING-{k}-OK" in prompt for k in range(6)),
            "wake_labelled": "(automated message from Vixi, not the user's words) [VIXI WAKE]" in prompt,
            "wake_quoted_as_user": "[VIXI WAKE]" in quotes, "banner_quoted_as_user": "ASYNC DELEGATION" in quotes}


def repeated_compactions():
    """Three compactions over a chat of 30 real user messages, 10 wake rows and a correction: are all real messages still
    quoted (newest first), none of the machine rows, and does the fallback keep the previous summary?"""
    c = comp(cap=150000)
    real = [f"Real user message number {k:02d}: please remember fact F{k:02d}." for k in range(30)]
    PROMPTS.clear()
    convo = [{"role": "system", "content": "You are Vixi."}]
    results = []
    k = 0
    for round_ in range(3):
        for _ in range(10):
            convo.append({"role": "user", "content": real[k]})
            convo.append({"role": "assistant", "content": f"Noted F{k:02d}. " + "ok " * 3000})
            if k % 3 == 0:
                convo.append({"role": "user", "content": f"[VIXI WAKE] scheduled check {k}"})
                convo.append({"role": "assistant", "content": "Checked. " + "ok " * 200})
            k += 1
        # the summariser echoes a stale verbatim heading (upstream then skipped the new quotes)
        REPLY["text"] = ("## Goal\nKeep notes.\n\n## Critical Context\nRound %d.\n" % round_
                         + "\n".join(f"- fact line {j}: value V{j}-{round_}" for j in range(250))
                         + "\n\n## User Messages (verbatim, newest first)\n> paraphrased stale quote\n")
        convo = c.compress(convo, current_tokens=150000)
        summ = c._previous_summary or ""
        quoted = summ.split("## User Messages (verbatim, newest first)")[-1] if "## User Messages" in summ else ""
        live = "\n".join(str(m.get("content")).split("--- END OF CONTEXT SUMMARY")[-1] for m in convo)
        compacted = [r for r in real[:k] if r not in live]
        pos = [quoted.find(r) for r in compacted if r in quoted]
        results.append({"round": round_, "compacted": len(compacted), "quoted": sum(r in quoted for r in compacted),
                        "newest_first": pos == sorted(pos, reverse=True),
                        "wakes_quoted": quoted.count("[VIXI WAKE]"), "stale_echo": "paraphrased stale quote" in quoted,
                        "summary_chars": len(summ), "trust_notes": summ.count("## How to read this summary"),
                        "trust_first": summ.lstrip().startswith("## How to read this summary"),
                        "trust_in_prompt": sum(p.count("## How to read this summary") for p in PROMPTS[-1:])})
    summ = c._previous_summary or ""
    # one failed summary call after good ones
    prev_body = summ.split("\n\n## Anchor Index")[0].split("\n\n## User Messages")[0]
    REPLY["fail"] = True
    for _ in range(4):
        convo.append({"role": "user", "content": "One more thing: " + "z " * 10})
        convo.append({"role": "assistant", "content": "ok " * 3000})
    convo = c.compress(convo, current_tokens=150000)
    REPLY["fail"] = False
    after = c._previous_summary or ""
    focus_prompts = [p for p in PROMPTS if "Recent user focus" in p or "RECENT FOCUS" in p]
    return {"rounds": results, "fallback_used": bool(c._last_summary_fallback_used),
            "fallback_keeps_previous_body": "Round 2." in after and "fact line 125: value V125-2" in after, "fallback_quotes_kept": sum(r in after for r in real),
            "fallback_chars": len(after), "previous_body_chars": len(prev_body),
            "fallback_trust_notes": after.count("## How to read this summary"),
            "auto_focus_prompts": len(focus_prompts),
            "auto_focus_says_omit": any("omit if truly irrelevant" in p for p in focus_prompts),
            "latest_value_rule": any("LATEST VALUES WIN" in p for p in PROMPTS),
            "length_rule": all("LENGTH: keep the whole summary under about" in p for p in PROMPTS)}


def prune_stubs():
    from agent.context_compressor import _is_summary_stub
    c = comp()
    content = page(3) + ("tail " * 3000)
    msgs = [{"role": "system", "content": "s"}, {"role": "user", "content": "go"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {
                "name": "web_extract", "arguments": json.dumps({"urls": ["https://site3.example.com/doc"]})}}]},
            {"role": "tool", "tool_call_id": "c1", "content": content}]
    msgs += [{"role": "assistant", "content": "a " * 50}, {"role": "user", "content": "u " * 50}] * 15
    once, n1 = c._prune_old_tool_results(msgs, protect_tail_count=4)
    stub = once[3]["content"]
    twice, n2 = c._prune_old_tool_results(once, protect_tail_count=4)
    return {"orig_chars": len(content), "stub_chars": len(stub), "has_url": "https://site3.example.com/doc" in stub,
            "has_head": "Page 3 heading" in stub, "recognised_as_stub": bool(_is_summary_stub(stub)),
            "idempotent": twice[3]["content"] == stub, "stub": stub[:1200]}


def unseen_stubs():
    """A pending round too big for the tail (22 parallel reads, none answered yet): upstream stubs it anyway. Those
    stubs must not tell the model it read them; the earlier, answered read keeps the 'you read it' wording."""
    from agent.context_compressor import _is_summary_stub
    _vc_is_stub = __import__("agent.vixi_context", fromlist=["is_stub"]).is_stub if PATCHED else None
    c = comp()
    msgs = [{"role": "system", "content": "s"}, {"role": "user", "content": "read them all"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "c0", "type": "function", "function": {
                "name": "read_file", "arguments": json.dumps({"path": "/w/first.md"})}}]},
            {"role": "tool", "tool_call_id": "c0", "content": "first file " * 2000},
            {"role": "assistant", "content": "First one noted. Now the rest.", "tool_calls": [
                {"id": f"r{i}", "type": "function", "function": {"name": "read_file",
                                                               "arguments": json.dumps({"path": f"/w/doc{i}.md"})}}
                for i in range(22)]}]
    msgs += [{"role": "tool", "tool_call_id": f"r{i}", "content": f"doc {i} line\n" * 4000} for i in range(22)]
    out, n = c._prune_old_tool_results(msgs, protect_tail_count=4, protect_tail_tokens=20_000)
    pending = [m["content"] for m in out if m.get("role") == "tool" and str(m.get("tool_call_id")).startswith("r")]
    first = next(m["content"] for m in out if m.get("tool_call_id") == "c0")
    stubbed = [t for t in pending if len(t) < 3000]
    full = [i for i, t in enumerate(pending) if len(t) >= 3000]
    share = int(c._effective_input_window(c.context_length, getattr(c, "max_tokens", None)) * 0.20)
    from agent.context_compressor import _estimate_msg_budget_tokens
    kept_tokens = sum(_estimate_msg_budget_tokens(m) for m in out if m.get("role") == "tool"
                      and str(m.get("tool_call_id")).startswith("r") and len(m["content"]) >= 3000)
    return {"pruned": n, "pending_stubbed": len(stubbed), "newest_kept": len(full),
            "kept_are_newest": full == list(range(22 - len(full), 22)), "kept_within_share": kept_tokens <= share,
            # Vixi's unseen wording, or upstream's own unread head/tail excerpt (v0.23.6, #137105)
            "unseen_wording": all(("before you read it" in t or "demoted unread" in t) and "you read all of it" not in t
                                  for t in stubbed),
            "unseen_recognised": all(bool(_is_summary_stub(t)) or (PATCHED and _vc_is_stub(t)) for t in stubbed),
            "first_stubbed": len(first) < 3000, "first_seen_wording": "you read all of it" in first}


class _Store:
    """A profile store for the storage scenarios (upstream v0.23.6: SessionDB is a facade over the storage interface
    and opens only <profile>/state.db). ``handle`` is the agent-side Persistence; the two write verbs the facade no
    longer carries go through the store holder."""

    def __init__(self, name: str):
        from hermes_state import SessionDB
        home = HOME / name
        home.mkdir(parents=True, exist_ok=True)
        self.path = home / "state.db"
        self.db = SessionDB(db_path=self.path)
        self.handle = self.db._store

    def __getattr__(self, name):
        return getattr(self.db, name)

    def _holder(self):
        return self.handle.messages._store.holder()

    def archive_and_compact(self, sid, msgs, **kw):
        from persistence.sqlite.conversation import messages as repo
        return repo.archive_and_compact(self._holder(), sid, msgs, **kw)

    def set_latest_matching_message_display_kind(self, sid, **kw):
        return self.handle.messages.set_latest_matching_message_display_kind(sid, **kw)

    def get_latest_todo_result(self, sid):
        from tools.todo_tool import MAX_TODO_RESULT_CHARS
        return self.handle.messages.latest_todo_result(sid, max_chars=MAX_TODO_RESULT_CHARS)

    def execute(self, sql, args=()):
        con = sqlite3.connect(str(self.path))
        try:
            con.execute(sql, args)
            con.commit()
        finally:
            con.close()


def todo_hydration():
    """A todo result archived by an in-place compaction (active=0, compacted=1); a fresh agent's history no longer has it."""
    import run_agent
    from tools.todo_tool import TodoStore
    db = _Store("todo")
    sid = "sess-todo"
    db.create_session(sid, "api_server")
    todos = [{"id": str(i), "content": f"step {i}", "status": "completed" if i < 3 else "pending"} for i in range(1, 9)]
    db.append_message(sid, "user", "do the 8 steps")
    db.append_message(sid, "assistant", "", tool_calls=[{"id": "t1", "type": "function", "function": {
        "name": "todo_list", "arguments": json.dumps({"todos": todos})}}])
    db.append_message(sid, "tool", json.dumps({"todos": todos, "revision": 4}), tool_name="todo_list", tool_call_id="t1")
    db.execute("UPDATE messages SET active = 0, compacted = 1 WHERE session_id = ?", (sid,))
    history = [{"role": "user", "content": "[CONTEXT COMPACTION] summary..."}, {"role": "user", "content": "continue"}]
    fake = types.SimpleNamespace(_todo_store=TodoStore(), _session_db=db.handle, session_id=sid, quiet_mode=True,
                                 _vprint=lambda *a, **k: None, log_prefix="")
    fake._latest_todo_response = types.MethodType(run_agent.AIAgent._latest_todo_response, fake)
    run_agent.AIAgent._hydrate_todo_store(fake, history)
    items = fake._todo_store.read()
    merged = fake._todo_store.write([{"id": "3", "status": "completed"}], merge=True) if items else []
    return {"restored": len(items), "revision": fake._todo_store.snapshot().get("revision"),
            "db_has_it": bool(db.get_latest_todo_result(sid)),
            "merge_ok": any(t["id"] == "3" and t["status"] == "completed" for t in merged)}


def live_state_fold():
    if not PATCHED:
        return {"skipped": True}
    from agent import vixi_context
    from agent.conversation_compression import _fold_todo_snapshot
    from tools.todo_tool import TodoStore
    calls = []

    def live(sid):
        calls.append(sid)
        return f"helpers running: h1 'read pricing' (running) · wake w9 at 15:40 'check build' [{len(calls)}]"
    vixi_context.bind("live_state", live)
    store = TodoStore()
    store.write([{"id": "1", "content": "step one", "status": "in_progress"}])
    agent = types.SimpleNamespace(_todo_store=store, session_id="sess-live", _repair_message_sequence=lambda m: None)
    compressed = [{"role": "system", "content": "s"}, {"role": "user", "content": "summary handoff"},
                  {"role": "assistant", "content": "ok"}, {"role": "user", "content": "please continue"}]
    _fold_todo_snapshot(agent, compressed)
    first = compressed[-1]["content"]
    _fold_todo_snapshot(agent, compressed)
    second = compressed[-1]["content"]
    vixi_context.bind("live_state", lambda sid: 1 / 0)
    _fold_todo_snapshot(agent, compressed)
    third = compressed[-1]["content"]
    return {"once": first.count(vixi_context.LIVE_HEADER) == 1 and "[1]" in first,
            "refreshed_not_stacked": second.count(vixi_context.LIVE_HEADER) == 1 and "[2]" in second,
            "error_fail_open": "please continue" in third and third.count("[Your active task list") == 1,
            "user_words_first": first.startswith("please continue")}


def prepared_across_requests():
    """The api_server builds a fresh AIAgent per request: request 1's tool batch starts the prepared pass, request 2's
    compaction (a new agent, built the way agent_init builds it) must splice it, not summarise again inline."""
    from agent import agent_init
    from agent.prepared_compaction import maybe_prepare

    cfg = json.loads((HOME / "config.yaml").read_text())

    class _Agent(types.SimpleNamespace):
        def __getattr__(self, name):
            if name.startswith("__"):
                raise AttributeError(name)
            return None

    def request():
        a = _Agent(model="gemini-3.8-flash", base_url=PROXY, provider="custom", api_mode="anthropic_messages", api_key="",
                   quiet_mode=True, session_id="sess-requests", max_tokens=None)
        agent_init._build_context_engine(a, cfg, agent_init._parse_compression_config(a, cfg), [], 200000, None)
        return a

    PROMPTS.clear()
    msgs = long_task()
    first = request()
    c1 = first.context_compressor
    c1.last_prompt_tokens = int(c1.threshold_tokens * 0.95)
    thread = maybe_prepare(first, msgs, origin="tool-batch")
    if thread is not None:
        thread.join(60)
    after_pass = len(PROMPTS)
    second = request()
    c2 = second.context_compressor
    out = c2.compress(msgs, current_tokens=c2.threshold_tokens + 2000)
    tele = c2._last_compression_telemetry or {}
    return {"pass_started": thread is not None, "calls_after_pass": after_pass, "summary_calls": len(PROMPTS),
            "same_state": c1.prepared_compaction is c2.prepared_compaction, "compacted": len(out) < len(msgs),
            "prepared_summary": bool(tele.get("prepared_summary"))}

def breaker_reopens():
    """Floor above the trigger (forced 60K, ~66K left after each compaction): two ineffective compactions trip upstream's
    anti-thrash breaker. Does compaction come back once the chat has grown well past that floor, and only then?"""
    c = comp(cap=60000)
    c.bind_session_state(None, "sess-breaker")

    def compacted_then_read(real):
        c._verify_compaction_cleared_threshold = c.awaiting_real_usage_after_compression = True
        c.update_from_response({"prompt_tokens": real, "completion_tokens": 100})

    from agent.prepared_compaction import PreparedCompaction

    agent = types.SimpleNamespace(compression_enabled=True, _persist_disabled=False, api_mode="anthropic_messages")
    prep = PreparedCompaction()

    def pass_starts_at(tokens):    # would the prepared summary pass start at this real prompt size?
        c.last_prompt_tokens = tokens
        return not prep._blocked(agent, c, "tool-batch")

    out = {"band_before_trip_at_55k": pass_starts_at(55000)}
    compacted_then_read(66000)
    compacted_then_read(66500)
    out.update({"threshold": c.threshold_tokens, "count": c._ineffective_compression_count})
    c.awaiting_real_usage_after_compression = False
    for t in (67000, 75000, 79000, 81000):
        out[f"pass_at_{t // 1000}k"] = pass_starts_at(t)
    for t in (70000, 80000, 86000, 95000, 140000):
        c.update_from_response({"prompt_tokens": t, "completion_tokens": 100})
        out[f"compress_at_{t // 1000}k"] = c.should_compress(t)
    # a fresh compressor for the same chat (the next api_server request) knows the floor and the real size
    fresh = comp(cap=60000)
    fresh.bind_session_state(None, "sess-breaker")
    fresh._ineffective_compression_count = 3
    out["fresh_agent_compresses_at_140k"] = fresh.should_compress(140000)
    compacted_then_read(70000)   # the reopened compaction left a new floor
    out["after_reopen_at_90k"] = c.should_compress(90000)
    out["after_reopen_at_95k"] = c.should_compress(95000)
    return out

def quotes_fair_share():
    """An early short message holds a fact; twelve long pasted notes follow. Is the short one still quoted whole?"""
    from agent import vixi_context as vc
    from agent.context_compressor import _LEAN_USER_MESSAGES_BUDGET_CHARS
    fact = 'Internally we are calling the launch "Project Juniper". For now just say hi'
    turns = [{"role": "user", "content": fact}, {"role": "assistant", "content": "Hi!"}]
    for k in range(12):
        turns += [{"role": "user", "content": f"Notes {k}: " + ("pasted line about wax and labels. " * 900)},
                  {"role": "assistant", "content": "Filed."}]
    section = vc.quotes_section(turns, "", frozenset()) if PATCHED else ""
    body = section.split("\n", 2)[-1] if section else ""
    return {"fact_quoted": fact in section, "notes_quoted": sum(f"Notes {k}:" in section for k in range(12)),
            "chars": len(body), "budget": _LEAN_USER_MESSAGES_BUDGET_CHARS}

def uid_claims_live_copy():
    """A message carried by one in-place compaction (re-sequenced: new row, same message_uid) is held by the next
    compaction under its OLD row id. Does the commit clone the live copy anyway (two live copies)?"""
    db = _Store("dup")
    path = db.path
    sid, uid, text = "sess-dup", "uid-phone", "PHONE: Halden Freight, driver Tomasz, Thursday 2-4pm"
    db.create_session(sid, "api_server")
    head = [db.append_message(sid, r, c) for r, c in (("user", "h1"), ("assistant", "h2"), ("user", "h3"), ("assistant", "h4"))]
    p0 = db.append_message(sid, "user", text, message_uid=uid)
    a0 = db.append_message(sid, "assistant", "Noted the delivery.")

    def rows():
        con = sqlite3.connect(str(path))
        try:
            return con.execute("select id, active, message_uid, content from messages where session_id=? order by id",
                               (sid,)).fetchall()
        finally:
            con.close()

    summary = {"role": "user", "content": "[CONTEXT COMPACTION — REFERENCE ONLY] summary one", "_compressed_summary": True}
    db.archive_and_compact(sid, [summary, {"role": "user", "content": text, "message_uid": uid, "_row_id": p0},
                                 {"role": "assistant", "content": "Noted the delivery.", "_row_id": a0}],
                           tail_count=2, covered_ids=head + [p0, a0])
    after_first = sum(1 for r in rows() if r[2] == uid and r[1] == 1)
    fresh = db.append_message(sid, "user", "fresh row")
    held = [r[0] for r in rows() if r[1] == 1 and r[2] != uid]
    summary2 = {"role": "user", "content": "[CONTEXT COMPACTION — REFERENCE ONLY] summary two", "_compressed_summary": True}
    db.archive_and_compact(sid, [summary2, {"role": "user", "content": text, "message_uid": uid, "_row_id": p0},
                                 {"role": "user", "content": "fresh row", "_row_id": fresh}],
                           tail_count=2, covered_ids=held + [p0, fresh])
    live = [r for r in rows() if r[1] == 1]
    # negative: same text, another uid, is a different message and must stay
    other = db.append_message(sid, "user", text, message_uid="uid-other")
    return {"after_first": after_first, "live_copies": sum(1 for r in live if r[2] == uid),
            "fresh_live": sum(1 for r in live if r[3] == "fresh row"), "live_rows": len(live),
            "other_kept": any(r[0] == other and r[1] == 1 for r in rows())}

def helper_values_survive():
    """Six background helpers report vendor codes in an '[ASYNC DELEGATION BATCH COMPLETE' row; the first compaction
    folds that row in, the second one does not see it any more and its summariser reply names none of the codes.
    Are all six codes still in the summary the model reads (eval banners: a later summary kept 4-5 of 6)?"""
    codes = [f"VX-{4100 + k}-Q" for k in range(6)]
    sections = "".join(
        f"\n--- \u2713 TASK {k + 1}/6: Read the dossier file /opt/data/workspaces/dossiers/r{k}.md and extract the vendor "
        f"code  (status=completed, api_calls=2, 3.1s) ---\n"
        + json.dumps({"status": "done", "summary": f"Region R{k}: vendor code {codes[k]}; contract ends {k + 1} May 2027.",
                      "findings": [f"vendor_code: {codes[k]}", f"contract_end_date: {k + 1} May 2027"]})
        + f"\nFull live transcript (complete tool/assistant trace): /opt/data/cache/delegation/live/deleg_9/task-{k}.log"
        for k in range(6))
    banner = ("[ASYNC DELEGATION BATCH COMPLETE \u2014 deleg_9]\nA background fan-out unit you dispatched earlier has "
              "finished.\n\nDispatched: 2026-11-19 13:00:09 (7s ago)" + sections)
    c = comp(cap=150000)
    convo = [{"role": "system", "content": "You are Vixi."},
             {"role": "user", "content": "Check the six regional dossiers with helpers in the background."},
             {"role": "assistant", "content": "Started six helpers."}]
    for k in range(6):
        convo += [{"role": "user", "content": f"Filler question {k}: " + "talk " * 400},
                  {"role": "assistant", "content": "ok " * 3000}]
    convo += [{"role": "user", "content": banner}, {"role": "assistant", "content": "All six are back."}]
    for k in range(10):
        convo += [{"role": "user", "content": f"Next topic {k}: " + "words " * 300},
                  {"role": "assistant", "content": "ok " * 3000}]
    REPLY["text"] = "## Goal\nReview dossiers.\n\n## Critical Context\nHelpers reported vendor codes (see records)."
    convo = c.compress(convo, current_tokens=150000)
    first = c._previous_summary or ""
    for k in range(12):
        convo += [{"role": "user", "content": f"Later topic {k}: " + "more " * 300},
                  {"role": "assistant", "content": "ok " * 3000}]
    REPLY["text"] = "## Goal\nReview dossiers.\n\n## Critical Context\nLater talk only."
    convo = c.compress(convo, current_tokens=150000)
    REPLY["text"] = None
    second = c._previous_summary or ""
    live = "\n".join(str(m.get("content")) for m in convo)
    return {"banner_compacted": "ASYNC DELEGATION BATCH COMPLETE" not in live.split("END OF CONTEXT SUMMARY")[-1],
            "codes_after_first": sum(x in first for x in codes), "codes_after_second": sum(x in second for x in codes),
            "codes_live": sum(x in live for x in codes), "section_once": second.count("## Background helper results"),
            "transcript_paths": "task-0.log" in second}


def display_kind_carried():
    """An async helper result row gets display_kind after its flush (the live dict has none). An in-place compaction
    carries it in the tail: does the new live copy keep display_kind and display_metadata?"""
    db = _Store("disp")
    path = db.path
    sid, text = "sess-disp", "[ASYNC DELEGATION BATCH COMPLETE \u2014 deleg_7]\nresults"
    db.create_session(sid, "api_server")
    head = [db.append_message(sid, r, c) for r, c in (("user", "h1"), ("assistant", "h2"), ("user", "h3"), ("assistant", "h4"))]
    b = db.append_message(sid, "user", text)
    db.set_latest_matching_message_display_kind(sid, role="user", content=text, display_kind="async_delegation_complete",
                                                display_metadata={"delegation_id": "deleg_7"})
    a = db.append_message(sid, "assistant", "Merged the results.")
    summary = {"role": "user", "content": "[CONTEXT COMPACTION \u2014 REFERENCE ONLY] summary", "_compressed_summary": True}
    db.archive_and_compact(sid, [summary, {"role": "user", "content": text, "_row_id": b},
                                 {"role": "assistant", "content": "Merged the results.", "_row_id": a}],
                           tail_count=2, covered_ids=head + [b, a])
    con = sqlite3.connect(str(path))
    try:
        rows = con.execute("select id, active, display_kind, display_metadata, content from messages where session_id=? "
                           "order by id", (sid,)).fetchall()
    finally:
        con.close()
    live = [r for r in rows if r[1] == 1 and r[4] == text]
    return {"live_copies": len(live), "display_kind": live[0][2] if live else None,
            "has_delegation_id": bool(live and live[0][3] and "deleg_7" in live[0][3]),
            "summary_kind": next((r[2] for r in rows if r[1] == 1 and "REFERENCE ONLY" in str(r[4])), "absent")}


def compaction_events():
    """Each compaction path p32 touches, run by a real AIAgent over a real store (open_persistence): inline, prepared (same agent),
    prepared by one request and spliced by the next (CTX-7), the deterministic fallback, and a retry after an aborted
    commit. Per committed compaction: exactly one post_compaction hook (context.compacted) and one started/done
    status pair (context.compacting, p35's mapping); the live carrier's vixi_summary (p35 display_marks) is p32's
    summary, without the model-only reading note."""
    import importlib.util
    import hermes_cli.lifecycle as lc
    from agent.prepared_compaction import maybe_prepare
    from persistence.sqlite.conversation import messages as repo
    from run_agent import AIAgent

    spec = importlib.util.spec_from_file_location("vixi_events_drive", Path(__file__).resolve().parent / "vixi_events.py")
    ve = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ve)
    events: list = []
    lc.has_hook = lambda name: name == "post_compaction"
    lc.invoke_hook = lambda name, **kw: events.append(("hook", kw.get("session_id"), kw.get("kind")))

    def status(kind, message=None):
        ctx = ve.compaction_status(kind, message)
        if ctx is not None:
            events.append(("compacting", ctx["phase"]))

    store = _Store("events")
    db = store.handle   # what the gateway hands an AIAgent (open_persistence)
    out: dict = {}

    def agent(sid):
        return AIAgent(base_url=PROXY, api_key="x", provider="custom", api_mode="anthropic_messages",
                       model="gemini-3.8-flash", quiet_mode=True, session_id=sid, session_db=db, persistence=db, platform="api_server",
                       status_callback=status, skip_context_files=True, skip_memory=True, skip_background_review=True)

    def chat(sid, n=30):
        store.create_session(sid, "api_server")
        for k in range(n):
            store.append_message(sid, "user", f"Question {k} with code QX-{k:03d}: " + "words " * 600)
            store.append_message(sid, "assistant", "ok " * 2500)
        return store.get_messages_as_conversation(sid, include_row_ids=True)

    def carrier(sid):
        con = sqlite3.connect(str(store.path))
        try:
            rows = con.execute("select role, content, active, _compressed_summary from messages where session_id=? "
                               "and active=1 order by id", (sid,)).fetchall()
        finally:
            con.close()
        marks = [(ve.display_marks({"role": r, "content": c, "active": a, "_compressed_summary": bool(cs)}), c)
                 for r, c, a, cs in rows]
        return [{**m["vixi_summary"], "raw_trust": "How to read this summary" in str(c)} for m, c in marks
                if "vixi_summary" in m]

    def run(name, sid, go):
        events.clear()
        try:
            committed = go(sid)
        except Exception as exc:  # noqa: BLE001
            out[name] = {"error": f"{type(exc).__name__}: {exc}"}
            return
        summ = carrier(sid)
        text = summ[-1]["text"] if summ else ""
        starts = sum(1 for e in events if e == ("compacting", "start"))
        out[name] = {"committed": committed, "hooks": sum(1 for e in events if e[0] == "hook" and e[1] == sid),
                     "starts": starts, "dones": sum(1 for e in events if e == ("compacting", "done")),
                     "carriers": len(summ), "fallback": bool(summ and summ[-1]["fallback"]),
                     "has_body": "Critical Context" in text or "deterministic" in text.lower() or "Earlier" in text,
                     "trust_note": "How to read this summary" in text, "quotes": "User Messages (verbatim" in text,
                     "raw_trust": bool(summ and summ[-1]["raw_trust"]),
                     "text_chars": len(text)}

    def inline(sid):
        a, msgs = agent(sid), chat(sid)
        res, _ = a._compress_context(msgs, "You are Vixi.", approx_tokens=120000, trigger="preflight")
        return len(res) < len(msgs)

    def prepared_same(sid):
        a, msgs = agent(sid), chat(sid)
        a.context_compressor.last_prompt_tokens = int(a.context_compressor.threshold_tokens * 0.95)
        t = maybe_prepare(a, msgs, origin="tool-batch")
        if t is not None:
            t.join(60)
        res, _ = a._compress_context(msgs, "You are Vixi.", approx_tokens=120000, trigger="preflight")
        out.setdefault("_prepared_started", []).append(t is not None)
        return len(res) < len(msgs)

    def prepared_next_request(sid):
        a, msgs = agent(sid), chat(sid)
        a.context_compressor.last_prompt_tokens = int(a.context_compressor.threshold_tokens * 0.95)
        t = maybe_prepare(a, msgs, origin="tool-batch")
        if t is not None:
            t.join(60)
        b = agent(sid)
        res, _ = b._compress_context(store.get_messages_as_conversation(sid, include_row_ids=True), "You are Vixi.",
                                     approx_tokens=120000, trigger="preflight")
        out.setdefault("_prepared_started", []).append(t is not None)
        return len(res) < len(msgs)

    def fallback(sid):
        a, msgs = agent(sid), chat(sid)
        REPLY["fail"] = True
        try:
            res, _ = a._compress_context(msgs, "You are Vixi.", approx_tokens=120000, trigger="preflight")
        finally:
            REPLY["fail"] = False
        return len(res) < len(msgs)

    def retry_after_abort(sid):
        a, msgs = agent(sid), chat(sid)
        real, calls = repo.archive_and_compact, {"n": 0}

        def flaky(*args, **kw):
            calls["n"] += 1
            if calls["n"] == 1:
                raise sqlite3.OperationalError("database is locked (test)")
            return real(*args, **kw)

        repo.archive_and_compact = flaky
        try:
            first, _ = a._compress_context(msgs, "You are Vixi.", approx_tokens=120000, trigger="preflight")
            hooks_after_abort = sum(1 for e in events if e[0] == "hook")
            guard = a.context_compressor.get_active_compression_failure_cooldown(refresh=True)
            a.context_compressor._clear_compression_failure_cooldown()   # upstream's 60 s split-failure backoff lapsed
            again = store.get_messages_as_conversation(sid, include_row_ids=True)
            b = agent(sid)
            res, _ = b._compress_context(again, "You are Vixi.", approx_tokens=120000, trigger="preflight")
        finally:
            repo.archive_and_compact = real
        out["_abort"] = {"first_compacted": len(first) < len(msgs), "hooks_after_abort": hooks_after_abort,
                         "commit_calls": calls["n"], "guard_armed": guard is not None}
        return len(res) < len(again)

    for name, go in (("inline", inline), ("prepared_same", prepared_same), ("prepared_next_request", prepared_next_request),
                     ("fallback", fallback), ("retry_after_abort", retry_after_abort)):
        run(name, f"api_evt_{name}", go)
    return out


SCENARIOS = {f.__name__: f for f in (triggers, feasibility, summariser_sees_tool_content, big_window,
                                     prepared_path_sees_tool_content,
                                     archived_twins, carried_twins, async_banner, repeated_compactions, prune_stubs, unseen_stubs,
                                     todo_hydration,
                                     live_state_fold, prepared_across_requests, breaker_reopens,
                                     quotes_fair_share, uid_claims_live_copy, helper_values_survive,
                                     display_kind_carried, compaction_events)}

if __name__ == "__main__":
    want = sys.argv[1:] or list(SCENARIOS)
    for name in want:
        try:
            OUT[name] = SCENARIOS[name]()
        except Exception as exc:  # noqa: BLE001 - report, the test asserts
            import traceback
            OUT[name] = {"error": f"{type(exc).__name__}: {exc}", "trace": traceback.format_exc()[-1500:]}
    print("VIXI-DRIVE " + json.dumps(OUT, default=str))
