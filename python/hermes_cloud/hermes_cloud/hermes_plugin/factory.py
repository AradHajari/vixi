"""Software factory, orchestration side: ``code_delegate`` hands one coding task to an external agent (Claude Code, Codex, ...)
on the user's paired computer through the node adapters (``coder.run``, docs/proposals/ADAPTER-EVENTS.md).

Hard rules, in code (factory_policy.py; the gateway checks again in ``node_tool``, so a model cannot route around this):
- ANY chat may delegate (account-wide availability): the agents the paired computer reports installed and signed in and the
  user has not switched off (control's ``codingReady`` / ``disabledAgents``); anything else returns a plain next step
  ("Connect Claude Code in Connections"). A chat in a project is narrowed further by the project's ``agentPolicy.allow``;
  an agent it omits is never called (also not when the policy cannot be read);
- a chat with no project works in a scratch folder on the computer (``scratch/<chat>`` in its first workspace, its own git
  repo), never an arbitrary folder, so the diff is always visible;
- every attempt, blocked or run, returns a ``card`` (agent, why, model, cost, outcome, result, worktree) the app draws in the
  chat and appends one line to ``$HERMES_HOME/factory/delegations.jsonl``.
``worktree: true`` gives the task its own git worktree and branch (``vixi/<slug>``) so several agents can work at once;
the parent reviews each diff and merges. Stdlib only.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import time
from pathlib import Path
from typing import Any

try:  # package: one level up; standalone plugin dir: sibling copy (Dockerfile / ship_overlay)
    from .. import factory_policy as fp
except ImportError:
    from . import factory_policy as fp
from . import client
from . import coder_feed
from . import project_approvals
from . import swarm_store
from . import time_common as tc

TOOLSET = "hermes_cloud_nodes"
AGENTS = ["claude-code", "codex", "opencode", "cursor", "antigravity"]
ADAPTER = {"claude-code": "claude_code", "codex": "codex", "opencode": "opencode", "cursor": "cursor", "antigravity": "antigravity"}
RESULT_MAX = 1500

SCHEMA = {
    "name": "code_delegate",
    "description": (
        "The user's connected coding agents (Claude Code, Codex, OpenCode, Cursor, Antigravity), from any chat: hand one coding task to one "
        "on their paired computer; it runs on their own subscription. For \"use Claude Code to ...\", \"have Codex review this\" and work "
        "worth delegating (code/orchestrate says when). Refused for an agent that is not connected or that the user or project switched off. "
        "A chat with no project runs in a safe scratch folder on that computer (cwd ignored). "
        "worktree=true gives the task its own git worktree and branch so several can run side by side; review the diff and merge yourself. "
        "Returns a card (agent, why, cost, outcome, result, worktree)."),
    "parameters": {"type": "object", "properties": {
        "agent": {"type": "string", "enum": AGENTS},
        "task": {"type": "string", "description": "A complete brief: goal, files or area, constraints, the check to run, 'report what you changed'. Call this tool first: do not make folders or run commands to prepare (a scratch folder is made for you)."},
        "why": {"type": "string", "description": "A 3-8 word imperative title of the task, shown as the agent's name in the helper list (e.g. 'Write is_even(n) with tests', 'Fix the login redirect'). Never 'The user wants...' and never the agent's name."},
        "cwd": {"type": "string", "description": "Project folder on that computer (inside a workspace folder); not used in a chat without a project."},
        "node": {"type": "string", "description": "Computer name or id (nodes_list); default the chat's."},
        "model": {"type": "string", "description": "Only to override the project's default model."},
        "mode": {"type": "string", "enum": ["plan", "accept_edits", "auto"], "description": "plan = read-only plan; default accept_edits."},
        "worktree": {"type": "boolean", "description": "Own git worktree + branch for this task."},
        "name": {"type": "string", "description": "Short slug for the worktree branch."},
        "timeout_s": {"type": "number", "description": "Default 1800, max 3600."},
    }, "required": ["agent", "task", "why"]},
}


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes"))


def audit(card: dict[str, Any]) -> None:
    try:
        d = _home() / "factory"
        d.mkdir(parents=True, exist_ok=True)
        with (d / "delegations.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(card, ensure_ascii=False) + "\n")
    except OSError:
        pass


def project_policy(session_id: Any) -> tuple[dict[str, Any] | None, str | None]:
    root = tc.attribution(session_id).get("vixi_session") or str(session_id or "")
    if not root:
        return None, None
    try:
        status, payload = tc.call("GET", "/projects/context", session_id=session_id)
    except client.AgentUnavailable as exc:
        return None, f"project settings could not be read ({exc})"
    return fp.policy_from_context(status, payload)


def project_defaults(session_id: Any) -> dict[str, Any]:
    try:
        status, payload = tc.call("GET", "/projects/context", session_id=session_id)
    except client.AgentUnavailable:
        return {}
    pol = (payload or {}).get("project", {}) if isinstance(payload, dict) else {}
    return (pol or {}).get("agentPolicy") or {}


def _slug(s: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(s or "").lower()).strip("-")[:30] or "task"


def _sh(body: dict[str, Any], command: str, cwd: str | None, timeout: float = 60.0) -> dict[str, Any]:
    b = {k: body[k] for k in ("node", "session_id") if body.get(k)}
    b.update(command=command, timeout_s=timeout)
    if cwd:
        b["cwd"] = cwd
    res = client.node_action("run", b)
    r = res.get("result") if isinstance(res, dict) else None
    return r if isinstance(r, dict) else {"exit_code": -1, "stdout": "", "stderr": str((res or {}).get("error") or "")}


def scratch_folder(body: dict[str, Any], session_id: Any, *, status: bool = False) -> dict[str, Any] | None:
    """``~/Vixi/scratch/<chat>`` on the computer (made by the node, no workspace folder needed): its own git repo with an empty
    first commit, so the agent's changes always show as a diff. Returns {folder, changes?} or None when it could not be made."""
    root = tc.attribution(session_id).get("vixi_session") or str(session_id or "")
    b = {k: body[k] for k in ("node", "session_id") if body.get(k)}
    b.update(chat=_slug(root)[:24], status=status or None, timeout_s=60)
    res = client.node_action("scratch", b)
    r = res.get("result") if isinstance(res, dict) else None
    if isinstance(r, dict) and r.get("folder"):
        return r
    err = (res or {}).get("error") if isinstance(res, dict) else None
    if isinstance(res, dict) and isinstance(res.get("result"), dict):
        err = res["result"].get("error") or err
    return {"error": err if isinstance(err, dict) else {"message": str(err or "")}}


_INFLIGHT: dict[str, float] = {}      # chat|agent -> start, one delegation at a time per chat and agent
_FAILED: dict[str, tuple[float, str]] = {}   # chat -> (time, reason) of a delegation that failed before the agent ran


def connected_agents(*, ttl: float = 20.0) -> bool:
    """check_fn of code_delegate: the tool is only in the catalog when an agent is connected (installed, signed in, on) on the
    paired computer, so chats of people who never connected one carry nothing. Old control (no ``codingReady``): visible."""
    now = time.time()
    if now - _READY["at"] < (ttl if _READY["ok"] else 5.0):
        return bool(_READY["ok"])
    ok = False
    try:
        status, payload = tc.call("GET", "/projects/context", timeout=4.0)
        cr = payload.get("codingReady") if isinstance(payload, dict) else None
        ok = bool(cr.get("ready")) if isinstance(cr, dict) else status == 404 or (200 <= status < 300)
    except Exception:  # noqa: BLE001 - a catalog probe never raises
        ok = False
    _READY.update(at=now, ok=ok)
    return ok


_READY: dict[str, Any] = {"at": 0.0, "ok": False}


def _card(agent: str, p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    return {"card": "delegation", "agent": agent, "why": str(p.get("why") or "")[:300], "model": p.get("model"),
            "cost_usd": None, "cost_note": "not reported", "worktree": None, "branch": None, "at": time.time(), **kw}


_RUNS: dict[str, tuple[str, str]] = {}   # member id -> (swarm run id, root chat), for the live coder feed


def _node_of(p: dict[str, Any]) -> str | None:
    """The computer the coding agent runs on: the one the call names, else the only online computer (the hands router picks it
    the same way), so the member chat and its cards say which computer, never "Vixi cloud". None when unknown."""
    named = str(p.get("node") or "").strip()
    if named:
        return named
    try:
        online = [n for n in (client.call("GET", "/nodes", None, timeout=4.0)[1] or {}).get("nodes") or []
                  if isinstance(n, dict) and n.get("online") and not n.get("browser")]
    except Exception:  # noqa: BLE001 - a label only
        return None
    return str(online[0].get("id") or "") or None if len(online) == 1 else None


AGENT_NAMES = {"claude-code": "Claude Code", "codex": "Codex", "opencode": "OpenCode", "cursor": "Cursor", "antigravity": "Antigravity"}
_TITLE_MAX = 48
_LEAD = re.compile(
    r"^(?:(?:the\s+)?user\s+(?:has\s+)?(?:requested|wants|asked|would\s+like|needs|said)(?:\s+(?:me|you|us))?(?:\s+to)?\s*[:,]?\s*"
    r"|(?:please|kindly)\s+|(?:i\s+(?:will|'ll|am\s+going\s+to)|let'?s)\s+)", re.I)
_USE = re.compile(r"^(?:(?:use|using|have|ask|get|let|run|delegate\s+(?:this\s+)?to)\s+)?(?:claude[\s_-]?code|codex|opencode|cursor|antigravity)\s*(?:to\s+|for\s+|:\s*)?", re.I)


def clean_title(text: Any, agent: str = "") -> str:
    """A short imperative task title from model-written text ("The user requested to use Claude Code to implement
    is_even(n)..." -> "Implement is_even(n)"): strips the leading agent name, "The user wants ...", "Use Claude Code to ...",
    markup and role words; falls back to the first sentence; at most 48 chars, cut at a word. Twin of helperTitle's
    cleaner in packages/client/src/swarm-tree.ts (older rows are cleaned there)."""
    t = re.sub(r"[\x00-\x1f\x7f\u2028\u2029]+", " ", str(text or ""))
    t = re.sub(r"[`*]+", "", t)
    t = re.sub(r"^[#>\s]+", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    name = AGENT_NAMES.get(agent, agent)
    for _ in range(4):
        before = t
        t = re.sub(rf"^(?:{re.escape(agent)}|{re.escape(name)})\s*[:·-]\s*", "", t, flags=re.I) if agent else t
        t = _LEAD.sub("", t).strip()
        t = _USE.sub("", t).strip()
        t = re.sub(r"^to\s+", "", t, flags=re.I)
        if t == before:
            break
    m = re.match(r"^(.{8,}?[.!?:;])(\s|$)", t)
    if m:
        t = m.group(1)
    t = t.rstrip(" .!?:;,")
    if len(t) > _TITLE_MAX:
        at = t.rfind(" ", 0, _TITLE_MAX)
        t = t[: at if at > 20 else _TITLE_MAX - 1].rstrip(" ,;:.-") + "…"
    return (t[:1].upper() + t[1:]) if t else ""


def coder_goal(agent: str, p: dict[str, Any]) -> str:
    """The helper's stored goal: "Claude Code · Write is_even(n) with tests" (agent display name, short imperative title)."""
    title = clean_title(p.get("why"), agent) or clean_title(p.get("task"), agent) or "Coding task"
    return f"{AGENT_NAMES.get(agent, agent)} · {title}"


def _tree_start(agent: str, p: dict[str, Any], session_id: Any) -> str | None:
    """An external-agent delegation is a node of the chat's existing subagent tree (swarm member, the same run card,
    tree, member chat and approval path), not a second card system. Never raises; None when there is no chat."""
    if not session_id:
        return None
    mid = f"coder:{agent}-{int(time.time() * 1000) % 10**8:x}"
    r = swarm_store.record_child_start(str(session_id), mid, goal=coder_goal(agent, p),
                                       node=_node_of(p), model=p.get("model"))
    if r:
        _RUNS[mid] = (str(r.get("run_id") or ""), str(r.get("root_session_id") or session_id))
    return mid if r else None


def _tree_finish(mid: str | None, card: dict[str, Any]) -> None:
    if not mid:
        return
    st = {"completed": "done", "blocked": "failed", "failed": "failed"}.get(str(card.get("outcome")), "done")
    swarm_store.record_child_finish(mid, status=st, summary=str(card.get("result") or "")[:500],
                                    cost_usd=card.get("cost_usd") if isinstance(card.get("cost_usd"), (int, float)) else None)


def delegate(p: dict[str, Any], session_id: Any, *, sleep=None) -> dict[str, Any]:
    agent = str(p.get("agent") or "")
    if agent not in AGENTS:
        return tc.error("invalid", f"agent must be one of {', '.join(AGENTS)}")
    if not str(p.get("task") or "").strip():
        return tc.error("invalid", "task is required: a complete brief")
    policy, err = project_policy(session_id)
    ok, reason = (False, f"{err}; the coding agent was not called.") if err else fp.decide(policy, agent, need_ready=True)
    if not ok:
        card = _card(agent, p, outcome="blocked", result=reason)
        audit(card)
        return {"ok": False, "error": {"code": "agent_off", "message": reason}, "card": card}
    if not p.get("model") and (policy or {}).get("defaultModel") and fp.policy_id((policy or {}).get("defaultAgent")) == agent:
        p = {**p, "model": policy["defaultModel"]}
    scratch = not (policy or {}).get("_project")
    chat_key = str(tc.attribution(session_id).get("vixi_session") or session_id or "")
    f = _FAILED.get(chat_key)
    if scratch and f and time.time() - f[0] < 120:      # the model retrying a failure it cannot fix (a different brief is not a new run)
        return {"ok": False, "error": {"code": "delegation_failed_recently", "message": f"{f[1]} Do not call code_delegate again for this: tell the user."},
                "card": _card(agent, p, outcome="failed", result=f[1])}
    if scratch and time.time() - _INFLIGHT.get(chat_key + "|" + agent, 0.0) < 3600:
        return {"ok": False, "error": {"code": "already_running", "message": f"{fp.NAME.get(agent, agent)} is already working on a task from this chat; "
                "wait for its card instead of starting a second run."}, "card": _card(agent, p, outcome="blocked", result="already running")}
    key = chat_key + "|" + agent
    if scratch:
        _INFLIGHT[key] = time.time()
    try:
        return _delegate_run(agent, p, session_id, policy, scratch, chat_key)
    finally:
        _INFLIGHT.pop(key, None)


def _delegate_run(agent: str, p: dict[str, Any], session_id: Any, policy: Any, scratch: bool, chat_key: str) -> dict[str, Any]:
    body = {k: p[k] for k in ("node", "cwd") if p.get(k) and not (scratch and k == "cwd")}
    body["session_id"] = session_id
    mid = _tree_start(agent, p, session_id)
    cwd, branch, wt = (None if scratch else p.get("cwd")), None, None
    if scratch:
        made = scratch_folder(body, session_id)
        cwd = (made or {}).get("folder")
        if not cwd:
            e = (made or {}).get("error") or {}
            if str(e.get("code")) == "unknown_tool" or "does not provide tool" in str(e.get("message")):
                msg = ("The Vixi app on the user's computer is too old to start a coding agent from a chat without a project. Ask them to update "
                       "Vixi on that computer (or to open a project folder), then try again.")
            else:
                msg = "Vixi could not reach the user's computer to start the coding agent (it may be asleep or offline). Ask them to open Vixi on it and try again."
            _FAILED[chat_key] = (time.time(), msg)
            card = _card(agent, p, outcome="failed", result=msg)
            audit(card)
            _tree_finish(mid, card)
            return {"ok": False, "error": {"code": "scratch_failed", "message": card["result"]}, "card": card}
    elif p.get("worktree"):
        top = _sh(body, "git rev-parse --show-toplevel", cwd)
        if top.get("exit_code") != 0:
            card = _card(agent, p, outcome="failed", result="worktree needs a git repo; run it in the folder (it has no git) or git init first")
            audit(card)
            _tree_finish(mid, card)
            return {"ok": False, "error": {"code": "no_git", "message": card["result"]}, "card": card}
        root = str(top.get("stdout") or "").strip()
        slug, branch = _slug(p.get("name") or p.get("why")), None
        branch = f"vixi/{slug}-{int(time.time()) % 100000}"
        wt = f"{root}/.vixi-worktrees/{slug}"
        mk = _sh(body, f"mkdir -p {shlex.quote(root + '/.vixi-worktrees')} && (grep -qxF .vixi-worktrees \"$(git -C {shlex.quote(root)} rev-parse --git-common-dir)/info/exclude\" 2>/dev/null || echo .vixi-worktrees >> \"$(git -C {shlex.quote(root)} rev-parse --absolute-git-dir)/info/exclude\") && git -C {shlex.quote(root)} worktree add -b {shlex.quote(branch)} {shlex.quote(wt)}", root)
        if mk.get("exit_code") != 0:
            card = _card(agent, p, outcome="failed", result=("could not make the worktree: " + str(mk.get("stderr") or "")[:300]))
            audit(card)
            _tree_finish(mid, card)
            return {"ok": False, "error": {"code": "worktree_failed", "message": card["result"]}, "card": card}
        cwd = wt
    run_body = {**body, "cwd": cwd, "agent": ADAPTER[agent], "prompt": str(p["task"]), "model": p.get("model"), "mode": p.get("mode") or "accept_edits",
                "timeout_s": min(float(p.get("timeout_s") or 1800), 3600.0), "policy_session": tc.attribution(session_id).get("vixi_session")}
    body_out = {k: v for k, v in run_body.items() if v is not None}
    try:
        if mid and mid in _RUNS and _RUNS[mid][0]:
            # live member chat: the node's coder.event stream becomes the member's transcript, steps and approvals
            body_out["feed_id"] = mid
            d = coder_feed.drive(lambda: client.node_action("coder", body_out), feed_id=mid, run_id=_RUNS[mid][0], mid=mid,
                                 goal=str(p["task"])[:2000], root_session=_RUNS[mid][1], node=str(p.get("node") or "") or None,
                                 agent=agent, project=lambda: project_approvals.load(tc, _RUNS[mid][1] if mid in _RUNS else ""))
            if d["error"] is not None:
                raise d["error"]
            res = d["result"]
            if isinstance(res, dict) and isinstance(res.get("result"), dict) and d["cost"] is not None \
                    and res["result"].get("cost_usd") is None:
                res["result"]["cost_usd"] = round(d["cost"], 4)
        else:
            res = client.node_action("coder", body_out)
    except Exception:
        _tree_finish(mid, {"outcome": "failed", "result": "the computer could not be reached"})
        raise
    finally:
        if mid:
            _RUNS.pop(mid, None)
    inner = res.get("result") if isinstance(res, dict) and isinstance(res.get("result"), dict) else {}
    if isinstance(res, dict) and res.get("ok") is False:
        e = res.get("error") or {}
        card = _card(agent, p, outcome="blocked" if res.get("blocked") else "failed", result=str(e.get("message") if isinstance(e, dict) else e)[:RESULT_MAX],
                     worktree=wt, branch=branch)
        audit(card)
        _tree_finish(mid, card)
        return {"ok": False, "error": e, "card": card}
    if scratch:
        st = scratch_folder(body, session_id, status=True) or {}
        changed = {"stdout": st.get("changes") or ""}
    else:
        changed = _sh(body, "git status --short && git diff --stat HEAD", cwd) if cwd else {}
    card = _card(agent, p, outcome=str(inner.get("outcome") or "completed"), run_id=inner.get("run_id"), worktree=wt, branch=branch,
                 **({"scratch": True, "folder": cwd} if scratch else {}),
                 cost_usd=inner.get("cost_usd"), cost_note="" if inner.get("cost_usd") is not None else "not reported",
                 result=(str(inner.get("summary") or "") + ("\n" if inner.get("summary") else "") + str(changed.get("stdout") or "")).strip()[:RESULT_MAX]
                 or "finished; no changes in the working tree")
    audit(card)
    _tree_finish(mid, card)
    return {"ok": True, "card": card, "next": "Review the diff yourself (git diff, run the check) before telling the user it works"
            + ("; merge branch " + branch + " when it is good." if branch else ".")}


def handle(params, **kwargs):
    try:
        return json.dumps(delegate(dict(params or {}), kwargs.get("session_id")))
    except client.AgentUnavailable as exc:
        return json.dumps({"ok": False, "error": {"code": "agent_unavailable", "message": str(exc)}})


def register(ctx) -> None:
    # Always registered (deferred, and named in tool_search: eager.NAMED_TOOLS). A catalog check_fn hid it whenever control's coding
    # report was stale or the probe failed, and the model then ran `claude` in the shell (real app 2026-11-23). Not connected is
    # answered by delegate() with the Connections next step instead.
    ctx.register_tool(name="code_delegate", toolset=TOOLSET, schema=SCHEMA, handler=handle)
