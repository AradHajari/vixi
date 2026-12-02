"""Per-project coding-agent allow-list (docs/proposals/FACTORY-API.md "Agent usage rule"). Stdlib only.

The one rule, enforced in code on every delegation path (the ``code_delegate`` tool, the gateway's ``/nodes/coder`` action
and a ``node_run`` that starts a coding agent's CLI): if the chat's project has ``agentPolicy.allow`` and it omits the agent,
the agent is never called. ``allow = null`` means every detected agent is allowed, ``[]`` means none. No project, no policy.
When the policy cannot be read (control unreachable) the answer is NO: a switch-off must hold when we cannot see it.
"""
from __future__ import annotations

import re
from typing import Any

# policy ids (control's AgentId) <-> the node adapters' ids (ADAPTER-EVENTS.md)
_ALIASES = {"claude_code": "claude-code", "claudecode": "claude-code", "claude": "claude-code", "claude-code": "claude-code",
            "codex": "codex", "opencode": "opencode", "cursor": "cursor", "cursor-agent": "cursor", "cursor_agent": "cursor",
            "antigravity": "antigravity", "agy": "antigravity", "gemini": "gemini", "gemini-cli": "gemini",
            "gemini_cli": "gemini", "hermes": "hermes"}
# CLI binaries that start an external coding agent (a node_run command beginning with one of them is a delegation)
_CLI = re.compile(r"(?:^|[;&|(]\s*|&&\s*|\|\|\s*|\bsudo\s+|\benv\s+(?:\w+=\S+\s+)*|\b\w+=\S+\s+)"
                  r"(?:\S*/)?(claude|codex|opencode|cursor-agent|agy|gemini)(?=\s|$)")
CLI_PROBE = re.compile(r"(?:--version|--help|\s-v\b|\s-h\b|\b(?:login|logout|auth|status|doctor)\b)")
CLI_AGENT = {"claude": "claude-code", "codex": "codex", "opencode": "opencode", "cursor-agent": "cursor", "agy": "antigravity", "gemini": "gemini"}


def policy_id(agent: Any) -> str:
    a = str(agent or "").strip().lower()
    if a.startswith("acp:") or a == "acp":
        return "acp"
    return _ALIASES.get(a, a)


def cli_agent(command: Any) -> str | None:
    """The coding agent a shell command would start, else None (``claude -p ...``, ``cd x && codex exec ...``)."""
    m = _CLI.search(str(command or ""))
    return CLI_AGENT[m.group(1)] if m else None


def shell_steer(pid: str) -> str:
    who = NAME.get(pid, pid)
    return (f"Do not run {who} through the shell: it has no login there and fails. Call the code_delegate tool instead "
            f"(agent={pid}, task=<the full brief>, why=<one line>); it runs {who} on the user's own subscription in a scratch folder, "
            f"shows a delegation card with the diff, and if {who} is not connected it tells you what to say: Connect {who} in "
            "Connections > AI subscriptions.")


NAME = {"claude-code": "Claude Code", "codex": "Codex", "opencode": "OpenCode", "cursor": "Cursor", "antigravity": "Antigravity",
        "gemini": "Gemini CLI"}


def not_ready_reason(pid: str, ready: dict[str, Any]) -> str:
    """The next step when an agent is not connected: pair a computer, or connect that agent, both in Connections."""
    who = NAME.get(pid, pid)
    if not ready.get("computer"):
        return (f"{who} was not called: no computer is paired yet, and {who} runs on the user's own computer with their own subscription. "
                "Tell the user: pair a computer, then connect " + who + " under Connections > AI subscriptions. Do the work yourself meanwhile.")
    return (f"{who} was not called: it is not connected (not installed or not signed in on the user's computer). "
            f"Tell the user: Connect {who} in Connections > AI subscriptions. Do the work yourself meanwhile.")


def decide(policy: dict[str, Any] | None, agent: Any, *, need_ready: bool = False) -> tuple[bool, str]:
    """(allowed, plain reason). ``policy`` is the project's ``agentPolicy`` or None (no project), plus the account-wide parts
    control adds for every chat: ``disabled`` (switched off in Settings) and ``ready`` ({ready: [...], computer: bool}, the agents the
    paired computer reports installed and signed in). ``need_ready`` (a real delegation, not a shell command) also requires the
    agent to be in ``ready`` when control reported it; the project allow-list then only narrows."""
    pid = policy_id(agent)
    if pid == "hermes" or not isinstance(policy, dict):
        return True, ""
    off = {policy_id(a) for a in (policy.get("disabled") or []) if isinstance(a, str)}
    if pid in off:   # account-wide switch (Settings > Coding agents) beats any project allow-list
        return False, (f"{pid} is switched off in the user's account settings. It was not called. "
                       "Do the work yourself or with another agent, or tell the user they can turn it on in Settings > Coding agents.")
    ready = policy.get("ready")
    if need_ready and isinstance(ready, dict) and pid not in {policy_id(a) for a in (ready.get("ready") or []) if isinstance(a, str)}:
        return False, not_ready_reason(pid, ready)
    allow = policy.get("allow")
    if allow is None:
        return True, ""
    allowed = {policy_id(a) for a in allow if isinstance(a, str)}
    if pid in allowed:
        return True, ""
    names = ", ".join(sorted(allowed)) or "none"
    return False, (f"{pid} is switched off for this project (allowed here: {names}). It was not called. "
                   "Do the work yourself or with an allowed agent, or tell the user they can turn it on in the project's agent settings.")


def policy_from_context(status: int, payload: Any) -> tuple[dict[str, Any] | None, str | None]:
    """(policy, error). 404 = this control has no projects: no policy. Other failures: error (callers refuse)."""
    if status == 404:
        return None, None
    if not (200 <= status < 300) or not isinstance(payload, dict):
        return None, f"project settings could not be read (HTTP {status})"
    off = [a for a in (payload.get("disabledAgents") or []) if isinstance(a, str)]
    cr = payload.get("codingReady")
    ready = {"ready": [a for a in (cr.get("ready") or []) if isinstance(a, str)], "computer": bool(cr.get("computer"))} if isinstance(cr, dict) else None
    proj = payload.get("project")
    if not isinstance(proj, dict):   # no project: the account-level policy (switched off / not connected) is all there is
        return ({"allow": None, "disabled": off, **({"ready": ready} if ready else {})} if off or ready else None), None
    pol = proj.get("agentPolicy")
    pol = dict(pol) if isinstance(pol, dict) else {"allow": None}
    pol["_project"] = True   # a project chat: its own folder; without it the chat works in a scratch folder
    if off:
        pol["disabled"] = off
    if ready:
        pol["ready"] = ready
    return pol, None
