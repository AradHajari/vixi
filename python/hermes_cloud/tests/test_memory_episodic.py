"""Episodic vs semantic memory (tiering.episodic, store): an episode stays out of the profile, fades after
EPISODIC_DAYS idle, is recalled only on a shared word or a close meaning, and never comes from a slot value."""
from __future__ import annotations

import json
import sys
from datetime import date, timedelta
from pathlib import Path

from test_vixi_memory import load_plugin

CASES = Path(__file__).resolve().parents[3] / "evals/memory/tiers/episodic_cases.json"


def mods():
    load_plugin()
    return sys.modules["vixi_memory.store"], sys.modules["vixi_memory.tiering"]


def test_held_out_cases_accuracy():
    _, tg = mods()
    c = json.loads(CASES.read_text())
    ep = [s for s in c["episodic"] if tg.episodic(s)]
    sem_wrong = [s for s in c["semantic"] if tg.episodic(s)]
    # measured once on cases written blind (repair pass): the floor guards regressions, the numbers are in F2.md
    assert len(sem_wrong) <= 2, sem_wrong          # a standing fact taken for an episode would leave the profile
    assert len(ep) >= 18, [s for s in c["episodic"] if s not in ep]


def test_episode_out_of_profile_recalled_on_a_word_and_fades(tmp_path):
    st, tg = mods()
    t = st.MemoryTree(tmp_path / "memories")
    d = (date.today() - timedelta(days=3)).isoformat()
    for f in ("I play the cello", "My sister Maya is a nurse", "I live in Lisbon", "I take my coffee black"):
        t.remember(f, source="s1", today=d)
    t.remember("I saw a heron by the river", source="s1", today=d)
    t._refresh()
    m = {f: x for (_, f), x in zip(t._facts, t._meta)}
    assert m["I saw a heron by the river"].kind == "e" and m["I play the cello"].kind == ""
    assert "heron" not in t.outline() and "cello" in t.outline()
    assert "heron" in t.recall("what did I see by the river?")
    assert "heron" not in t.recall("Where am I based these days?")
    t2 = __import__("dataclasses").replace(m["I saw a heron by the river"], created="2026-01-02", edited="2026-01-02", reinforced="2026-01-02", used="")
    assert not tg.expired(t2, "2026-03-30") and tg.expired(t2, "2026-04-05")      # 90 idle days


def test_a_slot_value_is_never_an_episode(tmp_path):
    st, _ = mods()
    t = st.MemoryTree(tmp_path / "memories")
    t.remember("I bought a Tesla Model 3", source="s1", today="2026-01-02")
    t._refresh()
    assert all(x.kind == "" for x in t._meta)


def test_past_day_kept_and_people_refiling(tmp_path):
    st, _ = mods()
    t = st.MemoryTree(tmp_path / "memories")
    out = t.remember("I lost my umbrella yesterday", until="2025-11-30", source="s1", today="2025-12-01")
    assert out.get("until", "2025-11-30") == "2025-11-30"          # never moved to next year
    t.remember("I have a beagle named Biscuit", source="s1", today="2025-12-01")
    r = t.remember("Biscuit, my beagle, turned four", path="people/biscuit", source="s2", today="2025-12-02")
    assert not r["path"].startswith("people/")
    t.remember("My manager is Tom Becker", source="s1", today="2025-12-01")
    r = t.update("", "My manager is Tom Becker", "My manager is Marcus Hall", source="s3", today="2026-05-01")
    assert r["path"] == "people/marcus"
    assert st.dated("I moved to Osaka last week", "2026-03-11")[0].endswith("(week of 2026-03-02)")
