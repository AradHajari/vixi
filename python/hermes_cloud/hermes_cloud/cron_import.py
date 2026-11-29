"""One-time move of upstream cron jobs into Vixi Automations (docs/TIME.md §5.3 "Migration", decision A.5).

On sidecar boot, once per instance (marker ``$HERMES_HOME/.hermes-cloud/cron-imported.json``): read
``cron/jobs.json`` and ``profiles/*/cron/jobs.json``, ``POST /internal/instance/automations/import`` with

    {"jobs": [<raw upstream record> + "profile" (non-default profiles only)], "tz": <config.yaml timezone>}

(lane B's ``LegacyJob`` / ``ImportBody``; control maps them, services/automations/legacy.ts). On success
(2xx with ``{imported: [{legacyJobId, automationId, created}], errors}``) every imported job is paused locally the way upstream
pauses (``enabled: false``, ``state: paused``, ``paused_at``, ``paused_reason``) plus ``vixi_automation_id``, under
upstream's ``.jobs.lock`` flock; the file is kept for rollback. Control dedupes by ``legacyJobId``, so a retry after a
crash between the POST and the local pause is harmless (idempotent). Jobs that are already paused, completed or
migrated are sent too (control keeps them paused / skips them) except migrated ones.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.cron_import")

MARKER = ".hermes-cloud/cron-imported.json"
PAUSED_REASON = "Moved to Vixi Automations"
ControlProxy = Callable[..., Awaitable[tuple[int, Any]]]


def job_files(home: Path) -> list[tuple[str, Path]]:
    out = [("default", home / "cron" / "jobs.json")]
    prof = home / "profiles"
    if prof.is_dir():
        out += [(p.name, p / "cron" / "jobs.json") for p in sorted(prof.iterdir()) if p.is_dir()]
    return [(n, f) for n, f in out if f.is_file()]


def _read(f: Path) -> tuple[Any, list[dict[str, Any]]]:
    data = json.loads(f.read_text(encoding="utf-8"))
    jobs = data.get("jobs", []) if isinstance(data, dict) else data if isinstance(data, list) else []
    return data, [j for j in jobs if isinstance(j, dict)]


def _tz(home: Path) -> str | None:
    """``timezone:`` from config.yaml (tz_config.py writes it); a plain line scan, no yaml dependency."""
    try:
        for line in (home / "config.yaml").read_text(encoding="utf-8").splitlines():
            if line.startswith("timezone:"):
                v = line.split(":", 1)[1].strip().strip("'\"")
                return v or None
    except OSError:
        pass
    return None


def collect(home: Path) -> list[dict[str, Any]]:
    """Every not-yet-migrated job as lane B's ``LegacyJob`` (the raw upstream record + ``profile`` outside the default
    profile; control prefixes its legacyJobId with ``<profile>:``). Over-long text is clipped to the contract's caps."""
    out: list[dict[str, Any]] = []
    for profile, f in job_files(home):
        try:
            _, jobs = _read(f)
        except (OSError, ValueError) as exc:
            log.warning("cron import: %s unreadable: %s", f, exc)
            continue
        for job in jobs:
            if job.get("vixi_automation_id") or not job.get("id"):
                continue
            j = dict(job)
            for k, n in (("prompt", 20_000), ("name", 500), ("id", 200), ("model", 120)):
                if isinstance(j.get(k), str):
                    j[k] = j[k][:n]
            if profile != "default":
                j["profile"] = profile
            out.append(j)
    return out


@contextlib.contextmanager
def _jobs_lock(cron_dir: Path):
    """Upstream's cross-process flock on ``<cron dir>/.jobs.lock`` (cron/jobs.py ``_jobs_lock``), best effort."""
    fd = None
    try:
        import fcntl  # noqa: PLC0415
        fd = open(cron_dir / ".jobs.lock", "a+", encoding="utf-8")
        deadline = time.monotonic() + 10
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() > deadline:
                    break
                time.sleep(0.1)
    except Exception:  # noqa: BLE001
        pass
    try:
        yield
    finally:
        if fd is not None:
            with contextlib.suppress(Exception):
                import fcntl  # noqa: PLC0415
                fcntl.flock(fd, fcntl.LOCK_UN)
            fd.close()


def pause_imported(home: Path, imported: dict[str, str]) -> int:
    """Pause the jobs control imported (``{legacyJobId: automationId}``); returns how many were changed."""
    n = 0
    now = datetime.now(timezone.utc).isoformat()
    for profile, f in job_files(home):
        with _jobs_lock(f.parent):
            try:
                data, jobs = _read(f)
            except (OSError, ValueError):
                continue
            changed = False
            for job in jobs:
                key = str(job.get("id") or "")
                key = key if profile == "default" else f"{profile}:{key}"
                aid = imported.get(key)
                if not aid or job.get("vixi_automation_id"):
                    continue
                job.update({"enabled": False, "state": "paused", "paused_at": now, "paused_reason": PAUSED_REASON,
                            "vixi_automation_id": aid, "vixi_was_enabled": job.get("enabled", True)})
                changed = True
                n += 1
            if changed:
                tmp = f.with_suffix(".vixi-tmp")
                tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
                os.replace(tmp, f)
    return n


def _imported_map(payload: Any) -> dict[str, str]:
    out: dict[str, str] = {}
    for x in (payload or {}).get("imported", []) if isinstance(payload, dict) else []:
        aid = x.get("automationId") or x.get("id") if isinstance(x, dict) else None
        if aid and x.get("legacyJobId"):
            out[str(x["legacyJobId"])] = str(aid)
    return out


async def run_once(home: Path, control: ControlProxy) -> dict[str, Any]:
    """Import once (marker file). Returns ``{state, imported, paused}``; never raises."""
    marker = home / MARKER
    if marker.exists():
        return {"state": "done-before"}
    import asyncio  # noqa: PLC0415
    try:
        items = await asyncio.to_thread(collect, home)
    except Exception as exc:  # noqa: BLE001
        log.warning("cron import: collect failed: %s", exc)
        return {"state": "error"}
    paused = 0
    imported: dict[str, str] = {}
    if items:
        body: dict[str, Any] = {"jobs": items[:500]}
        if tz := _tz(home):
            body["tz"] = tz
        status, payload = await control("POST", "/internal/instance/automations/import", body, timeout=30.0)
        if status == 404:
            return {"state": "control-not-ready"}   # older control: try again next boot
        if not 200 <= status < 300:
            log.warning("cron import: control answered %s", status)
            return {"state": "error", "status": status}
        imported = _imported_map(payload)
        paused = await asyncio.to_thread(pause_imported, home, imported)
    try:
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(json.dumps({"at": time.time(), "count": len(items), "imported": imported}))
    except OSError:
        pass
    log.info("cron import: %d jobs sent, %d imported, %d paused", len(items), len(imported), paused)
    return {"state": "imported", "sent": len(items), "imported": len(imported), "paused": paused}
