"""The memory tree of the user on disk. Stdlib only; used by the vixi-memory provider (gateway process) and tests.

A node is a path of 1-4 lowercase segments (``about``, ``people/dana``, ``work/acme/clients``); its facts live in
``<root>/<path>.md`` and its children in ``<root>/<path>/``. Branches are made as needed and the agent reorganises
them freely (move, merge, describe). Seed branches (``SEEDS``) give auto-filing somewhere sensible to start.

Node file:
  # people/dana
  Summary: Dana, the user's sister (Toronto)
  - 2026-10-26 Birthday is 3 March (source: <session>)

Rules enforced here: node <= NODE_MAX_CHARS (an add that would overflow is refused and the model told to split it),
fact <= 400 chars, secret scan, procedures refused (they belong in a skill).

Writes from the model are canonical (``remember``): filler ("just so you know", "FYI") is stripped; a fact that says what
a known fact about the same subject already says refreshes it instead of adding a copy; a richer version of a fact
(all of its words and more) takes its place; a new value for a single-valued slot recognised by the sentence's form
("I live in X", "my dentist is X", "our standup is at X"; car, phone, job and diet only when said as a change)
replaces the old fact, and the result says so (``replaced`` + a note for the model to tell the user). A replaced,
expired or merged fact goes to the archive (archive.py: searchable, restorable, never injected); a FORGOTTEN fact
leaves no trace anywhere, the archive included. A fact that differs from a known one by a value ("... in September"
/ "... in January") is never taken for a duplicate: both are kept and the model is told, unless it was said as a
change. The user's own adds and imports (``exact``) are stored as typed and never replace anything.

Recall: ``outline()`` (session start, a few hundred chars: the top branches with their summaries plus the ``about``
facts) and ``recall(query)`` (each turn: the best matching FACTS, not whole files, <= 800 chars) over a fact-level
textsearch.Index rebuilt only when a file changed.
"""
from __future__ import annotations

from dataclasses import replace as _dc_replace
import functools
import logging
import os
import re
import shutil
import tempfile
import threading
import time
from datetime import date
from pathlib import Path
from typing import Any, NamedTuple

_LOG = logging.getLogger(__name__)

try:
    from . import archive, entities, neural, textsearch, tiering, vectors
except ImportError:  # loaded as a top-level module (tests)
    import archive  # type: ignore
    import entities  # type: ignore
    import neural  # type: ignore
    import tiering  # type: ignore
    import textsearch  # type: ignore
    import vectors  # type: ignore


try:
    from .store_slots import (
        DUP_CONTAIN, DUP_JACCARD, UPDATE_JACCARD, Slot, _CHANGE, _CONTRACTIONS, _FILLER, _FILLER_TAIL,
        _NAMING, _NEG, _NOT_NAMES, _PERSON, _PHONE, _RELATED, _RELATIONS, _ROLE,
        _ROLE_KEY, _ROLE_SLOTS, _SLOT_FORMS, _USER_FRAMES, _WHEN, _adds, _bare, _flip,
        _jaccard, _person_frame, _related_table, canonical, content_terms, current_only,
        dated, extends, paraphrase, replaces, same_slot, says_known, slot_of, subject_of,
        supersedes, variant,
    )
    from .store_io import (
        MAX_DEPTH, MemoryError, _ANSWER_STYLE, _INJECTION, _LOCAL, _PROCEDURE,
        _ROOT_LOCKS, _ROOT_LOCKS_GUARD, _SECRETS, _SEG, _locked, _match, _norm,
        _root_rlock, _same_fact, _slug, atomic_write_text, check_path,
        looks_like_procedure, scan_secret,
    )
    from .store_recall import (
        BLOCK_MAX_CHARS, CONCEPT_FACTS, CONSTRAINT, DENSE_BAND, DENSE_MIN,
        DENSE_RECALL_BELOW, DENSE_RECALL_MAX, DENSE_RECALL_MIN, EDITS_TTL,
        FACT_MAX_CHARS, FORGET_COVER, INTENTS, MemoryTreeRecallMixin, NODE_MAX_CHARS,
        OUTLINE_MAX_CHARS, PROJECT_BRIEF, PROJECT_BRIEF_CHARS, PROJECT_IDLE_DAYS,
        READ_MAX_CHARS, RECALL_CONCEPT_ONLY, RECALL_CONCEPT_W, RECALL_FLOOR, RECALL_K,
        RECALL_MAX_CHARS, RECALL_MIN_IDF, RECALL_MIN_SHARE, RECALL_RELATIVE,
        RECALL_TOP_TERMS, SEEDS, SUMMARY_MAX_CHARS, _ALLERGEN, _ASKS_ABOUT_WORLD,
        _FACT, _FIRST_PERSON, _FIRST_PERSON_ANY, _INTENT_CUES, _LISTENER_ME,
        _WEAK_CUES, _intent_cues, is_trivial,
    )
    from .store_edits import (
        EDITS_FILE, EDITS_KEEP, NOTE_MAX_LINES, _PLAIN, _h, _harden, _q, _said,
        _scrub, _skill_text, append_edit, edits_note, edits_path, edits_since,
        fingerprint, forget_after_rewind, forgotten_texts, is_forgotten,
    )
except ImportError:  # loaded as a top-level module (tests)
    from store_slots import (  # type: ignore
        DUP_CONTAIN, DUP_JACCARD, UPDATE_JACCARD, Slot, _CHANGE, _CONTRACTIONS, _FILLER, _FILLER_TAIL,
        _NAMING, _NEG, _NOT_NAMES, _PERSON, _PHONE, _RELATED, _RELATIONS, _ROLE,
        _ROLE_KEY, _ROLE_SLOTS, _SLOT_FORMS, _USER_FRAMES, _WHEN, _adds, _bare, _flip,
        _jaccard, _person_frame, _related_table, canonical, content_terms, current_only,
        dated, extends, paraphrase, replaces, same_slot, says_known, slot_of, subject_of,
        supersedes, variant,
    )
    from store_io import (  # type: ignore
        MAX_DEPTH, MemoryError, _ANSWER_STYLE, _INJECTION, _LOCAL, _PROCEDURE,
        _ROOT_LOCKS, _ROOT_LOCKS_GUARD, _SECRETS, _SEG, _locked, _match, _norm,
        _root_rlock, _same_fact, _slug, atomic_write_text, check_path,
        looks_like_procedure, scan_secret,
    )
    from store_recall import (  # type: ignore
        BLOCK_MAX_CHARS, CONCEPT_FACTS, CONSTRAINT, DENSE_BAND, DENSE_MIN,
        DENSE_RECALL_BELOW, DENSE_RECALL_MAX, DENSE_RECALL_MIN, EDITS_TTL,
        FACT_MAX_CHARS, FORGET_COVER, INTENTS, MemoryTreeRecallMixin, NODE_MAX_CHARS,
        OUTLINE_MAX_CHARS, PROJECT_BRIEF, PROJECT_BRIEF_CHARS, PROJECT_IDLE_DAYS,
        READ_MAX_CHARS, RECALL_CONCEPT_ONLY, RECALL_CONCEPT_W, RECALL_FLOOR, RECALL_K,
        RECALL_MAX_CHARS, RECALL_MIN_IDF, RECALL_MIN_SHARE, RECALL_RELATIVE,
        RECALL_TOP_TERMS, SEEDS, SUMMARY_MAX_CHARS, _ALLERGEN, _ASKS_ABOUT_WORLD,
        _FACT, _FIRST_PERSON, _FIRST_PERSON_ANY, _INTENT_CUES, _LISTENER_ME,
        _WEAK_CUES, _intent_cues, is_trivial,
    )
    from store_edits import (  # type: ignore
        EDITS_FILE, EDITS_KEEP, NOTE_MAX_LINES, _PLAIN, _h, _harden, _q, _said,
        _scrub, _skill_text, append_edit, edits_note, edits_path, edits_since,
        fingerprint, forget_after_rewind, forgotten_texts, is_forgotten,
    )


class MemoryTree(MemoryTreeRecallMixin):
    outline_shown: frozenset = frozenset()

    def __init__(self, root: Path, embed: "vectors.Embed | None" = None) -> None:
        self.root = Path(root)
        self._vecs = vectors.FactVectors(self.root.parent / ".hermes-cloud" / "memory-vectors.json", embed)
        self._fact_keys: dict[str, str] = {}   # fact text -> vectors.key_of (a sha256 per fact per search was most of dense search)
        self._index: textsearch.Index | None = None
        self._facts: list[tuple[str, str]] = []   # (node path, fact)
        self._meta: list[tiering.Meta] = []       # parallel to _facts: tier, sensitivity, mention count, edit/use dates
        self._dates: list[str] = []
        self._concepts: list[frozenset] = []
        self._by_concept: dict[str, list[int]] = {}
        self._pos: dict[tuple[str, str], int] = {}
        self._summaries: dict[str, str] = {}
        self._fcache: dict[str, tuple] = {}       # node -> ((mtime, size), summary, rows): unchanged files are not re-read
        self._stamp: tuple = ()
        self._index_lock = threading.RLock()
        self._embed_lock = threading.Lock()
        self.archive = archive.Archive(self.root)  # expired / replaced / merged facts: kept, searchable, never injected
        self._no_assoc = False                       # tests and evals: recall without association (the baseline)
        self.assoc = neural.Assoc(self)             # links between memories, spreading activation, consolidation
        for stray in (".history.jsonl", ".seen.json", ".seen.json.tmp"):   # copies of old facts a dev build wrote
            try:
                (self.root / stray).unlink()
            except OSError:
                pass

    def lock_file(self) -> Path:
        return self.root.parent / ".hermes-cloud" / "memory.lock"

    # ------------------------------------------------------------------ the old two-level layout
    LEGACY = {"user/preferences": "preferences", "user/profile": "about", "user/notes": "about", "user/identity": "about"}

    @_locked
    def migrate_legacy(self) -> list[str]:
        """Fold the previous store's ``user/<subtopic>`` and ``tools/<x>`` files into this tree (once, idempotent):
        user/preferences -> preferences, user/profile|notes|identity -> about, other user/<x> -> about/<x>,
        tools/<x> -> devices/<x>; the old INDEX.md goes. Facts keep their dates and sources."""
        moved = []
        if not self.root.is_dir():
            return moved
        for old in sorted(self.nodes()):
            top = old.split("/", 1)[0]
            if top not in ("user", "tools") or "/" not in old:
                continue
            new = self.LEGACY.get(old) or (f"about/{old.split('/', 1)[1]}" if top == "user" else f"devices/{old.split('/', 1)[1]}")
            try:
                if self.file(new).is_file():
                    self.merge(old, new)
                else:
                    self.move(old, new)
                moved.append(f"{old} -> {new}")
            except MemoryError:
                continue
        idx = self.root / "INDEX.md"
        if idx.is_file():
            idx.unlink()
        return moved

    # ------------------------------------------------------------------ files
    def file(self, path: str) -> Path:
        return self.root / f"{check_path(path)}.md"

    def nodes(self) -> list[str]:
        """Every node path that has a file, sorted."""
        if not self.root.is_dir():
            return []
        out = []
        for p in self.root.rglob("*.md"):
            rel = p.relative_to(self.root).with_suffix("").as_posix()
            if rel == "INDEX" or rel.startswith(".") or "/." in rel:
                continue
            out.append(rel)
        return sorted(out)

    def children(self, path: str = "") -> list[str]:
        """Direct child node paths (with a file or a sub-directory) of ``path`` ("" = top)."""
        base = self.root / path if path else self.root
        if not base.is_dir():
            return []
        names = set()
        for e in base.iterdir():
            if e.name.startswith(".") or e.name == "INDEX.md":
                continue
            if e.is_dir():
                names.add(e.name)
            elif e.suffix == ".md":
                names.add(e.stem)
        return sorted(f"{path}/{n}" if path else n for n in names)

    @staticmethod
    def _read(p: Path) -> str:
        try:
            return p.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return ""

    @staticmethod
    def summary_of(text: str) -> str:
        for line in text.splitlines():
            if line.startswith("Summary:"):
                return line[len("Summary:"):].strip()
        return ""

    @staticmethod
    def facts_of(text: str) -> list[tuple[str, str, str]]:
        out = []
        for line in text.splitlines():
            m = _FACT.match(line)
            if m:
                out.append((m.group(1), m.group(2), m.group(3) or ""))
        return out

    @staticmethod
    def render(path: str, summary: str, facts: list[tuple[str, str, str]]) -> str:
        lines = [f"# {path}", f"Summary: {summary}".rstrip()]
        lines += [f"- {d} {f}" + (f" (source: {s})" if s else "") for d, f, s in facts]
        return "\n".join(lines) + "\n"

    def _put(self, path: str, text: str) -> None:
        atomic_write_text(self.file(path), text)

    def _load(self, path: str) -> tuple[str, list[tuple[str, str, str]]]:
        text = self._read(self.file(path))
        return self.summary_of(text), self.facts_of(text)

    def _save_or_drop(self, path: str, summary: str, facts: list[tuple[str, str, str]]) -> None:
        """Write the node, or remove it when nothing is left in it (no facts, no summary, no children)."""
        if not facts and not summary and not (self.root / path).is_dir():
            self.file(path).unlink(missing_ok=True)
            self._prune(self.file(path).parent)
            return
        self._put(path, self.render(path, summary, facts))

    def _prune(self, d: Path) -> None:
        while d != self.root and self.root in d.parents and d.is_dir() and not any(d.iterdir()):
            d.rmdir()
            d = d.parent

    # ------------------------------------------------------------------ actions
    @_locked
    def remember(self, fact: str, path: str = "", source: str = "", today: str | None = None,
                 exact: bool = False, changed: bool = False, sensitivity: str = "", until: str = "",
                 english: str = "") -> dict[str, Any]:
        """Store one fact.

        From the model (default): filler is stripped; a fact that says what a known fact about the same subject already
        says refreshes that fact (``duplicate``); a richer version of a known fact (all of its words and more) takes its
        place; a new value for a single-valued slot of the same subject (``slot_of``: home, manager, dentist, a given
        meeting's time; car, phone, job, diet when said as a change) replaces the old fact in the old fact's node
        (``replaced``, with a ``note`` asking the model to tell the user). A fact that differs from a known one by a
        value (``variant``) is kept beside it and reported as ``possible_conflicts`` unless it was said as a change.
        What is replaced goes to the archive.

        ``changed`` (the writer: the user's message said something changed) lets a new fact about the same thing
        supersede the old one without a change word of its own (``supersedes``). A fact about a person goes to that
        person's node whatever branch was asked for (``entities``).

        ``sensitivity`` (normal / personal / sensitive: the writer's reading; the stored value is never lower than what
        the words show), ``until`` (ISO day a dated fact stops being current) and ``english`` (the fact in English when
        it is written in another language: the word rules and the lexical search read it).

        ``exact`` (the user's own adds and imports in the app, restores, moves): the text as given, into ``path``; only
        an identical fact already in that node is a duplicate; nothing is ever replaced."""
        explicit = tiering.explicit_request(fact)   # "Remember that ...", "Always ...": long-term at once
        important = tiering.salient(fact)           # "important", "never forget": salience (a longer memory, a higher priority)
        fact = " ".join((fact or "").split()) if exact else canonical(fact)
        english = " ".join((english or "").split())[:tiering.GLOSS_MAX]
        if english.lower() == fact.lower():
            english = ""
        if not fact:
            raise MemoryError("empty", "fact is required")
        if len(fact) > FACT_MAX_CHARS:
            raise MemoryError("too_long", f"a fact is at most {FACT_MAX_CHARS} chars: store one fact per call")
        if (kind := scan_secret(fact) or (scan_secret(english) if english else None)):
            raise MemoryError("secret", f"that looks like {kind}; never store secrets in memory (use request_credential)")
        if looks_like_procedure(fact):
            raise MemoryError("procedure", "that is a how-to, not a fact about the user: save it as a skill (skill_edit create)")
        filed = not path
        path = check_path(path) if path else ""
        today = today or tiering.today()
        until = tiering.clean_until(until)
        basis = english or fact                     # what the word rules read
        if exact:
            return self._put_fact(path or self.person_node(basis) or self.file_for(basis), fact, source, today, filed,
                                  user=True, sens=sensitivity, until=until, gloss=english, link=False)
        # day words first ("yesterday" -> "yesterday (2025-11-30)"), then the until check reads the absolute day: a
        # past day the words name is kept as said (the fact is about the past), never moved to next year
        fact, until = dated(fact, today, until)
        until = tiering.plausible_until(until, english or fact, today)
        if not english:
            basis = fact
        self._refresh()
        scores = self._index.score(basis) if self._index is not None and self._facts else {}
        subject = subject_of(basis)
        refiled = ""
        person = self.person_node(basis)
        effort = path.split("/")[0] in tiering.ONGOING_BRANCHES and path.count("/") >= 1
        if effort:
            pass       # a step of a named effort ("Maya from Shopify offered me the role") stays with the effort
        elif person and (not path.startswith("people/") or self._wrong_person_node(basis, path, person)):
            refiled, path = path, person
        elif path == "people":     # the bare people node is never a fact's home
            refiled, path = path, (entities.relation_node(basis) or "")
        elif path.startswith("people/") and path.split("/")[1] in entities.pet_names(self._facts + [(path, basis)]):
            refiled, path = path, ""   # "Biscuit, my beagle, turned four": the user's dog, never a person's node
        eng = self._eng
        near = self._near(fact, basis, subject, path, scores)
        # 1. the same fact in other words: refresh it, add nothing
        for node, old in near:
            ob = eng(node, old)
            if says_known(basis, ob) or (paraphrase(basis, ob) and not extends(basis, ob)):
                self._touch(node, old, today, source, explicit, important)
                return {"ok": True, "duplicate": True, "existing": old, "path": node}
        # 2. a richer version of a known fact (nothing of the old one is lost), or a changed single-valued slot
        replaced = [(n, o) for n, o in near if extends(basis, eng(n, o))][:1]
        conflicts: list[tuple[str, str]] = []
        if not replaced:
            for node, old in self._facts:
                rel = replaces(basis, eng(node, old))
                if rel == "replace" and not replaced:
                    replaced = [(node, old)]
                elif rel:
                    conflicts.append((node, old))
        said_change = changed or bool(_CHANGE.search(basis))
        if not replaced:   # a change of something the tree holds, in other words: the best match is superseded
            ranked = sorted(((supersedes(basis, eng(n, old), changed), n, old) for n, old in self._facts), reverse=True)
            ranked = [r for r in ranked if r[0]]
            if ranked and (len(ranked) == 1 or ranked[0][0] > ranked[1][0]):
                replaced = [(ranked[0][1], ranked[0][2])]
        if not replaced:   # the same frame with another value: a correction when said as a change, else a second fact
            vs = [(n, o) for n, o in near if variant(basis, eng(n, o))]
            if len(vs) == 1 and said_change:
                replaced = vs
            else:
                conflicts += [v for v in vs if v not in conflicts]
        if replaced and not english:   # the new fact keeps only what is true now ("Earl Grey now, not genmaicha")
            fact = current_only(fact, replaced[0][1], force=bool(supersedes(fact, replaced[0][1], changed)))
        if replaced and not path:
            node = replaced[0][0]
            # the old fact's node, unless it is another person's node ("Priya is my manager" -> a new manager)
            if not node.startswith("people/") or node.split("/")[1] in _slug(basis).split("-"):
                path = node
        target = path or self.file_for(basis, scores)
        # episodic vs semantic (tiering.episodic): a slot value or something said as a change is never an episode
        kind = "e" if (not replaced and not said_change and slot_of(basis) is None
                       and tiering.episodic(basis, target)) else ""
        out = self._put_fact(target, fact, source, today, filed,
                             drop=replaced[0] if replaced else None, explicit=explicit, important=important,
                             sens=sensitivity, until=until, gloss=english, kind=kind)
        if replaced:
            out["replaced"] = replaced[0][1]
            out["note"] = ("this replaced an older fact: tell the user in a few words what you updated, so they can "
                           "correct you")
        if refiled:
            out["refiled_from"] = refiled
        if conflicts:
            out["possible_conflicts"] = [{"path": n, "fact": f} for n, f in conflicts[:3]]
            out["hint"] = ("both are saved. If the new fact replaces one of these (it is no longer true), call update "
                           "with its old_text; if both are true, do nothing")
        return out

    def _eng(self, node: str, fact: str) -> str:
        """What the word rules read of a stored fact: its English rendering when it has one."""
        i = self._pos.get((node, fact))
        return (self._meta[i].gloss or fact) if i is not None else fact

    @_locked
    def known(self, fact: str) -> bool:
        """True when ``remember(fact)`` would only refresh a fact the tree already holds (read-only; the post-turn
        writer skips its model call when every statement of a turn is known)."""
        fact = canonical(fact)
        if not fact:
            return True
        self._refresh()
        if not self._facts:
            return False
        scores = self._index.score(fact) if self._index is not None else {}
        return any(says_known(fact, self._eng(n, old)) or (paraphrase(fact, self._eng(n, old)) and not extends(fact, self._eng(n, old)))
                   for n, old in self._near(fact, fact, subject_of(fact), "", scores))

    def _row_meta(self, node: str, row: tuple[str, str, str], today: str | None = None) -> "tuple[str, tiering.Meta]":
        return tiering.unpack(row[2], row[1], row[0], today, node)

    def _put_fact(self, path: str, fact: str, source: str, today: str, filed: bool,
                  drop: tuple[str, str] | None = None, explicit: bool = False, user: bool = False,
                  important: bool = False, sens: str = "", until: str = "", gloss: str = "",
                  link: bool = True, kind: str = "") -> dict[str, Any]:
        """Append ``fact`` to ``path`` (an identical fact there is a duplicate); ``drop`` = (node, fact) it replaces:
        the new value keeps the old one's id (its links and usage follow it) and the old value goes to the archive."""
        summary, facts = self._load(path)
        key = _norm(fact)
        if drop is None or drop[0] != path:
            for i, row in enumerate(facts):
                if _norm(row[1]) == key:
                    plain, meta = self._row_meta(path, row, today)
                    meta = tiering.reinforce(meta, source, today, explicit or user, important)
                    if until:
                        meta = __import__("dataclasses").replace(meta, until=tiering.clean_until(until))
                    facts[i] = (today, row[1], tiering.pack(plain or source, meta, today))
                    self._put(path, self.render(path, summary, facts))
                    return {"ok": True, "path": path, "duplicate": True, "existing": row[1], "id": meta.id}
        meta = tiering.new_meta(fact, source, today, path, explicit, user, important, sens, until, gloss, kind)
        old_row, om = None, None
        if drop is not None:   # the latest edit wins: the new value inherits the old one's id, tier and mention count
            old_row = next((r for r in self._load(drop[0])[1] if r[1] == drop[1]), None)
            if old_row:
                _, om = self._row_meta(drop[0], old_row, today)
                meta = tiering.edit(om, fact, source, today, user, sens, until, gloss)
        if drop is not None and drop[0] == path:
            facts = [f for f in facts if f[1] != drop[1]]
        taken = {self._row_meta(path, r, today)[1].id for r in facts}
        if meta.id in taken:      # an edited fact kept the id its first wording gave it
            meta = __import__("dataclasses").replace(meta, id=tiering.new_id(path, f"{fact}#{len(facts)}#{today}"))
        facts.append((today, fact, tiering.pack(source, meta, today)))
        text = self.render(path, summary, facts)
        # the cap counts the facts' words, not their metadata
        plain_len = len(self.render(path, summary, [(d, f, "") for d, f, _ in facts]))
        if plain_len > NODE_MAX_CHARS:
            raise MemoryError("full", f"{path} is at its {NODE_MAX_CHARS}-char limit: split it into child nodes "
                              "(move facts with action='move' and old_text) or rewrite stale facts, then remember again")
        self._put(path, text)
        if drop is not None and drop[0] != path:
            s2, f2 = self._load(drop[0])
            self._save_or_drop(drop[0], s2, [f for f in f2 if f[1] != drop[1]])
        if old_row is not None:     # interference: the newer value wins, the old one is kept as history only
            try:
                self.archive.add([{"id": "", "n": drop[0], "f": old_row[1], "d": old_row[0], "src": old_row[2],
                                   "why": "replaced", "by": fact}], today)
            except OSError:
                pass
        if link:
            try:
                self.assoc.learn_write(path, fact, source, today)
            except OSError:
                pass
        return {"ok": True, "path": path, "facts": len(facts), "id": meta.id, **({"auto_filed": True} if filed else {}),
                **({"until": meta.until} if meta.until else {})}

    # -- canonical write helpers ------------------------------------------------------------------------------

    def _near(self, fact: str, basis: str, subject: str, path: str, scores: dict[int, float]) -> list[tuple[str, str]]:
        """Known facts about the same subject that could say the same thing: the top 3 by the fact index plus the
        target node's own facts (an exact repeat counts whatever its subject). The index is fresh (remember)."""
        if not self._facts:
            return []
        cand = [i for i, _ in sorted(scores.items(), key=lambda kv: -kv[1])[:5]]
        if path:
            cand += [i for i, (n, _) in enumerate(self._facts) if n == path]
        out = []
        for i in dict.fromkeys(cand):
            node, old = self._facts[i]
            if _norm(old) == _norm(fact) or subject_of(self._eng(node, old)) == subject:
                out.append((node, old))
        return out

    def _touch(self, node: str, old: str, today: str, source: str, explicit: bool = False, important: bool = False) -> None:
        """The user said a known fact again: count the mention (and the session), maybe promote it to long-term."""
        summary, facts = self._load(node)
        for i, (d, f, src) in enumerate(facts):
            if f == old:
                plain, meta = self._row_meta(node, (d, f, src), today)
                facts[i] = (today, f, tiering.pack(plain or source, tiering.reinforce(meta, source, today, explicit, important), today))
                self._put(node, self.render(node, summary, facts))
                return

    @staticmethod
    def _wrong_person_node(fact: str, path: str, person: str) -> bool:
        """The model filed a named person's fact under another person's node or a role node ("people/dentist" for
        "My dentist is Dr. Helen Lee"): the name is inside the fact, not its first word, and the chosen node does not
        carry that name ("people/cousin-lea" for Lea stays)."""
        slug, chosen = person.split("/", 1)[1], path.split("/")[1] if path.count("/") else ""
        if not chosen or chosen == slug or slug in chosen.split("-"):
            return False
        if re.match(rf"(?i)\W*{re.escape(slug)}\b\s*[,(]\s*(?:the\s+)?(?:user['’]s|my)\b", fact or ""):
            return True         # "Jonah, the user's sister's husband, is a pilot" filed under the sister's node
        fs = _slug(fact)
        return not fs.startswith(slug) and f"-{slug}-" in f"-{fs}-"

    def person_node(self, fact: str) -> str:
        """``people/<slug>`` when the fact is about a named person or a relative the tree already knows by alias."""
        self._refresh()
        slug = entities.person_of(fact, entities.people_index(self._facts)) or entities.labelled_person(fact)
        if slug and slug in entities.pet_names(self._facts):
            return ""                     # the user's dog or cat, not a person
        return f"people/{slug}" if slug else ""

    def file_for(self, fact: str, scores: dict[int, float] | None = None) -> str:
        """The node a fact belongs in. Keyword evidence picks a seed branch (a person's name gets ``people/<name>``);
        inside that branch (or anywhere, when no seed word matches) the best-matching existing node wins if the
        match is clear; otherwise the branch itself (``about`` when nothing points anywhere)."""
        self._refresh()
        pets = entities.pet_names(self._facts)
        for name in re.findall(r"\b([A-Z][a-z]{2,})\b", fact):   # the user's animal: beside the fact that names it
            if name.lower() in pets and not pets[name.lower()].startswith("people/"):
                return pets[name.lower()]
        for name in re.findall(r"\b([A-Z][a-z]{2,})\b", fact):  # a person we already have a node for
            if self.file(f"people/{_slug(name)}").is_file():
                return f"people/{_slug(name)}"
        if (lab := entities.labelled_person(fact)):    # "nephew age: Leo turns 8", "landlord: Mr. Haddad"
            return f"people/{lab}"
        terms = set(textsearch.analyze(fact))
        seed, hits = "", 0
        for branch, vocab in SEEDS.items():
            n = len(terms & set(textsearch.analyze(vocab)))
            if n > hits or (n and n == hits and seed == "about"):  # a specific branch beats the generic one
                seed, hits = branch, n
        if seed == "people" and subject_of(fact) == "user" and entities._FIRST_PERSON_START.match(fact) \
                and not entities.relation_node(fact):
            # the user speaking about themselves ("I'm working at Shopify as a product manager"): a relation word in it
            # ("manager") does not make it a fact about a person, and a capitalised word in it is not that person's name.
            # Only a sentence that starts with I / we: "My best friend Alex plays drums" and "coworker Ines covers my
            # weekend shifts" are about Alex and Ines (both went to `about`, live 2026-11-14 resolver check)
            seed, hits = "", 0
            for branch, vocab in SEEDS.items():
                n = len(terms & set(textsearch.analyze(vocab)))
                if branch != "people" and (n > hits or (n and n == hits and seed == "about")):
                    seed, hits = branch, n
            seed = seed or "about"
        if seed == "people":
            stop = {"My", "The", "Her", "His", "Our", "Their", "She", "He", "They", "Mom", "Dad", "Monday", "Tuesday",
                    "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "January", "February", "March", "April",
                    "May", "June", "July", "August", "September", "October", "November", "December"}
            stop |= entities._NOT_PEOPLE      # "This week I'm covering for a colleague" is not about a "This"
            names = [n for n in re.findall(r"\b([A-Z][a-z]{2,})\b", fact) if n not in stop]
            if names:
                return f"people/{_slug(names[0])}"
            if (rel := entities.relation_node(fact)):
                return rel
            seed = "about"
        if scores is None:
            self._refresh()
            scores = self._index.score(fact) if self._index is not None and self._facts else {}
        if scores:
            best: dict[str, float] = {}
            fs = f"-{_slug(fact)}-"
            for i, s in scores.items():
                node = self._facts[i][0]
                if node.startswith("people/") and f"-{node.split('/')[1]}-" not in fs:
                    continue    # words in common with a person's facts ("yesterday", a date) do not make it theirs
                if not seed or node == seed or node.startswith(seed + "/"):
                    best[node] = max(best.get(node, 0.0), s)
            if best:
                node, s = max(best.items(), key=lambda kv: kv[1])
                if s >= (2.0 if seed else 3.0):
                    return node
        return seed or "about"

    def read(self, path: str = "", shared: bool = False) -> dict[str, Any]:
        """One node as the model reads it: its summary and facts, each with its date (and the day a dated fact is for),
        without storage metadata; a long node shows its newest facts (READ_MAX_CHARS) and says how many are older.
        ``shared`` (a chat other people read): sensitive facts are left out."""
        if not path:
            return {"ok": True, "outline": self.outline(full=True)}
        path = check_path(path)
        p = self.file(path)
        kids = self.children(path)
        if not p.is_file() and not kids:
            raise MemoryError("not_found", f"no memory node {path!r}")
        summary, facts = self._load(path) if p.is_file() else ("", [])
        today = tiering.today()
        lines, hidden = [], 0
        for row in facts:
            m = self._row_meta(path, row, today)[1]
            if tiering.expired(m, today) or (shared and m.sens == "s"):
                hidden += 1
                continue
            lines.append(f"- {row[0]} {row[1]}" + self._when(m, today))
        older = 0
        while len(lines) > 1 and sum(len(x) + 1 for x in lines) > READ_MAX_CHARS:
            lines.pop(0)
            older += 1
        content = "\n".join([f"# {path}", f"Summary: {summary}".rstrip()]
                            + ([f"({older} older facts not shown: search for them)"] if older else []) + lines) + "\n"
        return {"ok": True, "path": path, "content": content if p.is_file() else "",
                "children": [{"path": k, "summary": self.summary_of(self._read(self.file(k)))} for k in kids]}



    # -- dense side (vectors.py) ----------------------------------------------------------------------------------






    def _locate(self, path: str, old_text: str, fuzzy: bool = True) -> tuple[str, int]:
        """The one fact ``old_text`` names: in ``path`` when it holds it, else anywhere in the tree (exact, then a
        substring, then, only when ``fuzzy``, the closest fact about the same subject with Jaccard >= UPDATE_JACCARD).
        A delete is never fuzzy: it removes only a fact the model quoted. Two or more candidates are returned to the
        model (``ambiguous`` with ``candidates``) rather than guessed."""
        if not _norm(old_text):
            raise MemoryError("empty", "old_text is required: quote the fact to change")
        node = ""
        if path:
            try:
                node = check_path(path)
            except MemoryError:
                node = ""   # a made-up path ("devices/phone"): look in the whole tree instead
        if node and self.file(node).is_file():
            hits = _match(self._load(node)[1], old_text)
            if len(hits) == 1:
                return node, hits[0]
            if len(hits) > 1:
                facts = self._load(node)[1]
                raise MemoryError("ambiguous", f"old_text matches {len(hits)} facts in {node}; quote one fact",
                                  candidates=[{"path": node, "fact": facts[i][1]} for i in hits[:5]])
        self._refresh()
        everywhere = list(self._facts)
        key = _norm(old_text)
        exact = [(n, f) for n, f in everywhere if _norm(f) == key or _norm(f) == _norm(canonical(old_text))]
        found = exact or [(n, f) for n, f in everywhere if key in _norm(f)]
        if not found and fuzzy:
            terms, subj = content_terms(old_text), subject_of(old_text)
            scored = sorted(((_jaccard(terms, content_terms(f)), n, f) for n, f in everywhere
                             if subject_of(f) == subj), reverse=True)
            found = [(n, f) for j, n, f in scored if j >= UPDATE_JACCARD]
        if len(found) != 1:
            if not found:
                raise MemoryError("no_match", "old_text matches no fact; search first and quote one fact")
            raise MemoryError("ambiguous", f"old_text matches {len(found)} facts; quote one of these",
                              candidates=[{"path": n, "fact": f} for n, f in found[:5]])
        n, f = found[0]
        return n, next(i for i, x in enumerate(self._load(n)[1]) if x[1] == f)

    @_locked
    def update(self, path: str, old_text: str, new_text: str = "", source: str = "", today: str | None = None,
               exact: bool = False, sensitivity: str = "", until: str | None = None, english: str = "") -> dict[str, Any]:
        """Change (or, with no new_text, delete) one fact. From the model, ``path`` is optional (a wrong or missing
        path no longer fails: _locate finds the fact in the whole tree) and ``new_text`` keeps only what is true now
        (current_only); the old value goes to the archive. A delete needs ``old_text`` to quote the fact (exact or
        substring, never the closest fact) and leaves nothing behind, the archive included.
        ``exact`` (the user's own edit in the app): the fact in ``path``, their text as given, nothing archived.
        The fact keeps its id either way."""
        if exact:
            node = check_path(path)
            hits = _match(self._load(node)[1], old_text)
            if len(hits) != 1:
                raise MemoryError("no_match" if not hits else "ambiguous", f"old_text matches {len(hits)} facts in {node}; quote one fact")
            idx = hits[0]
        else:
            node, idx = self._locate(path, old_text, fuzzy=bool(" ".join((new_text or "").split())))
        summary, facts = self._load(node)
        old = facts[idx][1]
        new = " ".join((new_text or "").split())
        out: dict[str, Any] = {"ok": True, "path": node}
        if not new:
            del facts[idx]
            self.archive.scrub(text=old, same=_same_fact)
        else:
            english = " ".join((english or "").split())[:tiering.GLOSS_MAX]
            if (what := scan_secret(new) or (scan_secret(english) if english else None)):
                raise MemoryError("secret", f"refusing to store what looks like {what}")
            if len(new) > FACT_MAX_CHARS:
                raise MemoryError("too_long", f"max {FACT_MAX_CHARS} chars per fact")
            day = today or tiering.today()
            cur = new if exact or english else current_only(new, old)
            if not exact:
                cur, auto_until = dated(cur, day, until or "")
                if until:
                    until = tiering.plausible_until(until, english or cur, day)
                until = until if until is not None else (auto_until or None)
            if cur != new:
                out["stored"] = cur
            plain, om = self._row_meta(node, facts[idx], day)
            row = facts[idx]
            facts[idx] = (day, cur, tiering.pack(source or plain, tiering.edit(om, cur, source, day, user=exact, sens=sensitivity,
                                                                                until=until, gloss=english or None), day))
            if not exact and _norm(cur) != _norm(old):
                try:
                    self.archive.add([{"id": "", "n": node, "f": old, "d": row[0], "src": row[2], "why": "replaced", "by": cur}], day)
                except OSError:
                    pass
        # the new value names someone else ("My manager is Tom Becker" -> "... Marcus Hall"): it is that person's fact
        # now, not Tom's (the id, links and history move with it). Read before the save: after it, Tom's node would
        # hold the new name and claim it.
        person = self.person_node(english or cur) if new and not exact and node.startswith("people/") else ""
        self._save_or_drop(node, summary, facts)
        out["facts"] = len(facts)
        out["was"] = old
        if person:
            if person != node and self._wrong_person_node(english or cur, node, person):
                try:
                    moved = self.move(node, person, old_text=cur)
                    if moved.get("ok"):
                        out["path"] = person
                        out["moved_from"] = node
                except MemoryError:
                    pass
        if node != (path or node) or not path:
            out["old_text"] = old
        return out

    @_locked
    def forget(self, path: str, old_text: str = "", recursive: bool = False, exact: bool = True) -> dict[str, Any]:
        """Delete one fact (``old_text``) or a node. ``exact`` (the app): the fact in ``path``. From the model
        (exact=False) ``path`` is optional for a fact: it is found anywhere by exact or substring match, never fuzzily."""
        if old_text and not exact:
            return self._verified({**self.update(path, old_text, ""), "forgot": "fact"}, old_text)   # quoted, never fuzzy
        path = check_path(path)
        if old_text:
            return self._verified({**self.update(path, old_text, "", exact=True), "forgot": "fact"}, old_text)
        p = self.file(path)
        if recursive:
            gone = [n for n in self.nodes() if n == path or n.startswith(path + "/")]
            if not gone and not (self.root / path).is_dir():
                raise MemoryError("not_found", f"no memory node {path!r}")
            p.unlink(missing_ok=True)
            shutil.rmtree(self.root / path, ignore_errors=True)
            self._prune(p.parent)
            self.archive.scrub(node=path)
            return {"ok": True, "forgot": path, "deleted": gone}
        if self.children(path):
            raise MemoryError("has_children", f"{path} has child nodes {self.children(path)}; forget or move them first")
        if not p.is_file():
            raise MemoryError("not_found", f"no memory node {path!r}")
        p.unlink()
        self._prune(p.parent)
        self.archive.scrub(node=path)
        return {"ok": True, "forgot": path}

    def _verified(self, out: dict[str, Any], text: str) -> dict[str, Any]:
        """A forget names where the fact could still be (store, search, vectors): ``verified`` is True when nowhere."""
        gone = out.get("old_text") or text
        self._vecs.drop(gone)
        left = self.residue(gone)
        return {**out, "verified": not left, **({"residue": left} if left else {})}

    def residue(self, fact: str) -> list[str]:
        """Where ``fact`` can still be read from the memory: ``store:<node>`` (the fact or a rewording of it),
        ``search`` (the search returns it), ``vectors`` (its dense vector is still on disk) or ``history`` (the
        archive holds it). [] = gone."""
        self._refresh()
        key = _norm(fact)
        out = [f"store:{n}" for n, f in self._facts if _norm(f) == key or says_known(fact, f) or says_known(f, fact)]
        if any(_norm(f) == key for _, f, _ in self._ranked(fact, 8, min_share=0.05)):
            out.append("search")
        if self._vecs.vector(fact) is not None:
            out.append("vectors")
        if self.archive.has(fact):
            out.append("history")
        return out

    @_locked
    def forget_matching(self, text: str) -> dict[str, Any]:
        """Forget the one fact a request describes in words ("that I wear contact lenses"): the fact that holds at
        least FORGET_COVER of the request's content terms and clearly more than any other. Two close facts are not
        guessed: ``ambiguous`` with the candidates, nothing deleted."""
        self._refresh()
        q = set(content_terms(text)) - {"not", "forget", "delete", "remove", "erase", "please", "thing", "user"}
        if not q:
            return {"ok": False, "error": "no_match", "message": "say which fact to forget"}
        scored = sorted(((len(q & (set(content_terms(f)) - {"not"})) / len(q), n, f) for n, f in self._facts), reverse=True)
        close = [(c, n, f) for c, n, f in scored if c >= FORGET_COVER]
        if not close:
            return {"ok": False, "error": "no_match", "message": "no saved fact says that"}
        if len(close) > 1 and close[0][0] - close[1][0] < 0.2:
            return {"ok": False, "error": "ambiguous", "candidates": [{"path": n, "fact": f} for _, n, f in close[:5]]}
        _, node, fact = close[0]
        out = self.update(node, fact, "", exact=True)
        return self._verified({**out, "forgot": "fact", "old_text": fact, "path": node}, fact)

    @_locked
    def move(self, path: str, to_path: str, old_text: str = "") -> dict[str, Any]:
        """Rename/re-parent a node (with its children), or move one fact (``old_text``) to another node."""
        src, dst = check_path(path), check_path(to_path)
        if old_text:
            summary, facts = self._load(src)
            hits = [facts[i] for i in _match(facts, old_text)]
            if len(hits) != 1:
                raise MemoryError("no_match", f"old_text matches {len(hits)} facts in {src}")
            row = hits[0]
            plain, meta = self._row_meta(src, row)          # the fact keeps its id, tier, counts and dates
            d_sum, d_facts = self._load(dst)
            if not any(_norm(r[1]) == _norm(row[1]) for r in d_facts):
                d_facts.append((row[0], row[1], tiering.pack(plain, meta, row[0])))
                if len(self.render(dst, d_sum, [(d, f, "") for d, f, _ in d_facts])) > NODE_MAX_CHARS:
                    raise MemoryError("full", f"{dst} is at its {NODE_MAX_CHARS}-char limit")
                self._put(dst, self.render(dst, d_sum, d_facts))
            facts.remove(row)
            self._save_or_drop(src, summary, facts)
            return {"ok": True, "moved_fact": row[1], "to": dst}
        if dst == src or (dst.startswith(src + "/") and (self.root / src).is_dir()):
            raise MemoryError("bad_path", "cannot move a node with children into itself")
        sf, sd = self.file(src), self.root / src
        if not sf.is_file() and not sd.is_dir():
            raise MemoryError("not_found", f"no memory node {src!r}")
        if self.file(dst).exists() or (self.root / dst).exists():
            raise MemoryError("exists", f"{dst} exists; use action='merge'")
        had_dir = sd.is_dir()
        self.materialize(src)
        self.file(dst).parent.mkdir(parents=True, exist_ok=True)
        if sf.is_file():
            summary, facts = self._load(src)
            self._put(dst, self.render(dst, summary, facts))
            sf.unlink()
        if had_dir:
            os.replace(sd, self.root / dst)
            for f in (self.root / dst).rglob("*.md"):   # fix the "# path" header lines
                rel = f.relative_to(self.root).with_suffix("").as_posix()
                s, fs = self.summary_of(self._read(f)), self.facts_of(self._read(f))
                self._put(rel, self.render(rel, s, fs))
        self._prune(sf.parent)
        return {"ok": True, "moved": src, "to": dst}

    @_locked
    def merge(self, path: str, into: str) -> dict[str, Any]:
        """Facts of ``path`` join ``into`` (duplicates dropped); ``path`` is removed (its children move too)."""
        src, dst = check_path(path), check_path(into)
        if src == dst:
            raise MemoryError("bad_path", "merge into a different node")
        self.materialize(src)
        s_sum, s_facts = self._load(src)
        d_sum, d_facts = self._load(dst)
        have = {_norm(f[1]) for f in d_facts}
        merged = d_facts + [f for f in s_facts if _norm(f[1]) not in have]
        summary = d_sum or s_sum
        text = self.render(dst, summary, merged)
        if len(self.render(dst, summary, [(d, f, "") for d, f, _ in merged])) > NODE_MAX_CHARS:
            raise MemoryError("full", f"merged node would be {len(text)} chars (max {NODE_MAX_CHARS}); split first")
        self._put(dst, text)
        if self.file(src).is_file():
            self.file(src).unlink()
        sd = self.root / src
        if sd.is_dir():
            for child in self.children(src):
                self.move(child, f"{dst}/{child.rsplit('/', 1)[-1]}")
        self._prune(self.file(src).parent)
        return {"ok": True, "merged": src, "into": dst, "facts": len(merged)}

    @_locked
    def materialize(self, path: str = "") -> int:
        """Write the id of every fact under ``path`` ("" = the whole tree) into its line when it is not there yet (a
        line from before ids had one derived from where it was: it must not change when the node moves)."""
        n = 0
        for node in self.nodes():
            if path and node != path and not node.startswith(path + "/"):
                continue
            summary, facts = self._load(node)
            if not facts or all(" id=" in r[2] for r in facts):
                continue
            seen: set[str] = set()
            out = []
            for d, f, src in facts:
                plain, m = self._row_meta(node, (d, f, src))
                if m.id in seen:
                    m = __import__("dataclasses").replace(m, id=tiering.new_id(node, f"{f}#{len(out)}"))
                seen.add(m.id)
                out.append((d, f, tiering.pack(plain, m, d)))
                n += 1
            self._put(node, self.render(node, summary, out))
        return n

    @_locked
    def describe(self, path: str, summary: str) -> dict[str, Any]:
        path = check_path(path)
        s = " ".join((summary or "").split())
        if len(s) > SUMMARY_MAX_CHARS:
            raise MemoryError("too_long", f"summary max {SUMMARY_MAX_CHARS} chars")
        if (what := scan_secret(s)):
            raise MemoryError("secret", f"refusing to store what looks like {what}")
        _, facts = self._load(path)
        self._put(path, self.render(path, s, facts))
        return {"ok": True, "path": path, "summary": s}

    # ------------------------------------------------------------------ recall


    LEAD_SHARE = 0.6     # of the profile's fact budget, at most this goes to ``about`` + ``preferences`` first










    # ------------------------------------------------------------------ tiers, sensitivity, priority






    @_locked
    def sleep(self, today: str | None = None) -> dict[str, int]:
        """The consolidation pass (neural.Assoc.sleep), at most once a day."""
        today = today or tiering.today()
        if not self.assoc.due(today):
            return {}
        return self.assoc.sleep(today)

    @_locked
    def sweep(self, today: str | None = None) -> int:
        """Move the short-term facts that are no longer current (tiering.expired) to the archive, in whatever node they
        live. Nothing is deleted: the archive keeps them searchable and restorable. Returns how many."""
        today = today or tiering.today()
        gone = 0
        for n in self.nodes():
            summary, facts = self._load(n)
            keep, out = [], []
            for r in facts:
                m = self._row_meta(n, r, today)[1]
                if tiering.expired(m, today):
                    out.append({"id": m.id, "n": n, "f": r[1], "d": r[0], "src": r[2], "why": "expired"})
                else:
                    keep.append(r)
            if out:
                self.archive.add(out, today)
                gone += len(out)
                self._save_or_drop(n, summary, keep)
        return gone

    @_locked
    def retire(self, path: str, text: str, why: str = "review", by: str = "", today: str | None = None,
               keep: bool = False) -> dict[str, Any]:
        """Move one fact (its exact text in ``path``) from the live tree to the archive, with ``why`` and what took its
        place (``by``). For changes the user approved (sweep.py): still searchable and restorable, never deleted."""
        node = check_path(path)
        summary, facts = self._load(node)
        hits = [i for i, r in enumerate(facts) if r[1] == text]
        if len(hits) != 1:
            raise MemoryError("no_match" if not hits else "ambiguous", f"{len(hits)} facts in {node} read {text!r}")
        row = facts.pop(hits[0])
        day = today or tiering.today()
        m = self._row_meta(node, row, day)[1]
        self.archive.add([{"id": m.id, "n": node, "f": row[1], "d": row[0], "src": row[2], "why": why, "keep": keep,
                           **({"by": by} if by else {})}], day)
        self._save_or_drop(node, summary, facts)
        return {"ok": True, "path": node, "archived": row[1]}

    @_locked
    def archive_idle_projects(self, today: str | None = None) -> int:
        """A project nobody touched for PROJECT_IDLE_DAYS (no new fact, no edit, no recall) leaves the live tree as a
        whole: its facts and its summary go to the archive, where search still finds them. Returns the facts moved."""
        today = today or tiering.today()
        moved = 0
        for top in tiering.ONGOING_BRANCHES:
            for node, last in self.projects(top):
                used = max((self._meta[i].used or "" for i, (n, _) in enumerate(self._facts)
                            if n == node or n.startswith(node + "/")), default="")
                if tiering._age(max(last, used), today) <= PROJECT_IDLE_DAYS:
                    continue
                rows = []
                for n in [x for x in self.nodes() if x == node or x.startswith(node + "/")]:
                    summary, facts = self._load(n)
                    if any(self._row_meta(n, r, today)[1].user for r in facts):
                        rows = []
                        break           # the user wrote part of it themselves: theirs to remove
                    if summary:
                        rows.append({"id": "", "n": n, "f": f"Project summary: {summary}", "d": last, "src": "", "why": "project"})
                    rows += [{"id": self._row_meta(n, r, today)[1].id, "n": n, "f": r[1], "d": r[0], "src": r[2], "why": "project"}
                             for r in facts]
                if not rows:
                    continue
                self.archive.add(rows, today)
                self.file(node).unlink(missing_ok=True)
                shutil.rmtree(self.root / node, ignore_errors=True)
                self._prune(self.file(node).parent)
                moved += len(rows)
        return moved

    @_locked
    def restore(self, key: str, today: str | None = None) -> dict[str, Any]:
        """Bring one archived fact back (by id, or by its text for a replaced value): into the node it came from,
        long-term, counted as the user's own (it is not archived again by itself)."""
        row = self.archive.take(key)
        if row is None:
            raise MemoryError("not_found", "no archived fact with that id")
        today = today or tiering.today()
        node = check_path(row.get("n") or "about")
        plain, m = tiering.unpack(row.get("src") or "", row["f"], row.get("d") or today, today, node)
        m = __import__("dataclasses").replace(m, tier="l", user=1, reinforced=today, id=row.get("id") or m.id)
        summary, facts = self._load(node)
        if not any(_norm(r[1]) == _norm(row["f"]) for r in facts):
            if m.id in {self._row_meta(node, r, today)[1].id for r in facts}:
                m = __import__("dataclasses").replace(m, id=tiering.new_id(node, f"{row['f']}#restored#{today}"))
            facts.append((row.get("d") or today, row["f"], tiering.pack(plain, m, row.get("d") or today)))
            self._put(node, self.render(node, summary, facts))
        return {"ok": True, "path": node, "fact": row["f"], "id": m.id}

    @_locked
    def set_meta(self, path: str, text: str, sensitivity: str = "", until: str | None = None,
                 keep: bool | None = None) -> dict[str, Any]:
        """The user's own say over one fact, from the app: how private it is (``sensitivity``: unlike a model's label,
        theirs may also lower it), the day it is for (``until``, "" clears it) and whether to keep it for good
        (``keep`` True = long-term and never archived by itself; False = short-term again)."""
        node = check_path(path)
        summary, facts = self._load(node)
        hits = _match(facts, text)
        if len(hits) != 1:
            raise MemoryError("no_match" if not hits else "ambiguous", f"text matches {len(hits)} facts in {node}")
        d, f, src = facts[hits[0]]
        plain, m = self._row_meta(node, facts[hits[0]])
        rep = __import__("dataclasses").replace
        if sensitivity:
            code = tiering.sens_code(sensitivity)
            if not code:
                raise MemoryError("invalid", "sensitivity: normal, personal or sensitive")
            m = rep(m, sens=code, tier="l" if code == "s" else m.tier)
        if until is not None:
            if until and not tiering.clean_until(until):
                raise MemoryError("invalid", "until: a date as YYYY-MM-DD")
            m = rep(m, until=tiering.clean_until(until))
        if keep is not None:
            m = rep(m, tier="l", user=1) if keep else rep(m, tier="s" if m.sens != "s" else "l", user=0, reinforced=tiering.today())
        facts[hits[0]] = (d, f, tiering.pack(plain, m, d))
        self._put(node, self.render(node, summary, facts))
        return {"ok": True, "path": node, "fact": f, **m.as_dict()}

    def archived(self) -> list[dict[str, Any]]:
        """What the app shows under "no longer current": newest first."""
        return [{"id": r.get("id") or "", "path": r.get("n", ""), "text": r["f"], "date": r.get("d", ""), "why": r.get("why", ""),
                 "archived_at": r.get("at", ""), **({"replaced_by": r["by"]} if r.get("by") else {})}
                for r in reversed(self.archive.rows())]

    def rows(self, path: str = "") -> list[dict[str, Any]]:
        """Every fact under ``path`` ("" = all) as the app and the export read it: where it is, its text and date, its
        source label, its metadata (tier, sensitivity, counts, dates, id) and its links. One pass over the tree."""
        self.assoc.index()
        today = tiering.today()
        out = []
        plain_src = self._plain_sources()
        for i, ((n, f), d, m) in enumerate(zip(self._facts, self._dates, self._meta)):
            if path and n != path and not n.startswith(path + "/"):
                continue
            row = {"path": n, "date": d, "text": f, "source": plain_src.get((n, f), ""), **m.as_dict(),
                   "expired": tiering.expired(m, today)}
            try:
                row.update(self.assoc.link_info(n, f, today, indexed=True))
            except Exception:  # noqa: BLE001 - links are a detail of the row, never a reason to lose it
                pass
            out.append(row)
        return out

    def _plain_sources(self) -> dict[tuple[str, str], str]:
        out: dict[tuple[str, str], str] = {}
        for n in self.nodes():
            for d, f, src in self._load(n)[1]:
                out[(n, f)] = tiering.unpack(src, f, d, None, n)[0]
        return out

    @_locked
    def mark_used(self, pairs: list[tuple[str, str]], today: str | None = None, session: str = "") -> None:
        """Facts were selected into a prompt: note the day (retrieval practice), strengthen the links between the facts
        of this turn and prime them in this chat's working memory. The day is kept with the links (graph.py), not in
        the facts' own lines: reading a memory never rewrites the memory."""
        today = today or tiering.today()
        try:
            self.assoc.learn_recall(pairs, today, session)
        except OSError:
            pass
        for nf in pairs:
            i = self._pos.get(nf)
            if i is not None and self._meta[i].used != today:
                self._meta[i] = __import__("dataclasses").replace(self._meta[i], used=today)





    EPISODE_DENSE_MIN = 0.45     # an episode reached by meaning alone needs this cosine (a standing fact: DENSE_RECALL_MIN)



