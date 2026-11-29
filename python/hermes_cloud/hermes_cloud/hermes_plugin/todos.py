"""Todo tools (docs/TIME.md §4, §5.4): the user's Today list and todo lists (Vixi, Todoist, Google Tasks, To Do).

NOTE the read tool is ``todo_view``, not ``todo_list``: upstream's own plan tool is named ``todo_list`` (tools/todo_tool.py;
the chat UI draws it as the turn's plan), so that name is taken.

Socket routes (sidecar ``time_proxy`` → ``/internal/instance/todos/*``):

    GET  /todos?view&listId&date      todo_view
    GET  /todos/lists                 todo_view(include_lists=true)
    POST /todos                       todo_add
    PATCH /todos/:id                  todo_update, todo_complete ({done: true|false})
    POST /todos/plan-day              todo_plan_day (a proposal; nothing is written until the user accepts the card)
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
}

SCHEMAS: dict[str, dict[str, Any]] = {
    "todo_view": {
        "name": "todo_view",
        "description": ("Read the user's todos: view 'today' (planned for today + overdue + what Vixi is doing), 'upcoming', "
                        "'all' open, 'done', or 'list' (one list_id). This is the user's real todo list (Vixi, Todoist, "
                        "Google Tasks, Microsoft To Do), not your own step plan (that is todo_list)."),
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
        "description": ("Change a todo (rename, reschedule, move list, priority). Pass only what changes; null clears a date. "
                        "Use it when the user says they will do an existing item later ('I'll do it Monday'): move its due "
                        "date, do not tick it and do not add a new one."),
        "parameters": {"type": "object", "properties": {"id": {"type": "string"}, **{
            k: {kk: vv for kk, vv in v.items() if kk != "description"} for k, v in _TODO_FIELDS.items()}}, "required": ["id"]},
    },
    "todo_complete": {
        "name": "todo_complete",
        "description": "Tick a todo off (done=false reopens it). A repeating todo creates its next instance.",
        "parameters": {"type": "object", "properties": {
            "id": {"type": "string"}, "done": {"type": "boolean", "description": "Default true."}}, "required": ["id"]},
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


def todo_body(p: dict[str, Any], *, partial: bool) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": tc.text(p.get("title"), "title", 500, required=not partial),
        "notes": tc.text(p.get("notes"), "notes", 10000), "listId": tc.text(p.get("list_id"), "list_id", 80),
        "dueDate": tc.date(p.get("due_date"), "due_date"), "dueAt": tc.iso(p.get("due_at"), "due_at"),
        "plannedFor": tc.date(p.get("planned_for"), "planned_for"),
        "recurrence": tc.text(p.get("recurrence"), "recurrence", 500), "parentId": tc.text(p.get("parent_id"), "parent_id", 80),
        "assignee": tc.enum(p.get("assignee"), "assignee", ("me", "vixi")),
    }
    if p.get("priority") is not None:
        try:
            pr = int(p["priority"])
        except (TypeError, ValueError):
            raise tc.ToolArgError("priority must be 0..3") from None
        if pr not in (0, 1, 2, 3):
            raise tc.ToolArgError("priority must be 0..3")
        body["priority"] = pr
    out = tc.drop_none(body)
    if partial:  # an explicit null clears a date
        for arg, key in (("due_date", "dueDate"), ("due_at", "dueAt"), ("planned_for", "plannedFor")):
            if arg in p and p[arg] is None:
                out[key] = None
    return out


def _todo_result(payload: Any, verb: str) -> dict[str, Any]:
    t = tc.todo_brief(tc.entity(payload, "todo"))
    return {"ok": True, verb: True, "todo": t,
            "card": tc.drop_none({"kind": "todo", "id": t.get("id"), "changeId": tc.change_id(payload)})}


def _view(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    view = tc.enum(p.get("view"), "view", VIEWS, "today")
    list_id = tc.text(p.get("list_id"), "list_id", 80)
    if view == "list" and not list_id:
        raise tc.ToolArgError("view 'list' needs list_id", "todo_view(include_lists=true) lists them.")
    q = {"view": view, "listId": list_id, "date": tc.date(p.get("date"), "date") or (_today() if view == "today" else None)}
    status, payload = tc.call("GET", "/todos", query=q, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    todos = [tc.todo_brief(t) for t in tc.items(payload, "todos")]
    res: dict[str, Any] = {"ok": True, "view": view, "date": q.get("date"), "todos": todos,
                           "card": tc.drop_none({"kind": "todos", "view": view, "listId": list_id})}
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
    if body.get("assignee") == "vixi" and sid:
        body["sessionId"] = tc.attribution(sid).get("vixi_session") or str(sid)
    status, payload = tc.call("POST", "/todos", body, session_id=sid)
    return tc.from_response(status, payload) or _todo_result(payload, "added")


def _update(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    tid = tc.seg(p.get("id"))
    body = todo_body(p, partial=True)
    if not body:
        raise tc.ToolArgError("nothing to change")
    status, payload = tc.call("PATCH", f"/todos/{tid}", body, session_id=sid)
    return tc.from_response(status, payload) or _todo_result(payload, "updated")


def _complete(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    tid = tc.seg(p.get("id"))
    done = p.get("done") if isinstance(p.get("done"), bool) else True
    status, payload = tc.call("PATCH", f"/todos/{tid}", {"done": done}, session_id=sid)
    return tc.from_response(status, payload) or _todo_result(payload, "completed" if done else "reopened")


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
            "todo_plan_day": _plan_day}


def handler(name: str):
    fn = HANDLERS[name]

    def h(params, **kwargs):
        return tc.run(fn, params, kwargs)
    return h


def register(ctx) -> None:
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler(name))
