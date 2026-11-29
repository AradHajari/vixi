"""Answer style check (opt-in: ``VIXI_ANSWER_STYLE=1`` or config ``hermes_cloud.answer_style: true``; default off).

The style block in SOUL.md / craft/formatting asks for short paragraphs and structure. This is the structural check behind
it: when the model stops with a text answer (upstream's ``pre_verify`` stop gate) and that text has a paragraph of more than
``MAX_PARAGRAPH_WORDS`` words, or is a long answer with no structure at all (no heading, list, table, fenced block), the
runtime appends ONE user-role turn asking for the same content restructured. Once per turn, pure text rules, no model call
of its own. Default off because the user has already seen the first answer stream when the second one arrives. Stdlib only.
"""
from __future__ import annotations

import os
import re
import threading
from typing import Any

MAX_PARAGRAPH_WORDS = 110       # about 5 sentences
LONG_UNSTRUCTURED_WORDS = 220   # a longer answer than this needs headings, bullets or a table
MIN_CHECK_WORDS = 90            # never touch short replies
MAX_ATTEMPT = 2

_FENCE = re.compile(r"^```.*?^```", re.M | re.S)
_STRUCT = re.compile(r"^\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\|.*\|)", re.M)

NUDGE = (
    "Style check: your answer has {why}. Send the same content again, restructured for the app: lead with the answer in one "
    "line, paragraphs of at most three short sentences, bullets or a numbered list for steps, a table to compare, bold only "
    "the key terms, code in fenced blocks with a language. Do not add or drop facts and do not mention this check.")

_nudged: dict[str, bool] = {}
_mu = threading.Lock()


def enabled() -> bool:
    v = os.environ.get("VIXI_ANSWER_STYLE")
    if v is not None:
        return v.strip().lower() in ("1", "true", "yes", "on")
    try:
        from hermes_cli.config import load_config_readonly
        c = (load_config_readonly() or {}).get("hermes_cloud")
        return bool(isinstance(c, dict) and c.get("answer_style"))
    except Exception:  # noqa: BLE001
        return False


def problem(text: Any) -> str:
    """'' when the answer is fine, else a short description of what is wrong (prose paragraphs only: code, tables and lists
    are not counted as paragraphs)."""
    if not isinstance(text, str):
        return ""
    prose = _FENCE.sub("", text)
    words = len(prose.split())
    if words < MIN_CHECK_WORDS:
        return ""
    for para in re.split(r"\n\s*\n", prose):
        p = para.strip()
        if not p or _STRUCT.match(p) or p.startswith(("$$", "|", ">")):
            continue
        if len(p.split()) > MAX_PARAGRAPH_WORDS:
            return f"a paragraph of {len(p.split())} words"
    if words > LONG_UNSTRUCTURED_WORDS and not _STRUCT.search(text) and "```" not in text:
        return f"{words} words and no headings, lists or tables"
    return ""


def pre_llm_call(session_id: Any = None, **_: Any) -> None:
    sid = str(session_id or "")
    if sid and enabled():
        with _mu:
            _nudged.pop(sid, None)
    return None


def pre_verify(session_id: Any = None, attempt: int = 0, final_response: Any = None, **_: Any):
    sid = str(session_id or "")
    if not sid or attempt > MAX_ATTEMPT or not enabled():
        return None
    why = problem(final_response)
    if not why:
        return None
    with _mu:
        if _nudged.get(sid):
            return None
        _nudged[sid] = True
        while len(_nudged) > 2000:
            _nudged.pop(next(iter(_nudged)))
    return {"action": "continue", "message": NUDGE.format(why=why)}


def register(ctx) -> None:
    for hook, fn in (("pre_llm_call", pre_llm_call), ("pre_verify", pre_verify)):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001 - an upstream without the hook: the rest still works
            pass
