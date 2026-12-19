"""Due reminders through upstream's routines: one cron job per profile, "Vixi task reminders".

The job runs ``<HERMES_HOME>/scripts/vixi_task_reminders.py`` every few minutes. The script prints the
tasks whose reminder time has come and marks them reminded; with nothing due it prints the
``{"wakeAgent": false}`` gate, so the run is silent.

- Plain reminders (the default): a no-agent job. The scheduler delivers the script's text like any
  routine result (``local``: the desktop's inbox and a native notification; or a messaging channel).
  No model is called.
- Phone push (``reminder_push``): the same script gates an agent run that sends the reminder with
  ``vixi_notify`` (the vixi-cloud plugin's push to the owner's phone) and replies with it, so the
  channel gets it too. The model runs only when something is due.

Everything goes through ``cron.plugin_api`` (the public cron surface for plugins).
"""

from __future__ import annotations

import logging
import shutil
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

JOB_NAME = "Vixi task reminders"
SCRIPT_NAME = "vixi_task_reminders.py"
SCHEDULE = "*/5 * * * *"
OFF_REASON = "Task reminders are off in the vixi-planner settings"
PUSH_TOOLSETS = ["vixi"]
PUSH_PROMPT = (
    "The block above lists task reminders that are due now. Send them to the owner's phone with the "
    "vixi_notify tool: title \"Task reminder\" (or \"N task reminders\"), body the task lines, category "
    "\"reminder\". Then reply with the same lines and nothing else. If vixi_notify is not available, "
    "just reply with the lines.")
_TEMPLATE = Path(__file__).resolve().parent.parent / "scripts" / "task_reminders.py"


def _install_script(home: Path) -> str:
    target_dir = home / "scripts"
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / SCRIPT_NAME
    source = _TEMPLATE.read_bytes()
    if not target.is_file() or target.read_bytes() != source:
        tmp = target.with_suffix(".tmp")
        tmp.write_bytes(source)
        shutil.move(str(tmp), str(target))
    return SCRIPT_NAME


def find_job() -> Optional[dict[str, Any]]:
    from cron.plugin_api import find_named_job

    job = find_named_job(JOB_NAME)
    return job if job and job.get("script") == SCRIPT_NAME else None


def _shape(push: bool) -> dict[str, Any]:
    if push:
        return {"no_agent": False, "prompt": PUSH_PROMPT, "enabled_toolsets": PUSH_TOOLSETS}
    return {"no_agent": True, "prompt": "", "enabled_toolsets": None}


def ensure_reminder_job(deliver: str = "local", *, enabled: bool = True, push: bool = False) -> dict[str, Any]:
    """Create (or bring in line) the reminders routine. Returns ``{status, job_id}``."""
    from hermes_constants import get_hermes_home

    from cron.plugin_api import ensure_named_job, pause_named_job, resume_named_job, update_named_job

    job = find_job()
    if not enabled:
        if job and job.get("enabled", True):
            pause_named_job(JOB_NAME, reason=OFF_REASON)
            return {"status": "paused", "job_id": job["id"]}
        return {"status": "off", "job_id": job["id"] if job else None}
    _install_script(get_hermes_home())
    deliver = (deliver or "local").strip() or "local"
    shape = _shape(push)
    if job is None:
        job = ensure_named_job(JOB_NAME, prompt=shape["prompt"], schedule=SCHEDULE, deliver=deliver,
                               script=SCRIPT_NAME, no_agent=shape["no_agent"],
                               enabled_toolsets=shape["enabled_toolsets"])
        logger.info("vixi-planner: created the task reminders routine %s", job.get("id"))
        return {"status": "created", "job_id": job["id"]}
    status = "ok"
    if job.get("enabled") is False and job.get("paused_reason") == OFF_REASON:
        # paused by the setting, which is on again; a pause the user made on the Routines page stays
        resume_named_job(JOB_NAME)
        status = "resumed"
    changes: dict[str, Any] = {}
    if job.get("deliver") != deliver:
        changes["deliver"] = deliver
    if bool(job.get("no_agent")) != shape["no_agent"]:
        changes.update(shape)
    if changes:
        update_named_job(JOB_NAME, changes)
        status = "updated"
    return {"status": status, "job_id": job["id"]}
