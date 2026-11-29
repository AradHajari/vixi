"""Report automation runs back to control (docs/TIME.md §5.3 AutomationWatcher; contract addendum §B).

Control (lane B) starts each agent run in a fresh session through the edge (``POST /u/api/sessions`` then
``/chat/stream``). Upstream's session create keeps only known ``source`` values (``automation`` becomes ``api_server``),
so a run session is recognised either way:

1. the chat turn control starts carries ``metadata: {source: "automation", runId, automationId}`` (lane B's run.ts):
   the sidecar sees that body on its way to the gateway (``Agent.rewrite_body`` → :meth:`note_chat`) and remembers
   session → run (persisted in ``state_file``). This is the main path and needs nothing from upstream;
2. its **id** is ``vixiauto_<runId>`` (control may pass ``id`` to ``POST /api/sessions``), or
3. its first user message starts with a banner naming the run: ``[Vixi automation: <runId>]`` or
   ``[Vixi automation: <name> · run <runId>]``; also ``sessions.source = 'automation'`` with 2 or 3.

When the session's turn ends (the gateway's p04 ``runs`` row in vixi-events.sqlite) this posts
``POST /internal/instance/automations/runs/<runId> {status, summary, sessionId, swarmRunId}``:

* ``waiting_for_approval`` → ``needs_input`` once (the turn waits for the card; the final status follows later);
* ``completed`` → ``needs_input`` with the question when the answer has a line starting ``[NEEDS_INPUT]`` (the agent is
  truly blocked; the session stays watched and the turn after the user's reply reports the final status), ``silent``
  when the answer is empty or starts with ``[SILENT]``, else ``ok`` with the answer;
* ``failed`` → ``failed`` with the journal's error and ``retryable`` (control continues the run in the same chat with
  backoff, docs/TIME.md addendum F) unless the user's computer went offline; ``cancelled`` after a restart is the same;
  a user's Stop → ``cancelled``;
* if a swarm run exists for the session (swarm.db, lane A1) the report waits until it is done / failed / stopped and
  the root turn after it has ended (a failed swarm reports ``failed``).

Reported runs are remembered in ``state_file`` so a restart does not report twice. Fail-soft throughout.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sqlite3
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

from . import events_journal
from .activity import _ro_connect
from .hermes_plugin.fsgate import FileGate

log = logging.getLogger("hermes_cloud.automations")

SESSION_PREFIX = "vixiauto_"
BANNER = "[Vixi automation:"
_BANNER_RE = re.compile(r"^\s*\[Vixi automation:\s*(?:(?=[^\]\n]*\d)([A-Za-z0-9_.:-]{8,120})|[^\]\n]*?\brun[ =:#]+([A-Za-z0-9_.:-]{1,120}))\s*\]")
_CHAT_RE = re.compile(r"^/api/sessions/([^/?]+)/chat(?:/stream)?$")
_ID_RE = re.compile(r"^vixiauto[_-]([A-Za-z0-9_.:-]{1,120})$")
SILENT = "[SILENT]"
NEEDS_INPUT = "[NEEDS_INPUT]"
_NEEDS_RE = re.compile(r"(?mi)^[ \t*_>-]*\[NEEDS_INPUT\][ \t:*_-]*(.*)", re.S)
_ASK_MARKER_RE = re.compile(r"\[\[vixi-ask:\w*\]\]\s*")   # the approval key on a card's first line: machinery, not text for people
_SUMMARY_RE = re.compile(r"^[ \t*_]*summary\b", re.I)
NOT_RETRYABLE = ("node_offline",)
SUMMARY_MAX = 500
POLL_S = 2.0
TERMINAL = ("completed", "failed", "cancelled")
SWARM_TERMINAL = ("done", "failed", "stopped")

Report = Callable[[str, dict[str, Any]], Awaitable[tuple[int, Any]]]
SwarmRuns = Callable[[str], Any]


def run_id_of(session_id: str, first_user: str | None = None) -> str | None:
    m = _ID_RE.match(session_id or "")
    if m:
        return m.group(1)
    m = _BANNER_RE.match(first_user or "")
    return (m.group(1) or m.group(2)) if m else None


def plain(text: str | None) -> str:
    """Text for people: the ``[[vixi-ask:<key>]]`` approval marker removed, whitespace collapsed."""
    return " ".join(_ASK_MARKER_RE.sub("", text or "").split())


def classify(answer: str | None) -> tuple[str, str]:
    """``(status, summary)`` for a finished turn's last answer: ``needs_input`` (the question after the marker),
    ``silent`` or ``ok``."""
    text = (answer or "").strip()
    m = _NEEDS_RE.search(text)
    if m:
        # The question: the marker's paragraph, without a closing "Summary: …" line the run rules also ask for.
        lines = []
        for line in m.group(1).splitlines():
            if not line.strip() or (lines and _SUMMARY_RE.match(line)):
                if lines:
                    break
                continue
            lines.append(line)
        question = plain(" ".join(lines)) or "Vixi needs your answer to continue."
        return "needs_input", question[:SUMMARY_MAX]
    if not text or text.upper().startswith(SILENT):
        return "silent", ""
    return "ok", " ".join(text.split())[:SUMMARY_MAX]


class AutomationWatcher:
    LOOKBACK_S = 86400.0
    SLACK_S = 5.0
    PENDING_TTL_S = 6 * 3600.0
    WAITING_TTL_S = 3 * 86400.0  # a run that asked the user: watched this long for the reply turn, then dropped quietly
    NO_JOURNAL_QUIET_S = 30.0   # no p04 journal at all (old image): an answer that stayed the last message this long ends it

    def __init__(self, home: Path, report: Report, *, swarm_runs: SwarmRuns | None = None, poll_s: float = POLL_S,
                 state_file: Path | None = None) -> None:
        self.home = home
        self.state_db = home / "state.db"
        self.report = report
        self.swarm_runs = swarm_runs
        self.poll_s = poll_s
        self._since = time.time() - self.LOOKBACK_S
        self._msg_mark: int | None = None
        self.pending: dict[str, dict[str, Any]] = {}   # session -> {run, at, asked}
        self.state_file = state_file
        self.done: dict[str, float] = {}                  # runId -> reported at
        self._load()

    # ------------------------------------------------------------------ persistence
    def _load(self) -> None:
        try:
            raw = json.loads(self.state_file.read_text()) if self.state_file else {}
            self.done = {str(k): float(v) for k, v in (raw.get("done") or {}).items()}
            for sid, info in (raw.get("pending") or {}).items():
                if isinstance(info, dict) and info.get("run") and str(info["run"]) not in self.done:
                    self.pending[str(sid)] = {"run": str(info["run"]), "at": float(info.get("at") or time.time()),
                                              "asked": bool(info.get("asked")), "after": float(info.get("after") or 0),
                                              "waiting": bool(info.get("waiting"))}
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    def note_chat(self, method: str, path: str, body: Any) -> None:
        """A chat turn on its way to the gateway: a ``metadata.source == "automation"`` turn marks its session as
        that run's. Never raises (it runs in the request path)."""
        try:
            if str(method).upper() != "POST" or b'"automation"' not in (body or b""):
                return
            m = _CHAT_RE.match(path.split("?", 1)[0])
            d = json.loads(body) if m else None
            meta = d.get("metadata") if isinstance(d, dict) else None
            if not (isinstance(meta, dict) and meta.get("source") == "automation" and meta.get("runId")):
                return
            from urllib.parse import unquote  # noqa: PLC0415
            sid, run = unquote(m.group(1)), str(meta["runId"])[:120]
            if meta.get("retry"):
                # Control continues a run whose turn failed: follow it again, ignoring the failed turn's row.
                self.done.pop(run, None)
                self.pending[sid] = {"run": run, "at": time.time(), "asked": False, "after": time.time(), "waiting": False}
                self._save()
            elif run not in self.done:
                self.pending[sid] = {"run": run, "at": time.time(), "asked": False}
                self._save()
        except Exception:  # noqa: BLE001
            log.debug("automations: note_chat failed", exc_info=True)

    def _save(self) -> None:
        floor = time.time() - 3 * self.LOOKBACK_S
        self.done = {k: v for k, v in self.done.items() if v > floor}
        if not self.state_file:
            return
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_file.with_suffix(".tmp")
            tmp.write_text(json.dumps({"done": self.done, "pending": self.pending}))
            os.replace(tmp, self.state_file)
        except OSError:
            log.warning("automations: could not save reported runs", exc_info=True)

    # ------------------------------------------------------------------ state.db
    def _discover(self) -> None:
        """New run sessions (by id prefix / source, and by banner) into ``pending``."""
        if not self.state_db.exists():
            return
        conn = _ro_connect(self.state_db)
        try:
            rows = conn.execute(
                "SELECT id, started_at FROM sessions WHERE started_at > ? AND (id LIKE ? OR source = 'automation')",
                (self._since - self.SLACK_S, SESSION_PREFIX + "%")).fetchall()
            for sid, started in rows:
                self._since = max(self._since, float(started or 0))
                self._track(str(sid), None, conn)
            if self._msg_mark is None:
                row = conn.execute("SELECT MAX(id) FROM messages").fetchone()
                # first scan: banners of the last day still count (a run that fired while the sidecar restarted)
                floor = conn.execute("SELECT MIN(id) FROM messages WHERE timestamp > ?", (time.time() - self.LOOKBACK_S,)
                                     ).fetchone() if _has_col(conn, "messages", "timestamp") else None
                self._msg_mark = int((floor[0] if floor and floor[0] else (row[0] or 0)) or 0) - 1
            for mid, sid, content in conn.execute(
                    "SELECT id, session_id, content FROM messages WHERE id > ? AND role = 'user' AND content LIKE ? ORDER BY id",
                    (self._msg_mark, BANNER + "%")).fetchall():
                self._msg_mark = max(self._msg_mark, int(mid))
                self._track(str(sid), str(content or ""), conn)
            row = conn.execute("SELECT MAX(id) FROM messages").fetchone()
            self._msg_mark = max(self._msg_mark, int(row[0] or 0))
        finally:
            conn.close()

    def _track(self, sid: str, first_user: str | None, conn: sqlite3.Connection) -> None:
        if sid in self.pending:
            return
        if first_user is None and not _ID_RE.match(sid):
            r = conn.execute("SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY id LIMIT 1",
                             (sid,)).fetchone()
            first_user = str(r[0] or "") if r else ""
        run = run_id_of(sid, first_user)
        if run and run not in self.done:
            self.pending[sid] = {"run": run, "at": time.time(), "asked": False}

    def _last_answer(self, sid: str) -> tuple[str | None, bool, float]:
        """``(last assistant text, the last message is that answer, its timestamp)``."""
        conn = _ro_connect(self.state_db)
        try:
            ts = "timestamp" if _has_col(conn, "messages", "timestamp") else "0"
            row = conn.execute(f"SELECT content, id, {ts} FROM messages WHERE session_id = ? AND role = 'assistant' "
                               "AND content IS NOT NULL AND content <> '' ORDER BY id DESC LIMIT 1", (sid,)).fetchone()
            last = conn.execute("SELECT MAX(id) FROM messages WHERE session_id = ?", (sid,)).fetchone()
        finally:
            conn.close()
        if not row:
            return None, False, 0.0
        return str(row[0]), bool(last and last[0] == row[1]), float(row[2] or 0)

    def _cost_cents(self, sid: str) -> int | None:
        """The session's spend so far in cents (hermes ``sessions.actual_cost_usd``, else ``estimated_cost_usd``), or None
        when the image's state.db has no cost columns / the run cost nothing measurable."""
        try:
            conn = _ro_connect(self.state_db)
        except Exception:  # noqa: BLE001
            return None
        try:
            cols = [c for c in ("actual_cost_usd", "estimated_cost_usd") if _has_col(conn, "sessions", c)]
            if not cols:
                return None
            row = conn.execute(f"SELECT {', '.join(cols)} FROM sessions WHERE id = ?", (sid,)).fetchone()
        except sqlite3.Error:
            return None
        finally:
            conn.close()
        usd = next((float(v) for v in (row or ()) if v), 0.0)
        return round(usd * 100) if usd > 0 else None

    # ------------------------------------------------------------------ swarm
    async def _swarm(self, sid: str) -> dict[str, Any] | None:
        """The newest swarm run of this session (lane A1), or None (no swarm / store missing)."""
        if self.swarm_runs is None:
            return None
        try:
            res = self.swarm_runs(sid)
            if asyncio.iscoroutine(res):
                res = await res
        except Exception:  # noqa: BLE001
            return None
        runs = res.get("runs") if isinstance(res, dict) else res
        runs = [r for r in runs or [] if isinstance(r, dict)]
        return max(runs, key=lambda r: float(r.get("created_at") or 0)) if runs else None

    # ------------------------------------------------------------------ main
    async def _post(self, sid: str, info: dict[str, Any], status: str, summary: str, swarm: dict[str, Any] | None,
                    extra: dict[str, Any] | None = None) -> bool:
        body: dict[str, Any] = {"status": status, "summary": plain(summary) or None, "sessionId": sid,
                                "swarmRunId": (swarm or {}).get("id"), **(extra or {})}
        cost = await asyncio.to_thread(self._cost_cents, sid)
        if cost is not None:
            body["costCents"] = cost
        try:
            code, _ = await self.report(info["run"], body)
        except Exception as exc:  # noqa: BLE001
            log.warning("automations: report %s failed: %s", info["run"], exc)
            return False
        if code >= 500 or code == 0:
            return False   # retry next scan
        log.info("automations: run %s -> %s (%s)", info["run"], status, code)
        return True

    async def check(self, sid: str, info: dict[str, Any]) -> None:
        row = await asyncio.to_thread(events_journal.run_row, self.home, sid)
        state = row[1] if row else None
        if state == "waiting_for_approval":
            if not info["asked"]:
                cards = await asyncio.to_thread(events_journal.pending_approvals, self.home, sid, row[0], row[2])
                what = next((str(c.get("description") or c.get("command") or "") for c in cards if isinstance(c, dict)), "")
                if await self._post(sid, info, "needs_input", plain(what)[:SUMMARY_MAX], None):
                    info["asked"] = True
            return
        if state is None:
            if events_journal.journal_path(self.home).exists():
                return   # the turn has not started yet (p04 writes its row first)
            answer, is_last, at = await asyncio.to_thread(self._last_answer, sid)
            if not (is_last and answer is not None and time.time() - (at or info["at"]) >= self.NO_JOURNAL_QUIET_S):
                return
            state, updated = "completed", at
        elif state not in TERMINAL:
            return
        else:
            updated = row[2]
            if updated < float(info.get("after") or 0):
                return   # the turn already reported (a question asked, a failed turn being retried): wait for the next
        swarm = await self._swarm(sid)
        if swarm:
            if swarm.get("status") not in SWARM_TERMINAL:
                return
            fin = float(swarm.get("finished_at") or 0)
            if fin and updated + 1.0 < fin and time.time() - fin < 900:
                return   # the root turn that merges the helpers' results has not ended yet
        answer, _, _ = await asyncio.to_thread(self._last_answer, sid)
        extra: dict[str, Any] = {}
        if swarm and swarm.get("status") == "failed":
            status, summary = "failed", " ".join((answer or "").split())[:SUMMARY_MAX]
        elif state != "completed":
            status, summary = "failed", " ".join((answer or "").split())[:SUMMARY_MAX]
            ev = await asyncio.to_thread(events_journal.terminal_event, self.home, sid, row[0]) if row else None
            name, payload = ev or ("", {})
            restarted = name == "run.cancelled" and bool(payload.get("restarted"))
            if state == "cancelled" and not restarted and name != "run.failed":
                status, extra = "cancelled", {"error": "Stopped in the chat."}
            else:
                code = str(payload.get("code") or ("instance_restarted" if restarted else "agent_error"))
                error = str(payload.get("error") or payload.get("message") or code)[:SUMMARY_MAX]
                extra = {"error": error, "retryable": code not in NOT_RETRYABLE}
        else:
            status, summary = classify(answer)
        if await self._post(sid, info, status, summary, swarm, extra):
            if status == "needs_input":
                # Asked the user: keep watching; the turn after their reply reports the final status.
                info.update(asked=True, waiting=True, after=updated + 0.001, at=time.time())
                await asyncio.to_thread(self._save)
                return
            self.pending.pop(sid, None)
            self.done[info["run"]] = time.time()
            await asyncio.to_thread(self._save)

    async def scan(self) -> None:
        try:
            await asyncio.to_thread(self._discover)
        except sqlite3.Error:
            return
        stale = time.time() - self.PENDING_TTL_S
        for sid, info in list(self.pending.items()):
            if info.get("waiting"):
                if info["at"] < time.time() - self.WAITING_TTL_S:
                    self.pending.pop(sid, None)   # never answered: the run stays "needs input" in the app
                    self.done[info["run"]] = time.time()
                    await asyncio.to_thread(self._save)
                    continue
            elif info["at"] < stale:
                if await self._post(sid, info, "failed", "The run did not finish within 6 hours.", None):
                    self.done[info["run"]] = time.time()
                self.pending.pop(sid, None)
                continue
            try:
                await self.check(sid, info)
            except sqlite3.Error:
                continue

    async def loop(self) -> None:
        # Run sessions, banners and answers are all state.db commits (swarm progress: swarm.db): skip the scan while
        # neither file changed; the gate still opens every 30 s for the time-based give-ups.
        gate = FileGate(self.state_db, self.state_db.parent / "swarm.db", max_quiet_s=30.0)
        while True:
            try:
                if gate.due():
                    await self.scan()
            except Exception:  # noqa: BLE001
                log.exception("automations: scan failed")
            await gate.sleep(self.poll_s)


def _has_col(conn: sqlite3.Connection, table: str, col: str) -> bool:
    try:
        return any(r[1] == col for r in conn.execute(f"PRAGMA table_info({table})"))
    except sqlite3.Error:
        return False
