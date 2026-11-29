"""ActivitySnapshot (docs/API.md, HANDOFF B4) computed from real Hermes state.

Data sources (verified against nousresearch/hermes-agent v0.22.2):

| field                | source |
|----------------------|--------|
| lastUserActivityAt   | max(state.db ``messages.timestamp`` (epoch float) for ``role='user'`` in sessions whose
|                      | ``source`` is user-facing, the agent's own tunnel bump for user-initiated requests). Turns
|                      | Vixi, upstream or control start (wake, resume, background report, a background batch's
|                      | result and merge turn, an automation run, a workflow / teammate task) are not the person's:
|                      | ``is_machine_text`` / ``is_machine_request``, tunnel.py ``is_user_initiated`` |
| activeRuns           | API server ``GET /health/detailed``: max(``active_agents``, ``api_server.active_runs``);
|                      | fallback state.db ``session_turn_leases`` rows with ``expires_at > now`` |
| activeSubagents      | ``/health/detailed`` ``readiness.checks.background_queues.active_delegations`` (async
|                      | delegations); synchronous subagents run inside an active run and are covered by activeRuns |
| backgroundProcesses  | ``processes.json`` (process_registry checkpoint of running ``process_manage`` processes),
|                      | counting entries whose pid is still alive |
| kanbanRunning        | ``kanban.db`` + ``kanban/boards/*/kanban.db``: ``tasks.status='running'`` |
| browserBusy          | APPROXIMATION: a Chromium/Chrome process is alive in the container |
| voiceOpen            | APPROXIMATION: the instance has no voice signal yet; ``/run/hermes-cloud/voice-open`` marker |
| nextCronFireAt       | ``cron/jobs.json`` (+ ``profiles/*/cron/jobs.json``): min ``next_run_at`` of enabled,
|                      | non-paused jobs, of the next pending timed ``wake_me`` (swarm.db ``wakes``, at its next try
|                      | when it backs off) and of the next parked helper's deadline (``members.waiting_on.until``):
|                      | control wakes a sleeping (hibernated) instance for any of them |
| pinnedAwakeUntil     | ``$HERMES_HOME/.hermes-cloud/pin.json`` ``{"until": iso}`` written by the
|                      | ``hermes_cloud_hold_awake`` tool (future pins only) |
| nextWakeKind         | what ``nextCronFireAt`` is: ``"wake_me"`` (a chat's timed wake-up) or ``"cron"``; null with it |
| helpers              | ``{live, parked}``: active helpers of open swarm runs; parked = waiting on time, mail, an event, |
|                      | the person's answer or their own helpers (swarm.db ``members.waiting_on``), live = the rest.
|                      | Parked helpers are threads blocked in the gateway: only a hibernate keeps them (control lets
|                      | a parked swarm sleep only when the sleep hibernates, protocol ``liveSubagents``) |
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

# Session sources that are not a human interacting (B4: background work does not count).
NON_USER_SOURCES = ("cron", "subagent", "webhook", "kanban", "delegation")
# Turns Vixi starts by itself in a person's chat (stored as role 'user'): a wake_me firing, a resume after a restart, a
# background job reporting back. They are not the person, so they must not count as user activity: otherwise every
# scheduled wake would keep the instance awake for the whole idle window (STALE_AFTER_MS) instead of the short grace.
# Upstream's async delegation result rows ("[ASYNC DELEGATION BATCH COMPLETE — <id>]", "[ASYNC DELEGATION TASK FAILED — …")
# and the merge turn DelegationWatcher then starts (delegation.PROMPT, sent straight to the gateway) are not the person
# either (keep in sync: hermes_plugin/title_prompt.py MACHINE_PREFIXES).
PARKED_STALE_S = 600.0   # a parked helper's deadline further past than this is not reported (next_fire)
# Control's turns for the person's automations (services/control automations/run.ts: "[Vixi automation: <name> · run
# <id>] …", "[Vixi automation retry <n>] …") are not the person either: an automation wake holds the instance only for
# the short background grace (review-ui-idle-hibernate).
# A message one of the person's chats sends another (swarm/http.py session_send: SESSION_PREFIX "[Message from another of
# your chats (<sid>)] …") is the model's, not the person's: it must not hold the instance awake or rename the chat
# (review-instance-fixes #8/#21).
SESSION_SEND_PREFIX = "[Message from another of your chats"
SYSTEM_TURN_PREFIXES = ("[VIXI WAKE]", "[VIXI RESUME]", "[VIXI BACKGROUND]", "[ASYNC DELEGATION ", "[Vixi automation",
                        SESSION_SEND_PREFIX)
# ... nor its workflow-step and teammate tasks (agents.ts taskMessage / nudgeMessage): one of these openers and TASK_MARK.
TASK_OPENERS = ("New task", "You haven't reported the result of task")
TASK_MARK = "report_to_owner"


def system_turn_prefixes() -> tuple[str, ...]:
    from .delegation import PROMPT   # (delegation imports this module)
    return (*SYSTEM_TURN_PREFIXES, PROMPT)


def is_machine_text(text: Any) -> bool:
    """A 'user' message Vixi, upstream or control wrote, not the person (the rows last_user_message_at skips)."""
    if not isinstance(text, str):
        return False
    return text.startswith(system_turn_prefixes()) or (text.startswith(TASK_OPENERS) and TASK_MARK in text)


_MACHINE_HINTS = (b'"automation"', b"[Vixi automation", TASK_MARK.encode(), b"[VIXI ", SESSION_SEND_PREFIX.encode())


def is_machine_request(body: bytes | None) -> bool:
    """A chat request control sends for an automation run (``metadata.source == "automation"``, also the session
    create's top-level ``source``) or whose message is machine text (is_machine_text): not the person's activity. Only
    bodies with a hint are parsed (a send can carry megabytes of attachments)."""
    if not body or not any(h in body for h in _MACHINE_HINTS):
        return False
    try:
        d = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return False
    if not isinstance(d, dict):
        return False
    meta = d.get("metadata")
    if d.get("source") == "automation" or (isinstance(meta, dict) and meta.get("source") == "automation"):
        return True
    return is_machine_text(d.get("message"))

SNAPSHOT_KEYS = (
    "instanceId", "at", "lastUserActivityAt", "activeRuns", "activeSubagents", "backgroundProcesses",
    "kanbanRunning", "browserBusy", "voiceOpen", "nextCronFireAt", "pinnedAwakeUntil", "nextWakeKind", "helpers",
)


def live_subagents(snap: dict[str, Any], *, parked_may_sleep: bool = False) -> int:
    """protocol ``liveSubagents``: the subagents that need the instance awake. ``parked_may_sleep`` for a sleep that
    hibernates (parked swarm helpers live on in the checkpoint); a plain stop ends them, so by default they count."""
    subs = int(snap.get("activeSubagents") or 0)
    h = snap.get("helpers")
    if not isinstance(h, dict):
        return subs
    live, parked = int(h.get("live") or 0), int(h.get("parked") or 0)
    return max(0, live, subs - parked) if parked_may_sleep else max(0, live + parked, subs)


def iso_z(ts: float | datetime | None) -> str | None:
    """RFC 3339 UTC with milliseconds and ``Z`` (what zod ``z.string().datetime()`` accepts)."""
    if ts is None:
        return None
    if isinstance(ts, datetime):
        dt = ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
    else:
        dt = datetime.fromtimestamp(float(ts), tz=timezone.utc)
    dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def parse_ts(value: Any) -> float | None:
    """Epoch seconds from an ISO string (with offset or Z) or a number."""
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        v = float(value)
        return v / 1000.0 if v > 1e12 else v
    try:
        s = str(value).strip().replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except ValueError:
        return None


def _ro_connect(path: Path) -> sqlite3.Connection:
    # Read-only URI; WAL readers still need -shm, which exists while Hermes runs.
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2.0)
    try:
        conn.execute("PRAGMA busy_timeout=2000")
    except Exception:
        conn.close()
        raise
    return conn


def last_user_message_at(state_db: Path) -> float | None:
    if not state_db.exists():
        return None
    try:
        conn = _ro_connect(state_db)
        try:
            marks = ",".join("?" for _ in NON_USER_SOURCES)
            prefixes = system_turn_prefixes()
            system = " ".join("AND substr(COALESCE(m.content, ''), 1, ?) != ?" for _ in prefixes)
            args: list[Any] = list(NON_USER_SOURCES)
            for prefix in prefixes:
                args += [len(prefix), prefix]
            for opener in TASK_OPENERS:
                system += " AND NOT (substr(COALESCE(m.content, ''), 1, ?) = ? AND instr(m.content, ?) > 0)"
                args += [len(opener), opener, TASK_MARK]
            row = conn.execute(
                f"""SELECT MAX(m.timestamp) FROM messages m JOIN sessions s ON s.id = m.session_id
                    WHERE m.role = 'user' AND COALESCE(s.source, '') NOT IN ({marks}) {system}""",
                args,
            ).fetchone()
            return parse_ts(row[0]) if row and row[0] is not None else None
        finally:
            conn.close()
    except sqlite3.Error:
        return None


def active_turn_leases(state_db: Path, now: float) -> int:
    if not state_db.exists():
        return 0
    try:
        conn = _ro_connect(state_db)
        try:
            rows = conn.execute("SELECT expires_at FROM session_turn_leases").fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return 0
    return sum(1 for (exp,) in rows if (parse_ts(exp) or 0) > now)


def _profile_homes(home: Path) -> Iterable[Path]:
    yield home
    prof = home / "profiles"
    if prof.is_dir():
        for p in sorted(prof.iterdir()):
            if p.is_dir():
                yield p


def next_cron_fire(home: Path) -> float | None:
    return next_fire(home)[0]


def next_fire(home: Path, now: float | None = None) -> tuple[float | None, str | None]:
    """``(epoch s, "cron" | "wake_me")`` of the next thing control must wake a sleeping instance for, or (None, None)."""
    best: float | None = None
    for h in _profile_homes(home):
        f = h / "cron" / "jobs.json"
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        jobs = data.get("jobs", []) if isinstance(data, dict) else data if isinstance(data, list) else []
        for job in jobs:
            if not isinstance(job, dict):
                continue
            if job.get("vixi_automation_id"):   # moved to Vixi Automations (cron_import.py): control wakes for it
                continue
            if not job.get("enabled", True) or job.get("paused_at") or str(job.get("state") or "") in ("paused", "completed", "disabled"):
                continue
            ts = parse_ts(job.get("next_run_at"))
            if ts is not None and (best is None or ts < best):
                best = ts
    # A root chat's timed wake_me (docs/SWARM.md §14.5): control wakes the instance for it like for a cron job. So is a
    # parked helper's deadline (review #24): a hibernated instance must be up when its wait_for_message / ask_user times
    # out. One more than PARKED_STALE_S past is a row nobody wakes any more: it must not read as "due now" forever. The
    # same floor applies to an event-only wake's retry time (the watcher retries one within seconds of it).
    info = swarm_info(home)
    floor = (time.time() if now is None else now) - PARKED_STALE_S
    times = [t for t in (info["next_due"], next((u for u in info.get("parked_until") or () if u > floor), None),
                         next((u for u in info.get("retry_at") or () if u > floor), None))
             if t is not None]
    wake = min(times) if times else None
    if wake is not None and (best is None or wake < best):
        return wake, "wake_me"
    return best, ("cron" if best is not None else None)


def swarm_info(home: Path) -> dict[str, Any]:
    """swarm.db's next timed wake and live / parked helpers (hermes_plugin/swarm_wake.py ``snapshot_info``)."""
    from .hermes_plugin.swarm_wake import snapshot_info  # noqa: PLC0415
    return snapshot_info(home / "swarm.db")


def _pid_alive(pid: Any) -> bool:
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if os.name == "nt":   # never os.kill(pid, 0) there: it is TerminateProcess (warmup.pid_alive)
        from .warmup import pid_alive  # noqa: PLC0415
        return pid_alive(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # Zombies count as dead.
    try:
        with open(f"/proc/{pid}/stat", "rb") as fh:
            return fh.read().split(b") ", 1)[1][:1] != b"Z"
    except (OSError, IndexError):
        return True


def _live_processes(home: Path) -> Iterable[dict[str, Any]]:
    for h in _profile_homes(home):
        try:
            data = json.loads((h / "processes.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        entries = data if isinstance(data, list) else list(data.values()) if isinstance(data, dict) else []
        for e in entries:
            if isinstance(e, dict) and not e.get("exited") and _pid_alive(e.get("pid")):
                yield e


def background_turns(home: Path) -> list[dict[str, Any]]:
    """Turns that Send now moved to the background and that still run (image patch p19 writes the file; a gateway that
    restarted since has a new pid, so its stale rows drop out)."""
    try:
        rows = json.loads((home / ".hermes-cloud" / "bg-turns-running.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [r for r in rows if isinstance(r, dict) and str(r.get("id") or "").startswith("bt_") and _pid_alive(r.get("pid"))] \
        if isinstance(rows, list) else []


def background_processes(home: Path) -> int:
    return sum(1 for _ in _live_processes(home)) + len(background_turns(home))


#: Longest command a client gets for the "running in background" chip (the checkpoint's command is already redacted).
COMMAND_MAX = 120


def background_process_list(home: Path) -> list[dict[str, Any]]:
    """The running ``terminal(background=true)`` / ``process_manage`` processes, for the per-chat indicator
    (``GET /hermes-cloud/background``). ``sessionId`` is the chat that started it: the checkpoint's
    ``parent_session_id`` (upstream stamps ``HERMES_SESSION_ID`` on spawn), else null. Same source as
    ``backgroundProcesses``, so the count the reaper keeps the instance awake for is the list the user sees."""
    out = []
    for e in _live_processes(home):
        cmd = " ".join(str(e.get("command") or "").split())
        out.append({"id": str(e.get("session_id") or e.get("pid")),
                    "sessionId": str(e.get("parent_session_id") or "") or None,
                    "command": cmd[:COMMAND_MAX - 1] + "…" if len(cmd) > COMMAND_MAX else cmd,
                    "startedAt": iso_z(parse_ts(e.get("started_at")))})
    for t in background_turns(home):   # a whole turn moved to the background by Send now: its own Stop, a tail
        text = " ".join(str(t.get("command") or "").split())
        out.append({"id": str(t["id"]), "kind": "turn", "sessionId": str(t.get("sessionId") or "") or None,
                    "runId": t.get("runId") or None,
                    "command": text[:COMMAND_MAX - 1] + "…" if len(text) > COMMAND_MAX else text,
                    "tail": str(t.get("tail") or "")[-400:],
                    "startedAt": iso_z(parse_ts(t.get("startedAt")))})
    return out


#: Opens a background-process notice turn (hermes_plugin/background.py, image patch p15 ``tools/vixi_bg.BANNER``).
BACKGROUND_BANNER = "[VIXI BACKGROUND]"
#: How long a finished background process stays in the list (the chip's "finished" line).
FINISHED_SHOW_S = 10 * 60.0
_PROC_ID = re.compile(r"^proc_[0-9a-f]{6,32}$")
_TURN_ID = re.compile(r"^bt_[0-9a-f]{8,32}$")   # a turn Send now moved to the background (image patch p19)


def background_finished_list(home: Path, now: float | None = None) -> list[dict[str, Any]]:
    """Background processes of Vixi chats that ended in the last few minutes (written by the gateway plugin at exit):
    ``{id, sessionId, command, exitCode, stoppedBy (user | vixi), startedAt, endedAt, where?, node?}``, newest first
    (``where: "computer"``: a command on the person's laptop, hermes_cloud/node_jobs.py)."""
    now = time.time() if now is None else now
    try:
        rows = json.loads((home / ".hermes-cloud" / "bg-finished.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    out = []
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict) or not r.get("id"):
            continue
        try:
            ended = float(r.get("endedAt") or 0)
        except (TypeError, ValueError):
            continue
        if now - ended > FINISHED_SHOW_S:
            continue
        cmd = " ".join(str(r.get("command") or "").split())
        code = r.get("exitCode")
        stopped_by = r.get("stoppedBy") if r.get("stoppedBy") in ("user", "vixi") else None
        if stopped_by and code == 0 and r.get("kind") != "turn":
            code = None   # QA-100: rows written before the plugin stopped recording a stopped process as exit 0
        row = {"id": str(r["id"]), "sessionId": str(r.get("sessionId") or "") or None,
               "command": cmd[:COMMAND_MAX - 1] + "…" if len(cmd) > COMMAND_MAX else cmd,
               "exitCode": code if isinstance(code, int) else None,
               "stoppedBy": stopped_by,
               "startedAt": iso_z(parse_ts(r.get("startedAt"))), "endedAt": iso_z(parse_ts(ended))}
        if r.get("where") == "computer":
            row["where"], row["node"] = "computer", str(r.get("node") or "") or None
        if r.get("kind") == "turn":
            row["kind"] = "turn"
        out.append(row)
    return sorted(out, key=lambda r: r.get("endedAt") or "", reverse=True)


def request_background_stop(home: Path, proc: str) -> tuple[int, dict[str, Any]]:
    """The app's Stop on a running background process: a request file the gateway plugin turns into a kill within
    a second (the process lives in the gateway; the agent then hears the user stopped it). 404 when it is not running."""
    if _TURN_ID.match(proc or ""):
        if not any(str(t.get("id")) == proc for t in background_turns(home)):
            return 404, {"error": {"code": "not_found", "message": "That is not running."}}
    elif not _PROC_ID.match(proc or ""):
        return 400, {"error": {"code": "invalid", "message": "unknown process id"}}
    elif not any(str(e.get("session_id") or "") == proc for e in _live_processes(home)):
        return 404, {"error": {"code": "not_found", "message": "That process is not running."}}
    d = home / ".hermes-cloud" / "bg-stop"
    try:
        d.mkdir(parents=True, exist_ok=True)
        (d / proc).write_text(str(time.time()), encoding="utf-8")
    except OSError as exc:
        return 500, {"error": {"code": "io", "message": str(exc)[:200]}}
    return 202, {"id": proc, "stopping": True}


def kanban_running(home: Path) -> int:
    dbs: list[Path] = []
    for h in _profile_homes(home):
        dbs.append(h / "kanban.db")
        boards = h / "kanban" / "boards"
        if boards.is_dir():
            dbs.extend(sorted(boards.glob("*/kanban.db")))
    n = 0
    for db in dbs:
        if not db.exists():
            continue
        try:
            conn = _ro_connect(db)
            try:
                n += int(conn.execute("SELECT COUNT(*) FROM tasks WHERE status = 'running'").fetchone()[0])
            finally:
                conn.close()
        except sqlite3.Error:
            continue
    return n


def browser_busy(proc: Path = Path("/proc")) -> bool:
    if not proc.is_dir():
        return False
    for d in proc.iterdir():
        if not d.name.isdigit():
            continue
        try:
            comm = (d / "comm").read_text().strip().lower()
        except OSError:
            continue
        if comm.startswith(("chrome", "chromium", "headless_shell")):
            return True
    return False


def pinned_until(home: Path, now: float) -> float | None:
    try:
        data = json.loads((home / ".hermes-cloud" / "pin.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    ts = parse_ts(data.get("until")) if isinstance(data, dict) else None
    return ts if ts and ts > now else None


@dataclass
class HealthCounts:
    ok: bool = False
    active_runs: int = 0
    active_subagents: int = 0


def health_counts(detail: dict | None) -> HealthCounts:
    if not isinstance(detail, dict):
        return HealthCounts()
    def _int(v: Any) -> int:
        try:
            return max(0, int(v))
        except (TypeError, ValueError):
            return 0
    agents = detail.get("active_agents")
    agents = len(agents) if isinstance(agents, (list, dict)) else _int(agents)
    api_runs = _int((detail.get("api_server") or {}).get("active_runs"))
    bq = (((detail.get("readiness") or {}).get("checks") or {}).get("background_queues") or {})
    api_runs = max(api_runs, _int(bq.get("active_api_runs")))
    return HealthCounts(ok=True, active_runs=max(agents, api_runs), active_subagents=_int(bq.get("active_delegations")))


@dataclass
class ActivityState:
    """Mutable inputs the agent itself owns (tunnel-driven)."""
    last_tunnel_user_activity: float | None = None
    inflight_user_streams: set[str] = field(default_factory=set)

    def bump(self, now: float | None = None) -> None:
        self.last_tunnel_user_activity = now if now is not None else time.time()


def compute_snapshot(
    *, instance_id: str, home: Path, state: ActivityState, health: dict | None, now: float | None = None,
    proc: Path = Path("/proc"),
) -> dict[str, Any]:
    now = time.time() if now is None else now
    state_db = home / "state.db"
    last = max(
        [t for t in (last_user_message_at(state_db), state.last_tunnel_user_activity) if t is not None],
        default=None,
    )
    hc = health_counts(health)
    runs = hc.active_runs if hc.ok else active_turn_leases(state_db, now)
    runs = max(runs, len(state.inflight_user_streams))
    voice = (Path(os.environ.get("HERMES_CLOUD_RUN_DIR", "/run/hermes-cloud")) / "voice-open").exists()
    fire_at, fire_kind = next_fire(home, now)
    return {
        "instanceId": instance_id,
        "at": iso_z(now),
        "lastUserActivityAt": iso_z(last),
        "activeRuns": runs,
        "activeSubagents": hc.active_subagents,
        "backgroundProcesses": background_processes(home),
        "kanbanRunning": kanban_running(home),
        "browserBusy": browser_busy(proc),
        "voiceOpen": voice,
        "nextCronFireAt": iso_z(fire_at),
        "pinnedAwakeUntil": iso_z(pinned_until(home, now)),
        "nextWakeKind": fire_kind,
        "helpers": dict(swarm_info(home)["helpers"]),
    }


def material(snapshot: dict[str, Any]) -> dict[str, Any]:
    """The part of a snapshot whose change triggers an immediate report (everything but ``at``)."""
    return {k: v for k, v in snapshot.items() if k != "at"}
