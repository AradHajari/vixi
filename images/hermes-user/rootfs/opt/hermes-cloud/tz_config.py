#!/usr/bin/env python3
"""Apply the user's time zone to upstream Hermes (UX-CONN-13; docs/handoffs/reminders-2026-10-29.md).

Runs as the hermes user in Hermes' own venv (comment-preserving ``hermes_yaml``), like model_config.py. Called by the
agent's settings loop when control's ``GET /internal/instance/settings`` reports a different ``timeZone`` (the IANA
zone of the device the user last opened Vixi AI on; the clients save it automatically).

    tz_config.py --timezone America/Toronto

* ``timezone:`` (top level of ``$HERMES_HOME/config.yaml``): upstream ``hermes_time`` reads it for the system prompt's
  date line and for cron. Image patch p06_tz_live keys its cache by the file's mtime, so the next turn and the next
  cron tick see the new zone without a gateway restart.
* Recurring cron-expression jobs are re-anchored (``update_job`` with their own schedule recomputes ``next_run_at``
  in the new zone), so "every Monday at 9am" means 9:00 where the user is. One-shots keep their absolute instant and
  interval jobs their cadence.

Already set: exits 0 and changes nothing.
"""
from __future__ import annotations

import argparse
import os
import sys
from io import StringIO
from pathlib import Path
from zoneinfo import ZoneInfo


def _yaml():
    sys.path.insert(0, os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes"))
    from hermes_yaml import roundtrip_yaml  # noqa: PLC0415
    return roundtrip_yaml()


def write_config(path: Path, tz: str) -> bool:
    """Sets ``timezone: <tz>``; True when the file changed."""
    yaml = _yaml()
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    cfg = yaml.load(text) if text.strip() else None
    if not isinstance(cfg, dict):
        cfg = {}
    if cfg.get("timezone") == tz:
        return False
    cfg["timezone"] = tz
    out = StringIO()
    yaml.dump(cfg, out)
    before = path.stat() if path.exists() else None
    tmp = path.with_name(path.name + ".hermes-cloud.tmp")
    tmp.write_text(out.getvalue(), encoding="utf-8")
    os.chmod(tmp, before.st_mode & 0o777 if before else 0o640)
    if before is not None and hasattr(os, "chown"):  # no chown on Windows (desktop runner)
        try:
            os.chown(tmp, before.st_uid, before.st_gid)
        except OSError:
            pass  # not root: the file is ours already
    tmp.replace(path)
    return True


def reanchor_jobs() -> int:
    """Recompute ``next_run_at`` of every enabled, unpaused cron-expression job in the (new) configured zone."""
    from cron.jobs import list_jobs, update_job  # noqa: PLC0415 - needs /opt/hermes on sys.path + HERMES_HOME
    n = 0
    for job in list_jobs(include_disabled=False):
        sched = job.get("schedule")
        if not isinstance(sched, dict) or sched.get("kind") != "cron" or job.get("state") == "paused":
            continue
        try:
            update_job(job["id"], {"schedule": dict(sched)})
            n += 1
        except Exception as exc:  # noqa: BLE001 - one bad record must not block the others
            print(f"timezone: could not re-anchor {job.get('id')}: {exc}", file=sys.stderr)
    return n


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--timezone", required=True)
    ap.add_argument("--home", default=os.environ.get("HERMES_HOME", "/opt/data"))
    a = ap.parse_args(argv)
    tz = a.timezone.strip()
    try:
        ZoneInfo(tz)
    except Exception:  # noqa: BLE001 - ZoneInfoNotFoundError, ValueError on odd paths
        print(f"timezone: unknown zone {tz!r}", file=sys.stderr)
        return 2
    os.environ["HERMES_HOME"] = a.home
    os.environ.pop("HERMES_TIMEZONE", None)  # the config file speaks for the user from now on
    if not write_config(Path(a.home) / "config.yaml", tz):
        print("timezone: unchanged")
        return 0
    n = reanchor_jobs()
    print(f"timezone: {tz} ({n} recurring job{'s' if n != 1 else ''} re-anchored)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
