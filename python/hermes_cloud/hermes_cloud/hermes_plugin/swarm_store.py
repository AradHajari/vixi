"""The swarm store: runs, members, board, mailboxes, session links, lineage (docs/SWARM.md §2). Stdlib only.

Why it lives in the plugin directory: the gateway loads the plugin as a flat copy of ``hermes_plugin/*.py`` (images/
hermes-user/Dockerfile) and the ``hermes_cloud`` package is not importable there, while both processes must run the
same SQL against ``$HERMES_HOME/swarm.db``. The sidecar imports this module as ``hermes_cloud.swarm.store`` (a
re-export), the gateway-side plugin as ``from . import swarm_store``.

Concurrency model. SQLite WAL, one connection per thread (``check_same_thread`` stays on), autocommit with explicit
``BEGIN IMMEDIATE`` for every read-modify-write, ``busy_timeout=5000``. Every write that others may wait on bumps an
in-process ``threading.Condition`` (same process wakes at once). The other process's commits reach waiters through ONE
watcher per process: the gateway channel thread notices swarm.db change (FileGate / inotify) and calls ``notify``, so a
blocked ``wait_for_message`` reads the db only when something was written (§14.5); where no watcher runs (the sidecar,
tests) waiters re-read every ``WAIT_POLL_S`` as before. No sockets or files between the processes. Board writes are
compare-and-set on ``version``; ``claim`` checks owner, status and deps inside the same immediate transaction, so two
racing claimers cannot both win.

Bounds. Board items per run ``MAX_BOARD_ITEMS``; text > ``INLINE_MAX`` (16 KB) is written to
``$HERMES_HOME/swarm/<run>/<name>`` and the row keeps the ref plus a ``PREVIEW_MAX`` preview; message bodies above
``MESSAGE_MAX`` are refused (put it in a file and send the path); waits are capped at ``WAIT_MAX_S``.

Fail-soft. Callers in the turn path (``lineage_root`` for approvals, the plugin's pre_llm_call) use the module-level helpers at the end of this file
wrappers that return None on any sqlite/OS error; tool handlers turn ``SwarmError`` into the plugin's error shape.

Gateway boot identity. Children are threads in the gateway: a member row written by a gateway process that is gone
can never finish. ``BOOT`` (pid + start time of this process) is stamped on child rows; ``reconcile_boot`` (gateway
control thread at start, sidecar watcher on every heartbeat change) marks rows of an older boot ``interrupted``.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Callable, Iterable

from . import swarm_events

log = logging.getLogger("hermes_cloud.swarm")

INLINE_MAX = 16 * 1024
PREVIEW_MAX = 2048
MESSAGE_MAX = 256 * 1024
OUTPUT_MAX = 1024 * 1024
TITLE_MAX = 200
GOAL_MAX = 2000
MAX_BOARD_ITEMS = 500
MAX_DEPS = 50
MAX_NOTES = 20
MAX_MESSAGES_PER_RUN = 5000
WAIT_MAX_S = 600.0
WAIT_DEFAULT_S = 120.0
ASK_DEFAULT_S = 900.0
WAIT_POLL_S = 0.25
HEARTBEAT_STALE_S = 15.0
NOTICES_KEEP = 20
# Event-driven waits (§14.5). A waiter blocks on ``cond`` and re-reads swarm.db only when ``notify`` ticked: this
# process's writes notify directly, other processes' commits through the one loop that watches the file (the gateway
# channel thread calls ``watch_beat`` every round and ``notify`` when swarm.db changed). Without a fresh beat (the
# sidecar, a test, a stalled loop) a waiter polls every WAIT_POLL_S as before.
UNTIL_MAX_S = 3600.0         # a wait with ``until`` conditions (and ask_user) may block this long
WAIT_SAFETY_S = 30.0         # longest sleep of a watched waiter between swarm.db reads (a lost notify costs this)
WATCH_FRESH_S = 15.0         # a watch_beat this recent means another process's commit reaches us as a notify
ABORT_CHECK_S = 2.0          # in-memory checks (upstream interrupt bit, a buffered live steer): no query
SESSION_POLL_S = 2.0         # ``until.session_done`` reads the events journal (another file) this often
KEEPALIVE_S = 60.0           # a blocked helper tells upstream it is alive (its 1200 s stale verdict)
STEER_LOOKBACK_S = 10.0      # a wait that cannot see its agent's buffered steer also wakes on a live one this recent
MAIL_INLINE_MAX = 16 * 1024  # total inline message text one wait_for_message / board_read result carries
WAIT_KINDS = ("mail", "answer", "approval", "children", "slot", "time", "event")

RUN_STATUSES = ("running", "waiting", "done", "failed", "stopped", "interrupted")
RUN_TERMINAL = ("done", "failed", "stopped")
RUN_BUDGET_MAX = 50.0   # bound on a cap set on purpose (keep in step with delegation_ext.RUN_BUDGET_MAX)
MEMBER_STATUSES = ("queued", "running", "waiting", "done", "failed", "stopped", "interrupted")
MEMBER_ACTIVE = ("queued", "running", "waiting")
MEMBER_KINDS = ("root", "child", "session", "teammate")
BOARD_STATUSES = ("todo", "claimed", "doing", "blocked", "done", "failed")
MESSAGE_KINDS = ("text", "question", "answer", "steer", "system")
SPECIAL_TO = ("root", "user", "*")

BOOT = f"{os.getpid()}-{int(time.time() * 1000)}"

DDL = (
    """CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, root_session_id TEXT NOT NULL, title TEXT,
         status TEXT NOT NULL, created_at REAL, updated_at REAL, budget_usd REAL, spent_usd REAL NOT NULL DEFAULT 0,
         max_depth INTEGER, auto_resume INTEGER NOT NULL DEFAULT 0, spec TEXT, warned_80 INTEGER NOT NULL DEFAULT 0,
         hit_100 INTEGER NOT NULL DEFAULT 0, board_seq INTEGER NOT NULL DEFAULT 0, finished_at REAL,
         resume_attempts INTEGER NOT NULL DEFAULT 0, resumed_at REAL, notice TEXT, call_id TEXT, notices TEXT, rewound TEXT)""",
    "CREATE INDEX IF NOT EXISTS runs_root ON runs(root_session_id, created_at)",
    "CREATE INDEX IF NOT EXISTS runs_status ON runs(status)",
    """CREATE TABLE IF NOT EXISTS members (run_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, parent_id TEXT,
         session_id TEXT, goal TEXT, node TEXT, status TEXT NOT NULL, model TEXT, depth INTEGER NOT NULL DEFAULT 0,
         started_at REAL, finished_at REAL, tool_count INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
         input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, summary TEXT, result TEXT,
         result_ref TEXT, board_item TEXT, gw_boot TEXT, stop_requested INTEGER NOT NULL DEFAULT 0, resume_of TEXT,
         step TEXT, background INTEGER NOT NULL DEFAULT 0, updated_at REAL, tier TEXT, PRIMARY KEY (run_id, id))""",
    "CREATE INDEX IF NOT EXISTS members_status ON members(status)",
    "CREATE INDEX IF NOT EXISTS members_id ON members(id)",
    """CREATE TABLE IF NOT EXISTS board (run_id TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, detail TEXT,
         status TEXT NOT NULL, owner TEXT, deps TEXT NOT NULL DEFAULT '[]', output TEXT, output_ref TEXT,
         created_by TEXT, created_at REAL, updated_at REAL, version INTEGER NOT NULL DEFAULT 1, notes TEXT,
         PRIMARY KEY (run_id, id))""",
    """CREATE TABLE IF NOT EXISTS messages (run_id TEXT NOT NULL, id INTEGER PRIMARY KEY AUTOINCREMENT, from_id TEXT,
         to_id TEXT, kind TEXT NOT NULL, body TEXT, ref TEXT, created_at REAL, read_at REAL, reply_to INTEGER,
         meta TEXT)""",
    "CREATE INDEX IF NOT EXISTS messages_inbox ON messages(run_id, to_id, read_at)",
    """CREATE TABLE IF NOT EXISTS session_links (id INTEGER PRIMARY KEY AUTOINCREMENT, from_session TEXT,
         to_session TEXT, kind TEXT NOT NULL, body TEXT, created_at REAL, delivered_at REAL, run_id TEXT)""",
    "CREATE INDEX IF NOT EXISTS session_links_open ON session_links(kind, delivered_at)",
    """CREATE TABLE IF NOT EXISTS lineage (session_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, member_id TEXT NOT NULL,
         root_session_id TEXT NOT NULL)""",
    # Gateway channel: the sidecar asks, the gateway's swarm control thread does (stop, steer, emit) and answers.
    """CREATE TABLE IF NOT EXISTS control (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, run_id TEXT,
         member_id TEXT, body TEXT, created_at REAL, taken_at REAL, done_at REAL, result TEXT, sig TEXT)""",
    "CREATE INDEX IF NOT EXISTS control_open ON control(taken_at)",
    "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at REAL)",
)


class SwarmError(Exception):
    """A refusal the model (or the HTTP caller) can act on: ``code``, plain ``message``, optional ``hint``/``data``."""

    def __init__(self, code: str, message: str, hint: str | None = None, status: int = 400, **data: Any):
        super().__init__(message)
        self.code, self.message, self.hint, self.status, self.data = code, message, hint, status, data

    def payload(self) -> dict[str, Any]:
        err: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.hint:
            err["hint"] = self.hint
        return {"ok": False, "error": err, **self.data}


def _now() -> float:
    return time.time()


def _j(v: Any) -> str | None:
    return None if v is None else json.dumps(v, ensure_ascii=False, default=str)


# The control channel's rows are signed by the sidecar and checked by the gateway: swarm.db is a file the model's
# terminal (same unix user) can write, and a row it planted must not approve a helper's risky command or steer one.
# The key is derived from the API server key, which both processes hold in memory only (root-only secret on an fd,
# images/hermes-user/rootfs/opt/hermes-cloud/hermes) and the terminal cannot read.
CONTROL_KEY_INFO = b"vixi swarm control v1"
# A signed row is acted on once, and only while fresh: a copy of a signed row (or the same row with taken_at reset) is
# a replay (item 64). The gateway remembers the signatures it took; the window bounds what a restart forgets.
CONTROL_FRESH_S = 900.0
CONTROL_SKEW_S = 60.0


def control_key_from(api_key: str | None) -> bytes | None:
    """The control channel's signing key for this API server key (None without one: rows go unsigned)."""
    return hmac.new(api_key.encode("utf-8"), CONTROL_KEY_INFO, hashlib.sha256).digest() if api_key else None


def control_sig(key: bytes, kind: str, run_id: str | None, member_id: str | None, body: str | None,
                created_at: float | None) -> str:
    msg = json.dumps([kind, run_id, member_id, body, repr(float(created_at or 0.0))], ensure_ascii=False)
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).hexdigest()


def _uj(v: Any, default: Any = None) -> Any:
    if v is None or v == "":
        return default
    try:
        return json.loads(v)
    except (TypeError, ValueError):
        return default


def _s(v: Any, n: int) -> str:
    return ("" if v is None else str(v)).strip()[:n]


def new_run_id() -> str:
    return "run_" + secrets.token_hex(6)


def item_num(item_id: Any) -> int:
    """The number of a board item id ("b40" -> 40); SwarmError ``invalid`` for anything else."""
    text = str(item_id or "").strip()
    try:
        return int(text[1:] if text[:1] in ("b", "B") else text)
    except ValueError:
        raise SwarmError("invalid", f"{text or '?'} is not a board item id.", "Item ids look like b12.") from None


_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


class Store:
    """One swarm.db. Thread-safe: each thread gets its own connection."""

    def __init__(self, path: Path, *, emitter: swarm_events.Emitter | None = None):
        self.path = Path(path)
        self.base = self.path.parent
        self.emitter = emitter or swarm_events.EMITTER
        self._local = threading.local()
        self._ddl_lock = threading.Lock()
        self._ready = False
        self.cond = threading.Condition()
        self._tick = 0
        self._watch_beat = float("-inf")   # monotonic time of the file watcher's last round (watch_beat)
        # control_key_from(<API server key>): control_request signs rows, control_take checks them. None = unsigned
        # rows (a gateway started without the key: nothing to check against).
        self.control_key: bytes | None = None
        self._control_seen: dict[str, float] = {}   # signature -> created_at, for rows this process took

    # ------------------------------------------------------------------ plumbing
    def conn(self) -> sqlite3.Connection:
        c = getattr(self._local, "conn", None)
        if c is None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            c = sqlite3.connect(self.path, timeout=5, isolation_level=None)
            c.row_factory = sqlite3.Row
            c.execute("PRAGMA busy_timeout=5000")
            # Rollback journal, not WAL: the instance volume is 9p (gVisor), where WAL's shared-memory index is not
            # coherent between the gateway and the sidecar process. Live on staging the gateway's view went stale
            # ("database disk image is malformed", its heartbeat frozen at boot) while a fresh connection read the
            # file fine; upstream refuses WAL on such filesystems for the same reason (hermes_state_wal.py). An
            # existing WAL file is converted when no other connection holds it (else SQLite keeps WAL).
            c.execute("PRAGMA journal_mode=DELETE")
            c.execute("PRAGMA synchronous=FULL")
            with self._ddl_lock:
                if not self._ready:
                    for stmt in DDL:
                        c.execute(stmt)
                    have = {r[1] for r in c.execute("PRAGMA table_info(runs)").fetchall()}
                    for col in ("call_id", "notices", "rewound"):   # a swarm.db made before these columns
                        if col not in have:
                            c.execute(f"ALTER TABLE runs ADD COLUMN {col} TEXT")
                    if "tier" not in {r[1] for r in c.execute("PRAGMA table_info(members)").fetchall()}:
                        c.execute("ALTER TABLE members ADD COLUMN tier TEXT")   # the helper's named model option
                    if "waiting_on" not in {r[1] for r in c.execute("PRAGMA table_info(members)").fetchall()}:
                        c.execute("ALTER TABLE members ADD COLUMN waiting_on TEXT")   # §14.3: what it waits for (JSON)
                    if "sig" not in {r[1] for r in c.execute("PRAGMA table_info(control)").fetchall()}:
                        c.execute("ALTER TABLE control ADD COLUMN sig TEXT")
                    self._ready = True
            self._local.conn = c
        return c

    def exists(self) -> bool:
        return self.path.exists()

    def _drop_conn(self) -> None:
        c = getattr(self._local, "conn", None)
        self._local.conn = None
        if c is not None:
            try:
                c.close()
            except sqlite3.Error:
                pass

    def close(self) -> None:
        c = getattr(self._local, "conn", None)
        if c is not None:
            c.close()
            self._local.conn = None

    class _Tx:
        def __init__(self, store: "Store"):
            self.store = store

        def __enter__(self) -> sqlite3.Connection:
            self.c = self.store.conn()
            self.c.execute("BEGIN IMMEDIATE")
            return self.c

        def __exit__(self, et, ev, tb) -> None:
            if et is None:
                try:
                    self.c.execute("COMMIT")
                except sqlite3.DatabaseError:
                    self.store._drop_conn()
                    raise
                return
            try:
                self.c.execute("ROLLBACK")
            except sqlite3.Error:   # the failed statement already ended the transaction (I/O error, malformed)
                pass
            if isinstance(ev, sqlite3.DatabaseError) and not isinstance(ev, sqlite3.IntegrityError):
                self.store._drop_conn()   # a broken connection is not reused by this thread

    def tx(self) -> "Store._Tx":
        return Store._Tx(self)

    def notify(self) -> None:
        with self.cond:
            self._tick += 1
            self.cond.notify_all()

    def watch_beat(self) -> None:
        """The loop watching swarm.db for other processes' commits is alive (it turns them into ``notify``)."""
        self._watch_beat = time.monotonic()

    def watched(self) -> bool:
        return time.monotonic() - self._watch_beat < WATCH_FRESH_S

    def _pause(self, seconds: float) -> None:
        with self.cond:
            self.cond.wait(timeout=max(0.0, seconds))

    def emit(self, session_id: str | None, name: str, payload: dict[str, Any], *, force: bool = False) -> None:
        if name == "swarm.notice" and payload.get("run_id") and payload.get("text"):
            payload = {**payload, "at": payload.get("at") or _now()}
            try:
                self.add_notice(str(payload["run_id"]), str(payload.get("level") or "info"), str(payload["text"]),
                                float(payload["at"]))
            except (sqlite3.Error, TypeError, ValueError):
                pass
        try:
            self.emitter.emit(session_id, name, payload, force=force)
        except Exception as _exc:  # noqa: BLE001
            log.debug("swarm_store: suppressed error: %s", _exc)

    # ------------------------------------------------------------------ offload (§2: > 16 KB never in a row)
    def offload(self, run_id: str, name: str, text: str) -> tuple[str, str | None]:
        """``(inline, ref)``: the text itself and None when small, else a preview and the ref of the file holding it."""
        if len(text.encode("utf-8")) <= INLINE_MAX:
            return text, None
        rel = Path("swarm") / _SAFE_NAME.sub("_", run_id) / _SAFE_NAME.sub("_", name)
        path = self.base / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
        return swarm_events.clip(text, PREVIEW_MAX), rel.as_posix()

    def read_ref(self, ref: str, limit: int | None = None) -> str:
        """The full text behind a ref (only refs under ``swarm/``)."""
        root = (self.base / "swarm").resolve()
        p = (self.base / ref).resolve()
        if root not in p.parents:
            raise SwarmError("invalid", "Not a swarm reference.")
        try:
            text = p.read_text(encoding="utf-8")
        except OSError:
            raise SwarmError("not_found", "That stored value is gone.", status=404) from None
        return text if limit is None else text[:limit]

    def ref_path(self, ref: str) -> Path:
        return self.base / ref

    # ------------------------------------------------------------------ rows -> dicts
    @staticmethod
    def run_dict(r: sqlite3.Row | None) -> dict[str, Any] | None:
        if r is None:
            return None
        return {"id": r["id"], "root_session_id": r["root_session_id"], "title": r["title"], "status": r["status"],
                "created_at": r["created_at"], "updated_at": r["updated_at"], "budget_usd": r["budget_usd"],
                "spent_usd": round(float(r["spent_usd"] or 0), 6), "max_depth": r["max_depth"],
                "auto_resume": bool(r["auto_resume"]), "spec": _uj(r["spec"], {}), "finished_at": r["finished_at"],
                "call_id": r["call_id"]}

    @staticmethod
    def member_dict(r: sqlite3.Row) -> dict[str, Any]:
        return {"run_id": r["run_id"], "id": r["id"], "kind": r["kind"], "parent_id": r["parent_id"],
                "session_id": r["session_id"], "goal": r["goal"], "node": r["node"], "status": r["status"],
                "model": r["model"], "depth": r["depth"], "started_at": r["started_at"], "finished_at": r["finished_at"],
                "tool_count": r["tool_count"], "cost_usd": round(float(r["cost_usd"] or 0), 6),
                "input_tokens": r["input_tokens"], "output_tokens": r["output_tokens"], "summary": r["summary"],
                "result": _uj(r["result"]), "result_ref": r["result_ref"], "board_item": r["board_item"],
                "resume_of": r["resume_of"], "step": r["step"], "background": bool(r["background"]),
                "tier": r["tier"], "waiting_on": _uj(r["waiting_on"])}

    @staticmethod
    def item_dict(r: sqlite3.Row) -> dict[str, Any]:
        return {"id": r["id"], "title": r["title"], "detail": r["detail"], "status": r["status"], "owner": r["owner"],
                "deps": _uj(r["deps"], []), "output": _uj(r["output"]), "output_ref": r["output_ref"],
                "created_by": r["created_by"], "created_at": r["created_at"], "updated_at": r["updated_at"],
                "version": r["version"], "notes": _uj(r["notes"], [])}

    @staticmethod
    def message_dict(r: sqlite3.Row) -> dict[str, Any]:
        return {"id": r["id"], "run_id": r["run_id"], "from": r["from_id"], "to": r["to_id"], "kind": r["kind"],
                "body": r["body"], "ref": r["ref"], "created_at": r["created_at"], "read_at": r["read_at"],
                "reply_to": r["reply_to"], "meta": _uj(r["meta"], {})}

    # ------------------------------------------------------------------ runs
    def get_run(self, run_id: str) -> dict[str, Any] | None:
        return self.run_dict(self.conn().execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone())

    def runs_for(self, root_session_id: str, limit: int = 50, *, shown: bool = False) -> list[dict[str, Any]]:
        """The chat's runs, newest first. ``shown``: without the runs of turns the user edited away (``rewind_from``)."""
        hide = " AND rewound IS NULL" if shown else ""
        rows = self.conn().execute(f"SELECT * FROM runs WHERE root_session_id=?{hide} ORDER BY created_at DESC LIMIT ?",
                                   (root_session_id, limit)).fetchall()
        return [self.run_dict(r) for r in rows]  # type: ignore[misc]

    def rewind_from(self, root_session_id: str, since: float) -> int:
        """The user edited an earlier message: runs that turn or a later one started (created at/after the message) belong
        to turns that are no longer in the chat. They are kept (spend, results) but no longer listed for it. Only ended
        runs: the app refuses an edit while helpers still work. Returns how many were hidden."""
        marks = ",".join("?" * len(RUN_TERMINAL))
        with self.tx() as c:
            return c.execute(f"UPDATE runs SET rewound=? WHERE root_session_id=? AND created_at>=? AND rewound IS NULL "
                             f"AND status IN ({marks})", (str(time.time()), root_session_id, since, *RUN_TERMINAL)).rowcount

    def active_run(self, root_session_id: str) -> dict[str, Any] | None:
        """The root's current run: newest one not done/failed/stopped."""
        marks = ",".join("?" * len(RUN_TERMINAL))
        return self.run_dict(self.conn().execute(
            f"SELECT * FROM runs WHERE root_session_id=? AND status NOT IN ({marks}) ORDER BY created_at DESC LIMIT 1",
            (root_session_id, *RUN_TERMINAL)).fetchone())

    def ensure_run(self, root_session_id: str, *, title: str | None = None, budget_usd: float | None = None,
                   max_depth: int | None = None, auto_resume: bool | None = None,
                   spec: dict[str, Any] | None = None) -> dict[str, Any]:
        """The root session's active run, or a new one (with its ``root`` member). An interrupted run is taken back
        up (status ``running``): the next delegate_task of that chat continues it rather than starting a second card.
        Given fields update an existing run only where it has none (title) or when set explicitly (budget, depth)."""
        if not root_session_id:
            raise SwarmError("invalid", "No chat to attach the run to.")
        created = False
        with self.tx() as c:
            marks = ",".join("?" * len(RUN_TERMINAL))
            row = c.execute(f"SELECT * FROM runs WHERE root_session_id=? AND status NOT IN ({marks}) "
                            "ORDER BY created_at DESC LIMIT 1", (root_session_id, *RUN_TERMINAL)).fetchone()
            now = _now()
            if row is None:
                rid = new_run_id()
                c.execute("INSERT INTO runs (id, root_session_id, title, status, created_at, updated_at, budget_usd, "
                          "max_depth, auto_resume, spec) VALUES (?,?,?,?,?,?,?,?,?,?)",
                          (rid, root_session_id, _s(title, TITLE_MAX) or None, "running", now, now, budget_usd,
                           max_depth, int(bool(auto_resume)), _j(spec or {})))
                c.execute("INSERT INTO members (run_id, id, kind, session_id, status, depth, started_at, updated_at, "
                          "goal) VALUES (?,?,?,?,?,?,?,?,?)",
                          (rid, "root", "root", root_session_id, "running", 0, now, now, "Main chat"))
                created = True
            else:
                rid = row["id"]
                sets, args = ["updated_at=?"], [now]
                if title and not row["title"]:
                    sets.append("title=?"); args.append(_s(title, TITLE_MAX))
                if budget_usd is not None:
                    sets.append("budget_usd=?"); args.append(float(budget_usd))
                if max_depth is not None:
                    sets.append("max_depth=?"); args.append(int(max_depth))
                if auto_resume is not None:
                    sets.append("auto_resume=?"); args.append(int(bool(auto_resume)))
                if row["status"] == "interrupted":
                    sets.append("status='running'")
                if spec:
                    sets.append("spec=?"); args.append(_j({**(_uj(row["spec"], {}) or {}), **spec}))
                c.execute(f"UPDATE runs SET {', '.join(sets)} WHERE id=?", (*args, rid))
        run = self.get_run(rid)
        assert run is not None
        self.emit_run(run, force=created)
        return run

    def set_run_status(self, run_id: str, status: str, *, notice: str | None = None) -> dict[str, Any] | None:
        if status not in RUN_STATUSES:
            raise SwarmError("invalid", f"status must be one of {', '.join(RUN_STATUSES)}")
        now = _now()
        with self.tx() as c:
            c.execute("UPDATE runs SET status=?, updated_at=?, finished_at=CASE WHEN ? IN ('done','failed','stopped') "
                      "THEN ? ELSE NULL END WHERE id=?", (status, now, status, now, run_id))
            if status in RUN_TERMINAL:
                c.execute("UPDATE members SET status=?, finished_at=COALESCE(finished_at, ?), updated_at=? "
                          "WHERE run_id=? AND kind='root' AND status IN ('queued','running','waiting')",
                          (status, now, now, run_id))
        run = self.get_run(run_id)
        if run:
            self.emit_run(run, force=True)
            if notice:
                self.emit(run["root_session_id"], "swarm.notice",
                          {"run_id": run_id, "level": "warn" if status in ("failed", "interrupted") else "info",
                           "text": notice})
        self.notify()
        return run

    def patch_run(self, run_id: str, *, budget_usd: float | None = None, title: str | None = None,
                  auto_resume: bool | None = None) -> dict[str, Any]:
        sets, args = ["updated_at=?"], [_now()]
        if budget_usd is not None:
            # A cap set on purpose; the plan's allowance on the model key is the wall either way (QA-014). Same bound as a
            # cap set from delegate_task (delegation_ext.RUN_BUDGET_MAX).
            if not (0 <= float(budget_usd) <= RUN_BUDGET_MAX):
                raise SwarmError("invalid", f"budget_usd must be between 0 and {RUN_BUDGET_MAX:g}.")
            # a raised budget re-arms the 80 % / 100 % flags
            sets += ["budget_usd=?", "warned_80=CASE WHEN spent_usd < 0.8*? THEN 0 ELSE warned_80 END",
                     "hit_100=CASE WHEN spent_usd < ? THEN 0 ELSE hit_100 END"]
            args += [float(budget_usd), float(budget_usd), float(budget_usd)]
        if title is not None:
            sets.append("title=?"); args.append(_s(title, TITLE_MAX))
        if auto_resume is not None:
            sets.append("auto_resume=?"); args.append(int(bool(auto_resume)))
        with self.tx() as c:
            n = c.execute(f"UPDATE runs SET {', '.join(sets)} WHERE id=?", (*args, run_id)).rowcount
        if not n:
            raise SwarmError("not_found", "No such run.", status=404)
        run = self.get_run(run_id)
        assert run
        self.emit_run(run, force=True)
        return run

    def members(self, run_id: str) -> list[dict[str, Any]]:
        rows = self.conn().execute("SELECT * FROM members WHERE run_id=? ORDER BY started_at, id", (run_id,)).fetchall()
        return [self.member_dict(r) for r in rows]

    def get_member(self, run_id: str, member_id: str) -> dict[str, Any] | None:
        r = self.conn().execute("SELECT * FROM members WHERE run_id=? AND id=?", (run_id, member_id)).fetchone()
        return self.member_dict(r) if r else None

    def find_member(self, member_id: str) -> dict[str, Any] | None:
        """A member by id alone (upstream subagent ids are unique per process); newest run first."""
        r = self.conn().execute("SELECT m.* FROM members m JOIN runs r ON r.id=m.run_id WHERE m.id=? "
                                "ORDER BY r.created_at DESC LIMIT 1", (member_id,)).fetchone()
        return self.member_dict(r) if r else None

    def member_in_chat(self, member_id: str, root_session_id: str, run_id: str | None = None) -> dict[str, Any] | None:
        """A helper (not the root row) of ``run_id`` or of any run of the chat ``root_session_id``; newest run first."""
        r = self.conn().execute(
            "SELECT m.* FROM members m JOIN runs r ON r.id=m.run_id WHERE m.id=? AND m.kind!='root' AND "
            "(r.root_session_id=? OR m.run_id=?) ORDER BY r.created_at DESC LIMIT 1",
            (member_id, root_session_id, run_id or "")).fetchone()
        return self.member_dict(r) if r else None

    def run_payload(self, run: dict[str, Any], member: dict[str, Any] | None = None) -> dict[str, Any]:
        c = self.conn()
        n = c.execute("SELECT COUNT(*) FROM members WHERE run_id=? AND kind!='root'", (run["id"],)).fetchone()[0]
        out = {"run_id": run["id"], "title": run["title"], "status": run["status"], "budget_usd": run["budget_usd"],
               "spent_usd": run["spent_usd"], "members_count": int(n), "root_session_id": run["root_session_id"],
               "created_at": run["created_at"], "call_id": run.get("call_id")}
        choice = (run.get("spec") or {}).get("choice") if isinstance(run.get("spec"), dict) else None
        if isinstance(choice, dict):   # QA-023: Smart team / Full team (shown on the run card)
            out["choice"] = {k: choice.get(k) for k in ("mode", "cap", "used", "plan", "via")}
        if member is not None:  # additive: which member changed (UI refresh without a GET)
            out["member"] = {k: member.get(k) for k in ("id", "kind", "status", "goal", "node", "parent_id", "depth",
                                                         "cost_usd", "step", "board_item", "tier", "waiting_on")}
        return out

    def emit_run(self, run: dict[str, Any], *, member: dict[str, Any] | None = None, force: bool = False) -> None:
        try:
            payload = self.run_payload(run, member)
        except sqlite3.Error:
            return
        self.emit(run["root_session_id"], "swarm.run", payload, force=force)

    def snapshot(self, run_id: str, *, messages: int = 100) -> dict[str, Any]:
        run = self.get_run(run_id)
        if run is None:
            raise SwarmError("not_found", "No such run.", status=404)
        c = self.conn()
        msgs = [self.message_dict(r) for r in c.execute(
            "SELECT * FROM (SELECT * FROM messages WHERE run_id=? ORDER BY id DESC LIMIT ?) ORDER BY id",
            (run_id, messages)).fetchall()]
        # QA-023: the run card's "Smart team · 2 of 3 helpers" reads run.choice, the same field as on swarm.run events
        run = {**run, "choice": self.run_payload(run).get("choice")}
        return {"run": run, "members": self.members(run_id), "board": self.board(run_id), "messages": msgs,
                "notices": self.notices(run_id)}

    def notices(self, run_id: str) -> list[dict[str, Any]]:
        r = self.conn().execute("SELECT notices FROM runs WHERE id=?", (run_id,)).fetchone()
        got = _uj(r["notices"], []) if r else []
        return got if isinstance(got, list) else []

    def add_notice(self, run_id: str, level: str, text: str, at: float | None = None) -> None:
        """Keep a run's ``swarm.notice`` (last NOTICES_KEEP) so the card shows it after a reload (``GET runs/<id>``)."""
        n = {"level": "warn" if level == "warn" else "info", "text": _s(text, 600), "at": at or _now()}
        with self.tx() as c:
            r = c.execute("SELECT notices FROM runs WHERE id=?", (run_id,)).fetchone()
            if r is None:
                return
            got = _uj(r["notices"], []) or []
            if any(isinstance(x, dict) and x.get("text") == n["text"] and abs(float(x.get("at") or 0) - n["at"]) < 5
                   for x in got):
                return
            c.execute("UPDATE runs SET notices=? WHERE id=?", (_j([*got, n][-NOTICES_KEEP:]), run_id))

    def set_call_id(self, run_id: str, call_id: str | None) -> None:
        """The delegate_task tool call that opened the run (first one wins): the app puts the run card there."""
        if call_id:
            with self.tx() as c:
                c.execute("UPDATE runs SET call_id=? WHERE id=? AND call_id IS NULL", (_s(call_id, 200), run_id))

    def _derive_status(self, c: sqlite3.Connection, run_id: str) -> None:
        """Run status follows its children unless it already ended: any active -> running (waiting when every active
        one waits); only un-resumed interrupted ones left -> interrupted."""
        row = c.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()
        if row is None or row["status"] in RUN_TERMINAL:
            return
        counts = {r[0]: r[1] for r in c.execute(
            "SELECT status, COUNT(*) FROM members m WHERE run_id=? AND kind!='root' AND NOT (status='interrupted' AND "
            "EXISTS (SELECT 1 FROM members x WHERE x.run_id=m.run_id AND x.resume_of=m.id)) GROUP BY status",
            (run_id,)).fetchall()}
        if counts.get("queued") or counts.get("running"):
            new = "running"
        elif counts.get("waiting"):
            new = "waiting"
        elif counts.get("interrupted"):
            new = "interrupted"
        else:
            new = "running" if row["status"] in ("waiting", "interrupted") else row["status"]
        if new != row["status"]:
            c.execute("UPDATE runs SET status=?, updated_at=? WHERE id=?", (new, _now(), run_id))

    # ------------------------------------------------------------------ lineage + member lifecycle (A2 calls these)
    def member_for_session(self, session_id: str) -> dict[str, Any] | None:
        """``{run_id, member_id, root_session_id}`` when ``session_id`` is a child's session (lineage), else None."""
        if not session_id:
            return None
        r = self.conn().execute("SELECT run_id, member_id, root_session_id FROM lineage WHERE session_id=?",
                                (session_id,)).fetchone()
        return {"run_id": r[0], "member_id": r[1], "root_session_id": r[2]} if r else None

    def lineage_root(self, session_id: str) -> str | None:
        """The root chat of a child's session, else None."""
        m = self.member_for_session(session_id)
        return m["root_session_id"] if m else None

    def record_child_start(self, parent_session_id: str, member_id: str, *, child_session_id: str | None = None,
                           goal: str = "", node: str | None = None, model: str | None = None,
                           depth: int | None = None, board_item: str | None = None, run_title: str | None = None,
                           budget_usd: float | None = None, max_depth: int | None = None, background: bool = False,
                           resume_of: str | None = None, status: str = "running", run_id: str | None = None,
                           parent_id: str | None = None, tier: str | None = None) -> dict[str, Any]:
        """A delegate_task child started. ``parent_session_id`` is the calling agent's session (the root chat, or a
        child's own session at depth 2); the run is the parent's run (created for a root without one). Writes the
        member row, ``lineage(child_session -> run, member, root)``, gives the child its ``board_item`` and emits
        ``swarm.run``. Returns ``{run_id, member_id, root_session_id, parent_id, depth, run}``."""
        if not member_id:
            raise SwarmError("invalid", "member_id (the upstream subagent id) is required.")
        parent = self.member_for_session(parent_session_id)
        given = self.get_run(run_id) if run_id else None
        if given is not None:   # the caller knows the run and the parent member (lane A2's dispatcher)
            run = given
            root_session = given["root_session_id"]
            parent_id = parent_id or (parent["member_id"] if parent else "root")
            pm = self.get_member(run["id"], parent_id) if parent_id != "root" else None
            parent_depth = int(pm["depth"]) if pm else (0 if parent_id == "root" else 1)
        elif parent is None and parent_id and parent_id != "root":
            pm = self.find_member(parent_id)
            run = (self.get_run(pm["run_id"]) if pm else None) or self.ensure_run(parent_session_id, title=run_title)
            root_session = run["root_session_id"]
            parent_depth = int(pm["depth"]) if pm else 1
        elif parent is None:
            run = self.ensure_run(parent_session_id, title=run_title, budget_usd=budget_usd, max_depth=max_depth,
                                  auto_resume=True if background else None)
            parent_id, root_session = "root", parent_session_id
            parent_depth = 0
        else:
            run = self.get_run(parent["run_id"]) or self.ensure_run(parent["root_session_id"])
            parent_id, root_session = parent["member_id"], parent["root_session_id"]
            pm = self.get_member(run["id"], parent_id)
            parent_depth = int(pm["depth"]) if pm else 1
        rid = run["id"]
        now = _now()
        with self.tx() as c:
            c.execute(
                "INSERT INTO members (run_id, id, kind, parent_id, session_id, goal, node, status, model, depth, "
                "started_at, board_item, gw_boot, resume_of, background, updated_at, tier) VALUES "
                "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id, id) DO UPDATE SET status=excluded.status, "
                "session_id=COALESCE(excluded.session_id, members.session_id), gw_boot=excluded.gw_boot, "
                "node=COALESCE(excluded.node, members.node), updated_at=excluded.updated_at, finished_at=NULL",
                (rid, member_id, "child", parent_id, child_session_id, _s(goal, GOAL_MAX), _s(node, 200) or None,
                 status if status in MEMBER_STATUSES else "running", _s(model, 200) or None,
                 int(depth if depth is not None else parent_depth + 1), now, _s(board_item, 20) or None, BOOT,
                 _s(resume_of, 200) or None, int(bool(background)), now, _s(tier, 32) or None))
            if child_session_id:
                c.execute("INSERT OR REPLACE INTO lineage VALUES (?,?,?,?)", (child_session_id, rid, member_id, root_session))
            if background:   # background helpers outlive the turn: the run resumes by itself after a restart
                c.execute("UPDATE runs SET auto_resume=1 WHERE id=? AND COALESCE(auto_resume, 0)=0", (rid,))
            if board_item:
                c.execute("UPDATE board SET owner=?, status=CASE WHEN status IN ('todo','claimed','blocked') THEN 'doing' "
                          "ELSE status END, version=version+1, updated_at=? WHERE run_id=? AND id=? AND "
                          "(owner IS NULL OR owner IN ('root', ?) OR status IN ('todo','failed'))",
                          (member_id, now, rid, board_item, resume_of or member_id))
            c.execute("UPDATE runs SET updated_at=? WHERE id=?", (now, rid))
            self._derive_status(c, rid)
        member = self.get_member(rid, member_id)
        run = self.get_run(rid) or run
        self.emit_run(run, member=member, force=True)
        if board_item:
            self._emit_item(run, board_item)
        self.notify()
        return {"run_id": rid, "member_id": member_id, "root_session_id": root_session, "parent_id": parent_id,
                "depth": member["depth"] if member else None, "run": run}

    def member_progress(self, member_id: str, *, run_id: str | None = None, step: str | None = None,
                        tool_count: int | None = None, status: str | None = None) -> None:
        """Cheap live update (current step, tool count, waiting/running). A status move emits ``swarm.run`` at once; a
        new step emits it through the 1/s throttle (the run card's live step while helpers run after the turn)."""
        m = self.get_member(run_id, member_id) if run_id else self.find_member(member_id)
        if m is None:
            return
        sets, args = ["updated_at=?"], [_now()]
        if step is not None:
            sets.append("step=?"); args.append(_s(step, 300))
        if tool_count is not None:
            sets.append("tool_count=?"); args.append(int(tool_count))
        moved = status is not None and status != m["status"] and status in MEMBER_ACTIVE
        stepped = step is not None and _s(step, 300) != (m.get("step") or "")
        if moved:
            sets.append("status=?"); args.append(status)
            if status == "running":
                sets.append("waiting_on=NULL")   # working again: no longer waiting for anything
        with self.tx() as c:
            c.execute(f"UPDATE members SET {', '.join(sets)} WHERE run_id=? AND id=? AND status IN "
                      "('queued','running','waiting')", (*args, m["run_id"], member_id))
            if moved:
                self._derive_status(c, m["run_id"])
        if moved or stepped:
            run = self.get_run(m["run_id"])
            if run:
                self.emit_run(run, member=self.get_member(m["run_id"], member_id))

    def member_usage(self, member_id: str, *, run_id: str | None = None, cost_usd: float | None = None,
                     input_tokens: int | None = None, output_tokens: int | None = None) -> None:
        """Live totals of an external coding agent (its own subscription): shown on its row, never added to the run's
        Vixi spend (``add_spend``), so a long Claude Code run cannot trip the run budget or inflate Vixi's cost."""
        m = self.get_member(run_id, member_id) if run_id else self.find_member(member_id)
        if m is None:
            return
        sets, args = ["updated_at=?"], [_now()]
        for col, v in (("cost_usd", cost_usd), ("input_tokens", input_tokens), ("output_tokens", output_tokens)):
            if v is not None:
                sets.append(f"{col}=?"); args.append(v)
        with self.tx() as c:
            c.execute(f"UPDATE members SET {', '.join(sets)} WHERE run_id=? AND id=?", (*args, m["run_id"], member_id))
        run = self.get_run(m["run_id"])
        if run:
            self.emit_run(run, member=self.get_member(m["run_id"], member_id))

    @staticmethod
    def waiting_value(waiting_on: Any) -> dict[str, Any] | None:
        """``{kind, detail?, until?}`` (§14.3 ``waiting_on``) checked and bounded; None for None / empty."""
        if not waiting_on:
            return None
        if not isinstance(waiting_on, dict) or waiting_on.get("kind") not in WAIT_KINDS:
            raise SwarmError("invalid", f"waiting_on.kind must be one of {', '.join(WAIT_KINDS)}.")
        out: dict[str, Any] = {"kind": waiting_on["kind"]}
        detail = _s(waiting_on.get("detail"), 200)
        if detail:
            out["detail"] = detail
        until = waiting_on.get("until")
        if isinstance(until, (int, float)) and not isinstance(until, bool) and until > 0:
            out["until"] = round(float(until), 3)
        return out

    def set_waiting(self, run_id: str, member_id: str, waiting_on: dict[str, Any] | None, *,
                    status: str | None = None) -> bool:
        """What an active member waits for (§14.3; None = it works again). ``status`` (queued / running / waiting)
        moves it in the same write. Emits ``swarm.run`` with the member at once (forced, never throttled). Nothing is
        written when nothing changes. True when the row changed."""
        w = self.waiting_value(waiting_on)
        r = self.conn().execute("SELECT status, waiting_on FROM members WHERE run_id=? AND id=?",
                                (run_id, member_id)).fetchone()
        if r is None or r["status"] not in MEMBER_ACTIVE:
            return False
        moved = status in MEMBER_ACTIVE and status != r["status"]
        if not moved and _uj(r["waiting_on"]) == w:
            return False
        sets, args = ["waiting_on=?", "updated_at=?"], [_j(w), _now()]
        if moved:
            sets.append("status=?"); args.append(status)
        with self.tx() as c:
            n = c.execute(f"UPDATE members SET {', '.join(sets)} WHERE run_id=? AND id=? AND status IN "
                          "('queued','running','waiting')", (*args, run_id, member_id)).rowcount
            if n and moved:
                self._derive_status(c, run_id)
        if not n:
            return False
        run = self.get_run(run_id)
        if run:
            self.emit_run(run, member=self.get_member(run_id, member_id), force=True)
        return True

    def record_child_finish(self, member_id: str, *, run_id: str | None = None, status: str = "done",
                            summary: str | None = None, result: Any = None, cost_usd: float | None = None,
                            input_tokens: int | None = None, output_tokens: int | None = None,
                            tool_count: int | None = None, count_spend: bool = True) -> dict[str, Any]:
        """A child ended. ``status``: done|failed|stopped|interrupted (upstream ``completed`` -> done, ``error`` ->
        failed are accepted); a child whose stop was requested ends ``stopped``. ``result`` (the structured output)
        larger than 16 KB is offloaded. ``cost_usd`` is this child's total; its delta is added to the run's spend
        (``add_spend``). The child's board item follows: done -> done (output = summary unless it set one), failed ->
        failed, interrupted/stopped -> back to todo. Returns ``{member, run, budget, result_ref}``."""
        m = self.get_member(run_id, member_id) if run_id else self.find_member(member_id)
        if m is None:
            raise SwarmError("not_found", f"No member {member_id}.", status=404)
        rid = m["run_id"]
        status = {"completed": "done", "complete": "done", "success": "done", "error": "failed", "timeout": "failed",
                  "cancelled": "stopped", "canceled": "stopped"}.get(status, status)
        if status not in ("done", "failed", "stopped", "interrupted"):
            status = "done"
        row = self.conn().execute("SELECT stop_requested, cost_usd FROM members WHERE run_id=? AND id=?",
                                  (rid, member_id)).fetchone()
        if row and row["stop_requested"] and status in ("interrupted", "failed"):
            status = "stopped"
        result_text, result_ref = None, None
        if result is not None:
            raw = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, default=str)
            inline, result_ref = self.offload(rid, f"member-{member_id}-result.json", raw)
            result_text = None if result_ref else (raw if not isinstance(result, str) else json.dumps(result))
        prev_cost = float(row["cost_usd"] or 0) if row else 0.0
        delta = max(0.0, float(cost_usd) - prev_cost) if cost_usd is not None else 0.0
        now = _now()
        with self.tx() as c:
            sets = ["status=?", "finished_at=?", "updated_at=?", "step=NULL", "waiting_on=NULL"]
            args: list[Any] = [status, now, now]
            if summary is not None:
                sets.append("summary=?"); args.append(_s(summary, 4000))
            if result is not None:
                sets += ["result=?", "result_ref=?"]; args += [result_text, result_ref]
            for col, v in (("cost_usd", cost_usd), ("input_tokens", input_tokens), ("output_tokens", output_tokens),
                           ("tool_count", tool_count)):
                if v is not None:
                    sets.append(f"{col}=?"); args.append(v)
            c.execute(f"UPDATE members SET {', '.join(sets)} WHERE run_id=? AND id=?", (*args, rid, member_id))
            item = c.execute("SELECT id, status, output FROM board WHERE run_id=? AND owner=? AND status IN "
                             "('claimed','doing','blocked')", (rid, member_id)).fetchall()
            for it in item:
                if status == "done":
                    out = it["output"] if it["output"] is not None else _j(_s(summary, PREVIEW_MAX) or None)
                    c.execute("UPDATE board SET status='done', output=?, version=version+1, updated_at=? "
                              "WHERE run_id=? AND id=?", (out, now, rid, it["id"]))
                elif status == "failed":
                    c.execute("UPDATE board SET status='failed', version=version+1, updated_at=? WHERE run_id=? AND id=?",
                              (now, rid, it["id"]))
                else:
                    c.execute("UPDATE board SET status='todo', version=version+1, updated_at=? WHERE run_id=? AND id=?",
                              (now, rid, it["id"]))
            self._derive_status(c, rid)
            c.execute("INSERT INTO kv VALUES ('child_finished', ?, ?) ON CONFLICT(key) DO UPDATE SET "
                      "value=CAST(COALESCE(kv.value, '0') AS INTEGER)+1, updated_at=excluded.updated_at", ("1", now))
        budget = self.add_spend(rid, delta) if delta and count_spend else self.budget_state(rid)
        run = self.get_run(rid)
        member = self.get_member(rid, member_id)
        if run:
            self.emit_run(run, member=member, force=True)
            for it in item:
                self._emit_item(run, it["id"])
        self.notify()
        return {"member": member, "run": run, "budget": budget, "result_ref": result_ref}

    def spawn_allowed(self, run_id: str) -> tuple[bool, str | None]:
        """False (with a plain reason) when the run was stopped or its budget is used up."""
        run = self.get_run(run_id)
        if run is None:
            return True, None
        if run["status"] in ("stopped", "failed"):
            return False, "This run was stopped."
        b = self.budget_state(run_id)
        if b.get("over"):
            return False, f"This run used its budget ({b['spent_usd']:.2f} of {b['budget_usd']:.2f} USD)."
        return True, None

    # ------------------------------------------------------------------ budget
    def budget_state(self, run_id: str) -> dict[str, Any]:
        r = self.conn().execute("SELECT budget_usd, spent_usd, warned_80, hit_100 FROM runs WHERE id=?",
                                (run_id,)).fetchone()
        if r is None:
            return {"run_id": run_id, "budget_usd": None, "spent_usd": 0.0, "fraction": None, "crossed_80": False,
                    "crossed_100": False, "over": False}
        budget, spent = r["budget_usd"], float(r["spent_usd"] or 0)
        frac = (spent / budget) if budget else None
        return {"run_id": run_id, "budget_usd": budget, "spent_usd": round(spent, 6), "fraction": frac,
                "crossed_80": False, "crossed_100": False, "over": bool(budget is not None and spent >= budget)}

    def add_spend(self, run_id: str, usd: float, *, announce: bool = True) -> dict[str, Any]:
        """Add ``usd`` to the run's spend. Returns ``budget_state`` with ``crossed_80`` / ``crossed_100`` True only for
        the ONE call that crossed that line (flags persist in the row, so it holds across processes). On 80 %: a
        ``swarm.notice`` and a system message to root. On 100 %: the same plus ``over``; pausing spawns and wrapping up
        the running children is the delegate_task side's job (lane A2, ``spawn_allowed`` answers False from now on)."""
        usd = max(0.0, float(usd or 0))
        with self.tx() as c:
            c.execute("UPDATE runs SET spent_usd=spent_usd+?, updated_at=? WHERE id=?", (usd, _now(), run_id))
            r = c.execute("SELECT budget_usd, spent_usd, warned_80, hit_100, root_session_id FROM runs WHERE id=?",
                          (run_id,)).fetchone()
            if r is None:
                return self.budget_state(run_id)
            budget, spent = r["budget_usd"], float(r["spent_usd"] or 0)
            c80 = bool(budget and not r["warned_80"] and spent >= 0.8 * budget)
            c100 = bool(budget and not r["hit_100"] and spent >= budget)
            if c80 or c100:
                c.execute("UPDATE runs SET warned_80=CASE WHEN ? THEN 1 ELSE warned_80 END, "
                          "hit_100=CASE WHEN ? THEN 1 ELSE hit_100 END WHERE id=?", (c80 or c100, c100, run_id))
        st = self.budget_state(run_id)
        st["crossed_80"], st["crossed_100"] = c80, c100
        if (c80 or c100) and announce:
            text = (f"This run has used its budget ({spent:.2f} of {budget:.2f} USD); helpers are wrapping up."
                    if c100 else f"This run has used 80% of its budget ({spent:.2f} of {budget:.2f} USD).")
            self.emit(r["root_session_id"], "swarm.notice", {"run_id": run_id, "level": "warn", "text": text})
            try:
                self.send(run_id, "system", "root", text, kind="system")
            except SwarmError:
                pass
        run = self.get_run(run_id)
        if run and usd:
            self.emit_run(run)
        return st

    # ------------------------------------------------------------------ board
    @staticmethod
    def _board_where(run_id: str, status: str | None, owner: str | None, after: str | None) -> tuple[str, list[Any]]:
        sql, args = " WHERE run_id=?", [run_id]
        if status:
            sql += " AND status=?"; args.append(status)
        if owner:
            sql += " AND owner=?"; args.append(owner)
        if after not in (None, ""):   # an item id cursor ("b40"): the items after it in id order
            sql += " AND CAST(SUBSTR(id, 2) AS INTEGER) > ?"; args.append(item_num(after))
        return sql, args

    def board(self, run_id: str, *, status: str | None = None, owner: str | None = None, after: str | None = None,
              limit: int | None = None) -> list[dict[str, Any]]:
        """Items in id order; ``after`` (an item id) and ``limit`` page it without loading the whole board."""
        where, args = self._board_where(run_id, status, owner, after)
        sql = "SELECT * FROM board" + where + " ORDER BY CAST(SUBSTR(id, 2) AS INTEGER)"
        if limit is not None:
            sql += " LIMIT ?"; args.append(max(0, int(limit)))
        return [self.item_dict(r) for r in self.conn().execute(sql, args).fetchall()]

    def board_count(self, run_id: str, *, status: str | None = None, owner: str | None = None,
                    after: str | None = None) -> int:
        where, args = self._board_where(run_id, status, owner, after)
        return int(self.conn().execute("SELECT COUNT(*) FROM board" + where, args).fetchone()[0])

    def get_item(self, run_id: str, item_id: str) -> dict[str, Any] | None:
        r = self.conn().execute("SELECT * FROM board WHERE run_id=? AND id=?", (run_id, item_id)).fetchone()
        return self.item_dict(r) if r else None

    def _emit_item(self, run: dict[str, Any], item_id: str) -> None:
        it = self.get_item(run["id"], item_id)
        if it is not None:
            if isinstance(it.get("detail"), str):
                it["detail"] = swarm_events.clip(it["detail"])
            if it.get("output") is not None and len(_j(it["output"]) or "") > swarm_events.BODY_MAX:
                it["output"] = swarm_events.clip(_j(it["output"]))  # the full output: GET runs/<id>
            self.emit(run["root_session_id"], "swarm.board", {"run_id": run["id"], "item": it})

    def _output(self, run_id: str, item_id: str, output: Any) -> tuple[str | None, str | None]:
        if output is None:
            return None, None
        raw = output if isinstance(output, str) else json.dumps(output, ensure_ascii=False, default=str)
        if len(raw) > OUTPUT_MAX:
            raise SwarmError("too_large", "Output is over 1 MB.", "Write it to a file and put the path in output.")
        inline, ref = self.offload(run_id, f"{item_id}-output.txt", raw)
        if ref:
            return _j(inline), ref
        return _j(output), None

    def add_items(self, run_id: str, items: Iterable[dict[str, Any]], *, created_by: str) -> list[dict[str, Any]]:
        items = [i for i in items if isinstance(i, dict)]
        if not items:
            return []
        if len(items) > 100:
            raise SwarmError("too_many", "At most 100 items per call.")
        now = _now()
        ids: list[str] = []
        with self.tx() as c:
            run = c.execute("SELECT board_seq FROM runs WHERE id=?", (run_id,)).fetchone()
            if run is None:
                raise SwarmError("not_found", "No such run.", status=404)
            have = c.execute("SELECT COUNT(*) FROM board WHERE run_id=?", (run_id,)).fetchone()[0]
            if have + len(items) > MAX_BOARD_ITEMS:
                raise SwarmError("board_full", f"The board holds at most {MAX_BOARD_ITEMS} items.",
                                 "Mark finished items done and group small steps into one item.")
            seq = int(run["board_seq"] or 0)
            known = {r[0] for r in c.execute("SELECT id FROM board WHERE run_id=?", (run_id,)).fetchall()}
            for it in items:
                title = _s(it.get("title"), TITLE_MAX)
                if not title:
                    raise SwarmError("invalid", "Every item needs a title.")
                seq += 1
                iid = f"b{seq}"
                deps = it.get("deps") or []
                if not isinstance(deps, list) or len(deps) > MAX_DEPS:
                    raise SwarmError("invalid", "deps must be a list of item ids (at most 50).")
                deps = [str(d) for d in deps]
                unknown = [d for d in deps if d not in known and d not in ids]
                if unknown:
                    raise SwarmError("invalid", f"Unknown deps: {', '.join(unknown[:5])}.",
                                     "Use ids from board_read, or items added earlier in the same call.")
                detail = _s(it.get("detail"), 64 * 1024) or None
                if detail:
                    detail, ref = self.offload(run_id, f"{iid}-detail.txt", detail)
                    if ref:
                        detail = f"{detail}\n[full text: {ref}]"
                owner = _s(it.get("owner"), 200) or None
                c.execute("INSERT INTO board (run_id, id, title, detail, status, owner, deps, created_by, created_at, "
                          "updated_at, version, notes) VALUES (?,?,?,?,?,?,?,?,?,?,1,'[]')",
                          (run_id, iid, title, detail, "todo", owner, _j(deps), created_by, now, now))
                ids.append(iid)
            c.execute("UPDATE runs SET board_seq=?, updated_at=? WHERE id=?", (seq, now, run_id))
        run_d = self.get_run(run_id)
        for iid in ids:
            if run_d:
                self._emit_item(run_d, iid)
        self.notify()
        return [self.get_item(run_id, i) for i in ids]  # type: ignore[misc]

    def update_item(self, run_id: str, item_id: str, *, caller: str, status: str | None = None, output: Any = None,
                    note: str | None = None, version: int | None = None, title: str | None = None,
                    owner: str | None = None, force: bool = False) -> dict[str, Any]:
        """Compare-and-set. With ``version`` the write lands only if the item is still at that version (else
        ``conflict`` with the current item). Only the owner or root may change an item someone owns (``force``:
        root/HTTP)."""
        if status is not None and status not in BOARD_STATUSES:
            raise SwarmError("invalid", f"status must be one of {', '.join(BOARD_STATUSES)}.")
        out_json, out_ref = self._output(run_id, item_id, output)
        now = _now()
        with self.tx() as c:
            r = c.execute("SELECT * FROM board WHERE run_id=? AND id=?", (run_id, item_id)).fetchone()
            if r is None:
                raise SwarmError("not_found", f"No board item {item_id}.", "board_read lists the ids.", status=404)
            if version is not None and int(version) != int(r["version"]):
                raise SwarmError("conflict", f"{item_id} changed since version {version} (now {r['version']}).",
                                 "Read it again and re-apply your change.", status=409, item=self.item_dict(r))
            if r["owner"] and r["owner"] != caller and caller != "root" and not force:
                raise SwarmError("not_owner", f"{item_id} belongs to {r['owner']}.",
                                 "Ask its owner with send_to, or have root hand it off.", status=403)
            sets, args = ["version=version+1", "updated_at=?"], [now]
            if status is not None:
                sets.append("status=?"); args.append(status)
                if status in ("claimed", "doing", "done") and not r["owner"]:
                    sets.append("owner=?"); args.append(caller)
            if output is not None:
                sets += ["output=?", "output_ref=?"]; args += [out_json, out_ref]
            if title:
                sets.append("title=?"); args.append(_s(title, TITLE_MAX))
            if owner is not None:
                sets.append("owner=?"); args.append(owner or None)
            if note:
                notes = (_uj(r["notes"], []) or []) + [{"by": caller, "at": now, "text": _s(note, 1000)}]
                sets.append("notes=?"); args.append(_j(notes[-MAX_NOTES:]))
            n = c.execute(f"UPDATE board SET {', '.join(sets)} WHERE run_id=? AND id=? AND version=?",
                          (*args, run_id, item_id, r["version"])).rowcount
            if n != 1:  # cannot happen inside BEGIN IMMEDIATE; kept so a future refactor fails loudly
                raise SwarmError("conflict", f"{item_id} changed meanwhile.", status=409)
            c.execute("UPDATE runs SET updated_at=? WHERE id=?", (now, run_id))
        run = self.get_run(run_id)
        if run:
            self._emit_item(run, item_id)
        self.notify()
        return self.get_item(run_id, item_id)  # type: ignore[return-value]

    def claim(self, run_id: str, item_id: str, *, caller: str) -> dict[str, Any]:
        """Atomically take a ``todo`` item that nobody else owns and whose deps are all ``done``."""
        now = _now()
        with self.tx() as c:
            r = c.execute("SELECT * FROM board WHERE run_id=? AND id=?", (run_id, item_id)).fetchone()
            if r is None:
                raise SwarmError("not_found", f"No board item {item_id}.", "board_read lists the ids.", status=404)
            if r["owner"] == caller and r["status"] in ("claimed", "doing"):
                return self.item_dict(r)  # already yours: idempotent
            if r["owner"] and r["owner"] != caller and r["status"] != "todo":
                raise SwarmError("taken", f"{item_id} is already taken by {r['owner']}.",
                                 "Pick another item from board_read.", status=409, item=self.item_dict(r))
            if r["owner"] and r["owner"] != caller:
                raise SwarmError("taken", f"{item_id} is reserved for {r['owner']}.",
                                 "Pick another item from board_read.", status=409, item=self.item_dict(r))
            if r["status"] != "todo":
                raise SwarmError("not_todo", f"{item_id} is {r['status']}, not todo.", status=409,
                                 item=self.item_dict(r))
            deps = _uj(r["deps"], []) or []
            pending = []
            if deps:
                marks = ",".join("?" * len(deps))
                done = {x[0] for x in c.execute(f"SELECT id FROM board WHERE run_id=? AND id IN ({marks}) AND "
                                                "status='done'", (run_id, *deps)).fetchall()}
                pending = [d for d in deps if d not in done]
            if pending:
                raise SwarmError("deps_pending", f"{item_id} waits for {', '.join(pending)}.",
                                 "Work on something else, or wait_for_message(board=true) until they are done.",
                                 status=409, pending=pending)
            c.execute("UPDATE board SET status='claimed', owner=?, version=version+1, updated_at=? "
                      "WHERE run_id=? AND id=? AND version=?", (caller, now, run_id, item_id, r["version"]))
        run = self.get_run(run_id)
        if run:
            self._emit_item(run, item_id)
        self.notify()
        return self.get_item(run_id, item_id)  # type: ignore[return-value]

    def handoff(self, run_id: str, item_id: str, *, caller: str, to: str, note: str = "") -> dict[str, Any]:
        target = self.resolve_to(run_id, to, caller=caller)
        if target in ("*", "user") or target.startswith(("session:", "teammate:")):
            raise SwarmError("invalid", "Hand an item to a helper in this run or to root.")
        it = self.get_item(run_id, item_id)
        if it is None:
            raise SwarmError("not_found", f"No board item {item_id}.", status=404)
        status = "claimed" if it["status"] in ("claimed", "doing", "blocked") else it["status"]
        item = self.update_item(run_id, item_id, caller=caller, owner=target, status=status,
                                note=f"handed to {target}: {note}" if note else f"handed to {target}")
        self.send(run_id, caller, target, f"{item_id} \"{item['title']}\" is yours now." + (f" {note}" if note else ""),
                  kind="text", meta={"board_item": item_id, "handoff": True})
        return item

    def board_mark(self, run_id: str) -> tuple[int, int]:
        r = self.conn().execute("SELECT COUNT(*), COALESCE(SUM(version), 0) FROM board WHERE run_id=?",
                                (run_id,)).fetchone()
        return int(r[0]), int(r[1])

    # ------------------------------------------------------------------ mailboxes
    def resolve_to(self, run_id: str, to: str, *, caller: str | None = None) -> str:
        """Member id | root | user | * | session:<id> | teammate:<name> | a goal prefix matching exactly one member."""
        to = _s(to, 300)
        if not to:
            raise SwarmError("invalid", "Say who the message is for (a helper id, root, user or *).")
        if to in SPECIAL_TO or to.startswith(("session:", "teammate:")):
            return to
        c = self.conn()
        if c.execute("SELECT 1 FROM members WHERE run_id=? AND id=?", (run_id, to)).fetchone():
            return to
        low = to.lower()
        hits = [r[0] for r in c.execute("SELECT id FROM members WHERE run_id=? AND kind!='root' AND id!=? AND "
                                        "LOWER(COALESCE(goal,'')) LIKE ? ESCAPE '\\'",
                                        (run_id, caller or "", low.replace("\\", "\\\\").replace("%", "\\%")
                                         .replace("_", "\\_") + "%")).fetchall()]
        if len(hits) == 1:
            return hits[0]
        names = [f"{r[0]} ({swarm_events.clip(r[1] or '', 60)})" for r in
                 c.execute("SELECT id, goal FROM members WHERE run_id=? ORDER BY started_at", (run_id,)).fetchall()]
        raise SwarmError("ambiguous_to" if hits else "unknown_to",
                         (f"\"{to}\" matches {len(hits)} helpers." if hits else f"No helper \"{to}\" in this run."),
                         "Use a member id from board_read: " + "; ".join(names[:12]))

    def send(self, run_id: str, from_id: str, to: str, body: str, *, kind: str = "text", reply_to: int | None = None,
             meta: dict[str, Any] | None = None, resolve: bool = True) -> list[dict[str, Any]]:
        """Queue a message. ``*`` fans out to every member but the sender (one row each, so every reader marks its
        own copy read). Emits ``swarm.message`` on the root stream (body clipped to 2 KB)."""
        if kind not in MESSAGE_KINDS:
            raise SwarmError("invalid", f"kind must be one of {', '.join(MESSAGE_KINDS)}.")
        body = "" if body is None else str(body)
        if not body.strip():
            raise SwarmError("invalid", "The message is empty.")
        if len(body.encode("utf-8")) > MESSAGE_MAX:
            raise SwarmError("too_large", "Messages are limited to 256 KB.", "Write it to a file and send the path.")
        target = self.resolve_to(run_id, to, caller=from_id) if resolve else to
        run = self.get_run(run_id)
        if run is None:
            raise SwarmError("not_found", "No such run.", status=404)
        if target == "*":
            recips = [r[0] for r in self.conn().execute(
                "SELECT id FROM members WHERE run_id=? AND id!=? AND kind IN ('root','child')", (run_id, from_id)).fetchall()]
        else:
            recips = [target]
        now = _now()
        inline, ref = self.offload(run_id, f"msg-{secrets.token_hex(6)}.txt", body)
        out: list[int] = []
        with self.tx() as c:
            for t in recips:
                cur = c.execute("INSERT INTO messages (run_id, from_id, to_id, kind, body, ref, created_at, reply_to, meta) "
                                "VALUES (?,?,?,?,?,?,?,?,?)",
                                (run_id, from_id, t, kind, inline, ref, now, reply_to,
                                 _j({**(meta or {}), **({"broadcast": True} if target == "*" else {})})))
                out.append(int(cur.lastrowid))
            # bounded: drop the oldest READ messages past the cap (unread ones are never lost)
            n = c.execute("SELECT COUNT(*) FROM messages WHERE run_id=?", (run_id,)).fetchone()[0]
            if n > MAX_MESSAGES_PER_RUN:
                c.execute("DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE run_id=? AND read_at IS NOT "
                          "NULL ORDER BY id LIMIT ?)", (run_id, n - MAX_MESSAGES_PER_RUN))
        msgs = [self.get_message(i) for i in out]
        for m in msgs:
            if m:
                self.emit(run["root_session_id"], "swarm.message",
                          {"run_id": run_id, "message": {**m, "body": swarm_events.clip(m["body"])}})
        self.notify()
        return [m for m in msgs if m]

    def find_message(self, run_id: str, meta_key: str, value: Any) -> dict[str, Any] | None:
        """A message of this run whose ``meta[meta_key] == value`` (idempotent deliveries, e.g. a teammate's task_id)."""
        r = self.conn().execute("SELECT * FROM messages WHERE run_id=? AND json_extract(meta, ?)=? ORDER BY id LIMIT 1",
                                (run_id, f"$.{meta_key}", value)).fetchone()
        return self.message_dict(r) if r else None

    def get_message(self, message_id: int) -> dict[str, Any] | None:
        r = self.conn().execute("SELECT * FROM messages WHERE id=?", (int(message_id),)).fetchone()
        return self.message_dict(r) if r else None

    def unread(self, run_id: str, to: str, *, from_id: str | None = None, kind: str | None = None,
               reply_to: int | None = None, limit: int = 20, wake_first: bool = False) -> list[dict[str, Any]]:
        """Unread rows in id order; ``wake_first``: ``send_to(wake=true)`` rows, then other non-system rows, then
        system notices (``Finished …``), each in id order."""
        sql, args = "SELECT * FROM messages WHERE run_id=? AND to_id=? AND read_at IS NULL", [run_id, to]
        if from_id:
            sql += " AND from_id=?"; args.append(from_id)
        if kind:
            sql += " AND kind=?"; args.append(kind)
        if reply_to is not None:
            sql += " AND reply_to=?"; args.append(int(reply_to))
        order = (" ORDER BY CASE WHEN json_extract(meta, '$.wake') IN (1, 'true') THEN 0 WHEN kind!='system' THEN 1 "
                 "ELSE 2 END, id") if wake_first else " ORDER BY id"
        rows = self.conn().execute(sql + order + " LIMIT ?", (*args, limit)).fetchall()
        return [self.message_dict(r) for r in rows]

    def unread_count(self, run_id: str, to: str) -> int:
        return int(self.conn().execute("SELECT COUNT(*) FROM messages WHERE run_id=? AND to_id=? AND read_at IS NULL",
                                       (run_id, to)).fetchone()[0])

    def take(self, run_id: str, to: str, **filters: Any) -> list[dict[str, Any]]:
        """Read and mark read in one step; only rows this call marked are returned (two readers never share one)."""
        msgs = self.unread(run_id, to, **filters)
        if not msgs:
            return []
        now = _now()
        got: list[dict[str, Any]] = []
        with self.tx() as c:
            for m in msgs:
                if c.execute("UPDATE messages SET read_at=? WHERE id=? AND read_at IS NULL", (now, m["id"])).rowcount:
                    got.append({**m, "read_at": now})
        return got

    @staticmethod
    def _body_size(m: dict[str, Any]) -> int:
        return len(str(m.get("body") or "").encode("utf-8")) + 64

    def _take_rows(self, rows: list[dict[str, Any]], max_bytes: int | None = None) -> tuple[list[dict[str, Any]], int]:
        """Mark these rows read (each only if still unread: two readers never share one) and return the ones this call
        took, stopping before ``max_bytes`` of body text (the first row always fits: bodies over 16 KB are already a
        preview + ref). Returns ``(taken, left)``: ``left`` rows were not taken for the cap and stay unread."""
        pick, size = [], 0
        for m in rows:
            size += self._body_size(m)
            if pick and max_bytes is not None and size > max_bytes:
                break
            pick.append(m)
        if not pick:
            return [], 0
        now = _now()
        got: list[dict[str, Any]] = []
        with self.tx() as c:
            for m in pick:
                if c.execute("UPDATE messages SET read_at=? WHERE id=? AND read_at IS NULL", (now, m["id"])).rowcount:
                    got.append({**m, "read_at": now})
        return got, len(rows) - len(pick)

    def take_rows(self, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Mark exactly these rows read (each only if still unread) and return the ones this call took."""
        return self._take_rows(rows)[0]

    def take_capped(self, run_id: str, to: str, *, max_bytes: int = MAIL_INLINE_MAX,
                    **filters: Any) -> tuple[list[dict[str, Any]], int]:
        """``take`` with at most ``max_bytes`` of body text per call (§5.1 context risk): ``(taken, more)`` where
        ``more`` matching messages were left unread for the next call."""
        msgs = self.unread(run_id, to, **filters)
        got, left = self._take_rows(msgs, max_bytes)
        if left:
            left = self._unread_matching(run_id, to, **filters)
        return got, left

    def _unread_matching(self, run_id: str, to: str, *, from_id: str | None = None, kind: str | None = None,
                         reply_to: int | None = None) -> int:
        sql, args = "SELECT COUNT(*) FROM messages WHERE run_id=? AND to_id=? AND read_at IS NULL", [run_id, to]
        for col, v in (("from_id", from_id), ("kind", kind), ("reply_to", reply_to)):
            if v is not None:
                sql += f" AND {col}=?"; args.append(v)
        return int(self.conn().execute(sql, args).fetchone()[0])

    def record_steer(self, run_id: str, from_id: str, member_id: str, text: str, *, live: bool) -> dict[str, Any]:
        """The record of a steer to one member (§14.4), written AFTER the live attempt so it is delivered once:
        ``live`` (upstream / the remote host took it: the model sees it at its next step) = stored already read
        (``meta.live``), so wait_for_message / board_read never return its text again, yet a wait blocked right now
        wakes on it (the text follows its result). Not live = unread: the next wait or board_read returns the text,
        and a blocked wait returns it at once."""
        body = "" if text is None else str(text)
        if not body.strip():
            raise SwarmError("invalid", "The message is empty.")
        if len(body.encode("utf-8")) > MESSAGE_MAX:
            raise SwarmError("too_large", "Messages are limited to 256 KB.", "Write it to a file and send the path.")
        run = self.get_run(run_id)
        if run is None:
            raise SwarmError("not_found", "No such run.", status=404)
        now = _now()
        inline, ref = self.offload(run_id, f"msg-{secrets.token_hex(6)}.txt", body)
        with self.tx() as c:
            mid = int(c.execute("INSERT INTO messages (run_id, from_id, to_id, kind, body, ref, created_at, read_at, meta) "
                                "VALUES (?,?,?,?,?,?,?,?,?)", (run_id, from_id, member_id, "steer", inline, ref, now,
                                                               now if live else None, _j({"live": bool(live)}))).lastrowid)
        m = self.get_message(mid)
        assert m is not None
        self.emit(run["root_session_id"], "swarm.message",
                  {"run_id": run_id, "message": {**m, "body": swarm_events.clip(m["body"])}})
        self.notify()
        return m

    def _mark_reported(self, rows: list[dict[str, Any]]) -> None:
        """Live steers a wait just returned ``steered`` for: no later wait or ask_user ends on them again (§14.4: a
        proxied wait counts live steers of the last STEER_LOOKBACK_S, and its text reached the model only once)."""
        now = _now()
        with self.tx() as c:
            c.executemany("UPDATE messages SET meta=json_set(COALESCE(meta, '{}'), '$.reported', ?) WHERE id=? AND "
                          "json_extract(meta, '$.reported') IS NULL", [(now, int(m["id"])) for m in rows])

    def _last_message_id(self, run_id: str, before: float | None = None) -> int:
        if before is None:
            return int(self.conn().execute("SELECT COALESCE(MAX(id), 0) FROM messages WHERE run_id=?",
                                           (run_id,)).fetchone()[0])
        return int(self.conn().execute("SELECT COALESCE(MAX(id), 0) FROM messages WHERE run_id=? AND created_at<?",
                                       (run_id, before)).fetchone()[0])

    def _session_state(self, session_id: str) -> tuple[str | None, str]:
        """``(chat run id, state)`` of another chat from the events journal (patch p04 ``runs``; read-only)."""
        path = self.base / "vixi-events.sqlite"
        if not path.exists():
            return None, "idle"
        try:
            db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
            try:
                r = db.execute("SELECT run_id, state FROM runs WHERE session=?", (session_id,)).fetchone()
            finally:
                db.close()
        except sqlite3.Error:
            return None, "unknown"
        return (str(r[0]), str(r[1])) if r else (None, "idle")

    def _until_met(self, run_id: str, until: dict[str, Any]) -> dict[str, Any] | None:
        """The swarm.db conditions of ``until`` (member_done, board_item) that hold now, else None."""
        c = self.conn()
        ids = until.get("member_done") or []
        if ids:
            marks = ",".join("?" * len(ids))
            rows = c.execute(f"SELECT id, status, summary FROM members WHERE run_id=? AND id IN ({marks})",
                             (run_id, *ids)).fetchall()
            done = [{"id": r["id"], "status": r["status"], "summary": swarm_events.clip(r["summary"] or "", 300)}
                    for r in rows if r["status"] not in MEMBER_ACTIVE]
            if done:
                return {"member_done": done, "still_working": [r["id"] for r in rows if r["status"] in MEMBER_ACTIVE]}
        item = until.get("board_item")
        if item:
            r = c.execute("SELECT status FROM board WHERE run_id=? AND id=?", (run_id, item["id"])).fetchone()
            if r is None or r["status"] == item.get("status", "done") or r["status"] == "failed":
                return {"board_item": {"id": item["id"], "status": r["status"] if r else "gone"}}
        return None

    def wait(self, run_id: str, to: str, *, timeout_s: float = WAIT_DEFAULT_S, from_id: str | None = None,
             kind: str | None = None, reply_to: int | None = None, board: bool = False,
             should_abort: Callable[[], bool] | None = None, member_status: bool = True,
             until: dict[str, Any] | None = None, max_s: float = WAIT_MAX_S, waiting_on: dict[str, Any] | None = None,
             steer_pending: Callable[[], bool] | None = None, keepalive: Callable[[], None] | None = None,
             max_bytes: int | None = None, steer_since: float | None = None) -> dict[str, Any]:
        """Block until a matching unread message (taken and returned), a board change (``board=True``), an ``until``
        condition (``member_done`` ids, ``board_item`` {id, status}, ``session_done`` chat, ``at`` epoch s), the member
        is asked to stop, or ``timeout_s`` (≤ ``max_s``). A steer for a member always ends the wait at once, whatever
        the filters: an unread one is taken and returned; one that already landed live (``record_steer``, or a live
        steer this agent buffered: ``steer_pending``) returns ``steered`` without its text (it follows the result), to
        one wait only (the row is marked ``meta.reported``).
        With ``until`` and no from / kind / reply_to filter nor ``until.mail`` (the caller resolves its ``from`` into
        ``from_id``), ordinary mail does not end the wait.

        Event-driven: the waiter sleeps on ``cond`` and reads swarm.db only after a ``notify`` (or every WAIT_SAFETY_S);
        without a live file watcher in this process (``watched``) it polls every WAIT_POLL_S as before. In-memory checks
        (``should_abort``, ``steer_pending``) run every ABORT_CHECK_S without a query. ``keepalive`` runs every
        KEEPALIVE_S. The member shows ``waiting`` with ``waiting_on`` meanwhile. Returns ``{messages, board_changed,
        timed_out, stopped, steered, live_steer?, met?, more?}``."""
        timeout_s = max(0.0, min(float(timeout_s if timeout_s is not None else WAIT_DEFAULT_S), float(max_s)))
        start = time.monotonic()
        deadline = start + timeout_s
        cond_until = dict(until or {})
        at = cond_until.get("at")
        session = cond_until.get("session_done")
        member = to not in SPECIAL_TO
        mail = not cond_until or "mail" in cond_until or bool(from_id or kind or reply_to is not None)
        mark = self.board_mark(run_id) if board else None
        # Live steers recorded after this id end the wait. A caller that can see its agent's buffered steer
        # (steer_pending, in the gateway) takes the exact newest id; a remote helper's proxied wait whose host says
        # (steer_pending + steer_since: when the call reached the primary) counts those recorded since; one that
        # cannot (an older host) also counts a live steer from just before the call: held behind this tool otherwise.
        if not member:
            since = 0
        elif steer_pending is not None:
            since = self._last_message_id(run_id, steer_since)
        else:
            since = self._last_message_id(run_id, time.time() - STEER_LOOKBACK_S)
        session0 = self._session_state(str(session)) if session else None
        if session0 and session0[1] not in ("running", "waiting_for_approval", "unknown"):
            session0 = None
            met0: dict[str, Any] | None = {"session_done": {"session": session, "state": "not running"}}
        else:
            met0 = None
        flagged = False
        if member_status and member and met0 is None:
            w = dict(waiting_on or {"kind": "mail"})
            if not w.get("until"):
                w["until"] = time.time() + timeout_s
            self.set_waiting(run_id, to, w, status="waiting")
            flagged = True

        def out(**kw: Any) -> dict[str, Any]:
            return {"messages": [], "board_changed": False, "timed_out": False, "stopped": False, "steered": False, **kw}

        filters = []
        fargs: list[Any] = []
        for col, v in (("from_id", from_id), ("kind", kind), ("reply_to", reply_to)):
            if v is not None:
                filters.append(f"{col}=?"); fargs.append(v)
        mail_sql = "(" + (" AND ".join(filters) or "1") + ")" if mail else "0"
        if member:
            # a live steer one wait already reported (meta.reported) never ends another: it is delivered once
            where = (f"run_id=? AND to_id=? AND ((read_at IS NULL AND (kind='steer' OR {mail_sql})) OR "
                     "(kind='steer' AND id>? AND json_extract(meta, '$.live')=1 AND "
                     "json_extract(meta, '$.reported') IS NULL))")
            wargs = [run_id, to, *fargs, since]
        else:
            where, wargs = f"run_id=? AND to_id=? AND read_at IS NULL AND {mail_sql}", [run_id, to, *fargs]
        sql = f"SELECT * FROM messages WHERE {where} ORDER BY id LIMIT 21"
        # One read per wake while nothing matches: matching mail, the stop flags and the board mark in one statement.
        probe = (f"SELECT (SELECT COUNT(*) FROM messages WHERE {where}), (SELECT stop_requested FROM members WHERE "
                 "run_id=? AND id=?), (SELECT status FROM runs WHERE id=?)" +
                 (", (SELECT COUNT(*) || ':' || COALESCE(SUM(version), 0) FROM board WHERE run_id=?)" if board else ""))
        pargs = [*wargs, run_id, to, run_id] + ([run_id] if board else [])
        mark_s = f"{mark[0]}:{mark[1]}" if mark else None
        last_tick: int | None = None
        last_db = last_session = float("-inf")
        last_keep = start
        try:
            if met0 is not None:
                return out(met=met0)
            while True:
                now = time.monotonic()
                with self.cond:
                    tick = self._tick
                watched = self.watched()
                if not watched or tick != last_tick or now - last_db >= WAIT_SAFETY_S:
                    last_tick, last_db = tick, now
                    n, stop_flag, run_status, *bm = self.conn().execute(probe, pargs).fetchone()
                    rows = [self.message_dict(r) for r in self.conn().execute(sql, wargs).fetchall()] if n else []
                    steers = [m for m in rows if m["kind"] == "steer" and (m["read_at"] is None or m["id"] > since)]
                    if member and steers:
                        got, _ = self._take_rows([m for m in steers if m["read_at"] is None])
                        live = [m for m in steers if m["read_at"] is not None]
                        if live:
                            self._mark_reported(live)
                        return out(messages=got, steered=True, live_steer=bool(live) and not got)
                    if rows:
                        got, left = self._take_rows(rows, max_bytes)
                        if got:
                            if left or len(rows) > 20:
                                left = self._unread_matching(run_id, to, from_id=from_id, kind=kind, reply_to=reply_to)
                            return out(messages=got, more=left)
                    if board and bm and bm[0] != mark_s:
                        return out(board_changed=True)
                    if cond_until:
                        met = self._until_met(run_id, cond_until)
                        if met:
                            return out(met=met)
                    if stop_flag is not None and (stop_flag or (run_status == "stopped" and to != "root")):
                        return out(stopped=True)   # the same rule as stop_requested()
                if should_abort is not None and should_abort():
                    return out(stopped=True)
                if steer_pending is not None and steer_pending():
                    return out(steered=True, live_steer=True)
                if at is not None and time.time() >= float(at):
                    return out(met={"at": at})
                if session0 is not None and now - last_session >= SESSION_POLL_S:
                    last_session = now
                    rid, state = self._session_state(str(session))
                    if state not in ("running", "waiting_for_approval", "unknown") or \
                            (session0[0] and rid and rid != session0[0]):
                        return out(met={"session_done": {"session": session, "state": state}})
                left_s = deadline - time.monotonic()
                if left_s <= 0:
                    return out(timed_out=True)
                if keepalive is not None and now - last_keep >= KEEPALIVE_S:
                    last_keep = now
                    try:
                        keepalive()
                    except Exception as _exc:  # noqa: BLE001 - liveness only
                        log.debug("swarm_store: suppressed error: %s", _exc)
                pause = WAIT_SAFETY_S if watched else WAIT_POLL_S
                if should_abort is not None or steer_pending is not None:
                    pause = min(pause, ABORT_CHECK_S)
                if session0 is not None:
                    pause = min(pause, SESSION_POLL_S)
                if keepalive is not None:
                    pause = min(pause, KEEPALIVE_S)
                if at is not None:
                    pause = min(pause, max(0.0, float(at) - time.time()) + 0.01)
                with self.cond:
                    if self._tick == tick:
                        self.cond.wait(timeout=max(0.0, min(pause, left_s)))
        finally:
            if flagged:
                self.set_waiting(run_id, to, None, status="running")

    def stop_requested(self, run_id: str, member_id: str) -> bool:
        r = self.conn().execute("SELECT m.stop_requested, r.status AS run_status FROM members m LEFT JOIN runs r "
                                "ON r.id=m.run_id WHERE m.run_id=? AND m.id=?", (run_id, member_id)).fetchone()
        if r is None:
            return False
        return bool(r["stop_requested"]) or bool(r["run_status"] == "stopped" and member_id != "root")

    def request_stop(self, run_id: str, member_id: str | None = None) -> list[str]:
        """Flag members to stop; returns their ids. One member: it and every active member below it (the ``parent_id``
        chain, so a helper's own helpers stop with it). None: every active child. The gateway does the interrupt."""
        with self.tx() as c:
            if member_id:
                ids = [r[0] for r in c.execute("SELECT id FROM members WHERE run_id=? AND id=? AND kind!='root'",
                                               (run_id, member_id)).fetchall()]
                if ids:
                    ids += [r[0] for r in c.execute(
                        "WITH RECURSIVE sub(id, n) AS (SELECT id, 0 FROM members WHERE run_id=? AND parent_id=? "
                        "UNION SELECT m.id, sub.n + 1 FROM members m JOIN sub ON m.parent_id=sub.id "
                        "WHERE m.run_id=? AND sub.n < 8) SELECT DISTINCT s.id FROM sub s JOIN members m "
                        "ON m.run_id=? AND m.id=s.id WHERE m.status IN ('queued','running','waiting') AND m.id!=?",
                        (run_id, member_id, run_id, run_id, member_id)).fetchall()]
            else:
                ids = [r[0] for r in c.execute("SELECT id FROM members WHERE run_id=? AND kind='child' AND status IN "
                                               "('queued','running','waiting')", (run_id,)).fetchall()]
            for i in ids:
                c.execute("UPDATE members SET stop_requested=1, updated_at=? WHERE run_id=? AND id=?", (_now(), run_id, i))
        self.notify()
        return ids

    def open_questions(self, limit: int = 50) -> list[dict[str, Any]]:
        """``ask_user`` questions still waiting for the person in runs that are not over (the answer timer reads them),
        each with its run's ``root_session_id``."""
        rows = self.conn().execute(
            "SELECT m.*, r.root_session_id AS root_session_id FROM messages m JOIN runs r ON r.id = m.run_id "
            "WHERE m.kind='question' AND m.to_id='user' AND m.read_at IS NULL AND r.status NOT IN (?, ?, ?) "
            "ORDER BY m.id LIMIT ?", (*RUN_TERMINAL, limit)).fetchall()
        return [{**self.message_dict(r), "root_session_id": r["root_session_id"]} for r in rows]

    def answer(self, run_id: str, message_id: int, text: str, *, by: str = "user",
               meta: dict[str, Any] | None = None) -> dict[str, Any]:
        """Answer an ``ask_user`` question: the answer goes to the asker's mailbox (``reply_to`` = the question).
        ``meta``: e.g. ``{"via": "timer", "after_s": 20}`` when the answer timer picked the recommended option."""
        q = self.get_message(message_id)
        if q is None or q["run_id"] != run_id or q["kind"] != "question":
            raise SwarmError("not_found", "No such question in this run.", status=404)
        if q["read_at"] is not None:
            raise SwarmError("answered", "That question was already answered or timed out.", status=409)
        with self.tx() as c:
            if not c.execute("UPDATE messages SET read_at=? WHERE id=? AND read_at IS NULL", (_now(), message_id)).rowcount:
                raise SwarmError("answered", "That question was already answered or timed out.", status=409)
        return self.send(run_id, by, q["from"], text, kind="answer", reply_to=message_id, meta=meta, resolve=False)[0]

    # ------------------------------------------------------------------ session links (chat to chat)
    def add_link(self, from_session: str, to_session: str, kind: str, body: Any = None, run_id: str | None = None) -> int:
        if kind not in ("message", "watch"):
            raise SwarmError("invalid", "kind must be message or watch.")
        with self.tx() as c:
            if kind == "watch":
                c.execute("DELETE FROM session_links WHERE kind='watch' AND delivered_at IS NULL AND from_session=? "
                          "AND to_session=?", (from_session, to_session))
            cur = c.execute("INSERT INTO session_links (from_session, to_session, kind, body, created_at, run_id) "
                            "VALUES (?,?,?,?,?,?)", (from_session, to_session, kind, _j(body), _now(), run_id))
            return int(cur.lastrowid)

    def open_links(self, kind: str) -> list[dict[str, Any]]:
        rows = self.conn().execute("SELECT * FROM session_links WHERE kind=? AND delivered_at IS NULL ORDER BY id LIMIT 200",
                                   (kind,)).fetchall()
        return [{"id": r["id"], "from_session": r["from_session"], "to_session": r["to_session"], "kind": r["kind"],
                 "body": _uj(r["body"], {}), "created_at": r["created_at"], "run_id": r["run_id"]} for r in rows]

    def deliver_link(self, link_id: int) -> bool:
        with self.tx() as c:
            return bool(c.execute("UPDATE session_links SET delivered_at=? WHERE id=? AND delivered_at IS NULL",
                                  (_now(), link_id)).rowcount)

    def drop_watch(self, from_session: str | None, to_session: str) -> int:
        with self.tx() as c:
            if from_session:
                return c.execute("DELETE FROM session_links WHERE kind='watch' AND delivered_at IS NULL AND "
                                 "from_session=? AND to_session=?", (from_session, to_session)).rowcount
            return c.execute("DELETE FROM session_links WHERE kind='watch' AND delivered_at IS NULL AND to_session=?",
                             (to_session,)).rowcount

    # ------------------------------------------------------------------ gateway channel
    def control_request(self, kind: str, *, run_id: str | None = None, member_id: str | None = None,
                        body: Any = None) -> int:
        text, at = _j(body), _now()
        sig = control_sig(self.control_key, kind, run_id, member_id, text, at) if self.control_key else None
        with self.tx() as c:
            c.execute("DELETE FROM control WHERE done_at IS NOT NULL AND done_at < ?", (_now() - 3600,))
            cur = c.execute("INSERT INTO control (kind, run_id, member_id, body, created_at, sig) VALUES (?,?,?,?,?,?)",
                            (kind, run_id, member_id, text, at, sig))
            return int(cur.lastrowid)

    def control_take(self, limit: int = 20) -> list[dict[str, Any]]:
        """Claim open requests (each one taken by exactly one gateway thread). ``signed``: the row carries this
        store's signature (True / False), or None when this store has no key to check with."""
        rows = self.conn().execute("SELECT * FROM control WHERE taken_at IS NULL ORDER BY id LIMIT ?", (limit,)).fetchall()
        got = []
        if not rows:
            return got
        with self.tx() as c:
            for r in rows:
                if c.execute("UPDATE control SET taken_at=? WHERE id=? AND taken_at IS NULL", (_now(), r["id"])).rowcount:
                    signed = None
                    if self.control_key:
                        want = control_sig(self.control_key, r["kind"], r["run_id"], r["member_id"], r["body"],
                                           r["created_at"])
                        signed = isinstance(r["sig"], str) and hmac.compare_digest(r["sig"], want) and self._control_fresh(r)
                    got.append({"id": r["id"], "kind": r["kind"], "run_id": r["run_id"], "member_id": r["member_id"],
                                "body": _uj(r["body"], {}), "created_at": r["created_at"], "signed": signed})
        return got

    def _control_fresh(self, r: sqlite3.Row) -> bool:
        """Not a replay: created within the freshness window and its signature not taken before by this process."""
        now = _now()
        at = float(r["created_at"] or 0.0)
        if not now - CONTROL_FRESH_S <= at <= now + CONTROL_SKEW_S or r["sig"] in self._control_seen:
            log.warning("swarm: refused a replayed %s control request (id %s)", r["kind"], r["id"])
            return False
        self._control_seen = {k: v for k, v in self._control_seen.items() if v >= now - CONTROL_FRESH_S}
        self._control_seen[r["sig"]] = at
        return True

    def control_done(self, req_id: int, result: Any) -> None:
        with self.tx() as c:
            c.execute("UPDATE control SET done_at=?, result=? WHERE id=?", (_now(), _j(result), req_id))
        self.notify()

    def control_result(self, req_id: int, timeout_s: float = 3.0) -> Any:
        """Wait for the gateway's answer to a request; None on timeout (the request stays queued)."""
        deadline = time.monotonic() + timeout_s
        while True:
            r = self.conn().execute("SELECT done_at, result FROM control WHERE id=?", (req_id,)).fetchone()
            if r is not None and r["done_at"] is not None:
                return _uj(r["result"], {})
            left = deadline - time.monotonic()
            if left <= 0:
                return None
            self._pause(min(0.1, left))

    def control_reclaim(self, kind: str, older_than_s: float) -> list[dict[str, Any]]:
        """Requests of ``kind`` nobody took within ``older_than_s`` (gateway thread stuck or gone): removed and
        returned so the sidecar can do them another way (an ``emit`` goes straight to the journal)."""
        with self.tx() as c:
            rows = c.execute("SELECT * FROM control WHERE kind=? AND taken_at IS NULL AND created_at<?",
                             (kind, _now() - older_than_s)).fetchall()
            for r in rows:
                c.execute("DELETE FROM control WHERE id=?", (r["id"],))
        return [{"id": r["id"], "kind": r["kind"], "run_id": r["run_id"], "member_id": r["member_id"],
                 "body": _uj(r["body"], {})} for r in rows]

    def control_cancel(self, req_id: int) -> bool:
        with self.tx() as c:
            return bool(c.execute("DELETE FROM control WHERE id=? AND taken_at IS NULL", (req_id,)).rowcount)

    # ------------------------------------------------------------------ kv / heartbeat / reconcile
    def kv_get(self, key: str) -> tuple[Any, float | None]:
        r = self.conn().execute("SELECT value, updated_at FROM kv WHERE key=?", (key,)).fetchone()
        return (_uj(r[0], r[0]), r[1]) if r else (None, None)

    def kv_set(self, key: str, value: Any) -> None:
        with self.tx() as c:
            c.execute("INSERT OR REPLACE INTO kv VALUES (?,?,?)", (key, _j(value), _now()))

    def heartbeat(self, live: Iterable[str] | None = None) -> None:
        """The gateway is alive (BOOT) and these subagent ids run in it."""
        self.kv_set("gateway", {"boot": BOOT, "pid": os.getpid(), "live": sorted(live or [])[:500]})

    def gateway_alive(self, stale_s: float = HEARTBEAT_STALE_S) -> dict[str, Any] | None:
        v, at = self.kv_get("gateway")
        if not isinstance(v, dict) or at is None or _now() - at > stale_s:
            return None
        return v

    def reconcile_boot(self, current_boot: str) -> list[str]:
        """Members still active that a different gateway process started can never finish: ``interrupted``. Runs
        left with interrupted members and nothing active get ``interrupted`` and a notice. Returns the run ids."""
        now = _now()
        with self.tx() as c:
            # A durable coding run (coder_bg: kv coder_run:<id>, "durable": true) runs on the user's computer, not in the
            # gateway: it outlives the restart, and the new gateway follows it again (coder_bg.reattach_all).
            rows = c.execute("SELECT run_id, id FROM members WHERE kind='child' AND status IN "
                             "('queued','running','waiting') AND COALESCE(gw_boot,'')!=? AND NOT (id LIKE 'coder:%' AND "
                             "EXISTS (SELECT 1 FROM kv WHERE kv.key='coder_run:' || members.id AND "
                             "json_extract(kv.value, '$.durable') IN (1, 'true')))", (current_boot,)).fetchall()
            runs = sorted({r[0] for r in rows})
            for r in rows:
                c.execute("UPDATE members SET status=CASE WHEN stop_requested THEN 'stopped' ELSE 'interrupted' END, "
                          "finished_at=?, updated_at=?, waiting_on=NULL WHERE run_id=? AND id=?",
                          (now, now, r[0], r[1]))  # step kept for the resume
                c.execute("UPDATE board SET status='todo', version=version+1, updated_at=? WHERE run_id=? AND owner=? "
                          "AND status IN ('claimed','doing')", (now, r[0], r[1]))
            for rid in runs:
                self._derive_status(c, rid)
        out = []
        for rid in runs:
            run = self.get_run(rid)
            if run is None:
                continue
            out.append(rid)
            self.emit_run(run, force=True)
            if run["status"] == "interrupted":
                n = sum(1 for r in rows if r[0] == rid)
                self.emit(run["root_session_id"], "swarm.notice", {
                    "run_id": rid, "level": "warn",
                    "text": f"Vixi restarted: {n} helper{'s' if n != 1 else ''} stopped mid-task."
                            + (" Picking the work back up." if run["auto_resume"] else " Resume the run to continue.")})
        if runs:
            self.notify()
        return out

    def interrupted_runs(self, *, auto_only: bool = True) -> list[dict[str, Any]]:
        sql = "SELECT * FROM runs WHERE status='interrupted'" + (" AND auto_resume=1" if auto_only else "")
        return [self.run_dict(r) for r in self.conn().execute(sql + " ORDER BY updated_at").fetchall()]  # type: ignore[misc]

    def interrupted_members(self, run_id: str) -> list[dict[str, Any]]:
        rows = self.conn().execute(
            "SELECT * FROM members m WHERE run_id=? AND kind='child' AND status='interrupted' AND NOT EXISTS "
            "(SELECT 1 FROM members x WHERE x.run_id=m.run_id AND x.resume_of=m.id)", (run_id,)).fetchall()
        return [self.member_dict(r) for r in rows]

    def note_resume(self, run_id: str) -> int:
        with self.tx() as c:
            c.execute("UPDATE runs SET resume_attempts=resume_attempts+1, resumed_at=?, updated_at=? WHERE id=?",
                      (_now(), _now(), run_id))
            r = c.execute("SELECT resume_attempts FROM runs WHERE id=?", (run_id,)).fetchone()
        return int(r[0]) if r else 0

    def resume_attempts(self, run_id: str) -> int:
        r = self.conn().execute("SELECT resume_attempts FROM runs WHERE id=?", (run_id,)).fetchone()
        return int(r[0]) if r else 0

    def open_runs(self) -> list[dict[str, Any]]:
        return [self.run_dict(r) for r in self.conn().execute(  # type: ignore[misc]
            "SELECT * FROM runs WHERE status IN ('running','waiting') ORDER BY updated_at").fetchall()]

    def active_children(self, run_id: str) -> int:
        return int(self.conn().execute("SELECT COUNT(*) FROM members WHERE run_id=? AND kind!='root' AND status IN "
                                       "('queued','running','waiting')", (run_id,)).fetchone()[0])


# ---------------------------------------------------------------------- process default + A2-facing functions
_DEFAULT: Store | None = None
_DEFAULT_LOCK = threading.Lock()


def db_path() -> Path:
    return swarm_events.home() / "swarm.db"


def default() -> Store:
    global _DEFAULT
    with _DEFAULT_LOCK:
        p = db_path()
        if _DEFAULT is None or _DEFAULT.path != p:
            _DEFAULT = Store(p)
        return _DEFAULT


def set_default(store: Store | None) -> None:
    global _DEFAULT
    with _DEFAULT_LOCK:
        _DEFAULT = store


def member_for_session(session_id: str | None) -> dict[str, Any] | None:
    """``{run_id, member_id, root_session_id}`` when ``session_id`` is a delegate_task child's session, else None.
    Never raises and never creates swarm.db."""
    if not session_id:
        return None
    try:
        s = default()
        if not s.exists():
            return None
        return s.member_for_session(str(session_id))
    except Exception:  # noqa: BLE001 - fail-soft: a broken swarm.db must not break a chat turn
        return None


def lineage_root(session_id: str | None) -> str | None:
    """The ROOT chat id when ``session_id`` is a delegate_task child's session (any depth), else None. Stdlib only,
    never raises, never creates swarm.db: approvals / auto mode / other lanes call it on every tool call."""
    m = member_for_session(session_id)
    return m["root_session_id"] if m else None


def root_session_of(session_id: str | None) -> str | None:
    """The chat the person sees for ``session_id`` (itself when it is not a child)."""
    return lineage_root(session_id) or session_id


def record_child_start(parent_session_id: str, member_id: str, **kw: Any) -> dict[str, Any] | None:
    try:
        return default().record_child_start(parent_session_id, member_id, **kw)
    except Exception:  # noqa: BLE001
        log.warning("swarm: record_child_start failed", exc_info=True)
        return None


def record_child_finish(member_id: str, **kw: Any) -> dict[str, Any] | None:
    try:
        return default().record_child_finish(member_id, **kw)
    except Exception:  # noqa: BLE001
        log.warning("swarm: record_child_finish failed", exc_info=True)
        return None


def member_progress(member_id: str, **kw: Any) -> None:
    try:
        default().member_progress(member_id, **kw)
    except Exception as _exc:  # noqa: BLE001
        log.debug("swarm_store: suppressed error: %s", _exc)


def add_spend(run_id: str, usd: float) -> dict[str, Any] | None:
    try:
        return default().add_spend(run_id, usd)
    except Exception:  # noqa: BLE001
        log.warning("swarm: add_spend failed", exc_info=True)
        return None


def ensure_run(root_session_id: str, **kw: Any) -> dict[str, Any] | None:
    try:
        return default().ensure_run(root_session_id, **kw)
    except Exception:  # noqa: BLE001
        log.warning("swarm: ensure_run failed", exc_info=True)
        return None


def spawn_allowed(run_id: str) -> tuple[bool, str | None]:
    try:
        return default().spawn_allowed(run_id)
    except Exception:  # noqa: BLE001
        return True, None


def board_snapshot(run_id: str, limit: int = 40) -> list[dict[str, Any]]:
    """Compact board for A2's context pack: ``[{id, title, status, owner, deps}]``."""
    try:
        return [{k: it[k] for k in ("id", "title", "status", "owner", "deps")} for it in default().board(run_id, limit=limit)]
    except Exception:  # noqa: BLE001
        return []
