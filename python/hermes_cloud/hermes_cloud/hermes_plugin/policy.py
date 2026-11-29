"""Org policy for Vixi AI for Work, as gateway hooks (CONTRACT §3, §6). No-op for users who are not in an org.

``pre_tool_call`` (registered next to approvals.pre_tool_call; upstream resolves block > approve > proceed):

1. Shadow: an agent at stage draft/shadow never executes a non-read tool. The call is recorded with
   ``POST /work/agents/propose`` and the model gets "Proposed, not executed".
2. ``POST /work/policy/evaluate`` ``{tool, args: <redacted preview>, context: {tainted, taintReasons, runRef, stage,
   mode, classification, recipients}}`` → ``{decision, risk, reason, approvalId?}``:
   * allow → proceed (cached 60 s for read-only tools, keyed by tool + taint);
   * approve → with an ``approvalId`` the call waits for the org approval (``GET /work/policy/approvals/<id>`` →
     ``{status}``), decided in the Vixi AI app / Slack / email by whoever the org's policy names; the user's own
     auto mode cannot skip it (org policy is a ceiling). Without one it becomes upstream's ``approve`` directive,
     unless this chat bypasses approvals, in which case it is refused;
   * deny → refused with the reason; propose → as in 1.
   * control unreachable → read-only tools proceed, everything else is refused (fail closed).
   The user's per-chat/global mode (manual/smart/auto) is sent as ``context.mode``: control takes the stricter of it
   and the org's mode, so users can tighten but never loosen. approvals.py keeps handling the per-user modes.

3. Replaying an accepted proposal: when the owner accepts a proposal with "do it", the teammate gets a task carrying
   the exact tool + args and a one-time execution token. Before a non-read call an agent asks control once per run
   (``POST /work/agents/execution``); if this call is exactly that tool with exactly those args (canonical sha256),
   the token goes with the evaluate (``context.execution``) and shadow mode doesn't re-propose it. Control consumes the
   token and runs the normal pipeline (deny rules, DLP, taint and money approvals still apply).
   Tools whose server side re-checks policy (``send_email`` → mail/send) get the proof they need from ``run.grants``:
   the approval the call waited for, or the consumed execution.

``post_tool_call``: marks the run tainted (org.taint_reasons) and remembers the highest classification seen; the
first taint is reported with ``POST /work/audit/event`` ``{action: "run.tainted", runRef, detail}``. After the
replayed call of an accepted proposal it reports the outcome (``POST /work/agents/task-update``).
Never raises into the gateway.
"""
from __future__ import annotations

import os
import re
import threading
import time
from typing import Any

from . import approvals, client, connected, org, risk

READ_CACHE_TTL = 60.0
_allow_cache: dict[tuple[str, bool], float] = {}
REDACT_KEYS = re.compile(r"pass(word)?|secret|token|api[_-]?key|authorization|cookie|credential|card|cvc|cvv|otp|pin$",
                         re.I)
PROPOSED = "Proposed, not executed"


def _poll_interval() -> float:
    return float(os.environ.get("HERMES_CLOUD_ORG_APPROVAL_POLL", "2"))


def _approval_timeout() -> float:
    return float(os.environ.get("HERMES_CLOUD_ORG_APPROVAL_TIMEOUT", "600"))


def _hook_budget() -> float:
    """The gateway abandons a pre_tool_call callback after ~30 s (and then fails every tool): never wait longer."""
    return float(os.environ.get("HERMES_CLOUD_ORG_APPROVAL_HOOK_BUDGET", "20"))


def preview(v: Any, depth: int = 0, key: str = "") -> Any:
    """Args as sent to control: secrets redacted, strings cut to 300 chars, lists to 20 items, depth 5."""
    if key and REDACT_KEYS.search(key):
        return "[redacted]"
    if isinstance(v, str):
        return v if len(v) <= 300 else v[:300] + "…"
    if isinstance(v, (int, float, bool)) or v is None:
        return v
    if depth >= 5:
        return "…"
    if isinstance(v, dict):
        return {str(k): preview(x, depth + 1, str(k)) for k, x in list(v.items())[:50]}
    if isinstance(v, (list, tuple)):
        out = [preview(x, depth + 1) for x in list(v)[:20]]
        return out + ["…"] if len(v) > 20 else out
    return str(v)[:300]


def _user_mode(session_id: Any) -> str | None:
    st = approvals._state(str(session_id)) if session_id else None
    if not st:
        return None
    return st.get("effective") or st.get("sessionMode") or st.get("mode")


def _bypassed(session_id: Any) -> bool:
    return _user_mode(session_id) == "auto"


def _block(message: str) -> dict[str, Any]:
    return {"action": "block", "message": message}


def _has_secret_keys(v: Any, depth: int = 0) -> bool:
    if depth > 8:
        return True
    if isinstance(v, dict):
        return any(REDACT_KEYS.search(str(k)) or _has_secret_keys(x, depth + 1) for k, x in v.items())
    if isinstance(v, (list, tuple)):
        return any(_has_secret_keys(x, depth + 1) for x in v)
    return False


def _replayable(args: dict[str, Any]) -> dict[str, Any] | None:
    """The exact args to store for a replay on acceptance, or None (secrets, or too big to keep)."""
    if _has_secret_keys(args):
        return None
    try:
        return args if len(org.canonical(args)) <= 60_000 else None
    except (TypeError, ValueError):
        return None


def propose(tool: str, args: Any, *, reason: str, session_id: Any = None, task_id: Any = None) -> dict[str, Any]:
    """Record a shadow proposal; returns the control payload (``{id, ...}``) or an error dict."""
    run = org.RUNS.get(org.run_key(session_id, task_id))
    a = args if isinstance(args, dict) else {}
    exec_args = _replayable(a)
    body = {"action": tool, "args": preview(a), "reason": reason,
            "runRef": org.run_ref(session_id, task_id), "tainted": run.tainted, "exec": exec_args,
            "argsHash": org.args_hash(exec_args) if exec_args is not None else None}
    try:
        status, payload = client.call("POST", "/work/agents/propose", body, timeout=10.0)
    except client.AgentUnavailable as exc:
        return {"ok": False, "error": str(exc)}
    if status not in (200, 201) or not isinstance(payload, dict):
        return {"ok": False, "error": client._err(payload, status)}
    return {"ok": True, **payload}


def _proposed(tool: str, args: Any, session_id: Any, task_id: Any, reason: str) -> dict[str, Any]:
    res = propose(tool, args, reason=reason, session_id=session_id, task_id=task_id)
    if res.get("ok"):
        ref = f" (proposal {res['id']})" if res.get("id") else ""
        return _block(f"{PROPOSED}{ref}: {tool} was recorded for your owner to review. {reason}")
    return _block(f"{PROPOSED}: {tool} could not be recorded ({res.get('error')}). Tell your owner what you would do.")


def _wait_for_approval(approval_id: str, tool: str, reason: str, run: org.Run | None = None,
                       args: Any = None) -> dict[str, Any] | None:
    deadline = time.monotonic() + min(_approval_timeout(), _hook_budget())
    while True:
        try:
            status, payload = client.call("GET", f"/work/policy/approvals/{approval_id}", timeout=10.0)
        except client.AgentUnavailable:
            status, payload = 0, None
        st = payload.get("status") if status == 200 and isinstance(payload, dict) else None
        if st == "approved":
            if run is not None:
                run.grants[org.grant_key(tool, args)] = {"approvalId": approval_id}
            return None
        if st == "denied":
            note = payload.get("note") or payload.get("reason")
            return _block(f"Not approved: {tool} was declined by your organization's approver"
                          + (f" ({note})." if note else ".") + " Do not retry it.")
        if st == "expired":
            return _block(f"The approval for {tool} expired, so it was not run.")
        if time.monotonic() >= deadline:
            if run is not None:
                run.pending[org.grant_key(tool, args)] = approval_id
            return _block(f"Still waiting for approval of {tool} (approval {approval_id}), so it was not run. {reason} "
                          "Tell the user it is waiting in the Vixi AI approvals inbox; once they approve it, try again.")
        time.sleep(_poll_interval())


# --------------------------------------------------------------------------- browser domain policy (E2.7)
NAV_TOOLS = frozenset({"web_extract"})
URL_ARGS = ("url", "urls", "href", "link")
# The cloud browser opens pages from code (upstream v0.23.0 has no browser_navigate): ``browser_exec`` code and a
# ``browser_cdp`` call's params (``Page.navigate {url}``, ``Target.createTarget {url}``, an evaluate's expression) are
# checked for every ``scheme://`` address they spell out. A URL built at run time is not seen.
CODE_URL_RE = re.compile(r"\b[A-Za-z][A-Za-z0-9+.-]*://[^\s'\"`<>)\]}]+")
SAFE_SCHEMES = frozenset({"http", "https"})
SAFE_PAGES = frozenset({"about:blank"})


def _host_matches(host: str, pattern: str) -> bool:
    p = pattern.lower().strip().rstrip(".")
    wildcard = p.startswith("*.")
    p = p[2:] if wildcard else p.lstrip(".")
    return bool(p) and (host == p or host.endswith("." + p))


def browser_domains(ctx: dict[str, Any] | None) -> dict[str, list[str]]:
    """Effective org browser policy from the org context (``browserDomains``; org ∪ teammate, computed by control)."""
    bd = (ctx or {}).get("browserDomains") or {}
    allow = [str(d).lower() for d in bd.get("allow") or [] if d]
    deny = [str(d).lower() for d in bd.get("deny") or [] if d]
    return {"allow": allow, "deny": deny}


def _code_urls(tool: str, args: dict[str, Any]) -> list[str]:
    if tool == "browser_exec":
        return CODE_URL_RE.findall(str(args.get("code") or ""))
    if tool == "browser_cdp" and isinstance(args.get("params"), dict):
        params = args["params"]
        found = [str(params["url"])] if isinstance(params.get("url"), str) else []
        return found + CODE_URL_RE.findall(str(params.get("expression") or params.get("functionDeclaration") or ""))
    return []


def _urls(tool: str, args: dict[str, Any]) -> list[str]:
    out: list[str] = _code_urls(tool, args)
    for k in URL_ARGS:
        v = args.get(k)
        if isinstance(v, str):
            out.append(v)
        elif isinstance(v, (list, tuple)):
            out += [x for x in v if isinstance(x, str)]
    return out


def check_browser_url(url: str, policy: dict[str, list[str]]) -> str | None:
    """None when navigation is allowed, else the reason it is blocked."""
    from urllib.parse import urlsplit
    u = url.strip()
    if u.lower() in SAFE_PAGES:
        return None
    has_scheme = "://" in u or re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:(?!\d)", u) is not None
    try:
        parts = urlsplit(u if has_scheme else "https://" + u)
    except ValueError:
        return "that address could not be read"
    if parts.scheme.lower() not in SAFE_SCHEMES:
        return f"{parts.scheme}: addresses are not allowed"
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        return "that address has no domain"
    if any(_host_matches(host, d) for d in policy["deny"]):
        return f"{host} is on your organization's blocked list"
    if policy["allow"] and not any(_host_matches(host, d) for d in policy["allow"]):
        return f"{host} is not on your organization's allowed list"
    return None


def browser_gate(tool: str, args: Any, ctx: dict[str, Any] | None) -> dict[str, Any] | None:
    """Blocks browser navigation outside the org's domain policy (before policy evaluate)."""
    a = args if isinstance(args, dict) else {}
    if tool not in NAV_TOOLS and not tool.startswith("browser_"):
        return None
    pol = browser_domains(ctx)
    for url in _urls(tool, a):
        reason = check_browser_url(url, pol)
        if reason:
            return _block(f"Blocked by your organization's browser policy: {reason}. Do not try other ways to open it.")
    return None


def _execution(run: org.Run, session_id: Any, task_id: Any) -> dict[str, Any] | None:
    """The run's pending proposal execution (asked once per run), or None."""
    if not run.execution_checked:
        run.execution_checked = True
        try:
            status, payload = client.call("POST", "/work/agents/execution",
                                          {"runRef": org.run_ref(session_id, task_id)}, timeout=5.0)
        except client.AgentUnavailable:
            status, payload = 0, None
        ex = payload.get("execution") if status == 200 and isinstance(payload, dict) else None
        if isinstance(ex, dict) and ex.get("tool") and ex.get("token") and ex.get("proposalId"):
            run.execution = ex
    return None if run.execution_used else run.execution


def _matching_execution(tool: str, a: dict[str, Any], ctx: dict[str, Any], run: org.Run, session_id: Any,
                        task_id: Any) -> dict[str, Any] | None:
    if not org.is_agent(ctx):
        return None
    ex = _execution(run, session_id, task_id)
    if not ex or ex.get("tool") != tool:
        return None
    h = org.args_hash(a)
    return ex if h == ex.get("argsHash") else None


def evaluate(tool: str, args: Any, ctx: dict[str, Any], session_id: Any, task_id: Any) -> dict[str, Any] | None:
    a = args if isinstance(args, dict) else {}
    nav = browser_gate(tool, a, ctx)
    if nav:
        return nav
    run = org.RUNS.get(org.run_key(session_id, task_id))
    profile = risk.classify_tool(tool, a)
    stage = org.stage(ctx)
    ex = None if profile.read_only or profile.shadow_safe else _matching_execution(tool, a, ctx, run, session_id, task_id)
    if not ex and stage and risk.TABLE["stages"].get(stage) == "propose" and not profile.read_only and not profile.shadow_safe:
        # The org context is cached for 60 s: re-read it before proposing, so a teammate the owner just promoted acts
        # (through control's policy) instead of proposing until the cache expires.
        fresh = org.context(fresh=True) or ctx
        if risk.TABLE["stages"].get(org.stage(fresh) or "") == "propose":
            tools = (org.agent_info(fresh) or {}).get("tools")
            if isinstance(tools, list) and "*" not in tools and not any(risk.glob_match(str(g), tool) for g in tools):
                # Same rule control applies: never propose what the teammate couldn't run once accepted.
                return _block(f"{tool} isn't one of the tools this teammate may use, so it wasn't proposed.")
            return _proposed(tool, a, session_id, task_id, "You are in shadow mode: actions are proposed, not executed.")
        stage = org.stage(fresh)
    waiting = run.pending.pop(org.grant_key(tool, a), None)
    if waiting:  # an approval this call already waited for: re-check it instead of asking again
        return _wait_for_approval(waiting, tool, "", run, a)
    key = (tool, run.tainted)
    if profile.read_only and time.monotonic() - _allow_cache.get(key, -1e9) < READ_CACHE_TTL:
        return None
    body = {"tool": tool, "args": preview(a), "context": {
        "tainted": run.tainted, "taintReasons": run.reasons[:10], "runRef": org.run_ref(session_id, task_id),
        "stage": stage, "mode": _user_mode(session_id), "classification": run.classification,
        "recipients": profile.recipients[:50]}}
    if ex:
        body["context"]["execution"] = {"proposalId": ex["proposalId"], "token": ex["token"], "argsHash": ex["argsHash"]}
    try:
        status, payload = client.call("POST", "/work/policy/evaluate", body, timeout=10.0)
    except client.AgentUnavailable:
        status, payload = 0, None
    decision = payload.get("decision") if status == 200 and isinstance(payload, dict) else None
    if decision not in ("allow", "approve", "deny", "propose"):
        if profile.read_only:
            return None
        return _block(f"Couldn't check your organization's policy right now, so {tool} was not run. Try again shortly.")
    reason = str(payload.get("reason") or "")
    if ex:
        # The token was spent on this call whatever the decision (control consumed it).
        run.execution_used = True
        if decision in ("allow", "approve"):
            run.grants[org.grant_key(tool, a)] = {"execution": {"proposalId": ex["proposalId"], "token": ex["token"]}}
    if decision == "allow":
        if profile.read_only:
            _allow_cache[key] = time.monotonic()
        return None
    if decision == "deny":
        return _block(f"Blocked by your organization's policy: {reason or tool + ' is not allowed.'}")
    if decision == "propose":
        return _proposed(tool, a, session_id, task_id, reason or "Proposed for review.")
    approval_id = payload.get("approvalId")
    if isinstance(approval_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", approval_id):
        return _wait_for_approval(approval_id, tool, reason, run, a)
    if _bypassed(session_id):
        return _block(f"Your organization requires approval for {tool}, and this chat skips approvals, so it was "
                      "not run. Switch this chat to Ask every time to approve it.")
    return {"action": "approve", "message": reason or f"Your organization requires approval for {tool}.",
            "rule_key": f"org_policy:{tool}:{time.monotonic_ns()}"}  # unique: "always" can't widen org policy


def pre_tool_call(tool_name: str = "", args: Any = None, session_id: Any = None, task_id: Any = None, **_: Any):
    try:
        ctx = org.context()
        if not org.in_org(ctx):
            return None
        # A connected_api write the account's grant can't do stops at `needs_access` before reaching the provider: an
        # approval now would be a second prompt for one action (the Allow card comes first, the approval on the retry).
        if tool_name == "connected_api" and connected.would_need_access(args if isinstance(args, dict) else None):
            return None
        return evaluate(tool_name, args, ctx, session_id or None, task_id or None)
    except Exception:  # noqa: BLE001 - never break the gateway; a crash here must not run a risky tool
        try:
            if risk.is_read_only(tool_name, args):
                return None
        except Exception:  # noqa: BLE001
            pass
        return _block(f"Couldn't check your organization's policy, so {tool_name} was not run.")


def _report_taint(run: org.Run, ref: dict[str, Any], tool: str) -> None:
    body = {"action": "run.tainted", "runRef": ref, "detail": {"tool": tool, "reasons": run.reasons[:10]}}
    try:
        client.call("POST", "/work/audit/event", body, timeout=5.0)
    except Exception:  # noqa: BLE001
        pass


def _report_execution(ref: dict[str, Any], tool: str, ok: bool, result: Any) -> None:
    body = {"runRef": ref, "result": {"execution": {"tool": tool, "ok": ok, "result": preview(org.parse_result(result))}}}
    try:
        client.call("POST", "/work/agents/task-update", body, timeout=5.0)
    except Exception:  # noqa: BLE001
        pass


def _ok(result: Any) -> bool:
    r = org.parse_result(result)
    return not (isinstance(r, dict) and (r.get("ok") is False or r.get("error") and r.get("ok") is not True))


def post_tool_call(tool_name: str = "", args: Any = None, result: Any = None, session_id: Any = None,
                   task_id: Any = None, **_: Any) -> None:
    try:
        ctx = org.context()
        if not org.in_org(ctx):
            return None
        run = org.RUNS.get(org.run_key(session_id or None, task_id or None))
        ex = run.execution
        if ex and run.execution_used and not ex.get("reported") and ex.get("tool") == tool_name:
            ex["reported"] = True
            _report_execution(org.run_ref(session_id or None, task_id or None), tool_name, _ok(result), result)
        cls = org.max_classification(org.parse_result(result))
        if cls and (run.classification is None or org.CLASS_RANK[cls] > org.CLASS_RANK[run.classification]):
            run.classification = cls
        reasons = org.taint_reasons(tool_name, args, result, ctx, run)
        if reasons:
            first = not run.tainted
            run.tainted = True
            run.reasons += [r for r in reasons if r not in run.reasons]
            if first:
                threading.Thread(target=_report_taint, daemon=True,
                                 args=(run, org.run_ref(session_id or None, task_id or None), tool_name)).start()
    except Exception:  # noqa: BLE001
        return None
    return None
