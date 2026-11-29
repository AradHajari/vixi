"""HLP-3 / HLP-1 (docs/handoffs/context/DESIGN.md): board_read is brief and capped at 12 KB with after/more paging,
finished helpers are counted not listed, board_read(member) pages a helper's stored full result, a helper's
"Finished (" notice never repeats its summary in the root's mail, and the pending wake-up list is injected only when
its ids changed since the list still in the conversation."""
from __future__ import annotations

import json

import pytest

from hermes_cloud.hermes_plugin import delegation_ext, swarm, swarm_a2, swarm_events, swarm_store, swarm_wake

CAP = 12 * 1024


@pytest.fixture
def s(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    store = swarm_store.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    swarm_store.set_default(store)
    yield store
    swarm_store.set_default(None)


def call(name, params=None, **kw):
    return swarm.call(name, params or {}, **kw)


def size(r):
    return len(json.dumps(r, ensure_ascii=False).encode("utf-8"))


def big_board(s, n=500):
    run = s.ensure_run("chat")["id"]
    for start in range(0, n, 100):
        s.add_items(run, [{"title": f"T{i} " + "t" * 190, "detail": "d" * 3000} for i in range(start, start + 100)],
                    created_by="root")
    notes = [{"by": "sa_x", "at": 1.0, "text": f"note {k} " + "n" * 990} for k in range(20)]
    with s.tx() as cx:   # the worst case update_item allows: 20 notes of 1000 chars, a 16 KB inline output
        cx.execute("UPDATE board SET notes=?, output=? WHERE run_id=?", (json.dumps(notes), json.dumps("o" * 16000), run))
    return run


def pages(params, session="chat"):
    out, after = [], None
    while True:
        r = call("board_read", {**params, **({"after": after} if after else {})}, session_id=session)
        assert r["ok"], r
        out.append(r)
        if "next_after" not in r:
            return out
        after = r["next_after"]


# ---------------------------------------------------------------------------------------------- brief + paging
def test_a_500_item_board_pages_in_12kb_brief_pages(s):
    big_board(s)
    got = pages({})
    assert len(got) > 1
    ids = [i["id"] for p in got for i in p["items"]]
    assert ids == [f"b{i}" for i in range(1, 501)]
    seen = 0
    for p in got:
        assert size(p) <= CAP and len(json.dumps(p).encode()) <= CAP
        seen += len(p["items"])
        if "next_after" in p:
            assert p["more"] == 500 - seen and p["next_after"] == p["items"][-1]["id"]
            assert f'board_read(after="{p["next_after"]}")' in p["hint"]
        else:
            assert "more" not in p and seen == 500
    it = got[0]["items"][0]
    assert set(it) <= {"id", "status", "owner", "title", "deps", "version", "note", "has_output", "yours"}
    assert len(it["title"]) <= 100 and len(it["note"]) <= 200 and it["note"].startswith("note 19")
    assert it["has_output"] is True and "detail" not in it and "output" not in it and "notes" not in it


def test_detail_returns_full_items_still_bounded(s):
    big_board(s, 100)
    got = pages({"detail": True})
    assert [i["id"] for p in got for i in p["items"]] == [f"b{i}" for i in range(1, 101)]
    for p in got:
        assert size(p) <= CAP
    it = got[0]["items"][0]
    assert len(it["detail"]) <= 600 and len(it["output"]) <= 1500 and it["version"] >= 1
    assert len(it["notes"]) == swarm.DETAIL_NOTES and it["notes_more"] == 20 - swarm.DETAIL_NOTES
    assert all(len(n["text"]) <= 400 for n in it["notes"]) and it["notes"][-1]["text"].startswith("note 19")
    assert "detail=true" in got[0]["hint"]


def test_filters_page_too_and_a_bad_cursor_is_an_error(s):
    run = big_board(s, 300)
    with s.tx() as cx:
        cx.execute("UPDATE board SET status='done', owner='sa_x' WHERE run_id=? AND CAST(SUBSTR(id, 2) AS INTEGER) % 3 = 0",
                   (run,))
    got = pages({"status": "done"})
    assert [i["id"] for p in got for i in p["items"]] == [f"b{i}" for i in range(3, 301, 3)]
    assert len(got) > 1 and 'status="done"' in got[0]["hint"]
    assert [i["id"] for p in pages({"owner": "sa_x"}) for i in p["items"]] == [f"b{i}" for i in range(3, 301, 3)]
    assert call("board_read", {"after": "b297"}, session_id="chat")["items"][0]["id"] == "b298"
    assert call("board_read", {"after": "zz"}, session_id="chat")["error"]["code"] == "invalid"
    # the store pages without loading the board; the old call shape still returns everything
    assert [i["id"] for i in s.board(run, after="b10", limit=3)] == ["b11", "b12", "b13"]
    assert len(s.board(run)) == 300 and s.board_count(run, status="done", after="b150") == 50


def test_finished_helpers_are_counted_not_listed(s):
    s.ensure_run("chat")
    for i in range(40):
        s.record_child_start("chat", f"sa_{i}", child_session_id=f"k{i}", goal=f"Piece {i} " + "g" * 300,
                             node="Mac")
    for i in range(37):
        s.record_child_finish(f"sa_{i}", status="failed" if i == 5 else "done", summary="S" * 3000)
    s.member_progress("sa_38", step="step " + "x" * 300)
    r = call("board_read", {}, session_id="chat")
    assert size(r) <= CAP
    listed = {m["id"] for m in r["members"]}
    assert listed == {"root", "sa_37", "sa_38", "sa_39"}
    assert all(len(m["goal"]) <= 100 and "summary" not in m for m in r["members"])
    assert next(m for m in r["members"] if m["id"] == "sa_38")["step"].startswith("step ")
    assert r["finished"] == {"done": 36, "failed": 1}
    assert len(r["finished_ids"]) == swarm.FINISHED_IDS_MAX and r["finished_ids"][0] == {"id": "sa_36", "status": "done"}
    assert {"id": "sa_5", "status": "failed"} not in r["finished_ids"]   # older than the newest 30


# ---------------------------------------------------------------------------------------------- board_read(member)
def finished_helper(s, chat="chat", mid="sa_a", kid="ka", **kw):
    run = s.ensure_run(chat)["id"]
    s.record_child_start(chat, mid, child_session_id=kid, goal="Research the market")
    s.record_child_finish(mid, run_id=run, status="done", **kw)
    return run


def test_member_result_pages_the_stored_file_in_8kb_pages(s, tmp_path):
    run = finished_helper(s, summary="short summary")
    text = "".join(chr(97 + i % 26) for i in range(20000)) + "END"
    path = tmp_path / "swarm" / run / "sa_a.result.txt"     # what delegation_ext.offload writes
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    got, off = [], 0
    while off is not None:
        r = call("board_read", {"member": "sa_a", "offset": off}, session_id="chat")
        assert r["ok"] and r["member"] == "sa_a" and r["status"] == "done" and r["total_chars"] == len(text)
        assert r["goal"] == "Research the market" and len(r["text"]) <= swarm.RESULT_PAGE and r["offset"] == off
        got.append(r["text"])
        if r["next_offset"] is not None:
            assert f'board_read(member="sa_a", offset={r["next_offset"]})' in r["hint"]
        off = r["next_offset"]
    assert len(got) == 3 and [len(g) for g in got] == [8192, 8192, len(text) - 16384] and "".join(got) == text
    # a helper reads a teammate's result in its own run; the result_ref file wins over the conventional one
    s.record_child_start("chat", "sa_b", child_session_id="kb", goal="Write")
    (tmp_path / "swarm" / run / "custom.txt").write_text("FROM-REF", encoding="utf-8")
    with s.tx() as cx:
        cx.execute("UPDATE members SET result_ref=? WHERE id='sa_a'", (f"swarm/{run}/custom.txt",))
    assert call("board_read", {"member": "sa_a"}, session_id="kb")["text"] == "FROM-REF"


def test_member_result_falls_back_to_the_row_and_survives_the_run_ending(s):
    run = finished_helper(s, summary="the summary", result={"findings": ["f1"]})
    s.set_run_status(run, "done")
    assert s.active_run("chat") is None
    r = call("board_read", {"member": "sa_a"}, session_id="chat")
    assert r["ok"] and r["text"].startswith("the summary") and '"f1"' in r["text"] and r["next_offset"] is None
    assert call("board_read", {"member": "sa_a", "offset": -1}, session_id="chat")["error"]["code"] == "invalid"


def test_member_result_refuses_a_ref_outside_the_swarm_dir(s, tmp_path):
    finished_helper(s, summary="ok")
    (tmp_path / "outside.txt").write_text("SECRET", encoding="utf-8")
    for ref in ("outside.txt", "swarm/../outside.txt", str(tmp_path / "outside.txt"), "../outside.txt"):
        with s.tx() as cx:
            cx.execute("UPDATE members SET result_ref=? WHERE id='sa_a'", (ref,))
        r = call("board_read", {"member": "sa_a"}, session_id="chat")
        assert r["ok"] is False and r["error"]["code"] == "refused" and "SECRET" not in json.dumps(r), ref


def test_member_of_another_chat_is_not_found(s):
    finished_helper(s, chat="other", mid="sa_x", kid="kx", summary="theirs")
    s.ensure_run("chat")
    for who in ("chat", "nobody-run"):
        r = call("board_read", {"member": "sa_x"}, session_id=who)
        assert r["error"]["code"] == "not_found" and r["error"]["hint"] and "theirs" not in json.dumps(r)
    assert call("board_read", {"member": "root"}, session_id="chat")["error"]["code"] == "not_found"
    assert call("board_read", {"member": "sa_x"}, session_id="other")["text"] == "theirs"


# ---------------------------------------------------------------------------------------------- Finished mail
def test_finished_notice_never_repeats_the_summary_in_root_mail(s, monkeypatch):
    run = s.ensure_run("chat")["id"]
    for mid in ("sa_a", "sa_b", "sa_c"):
        s.record_child_start("chat", mid, child_session_id=f"k{mid}", goal=f"Goal {mid}")
    batches = [[("sa_a", True), ("sa_b", False)]]
    monkeypatch.setattr(delegation_ext, "background_batches", lambda rid: batches if rid == run else [])
    swarm_a2.record_child_finish("sa_a", status="done", summary="SUMMARY-A " + "a" * 400)
    s.send(run, "sa_b", "root", "progress from b")
    ctx = swarm.pre_llm_call(session_id="chat")["context"]
    assert ('- sa_a finished (done); its batch reports when the rest end; board_read(member="sa_a") has its result now'
            in ctx)
    assert "SUMMARY-A" not in ctx and "progress from b" in ctx and s.unread_count(run, "root") == 0
    # the batch ended (its batch-complete row carries the summaries): the notice is taken silently
    batches[0][1] = ("sa_b", True)
    swarm_a2.record_child_finish("sa_b", status="failed", summary="SUMMARY-B")
    assert swarm.pre_llm_call(session_id="chat") is None and s.unread_count(run, "root") == 0
    # a helper in no known batch (synchronous, or after a restart): taken silently; other mail still shows
    swarm_a2.record_child_finish("sa_c", status="done", summary="SUMMARY-C")
    s.send(run, "system", "root", "Finished (budget) is not a helper notice", kind="system", resolve=False)
    ctx = swarm.pre_llm_call(session_id="chat")["context"]
    assert "SUMMARY-C" not in ctx and "sa_c finished" not in ctx and "is not a helper notice" in ctx
    assert s.unread_count(run, "root") == 0


def test_batch_lookup_failure_never_breaks_the_turn(s, monkeypatch):
    run = s.ensure_run("chat")["id"]
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")

    def boom(rid):
        raise RuntimeError("no registry")
    monkeypatch.setattr(delegation_ext, "background_batches", boom)
    swarm_a2.record_child_finish("sa_a", status="done", summary="SUMMARY-A")
    s.send(run, "sa_a", "root", "hello root")
    ctx = swarm.pre_llm_call(session_id="chat")["context"]
    assert "hello root" in ctx and "SUMMARY-A" not in ctx


# ---------------------------------------------------------------------------------------------- wake list dedupe
def wake(note, after_s=600):
    r = swarm_wake.call({"after_s": after_s, "note": note}, session_id="chat")
    assert r["ok"], r
    return r["wake_id"]


def user_row(text, api=None):
    row = {"role": "user", "content": text}
    if api is not None:
        row["api_content"] = api
    return row


def test_wake_list_is_injected_only_when_its_ids_changed(s):
    s.heartbeat([])
    w1 = wake("check the build")
    first = swarm_wake.pre_llm_call(session_id="chat", conversation_history=[user_row("hi")])
    assert first and w1 in first["context"]
    hist = [user_row("hi", "hi\n\n" + first["context"]), {"role": "assistant", "content": "ok"}, user_row("next")]
    assert swarm_wake.pre_llm_call(session_id="chat", conversation_history=hist) is None    # same ids: already there
    # content parts and a block followed by other hook context parse too
    parts = [user_row([{"type": "text", "text": "hi"}, {"type": "text", "text": first["context"] + "\n\n[Other]\n- x"}])]
    assert swarm_wake.pre_llm_call(session_id="chat", conversation_history=parts) is None
    w2 = wake("check the deploy")
    again = swarm_wake.pre_llm_call(session_id="chat", conversation_history=hist)
    assert again and w1 in again["context"] and w2 in again["context"]                    # a new wake: listed
    hist.append(user_row("later", "later\n\n" + again["context"]))
    assert swarm_wake.pre_llm_call(session_id="chat", conversation_history=hist) is None
    swarm_wake.call({"cancel": w1}, session_id="chat")
    assert w1 not in swarm_wake.pre_llm_call(session_id="chat", conversation_history=hist)["context"]   # one gone
    # compacted or rewound history without the block: listed again; no history at all: as before
    assert swarm_wake.pre_llm_call(session_id="chat", conversation_history=[user_row("summary of earlier turns")])
    assert swarm_wake.pre_llm_call(session_id="chat", conversation_history=None)
    assert swarm_wake.pre_llm_call(session_id="chat")
