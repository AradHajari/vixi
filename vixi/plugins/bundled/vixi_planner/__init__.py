"""vixi-planner: Vixi's calendar, task list and morning brief, as a Hermes plugin.

Registers from ``register(ctx)``:

* calendar tools (toolset ``vixi_calendar``) over Google Calendar, Outlook and CalDAV;
* task tools (toolset ``vixi_tasks``) over a local list with optional Google Tasks / To Do /
  Todoist sync and due reminders through a no-agent routine;
* ``vixi_morning_brief`` (toolset ``vixi_brief``) and the "Vixi morning brief" routine template;
* a ``pre_tool_call`` hook that sends calendar writes through Hermes' approval gate.

The Calendar and Tasks pages are the package's desktop half (``desktop/plugin.js``) over the
dashboard routes in ``dashboard/plugin_api.py``. Credentials: ``connectors.py``.
"""

from __future__ import annotations

import logging
from typing import Any

from .brief import BLUEPRINT
from .planner import Planner
from .tools import BRIEF_TOOLSET, CALENDAR_TOOLSET, SCHEMAS, TASKS_TOOLSET, Tools

logger = logging.getLogger(__name__)

_TOOLSETS = {name: (CALENDAR_TOOLSET if name.startswith("calendar_") else
                    TASKS_TOOLSET if name.startswith("task_") else BRIEF_TOOLSET) for name in SCHEMAS}


def register(ctx: Any) -> None:
    tools = Tools(Planner())
    handlers = tools.handlers()
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=_TOOLSETS[name], schema=schema, handler=handlers[name])
    ctx.register_hook("pre_tool_call", tools.approval)
    register_blueprint = getattr(ctx, "register_automation_blueprint", None)
    if callable(register_blueprint):
        fields = {k: v for k, v in BLUEPRINT.items() if k != "key"}
        register_blueprint(BLUEPRINT["key"], **fields)
    logger.info("vixi-planner: %d tools registered", len(SCHEMAS))
