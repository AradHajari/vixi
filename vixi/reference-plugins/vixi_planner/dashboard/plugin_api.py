"""Routes for the Calendar and Tasks pages: ``/api/plugins/vixi-planner/...``.

The dashboard imports this file on its own (not as part of the plugin package), so the package
beside it is loaded here under a private module name. Routes are plain functions (FastAPI runs them
in its thread pool) over the same code the agent tools use. Changes made here are the user's own
clicks, so they do not go through the agent's approval gate.
"""

from __future__ import annotations

import importlib
import importlib.util
import sys
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import APIRouter, Body, HTTPException

_PKG_DIR = Path(__file__).resolve().parent.parent
_PKG_NAME = "vixi_planner_dashboard_pkg"


def _package() -> Any:
    init_file = (_PKG_DIR / "__init__.py").resolve()
    # Reuse the copy PluginManager already loaded (preferring hermes_plugins.*) so module-level
    # registries like connectors.register_source() stay shared instead of split across sys.modules.
    fallback = None
    for name, existing in list(sys.modules.items()):
        existing_file = getattr(existing, "__file__", None)
        if not existing_file:
            continue
        try:
            if Path(existing_file).resolve() == init_file:
                if name.startswith("hermes_plugins."):
                    return existing
                fallback = fallback or existing
        except OSError:
            continue
    if fallback is not None:
        return fallback
    mod = sys.modules.get(_PKG_NAME)
    if mod is not None:
        return mod
    spec = importlib.util.spec_from_file_location(_PKG_NAME, init_file,
                                                  submodule_search_locations=[str(_PKG_DIR)])
    if spec is None or spec.loader is None:
        raise ImportError("vixi-planner package not found")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[_PKG_NAME] = mod
    try:
        spec.loader.exec_module(mod)
    except Exception:
        sys.modules.pop(_PKG_NAME, None)
        raise
    return mod


_pkg = _package()
_planner_mod = importlib.import_module(f"{_pkg.__name__}.planner")
_tools_mod = importlib.import_module(f"{_pkg.__name__}.tools")
_connectors_mod = importlib.import_module(f"{_pkg.__name__}.connectors")

router = APIRouter()
_tools_override: Optional[Any] = None


def tools() -> Any:
    return _tools_override or _tools_mod.Tools(_planner_mod.Planner())


def set_tools_for_tests(value: Optional[Any]) -> None:
    global _tools_override
    _tools_override = value


def _run(fn: Callable[[], Any]) -> Any:
    try:
        return fn()
    except _connectors_mod.NotConnected as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except _connectors_mod.ConnectorError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None
    except ValueError as exc:  # CalendarError, TaskError and bad input
        raise HTTPException(status_code=400, detail=str(exc)) from None


@router.get("/status")
def status() -> dict[str, Any]:
    t = tools()
    p = t.p

    def build() -> dict[str, Any]:
        cal = p.calendar()
        from_tasks = p.tasks().counts()
        reminders: dict[str, Any] = {"enabled": bool(p.setting("task_reminders", True))}
        try:
            job = importlib.import_module(f"{_pkg.__name__}.tasks.reminders").find_job()
            reminders["routine"] = {"id": job["id"], "enabled": job.get("enabled", True),
                                    "deliver": job.get("deliver")} if job else None
        except (ImportError, KeyError, OSError, ValueError):  # reminders module unavailable, or cron store unreadable
            reminders["routine"] = None
        return {"timezone": getattr(p.tz, "key", ""), "calendar": {"connected": cal.connected()},
                "tasks": {"counts": from_tasks, "sync": p.setting("task_sync", "none"), "reminders": reminders}}
    return _run(build)


@router.get("/calendar/calendars")
def calendars() -> dict[str, Any]:
    return _run(lambda: tools().calendar_list_calendars({}))


@router.get("/calendar/events")
def events(start: str = "", end: str = "", calendar: str = "", query: str = "") -> dict[str, Any]:
    return _run(lambda: tools().calendar_list_events({"start": start, "end": end, "calendar": calendar, "query": query}))


@router.get("/calendar/free")
def free(duration_minutes: int = 30, start: str = "", end: str = "") -> dict[str, Any]:
    return _run(lambda: tools().calendar_find_free_time({"duration_minutes": duration_minutes, "start": start, "end": end}))


@router.post("/calendar/events")
def create_event(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return _run(lambda: tools().calendar_create_event(body))


@router.post("/calendar/events/{event_id}/move")
def move_event(event_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return _run(lambda: tools().calendar_move_event({**body, "event_id": event_id}))


@router.delete("/calendar/events/{event_id}")
def cancel_event(event_id: str) -> dict[str, Any]:
    return _run(lambda: tools().calendar_cancel_event({"event_id": event_id}))


@router.post("/calendar/undo")
def undo(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    return _run(lambda: tools().calendar_undo(body or {}))


@router.get("/calendar/changes")
def changes() -> dict[str, Any]:
    return _run(lambda: {"changes": tools().p.calendar().changes()})


@router.get("/tasks")
def list_tasks(view: str = "today") -> dict[str, Any]:
    return _run(lambda: tools().task_list({"view": view}))


@router.post("/tasks")
def add_task(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return _run(lambda: tools().task_add(body))


@router.patch("/tasks/{task_id}")
def update_task(task_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    allowed = {k: body[k] for k in ("title", "notes", "due", "priority") if k in body}
    return _run(lambda: {"task": tools().p.tasks().update(task_id, **allowed)})


@router.post("/tasks/{task_id}/complete")
def complete_task(task_id: str, body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    return _run(lambda: tools().task_complete({"task_id": task_id, "done": (body or {}).get("done", True)}))


@router.post("/tasks/{task_id}/snooze")
def snooze_task(task_id: str, body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    return _run(lambda: tools().task_snooze({"task_id": task_id, **(body or {})}))


@router.delete("/tasks/{task_id}")
def delete_task(task_id: str) -> dict[str, Any]:
    def go() -> dict[str, Any]:
        tools().p.tasks().delete(task_id)
        return {"deleted": task_id}
    return _run(go)


@router.post("/tasks/sync")
def sync_tasks() -> dict[str, Any]:
    return _run(lambda: tools().task_sync({}))
