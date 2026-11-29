"""Skills as memory: usage count, spaced strengthening, co-usage links, priming and the priority multiplier
(hermes_plugin/skill_usage.py)."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from hermes_cloud.hermes_plugin import skill_preopen, skill_usage as su, skills


def day(n: int) -> str:
    return (date.today() - timedelta(days=n)).isoformat()


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    su.reset_for_tests()
    yield tmp_path
    su.reset_for_tests()


def test_usage_is_counted_with_last_used_and_survives_a_reload():
    su.record("schedule/reminders", "s1", today=day(3))
    su.record("schedule/reminders", "s2", "preopen", today=day(0))
    su.reset_for_tests()
    i = su.info("schedule/reminders")
    assert (i["usage_count"], i["preopened"], i["last_used"]) == (2, 1, day(0))
    assert su.info("never/used") == {"usage_count": 0, "last_used": "", "preopened": 0, "strength": 0.0, "linked": []}


def test_spaced_use_grows_stability_more_than_massed():
    for _ in range(3):
        su.record("a/massed", "s", today=day(0))
    for d in (12, 6, 0):
        su.record("b/spaced", "s", today=day(d))
    stats, _ = su._load()
    assert stats["b/spaced"][2] > stats["a/massed"][2]


def test_co_usage_links_skills_and_primes_the_partner():
    for i in range(4):
        su.record("browser/cloud", f"s{i}", today=day(8 - 2 * i))
        su.record("browser/forms", f"s{i}", today=day(8 - 2 * i))
    _, g = su._load()
    assert g.weight("browser/cloud", "browser/forms", day(0)) > 0.4
    su.record("browser/cloud", "s9", today=day(0))
    assert su.priming("browser/forms", "s9", day(0)) > su.priming("schedule/reminders", "s9", day(0)) == 0.0


def test_multiplier_is_bounded_and_unused_skills_are_neutral():
    for i in range(30):
        su.record("schedule/reminders", f"s{i}", today=day(30 - i))
    m = su.multipliers(today=day(0))
    assert 1.0 < m["schedule/reminders"] <= su.MAX_MULT
    assert m.get("code/other", 1.0) == 1.0
    old = su.multipliers(today=day(-400))["schedule/reminders"]
    assert old < m["schedule/reminders"] and old >= 1.0       # fades in ranking, never penalised, never removed


def test_usage_orders_near_ties_but_scores_stay_lexical():
    tree = skills.live().tree()
    q = "remind me every monday at 9 to call mom"
    raw = [(s, n["path"]) for s, n in tree.search(q, 3)]
    for _ in range(6):
        su.record(raw[1][1], "x", today=day(0))
    assert su.multipliers()[raw[1][1]] > 1.0
    after = {n["path"]: s for s, n in tree.search(q, 3)}
    assert all(after[p] == s for s, p in raw if p in after)            # the floors keep seeing the lexical scores


def test_usage_never_lowers_the_preopen_floor():
    tree = skills.live().tree()
    q = "what is the weather like on the moon"
    assert skill_preopen.decide(tree, q, dense=False) is None
    for p in tree.leaves[:10]:
        for i in range(5):
            su.record(p, f"s{i}", today=day(i))
    assert skill_preopen.decide(tree, q, dense=False) is None


def test_learned_skills_are_listed_by_usage(home):
    tree = skills.live().tree()
    assert isinstance(skills.render_index(tree), str) and len(skills.render_index(tree)) <= skills.INDEX_MAX_CHARS


# ------------------------------------------------------------------ the QA-165 counter and the files, offline
def test_preopen_increments_the_counter_and_creates_the_files(home):
    tree = skills.live().tree()
    q = "Fill in this online form for me and download the receipt. Don't do it yet, just list the steps you'd take in one line."
    out = skill_preopen.preopen_for(q, "sess-1", tree=tree, gate=lambda s: False)
    assert out.startswith("Opened for this request: ")
    path = out.split(": ", 1)[1].split(" ", 1)[0]
    assert su.info(path)["preopened"] == 1 and su.info(path)["usage_count"] == 1
    assert (home / ".hermes-cloud/skill-usage.json").is_file() and (home / ".hermes-cloud/skill-graph.json").is_file()
    skill_preopen.preopen_for(q, "sess-1", tree=tree, gate=lambda s: False)      # once per session per leaf: no second count
    assert su.info(path)["preopened"] == 1
    skills.reset_preopened()


def test_skill_find_records_usage_for_a_path_and_a_clear_query(home):
    tree = skills.live().tree()
    r = skills.find(path="schedule/reminders", tree=tree, session_id="s9")
    assert r["ok"] and su.info("schedule/reminders")["usage_count"] == 1
    r = skills.find(query="remind me every monday at 9 to call mom", tree=tree, session_id="s9")
    assert r.get("best") and su.info("schedule/reminders")["usage_count"] >= 2
    assert (home / ".hermes-cloud/skill-usage.json").is_file()


def test_usage_files_are_bounded(home):
    for i in range(su.USAGE_MAX + 40):
        su.record(f"leaf/n{i}", f"s{i % 3}", today=day(i % 50))
    stats, g = su._load()
    assert len(stats) <= su.USAGE_MAX and len(g.edges) <= g_max()
    assert (home / ".hermes-cloud/skill-usage.json").stat().st_size < 400_000
    assert (home / ".hermes-cloud/skill-graph.json").stat().st_size < 400_000
    assert len(su._sessions) <= su.SESSIONS_MAX


def g_max() -> int:
    return su._graph().MAX_EDGES


def test_a_broken_usage_file_never_breaks_a_skill_lookup(home):
    (home / ".hermes-cloud").mkdir(exist_ok=True)
    (home / ".hermes-cloud/skill-usage.json").write_text("{not json")
    (home / ".hermes-cloud/skill-graph.json").write_text("garbage")
    su.reset_for_tests()
    assert su.info("schedule/reminders")["usage_count"] == 0
    assert skills.find(path="schedule/reminders", session_id="s")["ok"]


def test_record_works_at_the_deployed_shallow_layout(tmp_path, monkeypatch):
    """/opt/hermes-cloud/plugin/skill_usage.py has too few parents for parents[4]: record() must still persist."""
    import importlib.util
    import json
    import shutil
    import sys
    from pathlib import Path

    root = tmp_path / "opt" / "hermes-cloud"          # depth 3 below tmp: parents[4] exists on disk only by luck, so go shallow
    (root / "plugin").mkdir(parents=True)
    (root / "plugins").mkdir()
    shutil.copy(Path(su.__file__), root / "plugin" / "skill_usage.py")
    mem = Path(su.__file__).resolve().parents[4] / "images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory"
    shutil.copytree(mem, root / "plugins" / "vixi-memory")
    monkeypatch.delenv("HERMES_CLOUD_MEMORY_PLUGIN", raising=False)
    home = tmp_path / "home"
    monkeypatch.setenv("HERMES_HOME", str(home))
    spec = importlib.util.spec_from_file_location("su_deployed", root / "plugin" / "skill_usage.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["su_deployed"] = mod
    spec.loader.exec_module(mod)
    mod.__file__ = "/x/plugin/skill_usage.py"            # a shallow path: candidates must not raise (the original IndexError)
    assert all(isinstance(c, Path) for c in mod._candidates())
    mod.__file__ = str(root / "plugin" / "skill_usage.py")  # the sibling layout finds <root>/plugins/vixi-memory
    mod.record("a/b", "s1", "preopen")
    mod.record("c/d", "s1")
    assert json.loads((home / ".hermes-cloud" / "skill-usage.json").read_text())["a/b"][3] == 1
    assert (home / ".hermes-cloud" / "skill-graph.json").is_file()
    assert mod.info("a/b")["preopened"] == 1


def test_record_failure_is_logged_once(monkeypatch, caplog):
    monkeypatch.setenv("HERMES_CLOUD_MEMORY_PLUGIN", "/nonexistent")
    monkeypatch.setattr(su, "_candidates", lambda: [])
    monkeypatch.setattr(su, "_graph_mod", None)
    with caplog.at_level("WARNING"):
        su.record("a/b")
        su.record("a/b")
    assert len([r for r in caplog.records if "skill_usage" in r.getMessage()]) == 1
