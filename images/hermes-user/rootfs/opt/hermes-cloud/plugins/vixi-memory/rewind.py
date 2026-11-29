"""Facts saved from messages the user later edited away come back out of memory (rewind/edit, eval baseline item 6).

An edit is ``/hermes-cloud/sessions/:id/rewind`` (gateway patch p12), upstream ``/undo`` or ``/retry``: ``SessionDB.
rewind_user_turn`` soft-deletes the picked user turn and every row after it (``messages.active=0``, ``compacted=0``)
and bumps ``sessions.rewind_count`` in the same transaction; the edited text then arrives as an ordinary turn. What the
chat model and the post-turn writer saved from the cut turns is still in the tree, and the edited message then reads as
a change of plan ("$9,500, which replaces the earlier $12,000"). The edited message is the truth, as if the old one was
never said: so the facts written in the cut turns are undone before the next turn reads memory.

A fact's own metadata keeps days, not times, so it cannot say which turn wrote it. Every content write a chat makes is
logged in ``<home>/.hermes-cloud/memory-writes.jsonl``, one line per write: ``{"s": session, "t": the turn's time,
"w": when written, "rc": the chat's rewind_count then, "k": "add" | "edit" | "sum", "n": node, "id": fact id ("~" for
a summary), "h": hash of the fact's text (or of the node summary a describe wrote), "r": 1 when it replaced an older
fact}``. Never the words: a forgotten fact leaves no readable trace
(same rule as the edits journal). The turn's time is its user message's timestamp (the post-turn writer reads it from
the turn's messages; it is the stored row's timestamp) or, for the chat model's own tool calls, the time the turn
started (``on_turn_start``, after the user row was stamped).

``reconcile`` (each turn start before the outline and the recall are built, after each post-turn writer run, on
upstream's ``on_session_switch(rewound=True)``): for a chat whose ``rewind_count`` is above the one its writes were
logged with, the cut spans are read from state.db. A span starts at a cut user row (inactive, not compacted, no live
copy with its timestamp: not a compaction's re-sequenced original; and the row after it is inactive too: a suffix was
cut, not one queued prompt retired) and ends at the first live row after it (the edited message). A write whose turn
time falls in a span is undone, newest first: a fact it added is removed (an older fact it replaced is put back from the
archive), an edit is reverted to the archived previous value, and that archive row goes too, so no "replaced by" history
of the edited-away value is left. A node summary a cut turn described is cleared (the writer describes it again from
the facts left). A fact changed since the write (its hash differs) is left alone: the later edit wins.
A forget said in a cut turn stays done (forgetting leaves nothing to restore).

``forget_after_rewind`` is the same for one chat, callable from outside the gateway (the sidecar, right after the
rewind) with the cut time as a fallback when state.db cannot be read. Stdlib only; fail-soft.
"""
from __future__ import annotations

import bisect
import json
import logging
import math
import os
import sqlite3
import tempfile
import time
from pathlib import Path
from typing import Any, Iterable, Optional

try:
    from . import archive as _archive, tiering
    from .store import MemoryTree, _h, _locked, _norm
except ImportError:  # loaded as a top-level module (tests)
    import archive as _archive  # type: ignore
    import tiering  # type: ignore
    from store import MemoryTree, _h, _locked, _norm  # type: ignore

logger = logging.getLogger("vixi_memory.rewind")

LEDGER_FILE = "memory-writes.jsonl"
LEDGER_DAYS = 60             # a write older than this is never undone (and its line is dropped)
LEDGER_KEEP = 4000           # lines kept, newest
LEDGER_TRIM_BYTES = 600_000  # an append rewrites the file only past this size
EPS = 1e-3                   # float slack on a span's start (the turn's time IS the row's timestamp)
_SQL_CHUNK = 500


# ------------------------------------------------------------------------------------------------ the ledger
def ledger_path(tree: MemoryTree) -> Path:
    return tree.root.parent / ".hermes-cloud" / LEDGER_FILE


def state_db(tree: MemoryTree) -> Path:
    return tree.root.parent / "state.db"


def _read(p: Path) -> list[dict[str, Any]]:
    try:
        raw = p.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in raw:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if isinstance(e, dict) and e.get("s") and e.get("id") and e.get("h"):
            out.append(e)
    return out


_LOGGED: dict[str, tuple[tuple[int, int], dict[str, int]]] = {}   # ledger path -> (stamp, {session: lowest rc logged})


def _logged(p: Path) -> dict[str, int]:
    """Each chat in the ledger with the lowest rewind_count its writes were logged at (cached while the file is
    unchanged: this runs at every turn start)."""
    try:
        st = p.stat()
    except OSError:
        return {}
    stamp = (st.st_mtime_ns, st.st_size)
    hit = _LOGGED.get(str(p))
    if hit and hit[0] == stamp:
        return hit[1]
    out: dict[str, int] = {}
    for e in _read(p):
        out[e["s"]] = min(out.get(e["s"], 1 << 30), int(e.get("rc") or 0))
    _LOGGED[str(p)] = (stamp, out)
    return out


def _write(p: Path, entries: list[dict[str, Any]]) -> None:
    cutoff = time.time() - LEDGER_DAYS * 86400
    keep = [e for e in entries if float(e.get("w") or 0) >= cutoff][-LEDGER_KEEP:]
    if not keep:
        p.unlink(missing_ok=True)
        return
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=p.parent, prefix=f".{p.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write("".join(json.dumps(e, separators=(",", ":")) + "\n" for e in keep))
        os.replace(tmp_name, p)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _find(tree: MemoryTree, node: str, fid: str, text: str = "") -> Optional[tuple[str, int, tuple[str, str, str]]]:
    """(node, index, row) of the fact with id ``fid`` (in ``node`` first, else anywhere: a fact can move), or of the
    fact with exactly ``text`` in ``node`` when no id is given."""
    today = tiering.today()

    def scan(n: str) -> Optional[tuple[str, int, tuple[str, str, str]]]:
        try:
            rows = tree._load(n)[1]
        except Exception:  # noqa: BLE001 - a bad path: not here
            return None
        for i, row in enumerate(rows):
            if (fid and tree._row_meta(n, row, today)[1].id == fid) or (not fid and row[1] == text):
                return n, i, row
        return None

    hit = scan(node) if node and tree.file(node).is_file() else None
    if hit is None and fid:
        tree._refresh()
        for n in dict.fromkeys(n for (n, _), m in zip(tree._facts, tree._meta) if m.id == fid):
            hit = scan(n)
            if hit:
                break
    return hit


def _key(text: str) -> str:
    return _h(_norm(text))


@_locked
def record(tree: MemoryTree, session: str, turn_time: Optional[float], rc: int, results: Iterable[dict[str, Any]],
           new_texts: Optional[list[str]] = None) -> int:
    """Log the content writes in ``results`` (``MemoryTree.remember`` / ``update`` results, or the writer's ``done``
    items) for ``session``. ``new_texts[i]``: the new_text an update was given (the result has it only when the store
    rewrote it). Duplicates, failures, forgets and deletes are not logged. Returns the lines written."""
    if not session:
        return 0
    now = time.time()
    lines = []
    for i, res in enumerate(results):
        if not isinstance(res, dict) or res.get("ok") is False or res.get("duplicate") or res.get("forgot"):
            continue
        node = str(res.get("path") or "")
        if not node:
            continue
        if "summary" in res and "id" not in res and "was" not in res:   # a node's one-line summary (describe)
            if str(res.get("summary") or "").strip():
                lines.append({"s": session, "t": float(turn_time or now), "w": now, "rc": int(rc or 0), "k": "sum",
                              "n": node, "id": "~", "h": _key(str(res["summary"]))})
            continue
        given = (new_texts[i] if new_texts and i < len(new_texts) else "") or str((res.get("update") or {}).get("new_text") or "")
        if "was" in res:                            # an update: the fact keeps its id, its old text is archived
            new = str(res.get("stored") or " ".join(given.split()))
            if not new or _norm(new) == _norm(str(res.get("was") or "")):
                continue                            # a delete, or no change: nothing to revert
            hit = _find(tree, node, "", new)
            kind, replaced = "edit", 1
        elif res.get("id"):                         # a remembered fact (maybe in place of an older one)
            hit = _find(tree, node, str(res["id"]))
            kind, replaced = "add", 1 if res.get("replaced") else 0
        else:
            continue
        if hit is None:
            continue
        n, _, row = hit
        fid = tree._row_meta(n, row, tiering.today())[1].id
        lines.append({"s": session, "t": float(turn_time or now), "w": now, "rc": int(rc or 0), "k": kind, "n": n,
                      "id": fid, "h": _key(row[1]), **({"r": 1} if replaced else {})})
    if not lines:
        return 0
    p = ledger_path(tree)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a", encoding="utf-8") as fh:
        fh.write("".join(json.dumps(e, separators=(",", ":")) + "\n" for e in lines))
    try:
        if p.stat().st_size > LEDGER_TRIM_BYTES:
            _write(p, _read(p))
    except OSError:
        pass
    return len(lines)


# ------------------------------------------------------------------------------------------------ state.db
def _connect(db: Path) -> Optional[sqlite3.Connection]:
    if not db.is_file():
        return None
    try:
        return sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.5)
    except sqlite3.Error:
        return None


def rewind_counts(tree: MemoryTree, sessions: Iterable[str]) -> Optional[dict[str, int]]:
    """``sessions.rewind_count`` per chat (a chat without a row counts 0); None when state.db cannot be read."""
    ids = [s for s in dict.fromkeys(sessions) if s]
    con = _connect(state_db(tree))
    if con is None:
        return None
    out: dict[str, int] = {}
    try:
        for j in range(0, len(ids), _SQL_CHUNK):
            part = ids[j:j + _SQL_CHUNK]
            for sid, rc in con.execute(f"SELECT id, rewind_count FROM sessions WHERE id IN ({','.join('?' * len(part))})",
                                       part):
                out[str(sid)] = int(rc or 0)
    except sqlite3.Error as exc:   # an older schema without rewind_count: no rewinds to see
        logger.debug("vixi-memory rewind: state.db unreadable: %s", exc)
        return None
    finally:
        con.close()
    return out


def rewind_count(tree: MemoryTree, session: str) -> Optional[int]:
    got = rewind_counts(tree, [session]) if session else None
    return None if got is None else got.get(session, 0)


def cut_spans(con: sqlite3.Connection, session: str) -> list[tuple[float, float]]:
    """[start, end) of each stretch of the chat that a rewind cut (see the module docstring)."""
    rows = con.execute("SELECT role, active, compacted, timestamp FROM messages WHERE session_id = ? ORDER BY id",
                       (session,)).fetchall()
    live = sorted(float(ts) for _, a, c, ts in rows if (a or c) and ts is not None)
    live_set = set(live)
    spans = []
    for i, (role, a, c, ts) in enumerate(rows):
        if role != "user" or a or c or ts is None or float(ts) in live_set:
            continue
        if i + 1 >= len(rows) or rows[i + 1][1] or rows[i + 1][2]:
            continue
        j = bisect.bisect_right(live, float(ts))
        spans.append((float(ts), live[j] if j < len(live) else math.inf))
    return spans


def spans_of(tree: MemoryTree, session: str) -> Optional[list[tuple[float, float]]]:
    con = _connect(state_db(tree))
    if con is None:
        return None
    try:
        return cut_spans(con, session)
    except sqlite3.Error as exc:
        logger.debug("vixi-memory rewind: messages unreadable: %s", exc)
        return None
    finally:
        con.close()


def in_spans(t: float, spans: list[tuple[float, float]]) -> bool:
    return any(s - EPS <= t < e for s, e in spans)


def turn_cut(tree: MemoryTree, session: str, turn_time: Optional[float]) -> bool:
    """The turn at ``turn_time`` of ``session`` was cut by a rewind (its writes must not be made)."""
    if not session or not turn_time:
        return False
    spans = spans_of(tree, session)
    return bool(spans) and in_spans(float(turn_time), spans)


def turn_time(messages: Optional[list[dict[str, Any]]]) -> Optional[float]:
    """The timestamp of the turn's own user message (the last user row that is not a steer): upstream stamps it when
    the turn is staged and stores the same value as the row's timestamp."""
    try:
        from .writer import _is_steer
    except ImportError:  # loaded as a top-level module (tests)
        from writer import _is_steer  # type: ignore
    for m in reversed(messages or []):
        if isinstance(m, dict) and m.get("role") == "user" and not _is_steer(m):
            ts = m.get("timestamp")
            return float(ts) if isinstance(ts, (int, float)) and not isinstance(ts, bool) and ts > 0 else None
    return None


# ------------------------------------------------------------------------------------------------ undo
def _take_prev(tree: MemoryTree, text: str, node: str = "") -> Optional[dict[str, Any]]:
    """Remove and return the newest archive row of the fact ``text`` replaced (``why=replaced``, ``by=text``)."""
    rows = tree.archive.rows()
    key = _archive._norm(text)
    for i in range(len(rows) - 1, -1, -1):
        r = rows[i]
        if r.get("why") == "replaced" and _archive._norm(r.get("by") or "") == key and (not node or r.get("n") == node):
            tree.archive._save(rows[:i] + rows[i + 1:])
            return r
    return None


def _scrub_archive(tree: MemoryTree, e: dict[str, Any]) -> int:
    """A cut fact no longer in the tree (expired, merged, replaced since): its archive copies go."""
    rows = tree.archive.rows()
    keep = [r for r in rows if not (_key(str(r.get("f") or "")) == e["h"] or _key(str(r.get("by") or "")) == e["h"])]
    if len(keep) != len(rows):
        tree.archive._save(keep)
    return len(rows) - len(keep)


def _put_back(tree: MemoryTree, prev: dict[str, Any]) -> str:
    node = str(prev.get("n") or "")
    if not node:
        return ""
    summary, facts = tree._load(node)
    if not any(f == prev["f"] for _, f, _ in facts):
        facts.append((str(prev.get("d") or tiering.today()), str(prev["f"]), str(prev.get("src") or "")))
        tree._put(node, tree.render(node, summary, facts))
    return node


def _clear_summary(tree: MemoryTree, node: str, h: str) -> str:
    """A node summary written in a cut turn goes (it is usually the very sentence that carried the edited-away values:
    "budget $12,000, venue Larkspur Hall"). Cleared, not restored: the ledger keeps no words, and the post-turn writer
    describes the node again from the facts that are left. A summary rewritten since (another hash) stays."""
    try:
        summary, facts = tree._load(node) if node and tree.file(node).is_file() else ("", [])
    except Exception:  # noqa: BLE001 - a bad path: nothing to clear
        return ""
    if not summary or _key(summary) != h:
        return ""
    tree._save_or_drop(node, "", facts)
    return node


@_locked
def undo(tree: MemoryTree, entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Undo logged writes, newest first. Returns what was removed (``path``, ``fact``) and put back (``restored``)."""
    out: list[dict[str, Any]] = []
    for e in sorted(entries, key=lambda x: float(x.get("w") or 0), reverse=True):
        if e.get("k") == "sum":
            if (gone := _clear_summary(tree, str(e.get("n") or ""), e["h"])):
                out.append({"session": e["s"], "path": gone, "summary": "cleared"})
            continue
        hit = _find(tree, str(e.get("n") or ""), str(e["id"]))
        if hit is None:
            _scrub_archive(tree, e)
            continue
        node, idx, row = hit
        if _key(row[1]) != e["h"]:
            continue                                   # changed since the cut turn: the later edit wins
        summary, facts = tree._load(node)
        if not (idx < len(facts) and facts[idx][1] == row[1]):
            continue
        prev = _take_prev(tree, row[1], node if e.get("k") == "edit" else "") if e.get("r") else None
        item: dict[str, Any] = {"session": e["s"], "path": node, "fact": row[1]}
        if e.get("k") == "edit" and prev is not None:  # back to the value before the cut turn, same place, same id
            facts[idx] = (str(prev.get("d") or row[0]), str(prev["f"]), str(prev.get("src") or row[2]))
            tree._save_or_drop(node, summary, facts)
            item["restored"] = prev["f"]
        else:
            del facts[idx]
            tree._save_or_drop(node, summary, facts)
            if prev is not None and _put_back(tree, prev):
                item["restored"] = prev["f"]
        tree.archive.scrub(text=row[1])               # no "replaced by <the edited-away value>" is left either
        try:
            tree._vecs.drop(row[1])
        except Exception:  # noqa: BLE001 - a stale vector only costs a lookup
            pass
        out.append(item)
    return out


@_locked
def _settle(tree: MemoryTree, rcs: dict[str, int], spans: dict[str, list[tuple[float, float]]]) -> list[dict[str, Any]]:
    """Under the lock: undo the logged writes of ``spans``' chats that fall in a span, keep the rest marked as checked
    at ``rcs``."""
    p = ledger_path(tree)
    entries = _read(p)
    dead = [e for e in entries if e["s"] in spans and in_spans(float(e.get("t") or 0), spans[e["s"]])]
    gone = {id(e) for e in dead}
    keep = []
    for e in entries:
        if id(e) in gone:
            continue
        if e["s"] in rcs and e["s"] in spans:
            e["rc"] = max(int(e.get("rc") or 0), rcs[e["s"]])
        keep.append(e)
    done = undo(tree, dead) if dead else []
    if dead or any(e["s"] in spans for e in keep):
        _write(p, keep)
    return done


def reconcile(tree: MemoryTree) -> list[dict[str, Any]]:
    """Undo what any chat saved in turns a rewind has cut since its writes were logged (cheap when nothing changed:
    the ledger is read and one state.db query is made). Never raises."""
    try:
        logged = _logged(ledger_path(tree))
        if not logged:
            return []
        rcs = rewind_counts(tree, logged)
        if not rcs:
            return []
        todo = [s for s, rc in logged.items() if rcs.get(s, 0) > rc]
        if not todo:
            return []
        spans: dict[str, list[tuple[float, float]]] = {}
        for s in todo:
            got = spans_of(tree, s)
            if got is not None:
                spans[s] = got
        if not spans:
            return []
        done = _settle(tree, rcs, spans)
        if done:
            logger.info("vixi-memory: undid %d write(s) from edited-away messages (%s)", len(done),
                        ", ".join(sorted({d["session"][:12] for d in done})))
        return done
    except Exception as exc:  # noqa: BLE001 - memory must never break a turn
        logger.warning("vixi-memory rewind reconcile failed: %s", exc)
        return []


def forget_after_rewind(home: os.PathLike | str, session_id: str, since: Optional[float] = None) -> dict[str, Any]:
    """Undo the memory writes of chat ``session_id`` made in the turns its last rewind cut (state.db's cut spans; when
    state.db cannot be read, every write of turns at or after ``since``, the cut message's timestamp). For the sidecar
    to call right after a rewind; the gateway also does this by itself at the chat's next turn. Never raises."""
    try:
        tree = MemoryTree(Path(home) / "memories")
        spans = spans_of(tree, session_id)
        if not spans and since:
            spans = [(float(since), math.inf)]
        if not spans:
            return {"ok": True, "undone": []}
        rc = rewind_count(tree, session_id) or 0
        return {"ok": True, "undone": _settle(tree, {session_id: rc}, {session_id: spans})}
    except Exception as exc:  # noqa: BLE001
        logger.warning("vixi-memory forget_after_rewind failed: %s", exc)
        return {"ok": False, "error": str(exc)[:200]}
