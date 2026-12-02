"""Approval gate of the Calendar / Todos / Automations / Agents tools (docs/TIME.md §5.5, AGENTS.md §5, AUTO-MODE.md). A
``pre_tool_call`` hook.

| Call | Auto key |
|---|---|
| create/update an event with attendees, or ``notify_guests`` on an event that has guests; ``calendar_respond`` | ``send_as_you`` |
| delete an event with guests, delete ``following`` / ``all`` of a series, delete an automation that has run | ``destructive`` |
| ``agent_manage`` action ``delete`` (a personal agent: its notes and routines go, there is no undo) | ``destructive`` |
| everything else (own events, todos incl. ``todo_delete``, automation create/pause/..., the other agent actions) | none: runs, logged in changes with Undo where it exists |

A key the chat allows (``approvals.auto_allowed``, which resolves a swarm child to its root chat) runs silently. Any
other gets the normal approval card through ``approvals._ask`` (Auto chats: "Not allowed in Auto yet"; Ask / Smart
chats: the usual card). In an automation run nobody is watching: the run waits for the card, the AutomationWatcher
reports ``needs_input`` and the user gets "Vixi needs you". approvals.py itself is owned by swarm lane A2; this module
only calls its functions. Stdlib only; never raises into the gateway.
"""
from __future__ import annotations

import logging
from typing import Any

log = logging.getLogger("hermes_cloud.plugin.time_approvals")

GATED = frozenset({"calendar_create_event", "calendar_update_event", "calendar_delete_event", "calendar_respond",
                   "automation_delete", "agent_manage"})


def _others(attendees: Any) -> list[str]:
    """Guest emails other than the user."""
    out = []
    for a in attendees or []:
        if isinstance(a, dict) and not a.get("self") and a.get("email"):
            out.append(str(a["email"]))
        elif isinstance(a, str) and a.strip():
            out.append(a.strip())
    return out


def _guest_list(emails: list[str]) -> str:
    return ", ".join(emails[:3]) + (f" and {len(emails) - 3} more" if len(emails) > 3 else "")


def _event(args: dict[str, Any], session_id: Any) -> dict[str, Any] | None:
    from . import calendar  # noqa: PLC0415
    return calendar.get_event(str(args.get("id") or ""), session_id) if args.get("id") else None


def keys_for(tool_name: str, args: Any, session_id: Any = None, *, lookup=None) -> dict[str, str]:
    """``{auto_key: reason}`` this call needs (empty = runs without asking). ``lookup(kind, id)`` is for tests."""
    a = args if isinstance(args, dict) else {}
    get_event = (lambda: lookup("event", a.get("id"))) if lookup else (lambda: _event(a, session_id))
    title = str(a.get("title") or "").strip()[:80]
    if tool_name == "calendar_create_event":
        guests = _others(a.get("attendees"))
        if guests and a.get("notify_guests") is not False:
            return {"send_as_you": f"Invite {_guest_list(guests)} to “{title or 'an event'}” (they get an email from you)"}
        if guests:
            return {"send_as_you": f"Add {_guest_list(guests)} as guests to “{title or 'an event'}”"}
        return {}
    if tool_name == "calendar_update_event":
        guests = _others(a.get("attendees"))
        if guests and a.get("notify_guests") is not False:
            return {"send_as_you": f"Update the guests of “{title or 'an event'}” ({_guest_list(guests)} get an email from you)"}
        if a.get("notify_guests") is False:
            return {}
        ev = get_event()
        have = _others((ev or {}).get("attendees"))
        if have:
            name = str((ev or {}).get("title") or title or "an event")[:80]
            return {"send_as_you": f"Change “{name}” and email its guests ({_guest_list(have)})"}
        return {}
    if tool_name == "calendar_respond":
        resp = str(a.get("response") or "answer")
        ev = get_event()
        name = str((ev or {}).get("title") or "an invitation")[:80]
        org = (ev or {}).get("organizer") if isinstance((ev or {}).get("organizer"), dict) else {}
        who = f" (tells {org.get('email')})" if org.get("email") else " (tells the organizer)"
        return {"send_as_you": f"{resp.capitalize()} “{name}” as you{who}"}
    if tool_name == "calendar_delete_event":
        scope = str(a.get("scope") or "this").lower()
        ev = get_event()
        name = str((ev or {}).get("title") or "an event")[:80]
        recurring = bool((ev or {}).get("recurrence") or (ev or {}).get("recurringEventId")) or ev is None
        if scope in ("all", "following") and recurring:
            what = "every event" if scope == "all" else "this and all later events"
            return {"destructive": f"Delete {what} of the series “{name}”"}
        guests = _others((ev or {}).get("attendees"))
        if guests:
            return {"destructive": f"Delete “{name}” and cancel it for {_guest_list(guests)}"}
        return {}
    if tool_name == "automation_delete":
        from . import automations  # noqa: PLC0415
        au = lookup("automation", a.get("id")) if lookup else automations.get_automation(str(a.get("id") or ""), session_id)
        if au and (int(au.get("runCount") or 0) > 0 or au.get("lastRunAt")):
            return {"destructive": f"Delete the automation “{str(au.get('name') or '')[:80]}” and its run history"}
        return {}
    if tool_name == "agent_manage":
        if str(a.get("action") or "").strip().lower() != "delete":
            return {}
        ref = str(a.get("agent") or "").strip()
        if not ref:   # agents._delete refuses a delete without an agent before any request
            return {}
        if lookup:
            ag = lookup("agent", ref)
        else:
            from . import agents  # noqa: PLC0415
            ag = agents.get_agent(ref, session_id)
        name = str((ag or {}).get("name") or ref)[:80]
        return {"destructive": f"Delete the agent “{name}” with its notes and routines (its open tasks come back to you)"}
    return {}


ORDER = ("destructive", "send_as_you")


def decide(tool_name: str, args: Any, session_id: Any, *, lookup=None, approvals_mod=None) -> dict[str, Any] | None:
    """None (run) or the approval directive for this call."""
    need = keys_for(tool_name, args, session_id, lookup=lookup)
    if not need:
        return None
    if approvals_mod is None:
        from . import approvals as approvals_mod  # noqa: PLC0415
    sid = str(session_id) if session_id else None
    missing = [k for k in ORDER if k in need and not approvals_mod.auto_allowed(sid, k)]
    if not missing:
        return None
    auto = approvals_mod.is_auto(sid)
    reason = "; ".join(need[k] for k in missing)
    message = f"{reason}." + (" Not allowed in Auto yet." if auto else "")
    ask = getattr(approvals_mod, "_ask", None)
    if callable(ask):
        return ask(tool_name, args, message, missing[0], sid, auto_key=True)
    return {"action": "approve", "message": message, "rule_key": f"vixi_ask:{missing[0]}:{tool_name}"}


def pre_tool_call(tool_name: str = "", session_id: Any = None, args: Any = None, **_: Any):
    if tool_name not in GATED:
        return None
    try:
        return decide(tool_name, args, session_id)
    except Exception:  # noqa: BLE001 - fail closed: ask
        log.exception("time approvals failed for %s", tool_name)
        return {"action": "approve", "message": f"{tool_name.replace('_', ' ')}: please confirm.",
                "rule_key": f"vixi_ask:time:{tool_name}"}


def register(ctx) -> None:
    try:
        ctx.register_hook("pre_tool_call", pre_tool_call)
    except Exception:  # noqa: BLE001
        pass
