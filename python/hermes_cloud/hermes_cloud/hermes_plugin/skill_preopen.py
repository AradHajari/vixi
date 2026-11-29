"""Pre-opened leaf: the harness opens the capability-tree leaf a request needs, so the model does not spend a call on
skill_find(path=...) first (docs/skills-tree-spec.md, "Pre-opened leaf").

Registered as upstream's ``pre_llm_call`` hook. Upstream appends the hook's context to the turn's user message
(``turn_context.compose_user_api_content``, after the memory-context fence) and replays those bytes unchanged on
later calls, so the cached prefix (tools + system prompt) never changes. On a non-trivial turn the tree is searched
once (~3 ms). When the strict PREOPEN rule passes, the context is one header line plus exactly the text
``skill_find(path=X)`` returns for that leaf (``skills.render_leaf``), so the recipe, approval and credential steps are
in front of the model as if it had opened the leaf itself. The rule:

1. the best leaf clears ``PREOPEN_FLOOR`` and ``PREOPEN_KEY_FLOOR`` (query words in the leaf's own naming fields)
   and leads the runner-up by ``PREOPEN_MARGIN``, or by ``PREOPEN_NEAR_MARGIN`` when the runner-up is a sibling or
   related leaf (both fit; a related runner-up is named in the header); a closer tie opens nothing (the model runs
   skill_find as before; a one-line "both fit" hint was tried and followed in 0 of 3 runs, lane skill-routing);
2. only leaves in branches that are opened before use (``ELIGIBLE``) qualify; self/*, memory and the rest never do,
   and nothing is opened on a turn where the memory writer's gate sees a stated fact (memory placement first);
3. a leaf is opened at most once per session (and not when skill_find already returned it in this chat);
4. the floors are calibrated on images/hermes-user/tests/skill-find-eval.tsv and skill-find-negatives.txt only
   (precision >= 98 %, no negative fires); the bench report sets are only scored.

A later ``skill_find(path=X)`` for a pre-opened leaf answers "already open above" (skills.find), not the body again.
"""
from __future__ import annotations

import logging
import re
import sys
from typing import Any, Callable, Optional

from . import context_state, skills, textsearch

log = logging.getLogger("hermes_cloud.skill_preopen")

PREOPEN_FLOOR = 30.5        # best leaf score (skills.Tree.search); 30.0 -> 30.5 at 87 leaves (idf drift)
PREOPEN_KEY_FLOOR = 2.5     # idf of query words found in the leaf's naming fields (name, path, triggers)
PREOPEN_MARGIN = 1.2        # best / runner-up score; below it nothing is opened (a near tie)...
PREOPEN_NEAR_MARGIN = 1.08  # ...unless the runner-up is a sibling or related leaf: then the best one opens at this lead and
                            # the runner-up is named (skill_find's own near-tie rule, skills._clear). Lane skill-routing
                            # 2026-11-21: "best deal on X" requests sat in deal-finder/find-best near ties and opened
                            # nothing, so the deal-finder leaf reached the model in 10 of 27 runs
MIN_WORDS = 3
MIN_CHARS = 12
DENSE_LEX_FLOOR = 12.0      # R4-C3: below the lexical floors, the dense retriever may confirm the lexical top-1...
DENSE_MARGIN = 0.06         # ...when its own top-1 is the same leaf and leads its runner-up by this cosine margin
ELIGIBLE = ("accounts/", "schedule/", "computer/", "messaging/", "payments/", "shopify/", "browser/", "education/", "shopping/",
            "code/", "world/")  # world/: weather and directions (F5/F6); without it "walk from A to B" opened shopping/maps
HEADER = 'Opened for this request: {path} (the same as skill_find(path="{path}")). Ignore if irrelevant.'
ALSO = ' Also fits: skill_find(path="{path}").'


def _text(msg: Any) -> str:
    if isinstance(msg, str):
        return msg
    if isinstance(msg, list):
        return " ".join(str(p.get("text") or "") for p in msg if isinstance(p, dict) and p.get("type") == "text")
    return ""


def trivial(text: str) -> bool:
    t = (text or "").strip()
    return not t or t.startswith("/") or (len(textsearch.words(t)) < MIN_WORDS and len(t) < MIN_CHARS)


def _floors(tree: skills.Tree, text: str, hits: list) -> bool:
    """The best leaf clears the absolute floors (score and naming-field evidence) and is not an unclear learned tool."""
    best_score, best = hits[0]
    if best_score < PREOPEN_FLOOR:        # raw lexical score: the floors are calibrated on it, usage never lowers them
        return False
    i = tree.leaf_ix[best["path"]]
    q = tree.expand(text)
    if sum(tree.keys.idf[w] * qw for w, qw in q.items() if i in tree.keys.postings.get(w, ())) < PREOPEN_KEY_FLOOR:
        return False
    return not skills.learned_tool_unclear(tree, q, i, best)


def _lead(hits: list) -> float:
    """best / runner-up, measured with the usage priority: a skill used often, lately or with the one in use needs less
    of a lead."""
    if len(hits) < 2 or not hits[1][0]:
        return float("inf")
    use = skills.skill_usage.multipliers() if skills.skill_usage else {}
    return (hits[0][0] * use.get(hits[0][1]["path"], 1.0)) / (hits[1][0] * use.get(hits[1][1]["path"], 1.0))


def _lexical(tree: skills.Tree, text: str, hits: list) -> bool:
    return _floors(tree, text, hits) and _lead(hits) >= PREOPEN_MARGIN


def _related(tree: skills.Tree, a: dict, b: dict) -> bool:
    """One leaf names the other in its ``related`` list."""
    return (b["path"] in {tree.resolve(r) for r in a.get("related") or []}
            or a["path"] in {tree.resolve(r) for r in b.get("related") or []})


def _near(tree: skills.Tree, best: dict, second: dict) -> bool:
    """Both leaves fit: siblings in one branch, or one names the other as related (skills._clear's rule)."""
    return best["path"].rsplit("/", 1)[0] == second["path"].rsplit("/", 1)[0] or _related(tree, best, second)


def _dense_agrees(tree: skills.Tree, text: str, path: str) -> bool:
    """The dense retriever (embed.py, one cached call) ranks the same leaf first with a clear cosine lead."""
    try:
        from . import embed
        d = embed.dense(tree, text)
    except Exception:  # noqa: BLE001 - lexical only
        return False
    return len(d) > 1 and d[0][1] == path and d[0][0] - d[1][0] >= DENSE_MARGIN


def route(tree: skills.Tree, text: str, dense: bool = True) -> tuple[Optional[str], Optional[str]]:
    """(leaf path to pre-open, related runner-up to name next to it), or (None, None): low score, a near tie
    with an unrelated leaf, or a branch that is not opened before use. Lexically clear; or lexically above the floors
    with a lead of PREOPEN_NEAR_MARGIN over a sibling or related leaf (both fit, the runner-up is named); or (R4-C3)
    lexically plausible and the dense retriever's top-1 is the same leaf with a clear margin."""
    hits = tree.search(text, 2)
    # a procedure the user taught Vixi (a learned leaf, any branch) is always eligible: it is theirs, and a chat that
    # ignores it ("Give me a QA haiku" -> the model's own haiku) is the failure the memory suite found
    if not hits or not (hits[0][1]["path"].startswith(ELIGIBLE) or hits[0][1].get("learned")):
        return None, None
    path = hits[0][1]["path"]
    if _floors(tree, text, hits):
        lead = _lead(hits)
        if lead >= PREOPEN_MARGIN:
            return path, None
        second = hits[1][1]
        if (lead >= PREOPEN_NEAR_MARGIN and not hits[0][1].get("learned") and second["path"].startswith(ELIGIBLE)
                and _near(tree, hits[0][1], second)):
            # the runner-up is named only when the leaves say they belong together (deal-finder / find-best), not for
            # a sibling that merely shares the branch's words (cars, real-estate)
            return path, (second["path"] if _related(tree, hits[0][1], second) else None)
    if dense and hits[0][0] >= DENSE_LEX_FLOOR and _dense_agrees(tree, text, path):
        return path, None
    return None, None


def decide(tree: skills.Tree, text: str, dense: bool = True) -> Optional[str]:
    """The leaf path to pre-open, or None (see ``route``)."""
    return route(tree, text, dense)[0]


_FALLBACK_FACT = re.compile(r"(?i)\b(?:i'?m|i am|i have|i live|i work|my (?:wife|husband|partner|son|daughter|mom|mum|"
                            r"dad|sister|brother|friend|boss|name))\b")


def _writer_gate() -> Callable[[str], bool]:
    """The vixi-memory writer's gate (plugins/vixi-memory/writer.py) as upstream loaded it; a small lexical stand-in
    when that plugin is not loaded."""
    for name, mod in list(sys.modules.items()):
        if name.endswith(".writer") and callable(getattr(mod, "gate", None)) and hasattr(mod, "POLICY"):
            return mod.gate
    return lambda s: bool(_FALLBACK_FACT.search(s or ""))


def _opened_in_history(history: Any, path: str) -> bool:
    """The chat already holds this leaf: skill_find returned it (a tool row with '# <path>'), or an earlier
    pre-open put it under a user message (the HEADER line, in the row's ``api_content``: the bytes that turn sent).
    The second check survives a gateway restart (instance sleep/wake), which empties the in-process
    skills._preopened set. ``history`` is the live message list, so a leaf a compaction summarized away or an edit
    removed is not found (and is opened again when the request needs it)."""
    needle = f"# {path}\n"
    marker = HEADER.format(path=path)
    for m in history or ():
        if not isinstance(m, dict):
            continue
        role = m.get("role")
        if role == "tool" and needle in str(m.get("content") or "").replace("\\n", "\n"):
            return True
        if role == "user" and marker in context_state.message_text(m):
            return True
    return False


def reconcile(session_id: str, history: Any) -> None:
    """Forget pre-opened leaves that are no longer in the chat's context (TC-4c): after a compaction or an edit,
    skill_find(path=...) must return the leaf, not "already open above"."""
    if not session_id or history is None:
        return
    gone = [p for p in skills.preopened(session_id) if not _opened_in_history(history, p)]
    if gone:
        skills.forget_preopened(session_id, gone)


def preopen_for(text: str, session_id: str = "", history: Any = None, tree: skills.Tree | None = None,
                gate: Optional[Callable[[str], bool]] = None) -> str:
    if trivial(text):
        return ""
    if (gate or _writer_gate())(text):
        return ""
    t = tree or skills.live().tree()
    path, also = route(t, text)
    if not path or (session_id and path in skills.preopened(session_id)) or _opened_in_history(history, path):
        return ""
    body = skills.render_leaf(t.nodes[path], t)
    if session_id:
        skills.mark_preopened(session_id, path)
    if skills.skill_usage:
        skills.skill_usage.record(path, session_id, "preopen")
    head = HEADER.format(path=path)
    if also and not (session_id and also in skills.preopened(session_id)) and not _opened_in_history(history, also):
        head += ALSO.format(path=also)
    return head + "\n\n" + body


def pre_llm_call(**kwargs: Any) -> dict[str, str] | None:
    try:
        reconcile(str(kwargs.get("session_id") or ""), kwargs.get("conversation_history"))
    except Exception as exc:  # noqa: BLE001
        log.debug("skill pre-open reconcile failed: %s", exc)
    try:
        out = preopen_for(_text(kwargs.get("user_message")), str(kwargs.get("session_id") or ""),
                          kwargs.get("conversation_history"))
    except Exception as exc:  # noqa: BLE001 - never break a turn over a pre-open
        log.debug("skill pre-open failed: %s", exc)
        return None
    return {"context": out} if out else None
