"""p42 / vixi_session_args: any-word retry, batched calls, explicit errors (stdlib; no hermes-agent needed)."""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ["VIXI_RECALL_R4H1"] = "1"   # the flag is default OFF; these tests cover the ON behaviour

import vixi_session_args as vsa  # noqa: E402


def _fake_search(hits_for):
    calls = []

    def session_search(query="", role_filter=None, limit=None, db=None, current_session_id=None, session_id=None,
                       around_message_id=None, window=5, sort=None, profile=None, detail="adaptive", after=None,
                       before=None, exclude_session_ids=None):
        calls.append(query)
        if session_id:
            return json.dumps({"success": True, "mode": "read", "session_id": session_id})
        if not query:
            return json.dumps({"success": True, "mode": "browse", "results": [{"session_id": "x"}]})
        res = hits_for(query)
        return json.dumps({"success": True, "mode": "discover", "query": query, "results": res, "count": len(res),
                           **({} if res else {"message": "No matching sessions found."})})
    return session_search, calls


def test_relaxed_query_drops_stopwords_keeps_phrases():
    assert vsa.relaxed_query("Gina DoorDash") == '"Gina" OR "DoorDash"'
    assert vsa.relaxed_query('what did "dance studio" Gina decide') == '"dance studio" OR "Gina" OR "decide"'
    assert vsa.relaxed_query("dance") is None                    # one word cannot relax
    assert vsa.relaxed_query("dance OR studio") is None          # explicit operators: the caller's semantics
    assert vsa.relaxed_query("the and of") is None
    assert vsa.relaxed_query("Jon's shop") == '"Jon" OR "shop"'   # apostrophes never reach FTS5 bare


def test_empty_and_query_walks_the_ladder_and_says_which_rung():
    fn, calls = _fake_search(lambda q: [{"session_id": "chat-3"}] if " OR " in q else [])
    out = json.loads(vsa.wrap_search(fn)(query="Gina DoorDash job", db=None, current_session_id="c"))
    assert calls == ["Gina DoorDash job", 'gina* doordash* "job"', 'gina* OR doordash* OR "job"']
    assert out["results"] == [{"session_id": "chat-3"}] and out["query"] == "Gina DoorDash job"
    assert out["match"] == "any_word" and "best partial matches" in out["note"]


def test_stems_match_other_word_forms():
    assert vsa.stem("dancing") == vsa.stem("danced") == vsa.stem("dances") == vsa.stem("dance") == "danc"
    assert vsa.stem("friendship") == "friend" and vsa.stem("graduation") == "gradu" and vsa.stem("cities") == "city"
    assert vsa.ladder("dance studio decided") == [("stemmed", "danc* studio* decid*"),
                                                  ("any_word", "danc* OR studio* OR decid*")]
    assert vsa.ladder("cities") == [("stemmed", "city*")]
    assert vsa.ladder("dance OR studio") == [] and vsa.ladder("danc*") == []   # explicit FTS5: caller's semantics
    assert vsa.ladder("job 2023") == [("any_word", '"job" OR "2023"')]          # short words and numbers stay exact
    fn, calls = _fake_search(lambda q: [{"session_id": "s", "detail": "full"}] if q.startswith("danc*") else [])
    out = json.loads(vsa.wrap_search(fn)(query="dancing classes"))
    assert out["match"] == "stemmed" and out["relaxed_query"] == "danc* class*" and "word stems" in out["note"]


def test_default_limit_is_eight_and_caller_limit_wins():
    seen = []

    def fn(query="", role_filter=None, limit=None, db=None, current_session_id=None, session_id=None,
           around_message_id=None, window=5, sort=None, profile=None, detail="adaptive", after=None, before=None,
           exclude_session_ids=None):
        seen.append(limit)
        return json.dumps({"success": True, "mode": "discover", "results": [{"session_id": "a", "detail": "full"}]})
    w = vsa.wrap_search(fn)
    w(query="tea"), w(query="tea", limit=2)
    assert seen == [8, 2]


def test_compact_hits_get_neighbouring_turns():
    def fn(query="", role_filter=None, limit=None, db=None, current_session_id=None, session_id=None,
           around_message_id=None, window=5, sort=None, profile=None, detail="adaptive", after=None, before=None,
           exclude_session_ids=None):
        if session_id:
            assert window == vsa.CONTEXT_TURNS and current_session_id == "cur"
            return json.dumps({"success": True, "mode": "scroll", "messages": [
                {"id": around_message_id - 1, "role": "user", "content": "x" * 900},
                {"id": around_message_id, "role": "assistant", "content": "the match"}]})
        return json.dumps({"success": True, "mode": "discover", "results": [
            {"session_id": "a", "match_message_id": 5, "detail": "full", "messages": [{"id": 5}]},
            {"session_id": "b", "match_message_id": 9, "detail": "compact", "messages": [{"id": 9}]}]})
    out = json.loads(vsa.wrap_search(fn)(query="tea", current_session_id="cur"))
    a, b = out["results"]
    assert a["messages"] == [{"id": 5}] and b["detail"] == "compact+context" and out["match"] == "all_words"
    assert [m["id"] for m in b["messages"]] == [8, 9] and len(b["messages"][0]["content"]) == vsa.CONTEXT_MAX_CHARS + 1


def test_date_is_a_filter_on_the_chat_start_with_fallback():
    assert vsa.date_window("2023-05-20") == ("2023-05-20", "2023-05-21")
    assert vsa.date_window("2023/12") == ("2023-12-01", "2024-01-01") and vsa.date_window("May 20") is None
    got = []

    def call(a):
        got.append(a)
        res = [{"session_id": "z"}] if not a.get("after") else []
        return json.dumps({"success": True, "mode": "discover", "results": res})
    out = json.loads(vsa.route({"query": "tea", "date": "2023-05-20"}, call))
    assert got[0] == {"query": "tea", "after": "2023-05-20", "before": "2023-05-21"} and got[1] == {"query": "tea"}
    assert out["results"] == [{"session_id": "z"}] and "other dates" in out["note"]
    got.clear()
    out = json.loads(vsa.route({"query": "tea", "date": "2023-05-20"},
                               lambda a: (got.append(a), json.dumps({"success": True, "mode": "discover",
                                                                       "results": [{"session_id": "d"}]}))[1]))
    assert len(got) == 1 and out["date_filter"]["matched"] is True
    assert vsa.route({"query": "tea"}, call) is None                        # no date: the caller runs it


def test_hits_are_untouched_and_retry_miss_explains():
    fn, calls = _fake_search(lambda q: [{"session_id": "a"}])
    wrapped = vsa.wrap_search(fn)
    assert json.loads(wrapped(query="Gina store"))["results"] == [{"session_id": "a"}] and len(calls) == 1
    fn2, calls2 = _fake_search(lambda q: [])
    out = json.loads(vsa.wrap_search(fn2)("Jean John city"))     # positional query (frozen upstream order)
    assert len(calls2) == 3 and out["results"] == [] and out["match"] == "none" and "message" not in out
    assert "no lexical match" in out["note"].lower() and "synonyms" in out["note"] and "not proof" in out["note"]
    assert vsa.wrap_search(vsa.wrap_search(fn)) is not None


def test_calls_string_runs_each_search():
    fn, calls = _fake_search(lambda q: [{"session_id": q}])
    run = lambda a: fn(**a)  # noqa: E731
    raw = json.dumps([{"name": "session_search", "arguments": {"query": "DoorDash"}},
                      {"name": "session_search", "arguments": {"calls": json.dumps(
                          [{"name": "session_search", "arguments": {"query": "Gina"}}])}}])
    out = json.loads(vsa.route({"calls": raw}, run))
    assert out["mode"] == "batch" and [r["arguments"]["query"] for r in out["results"]] == ["DoorDash", "Gina"]
    assert calls == ["DoorDash", "Gina"]


def test_query_list_and_batch_cap():
    fn, calls = _fake_search(lambda q: [])
    out = json.loads(vsa.route({"query": ["a b", "c d", "e", "f", "g", "h", "i"]}, lambda a: fn(**a)))
    assert out["count"] == vsa.MAX_BATCH and "not run" in out["note"] and len(calls) == vsa.MAX_BATCH


def test_malformed_arguments_error_not_browse():
    run = lambda a: (_ for _ in ()).throw(AssertionError("must not run"))  # noqa: E731
    for bad in ({"calls": "[{not json"}, {"calls": [{"name": "web_search", "arguments": {"query": "x"}}]},
                {"q": "Gina"}, {"query": {"text": "x"}}, "Gina"):
        out = json.loads(vsa.route(bad, run))
        assert out["success"] is False and "session_search(query=" in out["error"], bad
    # ordinary calls pass through (None = the caller runs them as before)
    assert vsa.route({}, run) is None and vsa.route({"limit": 5}, run) is None
    assert vsa.route({"query": "Gina", "foo": 1}, run) is None and vsa.route({"session_id": "s1"}, run) is None


def test_registry_entry_wrapped():
    class Entry:
        def __init__(self):
            self.handler = lambda args, **kw: json.dumps({"ok": True, "args": args})

    class Reg:
        e = Entry()

        def get_entry(self, name):
            return self.e

    reg = Reg()
    assert vsa.wrap_entry(reg)
    out = json.loads(reg.e.handler({"calls": '[{"name":"session_search","arguments":{"query":"x"}}]'}, db=1))
    assert out["results"][0]["result"] == {"ok": True, "args": {"query": "x"}}
    assert json.loads(reg.e.handler({"query": "y"}))["args"] == {"query": "y"}


def test_flag_off_is_upstream(monkeypatch):
    monkeypatch.delenv("VIXI_RECALL_R4H1", raising=False)
    fn, calls = _fake_search(lambda q: [])
    out = json.loads(vsa.wrap_search(fn)(query="Gina DoorDash job", db=None, current_session_id="c"))
    assert calls == ["Gina DoorDash job"] and out.get("count") == 0 and "match" not in out   # no ladder, no note
    assert vsa.route({"calls": "[]"}, lambda a: "x") is None
    assert vsa.route({"query": ["a b", "c d"]}, lambda a: "x") is None
