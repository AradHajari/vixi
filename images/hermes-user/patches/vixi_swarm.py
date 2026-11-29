"""Swarm seams inside upstream delegate_task (docs/SWARM.md §4, lane A2; patch p08_swarm_delegation.py).

Installed at tools/vixi_swarm.py. This module only dispatches: the work lives in the hermes-cloud plugin
(``hermes_plugin/delegation_ext.py``), which calls :func:`install` with itself at plugin load. Until then (or when
the plugin is missing, or any hook raises) every function returns the value that keeps upstream's behaviour exactly
as it was: delegation never depends on the swarm layer.

Seams (all in upstream's own modules, see p08):
- ``prepare(parent_agent, task_list, run_title=, output_schema=)`` after task validation: per-task ``node`` /
  ``board_item`` / ``budget_usd`` / ``timeout_s`` normalised, default output schema, run budget/pause check. Returns
  an error string to refuse the spawn, else None.
- ``child_built(parent_agent, child, task)`` on the main thread, per child: member identity on the progress relay
  (``member_id``, ``node``, ``board_item``), device binding.
- ``child_started(child, parent_agent, goal) -> goal`` in the child's worker thread before it runs: lineage + member row,
  ``swarm_run_id`` on the relay, the child's own approval key (its asks go to the ROOT chat), the wall-clock timeout,
  and the context pack prepended to the goal message.
- ``child_finished(child, entry)`` once the result entry exists: big results offloaded to a file, member row finished,
  spend added (80 % notice, 100 % wrap-up then interrupt).
- ``child_ended(child)`` in the finally path: a child that never produced an entry is recorded failed; approval key
  and context restored.
- ``approval_callback()`` for ``delegate_tool_config._get_subagent_approval_callback``: asks the root chat instead of
  upstream's silent auto-deny (None = upstream's callback).
"""
from __future__ import annotations

import logging
from typing import Any, Optional

log = logging.getLogger("tools.vixi_swarm")
_IMPL: Any = None

_NODE_DESC = "Target computer/browser name or id (from nodes_list) for node_*/computer_use/user_browser_*."
TASK_FIELDS: dict[str, dict[str, Any]] = {
    "title": {"type": "string", "description": "Short helper name (2-6 words), shown in UI."},
    "node": {"type": "string", "description": _NODE_DESC},
    "board_item": {"type": "string", "description": "Board item id (b<n>) owned by this child."},
    "budget_usd": {"type": "number", "description": "Child USD cap, only if user asked."},
    "timeout_s": {"type": "integer", "description": "Wall-clock limit in s (up to 4h; bg 24h)."},
    "resume_of": {"type": "string", "description": "Member id of a cut-off helper to continue ([VIXI RESUME])."},
}
TOP_FIELDS: dict[str, dict[str, Any]] = {
    "run_title": {"type": "string", "description": "Short title for the run card."},
    "budget_usd": {"type": "number", "description": "Run USD cap, only if user asked (default: plan allowance)."},
}
DESCRIPTION_ADDENDUM = (
    "\n- Scope: only >8 long independent items (docs, files, devices), at most 3 children (several items each) in one call; "
    "whole-codebase review uses 3-5 by area. Never for prices, deals, products, reviews, news, places or a few pages.\n"
    "- Devices: set `node` (from nodes_list) per task (1/device; `runs_helpers: true` runs locally there).\n"
    "- Coordination: shared board/mail (board_read/post, claim, handoff, send_to, wait_for_message); pass `board_item`. "
    "Do not settle between children what they must agree on. Child needing user calls ask_user.\n"
    "- Output: {status, summary, findings, artifacts, next_steps, questions} (or output_schema); big outputs -> file "
    "paths. One call reports when all end (use separate calls or wake_me(on={member_done}) for early results). Set "
    "short `title`; use `action` (no `tasks`) to list/steer/stop."
)
QUESTIONS_OLD = "- Tasks needing user interaction -> subagents cannot ask questions\n"
QUESTIONS_NEW = ("- Tasks that need the user's answer before they can start -> ask the user yourself first (a child that hits "
                 "a question mid-task uses ask_user)\n")


def install(impl: Any) -> None:
    """Called by the hermes-cloud plugin at load (``delegation_ext.install``); ``None`` uninstalls."""
    global _IMPL
    _IMPL = impl


def _call(name: str, default: Any, *a: Any, **kw: Any) -> Any:
    impl = _IMPL
    fn = getattr(impl, name, None) if impl is not None else None
    if fn is None:
        return default
    try:
        return fn(*a, **kw)
    except Exception:  # noqa: BLE001 - the swarm layer never breaks delegation
        log.warning("vixi_swarm.%s failed; delegation continues unchanged", name, exc_info=True)
        return default


def prepare(parent_agent: Any, task_list: list, *, run_title: Optional[str] = None,
            output_schema: Any = None) -> Optional[str]:
    out = _call("prepare", None, parent_agent, task_list, run_title=run_title, output_schema=output_schema)
    return out if isinstance(out, str) and out else None


def child_built(parent_agent: Any, child: Any, task: dict) -> None:
    _call("child_built", None, parent_agent, child, task)


def child_started(child: Any, parent_agent: Any, goal: str) -> str:
    out = _call("child_started", goal, child, parent_agent, goal)
    return out if isinstance(out, str) and out else goal


def child_finished(child: Any, entry: dict) -> None:
    _call("child_finished", None, child, entry)


def child_ended(child: Any) -> None:
    _call("child_ended", None, child)


def approval_callback() -> Any:
    cb = _call("approval_callback", None)
    return cb if callable(cb) else None


def remote_runner(child: Any) -> Any:
    """p27: a ``run_conversation`` replacement when the plugin placed this child on another computer, else None."""
    return _call("remote_runner", None, child)


def is_remote(child: Any) -> bool:
    """p27: this child runs on another computer (its output-schema retry must not run here)."""
    return bool(_call("is_remote", False, child))


# ---- p27: the output-schema retry turn (upstream _validate_child_output_schema). Pure: no plugin needed.
def retry_history(result: Any) -> Optional[list]:
    """The child's transcript for its one schema-retry turn. Upstream ran the retry with no history, so the child saw
    only the validation errors and answered ``blocked: No task was given`` (QA r3 #51)."""
    msgs = result.get("messages") if isinstance(result, dict) else None
    return list(msgs) if isinstance(msgs, list) and msgs else None


def _envelope_status(text: str) -> Optional[str]:
    import json
    t = text.strip()
    if t.startswith("```"):
        t = t.split("\n", 1)[1] if "\n" in t else ""
        t = t.rsplit("```", 1)[0]
    try:
        parsed = json.loads(t)
    except ValueError:
        return None
    return str(parsed.get("status") or "").lower() if isinstance(parsed, dict) else None


def retry_unusable(retry: Any) -> bool:
    """A retry that came back empty, failed or ``blocked``: the first answer stands (it at least did the work)."""
    if not isinstance(retry, dict) or retry.get("failed"):
        return True
    text = str(retry.get("final_response") or "")
    return not text.strip() or _envelope_status(text) == "blocked"


def merge_retry_messages(first: list, retry: list) -> list:
    """With the history passed in, the retry's ``messages`` already start with the first transcript: keep one copy."""
    n = len(first)
    if len(retry) >= n and retry[:n] == first:
        return list(retry)
    return first + retry
