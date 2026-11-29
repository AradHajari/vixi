"""Answer check for research turns (opt-in: ``VIXI_ANSWER_CHECK=1`` or config ``hermes_cloud.answer_check: true``; default off).

A turn that searched the web and is about to answer without having opened a single source page is answering from search
snippets. This hook is the structural check the prompt-text levers could not be: when the model stops with a text answer
(upstream's ``pre_verify`` stop gate, which patch p55 also calls for turns without file edits) and the plugin saw
``web_search`` but no page opened (``web_extract``, a browser tool, or a shell fetch), the runtime appends ONE user-role turn:
open the page that holds the answer, quote the supporting span, and run one more retrieval round if the span is not there.
It is trusted runtime text, not a tool result, and it is a state check (the plugin saw the tool calls), not advice.
Once per turn; helpers' calls count toward the root chat's turn. Stdlib only.
"""
from __future__ import annotations

import os
import re
import threading
from typing import Any

SEARCH_TOOLS = frozenset({"web_search"})
OPEN_TOOLS = frozenset({"web_extract"})          # plus any ``browser*`` tool and a shell fetch (curl / wget)
_FETCH = re.compile(r"\b(?:curl|wget)\b|https?://", re.I)
_FAILED = re.compile(r'"success"\s*:\s*false|^\s*error\b', re.I)
MAX_ATTEMPT = 2                                  # the coding nudge may have used attempt 0 already

CHECK_NUDGE = (
    "Answer check: you searched the web but have not opened any source page, so your answer rests on search snippets. "
    "Before you give the final answer: open the page that holds the answer (web_extract on its URL, or the browser), find the "
    "exact sentence, table row or figure that supports it and quote that span in one line. If the page does not contain it, or "
    "says something different, do one more search and read round and correct the answer. If you already read the supporting "
    "page and are sure, say which one. Then give the final answer in the form the question asks.")

_state: dict[str, dict[str, Any]] = {}
_mu = threading.Lock()
_root_cache: dict[str, str] = {}


def enabled() -> bool:
    v = os.environ.get("VIXI_ANSWER_CHECK")
    if v is not None:
        return v.strip().lower() in ("1", "true", "yes", "on")
    try:
        from hermes_cli.config import load_config_readonly
        c = (load_config_readonly() or {}).get("hermes_cloud")
        return bool(isinstance(c, dict) and c.get("answer_check"))
    except Exception:  # noqa: BLE001
        return False


def _root(session_id: Any) -> tuple[str, bool]:
    sid = str(session_id or "").strip()
    if not sid:
        return "", False
    if sid not in _root_cache:
        try:
            from . import time_common as tc
            _root_cache[sid] = tc.attribution(sid).get("vixi_session") or sid
        except Exception:  # noqa: BLE001
            _root_cache[sid] = sid
        if len(_root_cache) > 2000:
            _root_cache.clear()
    r = _root_cache.get(sid, sid)
    return r, r == sid


def _fresh() -> dict[str, Any]:
    return {"search": 0, "opened": 0, "nudged": False}


def pre_llm_call(session_id: Any = None, **_: Any) -> None:
    """A new turn of the chat: forget the last turn's counts (state is only kept while the feature is on)."""
    sid, is_root = _root(session_id)
    if not sid or not is_root or not enabled():
        return None
    with _mu:
        _state[sid] = _fresh()
        while len(_state) > 2000:
            _state.pop(next(iter(_state)))
    return None


def post_tool_call(tool_name: str = "", session_id: Any = None, args: Any = None, result: Any = None, **_: Any) -> None:
    sid, _is_root = _root(session_id)
    if not sid or not enabled():
        return None
    name = str(tool_name or "")
    searched = name in SEARCH_TOOLS
    opened = name in OPEN_TOOLS or name.startswith("browser")
    if not opened and name in ("terminal", "execute_code") and isinstance(args, dict):
        opened = bool(_FETCH.search(str(args.get("command") or args.get("code") or "")))
    if not (searched or opened):
        return None
    if opened and isinstance(result, str) and _FAILED.search(result[:400]):
        opened = False                           # a fetch that failed is not a page read
    if not (searched or opened):
        return None
    with _mu:
        st = _state.setdefault(sid, _fresh())
        if searched:
            st["search"] += 1
        if opened:
            st["opened"] += 1
    return None


def pre_verify(session_id: Any = None, attempt: int = 0, final_response: Any = None, **_: Any):
    """The model is about to answer: one check turn if it searched and never opened a page."""
    sid, _is_root = _root(session_id)
    if not sid or attempt > MAX_ATTEMPT or not enabled():
        return None
    with _mu:
        st = _state.get(sid)
        if not st or st["nudged"] or st["search"] < 1 or st["opened"] > 0:
            return None
        st["nudged"] = True
    return {"action": "continue", "message": CHECK_NUDGE}


def register(ctx) -> None:
    for hook, fn in (("pre_llm_call", pre_llm_call), ("post_tool_call", post_tool_call), ("pre_verify", pre_verify)):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001 - an upstream without the hook: the rest still works
            pass
