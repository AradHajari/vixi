"""p51 (was p40): long messages keep head and tail, short ones are untouched (runs on the patch text alone, no upstream tree).

    python -m pytest images/hermes-user/patches/test_long_message.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import p51_long_message as p51  # noqa: E402


def _cap():
    ns: dict = {}
    exec(p51.NEW_MAX + p51.NEW_CAP, ns)  # noqa: S102 - the patch's own source
    return ns["_cap_text"], ns["MAX_NORMALIZED_TEXT_LENGTH"]


def test_short_and_long_pastes_unchanged():
    cap, mx = _cap()
    for s in ("", "hi", "d" * 300_000 + "\nQuestion: what is X?"):
        assert cap(s) == s
    assert mx == 600_000   # ~150k tokens: under the 200k-token window with room for system prompt, tools and history


def test_over_cap_keeps_head_and_question():
    cap, mx = _cap()
    s = "H" * 10 + "d" * (mx + 5_000) + "Question: what is X?"
    out = cap(s)
    assert len(out) == mx and out.startswith("H" * 10) and out.endswith("Question: what is X?")
    assert "characters cut from the middle" in out


def test_huge_paste_is_capped_inside_the_model_window():
    """An 800K-2M character paste (over the window) is cut to the cap through the head+tail path, question kept."""
    cap, mx = _cap()
    for n in (800_000, 2_000_000):
        s = "H" * 10 + "d" * n + "\nQuestion: what is X?"
        out = cap(s)
        assert len(out) == mx <= 600_000
        assert out.startswith("H" * 10) and out.endswith("Question: what is X?")
        assert f"{len(s) - mx:,} characters cut from the middle" in out
