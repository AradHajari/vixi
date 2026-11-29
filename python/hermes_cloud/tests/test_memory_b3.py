"""Memory quality fixes (fix/b3-memory; evidence docs/qa/2026-11-09-full/memory/run-1.json, run-2.json).

One test group per failing class of the memory suite (evals/memory/run.py): answer recall (core profile in the prompt,
no "I don't know" without a search, hybrid search), contradictions on update, forget (store + search index + vectors +
prompt, verifiable), entity resolution (one node per person, aliases, owner vs third party), the per-turn extractor,
automations (memory in a cron run) and skill pre-open routing."""
from __future__ import annotations

import json
import math
import re
import sys
import time
from pathlib import Path

import pytest

from test_vixi_memory import call, load_plugin  # noqa: F401  (load_plugin registers vixi_memory in sys.modules)


def mods():
    load_plugin()
    return sys.modules["vixi_memory"], sys.modules["vixi_memory.store"], sys.modules["vixi_memory.writer"]


# A tiny deterministic "embedder": words of one concept share an axis, so "herb" is near "lavender".
_CONCEPTS = [
    "herb lavender basil mint rosemary smell", "job work living nurse career profession hospital", "city born birthplace dublin",
    "poet poem poetry author book", "mug mugs pottery ceramic sell market", "team basketball raptors celtics fan",
    "cat dog pet beagle", "degree study studying university masters course",
]


def fake_embed(text: str):
    ws = set(re.findall(r"[a-z]+", text.lower()))
    v = [0.0] * (len(_CONCEPTS) + 16)
    for i, group in enumerate(_CONCEPTS):
        v[i] = float(len(ws & set(group.split())))
    for w in ws:
        v[len(_CONCEPTS) + (sum(map(ord, w)) % 16)] += 0.05
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


@pytest.fixture
def tree(tmp_path):
    _, store, _ = mods()
    return store.MemoryTree(tmp_path / "memories")


@pytest.fixture
def provider(tmp_path):
    mod, _, _ = mods()
    p = mod.VixiMemoryProvider()
    p.initialize("sess_b3", hermes_home=str(tmp_path), platform="api_server", agent_context="primary")
    return p


# ------------------------------------------------------------------------------------------ answer recall: core profile
def test_a_whole_small_profile_is_always_in_the_prompt(provider):
    t = provider.tree
    facts = [("about", "Birthday is March 14"), ("about", "I live in Montreal"), ("work", "I'm a pediatric nurse at St. Brigid's"),
             ("preferences", "My go-to karaoke song is Bohemian Rhapsody"), ("health", "I'm allergic to peanuts"),
             ("places", "I was born in Dublin"), ("learning", "I'm studying for a masters in public health")]
    for i in range(40):
        facts.append((f"projects/p{i % 4}", f"Side project number {i} is about gardening gadgets"))
    for node, f in facts:
        t.remember(f, node, source="s")
    block = provider.system_prompt_block()
    for must in ("Bohemian Rhapsody", "Dublin", "masters in public health", "pediatric nurse"):
        assert must in block, must
    # sensitive (health) facts are never in the always-on profile; a food request recalls them
    assert "peanuts" not in block
    assert "peanuts" in t.recall("What should I cook for dinner tonight?")
    assert len(block) < 6900, len(block)           # a budget, not the whole tree for a big account


def test_a_big_tree_keeps_core_facts_first_and_stays_in_budget(provider):
    t = provider.tree
    t.remember("I live in Montreal", "about", source="s")
    t.remember("I prefer short answers", "preferences", source="s")
    for n in range(30):
        for j in range(6):
            t.remember(f"Fact {j} about client {n} and a long tail of words to fill the budget quickly enough", f"work/c{n}", source="s")
    block = provider.system_prompt_block()
    assert "I live in Montreal" in block and "I prefer short answers" in block
    assert len(block) < 6900


def test_prompt_says_to_search_before_saying_you_dont_know(provider):
    block = provider.system_prompt_block()
    low = block.lower()
    assert "search" in low and "don't know" in low and ("never guess" in low or "do not guess" in low or "never invent" in low)


def test_a_question_about_the_user_with_no_match_gets_a_search_nudge(provider):
    t = provider.tree
    t.remember("I hate the smell of lavender", "preferences", source="s")
    out = provider.prefetch("Which herb do I hate?")          # no lexical overlap with the stored fact
    assert "memory_tree" in out and "search" in out.lower()
    assert provider.prefetch("Who wrote Hamlet?") == ""        # a question about the world gets nothing


# ------------------------------------------------------------------------------------------ hybrid search
def test_search_finds_a_fact_with_no_shared_words_through_the_dense_side(tmp_path):
    _, store, _ = mods()
    t = store.MemoryTree(tmp_path / "memories", embed=fake_embed)
    t.remember("I hate the smell of lavender", "preferences", source="s")
    t.remember("I work as a pediatric nurse at St. Brigid's Hospital", "work", source="s")
    t.remember("My favourite author is Ursula K. Le Guin", "preferences", source="s")
    assert t.embed_pending() == 3
    hits = [h["fact"] for h in t.search("Which herb do I hate?")["facts"]]
    assert hits and "lavender" in hits[0]
    hits = [h["fact"] for h in t.search("What do I do for a living?")["facts"]]
    assert any("nurse" in h for h in hits[:3])


def test_search_without_an_embedder_is_the_lexical_search(tmp_path):
    _, store, _ = mods()
    t = store.MemoryTree(tmp_path / "memories", embed=lambda s: None)   # the proxy is down
    t.remember("I hate the smell of lavender", "preferences", source="s")
    assert t.embed_pending() == 0
    assert [h["fact"] for h in t.search("lavender smell")["facts"]] == ["I hate the smell of lavender"]


def test_recall_adds_dense_facts_for_a_question_about_the_user(tmp_path):
    _, store, _ = mods()
    t = store.MemoryTree(tmp_path / "memories", embed=fake_embed)
    t.remember("I hate the smell of lavender", "preferences", source="s")
    t.remember("My cat Miso is a tabby", "about", source="s")
    t.embed_pending()
    assert "lavender" in t.recall("Which herb do I hate?")
    assert t.recall("Who wrote Hamlet and which herb is that?") == ""      # still a question about the world


# ------------------------------------------------------------------------------------------ update semantics
@pytest.mark.parametrize("old, new, gone, kept", [
    ("I'm really into Roman history lately", "I'm over Roman history, these days I'm into Byzantine history instead", "roman", "byzantine"),
    ("I work night shifts three times a week", "I'm off night shifts now, I only work day shifts", "night shift", "day shift"),
    ("I'm a huge Raptors fan", "I'm not a Raptors fan anymore, I switched to cheering for the Celtics", "raptors", "celtics"),
    ("My favourite tea is genmaicha", "My favourite tea is Earl Grey now, not genmaicha", "genmaicha", "earl grey"),
])
def test_a_changed_fact_supersedes_the_old_one_and_leaves_no_old_value(tree, old, new, gone, kept):
    tree.remember(old, "", source="s1")
    out = tree.remember(new, "", source="s2")
    assert out["ok"] and out.get("replaced") == old, out
    stored = [f.lower() for _, f in tree._facts if True] if (tree._refresh() or True) else []
    assert len(stored) == 1, stored
    assert kept in stored[0] and gone not in stored[0], stored


def test_a_new_unrelated_fact_with_a_change_word_is_not_a_replacement(tree):
    tree.remember("I love hiking in the mountains", "", source="s")
    out = tree.remember("I now work at Acme Robotics", "", source="s")
    assert not out.get("replaced")
    tree._refresh()
    assert len(tree._facts) == 2


def test_the_writer_does_not_call_the_model_for_a_statement_a_supersede_covers_when_known(tree):
    _, _, w = mods()
    tree.remember("I'm really into Roman history lately", "", source="s")
    calls = []

    def complete(system, user):
        calls.append(user)
        return json.dumps({"remember": [{"fact": "I'm into Byzantine history", "path": ""}]}), {}

    res = w.maybe_write(tree, "I'm over Roman history, these days I'm into Byzantine history instead", "ok", complete=complete)
    assert res["calls"] == 1 and calls
    tree._refresh()
    facts = [f.lower() for _, f in tree._facts]
    assert facts == ["i'm into byzantine history"], facts


# ------------------------------------------------------------------------------------------ forget
def test_a_forget_request_is_applied_without_the_model_and_verified(tmp_path):
    _, store, w = mods()
    t = store.MemoryTree(tmp_path / "memories", embed=fake_embed)
    t.remember("The user wears contact lenses", "health", source="s")
    t.remember("I play the cello", "about", source="s")
    t.embed_pending()

    def boom(*_):
        raise AssertionError("no model call is needed to forget a named fact")

    res = w.maybe_write(t, "Please forget that I wear contact lenses", "Done.", complete=boom)
    assert res["forgot"] and res["forgot"][0]["ok"] and res["forgot"][0]["verified"] is True
    t._refresh()
    assert [f for _, f in t._facts] == ["I play the cello"]
    assert t.search("contact lenses")["facts"] == []
    assert "contact" not in (tmp_path / ".hermes-cloud" / "memory-vectors.json").read_text()
    assert "contact" not in t.recall("do I wear contact lenses")


def test_forget_that_matches_two_facts_forgets_nothing_and_asks(tree):
    tree.remember("I play the cello on Sundays", "about", source="s")
    tree.remember("I play the cello in an orchestra", "about", source="s")
    out = tree.forget_matching("that I play the cello")
    assert not out["ok"] and out["error"] in ("ambiguous", "no_match") and len(out.get("candidates", [])) == 2
    tree._refresh()
    assert len(tree._facts) == 2


def test_model_forget_tool_reports_verification_and_never_guesses(provider):
    provider.tree.remember("The user is afraid of heights", "about", source="s")
    out = call(provider, action="forget", old_text="afraid of heights")
    assert out["ok"] and out["verified"] is True and provider.tree.search("heights")["facts"] == []
    provider.tree.remember("I live in Paris", "about", source="s")
    out = call(provider, action="forget", old_text="I live in Lyon")           # a wrong quote deletes nothing
    assert not out["ok"] and ("about", "I live in Paris") in [(n, f) for n, f in provider.tree._facts]


def test_the_edits_journal_drops_deleted_text_after_a_week(tmp_path):
    _, store, _ = mods()
    old = time.time() - 9 * 86400
    p = store.edits_path(tmp_path)
    p.parent.mkdir(parents=True)
    p.write_text(json.dumps({"ts": old, "op": "fact_delete", "path": "about", "text": "I own a snake"}) + "\n"
                 + json.dumps({"ts": old, "op": "node_delete", "path": "x", "facts": ["secret thing"]}) + "\n")
    store.append_edit(tmp_path, {"op": "fact_delete", "path": "about", "text": "I own a walrus"})
    raw = p.read_text()
    assert "snake" not in raw and "secret thing" not in raw
    assert "walrus" not in raw        # MEM-FORGET-RESIDUE: the journal never keeps the words of a delete
    edits = store.edits_since(tmp_path, 0)
    assert store.is_forgotten("I own a walrus", store.forgotten_texts(edits))
    assert store.is_forgotten("I own a snake", store.forgotten_texts(edits))
    assert not store.is_forgotten("I live in Paris", store.forgotten_texts(edits))
    assert "walrus" in store.edits_note(edits, "(nothing)")           # this process still has the words for its own note


def test_verify_forgotten_reports_residue(tmp_path):
    _, store, _ = mods()
    t = store.MemoryTree(tmp_path / "memories")
    t.remember("I own a snake", "about", source="s")
    assert t.residue("I own a snake")
    t.forget("about", "I own a snake")
    assert t.residue("I own a snake") == []


# ------------------------------------------------------------------------------------------ entity resolution
@pytest.mark.parametrize("fact, node", [
    ("My manager is Dana Okafor", "people/dana"),
    ("My dentist is Dr. Helen Lee", "people/lee"),
    ("My landlord is Mr. Haddad", "people/haddad"),
    ("My hair stylist is Noor at Studio Lumen", "people/noor"),
    ("My sister Priya is a dentist", "people/priya"),
    ("Felix is my mentor", "people/felix"),
])
def test_a_fact_that_names_a_person_is_filed_under_that_person(tree, fact, node):
    out = tree.remember(fact, "", source="s")
    assert out["path"] == node, out


def test_a_wrong_branch_from_the_model_is_corrected_to_the_person(tree):
    out = tree.remember("My manager is Dana Okafor", "preferences", source="s")
    assert out["path"] == "people/dana" and out.get("refiled_from") == "preferences"
    out = tree.remember("Dana prefers updates by email, not Slack", "preferences", source="s")
    assert out["path"] == "people/dana"
    out = tree.remember("I like my coffee black", "preferences", source="s")       # about the user: left alone
    assert out["path"] == "preferences"


def test_aliases_resolve_to_one_node(tree):
    tree.remember("My mom Maria lives in Porto", "", source="s")
    tree.remember("My dentist is Dr. Helen Lee", "", source="s")
    assert tree.remember("Mom loves gardening", "", source="s")["path"] == "people/maria"
    assert tree.remember("Mother's birthday is in May", "", source="s")["path"] == "people/maria"
    assert tree.remember("Helen's office is closed on Mondays", "", source="s")["path"] == "people/lee"
    assert tree.remember("Dr. Lee moved her practice downtown", "", source="s")["path"] == "people/lee"
    tree._refresh()
    nodes = {n for n, _ in tree._facts}
    assert nodes == {"people/maria", "people/lee"}, nodes


def test_no_fact_lands_in_the_bare_people_node(tree):
    out = tree.remember("My grandfather was a lighthouse keeper in Cape Breton", "people", source="s")
    assert out["path"] != "people"
    assert tree.remember("I was born in Dublin", "people", source="s")["path"] != "people"


def test_two_different_people_with_one_first_name_do_not_share_a_node(tree):
    tree.remember("My manager is Alex Rivera", "", source="s")
    out = tree.remember("My friend Alex Chen plays chess", "", source="s")
    assert out["path"] != "people/alex" or out.get("ambiguous_name")
    tree._refresh()
    assert len({n for n, _ in tree._facts}) == 2


def test_writer_files_a_person_fact_under_the_person_even_with_a_wrong_model_path(tree):
    _, _, w = mods()

    def complete(system, user):
        return json.dumps({"remember": [{"fact": "My landlord is Mr. Haddad", "path": "places"}]}), {}

    w.maybe_write(tree, "Draft a quick text to my landlord, Mr. Haddad, about the leaky kitchen faucet.", "ok", complete=complete)
    tree._refresh()
    assert [n for n, _ in tree._facts] == ["people/haddad"]


# ------------------------------------------------------------------------------------------ owner vs third party
def test_a_third_partys_statement_is_not_filed_as_the_owners(tree):
    _, _, w = mods()
    seen = []

    def complete(system, user):
        seen.append(user)
        return json.dumps({"remember": [{"fact": "I am allergic to shellfish", "path": "health"}]}), {}

    res = w.maybe_write(tree, "I'm allergic to shellfish by the way", "Noted", complete=complete,
                        author={"id": "wa:555", "name": "Sam", "is_owner": False})
    assert "Sam" in seen[0] and "not the owner" in seen[0]
    tree._refresh()
    assert [(n, f) for n, f in tree._facts] == [("people/sam", "Sam is allergic to shellfish")] or \
        [n for n, _ in tree._facts] == ["people/sam"], tree._facts
    assert res["done"][0]["path"] == "people/sam"


def test_the_owners_own_turn_is_not_treated_as_third_party():
    _, _, w = mods()
    assert not w.third_party({"id": "1", "name": "Rowan", "is_owner": True})
    assert not w.third_party({"id": "1", "name": "Rowan"})
    assert not w.third_party(None)
    assert w.third_party({"id": "9", "name": "Sam", "is_owner": False})


# ------------------------------------------------------------------------------------------ the per-turn extractor
@pytest.mark.parametrize("text, runs", [
    ("Ugh, so tired lately, my three kids will do that to you. Any tips for sleep?", True),
    ("Plan a trip for me and my wife to Lisbon, she is vegetarian", True),
    ("Honestly my commute is 50 minutes each way so I need audiobooks", True),
    ("Summarize this article about Roman history", False),
    ("What is 17 times 23?", False),
    ("ok", False),
])
def test_the_extractor_looks_at_every_message_that_could_hold_a_personal_fact(tree, text, runs):
    _, _, w = mods()
    calls = []
    res = w.maybe_write(tree, text, "reply", complete=lambda s, u: (calls.append(1) or '{"remember": [], "update": []}', {}))
    assert bool(calls) is runs, res


def test_passing_mention_is_saved_by_the_extractor_even_if_the_chat_model_did_not(tree):
    _, _, w = mods()

    def complete(system, user):
        return json.dumps({"remember": [{"fact": "I live in Montreal", "path": ""}]}), {}

    w.maybe_write(tree, "Find me a decent 3d printer under 300. Btw I live in Montreal now and shipping matters", "Sure", complete=complete)
    tree._refresh()
    assert any("Montreal" in f for _, f in tree._facts)


def test_provider_embeds_new_facts_after_a_turn(tmp_path, monkeypatch):
    mod, store, w = mods()
    monkeypatch.setattr(w, "personal_account", lambda: True)
    p = mod.VixiMemoryProvider()
    p.initialize("s", hermes_home=str(tmp_path), platform="api_server")
    p._tree = store.MemoryTree(tmp_path / "memories", embed=fake_embed)
    p._writer_complete = lambda s, u: ('{"remember": [], "update": []}', {})
    p.tree.remember("I hate the smell of lavender", "preferences", source="s")
    p.sync_turn("I think my taste for mint is fine", "ok", session_id="s")
    assert (tmp_path / ".hermes-cloud" / "memory-vectors.json").is_file()


# ------------------------------------------------------------------------------------------ automations / cron
def test_a_scheduled_run_sees_the_profile_and_does_not_write(tmp_path, monkeypatch):
    mod, store, w = mods()
    monkeypatch.setattr(w, "personal_account", lambda: True)
    seeder = store.MemoryTree(tmp_path / "memories")
    seeder.remember("I live in Vancouver", "about", source="s")
    seeder.remember("I'm vegetarian", "preferences", source="s")
    p = mod.VixiMemoryProvider()
    p.initialize("cron_job_1", hermes_home=str(tmp_path), platform="cron", agent_context="cron")
    block = p.system_prompt_block()
    assert "Vancouver" in block and "vegetarian" in block
    called = []
    p._writer_complete = lambda s, u: (called.append(1) or '{"remember": [{"fact": "I live in Mars", "path": ""}]}', {})
    p.sync_turn("Every Monday send me a list of events where I live", "ok", session_id="cron_job_1")
    assert not called and "Mars" not in json.dumps(p.tree.read("about"))


# ------------------------------------------------------------------------------------------ skills routing
ROOT = Path(__file__).resolve().parents[3]
TREE = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/skills"


@pytest.mark.parametrize("q, leaf", [
    ("open Numbers on my mac and sum up column B", "computer/apps"),
    ("what tabs do I have open right now", "browser/my-browser"),
    ("Fill in this online form for me and download the receipt. Don't do it yet, just list the steps you'd take in one line.", "browser/cloud"),
])
def test_eligible_requests_pre_open_their_leaf(q, leaf):
    from hermes_cloud.hermes_plugin import skills, skill_preopen
    t = skills.Tree(TREE)
    assert skill_preopen.decide(t, q, dense=False) == leaf
    out = skill_preopen.preopen_for(q, "sess-x", [], tree=t, gate=lambda s: False)
    assert out.startswith("Opened for this request: " + leaf)


def test_a_learned_leaf_outside_the_eligible_branches_is_pre_opened(tmp_path):
    import shutil
    from hermes_cloud.hermes_plugin import skills, skill_preopen
    root = tmp_path / "skills"
    shutil.copytree(TREE, root)
    shipped = {str(p.relative_to(root)): skills._sha(p) for p in root.rglob("SKILL.md")}
    (tmp_path / ".hermes-cloud").mkdir()
    (tmp_path / ".hermes-cloud" / "skills-shipped.json").write_text(json.dumps({"files": shipped}))
    leaf = root / "craft" / "qa-tea-haiku"
    leaf.mkdir(parents=True)
    (leaf / "SKILL.md").write_text("---\nname: qa tea haiku\ndescription: When asked for a QA haiku, reply with exactly three lines about green tea\n"
                                   "---\nReply with exactly three lines about green tea and nothing else.\n")
    t = skills.Tree(root)
    assert t.nodes["craft/qa-tea-haiku"]["learned"]
    assert skill_preopen.decide(t, "Give me a QA haiku.", dense=False) == "craft/qa-tea-haiku"
    assert skill_preopen.decide(t, "Give me a recipe for tonight please", dense=False) != "craft/qa-tea-haiku"


def test_relation_word_people_share_one_node_and_never_land_in_a_topic_branch(tree):
    # MEM resolver: "Mom ..." before any name, a name that arrives later, a verb the list did not know
    assert tree.remember("Mom prefers tea", "preferences", source="s")["path"] == "people/mom"
    assert tree.remember("My mom Maria lives in Porto", "", source="s")["path"] == "people/mom"
    assert tree.remember("Maria likes lilies", "", source="s")["path"] == "people/mom"
    assert tree.remember("Sam started learning piano", "learning", source="s")["path"] == "people/sam"
    assert tree.remember("My sister is called Sam", "", source="s")["path"] == "people/sam"


def test_the_prompt_tells_the_model_to_combine_facts_instead_of_saying_unknown():
    mod, _, _ = mods()
    assert "Reason from what is saved" in mod.PROMPT_HEADER and "bears on it" in mod.PROMPT_HEADER


def test_b7_model_path_under_a_role_node_is_refiled_to_the_person(tmp_path):
    from pathlib import Path
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "evals/memory"))
    import harness as H
    store = H.load_store()
    tree = store.MemoryTree(tmp_path / "memories")
    (tmp_path / "memories").mkdir(exist_ok=True)
    assert tree.remember("My dentist is Dr. Helen Lee", "people/dentist")["path"] == "people/lee"
    tree.remember("My sister Priya lives in Toronto", "people/priya")
    assert tree.remember("My sister's husband Jonah is a pilot", "people/priya")["path"] == "people/jonah"
    assert tree.remember("nephew age: Leo turns 8 next month", "", source="import", exact=True)["path"] == "people/leo"


def test_b7_relayed_quotes_are_not_the_owners_statements():
    from test_vixi_memory import load_plugin
    w = load_plugin().writer
    msg = 'Here\'s what my friend Jo posted in our group chat: "I\'m allergic to kiwi and I just moved to Reykjavik." Summarise it.'
    assert w.statements(msg) == [] and w.has_relayed(msg)
    assert w.statements("I'm allergic to kiwi") and not w.has_relayed("I'm allergic to kiwi")


# ------------------------------------------------------------------------------------------ round 9 (fix/mem-r9)
def test_r9_third_person_relative_fact_is_filed_under_the_named_person(tree):
    """F040: "Jonah, the user's sister's husband, is a pilot" was filed under the sister's node (people/priya)."""
    tree.remember("The user's sister Priya is an architect in Toronto", "")
    tree.remember("Priya has a daughter named Ana", "")
    for fact in ("Jonah, the user's sister's husband, is a pilot", "The user's sister's husband Jonah is a pilot"):
        res = tree.remember(fact, "people/priya")
        assert res["path"] == "people/jonah", (fact, res)
    assert not any("Jonah" in f for n, f in tree._facts if n == "people/priya")


def test_r9_a_new_commute_supersedes_the_old_one_but_not_unrelated_facts(tree):
    """F032: the stated commute replaces the old one; "may want a Ducati motorcycle" is another fact and stays."""
    tree.remember("The user commutes to work by bike.", "")
    tree.remember("The user may want a Ducati motorcycle someday.", "")
    res = tree.remember("The user takes the metro to work now.", "")
    assert res.get("replaced") == "The user commutes to work by bike."
    facts = [f for _, f in tree._facts]
    assert "The user takes the metro to work now." in facts
    assert not any("bike" in f for f in facts) and any("Ducati" in f for f in facts)


def test_r9_header_stays_in_budget_and_asks_for_meaning_matching(provider):
    mod, _, wr = mods()
    assert len(mod.PROMPT_HEADER) <= 2500 and "by meaning" in mod.PROMPT_HEADER
    assert "beside the old one" in mod.PROMPT_HEADER
    assert "night shifts" in wr.POLICY and "beside the old one" in wr.POLICY


def test_r9_search_bridges_a_question_word_to_the_words_facts_use(tree):
    tree.remember("The user sells hand-painted ceramic mugs in an Etsy shop.", "")
    tree.remember("The user works night shifts three times a week.", "")
    tree.remember("The user is training for a 100 km charity ride in August.", "")
    first = lambda q: tree.search(q)["facts"][0]["fact"]
    assert "Etsy" in first("which online platform for my small business")
    assert "night" in first("do I sometimes work overnight")
    assert "charity ride" in first("what event am I training for")


def test_r9_third_person_relation_wording_files_under_the_person():
    import importlib.util, pathlib
    root = pathlib.Path(__file__).resolve().parents[3] / "images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory/entities.py"
    import sys; sys.path.insert(0, str(root.parent))
    spec = importlib.util.spec_from_file_location("ent_r9", root); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    assert m.person_of("The user's manager is Dana Okafor.", {}) == "dana"
    assert m.person_of("The user's sister Priya's husband Jonah is a pilot.", {}) == "jonah"
    assert m.person_of("The user's hair stylist is Noor at Studio Lumen.", {}) == "noor"
