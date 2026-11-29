"""Neuron-like memory: Hebbian links, spreading activation, forgetting curve with spacing, consolidation, history.
Design: plugins/vixi-memory/graph.py, neural.py and tiering.py docstrings."""
from __future__ import annotations

import sys
from datetime import date, timedelta

import pytest

from test_vixi_memory import load_plugin


def mods():
    load_plugin()
    m = sys.modules
    return m["vixi_memory.store"], m["vixi_memory.tiering"], m["vixi_memory.graph"], m["vixi_memory.neural"]


def day(n: int) -> str:
    return (date.today() - timedelta(days=n)).isoformat()


@pytest.fixture()
def tree(tmp_path):
    st, *_ = mods()
    return st.MemoryTree(tmp_path / "memories")


def maria(tree, sessions=True):
    rows = [("people/maria", "My mom Maria lives in Halifax"), ("people/maria", "Maria's birthday is March 3"),
            ("preferences", "Maria's favourite tea is Earl Grey"), ("about", "I live in Vancouver"), ("about", "My name is Rowan"),
            ("preferences", "I like jazz"), ("work", "I work at Acme"), ("projects", "Working on the Lisbon deck")]
    for i, (n, f) in enumerate(rows):
        tree.remember(f, n, source=f"s{i}")


# ------------------------------------------------------------------ Hebbian learning (graph.py)
def test_hebbian_strengthens_with_diminishing_returns(tmp_path):
    _, _, g, _ = mods()
    G = g.Graph(tmp_path / "g.json")
    ws = [G.strengthen("a", "b", day(10 - i)) for i in range(6)]
    assert ws == sorted(ws) and ws[0] == pytest.approx(0.2)
    gains = [b - a for a, b in zip(ws, ws[1:])]
    assert all(x > y for x, y in zip(gains, gains[1:])) and ws[-1] < 1.0     # saturating


def test_spacing_beats_massed_for_links(tmp_path):
    _, _, g, _ = mods()
    massed, spaced = g.Graph(tmp_path / "m.json"), g.Graph(tmp_path / "s.json")
    for _ in range(4):
        massed.strengthen("a", "b", day(0))
    for i in range(4):
        spaced.strengthen("a", "b", day(8 - 2 * i))
    assert spaced.weight("a", "b", day(0)) > massed.weight("a", "b", day(0))


def test_synaptic_decay_with_floors_and_prune(tmp_path):
    _, _, g, _ = mods()
    G = g.Graph(tmp_path / "g.json")
    for i in range(3):
        G.strengthen("a", "b", day(400 - i))
        G.strengthen("c", "d", day(400 - i), floor=g.FLOOR_USER)
    assert G.weight("a", "b", day(0)) < 0.03
    assert G.weight("c", "d", day(0)) == pytest.approx(g.FLOOR_USER, abs=0.01)     # confirmed links never fade away
    assert G.prune(today=day(0)) == 1 and list(G.edges) == ["c|d"]


def test_graph_is_bounded_and_persistent(tmp_path):
    _, _, g, _ = mods()
    G = g.Graph(tmp_path / "g.json")
    for i in range(g.MAX_EDGES + 50):
        G.strengthen(f"x{i}", "hub", day(0))
    G.prune(today=day(0))
    assert len(G.edges) == g.MAX_EDGES
    G.save()
    assert g.Graph(tmp_path / "g.json").edges.keys() == G.edges.keys()


def test_spreading_activation_decays_per_hop_and_respects_allowed(tmp_path):
    _, _, g, _ = mods()
    G = g.Graph(tmp_path / "g.json")
    for a, b in (("a", "b"), ("b", "c"), ("c", "d")):
        for i in range(4):
            G.strengthen(a, b, day(9 - 2 * i))
    res = G.spread({"a": 1.0}, lambda n: [], lambda n: True, day(0))
    assert res["b"][0] > res["c"][0] > 0 and "d" not in res            # 2 hops at most
    assert res["c"][1] == ["a", "b", "c"]
    res = G.spread({"a": 1.0}, lambda n: [], lambda n: n != "b", day(0))
    assert "b" not in res and "c" not in res                            # activation never passes through a blocked node


def test_working_memory_primes_and_fades(tmp_path):
    _, _, g, _ = mods()
    G = g.Graph(tmp_path / "g.json")
    allow = lambda n: True  # noqa: E731
    assert G.spread({"x": 0.5}, lambda n: [], allow)["x"][0] == 0.5
    G.prime(["x"])
    first = G.spread({"x": 0.5}, lambda n: [], allow)["x"][0]
    assert first > 0.5
    assert G.spread({}, lambda n: [], allow) == {}                  # priming alone retrieves nothing
    G.prime([])
    assert 0.5 < G.spread({"x": 0.5}, lambda n: [], allow)["x"][0] < first
    for _ in range(6):
        G.prime([])
    assert "x" not in G.wm
    for i in range(9):
        G.prime([f"n{i}"])
    assert len(G.wm) <= g.WM_SLOTS


# ------------------------------------------------------------------ association in recall
def test_association_brings_connected_context_through_a_named_person(tree):
    maria(tree)
    q = "What should I get my mom for her birthday?"
    out = tree.recall(q)
    assert "Earl Grey" in out and "birthday" in out                                  # mom -> Maria -> her tea, her birthday
    assert len(out) <= 1400


def test_association_needs_a_named_person_a_relevant_fact_and_stays_small(tree):
    maria(tree)
    # a place the person lives is not the person: no entity named, so nothing is associated
    assert "Earl Grey" not in tree.recall("I am planning a trip to Halifax, what should I remember?")
    # another person named: Maria's facts do not come along
    tree.remember("My partner Sam is vegetarian", "people/sam", source="s20")
    tree.remember("Sam plays the saxophone", "people/sam", source="s21")
    out = tree.recall("What should I get Sam for his birthday?")
    assert "saxophone" in out and "Maria" not in out and "Earl Grey" not in out
    from_assoc = [r for r in tree.explain("What should I get my mom for her birthday?", 8) if r["activation"] and "Earl Grey" in r["fact"]]
    assert from_assoc and from_assoc[0]["via"]


def test_one_query_matching_two_people_links_nothing_across_them(tree):
    maria(tree)
    tree.remember("Sam plays the saxophone", "people/sam", source="s22")
    a, b = ("people/maria", "Maria's birthday is March 3"), ("people/sam", "Sam plays the saxophone")
    for n in range(4):
        tree.mark_used([a, b], day(n))
    g = mods()[3].graph
    assert tree.assoc.graph.weight(g.fid(*a), g.fid(*b), day(0)) == 0


def test_a_sensitive_fact_needs_a_word_of_its_own_not_just_the_name(tree):
    maria(tree)
    tree.remember("Maria is seriously allergic to shellfish", "people/maria", source="s30")
    assert "shellfish" not in tree.recall("Write a message to Maria")
    assert "shellfish" not in tree.recall("What should I get my mom for her birthday?")
    assert "shellfish" in tree.recall("What is Maria allergic to?")
    assert "shellfish" in tree.recall("What should I cook for my mom on Saturday?")


def test_unrelated_request_gets_no_association(tree):
    maria(tree)
    assert tree.recall("Who wrote Hamlet?") == ""
    assert "Earl Grey" not in tree.recall("Suggest a jazz album for my commute")


def test_sensitive_never_activates_into_other_contexts(tree):
    maria(tree)
    tree.remember("Maria is allergic to penicillin", "people/maria", source="s9")
    for _ in range(3):
        assert "penicillin" not in tree.recall("I am planning a trip to Halifax, what should I remember?")
    rows = tree.explain("trip to Halifax")
    assert next(r for r in rows if "penicillin" in r["fact"])["activation"] == 0.0


def test_co_retrieval_builds_a_link_that_strengthens(tree):
    st, *_ = mods()
    for i, (n, f) in enumerate((("about", "I drive a Skoda Octavia"), ("devices", "My phone is a Galaxy S23"),
                                ("preferences", "I like jazz"), ("work", "I work at Acme"), ("about", "My name is Rowan"))):
        tree.remember(f, n, source=f"s{i}")
    tree.assoc.graph.edges.clear()
    pair = [("about", "I drive a Skoda Octavia"), ("devices", "My phone is a Galaxy S23")]
    tree.mark_used(pair, day(5))
    w1 = tree.assoc.graph.weight(st.neural.graph.fid(*pair[0]), st.neural.graph.fid(*pair[1]), day(0))
    tree.mark_used(pair, day(2))
    tree.mark_used(pair, day(0))
    w3 = tree.assoc.graph.weight(st.neural.graph.fid(*pair[0]), st.neural.graph.fid(*pair[1]), day(0))
    assert w3 > w1 > 0
    rows = tree.explain("my skoda")
    row = next(r for r in rows if "Galaxy" in r["fact"])
    assert row["activation"] > 0 and row["degree"] >= 1 and row["link_strength"] > 0.2


def test_explain_shows_the_activation_path(tree):
    maria(tree)
    rows = tree.explain("trip to Halifax")
    tea = next(r for r in rows if "Earl Grey" in r["fact"])
    assert tea["activation"] > 0 and tea["via"] and tea["via"][0].startswith("My mom Maria")


# ------------------------------------------------------------------ forgetting curve and salience
def test_spaced_reinforcement_strengthens_more_than_massed():
    _, t, *_ = mods()
    fresh = t.Meta(tier="s", created=day(0), edited=day(0), reinforced=day(0))
    massed = t.reinforce(t.reinforce(fresh, "a", day(0)), "b", day(0))
    spaced = t.Meta(tier="s", created=day(6), edited=day(6), reinforced=day(6))
    spaced = t.reinforce(t.reinforce(spaced, "a", day(3)), "b", day(0))
    assert spaced.stab > massed.stab * 2
    assert t.retrievability(spaced, day(-5)) > t.retrievability(massed, day(-5))


def test_importance_cue_is_salient(tree):
    _, t, *_ = mods()
    tree.remember("It is very important that I never get pistachio ice cream", "preferences", source="s1")
    tree.remember("I like jazz", "preferences", source="s1")
    tree._refresh()
    imp = next(m for (n, f), m in zip(tree._facts, tree._meta) if "pistachio" in f)
    assert imp.imp == 1 and imp.tier == "l"
    assert t.base_stability(imp) > t.base_stability(next(m for (n, f), m in zip(tree._facts, tree._meta) if "jazz" in f))


# ------------------------------------------------------------------ consolidation
def test_sleep_merges_near_duplicates_and_adds_up_mentions(tree):
    tree.remember("Marcus Bell is the user's new manager", "people/marcus", source="s1")
    tree.remember("The user's manager is Marcus Bell", "people/marcus", source="s2", exact=True)
    out = tree.assoc.sleep(day(0))
    tree._refresh()
    assert out["merged"] == 1 and len([f for node, f in tree._facts if node == "people/marcus"]) == 1
    assert tree.assoc.sleep(day(0))["merged"] == 0                       # idempotent


def test_sleep_expires_replays_and_prunes(tree):
    tree.remember("Working on the Lisbon deck today", "projects", source="s1", today=day(30))
    tree.remember("Working on the Q4 plan this week", "projects", source="s1")
    tree.remember("Trying to book the Faro flight tomorrow", "projects", source="s2")
    tree.remember("Trying to book the Faro flight tomorrow", "projects", source="s3")   # reinforced: n=2
    tree._refresh()
    tree.assoc.graph.strengthen(tree.assoc.ids[1], tree.assoc.ids[2], day(3))
    tree.assoc.graph.strengthen(tree.assoc.ids[1], tree.assoc.ids[2], day(1))
    tree.assoc.graph.strengthen("f:dead0000", "f:dead0001", day(0))
    out = tree.assoc.sleep(day(0))
    assert out["expired"] == 1 and out["pruned"] >= 1
    tree._refresh()
    meta = {f: m for (n, f), m in zip(tree._facts, tree._meta)}
    faro = next(m for f, m in meta.items() if f.startswith("Trying to book the Faro flight tomorrow ("))   # dated, absolute
    assert faro.until and (faro.tier == "l" or meta["Working on the Q4 plan this week"].tier == "l" or faro.n == 2)
    assert [r["text"].split(" (")[0] for r in tree.archived()] == ["Working on the Lisbon deck today"]       # expired = archived, not deleted


def test_initial_graph_build_is_idempotent(tree):
    maria(tree)
    tree.assoc.graph.edges.clear()
    tree.assoc.graph.built = False
    a = tree.assoc.sleep(day(0))
    keys = set(tree.assoc.graph.edges)
    tree.assoc.graph.slept = ""
    b = tree.assoc.sleep(day(0))
    assert a["built"] >= 0 and b["built"] == 0 and set(tree.assoc.graph.edges) == keys


# ------------------------------------------------------------------ interference: history
def test_replaced_value_is_history_never_selected_and_scrubbed_on_forget(tree):
    tree.remember("I live in Toronto", "about", source="s1", today=day(40))
    tree.remember("I live in Vancouver", "about", source="s2")
    assert [(r["o"], r["w"]) for r in tree.assoc.history()] == [("I live in Toronto", "I live in Vancouver")]
    assert "Toronto" not in tree.recall("Where do I live?")
    out = tree.forget("about", "I live in Vancouver")
    assert not tree.assoc.history() and out["verified"] is True


def test_one_query_matching_two_people_does_not_link_them(tree):
    st, *_ = mods()
    tree.remember("My partner Sam is vegetarian", "people/sam", source="s1")
    tree.remember("Mom Maria's birthday is on March 14th", "people/maria", source="s2")
    a, b = ("people/sam", "My partner Sam is vegetarian"), ("people/maria", "Mom Maria's birthday is on March 14th")
    for n in range(4):
        tree.mark_used([a, b], day(n))
    g = st.neural.graph
    assert tree.assoc.graph.weight(g.fid(*a), g.fid(*b), day(0)) == 0
    assert "birthday" not in tree.recall("What should I cook for Sam on Friday?")
