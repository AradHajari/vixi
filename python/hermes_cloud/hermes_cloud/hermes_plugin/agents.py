"""Personal agents tool (docs/AGENTS.md §3, §5): ``agent_manage``, the one tool for the user's always-on agents.

An agent is a named helper of one person (role, standing instructions, its own notes, check-ins, a daily cap). Control
stores it and runs every wake-up on the automation engine; this module only maps the tool to the socket routes (sidecar
``time_proxy`` → ``/internal/instance/user-agents*``). ``<ref>`` is the agent's id or its name, URL-encoded (control
resolves names case-insensitively); ``self`` is the agent the calling session's run belongs to.

    GET    /user-agents                      list                  {agents: UserAgentDto[]}
    GET    /user-agents/<ref>                list + agent (one agent with its instructions and notes; time_approvals)
    POST   /user-agents                      create                (UserAgentInput) → 201 UserAgentDto
    PATCH  /user-agents/<ref>                update                (UserAgentPatch, memory = full replace)
    POST   /user-agents/<ref>/pause|resume   pause / resume
    DELETE /user-agents/<ref>                delete                {ok}
    POST   /user-agents/<ref>/run            run                   {message?} → 202 AgentActivityDto
    POST   /user-agents/<ref>/remember       remember              {append} → {ok, memoryChars}
    GET    /user-agents/<ref>/activity       activity              ?limit=20 → {activity: AgentActivityDto[]}

Work for an agent is a todo (``todo_add`` + ``agent``); a routine is an automation (``automation_create`` + ``agent``).
Stdlib only: the same code runs in the Mac runtime pack.
"""
from __future__ import annotations

from typing import Any

from . import time_common as tc

TOOLSET = "hermes_cloud"
ACTIONS = ("list", "create", "update", "pause", "resume", "delete", "run", "remember", "activity")
MODES = ("manual", "smart", "auto")
CHECKINS = (30, 60, 240, 1440, 0)   # minutes; 0 = off (control: checkinMin null)
DELIVER = ("app", "telegram", "whatsapp", "email")
SELF = "self"
ACTIVITY_LIMIT = 20
TEXT_SHOWN = 1000   # instructions / notes in a one-agent read (the whole result stays under dumps' hard limit)

SCHEMA: dict[str, Any] = {
    "name": "agent_manage",
    "description": (
        "The user's personal always-on agents (Agents in the app): each has a name, a role, standing instructions, its own "
        "notes, check-ins and a daily run cap, and works in the background. action: list (all; with agent = that one "
        "with its instructions and notes) | create | update | pause (stops its runs, holds its check-ins and routines) | "
        "resume | delete | run (wake it now for a check-in; with message = a quick question or nudge, never a task) | "
        "remember (add one line to an agent's notes; without agent = your own notes when you run as an agent) | activity "
        "(its recent runs). Work for an agent is always a task: todo_add + agent (it shows in the user's Tasks with its "
        "status and result and is ticked when done); never hand over a task with run + message. A schedule or trigger: "
        "automation_create + agent. Create or delete one only when the user asked; when you think an agent would help, "
        "propose it in one line first."),
    "parameters": {"type": "object", "properties": {
        "action": {"type": "string", "enum": list(ACTIONS)},
        "agent": {"type": "string", "description": "The agent's name or id (every action but list and create)."},
        "name": {"type": "string", "description": "create / update: short name, e.g. 'Scout'."},
        "emoji": {"type": "string", "description": "One emoji."},
        "role": {"type": "string", "description": "One line under the name, e.g. 'Watches my inbox'."},
        "instructions": {"type": "string", "description": (
            "Standing instructions for every run, complete and self-contained (what to watch, what to do, when to ask). "
            "update replaces them: read the current ones first (list + agent).")},
        "mode": {"type": "string", "enum": list(MODES), "description": (
            "How much it does without asking: manual = asks every time, smart (default), auto. Payments always need the "
            "user's approval.")},
        "checkin_min": {"type": "integer", "enum": list(CHECKINS), "description": (
            "Minutes between its own daytime check-ins (default 240); 0 = none, it wakes only for tasks, routines and messages.")},
        "daily_runs": {"type": "integer", "minimum": 1, "maximum": 200, "description": "Hard cap on runs per day (default 24)."},
        "daily_budget_usd": {"type": "number", "description": "Optional spend cap per day in USD; 0 removes it."},
        "node": {"type": "string", "description": "Computer for its computer work (nodes_list); default the cloud computer."},
        "deliver": {"type": "string", "enum": list(DELIVER), "description": "Where its results go (default app)."},
        "message": {"type": "string", "description": (
            "run: a quick question or nudge for it now (omit for a plain check-in). Not for a task or work the user wants "
            "done: that is todo_add with agent.")},
        "note": {"type": "string", "description": "remember: one line a later run needs (a fact, a decision, where it stopped)."},
        "memory": {"type": "string", "description": "update: replaces ALL of the agent's notes; only when the user asks to rewrite them."},
    }, "required": ["action"]},
}
SCHEMAS: dict[str, dict[str, Any]] = {"agent_manage": SCHEMA}
NAMES = tuple(SCHEMAS)


# ----------------------------------------------------------------------------------------------- argument mapping
def _int(v: Any, name: str) -> int:
    try:
        if isinstance(v, bool):
            raise TypeError
        return int(v)
    except (TypeError, ValueError):
        raise tc.ToolArgError(f"{name} must be an integer") from None


def _ref(p: dict[str, Any], default: str | None = None) -> str:
    v = p.get("agent")
    v = v.strip() if isinstance(v, str) else ""
    if not v:
        if default:
            return default
        raise tc.ToolArgError("agent is required (its name or id)", "agent_manage(action=\"list\") shows the agents.")
    return tc.seg(v)


def _check_mode(mode: str | None, sid: Any) -> None:
    """Auto is the user's choice. The model sets it only from a chat that is itself on Auto, so a chat never makes an
    agent that may do more unasked than the chat (the rule automations.create keeps for an automation's runs)."""
    if mode != "auto":
        return
    try:
        from . import approvals  # noqa: PLC0415
        ok = bool(sid) and approvals.is_auto(str(sid))
    except Exception:  # noqa: BLE001
        ok = False
    if not ok:
        raise tc.ToolArgError("mode auto can only be given from a chat that is on Auto",
                              "Use smart (the default). The user can put the agent on Auto on its page: Agents, the "
                              "agent, Settings, permission level.")


def agent_body(p: dict[str, Any], *, partial: bool) -> dict[str, Any]:
    """Tool arguments → UserAgentInput / UserAgentPatch (control validates fully and applies the plan limits)."""
    out = tc.drop_none({
        "name": tc.text(p.get("name"), "name", 40, required=not partial), "emoji": tc.text(p.get("emoji"), "emoji", 16),
        "role": tc.text(p.get("role"), "role", 200), "instructions": tc.text(p.get("instructions"), "instructions", 8000),
        "mode": tc.enum(p.get("mode"), "mode", MODES), "deliver": tc.enum(p.get("deliver"), "deliver", DELIVER),
        "node": tc.text(p.get("node"), "node", 120),
    })
    if p.get("checkin_min") is not None:
        n = _int(p["checkin_min"], "checkin_min")
        if n not in CHECKINS:
            raise tc.ToolArgError("checkin_min must be 30, 60, 240, 1440 or 0 (no check-ins)")
        out["checkinMin"] = n or None
    if p.get("daily_runs") is not None:
        n = _int(p["daily_runs"], "daily_runs")
        if not 1 <= n <= 200:
            raise tc.ToolArgError("daily_runs must be 1..200")
        out["dailyRuns"] = n
    usd = p.get("daily_budget_usd")
    if usd is not None and not isinstance(usd, bool) and usd != 0:
        try:
            cents = round(float(usd) * 100)
        except (TypeError, ValueError):
            raise tc.ToolArgError("daily_budget_usd must be a number") from None
        if not 10 <= cents <= 100_000:
            raise tc.ToolArgError("daily_budget_usd must be between 0.10 and 1000 (0 = no spend cap)")
        out["dailyBudgetCents"] = cents
    elif partial and "daily_budget_usd" in p:   # 0 / null on an update removes the cap
        out["dailyBudgetCents"] = None
    if partial:
        if isinstance(p.get("memory"), str):
            out["memory"] = p["memory"][:20_000]
        if "node" in p and not out.get("node"):   # "" / null: back to the cloud computer
            out["node"] = None
    return out


# ----------------------------------------------------------------------------------------------- compact shapes
def agent_brief(a: Any) -> dict[str, Any]:
    if not isinstance(a, dict):
        return {}
    needs = a.get("needsYou") if isinstance(a.get("needsYou"), dict) else {}
    return tc.drop_none({
        "id": a.get("id"), "name": a.get("name"), "emoji": a.get("emoji"), "role": tc._clip(a.get("role"), 120) or None,
        "status": a.get("status"), "state": a.get("state"), "mode": a.get("mode"),
        "checkin_min": a.get("checkinMin") or 0,
        "open_tasks": a.get("openTasks") or None, "routines": a.get("routines") or None,
        "runs_today": f"{int(a.get('runsToday') or 0)}/{a['dailyRuns']}" if a.get("dailyRuns") else None,
        "cap_reached": True if a.get("capReached") else None,
        "next_wake": a.get("nextWakeAt"), "last_summary": tc._clip(a.get("lastSummary"), 160) or None,
        "needs_you": tc._clip(needs.get("question"), 200) or None,
    })


def activity_brief(r: Any) -> dict[str, Any]:
    if not isinstance(r, dict):
        return {}
    return tc.drop_none({
        "kind": r.get("kind"), "title": tc._clip(r.get("title"), 80), "status": r.get("status"),
        "summary": tc._clip(r.get("summary") or r.get("error"), 160) or None,
        "startedAt": r.get("startedAt") or r.get("firedAt") or r.get("scheduledFor"),
    })


def _tail(text: Any, n: int = TEXT_SHOWN) -> str | None:
    """The newest ``n`` characters of the notes (remember appends at the end)."""
    s = str(text or "").strip()
    return ("…" + s[-n:] if len(s) > n else s) or None


def _result(payload: Any, verb: str) -> dict[str, Any]:
    a = agent_brief(tc.entity(payload, "agent"))
    return {"ok": True, verb: True, "agent": a, "card": tc.drop_none({"kind": "agent", "id": a.get("id")})}


def _failed(status: int, payload: Any) -> dict[str, Any] | None:
    """tc.from_response with the hints that fit an agent (an unknown agent's 404 message lists the names: it is kept)."""
    err = tc.from_response(status, payload)
    if err is None:
        return None
    e = err.get("error") if isinstance(err.get("error"), dict) else {}
    code = e.get("code")
    if code == "not_an_agent_run":
        e["hint"] = "This chat is not an agent's run: pass agent (its name or id) to add the note to that agent."
    elif code == "upgrade_required":
        e["hint"] = "The user's plan does not allow it (how many agents, check-ins, runs a day). Tell them in one line; do not retry."
    elif status == 404:
        e["hint"] = "agent_manage(action=\"list\") shows the agents."
    elif status == 409:
        e.pop("hint", None)   # not an edit conflict here (a taken name, a paused agent): the message says what
    return err


# ----------------------------------------------------------------------------------------------- handlers
def _list(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    if isinstance(p.get("agent"), str) and p["agent"].strip():
        status, payload = tc.call("GET", f"/user-agents/{_ref(p)}", session_id=sid)
        if (err := _failed(status, payload)) is not None:
            return err
        raw = tc.entity(payload, "agent")
        raw = raw if isinstance(raw, dict) else {}
        res = _result(payload, "found")
        res["agent"].update(tc.drop_none({"instructions": tc._clip(raw.get("instructions"), TEXT_SHOWN) or None,
                                          "notes": _tail(raw.get("memory")), "notes_by": raw.get("memoryBy")}))
        return res
    status, payload = tc.call("GET", "/user-agents", session_id=sid)
    if (err := _failed(status, payload)) is not None:
        return err
    lst = [agent_brief(a) for a in tc.items(payload, "agents")]
    res: dict[str, Any] = {"ok": True, "agents": lst, "card": {"kind": "agents"}}
    if not lst:
        res["note"] = "No agents yet."
    return res


def _create(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    body = agent_body(p, partial=False)
    _check_mode(body.get("mode"), sid)
    status, payload = tc.call("POST", "/user-agents", body, session_id=sid)
    return _failed(status, payload) or _result(payload, "created")


def _update(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    ref = _ref(p)
    body = agent_body(p, partial=True)
    if not body:
        raise tc.ToolArgError("nothing to change")
    _check_mode(body.get("mode"), sid)
    status, payload = tc.call("PATCH", f"/user-agents/{ref}", body, session_id=sid)
    return _failed(status, payload) or _result(payload, "updated")


def _verb(verb: str, path: str):
    def fn(p: dict[str, Any], sid: Any) -> dict[str, Any]:
        status, payload = tc.call("POST", f"/user-agents/{_ref(p)}/{path}", {}, session_id=sid)
        return _failed(status, payload) or _result(payload, verb)
    return fn


def _delete(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    status, payload = tc.call("DELETE", f"/user-agents/{_ref(p)}", session_id=sid)
    if (err := _failed(status, payload)) is not None:
        return err
    return {"ok": True, "deleted": True, "agent": p["agent"].strip(),
            "note": "Its routines and notes are gone; its open tasks are the user's again."}


def _run(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    body = tc.drop_none({"message": tc.text(p.get("message"), "message", 8000)})
    status, payload = tc.call("POST", f"/user-agents/{_ref(p)}/run", body, session_id=sid)
    if (err := _failed(status, payload)) is not None:
        return err
    run = activity_brief(payload)
    note = "It works in the background; its result shows on the agent's page and reaches the user as a notification."
    if body.get("message"):  # a message is not a task: say so, so a task the user asked for still gets made
        note += " This was a one-off message: nothing was added to the user's Tasks. If the user asked for a task, add it with todo_add and agent."
    return {"ok": True, "started": True, "agent": p["agent"].strip(),
            "run": tc.drop_none({"id": payload.get("id") if isinstance(payload, dict) else None, **run}), "note": note}


def _remember(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    note = tc.text(p.get("note"), "note", 2000)
    if not note:
        raise tc.ToolArgError("note is required (one line worth keeping)")
    status, payload = tc.call("POST", f"/user-agents/{_ref(p, SELF)}/remember", {"append": note}, session_id=sid)
    if (err := _failed(status, payload)) is not None:
        return err
    d = payload if isinstance(payload, dict) else {}
    return tc.drop_none({"ok": True, "remembered": True, "memory_chars": d.get("memoryChars")})


def _activity(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    status, payload = tc.call("GET", f"/user-agents/{_ref(p)}/activity", query={"limit": ACTIVITY_LIMIT}, session_id=sid)
    if (err := _failed(status, payload)) is not None:
        return err
    lst = [activity_brief(r) for r in tc.items(payload, "activity")]
    res: dict[str, Any] = {"ok": True, "agent": p["agent"].strip(), "activity": lst}
    if not lst:
        res["note"] = "It has not run yet."
    return res


ACTION_HANDLERS = {"list": _list, "create": _create, "update": _update, "pause": _verb("paused", "pause"),
                   "resume": _verb("resumed", "resume"), "delete": _delete, "run": _run, "remember": _remember,
                   "activity": _activity}


def manage(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    action = tc.enum(p.get("action"), "action", ACTIONS)
    if not action:
        raise tc.ToolArgError(f"action is required: {', '.join(ACTIONS)}")
    return ACTION_HANDLERS[action](p, sid)


HANDLERS = {"agent_manage": manage}


def handler(name: str):
    fn = HANDLERS[name]

    def h(params, **kwargs):
        return tc.run(fn, params, kwargs)
    return h


def get_agent(ref: str, session_id: Any = None) -> dict[str, Any] | None:
    """The agent by id or name (time_approvals: its name before a delete), or None."""
    try:
        status, payload = tc.call("GET", f"/user-agents/{tc.seg(ref)}", session_id=session_id, timeout=8.0)
    except Exception:  # noqa: BLE001
        return None
    a = tc.entity(payload, "agent") if status == 200 else None
    return a if isinstance(a, dict) else None


def register(ctx) -> None:
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler(name))
