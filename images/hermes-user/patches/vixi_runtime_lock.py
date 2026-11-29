"""The served runtime of a locked API turn on the session-runner path (image patch p20; copied to ``gateway/vixi_runtime_lock.py``).

A chat with a confirmed model lock (the Vixi model picker: ``POST /api/sessions/{id}/model`` with
``{model, provider: "custom:hermes-cloud", require_model_lock: true}``, sidecar ``model_choice.py``) settles every turn
through ``_turn_runtime_metadata``, which compares the lock with the agent that ran. It compares the provider against the
id the request RESOLVED to (``agent._hermes_api_runtime["provider"]``), because a named custom provider
(``custom:hermes-cloud``) runs as ``agent.provider == "custom"``. Main's ``_create_agent`` records that resolved runtime;
the session-runner path (``gateway/run_turn_runner.py``, every ``/chat/stream`` turn) builds its agent elsewhere and never
does, so the check fell back to the literal lock string and failed every locked turn with "confirmed model lock runtime
mismatch: expected provider=custom:hermes-cloud ...; actual provider=custom" (QA-OTHER-1).

``record`` runs right after ``prepare_api_runtime`` resolved the lock into ``runtime_kwargs`` (the same
``_select_agent_runtime`` main uses) and keeps the result on the turn's own API execution dict; ``adopt`` hands it to the
agent just before the settle check, exactly as main's ``_create_agent`` does. A real mismatch (a fallback provider, a
different model) still fails the turn.

Upstream PR: "gateway: the session-runner path records the resolved runtime for confirmed model locks".
"""
from __future__ import annotations

from typing import Any

KEY = "vixi_served_runtime"


def record(current: dict[str, Any] | None, model: Any, runtime_kwargs: dict[str, Any]) -> None:
    """Keep what ``prepare_api_runtime`` resolved for this turn (provider id after the catalog, model)."""
    if not isinstance(current, dict):
        return
    current[KEY] = {"provider": str(runtime_kwargs.get("provider") or ""), "model": str(model or ""),
                    "route_source": "session_model_lock" if (current.get("settings") or {}).get("confirmed_runtime_lock")
                    else "raw_request"}


def adopt(agent: Any, current: dict[str, Any] | None) -> None:
    """Give the agent this turn's resolved runtime (what main's ``_create_agent`` sets) before the lock is settled.
    Set every turn: the runner caches agents across turns, so a stale value must never survive."""
    served = current.get(KEY) if isinstance(current, dict) else None
    if isinstance(served, dict):
        agent._hermes_api_runtime = dict(served)
