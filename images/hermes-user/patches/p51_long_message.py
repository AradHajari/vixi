"""p51 (was p40 on lane/w2-longctx; renumbered at integration): a long message sent to the gateway API lost everything after its first 64 KB, silently.

``gateway/platforms/api_server.py`` flattens every incoming chat message (``POST /api/sessions/{id}/chat``, the
app's door, ``/v1/chat/completions`` and ``/v1/responses``) through ``_cap_text``, which kept only the first
``MAX_NORMALIZED_TEXT_LENGTH`` = 65,536 characters (about 16k tokens). A pasted document with the question
after it (the usual way people ask about a document) reached the model without the question: on the
long-context benchmarks every prompt over 64 KB was answered with "the text doesn't include a question"
(LongBench v2: 20/20 such prompts; BABILong/RULER from 16k tokens up), while the model's window is 200k tokens.

The per-message cap is raised to 600,000 characters (about 150k tokens, inside the 200k-token window with room for
the system prompt, tools and history). Not higher: a single paste of 800K-2M characters would overflow the model window
(integration review, 2026-11-20). A message over the cap keeps its head AND its tail (where the question usually is) with an explicit marker
saying how much was cut from the middle, instead of a silent head-only cut.
"""
from pathlib import Path

from install import edit, must_contain

API = "gateway/platforms/api_server.py"
OLD_MAX = "MAX_NORMALIZED_TEXT_LENGTH = 65_536  # 64 KB cap for normalized content parts\n"
NEW_MAX = ("MAX_NORMALIZED_TEXT_LENGTH = 600_000  # Vixi p51: was 64 KB (silently cut long pastes); ~150k tokens, "
           "inside the model window\n")
OLD_CAP = ("def _cap_text(text: str) -> str:\n"
           "    return text[:MAX_NORMALIZED_TEXT_LENGTH] if len(text) > MAX_NORMALIZED_TEXT_LENGTH else text\n")
NEW_CAP = ("def _cap_text(text: str) -> str:\n"
           "    if len(text) <= MAX_NORMALIZED_TEXT_LENGTH:\n"
           "        return text\n"
           "    # Vixi p51: keep the head and the tail (a question after a pasted document) with an explicit marker\n"
           "    marker = f\"\\n\\n[... {len(text) - MAX_NORMALIZED_TEXT_LENGTH:,} characters cut from the middle of this message ...]\\n\\n\"\n"
           "    tail = MAX_NORMALIZED_TEXT_LENGTH // 4\n"
           "    return text[:MAX_NORMALIZED_TEXT_LENGTH - tail - len(marker)] + marker + text[-tail:]\n")


def apply(root: Path) -> list[Path]:
    return [edit(root / API, (OLD_MAX, NEW_MAX), (OLD_CAP, NEW_CAP))]


def verify(root: Path) -> None:
    must_contain(root / API, "MAX_NORMALIZED_TEXT_LENGTH = 600_000  # Vixi p51", "# Vixi p51: keep the head and the tail")
