"""Shared plumbing of the Calendar / Todos / Automations / Agents tools (docs/TIME.md §5.3-5.4, docs/AGENTS.md §5, lane D).

The tools call the agent socket (``/calendar/*``, ``/todos/*``, ``/automations/*``, ``/user-agents*``); the sidecar's ``time_proxy`` forwards
an allowlist to control's ``/internal/instance/...`` with the instance token. Attribution travels as query parameters the
proxy turns into headers (the socket client sends no custom headers):

* ``vixi_session`` → ``x-vixi-session``: the ROOT chat session (a swarm child's root, else the session itself);
* ``vixi_member`` → ``x-vixi-member``: the child session / member id when the caller is a swarm child;
* ``vixi_swarm_run`` → ``x-vixi-swarm-run``: that child's swarm run id.

Lineage comes from lane A1's ``swarm_store.member_for_session`` (``hermes_cloud.swarm.store`` alias), imported lazily;
when it is missing the session is its own root. Results are compact (≤ ~2 KB) and carry a ``card`` hint the chat UI
renders (event / events / todo / todos / todo_suggestions / automation / automations / agent / agents / find_time /
plan_day). Stdlib only.
"""
from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote, urlencode

log = logging.getLogger("hermes_cloud.time")

from . import client

MAX_RESULT = 2000
# Where the model reads the time (per-turn clock, NOW_RULE below): tool text points here, never at a frozen chat-start time.
CURRENT_TIME = "the current time (the newest \"Now:\" line, else the system prompt's time)"
_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class ToolArgError(ValueError):
    """A bad argument: reported to the model as ``{error: {code: invalid, message, hint}}``."""

    def __init__(self, message: str, hint: str | None = None) -> None:
        super().__init__(message)
        self.hint = hint


# ----------------------------------------------------------------------------------------------- attribution
def _swarm_member(session_id: str) -> dict[str, Any] | None:
    """``{run_id, member_id, root_session_id}`` for a swarm child's session (lane A1), else None. The gateway loads the
    plugin as a flat copy, so the plugin-local ``swarm_store`` comes first; ``hermes_cloud.swarm.store`` is its alias."""
    fn = None
    try:
        from .swarm_store import member_for_session as fn  # type: ignore  # noqa: PLC0415
    except Exception:  # noqa: BLE001
        try:
            from hermes_cloud.swarm.store import member_for_session as fn  # type: ignore  # noqa: PLC0415
        except Exception:  # noqa: BLE001
            fn = None
    if fn is not None:
        try:
            m = fn(session_id)
            if isinstance(m, dict) and m.get("root_session_id"):
                return m
        except Exception as _exc:  # noqa: BLE001
            log.debug("time_common: suppressed error: %s", _exc)
        return None
    try:
        from hermes_cloud.swarm.store import lineage_root  # type: ignore  # noqa: PLC0415
        root = lineage_root(session_id)
        if root and str(root) != session_id:
            return {"root_session_id": str(root), "member_id": session_id}
    except Exception as _exc:  # noqa: BLE001
        log.debug("time_common: suppressed error: %s", _exc)
    return None


def attribution(session_id: Any) -> dict[str, str]:
    """``{vixi_session, vixi_member?, vixi_swarm_run?}`` for ``session_id`` (empty without a session)."""
    sid = str(session_id or "").strip()
    if not sid:
        return {}
    m = _swarm_member(sid)
    if not m:
        return {"vixi_session": sid}
    out = {"vixi_session": str(m.get("root_session_id") or sid), "vixi_member": str(m.get("member_id") or sid)}
    run = m.get("swarm_run_id") or m.get("run_id")
    if run:
        out["vixi_swarm_run"] = str(run)
    return out


# ----------------------------------------------------------------------------------------------- socket calls
def path_with(path: str, query: dict[str, Any] | None = None, session_id: Any = None) -> str:
    q = {k: (str(v).lower() if isinstance(v, bool) else v) for k, v in (query or {}).items()
         if v is not None and v != "" and v != []}
    q = {k: (",".join(map(str, v)) if isinstance(v, (list, tuple)) else v) for k, v in q.items()}
    q.update(attribution(session_id))
    return path + ("?" + urlencode(q) if q else "")


def seg(v: Any) -> str:
    """One path segment (ids from the model are quoted, never trusted as a path)."""
    s = str(v or "").strip()
    if not s:
        raise ToolArgError("id is required")
    return quote(s[:200], safe="")


def call(method: str, path: str, body: Any = None, *, query: dict[str, Any] | None = None, session_id: Any = None,
         timeout: float = 30.0) -> tuple[int, Any]:
    return client.call(method, path_with(path, query, session_id), body, timeout=timeout)


def error(code: str, message: str, hint: str | None = None, **extra: Any) -> dict[str, Any]:
    e: dict[str, Any] = {"code": code, "message": message}
    if hint:
        e["hint"] = hint
    return {"ok": False, "error": e, **extra}


def from_response(status: int, payload: Any) -> dict[str, Any] | None:
    """None when ``status`` is a success; else the tool's error result (403 needs_access -> the Allow card)."""
    if 200 <= status < 300:
        return None
    err = payload.get("error") if isinstance(payload, dict) else None
    err = err if isinstance(err, dict) else {}
    det = err.get("details") if isinstance(err.get("details"), dict) else {}   # control's HttpError details
    code = str(err.get("code") or ("not_found" if status == 404 else "control_error"))
    msg = str(err.get("message") or f"HTTP {status}")[:300]
    if code in ("needs_access", "needs_write") or (status == 403 and (err.get("access") or det.get("access"))):
        connection = str(err.get("connection") or det.get("connection") or "google")
        cap = str(err.get("access") or det.get("access") or "calendar_edit")
        try:
            from . import connected  # noqa: PLC0415
            return connected.needs_access(connection, cap)
        except Exception:  # noqa: BLE001
            return error("needs_access", msg, f"connectors(action=\"connect\", id=\"{connection}\", access=\"{cap}\") "
                                             "shows the user an Allow button.")
    if code in ("needs_auth", "not_connected", "reauth_required"):
        return error(code, msg, "The account needs to be reconnected; tell the user in one line (Connections).")
    if status == 404 and code == "not_found" and "/internal/" not in msg:
        return error("not_found", msg, "Check the id (list first).")
    if status == 409:
        return error(code or "conflict", msg, "It changed elsewhere; read it again and retry once.")
    if status == 429 or code in ("limit", "plan_limit"):
        return error(code, msg, "A plan limit was reached; tell the user (Automations page shows the limits).")
    if status in (502, 503) or code == "instance_unavailable":
        return error("unavailable", "Calendar, todos and automations are not reachable right now.", "Try once more later.")
    if status == 400 or code == "invalid":
        details = err.get("issues") or det or None
        hint = json.dumps(details)[:400] if details else None
        return error("invalid", msg, hint)
    return error(code, msg)


def run(fn, params: Any, kwargs: dict[str, Any]) -> str:
    """Handler wrapper: argument errors, an unreachable sidecar and surprises become the plugin's error shape."""
    try:
        res = fn(params if isinstance(params, dict) else {}, kwargs.get("session_id"))
    except ToolArgError as exc:
        res = error("invalid", str(exc), exc.hint)
    except client.AgentUnavailable as exc:
        res = error("agent_unavailable", str(exc))
    except Exception as exc:  # noqa: BLE001 - never raise into the gateway
        res = error("failed", f"{type(exc).__name__}: {exc}"[:300])
    return dumps(res)


def dumps(res: dict[str, Any], limit: int = MAX_RESULT) -> str:
    """JSON, trimmed under ``limit``: long lists lose items (``more`` says how many) before anything else."""
    text = json.dumps(res, ensure_ascii=False, separators=(",", ":"))
    if len(text) <= limit:
        return text
    for key in ("events", "todos", "automations", "agents", "activity", "slots", "blocks", "runs", "calendars", "nextRuns",
                "matches"):
        lst = res.get(key)
        while isinstance(lst, list) and len(lst) > 1 and len(text) > limit:
            lst.pop()
            res["more"] = int(res.get("more") or 0) + 1
            text = json.dumps(res, ensure_ascii=False, separators=(",", ":"))
    return text if len(text) <= limit * 2 else text[: limit * 2]


# ----------------------------------------------------------------------------------------------- validation
def iso(v: Any, name: str, *, required: bool = False) -> str | None:
    if v is None or v == "":
        if required:
            raise ToolArgError(f"{name} is required", f"ISO 8601 with offset, e.g. 2026-11-05T15:00:00-05:00")
        return None
    s = str(v).strip()
    if not _ISO.match(s):
        raise ToolArgError(f"{name} must be ISO 8601 with a UTC offset (got {s[:40]!r})",
                           f"Convert natural times yourself in the user's time zone, counting from {CURRENT_TIME}, "
                           "e.g. 2026-11-05T15:00:00-05:00.")
    return s


def date(v: Any, name: str, *, required: bool = False) -> str | None:
    if v is None or v == "":
        if required:
            raise ToolArgError(f"{name} is required (YYYY-MM-DD)")
        return None
    s = str(v).strip()
    if not _DATE.match(s):
        raise ToolArgError(f"{name} must be a date YYYY-MM-DD (got {s[:40]!r})")
    return s


def emails(v: Any, name: str = "attendees") -> list[dict[str, Any]] | None:
    if v is None:
        return None
    if not isinstance(v, list):
        raise ToolArgError(f"{name} must be a list of email addresses")
    out = []
    for a in v[:200]:
        e = a.get("email") if isinstance(a, dict) else a
        e = str(e or "").strip()
        if not _EMAIL.match(e):
            raise ToolArgError(f"{name}: {e[:60]!r} is not an email address",
                               "Look the person up first (contacts / connected_api) or ask the user.")
        item: dict[str, Any] = {"email": e}
        if isinstance(a, dict):
            if a.get("name"):
                item["name"] = str(a["name"])[:200]
            if a.get("optional") is not None:
                item["optional"] = bool(a["optional"])
        out.append(item)
    return out


def enum(v: Any, name: str, allowed: tuple[str, ...], default: str | None = None) -> str | None:
    if v is None or v == "":
        return default
    s = str(v).strip().lower()
    if s not in allowed:
        raise ToolArgError(f"{name} must be one of {', '.join(allowed)}")
    return s


def text(v: Any, name: str, n: int, *, required: bool = False) -> str | None:
    if v is None or (isinstance(v, str) and not v.strip()):
        if required:
            raise ToolArgError(f"{name} is required")
        return None
    return str(v).strip()[:n]


def drop_none(d: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


# ----------------------------------------------------------------------------------------------- compact shapes
def _clip(v: Any, n: int) -> Any:
    return v[:n] + "…" if isinstance(v, str) and len(v) > n else v


def event_brief(e: Any) -> dict[str, Any]:
    if not isinstance(e, dict):
        return {}
    att = e.get("attendees") if isinstance(e.get("attendees"), list) else []
    out = {
        "id": e.get("id"), "title": _clip(e.get("title"), 120),
        "start": e.get("startDate") if e.get("allDay") else e.get("start"),
        "end": e.get("endDate") if e.get("allDay") else e.get("end"),
        "allDay": bool(e.get("allDay")) or None, "calendarId": e.get("calendarId"),
        "location": _clip(e.get("location"), 120), "video": e.get("conferenceUrl"),
        "recurring": bool(e.get("recurrence") or e.get("recurringEventId")) or None,
        "guests": [a.get("email") for a in att[:8] if isinstance(a, dict)] or None,
        "moreGuests": (len(att) - 8) if len(att) > 8 else None,
        "myResponse": e.get("myResponse") if att else None,
        "status": e.get("status") if e.get("status") not in (None, "confirmed") else None,
        "sync": e.get("syncState") if e.get("syncState") not in (None, "synced") else None,
        "editable": False if e.get("editable") is False else None,
    }
    return drop_none(out)


def todo_brief(t: Any, agents: dict[str, str] | None = None) -> dict[str, Any]:
    """``agents``: id -> name (GET /todos returns the list). An AI-owned todo says who has it (``agent``: the personal
    agent's name, else its id; ``assignee: vixi`` = the main Vixi), how the work stands (``status``) and its one-line
    ``result`` (docs/AGENTS.md §2)."""
    if not isinstance(t, dict):
        return {}
    aid = str(t.get("agentId") or "")
    return drop_none({
        "id": t.get("id"), "title": _clip(t.get("title"), 160), "listId": t.get("listId"),
        "due": t.get("dueAt") or t.get("dueDate"), "plannedFor": t.get("plannedFor"),
        "priority": t.get("priority") or None, "done": bool(t.get("doneAt")) or None,
        "assignee": "vixi" if t.get("assignee") == "vixi" and not aid else None,
        "agent": ((agents or {}).get(aid) or aid) if aid else None,
        "status": t.get("runStatus") or None, "result": _clip(t.get("runSummary"), 160) or None,
        "recurring": bool(t.get("recurrence")) or None, "carriedOver": t.get("carriedOver") or None,
    })


def automation_brief(a: Any) -> dict[str, Any]:
    if not isinstance(a, dict):
        return {}
    return drop_none({
        "id": a.get("id"), "name": _clip(a.get("name"), 120), "kind": a.get("kind"), "state": a.get("state"),
        "when": _clip(a.get("triggerText"), 160), "nextRunAt": a.get("nextRunAt"), "lastStatus": a.get("lastStatus"),
        "lastRunAt": a.get("lastRunAt"), "runCount": a.get("runCount") or None,
        "showOnCalendar": a.get("showOnCalendar") or None, "deliver": (a.get("action") or {}).get("deliver")
        if isinstance(a.get("action"), dict) and (a.get("action") or {}).get("deliver") not in (None, "app") else None,
        "agent": a.get("agentId") or None,   # a routine of this personal agent (its id)
    })


def items(payload: Any, key: str) -> list[Any]:
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        for k in (key, "items", "data"):
            if isinstance(payload.get(k), list):
                return payload[k]
    return []


def entity(payload: Any, key: str) -> Any:
    """``{event: {...}}`` / ``{todo: {...}}`` or the bare object."""
    if isinstance(payload, dict) and isinstance(payload.get(key), dict):
        return payload[key]
    return payload


def change_id(payload: Any) -> str | None:
    if not isinstance(payload, dict):
        return None
    ch = payload.get("change")
    c = payload.get("changeId") or (ch.get("id") if isinstance(ch, dict) else None)
    return str(c) if c else None


# ----------------------------------------------------------------------------------------------- local time
def local_now() -> datetime:
    """The user's time (upstream ``hermes_time`` reads ``timezone:`` from config.yaml), else the process zone."""
    try:
        import hermes_time  # type: ignore  # noqa: PLC0415 - gateway only
        return hermes_time.now()
    except Exception:  # noqa: BLE001
        return datetime.now().astimezone()


def tz_name() -> str:
    try:
        import hermes_time  # type: ignore  # noqa: PLC0415
        name = hermes_time.get_timezone_name()
        if name:
            return str(name)
    except Exception as _exc:  # noqa: BLE001
        log.debug("time_common: suppressed error: %s", _exc)
    return str(local_now().tzinfo or "UTC")


def iso_offset(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat()


def window(days: float = 1.0) -> tuple[str, str]:
    now = local_now()
    return iso_offset(now), iso_offset(now + timedelta(days=days))


# ----------------------------------------------------------------------------------------------- "Now" block
NOW_SECTION_ID = "hermes-cloud.now"
NOW_MAX_CHARS = 600          # ≈ 150 tokens
NOW_TTL_S = 60.0
_now_cache: tuple[float, list[str]] | None = None


def _hhmm(s: Any, today: str) -> str:
    try:
        dt = datetime.fromisoformat(str(s).replace("Z", "+00:00")).astimezone(local_now().tzinfo)
    except (TypeError, ValueError):
        return str(s or "")[:10]
    day = "today" if dt.date().isoformat() == today else dt.strftime("%a")
    return f"{day} {dt.strftime('%H:%M')}"


def _agenda(fetch=None) -> list[str]:
    """The cached (60 s) 'Next' and 'Todos' lines; [] when control is unreachable."""
    global _now_cache
    import time as _t  # noqa: PLC0415
    if _now_cache and _t.monotonic() - _now_cache[0] < NOW_TTL_S:
        return _now_cache[1]
    lines: list[str] = []
    get = fetch or (lambda path, q: client.call("GET", path_with(path, q), timeout=2.5))
    today = local_now().date().isoformat()
    try:
        start, end = window(3)
        st, payload = get("/calendar/events", {"from": start, "to": end})
        if st == 200:
            evs = [e for e in items(payload, "events") if isinstance(e, dict) and e.get("status") != "cancelled"]
            nxt = []
            for e in evs[:3]:
                when = "all day " + str(e.get("startDate") or "")[:10] if e.get("allDay") else _hhmm(e.get("start"), today)
                nxt.append(f"{when} {_clip(str(e.get('title') or '(no title)'), 40)}")
            lines.append("Next events: " + ("; ".join(nxt) if nxt else "none in the next 3 days") + ".")
    except Exception as _exc:  # noqa: BLE001
        log.debug("time_common: suppressed error: %s", _exc)
    try:
        st, payload = get("/todos", {"view": "today", "date": today})
        if st == 200:
            open_ = [t for t in items(payload, "todos") if isinstance(t, dict) and not t.get("doneAt")]
            overdue = sum(1 for t in open_ if (t.get("dueDate") or "9999") < today)
            lines.append(f"Todos today: {len(open_)} open" + (f" ({overdue} overdue)" if overdue else "") + ".")
    except Exception as _exc:  # noqa: BLE001
        log.debug("time_common: suppressed error: %s", _exc)
    _now_cache = (_t.monotonic(), lines)
    return lines


def _stamp(now: datetime) -> str:
    """'Wed 19 Nov 2026, 15:42 Europe/Berlin (UTC+01:00)': the user's local time, zone and UTC offset."""
    off = now.strftime("%z")
    off = f"UTC{off[:3]}:{off[3:]}" if len(off) == 5 else "UTC"
    return f"{now.strftime('%a %d %b %Y, %H:%M')} {tz_name()} ({off})"


# The system prompt is rebuilt at chat start and at every compaction (then frozen), so its time is only "when these
# instructions were written"; each later user turn carries a fresh "Now: …" line (pre_llm_call below).
NOW_RULE = ("Newest time (a later \"Now: …\" line, else above) is current; count relative times from it; "
            "calendar_*/todo_*/automation_* take ISO times with its UTC offset.")


def render_now(fetch=None) -> str:
    from .env_clock import host_date_omitted  # noqa: PLC0415
    if host_date_omitted():   # the environment has its own clock (env_clock.py)
        return ""
    head = f"Time when these instructions were written: {_stamp(local_now())}."
    lines = [head]
    room = NOW_MAX_CHARS - len(head) - len(NOW_RULE) - 2
    for line in _agenda(fetch):   # the agenda lines fit around the head and the rule; the rule is never cut
        if len(line) + 1 > room:
            break
        lines.append(line)
        room -= len(line) + 1
    out = "\n".join([*lines, NOW_RULE])
    return out[:NOW_MAX_CHARS]


# ----------------------------------------------------------------------------------------------- per-turn "Now:" line
NOW_MARKER = "Now: "
NOW_EVERY_S = 120.0          # a new line only when the newest one in the context is at least this old
_NOW_LINE = re.compile(r"(?<![\w\"])Now: \w{3} (\d{2} \w{3} \d{4}, \d{2}:\d{2}) [^\n(]*\(UTC(?:([+-])(\d{2}):(\d{2}))?\)\.")
_now_turn: dict[str, str] = {}
# Exact times this process told a chat the time (the minute shown in a line is coarser):
_prompt_at: dict[str, float] = {}            # session id -> when its system prompt's time line was written
_said: dict[str, tuple[float, str]] = {}     # session id -> (when, the Now line injected last)
TOLD_MAX = 2000


def _bounded_set(d: dict[str, Any], key: str, value: Any) -> None:
    d.pop(key, None)
    d[key] = value
    while len(d) > TOLD_MAX:
        d.pop(next(iter(d)))


def now_line(now: datetime | None = None) -> str:
    """'Now: Wed 19 Nov 2026, 15:42 Europe/Berlin (UTC+01:00).'"""
    return f"{NOW_MARKER}{_stamp(now or local_now())}."


def _rows(history: Any) -> list[dict[str, Any]]:
    return [m for m in history or () if isinstance(m, dict)]


def _message_text(msg: Any) -> str:
    try:
        from .context_state import message_text  # noqa: PLC0415
        return message_text(msg)
    except Exception:  # noqa: BLE001
        return ""


def newest_now(history: Any) -> datetime | None:
    """The time of the newest "Now: …" line in the user rows of ``history`` (what the model last saw), or None. Parsed
    back from its own format: the minute it shows, so it is never newer than the real time it was written."""
    for msg in reversed(_rows(history)):
        if msg.get("role") != "user":
            continue
        hits = list(_NOW_LINE.finditer(_message_text(msg)))
        if not hits:
            continue
        m = hits[-1]
        try:
            sign, hh, mm = m.group(2), m.group(3), m.group(4)
            off = timedelta(hours=int(hh), minutes=int(mm)) * (-1 if sign == "-" else 1) if sign else timedelta(0)
            return datetime.strptime(m.group(1), "%d %b %Y, %H:%M").replace(tzinfo=timezone(off))
        except (TypeError, ValueError):
            continue
    return None


def _earlier_user_turn(history: Any) -> bool:
    """An earlier user row than the current one (the hook's history ends with the current user message)."""
    rows = _rows(history)
    if rows and rows[-1].get("role") == "user":
        rows = rows[:-1]
    return any(m.get("role") == "user" for m in rows)


def last_told(session_id: Any, history: Any) -> float | None:
    """Epoch seconds of the newest time the model of this chat was given that is still in its context: the newest Now
    line in the history (exact when this process wrote it, else the minute it shows, never later than the truth) or the
    system prompt's line when this process wrote that prompt (at chat start or a compaction). None: nothing known."""
    sid = str(session_id or "")
    times: list[float] = []
    parsed = newest_now(history)
    if parsed is not None:
        times.append(parsed.timestamp())
    said = _said.get(sid)
    if said:
        try:
            from .context_state import still_injected  # noqa: PLC0415
            if still_injected(history, NOW_MARKER, said[1]):
                times.append(said[0])
        except Exception as _exc:  # noqa: BLE001
            log.debug("time_common: suppressed error: %s", _exc)
    if sid in _prompt_at:
        times.append(_prompt_at[sid])
    return max(times) if times else None


def pre_llm_call(session_id: Any = None, user_message: Any = None, conversation_history: Any = None,
                 is_first_turn: Any = None, turn_id: Any = None, **_: Any) -> dict[str, str] | None:
    """Once per turn id: 'Now: <local time> (UTC±hh:mm).' on every user turn after the first (wake-ups, resumes and
    background turns too), unless the model was given the time under ``NOW_EVERY_S`` ago and that is still in its context
    (``last_told``). Not on a chat's first turn: the system prompt was just written with the time. Joined into the
    plugin's one ``pre_llm_call``."""
    del user_message
    try:
        sid, tid = str(session_id or ""), str(turn_id or "")
        if tid and _now_turn.get(sid) == tid:
            return None
        _now_turn[sid] = tid
        if len(_now_turn) > 2000:
            _now_turn.clear()
            _now_turn[sid] = tid
        if is_first_turn is True or not _earlier_user_turn(conversation_history):
            return None
        from .env_clock import host_date_omitted  # noqa: PLC0415
        if host_date_omitted():   # headless run inside an environment with its own clock: no host time (env_clock.py)
            return None
        now = local_now()
        told = last_told(sid, conversation_history)
        if told is not None and now.timestamp() - told < NOW_EVERY_S:
            return None
        line = now_line(now)
        if sid:
            _bounded_set(_said, sid, (now.timestamp(), line))
        return {"context": line}
    except Exception:  # noqa: BLE001 - never break the gateway
        return None


def now_section(fetch=None):
    def content(session_info: Any = None) -> str:
        sid = session_info.get("session_id") if hasattr(session_info, "get") else None
        try:
            text = render_now(fetch)
        except Exception:  # noqa: BLE001 - fail soft: no section
            return ""
        if sid and text:
            _bounded_set(_prompt_at, str(sid), local_now().timestamp())
        return text
    return content


# ----------------------------------------------------------------------------------------------- registration
def all_names() -> tuple[str, ...]:
    from . import agents, automations, calendar, todos  # noqa: PLC0415
    return calendar.NAMES + todos.NAMES + automations.NAMES + agents.NAMES


LEGACY_CRON_DESCRIPTION = ("Legacy scheduler, replaced by automation_create / automation_list / automation_update / "
                           "automation_pause / automation_delete. Do not call it; calls are translated to automations.")


def _hide_cronjob() -> None:
    """cronjob_manage leaves the named tool list and its schema says to use automation_* (schedule.py shims calls)."""
    from . import eager  # noqa: PLC0415
    try:
        eager.apply_named(tuple(n for n in eager.NAMED_TOOLS if "cronjob_manage" not in n[0]))
    except Exception as _exc:  # noqa: BLE001
        log.debug("time_common: suppressed error: %s", _exc)
    try:
        from tools.registry import registry  # type: ignore  # noqa: PLC0415
        entry = registry.get_entry("cronjob_manage")
        schema = getattr(entry, "schema", None)
        if isinstance(schema, dict):
            schema["description"] = LEGACY_CRON_DESCRIPTION
    except Exception as _exc:  # noqa: BLE001 - outside the gateway / upstream moved it
        log.debug("time_common: suppressed error: %s", _exc)


def register_all(ctx) -> None:
    """Everything lane D adds to the plugin; called once from hermes_plugin.register after eager.apply_named()."""
    from . import agents, automations, calendar, eager, time_approvals, todos  # noqa: PLC0415
    for mod in (calendar, todos, automations, agents):
        try:
            mod.register(ctx)
        except Exception as _exc:  # noqa: BLE001
            log.debug("time_common: suppressed error: %s", _exc)
    time_approvals.register(ctx)
    # Not eager since perf/cost 2026-11-15: the 26 calendar/todo/automation schemas (~22 KB, ~8k tokens) were in every
    # request. They load on demand: the entry points are in eager.NAMED_TOOLS, the calendar/* and schedule/* leaves (opened
    # or pre-opened for the turn) show every signature, and a call by name runs through the tool_call bridge (p05).
    _hide_cronjob()
    register_section = getattr(ctx, "register_system_prompt_section", None)
    if callable(register_section):
        try:
            register_section(NOW_SECTION_ID, now_section(), position="after_memory", max_chars=NOW_MAX_CHARS + 50)
        except Exception as _exc:  # noqa: BLE001
            log.debug("time_common: suppressed error: %s", _exc)
