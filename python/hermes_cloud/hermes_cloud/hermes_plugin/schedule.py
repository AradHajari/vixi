"""Scheduled jobs the Vixi AI way (docs/handoffs/reminders-2026-10-29.md; UX-CONN-11, UX-CONN-12).

Two upstream hooks on ``cronjob_manage`` create/update:

- ``pre_tool_call`` returns a ``modify`` directive:
  - ``deliver`` -> ``local`` when the model left it unset / ``origin`` on create (``origin`` on update), but only
    for jobs created from the Vixi app (session platform ``api_server`` or none). Vixi delivers those itself (the
    sidecar's CronWatcher -> its own chat, toast and push), and an explicit ``local`` is what keeps upstream from
    appending its "local-only cron job ... set deliver='telegram'" notice, which the model then paraphrased to the
    user. A job created from the owner's Telegram/WhatsApp bot chat keeps ``origin`` (it answers in that chat), and
    an explicit platform (telegram, whatsapp, ...) is always left alone.
  - ``enabled_toolsets: []`` for a plain reminder (``Remind the user: ...``, short, no skills/script/monitor): a
    zero-tool job is one short model call, so it lands seconds after its due time instead of a full agent turn.
  - The way back: upstream's update only copies a non-None ``enabled_toolsets`` and its list output hides ``[]``, so
    the model cannot clear it. An update that turns a stored zero-tool reminder into a job that needs tools (a prompt
    that is no longer a plain reminder, or skills/script/...) gets the cron platform's default toolsets written back.
- ``transform_tool_result`` strips upstream's delivery notices from the result and tells the model, in one line, how
  Vixi delivers it (no jargon, never "go to Settings": the app shows a Turn on notifications button itself). That
  line is added only when the job delivers ``local`` (Vixi's path), never for a job sent to a messaging platform.

Fail-soft: any surprise -> ``None`` (leave the call / result as is).

Automations (docs/TIME.md §5.3): ``cronjob_manage`` is hidden from the model (time_common._hide_cronjob) and every call
that still arrives (an old transcript, the tool_call bridge, a Telegram/WhatsApp chat) is answered by :func:`shim` from
the ``pre_tool_call`` hook: the call is translated to the automation_* tools and the result returned as a ``block``
(the block message is the tool result; block wins over every other hook's directive), so upstream's scheduler never gets
a new job. ``deliver`` origin keeps the chat the call came from (telegram / whatsapp), ``remove`` only pauses (deleting
is ``automation_delete``, which asks). :func:`schedule_to_trigger` / :func:`job_to_automation` are also used by the
sidecar's one-time import of jobs.json (hermes_cloud/cron_import.py).
"""
from __future__ import annotations

import json
import os
import re
from typing import Any

TOOLS = ("cronjob_manage", "cronjob")
# Session platforms that are the Vixi app itself (the sidecar's API server, or no gateway session at all).
APP_PLATFORMS = ("", "api_server")
REMINDER_PREFIX = "remind the user:"
PLAIN_MAX = 200
# Any of these means the job needs its tools (or isn't a model prompt at all).
NEEDS_TOOLS = ("skills", "skill", "script", "monitor", "monitor_script", "monitor_url", "context_from", "no_agent")
# Upstream create/update notices (tools/cronjob_job_args.py ``_local_delivery_notice``), matched by their exact prefix.
NOTICE_PREFIXES = ("This is a local-only cron job", "Note: this stateless HTTP API session")
VIXI_DELIVERY = ("When this runs, Vixi AI shows the result as its own chat and notifies the user in the app and by "
                 "push. Confirm what and when in one line. Don't mention delivery modes, 'local', Telegram or "
                 "Settings. If this device has notifications off, the app shows a 'Turn on notifications' button "
                 "under this step.")


def _action(args: dict[str, Any]) -> str | None:
    a = args.get("action")
    return a.strip().lower() if isinstance(a, str) and a.strip() else None


def _session_platform() -> str:
    """The platform of the session calling the tool ("api_server", "telegram", ...; "" outside a gateway session)."""
    try:
        from gateway.session_context import get_session_env  # type: ignore  # noqa: PLC0415
        return (get_session_env("HERMES_SESSION_PLATFORM", "") or "").strip().lower()
    except Exception:  # noqa: BLE001 - outside the gateway (tests, CLI)
        return (os.environ.get("HERMES_SESSION_PLATFORM") or "").strip().lower()


def _is_plain_reminder(args: dict[str, Any]) -> bool:
    prompt = args.get("prompt")
    if not isinstance(prompt, str):
        return False
    text = prompt.strip()
    if not text.lower().startswith(REMINDER_PREFIX) or len(text) > PLAIN_MAX:
        return False
    if args.get("enabled_toolsets") is not None:
        return False  # the model chose the tools itself
    return not any(args.get(k) for k in NEEDS_TOOLS)


def _restore_toolsets(args: dict[str, Any]) -> list[str] | None:
    """On update: the explicit toolset list that gives a stored zero-tool reminder its tools back, else None.

    Only for a job whose stored ``enabled_toolsets`` is ``[]`` (our own plain-reminder marker) and an update that is
    explicit about nothing but now needs tools. Any lookup problem -> None (leave the call as is)."""
    if args.get("enabled_toolsets") is not None or _is_plain_reminder(args):
        return None
    prompt = args.get("prompt")
    if not (isinstance(prompt, str) and prompt.strip()) and not any(args.get(k) for k in NEEDS_TOOLS):
        return None  # nothing about what the job does changes
    ref = args.get("job_id") or args.get("name")
    if not isinstance(ref, str) or not ref.strip():
        return None
    try:
        from cron.jobs import resolve_job_ref  # type: ignore  # noqa: PLC0415
        job = resolve_job_ref(ref.strip())
        if not job or job.get("enabled_toolsets") != []:
            return None
        from hermes_cli.config import load_config  # type: ignore  # noqa: PLC0415
        from hermes_cli.tools_config import _get_platform_tools  # type: ignore  # noqa: PLC0415
        return sorted(_get_platform_tools(load_config(), "cron")) or None
    except Exception:  # noqa: BLE001 - outside the gateway, an ambiguous name, a moved upstream API
        return None


def pre_tool_call(tool_name: str = "", args: Any = None, **_: Any):
    try:
        if tool_name not in TOOLS or not isinstance(args, dict):
            return None
        action = _action(args)
        if action not in (None, "create", "update"):
            return None
        patch: dict[str, Any] = {}
        deliver = args.get("deliver")
        norm = deliver.strip().lower() if isinstance(deliver, str) else deliver
        # On update a missing deliver means "unchanged": only an explicit origin is rewritten there.
        unset_or_origin = norm == "origin" or (action != "update" and norm in (None, ""))
        if unset_or_origin and _session_platform() in APP_PLATFORMS:
            patch["deliver"] = "local"
        if _is_plain_reminder(args):
            patch["enabled_toolsets"] = []
        elif action == "update" and (tools := _restore_toolsets(args)):
            patch["enabled_toolsets"] = tools
        return {"action": "modify", "args": patch} if patch else None
    except Exception:  # noqa: BLE001 - never break the tool over this
        return None


def _strip_notices(message: str) -> str:
    """Upstream appends its delivery notice last (``" ".join(created, paused, notice)``): cut from its first word."""
    cut = min((i for i in (message.find(p) for p in NOTICE_PREFIXES) if i >= 0), default=-1)
    return message[:cut].rstrip() if cut >= 0 else message


def _result_deliver(data: dict[str, Any]) -> str:
    """The job's resolved delivery: top-level on create, inside ``job`` on update."""
    d = data.get("deliver")
    if d is None and isinstance(data.get("job"), dict):
        d = data["job"].get("deliver")
    return d.strip().lower() if isinstance(d, str) else ""


def transform_tool_result(tool_name: str = "", args: Any = None, result: Any = None, **_: Any) -> str | None:
    try:
        if tool_name not in TOOLS or not isinstance(result, str) or not result:
            return None
        if _action(args if isinstance(args, dict) else {}) not in (None, "create", "update"):
            return None
        data = json.loads(result)
        if not isinstance(data, dict) or not data.get("success"):
            return None
        if _result_deliver(data) != "local":
            return None  # delivered to Telegram/WhatsApp/... (or origin there): keep upstream's own words
        msg = data.get("message")
        if isinstance(msg, str):
            data["message"] = _strip_notices(msg)
            if not data["message"]:
                data.pop("message")
        guidance = data.get("guidance")
        if isinstance(guidance, list):
            kept = [g for g in guidance if not (isinstance(g, str) and "deliver" in g)]
            if kept:
                data["guidance"] = kept
            else:
                data.pop("guidance")
        data["vixi_delivery"] = VIXI_DELIVERY
        return json.dumps(data, ensure_ascii=False)
    except Exception:  # noqa: BLE001 - not JSON, or anything else: leave the result as is
        return None


# --------------------------------------------------------------------------------------------- automations shim
SHIM_ENV = "VIXI_CRON_SHIM"   # "0" turns the shim off (upstream cron handles calls again)
_DUR = re.compile(r"^(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$", re.I)
_CRON5 = re.compile(r"^[A-Za-z\d\*\-,/]+(\s+[A-Za-z\d\*\-,/]+){4}$")


def _minutes(text: str) -> int | None:
    m = _DUR.match(text.strip())
    if not m:
        return None
    n, unit = int(m.group(1)), m.group(2).lower()
    return n * (1440 if unit.startswith("d") else 60 if unit.startswith("h") else 1)


def _parse_schedule(text: str) -> dict[str, Any]:
    """Upstream's parser inside the gateway (natural phrases, tz-aware ISO); a small fallback elsewhere."""
    try:
        from cron.jobs import parse_schedule  # type: ignore  # noqa: PLC0415
        return parse_schedule(text)
    except ImportError:
        pass
    from datetime import datetime, timedelta  # noqa: PLC0415
    from . import time_common as tc  # noqa: PLC0415
    t = text.strip()
    low = t.lower()
    if low.startswith("in ") and (n := _minutes(t[3:])):
        return {"kind": "once", "run_at": (tc.local_now() + timedelta(minutes=n)).isoformat()}
    if low.startswith("every ") and (n := _minutes(t[6:])):
        return {"kind": "interval", "minutes": n}
    if (n := _minutes(t)) is not None:
        return {"kind": "interval", "minutes": n}
    if _CRON5.match(t):
        return {"kind": "cron", "expr": t}
    try:
        dt = datetime.fromisoformat(t.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"Invalid schedule {text!r}") from None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tc.local_now().tzinfo)
    return {"kind": "once", "run_at": dt.isoformat()}


def schedule_to_trigger(sched: Any, tz: str | None = None, monitor_url: str | None = None) -> dict[str, Any]:
    """Upstream's stored/parsed schedule ``{kind: once|interval|cron, run_at|minutes|expr}`` -> a Trigger (time.ts)."""
    if isinstance(sched, str):
        sched = _parse_schedule(sched)
    if not isinstance(sched, dict):
        raise ValueError("schedule missing")
    kind = sched.get("kind")
    if monitor_url:
        every = int(sched.get("minutes") or 60) if kind == "interval" else 60
        t: dict[str, Any] = {"type": "web_change", "url": monitor_url, "everyMin": max(5, every)}
    elif kind == "once":
        at = str(sched.get("run_at") or "")
        from datetime import datetime  # noqa: PLC0415
        dt = datetime.fromisoformat(at.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            from . import time_common as tc  # noqa: PLC0415
            dt = dt.replace(tzinfo=tc.local_now().tzinfo)
        t = {"type": "at", "at": dt.replace(microsecond=0).isoformat()}
    elif kind == "interval":
        t = {"type": "every", "minutes": int(sched.get("minutes"))}
    elif kind == "cron":
        expr = " ".join(str(sched.get("expr") or "").split()[:5])
        t = {"type": "cron", "cron": expr}
    else:
        raise ValueError(f"unknown schedule kind {kind!r}")
    if tz:
        t["tz"] = tz
    return t


def deliver_of(deliver: Any, origin: Any = None, platform: str = "") -> str:
    """Upstream ``deliver`` (+ the job's origin / the calling chat's platform) -> app | telegram | whatsapp."""
    d = str(deliver or "").strip().lower()
    parts = [x.split(":", 1)[0] for x in d.split(",") if x.strip()]
    for want in ("telegram", "whatsapp"):
        if want in parts:
            return want
    if not parts or "origin" in parts:
        src = (str(origin.get("platform") or "") if isinstance(origin, dict) else "").lower() or platform
        if src in ("telegram", "whatsapp"):
            return src
    return "app"


def _reminder_text(prompt: str) -> str | None:
    text = prompt.strip()
    if text.lower().startswith(REMINDER_PREFIX) and len(text) <= PLAIN_MAX:
        return text[len(REMINDER_PREFIX):].strip() or None
    return None


def job_to_automation(job: dict[str, Any], *, tz: str | None = None, platform: str = "") -> dict[str, Any]:
    """An upstream job (stored record or cronjob_manage create args) -> AutomationInput (time.ts) + ``legacyJobId``."""
    prompt = str(job.get("prompt") or "").strip()
    monitor = job.get("monitor_url") or (job.get("monitor") if str(job.get("monitor") or "").startswith("http") else None)
    sched = job.get("schedule")
    trig = schedule_to_trigger(sched, tz, monitor_url=monitor)
    text = _reminder_text(prompt)
    kind = "reminder" if text and not monitor and not any(job.get(k) for k in ("skills", "skill", "script", "no_agent")) else "agent"
    skills = job.get("skills") or ([job["skill"]] if job.get("skill") else [])
    action: dict[str, Any] = {"deliver": deliver_of(job.get("deliver"), job.get("origin"), platform)}
    if kind == "reminder":
        action["text"] = text
    else:
        action["prompt"] = prompt or str(job.get("name") or "Scheduled task")
        if skills:
            action["skills"] = [str(x) for x in skills][:20]
        if job.get("continuity"):
            action["continuity"] = True
    name = str(job.get("name") or "").strip() or (text or prompt or "Scheduled task")[:60]
    out: dict[str, Any] = {"name": name[:120], "kind": kind, "trigger": trig, "action": action}
    rep = job.get("repeat")
    times = rep.get("times") if isinstance(rep, dict) else rep if isinstance(rep, int) else None
    if isinstance(times, int) and times > 0 and trig["type"] != "at":
        out["maxRuns"] = times
    if isinstance(job.get("catch_up"), bool):
        out["catchUp"] = job["catch_up"]
    if job.get("id"):
        out["legacyJobId"] = str(job["id"])
    paused = job.get("enabled") is False or job.get("state") == "paused"
    if paused:
        out["paused"] = True
    return out


def _find_automation(ref: Any, session_id: Any) -> str | None:
    """An automation id for a legacy job id / name / automation id."""
    from . import time_common as tc  # noqa: PLC0415
    ref = str(ref or "").strip()
    if not ref:
        return None
    status, payload = tc.call("GET", "/automations", session_id=session_id)
    for a in tc.items(payload, "automations") if status == 200 else []:
        if isinstance(a, dict) and ref in (a.get("id"), a.get("legacyJobId"), a.get("name")):
            return str(a["id"])
    return ref


def shim(args: dict[str, Any], session_id: Any = None) -> dict[str, Any]:
    """One cronjob_manage call, done with automations. Result keeps upstream's ``success`` key."""
    from . import automations, time_common as tc  # noqa: PLC0415
    action = _action(args) or "list"
    plat = _session_platform()
    try:
        if action == "create":
            body = job_to_automation({**args, "monitor_url": args.get("monitor_url") or args.get("monitor")},
                                     tz=tc.tz_name(), platform=plat)
            body.pop("legacyJobId", None)
            p = {"name": body["name"], "kind": body["kind"], "trigger": body["trigger"], "text": body["action"].get("text"),
                 "prompt": body["action"].get("prompt"), "skills": body["action"].get("skills"),
                 "continuity": body["action"].get("continuity"), "deliver": body["action"]["deliver"],
                 "max_runs": body.get("maxRuns"), "catch_up": body.get("catchUp")}
            res = automations.create(p, session_id)
        elif action == "list":
            res = automations.HANDLERS["automation_list"]({}, session_id)
        elif action in ("pause", "resume", "run", "remove", "cancel"):
            aid = _find_automation(args.get("job_id") or args.get("name"), session_id)
            verb = {"pause": "automation_pause", "resume": "automation_resume", "run": "automation_run_now",
                    "remove": "automation_pause", "cancel": "automation_cancel"}[action]
            res = automations.HANDLERS[verb]({"id": aid}, session_id)
            if action == "remove" and res.get("ok"):
                res["note"] = "Paused, not deleted: use automation_delete to delete it (the user is asked first)."
        elif action == "update":
            aid = _find_automation(args.get("job_id") or args.get("name"), session_id)
            p: dict[str, Any] = {"id": aid}
            if args.get("schedule"):
                p["trigger"] = schedule_to_trigger(args["schedule"], tc.tz_name())
            if args.get("prompt"):
                text = _reminder_text(str(args["prompt"]))
                p["text" if text else "prompt"] = text or args["prompt"]
            if args.get("name"):
                p["name"] = args["name"]
            if args.get("deliver"):
                p["deliver"] = deliver_of(args["deliver"], None, plat)
            if args.get("skills") is not None:
                p["skills"] = args["skills"]
            if isinstance(args.get("catch_up"), bool):
                p["catch_up"] = args["catch_up"]
            res = automations.update(p, session_id)
        else:
            res = tc.error("invalid", f"unknown action {action!r}")
    except (ValueError, tc.ToolArgError) as exc:
        res = tc.error("invalid", str(exc), "Use automation_create with a trigger.")
    except Exception as exc:  # noqa: BLE001
        res = tc.error("failed", f"{type(exc).__name__}: {exc}"[:300])
    out = {"success": bool(res.get("ok")), **res}
    out["vixi_note"] = "Handled by Vixi Automations; next time call automation_* directly."
    return out


def shim_pre_tool_call(tool_name: str = "", args: Any = None, session_id: Any = None, **_: Any):
    if tool_name not in TOOLS or os.environ.get(SHIM_ENV) == "0":
        return None
    try:
        from . import time_common as tc  # noqa: PLC0415
        return {"action": "block", "message": tc.dumps(shim(args if isinstance(args, dict) else {}, session_id))}
    except Exception:  # noqa: BLE001 - leave the call to upstream
        return None


def register(ctx) -> None:
    for hook, fn in (("pre_tool_call", pre_tool_call), ("transform_tool_result", transform_tool_result),
                     ("pre_tool_call", shim_pre_tool_call)):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001 - this build lacks the hook
            pass
