"""The host clock is a default, not the truth about "today" in the environment the agent works in.

Upstream's volatile prompt part starts with ``Conversation started: <host date> (<zone>)`` (``agent.system_prompt
._timestamp_line``) and the plugin adds a per-turn ``Now: ...`` line (time_common.py). A task that runs inside an
environment with its own clock (a sandbox whose ``datetime.now()`` is frozen, an API that reports the current date, a
data set whose newest records are from another year) then gets two "todays", and the prompt's one wins: dates
computed from the host year ("due in 3 days", "this month's invoices") miss the environment's records.

Two seams, each guarded (an upstream that moved a name keeps its line; the product is otherwise unchanged):

- :func:`scope_timestamp`: the date line gets one general rule after it, :data:`RULE` (the host clock is a default; an
  environment that shows its own current date wins). With ``VIXI_HOST_DATE=omit`` in the process env (headless runs
  inside an environment that has its own clock, e.g. the benchmark harness, which sets it for every task) the date
  lines are left out entirely; the trailer (session id, model, provider, platform) stays.
- :func:`host_date_omitted` is read by time_common (no ``Now:`` line, no time in the Now section) under the same env.
"""
from __future__ import annotations

import functools
import logging
import os
from collections.abc import Callable
from typing import Any

log = logging.getLogger("hermes_cloud.env_clock")

ENV = "VIXI_HOST_DATE"
RULE = ("This is the host clock. When the environment you are working in shows its own current date (a clock API, "
        "datetime.now() in a sandbox, the latest dated records), use that date.")
_DATE_PREFIXES = ("Conversation started:", "Today's date (as of the last context rebuild):", "Timezone:")


def host_date_omitted() -> bool:
    return os.environ.get(ENV, "").strip().lower() in ("omit", "off", "0", "none")


def rule_enabled() -> bool:
    """The rule is opt-in (``VIXI_HOST_DATE=rule``): it adds a sentence to the prompt, and without a measured gain real
    users' chats keep upstream's line unchanged (lead decision 2026-11-21)."""
    return os.environ.get(ENV, "").strip().lower() in ("rule", "hint", "on", "1")


def shape(line: str, omit: bool | None = None) -> str:
    """``_timestamp_line``'s text with :data:`RULE` after the date lines (when ``rule_enabled()`` or ``omit=False`` is
    passed explicitly), or without the date lines when omitted. Unchanged by default."""
    if not isinstance(line, str) or not line:
        return line
    if omit is None:
        omit = host_date_omitted()
        if not omit and not rule_enabled():
            return line
    rows = line.split("\n")
    n = 0
    while n < len(rows) and rows[n].startswith(_DATE_PREFIXES):
        n += 1
    if n == 0:   # not the shape we know: leave it
        return line
    if omit:
        return "\n".join(rows[n:])
    if RULE in line:
        return line
    return "\n".join([*rows[:n], RULE, *rows[n:]])


def _wrap(orig: Callable[..., str]) -> Callable[..., str]:
    @functools.wraps(orig)
    def timestamp_line(agent: Any, *args: Any, **kwargs: Any) -> str:
        out = orig(agent, *args, **kwargs)
        try:
            return shape(out)
        except Exception:  # noqa: BLE001 - upstream's line stays
            return out
    timestamp_line._vixi_env_clock = True  # type: ignore[attr-defined]
    return timestamp_line


def scope_timestamp(done: list[str]) -> None:
    try:
        from agent import system_prompt as sp
    except Exception:  # noqa: BLE001 - outside the agent process
        return
    orig = getattr(sp, "_timestamp_line", None)
    if not callable(orig):
        log.warning("env clock: agent.system_prompt._timestamp_line not found; host date line unchanged")
        return
    if not getattr(orig, "_vixi_env_clock", False):
        sp._timestamp_line = _wrap(orig)
    done.append("agent.system_prompt._timestamp_line")


def apply() -> list[str]:
    done: list[str] = []
    try:
        scope_timestamp(done)
    except Exception:  # noqa: BLE001
        log.warning("env clock: not applied", exc_info=True)
    if done:
        log.info("env clock applied (%s=%s): %s", ENV, os.environ.get(ENV, ""), ", ".join(done))
    return done
