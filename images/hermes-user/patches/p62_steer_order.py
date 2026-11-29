"""Steers keep the order they were sent in (owner's real Mac run 2026-11-24: STEER-ONE then STEER-TWO stored as TWO, ONE).

Upstream's pre-API-call drain inserts the steer row right after the NEWEST TOOL RESULT. A second steer drained one step later
(the first one's row already sits there) was inserted at the same index, i.e. BEFORE the first. The row goes after the steer
rows that already follow that tool result, so rows read in send order, on screen and in the model's context.
"""
from pathlib import Path

from install import edit, must_contain

PREP = "agent/turn_iteration_prep.py"
OLD = "            messages.insert(_si + 1, steer_user_row(steer_text))\n"
NEW = ("            _vixi_at = _si + 1  # Vixi p62: after the steer rows already delivered here, so two steers keep their order\n"
       "            while (_vixi_at < len(messages) and isinstance(messages[_vixi_at], dict)\n"
       "                   and messages[_vixi_at].get('role') == 'user' and messages[_vixi_at].get('display_kind') == 'steer'):\n"
       "                _vixi_at += 1\n"
       "            messages.insert(_vixi_at, steer_user_row(steer_text))\n")


def apply(root: Path) -> list[Path]:
    return [edit(root / PREP, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / PREP, "Vixi p62")
