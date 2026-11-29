"""vixi-memory chats.py: ``memory_tree search`` also finds the user's past chat messages (state.db), word for word, with
their day: any query word (OR), stemmed ("episodes" finds "episode"), best match first, never the current chat, never a
hidden source, never in a chat other people read."""
from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_vixi_memory import Ctx, call, load_plugin  # noqa: E402

DAY = 1685100000.0   # 2023-05-26


def make_db(path: Path, rows: list[tuple[str, str, str, str, float]]) -> None:
    con = sqlite3.connect(path)
    con.executescript("""
        CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT);
        CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT,
                               timestamp REAL, active INTEGER NOT NULL DEFAULT 1);
        CREATE VIRTUAL TABLE messages_fts USING fts5(content);
    """)
    for sid, source, role, text, ts in rows:
        con.execute("INSERT OR IGNORE INTO sessions VALUES (?, ?)", (sid, source))
        cur = con.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)", (sid, role, text, ts))
        con.execute("INSERT INTO messages_fts (rowid, content) VALUES (?, ?)", (cur.lastrowid, text))
    con.commit()
    con.close()


@pytest.fixture
def chats():
    load_plugin()
    import importlib
    return importlib.import_module("vixi_memory.chats")


def test_any_word_stemmed_ranked_with_day(tmp_path, chats):
    db = tmp_path / "state.db"
    make_db(db, [
        ("c1", "cli", "user", "I just finished episode 12 of the My Favorite Murder podcast.", DAY),
        ("c2", "cli", "user", "I have finished around 15 episodes of How I Built This.", DAY + 86400),
        ("c3", "cli", "user", "Weather is nice today.", DAY),
    ])
    out = chats.find(db, "My Favorite Murder episodes", "")
    assert {r["chat"] for r in out} == {"c1", "c2"} and out[0]["chat"] == "c1"
    assert out[0]["when"] == "2023-05-26" and out[0]["who"] == "user" and "episode 12" in out[0]["text"]


def test_no_and_requirement_across_a_message(tmp_path, chats):
    db = tmp_path / "state.db"
    make_db(db, [("c1", "cli", "user", "My grandmother left me a silver necklace.", DAY),
                 ("c2", "cli", "user", "I bought earrings at a market stall.", DAY)])
    out = chats.find(db, "jewelry pieces acquired necklace earrings", "")
    assert {r["chat"] for r in out} == {"c1", "c2"}


def test_excludes_current_chat_and_hidden_sources(tmp_path, chats):
    db = tmp_path / "state.db"
    make_db(db, [("now", "cli", "user", "my cat Luna sheds", DAY), ("h", "tool", "user", "my cat Luna sheds", DAY),
                 ("old", "cli", "user", "my cat Luna sheds a lot", DAY)])
    assert [r["chat"] for r in chats.find(db, "cat Luna", "now")] == ["old"]


def test_per_chat_cap_and_k(tmp_path, chats):
    db = tmp_path / "state.db"
    make_db(db, [("c1", "cli", "user", f"coffee order number {i}", DAY + i) for i in range(10)]
            + [(f"x{i}", "cli", "user", f"coffee with friend {i}", DAY) for i in range(10)])
    out = chats.find(db, "coffee", "")
    assert len(out) == chats.K and sum(1 for r in out if r["chat"] == "c1") <= chats.PER_CHAT


def test_missing_or_broken_db_is_empty(tmp_path, chats):
    assert chats.find(tmp_path / "none.db", "anything", "") == []
    (tmp_path / "bad.db").write_text("not sqlite")
    assert chats.find(tmp_path / "bad.db", "anything", "") == []
    assert chats.find(tmp_path / "bad.db", "the of", "") == []


def test_long_message_snippet_keeps_the_matching_sentence(tmp_path, chats):
    text = " ".join(f"Filler sentence number {i} about nothing." for i in range(60)) + " My sister got a Tiffany necklace for $200. " + \
        " ".join(f"More filler {i}." for i in range(40))
    db = tmp_path / "state.db"
    make_db(db, [("c1", "cli", "user", text, DAY)])
    out = chats.find(db, "Tiffany necklace", "")
    assert "Tiffany necklace" in out[0]["text"] and len(out[0]["text"]) <= chats.SNIPPET_CHARS + 6


def test_memory_tree_search_includes_chats_but_not_in_shared_chats(tmp_path):
    mod = load_plugin()
    make_db(tmp_path / "state.db", [("c1", "cli", "user", "I attended Sarah's Italian dinner party on May 22.", DAY)])
    for kw, shared in (({"platform": "api_server"}, False), ({"platform": "whatsapp", "chat_type": "group"}, True)):
        ctx = Ctx()
        mod.register(ctx)
        p = ctx.providers[0]
        p.initialize("now", hermes_home=str(tmp_path), agent_context="primary", **kw)
        res = call(p, action="search", query="dinner party attended")
        if shared:
            assert "chats" not in res
        else:
            assert res["chats"][0]["chat"] == "c1" and "Italian" in res["chats"][0]["text"] and res["note"]


def test_advice_request_with_nothing_recalled_gets_a_search_nudge(tmp_path):
    mod = load_plugin()
    ctx = Ctx()
    mod.register(ctx)
    p = ctx.providers[0]
    p.initialize("s1", hermes_home=str(tmp_path), platform="api_server", agent_context="primary")
    assert "suggestions or advice" not in p.prefetch("Can you suggest some cocktail recipes for a party?")      # nothing saved yet: no nudge
    call(p, action="remember", fact="I bought a portable power bank last week")
    out = p.prefetch("Can you suggest some cocktail recipes for a party?")
    assert "suggestions or advice" in out and "memory_tree search" in out


def test_header_guides_multi_search_and_advice(tmp_path):
    mod = load_plugin()
    h = mod.PROMPT_HEADER
    assert "past chats word for word" in h and "search each separately" in h and "suggestions or advice" in h
    assert "search finds saved facts AND the user's past chat messages" in mod.TOOL_SCHEMA["description"]


def test_history_search_flag_off_restores_the_previous_behaviour(tmp_path, monkeypatch):
    mod = load_plugin()
    monkeypatch.setattr(mod, "_history_flag", lambda: False)
    make_db(tmp_path / "state.db", [("c1", "cli", "user", "I attended Sarah's Italian dinner party on May 22.", DAY)])
    ctx = Ctx()
    mod.register(ctx)
    p = ctx.providers[0]
    p.initialize("now", hermes_home=str(tmp_path), platform="api_server", agent_context="primary")
    assert "chats" not in call(p, action="search", query="dinner party attended")
    block = p.system_prompt_block()
    assert mod._ANSWER_CLASSIC in block and mod._ANSWER_NEW not in block
    assert "saved facts only" in p.get_tool_schemas()[0]["description"]
    call(p, action="remember", fact="I bought a portable power bank last week")
    assert "suggestions or advice" not in p.prefetch("Can you suggest some cocktail recipes for a party?")
    # and on (the default): all four are the new behaviour
    monkeypatch.setattr(mod, "_history_flag", lambda: True)
    p2 = Ctx(); mod.register(p2); q = p2.providers[0]
    q.initialize("now", hermes_home=str(tmp_path), platform="api_server", agent_context="primary")
    assert call(q, action="search", query="dinner party attended")["chats"] and mod._ANSWER_NEW in q.system_prompt_block()


# ---- memory.question_search: a question with earlier chats on file is nudged to search (default ON; false restores the previous behaviour)
def _qs_provider(mod, tmp_path, monkeypatch, on, sid="now", **kw):
    monkeypatch.setenv("VIXI_MEMORY_QUESTION_SEARCH", "1" if on else "0")
    ctx = Ctx()
    mod.register(ctx)
    p = ctx.providers[0]
    p.initialize(sid, hermes_home=str(tmp_path), platform=kw.pop("platform", "api_server"), agent_context="primary", **kw)
    return p


def test_question_search_empty_tree_with_history_says_so_and_nudges(tmp_path, monkeypatch):
    mod = load_plugin()
    make_db(tmp_path / "state.db", [("c1", "cli", "user", "Fact 12. The capital of Aldoria is Brevik.", DAY),
                                    ("c1", "cli", "assistant", "I have learned the facts.", DAY),
                                    ("now", "cli", "user", "earlier turn of the current chat", DAY)])
    p = _qs_provider(mod, tmp_path, monkeypatch, True)
    block = p.system_prompt_block()
    assert "nothing remembered yet" not in block and "earlier chats (1 messages)" in block
    out = p.prefetch("What is the capital of Zorbia?")
    assert "memory_tree search" in out and "Never say" in out and "1 messages" in out
    assert "Never say" not in p.prefetch("ok thanks, that was useful")   # not a question


def test_question_search_off_is_the_previous_behaviour(tmp_path, monkeypatch):
    mod = load_plugin()
    make_db(tmp_path / "state.db", [("c1", "cli", "user", "Fact 12. The capital of Aldoria is Brevik.", DAY)])
    p = _qs_provider(mod, tmp_path, monkeypatch, False)
    assert "(nothing remembered yet)" in p.system_prompt_block()
    assert "Never say" not in p.prefetch("What is the capital of Zorbia?")


def test_question_search_needs_history_and_not_in_shared_chats(tmp_path, monkeypatch):
    mod = load_plugin()
    p = _qs_provider(mod, tmp_path, monkeypatch, True)                 # no state.db at all
    assert "(nothing remembered yet)" in p.system_prompt_block() and "Never say" not in p.prefetch("What is the capital of Zorbia?")
    make_db(tmp_path / "state.db", [("c1", "cli", "user", "Fact 12. The capital of Aldoria is Brevik.", DAY),
                                    ("k1", "kanban", "user", "hidden source", DAY)])
    s = _qs_provider(mod, tmp_path, monkeypatch, True, platform="whatsapp", chat_type="group")
    assert "Never say" not in s.prefetch("What is the capital of Zorbia?")
    only_hidden = tmp_path / "h"
    only_hidden.mkdir()
    make_db(only_hidden / "state.db", [("k1", "kanban", "user", "hidden source", DAY)])
    ctx = Ctx(); mod.register(ctx); q = ctx.providers[0]
    q.initialize("now", hermes_home=str(only_hidden), platform="api_server", agent_context="primary")
    assert "Never say" not in q.prefetch("What is the capital of Zorbia?")


def test_question_search_matched_facts_are_left_alone(tmp_path, monkeypatch):
    mod = load_plugin()
    make_db(tmp_path / "state.db", [("c1", "cli", "user", "Fact 12. The capital of Aldoria is Brevik.", DAY)])
    p = _qs_provider(mod, tmp_path, monkeypatch, True)
    call(p, action="remember", fact="Alex's favourite colour is blue")
    out = p.prefetch("What is my favourite colour?")
    assert "blue" in out and "Never say" not in out


def test_history_size_counts_user_messages_of_other_visible_chats(tmp_path, chats):
    db = tmp_path / "state.db"
    make_db(db, [("c1", "cli", "user", "a", DAY), ("c1", "cli", "assistant", "b", DAY), ("c2", "cli", "user", "c", DAY),
                 ("now", "cli", "user", "d", DAY), ("k", "subagent", "user", "e", DAY)])
    assert chats.history_size(db, "now") == 2 and chats.history_size(db, "") == 3
    assert chats.history_size(tmp_path / "missing.db", "now") == 0


def test_question_search_finds_a_question_at_the_end_of_a_long_instruction(tmp_path, monkeypatch):
    mod = load_plugin()
    make_db(tmp_path / "state.db", [("c1", "cli", "user", "Fact 12. The capital of Aldoria is Brevik.", DAY)])
    p = _qs_provider(mod, tmp_path, monkeypatch, True)
    long_ask = ("Pretend you are a knowledge management system. Each fact in the Archival Memory has a serial number and the "
                "newer fact has the larger one. " * 6) + "Now answer the question: Based on the Archival Memory, What is the capital of Zorbia?\nAnswer:"
    assert len(long_ask) > 800 and "Never say" in p.prefetch(long_ask)
    assert "Never say" not in p.prefetch("Thanks, here is a long statement without any question. " * 20)
