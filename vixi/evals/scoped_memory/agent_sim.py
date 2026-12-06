"""The two memory setups the model passes compare, driven through the real code.

* Upstream: after each session, upstream's background memory review (``_MEMORY_REVIEW_PROMPT`` with the
  ``memory`` tool, ``MEMORY_SCHEMA``) runs as one tool loop against upstream's ``MemoryStore`` at its
  default limits; the next session's system prompt carries MEMORY.md / USER.md as upstream renders them.
* Scoped: the same upstream memory (the review's result is shared, so the comparison isolates the
  provider) plus ``vixi_scoped``: every user turn goes through ``prefetch`` (as the runtime calls it, so
  the session knows its scopes), and ``on_session_end`` runs the session-end extraction through the model.

What this leaves out of the real agent loop, in both setups alike: tools other than memory (notably
``session_search``, which upstream can use to dig up an earlier session at the cost of extra calls) and
the review's own iteration beyond three rounds.
"""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from typing import Any, Optional

from vixi.evals.scoped_memory.model import Model, assistant_dict

BASE_SYSTEM = "You are Vixi, a personal AI agent. Answer the user's request directly and concisely."
_MSG_CHARS = 3000  # per message in the review transcript: benchmark sessions carry long pasted code


def _env(home: Path, cwd: Optional[Path]) -> None:
    os.environ["HERMES_HOME"] = str(home)
    os.environ["TERMINAL_CWD"] = str(cwd or home)


def _store(home: Path) -> Any:
    from tools.memory_tool_store import MemoryStore

    _env(home, None)
    store = MemoryStore()  # upstream defaults: 2,200 / 1,375 chars
    store.load_from_disk()
    return store


def builtin_text(home: Path) -> str:
    store = _store(home)
    blocks = [store.format_for_system_prompt("memory"), store.format_for_system_prompt("user")]
    return "\n\n".join(b for b in blocks if b)


def seed_user(home: Path, entries: list[str]) -> None:
    store = _store(home)
    for entry in entries:
        store.add("user", entry)


def upstream_review(model: Model, home: Path, messages: list[dict[str, Any]]) -> dict[str, Any]:
    """Upstream's background memory review after a session; returns what it did."""
    from agent.background_review import _MEMORY_REVIEW_PROMPT
    from tools.memory_tool import MEMORY_SCHEMA, memory_tool

    store = _store(home)
    convo: list[dict[str, Any]] = [{"role": "system", "content": f"{BASE_SYSTEM}\n\n{builtin_text(home)}"}]
    convo += [{"role": m["role"], "content": str(m.get("content") or "")[:_MSG_CHARS]} for m in messages
              if m.get("role") in ("user", "assistant")]
    convo.append({"role": "user", "content": _MEMORY_REVIEW_PROMPT})
    writes = 0
    for _ in range(3):
        msg = model.chat(convo, purpose="review", tools=[MEMORY_SCHEMA], max_tokens=700)
        if not getattr(msg, "tool_calls", None):
            break
        convo.append(assistant_dict(msg))
        for call in msg.tool_calls:
            try:
                args = json.loads(call.function.arguments or "{}")
            except ValueError:
                args = {}
            keys = ("action", "target", "content", "old_text", "new_text", "operations")
            result = memory_tool(store=store, **{k: args[k] for k in keys if k in args})
            writes += 1
            convo.append({"role": "tool", "tool_call_id": call.id, "content": result})
    return {"memory_calls": writes}


def copy_builtin(src: Path, dst: Path) -> None:
    (dst / "memories").mkdir(parents=True, exist_ok=True)
    for name in ("MEMORY.md", "USER.md"):
        if (src / "memories" / name).exists():
            shutil.copy2(src / "memories" / name, dst / "memories" / name)


def provider(home: Path, session: str, *, cwd: Optional[Path] = None, model: Optional[Model] = None) -> Any:
    from plugins.memory import load_memory_provider

    _env(home, cwd)
    p = load_memory_provider("vixi_scoped")
    p.initialize(session, hermes_home=str(home), platform="cli", cwd=str(cwd or home), chat_type="dm",
                 agent_context="primary")
    if model is not None:
        p._llm = lambda system, user: model.text(system, user, purpose="extract", max_tokens=700)
    return p


def scoped_session(model: Model, home: Path, session: str, messages: list[dict[str, Any]],
                   cwd: Optional[Path] = None) -> dict[str, Any]:
    """Replay a session's user turns through ``prefetch``, then ``on_session_end``."""
    p = provider(home, session, cwd=cwd, model=model)
    for m in messages:
        if m.get("role") == "user":
            p.prefetch(str(m.get("content") or "")[:2000], session_id=session)
    p.on_session_end(messages)
    data = p.store.read()
    return {"scopes": len(data.get("scopes", {})), "facts": len(data.get("facts", {})),
            "notes": len(data.get("notes", {}))}


def answer(model: Model, home: Path, question: str, *, scoped: bool, session: str, cwd: Optional[Path] = None,
           preface: str = "", max_tokens: int = 300) -> dict[str, Any]:
    """One first turn of a new session: the memory the model sees, and its answer."""
    from agent.memory_context import build_memory_context_block

    system = builtin_text(home)
    recall = ""
    if scoped:
        p = provider(home, session, cwd=cwd)
        system = "\n\n".join(x for x in (system, p.system_prompt_block()) if x)
        raw = p.prefetch(question, session_id=session)
        recall = build_memory_context_block(raw) if raw else ""
    user = (recall + "\n\n" if recall else "") + preface + question
    reply = model.text(f"{BASE_SYSTEM}\n\n{system}".strip(), user, purpose="answer", max_tokens=max_tokens)
    return {"answer": reply, "memory_tokens": (len(system) + len(recall) + 3) // 4, "recall": bool(recall)}


JUDGE_SYSTEM = ("You grade answers against a reference. Reply with exactly 'yes' if the response contains the "
                "reference answer or is equivalent to it (same facts; extra correct detail is fine), otherwise "
                "'no'. For a question the reference marks unanswerable, 'yes' only if the response says the "
                "information is not available.")


def judge(model: Model, question: str, reference: str, response: str) -> bool:
    verdict = model.text(JUDGE_SYSTEM, f"Question: {question}\nReference answer: {reference}\nResponse: {response}\n"
                         "Is the response correct?", purpose="judge", max_tokens=5)
    return verdict.strip().lower().startswith("yes")
