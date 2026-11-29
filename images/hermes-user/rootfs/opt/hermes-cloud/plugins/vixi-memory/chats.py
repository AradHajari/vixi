"""Word-for-word search of the user's past chats, for ``memory_tree search`` (read only).

Saved facts are a summary: a writer kept what looked lasting and dropped the rest, so a number, a name or a date said in
passing (or in an answer the assistant gave) is often not among them. The chat history (state.db, upstream's FTS5 index
over every message) still has it. This module finds those messages with the query's own words, any of them (OR), stemmed
the way the memory tree stems ("episodes" finds "episode"), ranked so a message that holds several rare query words
beats one that holds a common word. Upstream's ``session_search`` ANDs every word inside ONE message, which finds nothing
for a question whose words are spread over a few chats ("jewelry pieces acquired inherited"); this finds the messages
that hold each part, each with its day, so the model can combine them (a count, a total, an order in time).

``find(db_path, query, exclude_session, k, min_terms)`` -> ``[{"when", "who", "text", "chat"}]`` (best first, at most ``K`` and at most
``PER_CHAT`` from one chat). Never raises: any failure is an empty list (search then shows the saved facts only).
"""
from __future__ import annotations

import datetime as _dt
import logging
import math
import re
import sqlite3
from pathlib import Path
from typing import Any

try:
    from . import textsearch
except ImportError:  # loaded as a top-level module (tests)
    import textsearch  # type: ignore

logger = logging.getLogger("vixi_memory")

K = 8                      # results returned
PER_CHAT = 3               # at most this many from one chat (a long chat must not fill the list)
CANDIDATES = 300           # messages pulled from the FTS index before the rerank
SNIPPET_CHARS = 420
CONTEXT_CHARS = 140        # the message just before a hit (the question it answers, the speaker before)
PHRASE_BONUS = 0.6         # two query words next to each other in a message: worth this share of their weights again
HIDDEN_SOURCES = ("kanban", "subagent", "tool")   # not the user's chats (session_search hides the same)
USER_BOOST = 1.15          # what the user said about themselves slightly beats what an assistant answered
_SENT = re.compile(r"(?<=[.!?\n])\s+")
_MAX_TERMS = 12


def _terms(query: str) -> list[tuple[str, str]]:
    """[(stem, fts prefix)] for the query's content words, no duplicates, rarest-first is decided later."""
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for w in textsearch.words(query):
        if w in textsearch.STOP or (len(w) < 2 and not w.isdigit()):
            continue
        s = textsearch.stem(w)
        if s in seen or not s:
            continue
        seen.add(s)
        out.append((s, s))
        if len(out) >= _MAX_TERMS:
            break
    return out


def _match_expr(terms: list[tuple[str, str]]) -> str:
    parts = []
    for s, _ in terms:
        safe = s.replace('"', "")
        if not safe:
            continue
        parts.append(f'"{safe}"*' if len(safe) >= 3 else f'"{safe}"')
    return " OR ".join(parts)


def _day(ts: Any) -> str:
    try:
        return _dt.datetime.fromtimestamp(float(ts), _dt.timezone.utc).strftime("%Y-%m-%d")
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def history_size(db_path: Path | str, exclude_session: str = "") -> int:
    """How many user messages the user's other chats hold (what ``find`` can search); 0 on any failure."""
    p = Path(db_path)
    if not p.is_file():
        return 0
    try:
        con = sqlite3.connect(p.resolve().as_uri() + "?mode=ro", uri=True, timeout=2.0)
    except sqlite3.Error:
        return 0
    try:
        marks = ",".join("?" for _ in HIDDEN_SOURCES)
        row = con.execute("SELECT COUNT(*) FROM messages m JOIN sessions s ON s.id = m.session_id WHERE m.role = 'user' "
                          f"AND m.active = 1 AND COALESCE(s.source, '') NOT IN ({marks}) AND m.session_id != ?",
                          (*HIDDEN_SOURCES, exclude_session or "")).fetchone()
        return int(row[0] or 0)
    except sqlite3.Error:
        return 0
    finally:
        con.close()


def _snippet(text: str, stems: set[str]) -> str:
    """The sentences of ``text`` that hold the most query words, in order, up to SNIPPET_CHARS."""
    text = re.sub(r"\s+", " ", text or "").strip()
    if len(text) <= SNIPPET_CHARS:
        return text
    sents = [s for s in _SENT.split(text) if s]
    if len(sents) <= 1:
        sents = [text[i:i + 160] for i in range(0, len(text), 160)]
    scored = []
    for i, s in enumerate(sents):
        have = {textsearch.stem(w) for w in textsearch.words(s)}
        scored.append((len(have & stems), -i, i))
    best = sorted(scored, reverse=True)[0][2]
    lo = hi = best
    chosen = len(sents[best])
    while True:
        grew = False
        for j in (lo - 1, hi + 1):
            if 0 <= j < len(sents) and chosen + len(sents[j]) + 1 <= SNIPPET_CHARS:
                if j < lo:
                    lo = j
                else:
                    hi = j
                chosen += len(sents[j]) + 1
                grew = True
        if not grew:
            break
    out = " ".join(sents[lo:hi + 1])
    if len(out) > SNIPPET_CHARS:
        out = out[:SNIPPET_CHARS].rsplit(" ", 1)[0]
    return ("..." if lo > 0 else "") + out + ("..." if hi < len(sents) - 1 or len(out) < len(sents[best]) else "")


def find(db_path: Path | str, query: str, exclude_session: str = "", k: int = K, min_terms: int = 1) -> list[dict[str, Any]]:
    terms = _terms(query)
    if not terms:
        return []
    p = Path(db_path)
    if not p.is_file():
        return []
    try:
        con = sqlite3.connect(p.resolve().as_uri() + "?mode=ro", uri=True, timeout=2.0)
    except sqlite3.Error:
        return []
    try:
        marks = ",".join("?" for _ in HIDDEN_SOURCES)
        rows = con.execute(
            "SELECT m.id, m.session_id, m.role, m.content, m.timestamp FROM messages_fts f "
            "JOIN messages m ON m.id = f.rowid JOIN sessions s ON s.id = m.session_id "
            f"WHERE messages_fts MATCH ? AND m.role IN ('user','assistant') AND m.active = 1 "
            f"AND COALESCE(s.source, '') NOT IN ({marks}) AND m.session_id != ? "
            "ORDER BY bm25(messages_fts) LIMIT ?",
            (_match_expr(terms), *HIDDEN_SOURCES, exclude_session or "", CANDIDATES)).fetchall()
    except sqlite3.Error as exc:
        logger.info("vixi-memory chat search: %s", exc)
        return []
    finally:
        con.close()
    if not rows:
        return []
    stems = {s for s, _ in terms}
    docs = []
    df: dict[str, int] = {s: 0 for s in stems}
    for mid, sid, role, content, ts in rows:
        toks: dict[str, int] = {}
        seq: list[str] = []
        for w in textsearch.words(content or ""):
            if w in textsearch.STOP:
                continue
            s = textsearch.stem(w)
            seq.append(s)
            if s in stems:
                toks[s] = toks.get(s, 0) + 1
        if not toks:
            continue
        adj = {(a, b) for a, b in zip(seq, seq[1:])}
        for s in toks:
            df[s] += 1
        docs.append((mid, sid, role, content or "", ts, toks, adj))
    n = len(docs)
    if not n:
        return []
    idf = {s: math.log(1 + (n - c + 0.5) / (c + 0.5)) for s, c in df.items()}
    order_pairs = list(zip([t[0] for t in terms], [t[0] for t in terms][1:]))
    ranked = []
    matched = {d[0]: len(d[5]) for d in docs}
    for mid, sid, role, content, ts, toks, adj in docs:
        norm = 0.6 + 0.4 * (min(len(content), 4000) / 600.0) ** 0.5       # long messages hold words by chance
        score = sum(idf[s] * (tf * 2.2) / (tf + 1.2) for s, tf in toks.items()) / norm
        for a, b in order_pairs:
            if (a, b) in adj:
                score += PHRASE_BONUS * (idf[a] + idf[b])
        score *= (len(toks) / len(stems)) ** 0.5 + 0.5            # a message with more of the query's words first
        if role == "user":
            score *= USER_BOOST
        ranked.append((score, mid, sid, role, content, ts))
    ranked.sort(key=lambda r: (-r[0], r[1]))
    out: list[dict[str, Any]] = []
    per: dict[str, int] = {}
    for score, mid, sid, role, content, ts in ranked:
        if per.get(sid, 0) >= PER_CHAT or matched[mid] < min_terms:
            continue
        per[sid] = per.get(sid, 0) + 1
        out.append({"when": _day(ts), "who": role, "text": _snippet(content, stems), "chat": sid, "_id": mid})
        if len(out) >= k:
            break
    _add_context(p, out)
    return out


def _add_context(p: Path, out: list[dict[str, Any]]) -> None:
    """``before``: the message just ahead of each hit (what it answers), short; best effort."""
    try:
        con = sqlite3.connect(p.resolve().as_uri() + "?mode=ro", uri=True, timeout=2.0)
    except sqlite3.Error:
        out_ids(out)
        return
    try:
        for r in out:
            row = con.execute("SELECT role, content FROM messages WHERE session_id = ? AND id < ? AND active = 1 "
                              "AND role IN ('user','assistant') ORDER BY id DESC LIMIT 1", (r["chat"], r["_id"])).fetchone()
            if row and row[1]:
                r["before"] = f"{row[0]}: " + re.sub(r"\s+", " ", row[1]).strip()[:CONTEXT_CHARS]
    except sqlite3.Error:
        pass
    finally:
        con.close()
        out_ids(out)


def out_ids(out: list[dict[str, Any]]) -> None:
    for r in out:
        r.pop("_id", None)
