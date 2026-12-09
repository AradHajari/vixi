"""Cron calls for plugins: schedule one named job, and read where cron delivers a job's output.

Published as a whole module (``hermes_cli/data/plugin_api.json``), so a dashboard route or a
standalone process without a ``ctx`` can use it too. Each function uses the scheduler's own job
and delivery logic. Guide: plugins/index.md § Schedule a job once and read where cron
delivers it.
"""
from __future__ import annotations

import contextlib as _contextlib
import logging as _logging
from pathlib import Path as _Path
from typing import TYPE_CHECKING as _TYPE_CHECKING, Any as _Any, Optional as _Optional

from cron.jobs import AmbiguousJobReference

if _TYPE_CHECKING:
    from cron.scheduler import CronSchedulerRegistrationError

_logger = _logging.getLogger(__name__)

__all__ = [
    "AmbiguousJobReference",
    "CronSchedulerRegistrationError",
    "agent_scheduling_allowed",
    "delivery_platforms",
    "ensure_named_job",
    "find_named_job",
    "pause_named_job",
    "resume_named_job",
    "update_named_job",
]


def __getattr__(name: str) -> _Any:
    if name == "CronSchedulerRegistrationError":
        from cron.scheduler import CronSchedulerRegistrationError
        return CronSchedulerRegistrationError
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


@_contextlib.contextmanager
def _home_scope(home: _Optional[str | _Path]):
    """Run the block for profile ``home``, or for the active profile when ``home`` is ``None``.

    ``home`` is bound whole (home, secrets and terminal policy, as core binds a profile) with its
    cron store. A profile other than this process's own also runs under multiplex semantics, as a
    cron fire for it does, so a process-wide setting (``HERMES_TIMEZONE``) never speaks for it."""
    if home is None:
        yield
        return
    from agent.runtime_scope import bind_profile_scope
    from agent.secret_scope import reset_multiplex_context, set_multiplex_context
    from cron.jobs import use_cron_store
    from cron.scheduler_provider import routed_profile_fire

    with bind_profile_scope(home), use_cron_store(home), _contextlib.ExitStack() as stack:
        if routed_profile_fire(home):
            stack.callback(reset_multiplex_context, set_multiplex_context(True))
        yield


def _expanded(home: _Optional[str | _Path]) -> _Optional[_Path]:
    """*home* read the way Hermes reads a home path (``~`` and environment variables expanded), so
    the existence check, the profile bind and the cron store all name one directory."""
    if home is None:
        return None
    from hermes_constants import _expand_hermes_home
    return _expand_hermes_home(str(home))


def ensure_named_job(
    name: str,
    *,
    prompt: str,
    schedule: str,
    repeat: _Optional[int] = None,
    deliver: _Optional[str] = None,
    enabled_toolsets: _Optional[list[str]] = None,
    home: _Optional[str | _Path] = None,
    script: _Optional[str] = None,
    no_agent: bool = False,
) -> dict[str, _Any]:
    """Return the stored job named exactly ``name``, creating it when none exists.

    ``script`` names a file under ``<home>/scripts/`` run before each fire (its stdout is the
    run's context, and a last line ``{"wakeAgent": false}`` skips the run); ``no_agent=True``
    makes a job that runs only that script and delivers its stdout verbatim, with no model call
    (``prompt`` may then be empty). Vixi addition (vixi/UPSTREAM-EDITS.md).

    Every job counts, disabled ones included. Two or more with that name raise
    ``AmbiguousJobReference`` and create nothing. An existing enabled job has its trigger registered
    with the active scheduler provider again and is returned as stored, in the shape a new job has:
    its prompt and schedule are not updated. A new job is created and registered the way ``hermes cron add`` does it. A
    registration that fails, for a new job or an existing one, raises that command's
    ``CronSchedulerRegistrationError`` (a ``RuntimeError`` with the saved job as ``.job``).

    ``name`` must be a non-empty ``str`` with no leading or trailing whitespace, since cron could
    not find any other name again; anything else raises ``ValueError`` before anything is written.

    ``home`` runs the call against that profile's home, cron store, secrets and settings (its
    time zone for a schedule), all restored afterwards; ``~`` and environment variables are expanded
    once. Its secrets are read from its own files, also when it is the profile already active.
    A ``home`` that is not an existing directory raises ``FileNotFoundError`` and is not created.
    Inside a hosted activity, which cannot act for a profile, binding one is refused. The lookup
    and create are not atomic across processes: a caller that can race with itself serializes its own calls.
    """
    from cron.jobs import _normalize_job_record, load_jobs
    from cron.scheduler import CronSchedulerRegistrationError, create_job_with_scheduler_registration
    from cron.scheduler_provider import effective_cron_scheduler

    if not isinstance(name, str) or not name or name != name.strip():
        raise ValueError(
            f"job name must be non-empty with no leading or trailing whitespace, got {name!r}")
    home = _expanded(home)
    if home is not None and not home.is_dir():
        raise FileNotFoundError(f"Hermes home does not exist: {home}")
    with _home_scope(home):
        matches = [job for job in map(_normalize_job_record, load_jobs()) if job.get("name") == name]
        if len(matches) > 1:
            raise AmbiguousJobReference(name, matches)
        if matches:
            job = matches[0]
            if job.get("enabled", True):
                try:
                    effective_cron_scheduler().register_job(job)
                except Exception as exc:
                    raise CronSchedulerRegistrationError(job, exc) from exc
            return job
        extra: dict[str, _Any] = {"script": script, "no_agent": True} if no_agent else (
            {"script": script} if script else {})
        return create_job_with_scheduler_registration(
            prompt=(prompt or None) if no_agent else prompt, schedule=schedule, name=name, repeat=repeat,
            deliver=deliver, enabled_toolsets=enabled_toolsets, **extra)


# Vixi additions (vixi/UPSTREAM-EDITS.md): read, change, pause and resume the job a plugin made with
# ensure_named_job, by the same exact name, without reaching into cron.jobs.

_UPDATABLE_FIELDS = frozenset({"prompt", "schedule", "deliver", "script", "no_agent", "enabled_toolsets", "repeat"})


def _named(name: str) -> _Optional[dict[str, _Any]]:
    from cron.jobs import _normalize_job_record, load_jobs
    matches = [job for job in map(_normalize_job_record, load_jobs()) if job.get("name") == name]
    if len(matches) > 1:
        raise AmbiguousJobReference(name, matches)
    return matches[0] if matches else None


def _register(job: _Optional[dict[str, _Any]]) -> _Optional[dict[str, _Any]]:
    if job is not None and job.get("enabled", True):
        from cron.scheduler import CronSchedulerRegistrationError
        from cron.scheduler_provider import resolve_cron_scheduler
        try:
            resolve_cron_scheduler().register_job(job)
        except Exception as exc:
            raise CronSchedulerRegistrationError(job, exc) from exc
    return job


def _existing_home(home: _Optional[str | _Path]) -> _Optional[_Path]:
    home = _expanded(home)
    if home is not None and not home.is_dir():
        raise FileNotFoundError(f"Hermes home does not exist: {home}")
    return home


def find_named_job(name: str, *, home: _Optional[str | _Path] = None) -> _Optional[dict[str, _Any]]:
    """The stored job named exactly ``name`` (disabled ones included), or ``None``. Two or more
    raise ``AmbiguousJobReference``. ``home`` as in :func:`ensure_named_job`, but a home that does
    not exist answers ``None``."""
    home = _expanded(home)
    if home is not None and not home.is_dir():
        return None
    with _home_scope(home):
        return _named(name)


def update_named_job(name: str, changes: dict[str, _Any], *,
                     home: _Optional[str | _Path] = None) -> _Optional[dict[str, _Any]]:
    """Change fields of the job named ``name`` and return it, or ``None`` when there is none.

    Only ``prompt``, ``schedule``, ``deliver``, ``script``, ``no_agent``, ``enabled_toolsets`` and
    ``repeat`` may change (anything else raises ``ValueError`` before anything is written), through
    the scheduler's own update, which re-derives the schedule fields. An enabled job's trigger is
    registered again with the active scheduler provider."""
    bad = set(changes) - _UPDATABLE_FIELDS
    if bad:
        raise ValueError(f"cannot update job field(s): {', '.join(sorted(bad))}")
    from cron.jobs import update_job
    home = _existing_home(home)
    with _home_scope(home):
        job = _named(name)
        if job is None:
            return None
        return _register(update_job(job["id"], dict(changes)) if changes else job)


def pause_named_job(name: str, *, reason: _Optional[str] = None,
                    home: _Optional[str | _Path] = None) -> _Optional[dict[str, _Any]]:
    """Pause the job named ``name``; ``reason`` is kept as its ``paused_reason`` (shown where
    routines are listed). ``None`` when there is no such job."""
    from cron.jobs import pause_job
    home = _existing_home(home)
    with _home_scope(home):
        job = _named(name)
        return None if job is None else pause_job(job["id"], reason=reason)


def resume_named_job(name: str, *, home: _Optional[str | _Path] = None) -> _Optional[dict[str, _Any]]:
    """Resume the paused job named ``name`` and register its trigger; ``None`` when there is none."""
    from cron.jobs import resume_job
    home = _existing_home(home)
    with _home_scope(home):
        job = _named(name)
        return None if job is None else _register(resume_job(job["id"]))


def delivery_platforms(
    job_id: _Optional[str] = None, *, home: _Optional[str | _Path] = None,
) -> _Optional[tuple[str, ...]]:
    """The platforms cron would deliver a job's output to right now, lower-cased, in order.

    ``job_id=None`` answers for the cron run bound in this process's calling context using that
    firing run's own delivery settings — edits or deletions saved to the job store mid-run do not
    change the answer — and returns ``None`` outside one (or in a delegated child). A hook in a
    plugin host has no cron run bound in its own process and calls ``ctx.cron_delivery_platforms()``
    instead so the lookup runs in the gateway. Passing an explicit ``job_id`` previews the saved job
    in the store (returning ``None`` when no stored job has that id). ``()`` means the job delivers
    nowhere. It reads the normal delivery lane; a ``failure_deliver`` override is not consulted. The
    targets come from cron's own resolver, so ``all``, the ``origin`` fallback, home channels and
    Bot Chat tokens follow cron's rules. Only platform names are returned, never chat or thread ids.
    A non-``None`` ``home`` requires an explicit ``job_id``; otherwise raises ``ValueError``.
    A preview with ``home`` uses that profile's home, cron store and secrets, or returns ``None``
    if the directory does not exist. Firing-run lookups use the profile already bound to the run.
    """
    from cron.execution_identity import _current_cron_execution_job
    from cron.jobs import get_job
    from cron.scheduler_delivery import _resolve_delivery_targets

    if home is not None and job_id is None:
        raise ValueError("job_id is required when home is specified")
    home = _expanded(home)
    if home is not None and not home.is_dir():
        return None
    firing_job = _current_cron_execution_job() if job_id is None else None
    if job_id is None and firing_job is None:
        return None
    with _home_scope(home):
        job = firing_job if job_id is None else get_job(job_id)
        if job is None:
            return None
        platforms = [str(target["platform"]).lower() for target in _resolve_delivery_targets(job)]
    return tuple(dict.fromkeys(platforms))


@_contextlib.contextmanager
def _config_only_scope(home: _Optional[_Path]):
    """Bind only *home*'s profile scope without hydrating its secrets or running external secret
    sources, for config-only policy reads."""
    if home is None:
        yield
        return
    from agent.runtime_scope import bind_profile_scope

    with bind_profile_scope(home, hydrate_secrets=False):
        yield


def agent_scheduling_allowed(*, home: _Optional[str | _Path] = None) -> bool:
    """Whether the profile lets a cron run schedule cron jobs itself (``cron.allow_agent_scheduling``).

    ``True`` only when that setting is on, read the way cron reads it when it decides whether a cron
    run gets the ``cronjob`` toolset. ``False`` when it is unset or off, and also when the profile's
    config cannot be read or parsed (no last-known-good copy stands in) or its ``cron`` section is
    not a mapping. Check it before ``ensure_named_job`` defers a follow-up job from inside a cron
    run, so a profile that keeps agent scheduling off cannot chain jobs through a plugin.

    ``home`` reads that profile's config instead of the active one's (``~`` and environment
    variables expanded once) without hydrating that profile's secrets or running its secret sources;
    a ``home`` that is not an existing directory returns ``False``.
    A profile with no ``config.yaml`` returns ``False`` (cron skips its config then, so a managed
    overlay alone never enables it). A frozen-policy worker is detached from profile files and
    answers only for its own profile, from its config snapshot; another ``home`` returns ``False``.
    """
    from agent.safe_worker_policy import worker_config_snapshot
    from hermes_cli.config_backend import ConfigBackendUnavailable, config_exists
    from hermes_constants import get_hermes_home

    home = _expanded(home)
    if home is not None and not home.is_dir():
        return False
    try:
        if (home is not None and worker_config_snapshot() is not None
                and home.resolve() != get_hermes_home().resolve()):
            return False  # a frozen worker must not read another profile's files
        with _config_only_scope(home):
            from hermes_cli.config import get_config_path
            from hermes_cli.config_effective import load_user_config_effective
            cfg_path = get_config_path()
            if not config_exists(str(cfg_path)):
                return False  # same guard cron/scheduler.py applies before reading the config
            cfg = load_user_config_effective(cfg_path, fail_closed=True)
    except (Exception, ConfigBackendUnavailable):  # unreadable, unparsable, backend down or unbindable
        _logger.debug("cron.allow_agent_scheduling unreadable for %s", home or "the active profile",
                      exc_info=True)
        return False
    cron_cfg = cfg.get("cron") if isinstance(cfg, dict) else None
    if not isinstance(cron_cfg, dict):
        return False
    return bool(cron_cfg.get("allow_agent_scheduling"))
