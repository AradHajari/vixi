"""Where a memory goes when it stops being current: nothing leaves the tree silently.

One JSON line per archived fact in ``<memories>/.archive.jsonl`` (inside the tree's own directory, so a reset, an undo
and a backup take it along with the facts). A row is written when

* ``expired``  - a short-term fact outlived its date or its window (tiering.expired),
* ``replaced`` - a newer value took its place (``by`` = the new text),
* ``merged``   - consolidation folded a duplicate into another wording (``by`` = the wording that stayed),
* ``project``  - the project it belonged to went quiet (store.PROJECT_IDLE_DAYS),
* ``review``   - the user approved removing or correcting it in a memory review (sweep.py; ``by`` = the correction).

Archived facts are never put into a prompt by themselves. ``memory_tree search`` shows them, marked as archived, when
the live memory has little to say; the app lists them and can restore one. Forgetting a fact or a node scrubs its rows
here too: "forget" means gone everywhere. Rows are dropped after KEEP_DAYS (REPLACED_DAYS for a replaced value) and
beyond MAX_ROWS, oldest first, except rows marked ``keep`` (what the user approved in a memory review): those stay
until the user restores or forgets them, so "you can restore it from the Archive" holds for good. Past MAX_ROWS the
oldest unmarked rows go first; the marked ones are bounded by KEEP_MAX_ROWS.

Stdlib only; the tree calls every method under its own write lock.
"""
from __future__ import annotations

import json
import os
import tempfile
from datetime import date
from pathlib import Path
from typing import Any, Iterable

try:
    from . import textsearch
except ImportError:  # loaded as a top-level module (tests)
    import textsearch  # type: ignore

FILE = ".archive.jsonl"
KEEP_DAYS = 365
REPLACED_DAYS = 90
MAX_ROWS = 3000
KEEP_MAX_ROWS = 5000      # rows a review archived (``keep``): one review proposes at most 40, every ~3 months
WHYS = ("expired", "replaced", "merged", "project", "review")


def _norm(text: str) -> str:
    return " ".join(textsearch.words(text or ""))


def _days_ago(day: str, today: str) -> int:
    try:
        return (date.fromisoformat(today[:10]) - date.fromisoformat((day or "")[:10])).days
    except ValueError:
        return 0


class Archive:
    def __init__(self, root: Path) -> None:
        self.path = Path(root) / FILE
        self._rows: list[dict[str, Any]] = []
        self._stamp: tuple = ()

    # ------------------------------------------------------------------ file
    def rows(self) -> list[dict[str, Any]]:
        try:
            st = self.path.stat()
            stamp = (st.st_mtime_ns, st.st_size)
        except OSError:
            self._rows, self._stamp = [], ()
            return self._rows
        if stamp != self._stamp:
            out = []
            try:
                for line in self.path.read_text(encoding="utf-8").splitlines():
                    try:
                        r = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(r, dict) and r.get("f"):
                        out.append(r)
            except OSError:
                out = []
            self._rows, self._stamp = out, stamp
        return self._rows

    def _save(self, rows: list[dict[str, Any]]) -> None:
        if not rows:
            self.path.unlink(missing_ok=True)
            self._rows, self._stamp = [], ()
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=self.path.parent, prefix=f".{self.path.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
            os.replace(tmp_name, self.path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        self._stamp = ()

    # ------------------------------------------------------------------ writes
    def add(self, items: Iterable[dict[str, Any]], today: str | None = None) -> int:
        """Archive facts: each item {id, n (node), f (text), d (the line's date), src (the stored source string), why,
        by?}. A row with the same id or the same node and text replaces the older one."""
        today = today or date.today().isoformat()
        new = []
        for it in items:
            if not it.get("f") or it.get("why") not in WHYS:
                continue
            new.append({"id": it.get("id") or "", "n": it.get("n") or "", "f": it["f"], "d": it.get("d") or today,
                        "src": it.get("src") or "", "why": it["why"], "at": today, **({"by": it["by"]} if it.get("by") else {}),
                        **({"keep": 1} if it.get("keep") else {})})
        if not new:
            return 0
        ids = {r["id"] for r in new if r["id"]}
        keys = {(r["n"], _norm(r["f"])) for r in new}
        rows = [r for r in self.rows() if not (r.get("id") in ids or (r.get("n"), _norm(r["f"])) in keys)] + new
        self._save(self._bounded(rows, today))
        return len(new)

    @staticmethod
    def _bounded(rows: list[dict[str, Any]], today: str) -> list[dict[str, Any]]:
        kept = [r for r in rows if r.get("keep")][-KEEP_MAX_ROWS:]
        mark = {id(r) for r in kept}
        rest = [r for r in rows if not r.get("keep")
                and _days_ago(r.get("at", ""), today) <= (REPLACED_DAYS if r.get("why") == "replaced" else KEEP_DAYS)]
        rest = rest[-max(0, MAX_ROWS - len(kept)):] if len(kept) < MAX_ROWS else []
        allowed = mark | {id(r) for r in rest}
        return [r for r in rows if id(r) in allowed]

    def purge(self, today: str | None = None) -> int:
        today = today or date.today().isoformat()
        rows = self.rows()
        keep = self._bounded(rows, today)
        if len(keep) != len(rows):
            self._save(keep)
        return len(rows) - len(keep)

    def take(self, key: str) -> dict[str, Any] | None:
        """Remove and return one row by id (or, for a row without one, by its exact text): a restore."""
        rows = self.rows()
        for i, r in enumerate(rows):
            if (r.get("id") and r["id"] == key) or (not r.get("id") and r["f"] == key):
                self._save(rows[:i] + rows[i + 1:])
                return r
        return None

    def scrub(self, text: str = "", node: str = "", same=None) -> int:
        """Forget: drop the rows that hold ``text`` (as the archived fact or as the value that replaced it; ``same``
        is the tree's "says the same thing" test, so a rewording goes too) or that sit under ``node``."""
        rows = self.rows()
        key = _norm(text) if text else ""

        def hit(r: dict[str, Any]) -> bool:
            if node and (r.get("n") == node or str(r.get("n", "")).startswith(node + "/")):
                return True
            if not key:
                return False
            for v in (r.get("f"), r.get("by")):
                if v and (_norm(v) == key or (same is not None and same(text, v))):
                    return True
            return False

        keep = [r for r in rows if not hit(r)]
        if len(keep) != len(rows):
            self._save(keep)
        return len(rows) - len(keep)

    # ------------------------------------------------------------------ reads
    def search(self, query: str, k: int = 5, sensitive_ok: bool = True) -> list[dict[str, Any]]:
        """Archived facts that share words with ``query``, best first (a fact that was replaced is past history: it is
        returned with what replaced it, never as current)."""
        q = set(textsearch.analyze(query or ""))
        if not q:
            return []
        scored = []
        for j, r in enumerate(self.rows()):
            if not sensitive_ok and " v=s" in (" " + str(r.get("src", ""))):
                continue
            terms = set(textsearch.analyze(r["f"] + " " + str(r.get("n", "")).replace("/", " ").replace("-", " ")))
            share = len(q & terms) / len(q)
            if share >= 0.34:
                scored.append((share, j, r))
        scored.sort(key=lambda x: (-x[0], -x[1]))
        return [r for _, _, r in scored[:k]]

    def has(self, text: str) -> bool:
        key = _norm(text)
        return any(_norm(r["f"]) == key or _norm(r.get("by") or "") == key for r in self.rows())
