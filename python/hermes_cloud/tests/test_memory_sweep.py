"""Memory review (F3, vixi-memory/sweep.py + the sidecar routes): proposals only, the user approves each, nothing is
deleted (what leaves the live memory is in the archive), a proposal whose facts changed since is skipped."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from hermes_cloud.knowledge import Knowledge


@pytest.fixture()
def kn(tmp_path: Path) -> Knowledge:
    home = tmp_path / "home"
    (home / ".hermes-cloud").mkdir(parents=True)
    return Knowledge(home, shipped=tmp_path / "shipped")


def call(kn: Knowledge, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    st, _h, raw = kn.handle(method, "/hermes-cloud" + path, json.dumps(body).encode() if body is not None else b"")
    return st, json.loads(raw)


def facts(kn: Knowledge) -> list[tuple[str, str]]:
    kn.tree._refresh()
    return list(kn.tree._facts)


def seed(kn: Knowledge) -> None:
    t = kn.tree
    t.remember("I have a beagle named Biscuit", "about", source="s1", today="2026-01-05")
    t.remember("I play the cello", "about", source="s1", today="2026-01-05")
    t.remember("Tom works in the Zurich office", "people/tom", source="s1", today="2026-01-05")
    t.remember("Tom works in the Dublin office", "people/tom", source="s2", today="2026-06-01")


def test_rules_propose_a_conflict_and_apply_only_what_is_approved(kn: Knowledge) -> None:
    seed(kn)
    review = kn.sweep.run(kn.tree, kn.home, complete=None, today="2026-07-01")
    kinds = {p["kind"]: p for p in review["proposals"]}
    assert "resolve" in kinds, review
    res = kinds["resolve"]
    assert res["facts"][0]["text"].endswith("Dublin office")           # newer first: the one kept
    before = facts(kn)
    assert ("people/tom", "Tom works in the Zurich office") in before   # nothing changed by the review itself
    st, out = call(kn, "POST", "/memory/review/apply", {"approve": [res["id"]]})
    assert st == 200 and out["applied"] == 1
    after = facts(kn)
    assert ("people/tom", "Tom works in the Zurich office") not in after
    assert ("people/tom", "Tom works in the Dublin office") in after
    arch = kn.tree.archived()
    assert any(a["text"] == "Tom works in the Zurich office" and a["why"] == "replaced" for a in arch), arch


def test_swap_keeps_the_other_fact(kn: Knowledge) -> None:
    seed(kn)
    review = kn.sweep.run(kn.tree, kn.home, today="2026-07-01")
    pid = next(p["id"] for p in review["proposals"] if p["kind"] == "resolve")
    call(kn, "POST", "/memory/review/swap", {"id": pid})
    call(kn, "POST", "/memory/review/apply", {"approve": [pid]})
    assert ("people/tom", "Tom works in the Zurich office") in facts(kn)
    assert ("people/tom", "Tom works in the Dublin office") not in facts(kn)


def test_model_proposals_are_validated_and_removals_go_to_the_archive(kn: Knowledge) -> None:
    seed(kn)
    kn.tree.remember("I had ramen for lunch on 2026-06-20", "about", source="s3", today="2026-06-20")   # an episode: it fades after 90 days
    sent = {}

    def fake(system: str, user: str):
        sent["user"] = user
        ids = {line.split("]")[0][1:]: line for line in user.splitlines() if line.startswith("[f")}
        ramen = next(k for k, v in ids.items() if "ramen" in v)
        cello = next(k for k, v in ids.items() if "cello" in v)
        return json.dumps({"proposals": [
            {"kind": "remove", "ids": [ramen], "reason": "A one-off remark"},
            {"kind": "update", "ids": [cello], "text": "I play the cello in a community orchestra", "reason": "x"},
            {"kind": "remove", "ids": ["f999"], "reason": "unknown id: dropped"},
            {"kind": "update", "ids": [cello], "text": "my password is hunter2xyz secret key sk-abc123def456ghi789", "reason": "secret: dropped"},
            {"kind": "delete_everything", "ids": [cello]},
        ]}), {"input": 10, "output": 5}

    review = kn.sweep.run(kn.tree, kn.home, complete=fake, today="2026-07-01")
    model = [p for p in review["proposals"] if p["source"] == "model"]
    assert [p["kind"] for p in model] == ["remove", "update"], model
    assert "(2026-06-20, about) I had ramen" in sent["user"]          # the model sees each fact's day and node
    rm = model[0]["id"]
    st, out = call(kn, "POST", "/memory/review/apply", {"approve": [rm], "dismiss": [model[1]["id"]]})
    assert st == 200
    assert not any("ramen" in f for _, f in facts(kn))
    assert any("ramen" in a["text"] and a["why"] == "review" for a in kn.tree.archived())   # restorable
    assert ("about", "I play the cello") in facts(kn)                  # dismissed: untouched
    statuses = {p["id"]: p["status"] for p in out["review"]["proposals"]}
    assert statuses[rm] == "applied" and statuses[model[1]["id"]] == "dismissed"


def test_a_fact_edited_since_the_review_is_not_touched(kn: Knowledge) -> None:
    seed(kn)
    review = kn.sweep.run(kn.tree, kn.home, today="2026-07-01")
    pid = next(p["id"] for p in review["proposals"] if p["kind"] == "resolve")
    kn.tree.update("people/tom", "Tom works in the Zurich office", "Tom works in the Zurich office on Fridays",
                   source="user", exact=True)
    st, out = call(kn, "POST", "/memory/review/apply", {"approve": [pid]})
    p = next(p for p in out["review"]["proposals"] if p["id"] == pid)
    assert p["status"] == "failed" and p["error"] == "changed"
    assert ("people/tom", "Tom works in the Dublin office") in facts(kn)


def test_user_written_facts_are_never_proposed_by_rules(kn: Knowledge) -> None:
    kn.add_fact("people/tom", "Tom works in the Zurich office")
    kn.add_fact("people/tom", "Tom works in the Dublin office")
    review = kn.sweep.run(kn.tree, kn.home, today="2026-07-01")
    assert review["proposals"] == []


def test_due_every_three_months_and_snooze(kn: Knowledge) -> None:
    for i in range(20):
        kn.tree.remember(f"My coworker Person{i} likes topic number {i}", "", source="s", today="2026-01-01")
    sw = kn.sweep
    assert sw.status(kn.tree, kn.home, today="2026-03-01")["due"] is False
    assert sw.status(kn.tree, kn.home, today="2026-04-02")["due"] is True     # 91 days after the first fact
    sw.run(kn.tree, kn.home, today="2026-04-02")
    s = sw.status(kn.tree, kn.home, today="2026-04-03")
    assert s["due"] is False and s["last_run"] == "2026-04-02" and s["next_due"] == "2026-07-01"
    sw.snooze(kn.home, 120, today="2026-07-02")
    assert sw.status(kn.tree, kn.home, today="2026-07-03")["due"] is False


def test_routes(kn: Knowledge) -> None:
    seed(kn)
    st, s = call(kn, "GET", "/memory/review")
    assert st == 200 and {"due", "last_run", "next_due", "facts", "running", "review", "pending"} <= set(s)
    st, s = call(kn, "POST", "/memory/review", {"wait": True})
    assert st == 200 and s["review"] and s["running"] is False and s["pending"] >= 1
    st, err = call(kn, "POST", "/memory/review/apply", {"approve": "x"})
    assert st == 400
    st, err = call(kn, "POST", "/memory/review/swap", {"id": "nope"})
    assert st == 404


# ------------------------------------------------------------------ repair pass: safety of the review
def test_model_removing_the_newer_value_becomes_keep_newer(kn: Knowledge) -> None:
    kn.tree.remember("My gym is Equinox", "about", source="s1", today="2026-01-05")
    kn.tree.remember("My gym is PureGym", "about", source="s2", today="2026-05-05", changed=False)
    kn.tree._refresh()
    if len([f for _, f in kn.tree._facts if "gym" in f]) < 2:
        pytest.skip("the store already replaced the old gym")

    def fake(system: str, user: str):
        ids = {line.split("]")[0][1:]: line for line in user.splitlines() if line.startswith("[f")}
        pure = next(k for k, v in ids.items() if "PureGym" in v)
        return json.dumps({"proposals": [{"kind": "remove", "ids": [pure], "reason": "outdated"}]}), {}

    review = kn.sweep.run(kn.tree, kn.home, complete=fake, today="2026-07-01")
    for p in review["proposals"]:
        dropped = [f["text"] for f in p["facts"][1:]] if p["kind"] in ("merge", "resolve") else [f["text"] for f in p["facts"]]
        assert "My gym is PureGym" not in dropped, p          # the current gym is never what a proposal archives
    assert any(p["kind"] == "resolve" and p["facts"][0]["text"] == "My gym is PureGym" for p in review["proposals"])


def test_a_stale_running_flag_does_not_block_or_spin(kn: Knowledge) -> None:
    seed(kn)
    sw = kn.sweep
    st = sw.load(kn.home)
    st.update({"running": True, "running_since": 1.0, "running_pid": 999999})   # a run that died in a hibernate
    sw.save(kn.home, st)
    assert sw.status(kn.tree, kn.home)["running"] is False
    status, s = call(kn, "POST", "/memory/review", {"wait": True})
    assert status == 200 and s["running"] is False and s["review"] and s["pending"] >= 1
    st = sw.load(kn.home)
    st.update({"running": True, "running_since": __import__("time").time(), "running_pid": __import__("os").getpid()})
    sw.save(kn.home, st)
    assert sw.status(kn.tree, kn.home)["running"] is True                  # a live run still counts
    assert sw.set_running(kn.home, True) is False                          # and a second start is refused


def test_apply_is_refused_while_a_review_runs(kn: Knowledge) -> None:
    seed(kn)
    review = kn.sweep.run(kn.tree, kn.home, today="2026-07-01")
    pid = review["proposals"][0]["id"]
    assert kn.sweep.set_running(kn.home, True)
    status, out = call(kn, "POST", "/memory/review/apply", {"approve": [pid]})
    assert status == 400 and out.get("error", out.get("code")) in ("busy", None) or "busy" in json.dumps(out)
    assert ("people/tom", "Tom works in the Zurich office") in facts(kn)    # nothing applied
    kn.sweep.set_running(kn.home, False)
    status, out = call(kn, "POST", "/memory/review/apply", {"approve": [pid]})
    assert status == 200 and out["applied"] == 1


def test_a_failure_mid_apply_marks_only_that_proposal(kn: Knowledge, monkeypatch) -> None:
    seed(kn)
    kn.tree.remember("I had ramen for lunch on 2026-06-20", "about", source="s3", today="2026-06-20")

    def fake(system: str, user: str):
        ids = {line.split("]")[0][1:]: line for line in user.splitlines() if line.startswith("[f")}
        ramen = next(k for k, v in ids.items() if "ramen" in v)
        return json.dumps({"proposals": [{"kind": "remove", "ids": [ramen], "reason": "one-off"}]}), {}

    review = kn.sweep.run(kn.tree, kn.home, complete=fake, today="2026-07-01")
    ids = [p["id"] for p in review["proposals"]]
    real = kn.tree.retire

    def flaky(path, text, **kw):
        if "ramen" in text:
            raise OSError("disk full")
        return real(path, text, **kw)
    monkeypatch.setattr(kn.tree, "retire", flaky)
    status, out = call(kn, "POST", "/memory/review/apply", {"approve": ids})
    st = {p["id"]: (p["status"], p.get("error")) for p in out["review"]["proposals"]}
    ramen = next(p["id"] for p in out["review"]["proposals"] if "ramen" in p["facts"][0]["text"])
    assert st[ramen] == ("failed", "io")
    assert all(s == "applied" for pid, (s, _) in st.items() if pid != ramen)
    assert any("ramen" in f for _, f in facts(kn))                         # the failed one is still live


def test_review_archive_rows_are_never_purged_by_age(kn: Knowledge) -> None:
    seed(kn)
    review = kn.sweep.run(kn.tree, kn.home, today="2026-07-01")
    pid = next(p["id"] for p in review["proposals"] if p["kind"] == "resolve")
    call(kn, "POST", "/memory/review/apply", {"approve": [pid]})
    kn.tree.archive.add([{"n": "about", "f": "an old expired fact", "why": "expired"}], "2026-07-01")
    kn.tree.archive.purge("2029-07-01")                                    # three years later
    texts = [a["text"] for a in kn.tree.archived()]
    assert "Tom works in the Zurich office" in texts                       # restorable for good
    assert "an old expired fact" not in texts


def test_model_never_removes_a_safety_fact_or_merges_unrelated_ones(kn: Knowledge) -> None:
    kn.tree.remember("I'm allergic to penicillin", "health", source="s1", today="2026-01-05")
    kn.tree.remember("I love Ethiopian food", "preferences", source="s1", today="2026-01-05")
    kn.tree.remember("I never drink alcohol at all", "preferences", source="s1", today="2026-01-05")

    def fake(system: str, user: str):
        ids = {line.split("]")[0][1:]: line for line in user.splitlines() if line.startswith("[f")}
        pen = next(k for k, v in ids.items() if "penicillin" in v)
        eth = next(k for k, v in ids.items() if "Ethiopian" in v)
        alc = next(k for k, v in ids.items() if "alcohol" in v)
        return json.dumps({"proposals": [{"kind": "remove", "ids": [pen], "reason": "duplicate"},
                                         {"kind": "merge", "ids": [eth, alc], "text": "Food notes", "reason": "x"}]}), {}

    review = kn.sweep.run(kn.tree, kn.home, complete=fake, today="2026-07-01")
    assert [p for p in review["proposals"] if p["source"] == "model"] == []
