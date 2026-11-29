"""QA-011 (docs/qa/2026-11-09-full/BUGS.md): "i live in montreal" said inside a shopping request saved nothing.

The owner's first message in a staging shopping chat was one run-on, lowercase sentence (no comma) with the request and
the residence in it. The post-turn writer's gate split clauses only at punctuation, read the whole sentence as a request
("Find ...") and never called the model, so nothing reached the tree or What Vixi knows. These tests pin the fix:
- the gate finds a first-person fact wherever it starts in a sentence, punctuated or not;
- the writer then files it, and a new residence replaces the old one;
- every writer run that considered the turn leaves a log line (also when it decided nothing);
- the writer's call runs on the plan's fast model, and on the chat model when that call fails.
"""
from __future__ import annotations

import json
import logging
import sys
import types

import pytest

from test_vixi_memory import call, load_plugin

OWNER_MSG = "Find me best 3d printer ynder 300$ i live in montreal canada h3w2a1"


def _w():
    load_plugin()
    return sys.modules["vixi_memory.writer"]


@pytest.fixture()
def personal(provider, monkeypatch):
    monkeypatch.setattr(sys.modules["vixi_memory.writer"], "personal_account", lambda: True)
    return provider


@pytest.fixture
def provider(tmp_path):
    mod = load_plugin()
    p = mod.VixiMemoryProvider()
    p.initialize("sess_qa011", hermes_home=str(tmp_path), platform="api_server", agent_context="primary")
    return p


def test_the_owners_run_on_message_is_gated_on_its_residence():
    w = _w()
    said = w.statements(OWNER_MSG)
    assert said and any("montreal" in s.lower() for s in said), said
    assert not any(s.lower().startswith("find me") for s in said)   # the request part is not a statement


@pytest.mark.parametrize("text, fact_word", [
    ("book me a hotel in oslo i use a wheelchair", "wheelchair"),
    ("suggest a birthday gift my wife loves gardening", "gardening"),
    ("Find a dentist near me we just moved to Laval", "laval"),
    ("need a cheap flight home im a student", "student"),
    ("I want a soup recipe i am vegan", "vegan"),
    ("Look for promotions i'm allergic to latex so no gloves", "latex"),
])
def test_a_fact_after_a_request_without_punctuation_is_gated(text, fact_word):
    said = _w().statements(text)
    assert any(fact_word in s.lower() for s in said), (text, said)


@pytest.mark.parametrize("text", [
    "Give url", "Give url?", "Find me the best 3d printer under 300",
    "Book my flight to Paris", "Summarize my notes and email them to my boss",
    "find me what i'd like for dinner", "Can you check my calendar?",
    "Look for promotions i want the absolute best value",
])
def test_requests_with_a_first_person_word_stay_silent(text):
    assert _w().statements(text) == [], text


@pytest.mark.parametrize("text, is_request", [
    ("I'd like a recipe for tonight", True), ("I would like to get a new phone", True), ("We'd like it shorter", True),
    ("I'd like my answers short from now on", False), ("We'd like window seats", False),
    ("I would like replies in Spanish", False),
])
def test_id_like_is_a_request_only_with_a_request_object(text, is_request):
    assert (_w().statements(text) == []) is is_request, (text, _w().statements(text))


def test_a_residence_with_its_postcode_is_saved_not_refused(provider):
    res = call(provider, action="remember", fact="I live in Montreal, Canada h3w2a1")
    assert res.get("ok"), res


def test_the_writer_saves_the_residence_and_replaces_the_old_one(personal, caplog):
    provider = personal
    call(provider, action="remember", fact="I live in Lyon")
    seen = []

    def complete(system, user):
        seen.append((system, user))
        return json.dumps({"remember": [{"fact": "I live in Montreal, Canada", "path": ""}], "update": []}), {}
    provider._writer_complete = complete
    with caplog.at_level(logging.INFO, logger="vixi_memory"):
        provider.sync_turn(OWNER_MSG, "Here are the best 3D printers under $300 ...", session_id="sess_qa011")
    assert provider.last_write["calls"] == 1 and len(seen) == 1
    assert "inside a request" in seen[0][0]           # the policy tells the model a fact said in passing counts
    facts = [f["fact"] for f in call(provider, action="search", query="live Montreal Lyon")["facts"]]
    assert any("Montreal" in f for f in facts) and not any("Lyon" in f for f in facts), facts
    assert "Montreal" in provider.tree.outline()      # what the app's What Vixi knows page reads
    assert any("vixi-memory writer" in r.getMessage() for r in caplog.records)


def test_every_considered_turn_is_logged_even_when_nothing_is_saved(personal, caplog):
    provider = personal
    provider._writer_complete = lambda s, u: ('{"remember": [], "update": []}', {"input": 800, "output": 12})
    with caplog.at_level(logging.INFO, logger="vixi_memory"):
        provider.sync_turn("I can go a bit higher if it means better deals", "Sure.", session_id="sess_qa011")
    assert provider.last_write["calls"] == 1 and provider.last_write["done"] == []
    lines = [r.getMessage() for r in caplog.records if "vixi-memory writer" in r.getMessage()]
    assert lines and "saved 0" in lines[-1], lines


def test_the_writer_runs_on_the_fast_model_and_falls_back_to_the_chat_model(monkeypatch):
    w = _w()
    calls = []
    fail_pinned = {"on": False}

    def call_llm(**kw):
        calls.append(kw)
        if fail_pinned["on"] and kw.get("model"):
            raise RuntimeError("model not allowed on this key")
        msg = types.SimpleNamespace(content='{"remember": []}')
        return types.SimpleNamespace(choices=[types.SimpleNamespace(message=msg)], usage=None)

    aux = types.ModuleType("agent.auxiliary_client")
    aux.call_llm = call_llm
    aux.extract_content_or_reasoning = lambda r: r.choices[0].message.content
    monkeypatch.setitem(sys.modules, "agent.auxiliary_client", aux)
    cfg = types.ModuleType("hermes_cli.config")
    cfg.load_config = lambda: {"delegation": {"backends": {"vixi": {"tiers": {"smart": "gemini-4-neon",
                                                                               "fast": "gemini-3.8-flash"}}}}}
    monkeypatch.setitem(sys.modules, "hermes_cli", types.ModuleType("hermes_cli"))
    monkeypatch.setitem(sys.modules, "hermes_cli.config", cfg)

    assert w.upstream_complete("sys", "user")[0] == '{"remember": []}'
    assert calls[-1]["task"] == "memory_writer" and calls[-1]["model"] == "gemini-3.8-flash"
    fail_pinned["on"] = True
    calls.clear()
    assert w.upstream_complete("sys", "user")[0] == '{"remember": []}'
    assert [c.get("model") for c in calls] == ["gemini-3.8-flash", None]   # then the chat model
    cfg.load_config = lambda: {}                                            # no tiers: the chat model
    calls.clear()
    w.upstream_complete("sys", "user")
    assert [c.get("model") for c in calls] == [None]


# ------------------------------------------------------------------------------------------------ QA-102 / QA-103
STEER = ("[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output "
         "and not a new delivery when replayed from conversation history]\n{}\n[/OUT-OF-BAND USER MESSAGE]")


def _turn(steer_text=None):
    msgs = [{"role": "user", "content": "Find me the best 3D printer under $300 that I can pick up in a store today."},
            {"role": "assistant", "content": "", "tool_calls": [{"function": {"name": "web_search", "arguments": "{}"}}]},
            {"role": "tool", "content": "results ... I live in Paris (a page said so)"}]
    if steer_text:
        msgs.append({"role": "user", "content": STEER.format(steer_text), "display_kind": "steer"})
    msgs.append({"role": "assistant", "content": "Here are three."})
    return msgs


def test_a_steer_delivered_after_a_tool_batch_is_read_with_the_first_message():
    w = _w()
    text = w.turn_user_texts(_turn()[0]["content"], _turn("I live in Montreal."))
    assert "Find me the best" in text and "I live in Montreal." in text
    assert "OUT-OF-BAND" not in text and "Paris" not in text      # no marker, and tool output is never user text
    assert w.statements(text) == ["I live in Montreal"]


def test_a_steer_without_the_display_kind_is_found_by_its_marker():
    w = _w()
    msgs = _turn()
    msgs.insert(3, {"role": "user", "content": STEER.format("my sister Lina is vegan")})
    assert "my sister Lina is vegan" in w.turn_user_texts("Plan dinner", msgs)


def test_only_the_last_turns_steers_count_and_tool_calls_span_the_steer():
    w = _w()
    old = [{"role": "user", "content": STEER.format("I live in Oslo"), "display_kind": "steer"}]
    msgs = old + _turn("I'm vegan")
    assert "Oslo" not in w.turn_user_texts("hi", msgs) and "vegan" in w.turn_user_texts("hi", msgs)
    assert w.turn_tool_calls(_turn("I live in Montreal.")) == ["web_search({})"]


def test_the_provider_saves_a_fact_from_a_steer(personal):
    provider = personal
    seen = []

    def complete(system, user):
        seen.append(user)
        return json.dumps({"remember": [{"fact": "I live in Montreal", "path": ""}], "update": []}), {}
    provider._writer_complete = complete
    msgs = _turn("I live in Montreal.")
    provider.sync_turn(msgs[0]["content"], "Here are three.", session_id="s", messages=msgs)
    assert provider.last_write["calls"] == 1 and "I live in Montreal." in seen[0]
    assert "Montreal" in provider.tree.outline()


def test_an_interrupted_turn_is_written_from_the_users_words_only(personal):
    provider = personal
    seen = []
    provider._writer_complete = lambda s, u: (seen.append(u) or json.dumps(
        {"remember": [{"fact": "I live in Montreal", "path": ""}], "update": []}), {})
    msgs = _turn("I live in Montreal.")[:-1] + [{"role": "assistant", "content": "I found the Bambu A1 at Costco"}]
    provider.sync_interrupted_turn(msgs[0]["content"], session_id="s", messages=msgs)
    assert provider.last_write["calls"] == 1 and "Bambu A1" in seen[0]     # the partial reply is context only
    assert "Montreal" in provider.tree.outline() and "Bambu" not in provider.tree.outline()


def test_the_stopped_turns_own_first_message_is_written_too(personal):
    provider = personal
    provider._writer_complete = lambda s, u: (json.dumps({"remember": [{"fact": "I live in Laval", "path": ""}]}), {})
    provider.sync_interrupted_turn("Find me a dentist near me. We just moved to Laval.", messages=[
        {"role": "user", "content": "Find me a dentist near me. We just moved to Laval."}])
    assert "Laval" in provider.tree.outline()


def test_nothing_is_written_for_a_bot_or_school_account(provider, monkeypatch):
    # not personal_account(): stated here, because a loaded edu module (test_edu_tools ran earlier in this process)
    # would otherwise answer for a personal account
    monkeypatch.setattr(sys.modules["vixi_memory.writer"], "personal_account", lambda: False)
    provider._writer_complete = lambda s, u: pytest.fail("no call expected")
    provider.sync_interrupted_turn("I live in Montreal.", session_id="s")             # not personal_account()


def _manager(provider):
    calls = []

    class MM:
        _providers = [provider]

        def _each_provider(self, label, call, *, providers=None, **kw):
            for p in providers:
                call(p)

        def _submit_background(self, fn, **kw):
            calls.append(fn)
            fn()
    return MM(), calls


def test_the_upstream_seam_hands_an_interrupted_turn_to_providers_that_ask(personal, monkeypatch):
    import importlib.util
    from pathlib import Path
    path = Path(__file__).resolve().parents[3] / "images/hermes-user/patches/vixi_memory_turn.py"
    spec = importlib.util.spec_from_file_location("vixi_memory_turn", path)
    mt = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mt)
    mm_mod = types.ModuleType("agent.memory_manager")
    mm_mod._redact_for_provider = lambda *v: v
    monkeypatch.setitem(sys.modules, "agent", types.ModuleType("agent"))
    monkeypatch.setitem(sys.modules, "agent.memory_manager", mm_mod)
    provider = personal
    provider._writer_complete = lambda s, u: (json.dumps({"remember": [{"fact": "I live in Montreal", "path": ""}]}), {})
    mm, queued = _manager(provider)
    agent = types.SimpleNamespace(_memory_manager=mm, session_id="sess", _turn_author=None)
    msgs = _turn("I live in Montreal.")
    mt.sync_interrupted(agent, msgs[0]["content"], msgs)
    assert len(queued) == 1 and "Montreal" in provider.tree.outline()
    mt.sync_interrupted(types.SimpleNamespace(_memory_manager=None), "x", [])      # no manager: nothing, no error
    mt.sync_interrupted(agent, "", msgs)
    assert len(queued) == 1


@pytest.mark.parametrize("text, word", [
    ("J'habite à Montréal. Trouve-moi la meilleure imprimante 3D à moins de 300 $.", "montréal"),
    ("Vivo en Madrid y busco el mejor portátil por menos de 800 euros", "madrid"),
    ("Ich wohne in Berlin und ich suche einen guten Zahnarzt in der Nähe", "berlin"),
    ("Moro em Lisboa e tenho dois gatos, procure uma boa ração", "lisboa"),
    ("Abito a Torino e ho una moglie che è vegana", "torino"),
    ("我住在蒙特利尔，帮我找一台最好的3D打印机", "蒙特利尔"),
    ("Я живу в Москве и ищу хорошего врача", "москве"),
    ("أنا أعيش في القاهرة وأبحث عن طبيب", "القاهرة"),
])
def test_a_message_in_another_language_reaches_the_model(text, word):
    said = _w().statements(text) or _w().foreign_statements(text)
    assert any(word in s.lower() for s in said), (text, said)


@pytest.mark.parametrize("text", [
    "Où est la meilleure imprimante 3D ?", "¿Cuál es la capital de Francia?", "Wie spät ist es in Berlin?",
    "Find me the best 3d printer under 300", "Python pandas dataframe merge", "Summarize my notes and email them",
    "OK", "Je ne veux pas que tu retiennes ça, ne le sauvegarde pas : j'habite à Lyon",
    "Vivo en Lyon pero no lo guardes, es secreto", "Ich wohne in Bern, bitte nicht speichern und nicht merken",
])
def test_questions_english_and_do_not_save_stay_silent(text):
    assert not _w().gate(text), text


def test_the_french_message_is_filed_in_the_users_words(personal):
    provider = personal
    seen = []
    provider._writer_complete = lambda s, u: (seen.append((s, u)) or json.dumps(
        {"remember": [{"fact": "J'habite à Montréal", "path": ""}], "update": []}), {})
    provider.sync_turn("J'habite à Montréal. Trouve-moi la meilleure imprimante 3D à moins de 300 $.", "Voici trois.",
                       session_id="s")
    assert provider.last_write["calls"] == 1 and "any language" in seen[0][0]
    assert "Montréal" in provider.tree.outline()
