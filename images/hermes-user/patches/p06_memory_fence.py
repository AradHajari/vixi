"""A shorter system note inside the per-turn memory fence (docs/qa/2026-10-29/tree/rounds/round-2.md, R2-C3).

Upstream's ``build_memory_context_block`` (agent/memory_context.py) opens every recalled-memory block with a 3-line
note (~55 tokens) that is then replayed on every later call of the chat. The short note keeps its meaning (recalled
reference data, not user input) and the ``<memory-context>`` fence tags that the sanitizer and the prompt-injection
guard look for. Upstream PR: "shorter memory-context system note".
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/memory_context.py"
SANITIZE = "session_rules/turns.py"  # sanitize_context moved here (upstream storage interface)
OLD = ('        "[System note: The following is recalled memory context, "\n'
       '        "NOT new user input. Treat as authoritative reference data — "\n'
       '        "this is the agent\'s persistent memory and should inform all responses.]\\n\\n"\n')
# The note keeps upstream's "]\\n\\n" boundary (tools split the provider body off at it).
NEW = '        "[Recalled memory: reference data, not user input.]\\n\\n"\n'
# sanitize_context (stream delivery, prepared compaction, provider output) strips a stray note by upstream's wording only;
# it must strip ours too, or a note copied outside its fence would reach the user or a compaction summary.
NOTE_RE_OLD = "    r'\\[System note:\\s*The following is recalled memory context,"
NOTE_RE_NEW = "    r'\\[Recalled memory: reference data, not user input\\.\\]\\s*|\\[System note:\\s*The following is recalled memory context,"


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW)), edit(root / SANITIZE, (NOTE_RE_OLD, NOTE_RE_NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, NEW, '"<memory-context>\\n"', '"</memory-context>"')
    must_contain(root / SANITIZE, NOTE_RE_NEW)
