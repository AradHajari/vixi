"""Two-tier memory: tiers, per-tier sensitivity rules, priority (recency x mentions x tier x user edit), latest edit wins.
Design: plugins/vixi-memory/tiering.py (module docstring = the rules table)."""
from __future__ import annotations

import sys
from datetime import date, timedelta

import pytest

from test_vixi_memory import load_plugin


def mods():
    load_plugin()
    return sys.modules["vixi_memory.store"], sys.modules["vixi_memory.tiering"]


def day(n: int) -> str:
    return (date.today() - timedelta(days=n)).isoformat()


@pytest.fixture()
def tree(tmp_path):
    st, _ = mods()
    return st.MemoryTree(tmp_path / "memories")


def meta(tree, node, needle):
    for (n, f), m in zip(tree._facts, tree._meta):
        if n == node and needle in f:
            return m
    raise AssertionError(f"{needle} not in tree")


def test_classify_sensitivity():
    _, t = mods()
    assert t.classify("I am allergic to peanuts") == "s"
    assert t.classify("My salary is 95k") == "s"
    assert t.classify("My passport number is on the desk") == "s"
    assert t.classify("I live at 42 Maple Street") == "s"
    assert t.classify("My sister Priya lives in Toronto") == "p"
    assert t.classify("I like jazz") == "n"


def test_new_facts_get_a_tier(tree):
    tree.remember("I am working on the Lisbon deck this week", "projects", source="s1")
    tree.remember("My favourite colour is coral", "preferences", source="s1")
    tree._refresh()
    assert meta(tree, "projects", "Lisbon").tier == "s"
    assert meta(tree, "preferences", "coral").tier == "l"
    assert meta(tree, "preferences", "coral").created == date.today().isoformat()


def test_explicit_remember_and_user_writes_are_long_term(tree):
    tree.remember("Remember that I am working on the Lisbon deck this week", "projects", source="s1")
    tree.remember("Trying to finish the report today", "projects", source="user", exact=True)
    tree._refresh()
    assert meta(tree, "projects", "Lisbon").tier == "l"
    m = meta(tree, "projects", "report")
    assert m.tier == "l" and m.user == 1


def test_short_term_promotes_after_mentions_across_sessions(tree):
    f = "I am working on the Lisbon deck this week"
    tree.remember(f, "projects", source="s1")
    tree.remember(f, "projects", source="s1")      # same session: counts, does not add a session
    tree._refresh()
    m = meta(tree, "projects", "Lisbon")
    assert (m.n, m.ses, m.tier) == (2, 1, "s")
    tree.remember(f, "projects", source="s2")
    tree._refresh()
    m = meta(tree, "projects", "Lisbon")
    assert (m.n, m.ses, m.tier) == (3, 2, "l")


def test_personal_needs_a_higher_threshold(tree):
    _, t = mods()
    m = t.Meta(tier="s", sens="p", n=3, ses=2)
    assert t.promote(m).tier == "s"
    assert t.promote(t.Meta(tier="s", sens="p", n=5, ses=3)).tier == "l"


def test_sensitive_is_long_term_from_the_first_mention_and_never_expires(tree):
    """A user who said "I have ADHD" expects it known next month. What protects a sensitive fact is where it may appear
    (recall-only, never the profile, never a shared chat), not how soon it is dropped."""
    _, t = mods()
    tree.remember("My salary is 95k", "work", source="s1")
    tree.remember("I was diagnosed with ADHD", "about", source="s1")
    tree.remember("Remember that my income last year was 80k", "work", source="s1")
    tree._refresh()
    assert meta(tree, "work", "95k").tier == "l" and meta(tree, "about", "ADHD").tier == "l"
    assert meta(tree, "work", "80k").tier == "l"
    assert "ADHD" not in tree.outline() and "95k" not in tree.outline()          # still never in the profile block
    # a line an older release stored as short-term + sensitive does not expire either
    old = t.Meta(tier="s", sens="s", created="2026-01-01", edited="2026-01-01", reinforced="2026-01-01")
    assert not t.expired(old, "2026-11-11")


def test_safety_constraint_is_sensitive_but_long_term(tree):
    tree.remember("I am allergic to peanuts", "health", source="s1")
    tree._refresh()
    m = meta(tree, "health", "peanuts")
    assert (m.sens, m.tier) == ("s", "l")


def test_secrets_are_never_stored(tree):
    st, _ = mods()
    with pytest.raises(st.MemoryError):
        tree.remember("my password is hunter2hunter2", "about", source="s1")


def test_short_term_expires_unless_reinforced(tree):
    _, t = mods()
    old = t.Meta(tier="s", reinforced=day(20), edited=day(20), created=day(20))
    assert t.expired(old)
    assert not t.expired(t.Meta(tier="s", reinforced=day(1), edited=day(20), created=day(20)))   # reinforced: kept
    assert not t.expired(t.Meta(tier="l", reinforced=day(400)))
    assert not t.expired(t.Meta(tier="s", user=1, reinforced=day(400)))


def test_sweep_removes_expired_short_term(tree):
    tree.remember("Working on the Lisbon deck today", "projects", source="s1", today=day(30))
    tree.remember("I like jazz", "preferences", source="s1", today=day(30))
    assert tree.sweep() == 1
    tree._refresh()
    assert [f for _, f in tree._facts] == ["I like jazz"]


def test_sensitive_is_not_in_the_profile_but_is_recalled_when_directly_relevant(tree):
    tree.remember("My salary is 95k", "work", source="s1")
    tree.remember("I like jazz", "preferences", source="s1")
    for f in ("My cat is called Mango", "I drive a Skoda Octavia", "My phone is a Galaxy S23", "I commute by train on Tuesdays"):
        tree.remember(f, "about", source="s1")
    assert "95k" not in tree.outline() and "jazz" in tree.outline()
    assert "95k" in tree.recall("What is my salary?")
    assert "95k" not in tree.recall("What is my salary?", shared=True)
    assert "95k" not in tree.recall("Suggest a jazz album for my commute")


def test_forget_purges_both_tiers(tree):
    tree.remember("I like jazz", "preferences", source="s1")
    tree.remember("Working on the Lisbon deck today", "projects", source="s1")
    tree.forget("preferences", "I like jazz")
    tree.forget("projects", "Lisbon", exact=False)
    assert tree.nodes() == []
    assert not any("Lisbon" in str(p.read_text()) for p in tree.root.rglob("*.md"))


def test_priority_components_and_ordering():
    _, t = mods()
    today = date.today().isoformat()
    base = t.Meta(tier="l", created=day(10), edited=day(10))
    fresh_short = t.Meta(tier="s", created=today, edited=today)
    stale_short = t.Meta(tier="s", created=day(12), edited=day(12))
    assert t.priority(fresh_short) > t.priority(stale_short)
    assert t.priority(t.Meta(tier="l", created=day(10), edited=day(10), n=8)) > t.priority(base)      # frequency
    assert t.priority(t.Meta(tier="l", created=day(10), edited=day(10), user=1)) > t.priority(base)   # user edit
    assert t.priority(t.Meta(tier="l", created=day(500), edited=day(500))) >= t.RECENCY_FLOOR * 1.0 * 1.0 - 1e-9
    c = t.components(base)
    assert set(c) >= {"relevance", "recency", "frequency", "tier", "edit_boost", "score"}
    assert t.priority(base) == t.priority(base)   # deterministic


def test_latest_edit_wins_on_conflict(tree):
    tree.remember("I live in Toronto", "about", source="s1", today=day(30))
    tree.remember("I live in Vancouver", "about", source="s2")
    out = tree.recall("Where do I live?")
    assert "Vancouver" in out and "Toronto" not in out
    assert all("Toronto" not in f for _, f in tree._facts)


def test_update_keeps_tier_and_stamps_edit(tree):
    tree.remember("I like jazz", "preferences", source="s1", today=day(5))
    tree.update("preferences", "I like jazz", "I like jazz and blues", source="user", exact=True)
    tree._refresh()
    m = meta(tree, "preferences", "blues")
    assert m.tier == "l" and m.user == 1 and m.edited == date.today().isoformat()


def test_metadata_survives_move_and_merge_and_legacy_lines(tree):
    f = "I like jazz"
    tree.remember(f, "preferences", source="s1")
    tree.remember(f, "preferences", source="s2")
    tree.move("preferences", "about", f)
    tree._refresh()
    assert meta(tree, "about", "jazz").n == 2
    p = tree.file("about")
    p.write_text(p.read_text() + "- 2020-01-01 I own a boat (source: old)\n")
    tree._refresh()
    m = meta(tree, "about", "boat")
    assert (m.tier, m.sens, m.n) == ("l", "n", 1)      # legacy default


def test_selection_is_deterministic_and_stable_across_reloads(tree):
    st, _ = mods()
    for i in range(30):
        tree.remember(f"Side project number {i} is about gardening gadgets", f"projects/p{i % 3}", source=f"s{i}")
    a = tree.outline()
    b = st.MemoryTree(tree.root).outline()
    assert a == b and len(a) <= st.OUTLINE_MAX_CHARS
    assert [r["fact"] for r in tree.explain("gardening gadgets", 5)] == [r["fact"] for r in st.MemoryTree(tree.root).explain("gardening gadgets", 5)]


def test_explain_lists_components(tree):
    tree.remember("I like jazz", "preferences", source="s1")
    rows = tree.explain("jazz")
    assert rows and {"tier", "sensitivity", "mention_count", "last_edited_at", "recency", "frequency", "score"} <= set(rows[0])
