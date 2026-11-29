"""p59: unsigned thinking is dropped on replay, never demoted to assistant text (Gemini migration, 2026-11-23).

``agent/anthropic_message_convert.py::_keep_valid_thinking`` kept readable thinking whose signature is missing or dead by
turning it into a plain text block. With Anthropic that was rare. Gemini through LiteLLM /v1/messages returns thinking blocks
with an empty signature, so every thought summary of a tool loop was replayed as assistant TEXT, and the model's next
message started with it: the user saw "**Checking User Preferences** I'm starting by searching ..." as the first paragraph
of the answer. Thoughts are now dropped (valid signed Anthropic thinking is still kept).
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/anthropic_message_convert.py"
OLD = '''        elif (signature_dead or not is_redacted) and b.get("thinking"):
            new_content.append(_text_block(b["thinking"]))  # demote to plain text; dataless redacted dropped'''
NEW = '''        # Vixi p59: unsigned or dead-signature thinking is dropped, never demoted to assistant text (it leaked to users)'''


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "Vixi p59")
