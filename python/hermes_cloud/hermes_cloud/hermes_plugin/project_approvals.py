"""Per-project "Allow for project" rules for coding-agent approval asks (coder_feed.drive).

When the person picks "Allow for project" on an approval card, :func:`remember` stores a pattern in control (``project_approvals``,
shown and revocable in project home). Later asks that match a stored rule are answered by :func:`matches` without a card and
appear in the member transcript as "Allowed by project rule". Stdlib only; pure functions are unit tested.

Safety (VIXI-RULES section 9): delete, force-push, money, network-exfil and privilege classes are NEVER stored and NEVER auto-approved,
even if a rule row exists (a hand-made one, or an older pattern): :func:`never_class` is checked on both sides. The purchase guard and
``packages/protocol/risk.json`` stay authoritative for the gateway's own tools; this module only widens coder-delegation asks.
Only command and file_change asks can be remembered (permission, question, web and mcp asks always ask).
"""
from __future__ import annotations

import fnmatch
import logging
import re
from typing import Any

log = logging.getLogger(__name__)

KINDS = ("command", "edit", "read", "search")
# destructive / money / exfil / privilege: mirror of services/control NEVER (keep in sync; a pytest pins examples)
NEVER = re.compile(
    r"\brm\b|\brmdir\b|\bunlink\b|\bshred\b|\bdd\b|\bmkfs|\btruncate\b|\bdelete\b|\bdrop\b|--force|\s-f\b|\+refs|\bpush\b|"
    r"\breset\s+--hard|\bclean\s+-[a-z]*f|\bcurl\b|\bwget\b|\bscp\b|\brsync\b|\bnc\b|\bncat\b|\bssh\b|\bsftp\b|\bftp\b|\bsudo\b|"
    r"\bchmod\b|\bchown\b|\bpay|\bpurchase|\bcheckout\b|\bstripe\b|\bcharge\b|\border\b|\bbuy\b|\btransfer\b|\bwire\b|\bpublish\b|\bdeploy\b",
    re.I)
SHELL_META = re.compile(r"[;&|`$<>\n\r(){}]")


def never_class(text: str) -> bool:
    return bool(NEVER.search(text or ""))


def _str(v: Any, n: int = 600) -> str:
    return v.strip()[:n] if isinstance(v, str) else ""


def _path(ev: dict[str, Any]) -> str:
    return _str(ev.get("path"), 500) or _str(ev.get("detail"), 500)


def classify(ev: dict[str, Any]) -> dict[str, str] | None:
    """The rule an approval ask would become, or None when it can never be remembered (always asks).
    Event kinds (ADAPTER-EVENTS.md): command -> a command prefix; file_change -> an edit scoped to the file's folder;
    permission, question and anything else always ask."""
    kind = {"command": "command", "file_change": "edit"}.get(_str(ev.get("kind"), 20))
    if kind is None:
        return None
    detail = _str(ev.get("detail"), 300) or _str(ev.get("title"), 300)
    if not detail or never_class(detail) or never_class(_str(ev.get("title"), 300)):
        return None
    if kind == "command":
        return None if SHELL_META.search(detail) else {"kind": kind, "pattern": detail}
    path = _path(ev)
    if ".." in path or not path.startswith("/") and "/" not in path:
        return {"kind": kind, "pattern": "*"} if ".." not in path else None
    return {"kind": kind, "pattern": "*", "pathScope": path.rsplit("/", 1)[0] + "/"}


def matches(rules: list[dict[str, Any]], agent: str, ev: dict[str, Any]) -> dict[str, Any] | None:
    """The stored rule that covers this ask, or None. Never matches a never-class ask, whatever the rules say."""
    c = classify(ev)
    if c is None:
        return None
    for r in rules or []:
        if not isinstance(r, dict) or r.get("agent") != agent or r.get("kind") != c["kind"]:
            continue
        pat = _str(r.get("pattern"), 300)
        if not pat or never_class(pat):
            continue
        if c["kind"] == "command":
            cmd = c["pattern"]
            if cmd != pat and not cmd.startswith(pat + " "):
                continue
        else:
            scope = _str(r.get("pathScope"), 500)
            path = _path(ev)
            if scope and not (path.startswith(scope) and ".." not in path):
                continue
            if pat != "*" and not fnmatch.fnmatchcase(path, pat):
                continue
        return r
    return None


def rules_of(payload: Any) -> list[dict[str, Any]]:
    a = payload.get("approvals") if isinstance(payload, dict) else None
    return [r for r in a if isinstance(r, dict)] if isinstance(a, list) else []


def load(tc: Any, session_id: str) -> tuple[str | None, list[dict[str, Any]]]:
    """(project id, rules) for the root chat; (None, []) when the chat has no project or control is unreachable."""
    try:
        status, payload = tc.call("GET", "/projects/context", session_id=session_id)
    except Exception:  # noqa: BLE001 - no project rules: every ask goes to the person
        return None, []
    if not (200 <= status < 300) or not isinstance(payload, dict):
        return None, []
    proj = payload.get("project")
    return (proj.get("id") if isinstance(proj, dict) else None), rules_of(payload)


def remember(tc: Any, project_id: str, agent: str, ev: dict[str, Any], answer: dict[str, Any] | None = None) -> bool:
    """Stores the rule; control needs ``answer``, the person's card answer as the edge signed it (a timer or Auto allow has
    none, and then nothing is stored)."""
    c = classify(ev)
    if c is None or not project_id or not answer:
        return False
    try:
        status, _ = tc.call("POST", f"/projects/{project_id}/approvals", {"agent": agent, **c, "answer": answer})
        return 200 <= status < 300
    except Exception:  # noqa: BLE001 - the node still gets allow_session for this run
        log.warning("project approval not stored", exc_info=True)
        return False
