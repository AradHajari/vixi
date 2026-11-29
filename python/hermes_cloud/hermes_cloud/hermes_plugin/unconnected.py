"""An unattended run that hits a service nobody connected gets the next route in the result, not a dead end.

In an app chat a not-connected service shows the user a Connect button (connected.py); a headless run (a benchmark or batch
harness, ``VIXI_HEADLESS_APPROVALS=auto``) has nobody to press it, and a model that guessed the wrong provider ("the CRM" ->
HubSpot, "the HR system" -> BambooHR) used to stop with "please connect X" although the request was about the provider
that IS connected (AutomationBench dev, 2026-11-21: 14 of 72 attempts ended this way). Like ``web_fallback`` this adds
one ``next_step`` line to the failed result. Headless only; an app chat keeps its Connect card. Stdlib only.
"""
from __future__ import annotations

import json
import os
import re
from typing import Any

HEADLESS_ENV = "VIXI_HEADLESS_APPROVALS"   # same switch as prompt.HEADLESS_ENV (kept literal: no import cycle with the prompt)
_MAX_PER_SESSION = 6                       # the line is for the first few misses, not noise on every later one

_NOT_CONNECTED = re.compile(
    r"(?i)(no\s+[\w .-]{1,40}?\s+account\s+is\s+connected|no\s+credentials\s+configured|\bnot[_ ]connected\b"
    r"|account\s+not\s+connected)")

NEXT_STEP = ("That service is not connected in this run and nobody can connect it now, so do not retry it or ask for it. "
             "It does not mean the task is impossible: the request usually means another service of the same kind that "
             "IS connected (another CRM, HR or recruiting tool, calendar, e-mail, chat, drive or spreadsheet, ticketing "
             "or social tool). Look for that alternative (search for a different provider of the same kind, or the app "
             "the request or an earlier result names) and carry on. Report a blocker only when no connected route is left.")

_seen: dict[str, int] = {}


def _headless() -> bool:
    return os.environ.get(HEADLESS_ENV, "").strip().lower() == "auto"


def transform_tool_result(tool_name: str = "", result: Any = None, session_id: str | None = None, **_: Any) -> str | None:
    if not isinstance(result, str) or not _headless() or len(result) > 20000 or "next_step" in result:
        return None
    if not _NOT_CONNECTED.search(result):
        return None
    key = str(session_id or "")
    n = _seen.get(key, 0)
    if n >= _MAX_PER_SESSION:
        return None
    _seen[key] = n + 1
    while len(_seen) > 2000:
        _seen.pop(next(iter(_seen)))
    try:
        data = json.loads(result)
    except ValueError:
        data = None
    if isinstance(data, dict):
        data["next_step"] = NEXT_STEP
        return json.dumps(data, ensure_ascii=False)
    return result + "\n\n" + NEXT_STEP


# --- a policy / protocol the request names is a document in the user's apps, not an API endpoint --------------------------
# AutomationBench dev (2026-11-21): the agent searched the endpoint index for "competitive intel response protocol" and
# similar 5-6 times, got random endpoints, and never listed the inbox / chat / drive where the protocol is written down.
POLICY_WORDS = re.compile(r"(?i)\b(protocol|policy|policies|playbook|sop|procedure|guideline|guidelines|runbook)\b")
POLICY_STEP = ("This endpoint search finds API endpoints, never documents: a policy, protocol, playbook or SOP the request "
               "mentions is written down in the user's own apps (an e-mail, a chat message, a drive or wiki page, a "
               "spreadsheet tab). Do not search the endpoint index for its name again. List or search those apps with the "
               "endpoints for messages, e-mail, chat, files and notes, read it, and follow it.")
_policy_seen: dict[str, int] = {}


def policy_search_hint(tool_name: str = "", args: Any = None, result: Any = None, session_id: str | None = None, **_: Any) -> str | None:
    if not _headless() or not isinstance(result, str) or len(result) > 20000 or "next_step" in result:
        return None
    if not str(tool_name).endswith("api_search") or not isinstance(args, dict):
        return None
    if not POLICY_WORDS.search(str(args.get("query") or "")):
        return None
    key = str(session_id or "")
    n = _policy_seen.get(key, 0)
    if n >= 2:
        return None
    _policy_seen[key] = n + 1
    while len(_policy_seen) > 2000:
        _policy_seen.pop(next(iter(_policy_seen)))
    try:
        data = json.loads(result)
    except ValueError:
        data = None
    if isinstance(data, dict):
        data["next_step"] = POLICY_STEP
        return json.dumps(data, ensure_ascii=False)
    return result + "\n\n" + POLICY_STEP
