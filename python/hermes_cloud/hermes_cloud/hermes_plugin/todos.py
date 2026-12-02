"""Todo tools (docs/TIME.md §4, §5.4; docs/AGENTS.md §2, §5): the user's task list (Vixi, Todoist, Google Tasks, To Do).

NOTE the read tool is ``todo_view``, not ``todo_list``: upstream's own plan tool is named ``todo_list`` (tools/todo_tool.py;
the chat UI draws it as the turn's plan), so that name is taken.

Socket routes (sidecar ``time_proxy`` → ``/internal/instance/todos/*``):

    GET  /todos?view&listId&date      todo_view   ({todos, agents: [{id, name, emoji}], suggestionsOpen})
    GET  /todos/lists                 todo_view(include_lists=true)
    POST /todos                       todo_add    (TodoInput + agent: name or id, listName)
    PATCH /todos/:id                  todo_update (same, agent null = back to the user), todo_complete ({done: true|false})
    POST /todos/reorder               todo_update(after / before)  {id, after?, before?}
    DELETE /todos/:id                 todo_delete ({ok, changeId}: the card shows Undo)
    POST /todos/suggestions           todo_suggest (proposals; nothing changes until the user accepts one)
    POST /todos/plan-day              todo_plan_day (a proposal; nothing is written until the user accepts the card)

Who owns a todo: the user (default), this chat's Vixi (``assignee: vixi`` + this session: nothing starts, the chat does
it), or a background owner through ``agent``: a personal agent's name / id, or ``vixi`` for the main Vixi. A background
owner gets no session id, which is what makes control start the work (AGENTS.md §2).
"""
from __future__ import annotations

from typing import Any

from . import time_common as tc

TOOLSET = "hermes_cloud"
VIEWS = ("today", "upcoming", "all", "done", "list")

_TODO_FIELDS: dict[str, Any] = {
    "title": {"type": "string", "description": "What to do, short (e.g. 'Call the bank')."},
    "notes": {"type": "string"},
    "list_id": {"type": "string", "description": "Todo list id (todo_view include_lists=true). Default: the user's default list."},
    "due_date": {"type": "string", "description": "Due day YYYY-MM-DD."},
    "due_at": {"type": "string", "description": "Due time, ISO 8601 with offset (only when a time was said)."},
    "planned_for": {"type": "string", "description": "Put it on the user's Today for this day (YYYY-MM-DD)."},
    "priority": {"type": "integer", "enum": [0, 1, 2, 3], "description": "0 none, 1 low, 2 medium, 3 high."},
    "recurrence": {"type": "string", "description": "Repeats: RRULE, e.g. 'FREQ=WEEKLY;BYDAY=MO'."},
    "parent_id": {"type": "string", "description": "Make it a subtask of this todo."},
    "assignee": {"type": "string", "enum": ["me", "vixi"],
                 "description": "'vixi' when YOU will do it for the user (it shows as 'Vixi is working on it', linked to this chat)."},
    "agent": {"type": "string", "description": (
        "Hand it over to work on in the background: a personal agent's name or id (agent_manage list), or 'vixi' = the "
        "main Vixi, outside this chat. The work starts by itself (planned_for a later day: on that day); the task then "
        "shows its status and result.")},
    "list_name": {"type": "string", "description": "A list by its name instead of list_id (made when there is none)."},
}
_ORDER_FIELDS: dict[str, Any] = {
    "after": {"type": "string", "description": "Reorder: put it right below this todo (id); it moves into that todo's list."},
    "before": {"type": "string", "description": "Reorder: put it right above this todo (id). One of after / before is enough."},
}
SUGGEST_KINDS = ("add", "update", "complete", "delete")
SUGGEST_MAX = 20

SCHEMAS: dict[str, dict[str, Any]] = {
    "todo_view": {
        "name": "todo_view",
        "description": ("Read the user's todos: view 'today' (planned for today + overdue + what Vixi is doing), 'upcoming', "
                        "'all' open, 'done', or 'list' (one list_id). This is the user's real todo list (Vixi, Todoist, "
                        "Google Tasks, Microsoft To Do), not your own step plan (that is todo_list). A todo the AI owns says "
                        "who (agent, or assignee vixi), its status and result; suggestions_open = proposals the user has not "
                        "answered yet."),
        "parameters": {"type": "object", "properties": {
            "view": {"type": "string", "enum": list(VIEWS), "description": "Default today."},
            "list_id": {"type": "string", "description": "With view='list'."},
            "date": {"type": "string", "description": "The day for view='today' (YYYY-MM-DD, default the user's today)."},
            "include_lists": {"type": "boolean", "description": "Also return the user's todo lists (ids + names)."},
        }},
    },
    "todo_add": {
        "name": "todo_add",
        "description": ("Add a todo to the user's list (shows on Calendar → Today on every device). Use for 'add X to my "
                        "todos', 'remind me to buy milk' without a time (with a time, prefer automation_create kind "
                        "reminder). Set planned_for today when the user wants it on today's list. Not for a todo they already have: 'I will do "
                        "the dentist call Monday' or 'push X to Friday' moves the existing one (todo_view, then todo_update); "
                        "never add a duplicate."),
        "parameters": {"type": "object", "properties": _TODO_FIELDS, "required": ["title"]},
    },
    "todo_update": {
        "name": "todo_update",
        "description": ("Change a todo (rename, reschedule, move list, priority, order, owner). Pass only what changes; null "
                        "clears a date; agent null (or \"\") takes it back from the AI to the user. "
                        "Use it when the user says they will do an existing item later ('I'll do it Monday'): move its due "
                        "date, do not tick it and do not add a new one."),
        "parameters": {"type": "object", "properties": {"id": {"type": "string"}, **{
            k: {kk: vv for kk, vv in v.items() if kk != "description"} for k, v in _TODO_FIELDS.items()}, **_ORDER_FIELDS},
            "required": ["id"]},
    },
    "todo_complete": {
        "name": "todo_complete",
        "description": "Tick a todo off (done=false reopens it). A repeating todo creates its next instance.",
        "parameters": {"type": "object", "properties": {
            "id": {"type": "string"}, "done": {"type": "boolean", "description": "Default true."}}, "required": ["id"]},
    },
    "todo_delete": {
        "name": "todo_delete",
        "description": ("Remove a todo the user asked you to remove (its subtasks go with it); the chat shows Undo. A finished "
                        "one is ticked with todo_complete, not deleted. Your own idea to drop one goes through todo_suggest."),
        "parameters": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
    },
    "todo_suggest": {
        "name": "todo_suggest",
        "description": ("Propose changes to the user's todo list without making them: each one shows as a card (what and "
                        "why) the user accepts or dismisses. Use it for YOUR OWN ideas (a task you spotted in an email, a "
                        "stale item to drop, a better date, something an agent could take over). What the user asked for you "
                        "do directly with todo_add / todo_update / todo_complete / todo_delete."),
        "parameters": {"type": "object", "properties": {"suggestions": {
            "type": "array", "minItems": 1, "maxItems": SUGGEST_MAX, "items": {"type": "object", "properties": {
                "kind": {"type": "string", "enum": list(SUGGEST_KINDS),
                         "description": "add = a new todo (title); update / complete / delete = an existing one (id)."},
                "id": {"type": "string", "description": "The todo, for update / complete / delete."},
                "title": {"type": "string"}, "notes": {"type": "string"},
                "due_date": {"type": "string", "description": "YYYY-MM-DD."},
                "planned_for": {"type": "string", "description": "YYYY-MM-DD."},
                "priority": {"type": "integer", "enum": [0, 1, 2, 3]},
                "agent": {"type": "string", "description": "Propose that this agent (name or id) does it."},
                "reason": {"type": "string", "description": "One short line the user reads: why."},
            }, "required": ["kind", "reason"]}}}, "required": ["suggestions"]},
    },
    "todo_plan_day": {
        "name": "todo_plan_day",
        "description": ("Propose time blocks for the user's todos in the free time of a day (their calendar is respected). "
                        "Nothing is booked: the chat shows a plan card the user accepts or adjusts. Use for 'plan my day'."),
        "parameters": {"type": "object", "properties": {
            "date": {"type": "string", "description": "YYYY-MM-DD (default the user's today)."},
            "todo_ids": {"type": "array", "items": {"type": "string"}, "maxItems": 50,
                         "description": "Only these todos (default: today's open ones)."},
        }},
    },
}
NAMES = tuple(SCHEMAS)


def _today() -> str:
    return tc.local_now().date().isoformat()


def _priority(v: Any) -> int | None:
    if v is None:
        return None
    try:
        pr = int(v)
    except (TypeError, ValueError):
        raise tc.ToolArgError("priority must be 0..3") from None
    if pr not in (0, 1, 2, 3):
        raise tc.ToolArgError("priority must be 0..3")
    return pr


def _agent_ref(p: dict[str, Any]) -> str:
    v = p.get("agent")
    return v.strip() if isinstance(v, str) else ""


def _owner(p: dict[str, Any], body: dict[str, Any], *, partial: bool) -> None:
    """``agent`` → the body: a personal agent (control resolves its name or id), ``vixi`` (the main Vixi, in the
    background) or, on an update, null / "" (back to the user)."""
    if "agent" not in p:
        return
    ref = _agent_ref(p)
    if not ref:
        if partial:
            body["agent"] = None
            body.setdefault("assignee", "me")
        return
    if ref.lower() == "vixi":
        body["assignee"] = "vixi"
        if partial:
            body["agent"] = None
        return
    body["agent"] = ref[:80]
    body.pop("assignee", None)   # an agent's task is the AI's: control sets the assignee


def todo_body(p: dict[str, Any], *, partial: bool) -> dict[str, Any]:
    list_id = tc.text(p.get("list_id"), "list_id", 80)
    body: dict[str, Any] = {
        "title": tc.text(p.get("title"), "title", 500, required=not partial),
        "notes": tc.text(p.get("notes"), "notes", 10000), "listId": list_id,
        "listName": None if list_id else tc.text(p.get("list_name"), "list_name", 120),
        "dueDate": tc.date(p.get("due_date"), "due_date"), "dueAt": tc.iso(p.get("due_at"), "due_at"),
        "plannedFor": tc.date(p.get("planned_for"), "planned_for"),
        "recurrence": tc.text(p.get("recurrence"), "recurrence", 500), "parentId": tc.text(p.get("parent_id"), "parent_id", 80),
        "assignee": tc.enum(p.get("assignee"), "assignee", ("me", "vixi")), "priority": _priority(p.get("priority")),
    }
    out = tc.drop_none(body)
    if partial:  # an explicit null clears a date
        for arg, key in (("due_date", "dueDate"), ("due_at", "dueAt"), ("planned_for", "plannedFor")):
            if arg in p and p[arg] is None:
                out[key] = None
    _owner(p, out, partial=partial)
    return out


def _link_chat(p: dict[str, Any], body: dict[str, Any], sid: Any) -> None:
    """``assignee: vixi`` without ``agent`` = this chat's Vixi does it: the todo carries the chat's session, so control
    starts no background run for it. With ``agent`` there is no session and control starts the owner's work."""
    if body.get("assignee") == "vixi" and not _agent_ref(p) and sid:
        body["sessionId"] = tc.attribution(sid).get("vixi_session") or str(sid)


def _todo_result(payload: Any, verb: str) -> dict[str, Any]:
    t = tc.todo_brief(tc.entity(payload, "todo"))
    return {"ok": True, verb: True, "todo": t,
            "card": tc.drop_none({"kind": "todo", "id": t.get("id"), "changeId": tc.change_id(payload)})}


def _handed(p: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
    """Control resolves ``agent``. A todo that comes back without an agent was saved but not handed over: say so, so
    the model never reports a hand-over that did not happen."""
    ref = _agent_ref(p)
    if ref and ref.lower() != "vixi" and res.get("ok") and not (res.get("todo") or {}).get("agent"):
        res["note"] = f"Saved, but NOT handed to {ref[:80]}: the task has no agent. Tell the user; do not say it was handed over."
    return res


def _view(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    view = tc.enum(p.get("view"), "view", VIEWS, "today")
    list_id = tc.text(p.get("list_id"), "list_id", 80)
    if view == "list" and not list_id:
        raise tc.ToolArgError("view 'list' needs list_id", "todo_view(include_lists=true) lists them.")
    q = {"view": view, "listId": list_id, "date": tc.date(p.get("date"), "date") or (_today() if view == "today" else None)}
    status, payload = tc.call("GET", "/todos", query=q, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    d = payload if isinstance(payload, dict) else {}
    names = {str(a["id"]): str(a.get("name") or a["id"]) for a in d.get("agents") or [] if isinstance(a, dict) and a.get("id")}
    todos = [tc.todo_brief(t, names) for t in tc.items(payload, "todos")]
    res: dict[str, Any] = {"ok": True, "view": view, "date": q.get("date"), "todos": todos,
                           "card": tc.drop_none({"kind": "todos", "view": view, "listId": list_id})}
    if isinstance(d.get("suggestionsOpen"), int):
        res["suggestions_open"] = int(d["suggestionsOpen"])
    if p.get("include_lists"):
        st, lp = tc.call("GET", "/todos/lists", session_id=sid)
        if st == 200:
            res["lists"] = [tc.drop_none({"id": x.get("id"), "name": x.get("name"), "provider": x.get("provider"),
                                          "default": x.get("isDefault") or None})
                            for x in tc.items(lp, "lists") if isinstance(x, dict)]
    if not todos:
        res["note"] = "Nothing here."
    return res


def _add(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    body = todo_body(p, partial=False)
    _link_chat(p, body, sid)
    status, payload = tc.call("POST", "/todos", body, session_id=sid)
    return tc.from_response(status, payload) or _handed(p, _todo_result(payload, "added"))


def _update(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    tid = tc.seg(p.get("id"))
    body = todo_body(p, partial=True)
    order = tc.drop_none({"after": tc.text(p.get("after"), "after", 80), "before": tc.text(p.get("before"), "before", 80)})
    if not body and not order:
        raise tc.ToolArgError("nothing to change")
    res: dict[str, Any] | None = None
    if body:
        _link_chat(p, body, sid)
        status, payload = tc.call("PATCH", f"/todos/{tid}", body, session_id=sid)
        if (err := tc.from_response(status, payload)) is not None:
            return err
        res = _todo_result(payload, "updated")
    if order:   # control: the todo lands between `after` (the one above it) and `before` (the one below it)
        status, payload = tc.call("POST", "/todos/reorder", {"id": str(p.get("id")).strip()[:80], **order}, session_id=sid)
        if (err := tc.from_response(status, payload)) is not None:
            if res is not None:
                err["note"] = "The other changes were saved; only the new position was not."
                err["card"] = res["card"]
            return err
        moved = _todo_result(payload, "updated")
        if res is not None and res["card"].get("changeId"):   # Undo belongs to the field change (a move has none)
            moved["card"]["changeId"] = res["card"]["changeId"]
        res = {**moved, "moved": True}
    return _handed(p, res)


def _complete(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    tid = tc.seg(p.get("id"))
    done = p.get("done") if isinstance(p.get("done"), bool) else True
    status, payload = tc.call("PATCH", f"/todos/{tid}", {"done": done}, session_id=sid)
    return tc.from_response(status, payload) or _todo_result(payload, "completed" if done else "reopened")


def _delete(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    tid = tc.seg(p.get("id"))
    status, payload = tc.call("DELETE", f"/todos/{tid}", session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    raw = str(p.get("id")).strip()
    return {"ok": True, "deleted": True, "id": raw,
            "card": tc.drop_none({"kind": "todo", "id": raw, "changeId": tc.change_id(payload), "deleted": True})}


def suggestion(s: Any, i: int) -> dict[str, Any]:
    """One model suggestion → control's TodoSuggestionInput ({kind, todoId?, fields?, agent?, reason})."""
    at = f"suggestions[{i}]"
    if not isinstance(s, dict):
        raise tc.ToolArgError(f"{at} must be an object {{kind, reason, ...}}")
    kind = tc.enum(s.get("kind"), f"{at}.kind", SUGGEST_KINDS)
    if not kind:
        raise tc.ToolArgError(f"{at}.kind is required: {', '.join(SUGGEST_KINDS)}")
    reason = tc.text(s.get("reason"), "reason", 300)
    if not reason:
        raise tc.ToolArgError(f"{at}.reason is required (one short line the user reads: why)")
    todo_id = tc.text(s.get("id"), "id", 80)
    if kind != "add" and not todo_id:
        raise tc.ToolArgError(f"{at}: a {kind} suggestion needs id", "todo_view lists the ids.")
    out: dict[str, Any] = {"kind": kind, "todoId": todo_id if kind != "add" else None, "reason": reason}
    if kind in ("add", "update"):
        fields = tc.drop_none({
            "title": tc.text(s.get("title"), "title", 500), "notes": tc.text(s.get("notes"), "notes", 10000),
            "dueDate": tc.date(s.get("due_date"), "due_date"), "plannedFor": tc.date(s.get("planned_for"), "planned_for"),
            "priority": _priority(s.get("priority"))})
        if kind == "update":   # an explicit null proposes clearing the date
            for arg, key in (("due_date", "dueDate"), ("planned_for", "plannedFor")):
                if arg in s and s[arg] is None:
                    fields[key] = None
        out["agent"] = tc.text(s.get("agent"), "agent", 80)
        if kind == "add" and not fields.get("title"):
            raise tc.ToolArgError(f"{at}: an add suggestion needs title")
        if kind == "update" and not fields and not out["agent"]:
            raise tc.ToolArgError(f"{at}: an update suggestion needs what changes (title, notes, due_date, planned_for, "
                                  "priority or agent)")
        out["fields"] = fields or None
    return tc.drop_none(out)


def _suggest(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    raw = p.get("suggestions")
    if not isinstance(raw, list) or not 1 <= len(raw) <= SUGGEST_MAX:
        raise tc.ToolArgError(f"suggestions must be a list of 1 to {SUGGEST_MAX} items")
    body = {"suggestions": [suggestion(s, i) for i, s in enumerate(raw)]}
    status, payload = tc.call("POST", "/todos/suggestions", body, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    d = payload if isinstance(payload, dict) else {}
    ids = [str(x["id"]) for x in tc.items(payload, "suggestions") if isinstance(x, dict) and x.get("id")]
    dropped = d.get("dropped") if isinstance(d.get("dropped"), int) else max(0, len(raw) - len(ids))
    res: dict[str, Any] = {"ok": True, "suggested": len(ids)}
    note = "Nothing changed yet: the user accepts or dismisses each one. Say in one line what you proposed."
    if dropped:
        res["dropped"] = dropped
        note = f"{dropped} left out (already suggested, or its todo is gone). " + (note if ids else "Nothing new to show.")
    if ids:
        res["card"] = {"kind": "todo_suggestions", "ids": ids}
    return {**res, "note": note}


def _plan_day(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    day = tc.date(p.get("date"), "date") or _today()
    ids = [str(x)[:80] for x in p.get("todo_ids") or [] if str(x).strip()][:50] if isinstance(p.get("todo_ids"), list) else None
    body = tc.drop_none({"date": day, "todoIds": ids or None})
    status, payload = tc.call("POST", "/todos/plan-day", body, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    prop = tc.entity(payload, "proposal") if isinstance(payload, dict) else {}
    blocks = [tc.drop_none({"todoId": b.get("todoId"), "title": b.get("title"), "start": b.get("start"), "end": b.get("end")})
              for b in tc.items(prop, "blocks") if isinstance(b, dict)]
    return {"ok": True, "date": day, "blocks": blocks, "unplaced": (prop or {}).get("unplaced") or [],
            "card": {"kind": "plan_day", "date": day},
            "note": "Proposal only: the user accepts it on the card. Tell them in one line what you planned."}


HANDLERS = {"todo_view": _view, "todo_add": _add, "todo_update": _update, "todo_complete": _complete,
            "todo_delete": _delete, "todo_suggest": _suggest, "todo_plan_day": _plan_day}


def handler(name: str):
    fn = HANDLERS[name]

    def h(params, **kwargs):
        return tc.run(fn, params, kwargs)
    return h


def register(ctx) -> None:
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler(name))
