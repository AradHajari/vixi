"""p66: keep persisted async_delegation_complete rows immutable in _merge_consecutive_users (prompt cache, 2026-11-29).

When a background delegation batch finishes between turns, ``gateway/wake.py`` persists the completion banner as a
``role="user"`` row with ``display_kind="async_delegation_complete"``. When the next turn starts (either
``DelegationWatcher._continue`` or the user's message), ``session_rules/turns._merge_consecutive_users``
mutated that persisted row in place: merging the two strings, dropping its ``api_content`` sidecar, stripping
``display_kind``, and invalidating the DB flush scan cursor. That rewrote the history row in-place on turn start
(and caused ``Repaired 1 message-alternation violations`` + prefix drift on the wire).

Upstream already exempts ``STEER_DISPLAY_KIND`` for the exact same reason ("already persisted; merging the next
prompt into it would rewrite it in place and re-break replay parity"). ``convert_messages_to_anthropic`` already
performs a pure, non-mutating wire merge via ``_merge_consecutive_roles`` on every request, so leaving persisted
``async_delegation_complete`` rows untouched keeps both DB history and replay parity byte-stable across turns.
"""
from pathlib import Path

from install import edit, must_contain

FILE = "session_rules/turns.py"  # v0.23.6 moved _merge_consecutive_users here

OLD = '''            # A /steer row that ended the previous run is already persisted; merging the next
            # prompt into it would rewrite it in place and re-break replay parity.
            and prev.get("display_kind") != STEER_DISPLAY_KIND
'''

NEW = '''            # A /steer or async-delegation delivery row is already persisted; merging the next
            # prompt into it would rewrite it in place, drop its api_content sidecar, and break
            # replay/cache parity (wire-level _merge_consecutive_roles handles alternation cleanly).
            and prev.get("display_kind") not in (STEER_DISPLAY_KIND, "async_delegation_complete")  # Vixi p66
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "Vixi p66", '"async_delegation_complete"')
