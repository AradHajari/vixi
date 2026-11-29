"""The assistant knows the user's plan, its daily AI allowance and the rules (docs/BILLING.md "Plan usage limits", QA-014).

Owner policy: one allowance per plan covers the whole chat, research teams included (no separate team budget: helpers
use as much of it as the task needs). At the limit the whole chat stops (hermes_cloud.usage_guard does that) and the
person is told why. Here, in the gateway:

- ``hermes-cloud.plan-usage`` system prompt section (frozen per session): the plan, the allowance, the rules and how much
  was used when the chat started;
- a turn note (in the plugin's one ``pre_llm_call``) once the allowance is at least 75 % used, so the assistant can say
  so before work stops;
- :func:`limit_reached`: delegate_task refuses to start helpers when nothing is left (delegation_ext.prepare).

The numbers come from the sidecar (socket ``GET /usage``, its cached copy of control's ``PlanUsage``). Everything fails
soft to nothing: no section, no note, no refusal. Stdlib only.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Callable

from . import client

SECTION_ID = "hermes-cloud.plan-usage"
MAX_CHARS = 1500   # upstream drops, whole, any section past its 8000-char total: stay small
WARN_FRACTION = 0.75
CACHE_S = 10.0

_LOCK = threading.Lock()
_CACHE: list[Any] = [float("-inf"), None]


def fetch(timeout: float = 2.0) -> dict[str, Any] | None:
    """The sidecar's PlanUsage, cached for a few seconds in this process; None when unavailable."""
    now = time.monotonic()
    with _LOCK:
        if now - _CACHE[0] < CACHE_S:
            return _CACHE[1]
    try:
        status, payload = client.call("GET", "/usage", timeout=timeout)
        usage = payload.get("usage") if status == 200 and isinstance(payload, dict) else None
        usage = usage if isinstance(usage, dict) and isinstance(usage.get("reached"), bool) else None
    except Exception:  # noqa: BLE001 - no sidecar: nothing to say
        usage = None
    with _LOCK:
        _CACHE[:] = [now, usage]
    return usage


def reset() -> None:
    with _LOCK:
        _CACHE[:] = [float("-inf"), None]
        _WARNED_BUCKET.clear()


def _pct(u: dict[str, Any]) -> int | None:
    f = u.get("fraction")
    return int(round(float(f) * 100)) if isinstance(f, (int, float)) and not isinstance(f, bool) else None


def render(u: dict[str, Any] | None) -> str:
    if not u or not isinstance(u.get("policy"), str):
        return ""
    lines = ["Plan and usage limits (explain plainly if asked):", str(u["policy"])]
    pct = _pct(u)
    if pct is not None:
        lines.append(f"Used when this chat started: {pct}% of the current allowance.")
    if u.get("scope") != "organization":
        lines.append("Use helpers as needed (no per-team budget); never promise beyond the plan or claim you can lift it.")
    from . import swarm_choice   # lazy: swarm_choice imports this module
    if swarm_choice.plan_of(u):
        cap = swarm_choice.CAPS[str(u["plan"])]
        # The person decides the cost on the card (swarm_choice.py); the cap reaches the lead in the delegate_task
        # result. Cost words here ("many helpers burn many tokens", "at most N helpers") made Haiku read six docs pages in
        # the main chat instead of starting any helper: 0/5 on Free vs 3/4 on Pro (realmodel_local long, 2026-11-19).
        lines.append(f"Multi-agent work on this plan: the first time a turn starts helpers, the person chooses on a card "
                     f"between Smart team (up to {cap} helpers) and Full team (craft/team-size explains both). Plan helpers "
                     "as the task needs, as on any plan; the delegate_task result then tells you any limit. Never try to "
                     "get around their choice.")
    text = "\n".join(lines)
    return text if len(text) <= MAX_CHARS else text[: MAX_CHARS - 1] + "…"


def section(get: Callable[[], dict[str, Any] | None] | None = None) -> Callable[[Any], str]:
    def content(session_info: Any = None) -> str:
        try:
            return render((get or fetch)())
        except Exception:  # noqa: BLE001
            return ""
    return content


def note(u: dict[str, Any] | None) -> str | None:
    """The turn note at or above the warning line; None below it."""
    if not u or u.get("scope") == "organization":
        return None
    pct = _pct(u)
    if pct is None or pct < WARN_FRACTION * 100:
        return None
    resets = u.get("resetsAt")
    when = f" It resets at {resets} (UTC)." if isinstance(resets, str) and resets else ""
    if u.get("reached"):
        return (f"[Plan usage] {u.get('planName') or 'Current'} daily AI allowance used up: work stops now.{when} "
                "Explain plainly; upgrading raises the limit.")
    return (f"[Plan usage] {pct}% of today's AI allowance on the {u.get('planName') or 'current'} plan is used.{when} "
            "Warn if a big multi-helper task may hit the limit.")


_WARNED_BUCKET: dict[str, tuple[bool, int]] = {}


def pre_llm_call(session_id: Any = None, conversation_history: Any = None, **_: Any) -> dict[str, Any] | None:
    try:
        u = fetch(timeout=1.0)
        text = note(u)
    except Exception:  # noqa: BLE001
        return None
    if not text or not u:
        return None
    # Dedupe identical warning bucket within the same session (re-inject when reached flips, bucket jumps >=10%, or history compacted)
    sid = str(session_id or "")
    if sid and isinstance(conversation_history, list) and conversation_history:
        pct = _pct(u) or 0
        bucket = (bool(u.get("reached")), pct // 10)
        if _WARNED_BUCKET.get(sid) == bucket:
            # Confirm the prior note is still in context before suppressing
            if any("[Plan usage]" in str(m.get("content") or "") for m in conversation_history if isinstance(m, dict)):
                return None
        _WARNED_BUCKET[sid] = bucket
        if len(_WARNED_BUCKET) > 2000:
            _WARNED_BUCKET.clear()
            _WARNED_BUCKET[sid] = bucket
    return {"context": text}


def limit_reached() -> str | None:
    """The person's stop message when the allowance is used up, else None."""
    try:
        u = fetch(timeout=1.5)
    except Exception:  # noqa: BLE001
        return None
    if u and u.get("reached"):
        return str(u.get("message") or "Today's AI allowance on this plan is used up, so no helpers can start. "
                   "It resets at 00:00 UTC; upgrading gives a bigger daily allowance.")
    return None
