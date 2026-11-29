"""TC-2 (docs/handoffs/context/DESIGN.md): no shipped skill leaf tells the main chat to read many pages inline. 1-2 pages
are read directly; more go to helpers (one per page in one delegate_task call), and a helper still reads its own pages."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

SKILLS = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "rootfs" / "opt" / "hermes-cloud" / "skills"
LEAVES = sorted(SKILLS.rglob("SKILL.md"))
MANY_PAGES = re.compile(r"\b(?:\d+|several|many|multiple|three)\s+(?:or more\s+)?(?:pages|sources|urls|documents)\b", re.I)


def test_the_tree_is_there():
    assert len(LEAVES) >= 60


@pytest.mark.parametrize("path", LEAVES, ids=lambda p: str(p.relative_to(SKILLS).parent))
def test_no_bulk_inline_reads(path):
    text = path.read_text()
    assert "Extract the 3 to 5" not in text
    assert not re.search(r"raise\s+`?char_limit", text), "the main chat must not raise char_limit to read more inline"
    if "web_extract" in text and MANY_PAGES.search(text):
        assert "delegate_task" in text, "a leaf that reads several pages names delegate_task for them"
        assert "A helper reads its own pages here." in text, "helpers (which read these leaves too) must not fan out again"


@pytest.mark.parametrize("leaf", ["browser/research", "code/docs"])
def test_research_and_docs_leaves_read_one_or_two_and_delegate_the_rest(leaf):
    text = (SKILLS / leaf / "SKILL.md").read_text()
    assert "one or two" in text and "one helper per page" in text and "800 characters" in text


def test_the_index_and_leaves_still_fit():
    from hermes_cloud.hermes_plugin import skills
    tree = skills.Tree(SKILLS)
    assert len(skills.render_index(tree)) <= skills.INDEX_MAX_CHARS
    for leaf in ("browser/research", "code/docs"):
        assert len(tree.nodes[leaf]["text"]) <= skills.LEAF_BODY_MAX
    assert skills.lint(SKILLS) == []
