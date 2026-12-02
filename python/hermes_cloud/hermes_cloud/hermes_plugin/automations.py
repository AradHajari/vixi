"""Automation tools (docs/TIME.md §5): scheduled and conditional reminders / AI tasks, stored and fired by control.

Replaces upstream ``cronjob_manage`` for the model (schedule.py keeps a shim for legacy calls). Socket routes (sidecar
``time_proxy`` → ``/internal/instance/automations/*``):

    POST   /automations                  automation_create   (AutomationInput + agent: a personal agent's name or id)
    GET    /automations?state&kind       automation_list
    GET    /automations/:id              (time_approvals: run history before a delete)
    PATCH  /automations/:id              automation_update   (AutomationPatch + agent; null detaches)
    POST   /automations/:id/pause|resume automation_pause / automation_resume
    DELETE /automations/:id              automation_delete
    POST   /automations/:id/run          automation_run_now
    POST   /automations/:id/cancel       automation_cancel   (every live run)
    POST   /automations/:id/runs/:runId/cancel  automation_cancel(run_id)
    POST   /automations/:id/test         automation_test(id)
    POST   /automations/test             automation_test(trigger)  {trigger}
"""
from __future__ import annotations

import os
import re
from typing import Any

from . import time_common as tc

TOOLSET = "hermes_cloud"
KINDS = ("reminder", "agent", "run_spec")
TIME_TRIGGERS = ("at", "every", "cron", "rrule")
EVENT_TRIGGERS = ("calendar_relative", "calendar_change", "email", "todo", "web_change", "webhook", "connection_event",
                  "location", "device", "smart")
TRIGGER_TYPES = TIME_TRIGGERS + EVENT_TRIGGERS
DELIVER = ("app", "telegram", "whatsapp", "email")
STATES = ("active", "paused", "done", "error")
_CRON = re.compile(r"^\S+(\s+\S+){4}$")

TRIGGER_DOC = (
    "When it runs. {type, ...fields}. Time: "
    "{type:'at', at:'2026-11-05T09:00:00-05:00'} once; {type:'every', minutes:120}; {type:'cron', cron:'0 8 * * 1-5'} "
    "(5 fields, in tz); {type:'rrule', rrule:'FREQ=MONTHLY;BYMONTHDAY=1', dtstart:ISO}. Conditions: "
    "{type:'calendar_relative', offsetMin:-15, filter:{titleContains?, externalAttendees?, hasVideo?, calendarIds?}} "
    "(15 min before matching events); {type:'calendar_change', on:['invited'|'created'|'updated'|'cancelled']}; "
    "{type:'email', from?, subjectContains?, query?, hasAttachment?}; {type:'todo', on:'due'|'overdue'|'completed'|'added'}; "
    "{type:'web_change', url, contains? | priceBelow? | selector?, everyMin?}; {type:'webhook'}; "
    "{type:'connection_event', connection:'github', event:'pull_request.opened'}; "
    "{type:'location', place:{name,lat,lng,radiusM?}, on:'arrive'|'leave'}; {type:'device', on:'online'|'offline'|'idle'}; "
    "{type:'smart', condition:'my flight is delayed', source:{kind:'url'|'connection'|'search', url?|connection+path?|query?}, everyMin?}. "
    "Any trigger may add tz (IANA; default the user's) and activeHours {start:'08:00', end:'22:00'}.")

_TRIGGER = {"type": "object", "description": TRIGGER_DOC,
            "properties": {"type": {"type": "string", "enum": list(TRIGGER_TYPES)}}, "required": ["type"]}
_TRIGGER_REF = {"type": "object", "description": "Same shape as automation_create's trigger.",
                "properties": {"type": {"type": "string", "enum": list(TRIGGER_TYPES)}}, "required": ["type"]}
_RUN_SPEC = {"type": "object", "description": "kind run_spec: a team run. {goal, members:[{goal, node?}], budget_usd?}",
             "properties": {"goal": {"type": "string"}, "members": {"type": "array", "items": {"type": "object", "properties": {
                 "goal": {"type": "string"}, "node": {"type": "string"}}}}, "budget_usd": {"type": "number"}}}
_FIELDS: dict[str, Any] = {
    "name": {"type": "string", "description": "Short name the user sees (e.g. 'Morning inbox summary')."},
    "kind": {"type": "string", "enum": list(KINDS), "description": (
        "reminder = just notify the user with `text` (instant, no AI run). agent = Vixi runs `prompt` in a fresh chat "
        "and reports. run_spec = start a team run (`run_spec`).")},
    "trigger": _TRIGGER,
    "text": {"type": "string", "description": "kind reminder: the notification text, e.g. 'Call mom'."},
    "prompt": {"type": "string", "description": (
        "kind agent: complete, self-contained instructions (the run has no chat history). The run is "
        "already told to reply [SILENT] when there is nothing worth telling the user.")},
    "run_spec": _RUN_SPEC,
    "skills": {"type": "array", "items": {"type": "string"}, "maxItems": 20, "description": "Skills the run loads first."},
    "continuity": {"type": "boolean", "description": "Each run sees the previous run's summary (digests, 'only new items')."},
    "deliver": {"type": "string", "enum": list(DELIVER), "description": "Where results go (default: where the user is talking now)."},
    "node": {"type": "string", "description": "Run on this computer of the user's (nodes_list) for computer tasks."},
    "show_on_calendar": {"type": "boolean", "description": "Show its times on the user's calendar (AI tasks layer)."},
    "max_runs": {"type": "integer", "minimum": 1, "description": "Stop after this many runs (1 = 'until it happens once')."},
    "ends_at": {"type": "string", "description": "Stop after this time (ISO with offset)."},
    "cooldown_min": {"type": "integer", "minimum": 0, "description": "Conditions: minimum minutes between runs."},
    "daily_cap": {"type": "integer", "minimum": 1, "description": "Conditions: at most this many runs a day."},
    "catch_up": {"type": "boolean", "description": (
        "Runs missed while Vixi was unavailable: true = run once when back, false = skip them. Omit for the default "
        "(run once when back; a one-time run up to 12 h late, a before-meeting run only until the meeting starts).")},
    "icon": {"type": "string", "description": "One emoji."},
    "agent": {"type": "string", "description": (
        "Make it a routine of this personal agent (name or id, agent_manage list): its runs use the agent's role, "
        "instructions and notes.")},
}

SCHEMAS: dict[str, dict[str, Any]] = {
    "automation_create": {
        "name": "automation_create",
        "description": (
            "Schedule something for the user: a reminder at a time, a recurring AI task ('every weekday 8am summarise my "
            "inbox'), or a task that runs when something happens (an email arrives, 15 min before meetings, a price drops, "
            "a webhook). Control stores and fires it even while this computer sleeps; the user sees it under Automations. "
            "Not for coming back to finish your own work in THIS chat later ('continue in 2 hours'): that is wake_me, which "
            "keeps this chat's history and plan; an automation's AI run starts in a new chat without them. "
            f"Times: ISO with offset / cron in the user's time zone, counted from {tc.CURRENT_TIME}. "
            "Use automation_test first when unsure. "
            "Plan limits (offer only what the plan allows, never an option it will refuse): Free = at most 5 active automations, "
            "nothing that repeats more often than every 60 minutes, checks at most hourly, 200 AI runs a month; paid = 50 active, "
            "every 5 minutes at the shortest. For 'every minute' on Free offer hourly or upgrading, not every minute. "
            "Confirm what and when in one line afterwards."),
        "parameters": {"type": "object", "properties": _FIELDS, "required": ["name", "kind", "trigger"]},
    },
    "automation_list": {
        "name": "automation_list",
        "description": "List the user's automations (reminders, scheduled and conditional AI tasks) with next run and last status.",
        "parameters": {"type": "object", "properties": {
            "state": {"type": "string", "enum": list(STATES)}, "kind": {"type": "string", "enum": list(KINDS)}}},
    },
    "automation_update": {
        "name": "automation_update",
        "description": ("Change an automation (name, trigger, instructions, delivery, limits, its agent). Pass only what "
                        "changes; agent null (or \"\") takes it away from its agent."),
        "parameters": {"type": "object", "properties": {"id": {"type": "string"}, **{
            k: (_TRIGGER_REF if k == "trigger" else {kk: vv for kk, vv in v.items() if kk != "description"} if k not in ("prompt", "text") else v)
            for k, v in _FIELDS.items() if k != "kind"}}, "required": ["id"]},
    },
    "automation_pause": {"name": "automation_pause", "description": "Pause an automation (keeps it; resume later).",
                         "parameters": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]}},
    "automation_resume": {"name": "automation_resume", "description": "Resume a paused automation (it runs on its schedule again).",
                          "parameters": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]}},
    "automation_delete": {"name": "automation_delete",
                          "description": "Delete an automation for good (its run history goes too). Prefer pause when unsure.",
                          "parameters": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]}},
    "automation_run_now": {"name": "automation_run_now", "description": (
        "Run an automation once right now. Its schedule is unchanged and a one-time automation still runs at its time."),
                           "parameters": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]}},
    "automation_cancel": {"name": "automation_cancel", "description": (
        "Stop an automation's run that is in progress (the AI task and any team run it started). The schedule is "
        "unchanged; nothing to stop is not an error. Pass run_id to stop one run, else every live run is stopped."),
                          "parameters": {"type": "object", "properties": {"id": {"type": "string"}, "run_id": {"type": "string"}},
                                         "required": ["id"]}},
    "automation_test": {
        "name": "automation_test",
        "description": ("Dry run a trigger without saving: the next 5 run times for a schedule, or what a condition would have "
                        "matched recently (e.g. 'would match these 3 emails'). Pass `trigger`, or `id` of a saved automation."),
        "parameters": {"type": "object", "properties": {"trigger": _TRIGGER_REF, "id": {"type": "string"}}},
    },
}
NAMES = tuple(SCHEMAS)


# ----------------------------------------------------------------------------------------------- argument mapping
def _session_platform() -> str:
    try:
        from gateway.session_context import get_session_env  # type: ignore  # noqa: PLC0415
        return (get_session_env("HERMES_SESSION_PLATFORM", "") or "").strip().lower()
    except Exception:  # noqa: BLE001
        return (os.environ.get("HERMES_SESSION_PLATFORM") or "").strip().lower()


def default_deliver() -> str:
    """Results go where the user talks to Vixi now: their Telegram / WhatsApp chat, else the app."""
    plat = _session_platform()
    return plat if plat in ("telegram", "whatsapp") else "app"


def trigger(v: Any, *, tz: str | None = None) -> dict[str, Any]:
    """Light validation of the contract's Trigger union (control validates fully with zod); fills tz."""
    if not isinstance(v, dict):
        raise tc.ToolArgError("trigger must be an object {type, ...}", TRIGGER_DOC[:300])
    t = {k: val for k, val in v.items() if val is not None}
    typ = str(t.get("type") or "").strip()
    if typ not in TRIGGER_TYPES:
        raise tc.ToolArgError(f"trigger.type must be one of {', '.join(TRIGGER_TYPES)}")
    t["type"] = typ
    if typ == "at":
        t["at"] = tc.iso(t.get("at"), "trigger.at", required=True)
    elif typ == "every":
        try:
            t["minutes"] = int(t.get("minutes"))
        except (TypeError, ValueError):
            raise tc.ToolArgError("trigger every needs minutes (integer)") from None
        if t["minutes"] < 1:
            raise tc.ToolArgError("trigger.minutes must be ≥ 1")
        if t.get("startAt"):
            t["startAt"] = tc.iso(t["startAt"], "trigger.startAt")
    elif typ == "cron":
        cron = str(t.get("cron") or "").strip()
        if not _CRON.match(cron):
            raise tc.ToolArgError("trigger.cron must have 5 fields, e.g. '0 8 * * 1-5'")
        t["cron"] = cron
    elif typ == "rrule":
        rr = str(t.get("rrule") or "").strip()
        if not rr:
            raise tc.ToolArgError("trigger.rrule is required, e.g. 'FREQ=WEEKLY;BYDAY=FR'")
        t["rrule"] = rr
        t["dtstart"] = tc.iso(t.get("dtstart"), "trigger.dtstart", required=True)
    elif typ == "calendar_relative":
        try:
            t["offsetMin"] = int(t.get("offsetMin", t.get("offset_min")))
        except (TypeError, ValueError):
            raise tc.ToolArgError("calendar_relative needs offsetMin (negative = before the event)") from None
        t.pop("offset_min", None)
    elif typ == "calendar_change":
        on = t.get("on")
        t["on"] = on if isinstance(on, list) else [on] if on else []
        if not t["on"]:
            raise tc.ToolArgError("calendar_change needs on: ['created'|'updated'|'cancelled'|'invited']")
    elif typ in ("todo", "location", "device") and not t.get("on"):
        raise tc.ToolArgError(f"trigger {typ} needs `on`")
    elif typ == "web_change" and not str(t.get("url") or "").startswith(("http://", "https://")):
        raise tc.ToolArgError("web_change needs an http(s) url")
    elif typ == "smart" and (not t.get("condition") or not isinstance(t.get("source"), dict)):
        raise tc.ToolArgError("smart needs condition and source {kind:'url'|'connection'|'search', ...}")
    elif typ == "connection_event" and not (t.get("connection") and t.get("event")):
        raise tc.ToolArgError("connection_event needs connection and event")
    if "filter" in t and not isinstance(t["filter"], dict):
        raise tc.ToolArgError("trigger.filter must be an object")
    if typ in ("calendar_relative", "calendar_change"):
        t.setdefault("filter", {})
    if not t.get("tz") and tz:
        t["tz"] = tz
    return t


def action(p: dict[str, Any], kind: str | None, *, partial: bool) -> dict[str, Any]:
    a: dict[str, Any] = {
        "text": tc.text(p.get("text"), "text", 1000), "prompt": tc.text(p.get("prompt"), "prompt", 20000),
        "skills": [str(s)[:120] for s in p["skills"][:20]] if isinstance(p.get("skills"), list) else None,
        "continuity": p.get("continuity") if isinstance(p.get("continuity"), bool) else None,
        "deliver": tc.enum(p.get("deliver"), "deliver", DELIVER, None if partial else default_deliver()),
        "node": tc.text(p.get("node"), "node", 120),
    }
    rs = p.get("run_spec")
    if rs is not None:
        if not isinstance(rs, dict) or not str(rs.get("goal") or "").strip():
            raise tc.ToolArgError("run_spec needs a goal")
        members = [tc.drop_none({"goal": str(m.get("goal") or "")[:4000], "node": m.get("node")})
                   for m in (rs.get("members") or []) if isinstance(m, dict)][:10]
        a["runSpec"] = tc.drop_none({"goal": str(rs["goal"])[:8000], "members": members,
                                     "budget_usd": rs.get("budget_usd") if isinstance(rs.get("budget_usd"), (int, float)) else None})
    out = tc.drop_none(a)
    if not partial:
        if kind == "reminder" and not out.get("text"):
            if out.get("prompt"):
                out["text"] = out.pop("prompt")[:1000]
            else:
                raise tc.ToolArgError("a reminder needs text (what to tell the user)")
        if kind == "agent" and not out.get("prompt"):
            raise tc.ToolArgError("an agent automation needs prompt (self-contained instructions)")
        if kind == "run_spec" and not out.get("runSpec"):
            raise tc.ToolArgError("kind run_spec needs run_spec {goal, members}")
    return out


def automation_body(p: dict[str, Any], *, partial: bool) -> dict[str, Any]:
    kind = None if partial else tc.enum(p.get("kind"), "kind", KINDS)
    if not partial and not kind:
        raise tc.ToolArgError("kind is required: reminder, agent or run_spec")
    body: dict[str, Any] = {
        "name": tc.text(p.get("name"), "name", 120, required=not partial),
        "icon": tc.text(p.get("icon"), "icon", 40), "kind": kind,
        "trigger": trigger(p["trigger"], tz=tc.tz_name()) if p.get("trigger") is not None else None,
        "showOnCalendar": p.get("show_on_calendar") if isinstance(p.get("show_on_calendar"), bool) else None,
        "endsAt": tc.iso(p.get("ends_at"), "ends_at"),
    }
    if isinstance(p.get("catch_up"), bool):
        body["catchUp"] = p["catch_up"]
    for arg, key in (("max_runs", "maxRuns"), ("cooldown_min", "cooldownMin"), ("daily_cap", "dailyCap")):
        if p.get(arg) is not None:
            try:
                body[key] = int(p[arg])
            except (TypeError, ValueError):
                raise tc.ToolArgError(f"{arg} must be an integer") from None
    if not partial and body["trigger"] is None:
        raise tc.ToolArgError("trigger is required", TRIGGER_DOC[:300])
    act = action(p, kind, partial=partial)
    if act or not partial:
        body["action"] = act
    out = tc.drop_none(body)
    if "agent" in p:   # a routine of that personal agent (control resolves the name or id); null on an update detaches
        ref = p["agent"].strip()[:80] if isinstance(p["agent"], str) else ""
        if ref:
            out["agent"] = ref
        elif partial:
            out["agent"] = None
    return out


def _result(payload: Any, verb: str) -> dict[str, Any]:
    raw = tc.entity(payload, "automation")
    a = tc.automation_brief(raw)
    res: dict[str, Any] = {"ok": True, verb: True, "automation": a,
                           "card": tc.drop_none({"kind": "automation", "id": a.get("id"), "changeId": tc.change_id(payload)})}
    nxt = (raw or {}).get("nextRuns") if isinstance(raw, dict) else None
    if isinstance(nxt, list) and nxt:
        res["nextRuns"] = nxt[:3]
    if isinstance(raw, dict) and raw.get("webhookUrl"):
        res["webhookUrl"] = raw["webhookUrl"]
    return res


# ----------------------------------------------------------------------------------------------- handlers
def _chat_mode(sid: Any) -> str | None:
    """The approval mode of the chat (its root chat for a helper) the automation is made in; None when unknown."""
    try:
        from . import approvals  # noqa: PLC0415
        return approvals.effective_mode(str(sid)) if sid else None
    except Exception:  # noqa: BLE001
        return None


def create(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    body = automation_body(p, partial=False)
    # Its runs use this chat's mode, so an automation made in an Auto chat is not tightened by the default (QA-015). Set
    # here from the chat's real state, never from the model's arguments.
    mode = _chat_mode(sid)
    if mode and isinstance(body.get("action"), dict):
        body["action"] = {**body["action"], "mode": mode}
    status, payload = tc.call("POST", "/automations", body, session_id=sid)
    return tc.from_response(status, payload) or _result(payload, "created")


def _list(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    q = {"state": tc.enum(p.get("state"), "state", STATES), "kind": tc.enum(p.get("kind"), "kind", KINDS)}
    status, payload = tc.call("GET", "/automations", query=q, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    lst = [tc.automation_brief(a) for a in tc.items(payload, "automations")]
    res: dict[str, Any] = {"ok": True, "automations": lst, "card": {"kind": "automations"}}
    if not lst:
        res["note"] = "No automations yet."
    return res


def update(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    aid = tc.seg(p.get("id"))
    body = automation_body(p, partial=True)
    if not body:
        raise tc.ToolArgError("nothing to change")
    status, payload = tc.call("PATCH", f"/automations/{aid}", body, session_id=sid)
    return tc.from_response(status, payload) or _result(payload, "updated")


def _verb(verb: str, path: str):
    def fn(p: dict[str, Any], sid: Any) -> dict[str, Any]:
        aid = tc.seg(p.get("id"))
        status, payload = tc.call("POST", f"/automations/{aid}/{path}", {}, session_id=sid)
        if (err := tc.from_response(status, payload)) is not None:
            return err
        if verb == "started":
            run = tc.entity(payload, "run") if isinstance(payload, dict) else {}
            return {"ok": True, "started": True, "id": p.get("id"), "runId": (run or {}).get("id"),
                    "card": {"kind": "automation", "id": p.get("id")}}
        return _result(payload, verb)
    return fn


def delete(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    aid = tc.seg(p.get("id"))
    status, payload = tc.call("DELETE", f"/automations/{aid}", session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    return {"ok": True, "deleted": True, "id": p.get("id"),
            "card": tc.drop_none({"kind": "automation", "id": p.get("id"), "deleted": True, "changeId": tc.change_id(payload)})}


def cancel(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    aid = tc.seg(p.get("id"))
    run_id = p.get("run_id")
    path = f"/automations/{aid}/runs/{tc.seg(run_id)}/cancel" if run_id else f"/automations/{aid}/cancel"
    status, payload = tc.call("POST", path, {}, session_id=sid)
    if (err := tc.from_response(status, payload)) is not None:
        return err
    d = payload if isinstance(payload, dict) else {}
    if run_id:
        stopped = [d] if d.get("status") == "cancelled" else []
    else:
        stopped = [r for r in (d.get("runs") or []) if isinstance(r, dict)]
    res: dict[str, Any] = {"ok": True, "cancelled": len(stopped), "id": p.get("id"),
                           "runs": [tc.drop_none({"runId": r.get("id"), "sessionId": r.get("sessionId")}) for r in stopped],
                           "card": {"kind": "automation", "id": p.get("id")}}
    if not stopped:
        res["note"] = (f"That run is not in progress (status: {d.get('status')}); nothing to stop." if run_id
                       else "No run of this automation is in progress; nothing to stop.")
    return res


def test(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    if p.get("trigger") is not None:
        status, payload = tc.call("POST", "/automations/test", {"trigger": trigger(p["trigger"], tz=tc.tz_name())}, session_id=sid)
    elif p.get("id"):
        status, payload = tc.call("POST", f"/automations/{tc.seg(p['id'])}/test", {}, session_id=sid)
    else:
        raise tc.ToolArgError("pass trigger (to try one) or id (a saved automation)")
    if (err := tc.from_response(status, payload)) is not None:
        return err
    d = payload if isinstance(payload, dict) else {}
    res: dict[str, Any] = tc.drop_none({"ok": bool(d.get("ok", True)), "nextRuns": (d.get("nextRuns") or None),
                                        "matches": [tc.drop_none({"at": m.get("at"), "text": str(m.get("text") or "")[:160]})
                                                    for m in (d.get("matches") or []) if isinstance(m, dict)][:10] or None,
                                        "error": d.get("error"), "text": d.get("triggerText")})
    return res


HANDLERS = {
    "automation_create": create, "automation_list": _list, "automation_update": update,
    "automation_pause": _verb("paused", "pause"), "automation_resume": _verb("resumed", "resume"),
    "automation_delete": delete, "automation_run_now": _verb("started", "run"), "automation_cancel": cancel,
    "automation_test": test,
}


def handler(name: str):
    fn = HANDLERS[name]

    def h(params, **kwargs):
        return tc.run(fn, params, kwargs)
    return h


def get_automation(automation_id: str, session_id: Any = None) -> dict[str, Any] | None:
    try:
        status, payload = tc.call("GET", f"/automations/{tc.seg(automation_id)}", session_id=session_id, timeout=8.0)
    except Exception:  # noqa: BLE001
        return None
    a = tc.entity(payload, "automation") if status == 200 else None
    return a if isinstance(a, dict) else None


def register(ctx) -> None:
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler(name))
