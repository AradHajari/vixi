"""Skill routing (lane skill-routing, 2026-11-21): the pre-open's near-tie rule (skill_preopen.route). Held-out sets
written before tuning:
images/hermes-user/tests/routing-ordinary-chat.txt (ordinary chat, no leaf wanted) and routing-deal-heldout.tsv."""
from __future__ import annotations

import csv
import json
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import skill_preopen, skills

ROOT = Path(__file__).resolve().parents[3]
TREE = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/skills"
TESTS = ROOT / "images/hermes-user/tests"


@pytest.fixture(scope="module")
def tree():
    return skills.Tree(TREE)


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tree):
    skills.reset_preopened()
    monkeypatch.setattr(skills, "live", lambda: type("L", (), {"tree": lambda self: tree})())
    monkeypatch.setattr(skills, "skill_usage", None)
    yield
    skills.reset_preopened()


def _ordinary() -> list[str]:
    return [l.strip() for l in (TESTS / "routing-ordinary-chat.txt").read_text().splitlines() if l.strip() and not l.startswith("#")]


# ------------------------------------------------------------------------------------------------ pre-open near ties
def test_near_tie_with_a_related_leaf_opens_the_best_and_names_the_runner_up(tree):
    q = "find the best deal on a stand mixer and tell me if the price is good"
    assert skill_preopen.route(tree, q, dense=False) == ("shopping/find-best", "shopping/deal-finder")
    out = skill_preopen.preopen_for(q, "s1", tree=tree, gate=lambda s: False)
    head = out.split("\n", 1)[0]
    assert head.startswith('Opened for this request: shopping/find-best')
    assert 'Also fits: skill_find(path="shopping/deal-finder")' in head
    assert out.endswith(skills.render_leaf(tree.nodes["shopping/find-best"], tree))
    # a sibling that only shares the branch's words opens nothing extra and is not named
    assert skill_preopen._related(tree, tree.nodes["shopping/deal-finder"], tree.nodes["shopping/find-best"])


def test_ordinary_chat_gets_no_new_pre_open(tree):
    fired = [q for q in _ordinary() if skill_preopen.route(tree, q, dense=False)[0]]
    assert len(fired) <= 3, fired       # the 3 pre-open fires measured before this lane (2 explain, "history of black friday")


def test_deal_heldout_routes_to_a_fitting_leaf(tree):
    rows = list(csv.DictReader((TESTS / "routing-deal-heldout.tsv").open(encoding="utf-8"), delimiter="\t"))
    reached = 0
    for r in rows:
        ok = {r["expected"]} | {x for x in r["also_ok"].split(",") if x}
        p = skill_preopen.decide(tree, r["query"], dense=False)
        assert not p or tree.nodes[p]["name"] in ok, r["query"]
        reached += bool(p)
    assert reached >= 13, reached        # 12/20 pre-opened before this lane, 13 with the near-tie rule
