"""Study data: flashcards with FSRS state and review log, quizzes and their attempts. SQLite."""

from __future__ import annotations

import json
import secrets
import sqlite3
import threading
import time
from typing import Any, Callable, Iterator, Optional
from contextlib import contextmanager

from .fsrs import NEW, CardState, review

_SCHEMA = """
CREATE TABLE IF NOT EXISTS cards (
    id TEXT PRIMARY KEY, deck TEXT NOT NULL, front TEXT NOT NULL, back TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]', created_at REAL NOT NULL,
    state TEXT NOT NULL DEFAULT 'new', stability REAL NOT NULL DEFAULT 0, difficulty REAL NOT NULL DEFAULT 0,
    due REAL NOT NULL, last_review REAL, reps INTEGER NOT NULL DEFAULT 0, lapses INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS cards_unique ON cards(deck, front);
CREATE INDEX IF NOT EXISTS cards_due ON cards(due);
CREATE TABLE IF NOT EXISTS reviews (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, card_id TEXT NOT NULL, at REAL NOT NULL, rating INTEGER NOT NULL,
    state_before TEXT NOT NULL, due_after REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS quizzes (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at REAL NOT NULL, questions TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY, quiz_id TEXT NOT NULL, at REAL NOT NULL, score REAL NOT NULL, max REAL NOT NULL,
    result TEXT NOT NULL
);
"""

_CARD_COLS = ("id", "deck", "front", "back", "tags", "created_at", "state", "stability", "difficulty", "due",
              "last_review", "reps", "lapses")


class StudyStore:
    def __init__(self, connect: Callable[[], sqlite3.Connection], *, clock: Callable[[], float] = time.time):
        self._connect, self.clock = connect, clock
        self._conn: Optional[sqlite3.Connection] = None
        self._lock = threading.RLock()

    @contextmanager
    def _db(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            if self._conn is None:
                self._conn = self._connect()
                self._conn.executescript(_SCHEMA)
                self._conn.commit()
            try:
                yield self._conn
            except BaseException:
                self._conn.rollback()
                raise
            else:
                self._conn.commit()

    # ---- cards ----------------------------------------------------------------------------

    @staticmethod
    def _card(row: tuple) -> dict[str, Any]:
        card = dict(zip(_CARD_COLS, row))
        card["tags"] = json.loads(card["tags"])
        return card

    def add_cards(self, cards: list[dict[str, Any]], deck: str) -> tuple[list[str], int]:
        """Insert cards; a card whose front already exists in the deck is skipped. Returns (ids, skipped)."""
        ids, skipped, now = [], 0, self.clock()
        with self._db() as db:
            for card in cards:
                cid = "card_" + secrets.token_hex(6)
                cur = db.execute(
                    "INSERT OR IGNORE INTO cards (id, deck, front, back, tags, created_at, due) VALUES (?,?,?,?,?,?,?)",
                    (cid, card.get("deck") or deck, card["front"], card["back"], json.dumps(card.get("tags") or []),
                     now, now))
                if cur.rowcount:
                    ids.append(cid)
                else:
                    skipped += 1
        return ids, skipped

    def get_card(self, card_id: str) -> Optional[dict[str, Any]]:
        with self._db() as db:
            row = db.execute(f"SELECT {', '.join(_CARD_COLS)} FROM cards WHERE id = ?", (card_id,)).fetchone()
        return self._card(row) if row else None

    def cards(self, deck: Optional[str] = None, *, due_only: bool = False, limit: int = 50) -> list[dict[str, Any]]:
        sql = f"SELECT {', '.join(_CARD_COLS)} FROM cards WHERE 1=1"
        args: list[Any] = []
        if deck:
            sql += " AND deck = ?"
            args.append(deck)
        if due_only:
            sql += " AND due <= ?"
            args.append(self.clock())
        sql += " ORDER BY due, created_at LIMIT ?"
        args.append(max(1, min(limit, 500)))
        with self._db() as db:
            return [self._card(r) for r in db.execute(sql, args).fetchall()]

    def review(self, card_id: str, rating: int) -> dict[str, Any]:
        card = self.get_card(card_id)
        if card is None:
            raise KeyError(card_id)
        now = self.clock()
        before = CardState(card["state"], card["stability"], card["difficulty"], card["due"], card["last_review"],
                           card["reps"], card["lapses"])
        after = review(before, rating, now, card_id)
        with self._db() as db:
            db.execute("UPDATE cards SET state=?, stability=?, difficulty=?, due=?, last_review=?, reps=?, lapses=? "
                       "WHERE id=?", (after.state, after.stability, after.difficulty, after.due, after.last_review,
                                      after.reps, after.lapses, card_id))
            db.execute("INSERT INTO reviews (card_id, at, rating, state_before, due_after) VALUES (?,?,?,?,?)",
                       (card_id, now, rating, before.state, after.due))
        return {**card, "state": after.state, "due": after.due, "stability": round(after.stability, 2),
                "difficulty": round(after.difficulty, 2), "reps": after.reps, "lapses": after.lapses}

    def delete_card(self, card_id: str) -> bool:
        with self._db() as db:
            return db.execute("DELETE FROM cards WHERE id = ?", (card_id,)).rowcount > 0

    def stats(self) -> dict[str, Any]:
        now = self.clock()
        with self._db() as db:
            decks = db.execute(
                "SELECT deck, COUNT(*), SUM(due <= ?), SUM(state = ?), SUM(state = 'review') FROM cards GROUP BY deck "
                "ORDER BY deck", (now, NEW)).fetchall()
            reviewed = db.execute("SELECT COUNT(*), SUM(rating > 1) FROM reviews WHERE at >= ?",
                                  (now - 7 * 86400,)).fetchone()
        return {
            "decks": [{"deck": d, "cards": n, "due_now": int(due or 0), "new": int(new or 0),
                       "learned": int(learned or 0)} for d, n, due, new, learned in decks],
            "reviews_last_7_days": int(reviewed[0] or 0),
            "recall_last_7_days": (round((reviewed[1] or 0) / reviewed[0], 2) if reviewed[0] else None),
        }

    # ---- quizzes --------------------------------------------------------------------------

    def save_quiz(self, title: str, questions: list[dict[str, Any]]) -> str:
        qid = "quiz_" + secrets.token_hex(6)
        with self._db() as db:
            db.execute("INSERT INTO quizzes (id, title, created_at, questions) VALUES (?,?,?,?)",
                       (qid, title, self.clock(), json.dumps(questions)))
        return qid

    def quiz(self, quiz_id: str) -> Optional[dict[str, Any]]:
        with self._db() as db:
            row = db.execute("SELECT id, title, created_at, questions FROM quizzes WHERE id = ?", (quiz_id,)).fetchone()
        return {"id": row[0], "title": row[1], "created_at": row[2], "questions": json.loads(row[3])} if row else None

    def save_attempt(self, quiz_id: str, score: float, max_score: float, result: dict) -> str:
        aid = "att_" + secrets.token_hex(6)
        with self._db() as db:
            db.execute("INSERT INTO attempts (id, quiz_id, at, score, max, result) VALUES (?,?,?,?,?,?)",
                       (aid, quiz_id, self.clock(), score, max_score, json.dumps(result)))
        return aid

    def weak_topics(self, limit: int = 5) -> list[dict[str, Any]]:
        """Topics missed most in recent quiz attempts."""
        with self._db() as db:
            rows = db.execute("SELECT result FROM attempts ORDER BY at DESC LIMIT 20").fetchall()
        tally: dict[str, list[int]] = {}
        for (raw,) in rows:
            for q in json.loads(raw).get("questions", []):
                topic = q.get("topic")
                if topic and q.get("correct") is not None:
                    hit = tally.setdefault(topic, [0, 0])
                    hit[0] += 0 if q["correct"] else 1
                    hit[1] += 1
        ranked = sorted(((t, m, n) for t, (m, n) in tally.items() if m), key=lambda x: (-x[1] / x[2], -x[2]))
        return [{"topic": t, "missed": m, "asked": n} for t, m, n in ranked[:limit]]
