"""Memory review ("sweep", F3): about every three months the app offers to check the memory for duplicates,
contradictions, outdated and wrong facts. Vixi PROPOSES changes; the user approves each one. Nothing changes without
that approval, and nothing approved is deleted: what leaves the live memory goes to the archive (archive.py, why
``review`` / ``merged`` / ``replaced``, marked ``keep``: never purged by age), where it stays searchable and
restorable until the user restores or forgets it.

Proposals come from two places:
* **rules** (no model, any instance, the mock stack included): duplicates in a node that add nothing to each other
  (store.says_known / paraphrase / extends) -> ``merge``; two facts about the same subject that differ by a value
  (store.variant, a same-slot conflict) -> ``resolve`` (keep the newer one);
* **the model** (one call per ~120 facts on the instance's Fast model, Haiku): the facts with their dates and nodes,
  asked for merges, corrections (``update``) and removals (``remove``: wrong, not about the user, one-off trivia, long
  past), each with a short reason. Ids are checked, texts go through the store's secret and length rules.

State: ``<home>/.hermes-cloud/memory-sweep.json``: the last review (when, proposals and what became of each), and
when one is due again. ``status`` says whether to offer one; ``run`` builds proposals; ``apply`` carries out only the
ids the user approved, each re-checked against the live memory (a fact edited since is skipped, never guessed).
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import re
import time
import uuid
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Callable, Optional

from . import store as S
from . import tiering

logger = logging.getLogger("vixi_memory.sweep")

STATE_FILE = "memory-sweep.json"
DUE_DAYS = 90             # offer a review this long after the last one (or after the first saved fact)
MIN_FACTS = 15            # a small memory is not worth a review
MAX_PROPOSALS = 40
CHUNK = 120               # facts per model call
MAX_TOKENS = 1500
KINDS = ("merge", "resolve", "update", "remove")
NO_THINKING = {"enabled": False, "effort": "none"}
RUN_STALE_S = 900         # a "running" flag older than this (or whose process is gone) is a run that died: not running

POLICY = """You review a person's saved memory (facts an AI assistant keeps about its user) and propose a cleanup. The user will approve or reject every proposal; propose only what clearly improves the memory.
Answer with JSON only: {"proposals": [{"kind": "merge|update|remove", "ids": ["f3", "f9"], "text": "...", "reason": "..."}]}
- merge: two or more facts that say the same thing in other words (not facts that are merely related: "Dana is a nurse" and "Dana is vegetarian" stay apart); text = the one fact that replaces them, in the user's words, nothing lost.
- update: one fact that is wrong in form (a typo, a relative date like "tomorrow" or "last week", a garbled sentence, filed as a different person's fact); text = the corrected fact. When two facts disagree about the same thing, the newer one (by date) is usually current: update or remove the older one only.
- remove: one fact that should not be in long-term memory: one-off small talk or a passing remark ("I had pasta today"), a request or task step rather than a fact, a dated plan long past, something about the assistant rather than the user (how the user wants answers written is about the user: keep it), or an obvious duplicate.
- reason: one short plain sentence the user reads ("Said twice", "Your newer fact says Lisbon", "A one-off remark from March").
Keep facts that might still matter (people, preferences, health, work, goals and plans without a date that has passed). Do not touch a fact only because it is old or might have changed: remove only what is clearly over or never belonged. List only changes: a fact you would keep is simply not listed. When two facts disagree, never remove the newer one. Write proposals in the language of the facts. An empty list is a fine answer."""


# --------------------------------------------------------------------------------------------- state
def _path(home: Path) -> Path:
    return Path(home) / ".hermes-cloud" / STATE_FILE


def load(home: Path) -> dict[str, Any]:
    try:
        d = json.loads(_path(home).read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


@contextlib.contextmanager
def _locked(home: Path):
    """One writer of the state file at a time (the background run, apply, swap, snooze; sidecar threads and processes)."""
    p = _path(home).with_suffix(".lock")
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as fh:
        try:
            import fcntl  # noqa: PLC0415
            fcntl.flock(fh, fcntl.LOCK_EX)
        except (ImportError, OSError):
            pass
        yield


def _alive(pid: Any) -> bool:
    try:
        os.kill(int(pid), 0)
    except (TypeError, ValueError):
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def running(st: dict[str, Any]) -> bool:
    """A review is running: the flag is set, recent, and its process is still there. A sidecar or container that
    stopped mid-run (hibernate, restart) leaves the flag behind; it must not block the next review or show
    "Reviewing your memory" for ever."""
    if not st.get("running"):
        return False
    since = st.get("running_since")
    if not isinstance(since, (int, float)) or time.time() - since > RUN_STALE_S:
        return False
    return "running_pid" not in st or _alive(st["running_pid"])


def save(home: Path, state: dict[str, Any]) -> None:
    p = _path(home)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".new")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1))
    os.replace(tmp, p)


def _live(tree: Any, today: str) -> list[dict[str, Any]]:
    tree._refresh()
    out = []
    for i, (node, text) in enumerate(tree._facts):
        if not tree._live(i, today):
            continue
        m = tree._meta[i]
        out.append({"i": i, "path": node, "text": text, "date": tree._dates[i][:10], "id": m.id, "sens": m.sens,
                    "user": bool(m.user)})
    return out


def status(tree: Any, home: Path, today: Optional[str] = None) -> dict[str, Any]:
    """Whether to offer a review now (``due``), when the last one ran, when the next is due, and the open review."""
    today = today or tiering.today()
    st = load(home)
    facts = _live(tree, today)
    first = min((f["date"] for f in facts if f["date"]), default="")
    since = st.get("last_run") or first
    next_due = (date.fromisoformat(since) + timedelta(days=DUE_DAYS)).isoformat() if since else ""
    if st.get("snoozed_until") and st["snoozed_until"] > next_due:
        next_due = st["snoozed_until"]
    review = st.get("review") or None
    pending = [p for p in (review or {}).get("proposals", []) if p.get("status") == "pending"]
    return {"due": bool(next_due) and today >= next_due and len(facts) >= MIN_FACTS and not pending,
            "last_run": st.get("last_run", ""), "next_due": next_due, "facts": len(facts),
            "running": running(st), "review": review, "pending": len(pending)}


def snooze(home: Path, days: int = 30, today: Optional[str] = None) -> dict[str, Any]:
    today = today or tiering.today()
    with _locked(home):
        st = load(home)
        st["snoozed_until"] = (date.fromisoformat(today) + timedelta(days=max(1, min(int(days), 180)))).isoformat()
        save(home, st)
    return {"ok": True, "snoozed_until": st["snoozed_until"]}


# --------------------------------------------------------------------------------------------- proposals
def _ref(f: dict[str, Any]) -> dict[str, Any]:
    return {"path": f["path"], "text": f["text"], "date": f["date"], "id": f["id"]}


def rule_proposals(facts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Duplicates and same-subject value conflicts inside one node, by the store's own word rules (no model)."""
    out: list[dict[str, Any]] = []
    used: set[int] = set()
    by_node: dict[str, list[dict[str, Any]]] = {}
    for f in facts:
        if not f["user"]:             # what the user wrote themselves is theirs: never proposed by a rule
            by_node.setdefault(f["path"], []).append(f)
    for node, fs in by_node.items():
        fs = sorted(fs, key=lambda f: f["date"], reverse=True)       # newest first
        for a_i, a in enumerate(fs):
            if a["i"] in used:
                continue
            for b in fs[a_i + 1:]:
                if b["i"] in used or S.subject_of(a["text"]) != S.subject_of(b["text"]):
                    continue
                if S.says_known(b["text"], a["text"]) or S.paraphrase(b["text"], a["text"]) or S.extends(a["text"], b["text"]):
                    keep, drop = (b, a) if S.extends(b["text"], a["text"]) else (a, b)
                    out.append({"kind": "merge", "facts": [_ref(keep), _ref(drop)], "text": keep["text"],
                                "reason": "duplicate", "source": "rules"})
                    used |= {a["i"], b["i"]}
                    break
                if S.variant(a["text"], b["text"]) or S.replaces(a["text"], b["text"]) == "conflict":
                    out.append({"kind": "resolve", "facts": [_ref(a), _ref(b)], "text": a["text"],
                                "reason": "conflict", "source": "rules"})
                    used |= {a["i"], b["i"]}
                    break
    return out


def _parse(text: str) -> list[dict[str, Any]]:
    m = re.search(r"\{.*\}", text or "", re.S)
    try:
        d = json.loads(m.group(0)) if m else {}
    except ValueError:
        return []
    items = d.get("proposals") if isinstance(d, dict) else None
    return [x for x in items or [] if isinstance(x, dict)]


def model_proposals(facts: list[dict[str, Any]], complete: Callable[[str, str], tuple[str, dict[str, int]]],
                    today: str) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """One model call per CHUNK facts (sensitive facts included: the user reviews them; the model is the account's
    own). Returns validated proposals and the summed usage."""
    out: list[dict[str, Any]] = []
    usage = {"input": 0, "output": 0, "calls": 0}
    ordered = sorted(facts, key=lambda f: (f["path"], f["date"]))
    for start in range(0, len(ordered), CHUNK):
        chunk = ordered[start:start + CHUNK]
        ids = {f"f{k}": f for k, f in enumerate(chunk)}
        listing = "\n".join(f"[{k}] ({f['date']}, {f['path']}) {f['text']}" for k, f in ids.items())
        user = f"Today is {today}.\n\nSaved facts ([id] (day saved, node) fact):\n{listing}"
        try:
            text, u = complete(POLICY, user)
        except Exception as exc:  # noqa: BLE001 - a failed call leaves the rule proposals
            logger.warning("memory review: model call failed: %s", str(exc)[:200])
            continue
        usage["calls"] += 1
        usage["input"] += int(u.get("input", 0))
        usage["output"] += int(u.get("output", 0))
        for p in _parse(text):
            kind = str(p.get("kind") or "")
            refs = [ids[x] for x in (p.get("ids") or []) if isinstance(x, str) and x in ids]
            refs = list({id(r): r for r in refs}.values())
            new = " ".join(str(p.get("text") or "").split())
            reason = " ".join(str(p.get("reason") or "").split())[:200]
            if kind not in ("merge", "update", "remove") or not refs:
                continue
            if kind == "merge" and (len(refs) < 2 or not new):
                continue
            if kind in ("update", "remove") and len(refs) != 1:
                continue
            if kind == "update" and (not new or new == refs[0]["text"]):
                continue
            if new and (len(new) > S.FACT_MAX_CHARS or S.scan_secret(new)):
                continue
            if kind == "merge" and any(not (S.content_terms(r["text"]) & set().union(*(S.content_terms(o["text"])
                                                                                    for o in refs if o is not r)))
                                       for r in refs):
                continue    # facts with no word in common are not one thing said twice ("I love Ethiopian food" +
                            # "I never drink alcohol"): never merged
            if kind == "merge" and len({r["path"] for r in refs}) > 1:
                refs = [r for r in refs if r["path"] == refs[0]["path"]]
                if len(refs) < 2:
                    continue
            if kind == "remove" and tiering.SAFETY.search(refs[0]["text"]):
                continue    # an allergy or a condition that keeps the user safe leaves memory only by the user's own hand
            if kind in ("remove", "update") and (older := _older_rival(refs[0], facts)) is not None:
                # the model wants to drop or rewrite the NEWER of two facts that disagree (the user's current gym):
                # what the user can approve is keeping the newer one and archiving the older
                out.append({"kind": "resolve", "facts": [_ref(refs[0]), _ref(older)], "text": refs[0]["text"],
                            "reason": "conflict", "source": "model"})
                continue
            out.append({"kind": kind, "facts": [_ref(r) for r in refs], "text": new, "reason": reason,
                        "source": "model"})
    return out, usage


def _older_rival(f: dict[str, Any], facts: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """An older live fact about the same thing with another value ("My gym is Equinox" for "My gym is PureGym" saved
    later), by the store's word rules: then ``f`` is the current value and must not be removed or rewritten."""
    for g in sorted(facts, key=lambda g: g["date"], reverse=True):
        if g is f or g["i"] == f["i"] or g["date"] >= f["date"]:
            continue
        if S.subject_of(g["text"]) != S.subject_of(f["text"]):
            continue
        a, b = S.slot_of(f["text"]), S.slot_of(g["text"])
        if S.variant(f["text"], g["text"]) or S.replaces(f["text"], g["text"]) or (a and b and S.same_slot(a, b)):
            return g
        fa, fb = _frame(f["text"]), _frame(g["text"])
        if fa and fb and fa[0] == fb[0] and fa[1] != fb[1]:
            return g
    return None


_MY_X_IS = re.compile(r"(?i)^\s*(?:my|our)\s+((?:[\w'’-]+\s+){0,2}?[\w'’-]+)\s+(?:is|was)\s+(?:an?\s+|the\s+)?(.+?)\.?\s*$")


def _frame(text: str) -> Optional[tuple[str, str]]:
    """("gym", "puregym") for "My gym is PureGym": a one-value thing of the user's, not a relation they can have
    several of ("My friend is Ann" and "My friend is Bob" are both true)."""
    m = _MY_X_IS.match(text or "")
    if not m:
        return None
    key = m.group(1).lower()
    if key.split()[-1].rstrip("s") in S._RELATIONS or key.endswith("s"):
        return None
    return key, " ".join(m.group(2).lower().split())


def run(tree: Any, home: Path, complete: Optional[Callable[[str, str], tuple[str, dict[str, int]]]] = None,
        today: Optional[str] = None) -> dict[str, Any]:
    """Build a new review: rule proposals, then the model's (when ``complete`` is given), without overlaps (a fact is
    in at most one proposal), at most MAX_PROPOSALS. Saves it as the open review and marks the run's day."""
    today = today or tiering.today()
    facts = _live(tree, today)
    props = rule_proposals(facts)
    usage: dict[str, int] = {}
    if complete is not None and facts:
        extra, usage = model_proposals(facts, complete, today)
        props += extra
    seen: set[tuple[str, str]] = set()
    final = []
    for p in props:
        keys = {(f["path"], f["text"]) for f in p["facts"]}
        if keys & seen:
            continue
        seen |= keys
        final.append({**p, "id": uuid.uuid4().hex[:10], "status": "pending"})
        if len(final) >= MAX_PROPOSALS:
            break
    review = {"id": uuid.uuid4().hex[:12], "created": today, "facts": len(facts), "proposals": final,
              "model": bool(complete), "usage": usage}
    with _locked(home):
        st = load(home)
        st.update({"review": review, "last_run": today, "running": False})
        for k in ("snoozed_until", "running_since", "running_pid"):
            st.pop(k, None)
        save(home, st)
    return review


def set_running(home: Path, on: bool) -> bool:
    """Mark a review as running (False: done). Returns False when one is already running (a second start)."""
    with _locked(home):
        st = load(home)
        if on and running(st):
            return False
        st["running"] = on
        if on:
            st["running_since"], st["running_pid"] = time.time(), os.getpid()
        else:
            st.pop("running_since", None)
            st.pop("running_pid", None)
        save(home, st)
        return True


# --------------------------------------------------------------------------------------------- apply
def _still(tree: Any, ref: dict[str, Any]) -> bool:
    return tree.meta_of(ref["path"], ref["text"]) is not None


def apply(tree: Any, home: Path, approve: list[str], dismiss: Optional[list[str]] = None,
          today: Optional[str] = None) -> dict[str, Any]:
    """Carry out the approved proposal ids (and mark ``dismiss`` ids dismissed). Each proposal is re-checked: every
    fact it names must still be live with the same text, or it is skipped as ``changed``. Returns the review and the
    edits made (for the knowledge journal, so open chats learn about them)."""
    today = today or tiering.today()
    with _locked(home):
        if running(load(home)):
            # a new review is being built: it replaces this one when it lands, so approving now would act on a list
            # the user is about to lose sight of
            raise S.MemoryError("busy", "a memory review is running; apply when it is done")
        return _apply(tree, home, approve, dismiss, today)


def _apply(tree: Any, home: Path, approve: list[str], dismiss: Optional[list[str]], today: str) -> dict[str, Any]:
    st = load(home)
    review = st.get("review") or {}
    edits: list[dict[str, Any]] = []
    approve_set, dismiss_set = set(approve or []), set(dismiss or [])
    for p in review.get("proposals", []):
        if p.get("status") != "pending":
            continue
        if p["id"] in dismiss_set:
            p["status"] = "dismissed"
            continue
        if p["id"] not in approve_set:
            continue
        refs = p["facts"]
        if not all(_still(tree, r) for r in refs):
            p["status"], p["error"] = "failed", "changed"
            continue
        try:
            if p["kind"] in ("merge", "resolve"):
                keep = refs[0]
                if p["kind"] == "merge" and p.get("text") and p["text"] != keep["text"]:
                    tree.update(keep["path"], keep["text"], p["text"], source="user", today=today, exact=True)
                    tree.archive.add([{"id": "", "n": keep["path"], "f": keep["text"], "d": keep["date"], "src": "",
                                       "why": "merged", "by": p["text"], "keep": True}], today)
                    edits.append({"op": "fact_edit", "path": keep["path"], "text": keep["text"], "new": p["text"]})
                kept = p.get("text") or keep["text"]
                for r in refs[1:]:
                    tree.retire(r["path"], r["text"], why="merged" if p["kind"] == "merge" else "replaced", by=kept,
                                today=today, keep=True)
                    edits.append({"op": "fact_delete", "path": r["path"], "text": r["text"]})
            elif p["kind"] == "update":
                r = refs[0]
                tree.update(r["path"], r["text"], p["text"], source="user", today=today, exact=True)
                tree.archive.add([{"id": "", "n": r["path"], "f": r["text"], "d": r["date"], "src": "", "why": "review",
                                   "by": p["text"], "keep": True}], today)
                edits.append({"op": "fact_edit", "path": r["path"], "text": r["text"], "new": p["text"]})
            elif p["kind"] == "remove":
                r = refs[0]
                tree.retire(r["path"], r["text"], why="review", today=today, keep=True)
                edits.append({"op": "fact_delete", "path": r["path"], "text": r["text"]})
            p["status"] = "applied"
        except (S.MemoryError, OSError) as exc:
            p["status"], p["error"] = "failed", getattr(exc, "code", "io")
    st["review"] = review
    save(home, st)
    return {"review": review, "edits": edits}


def swap_resolve(home: Path, pid: str) -> dict[str, Any]:
    """For a ``resolve`` proposal: keep the other fact instead (the user says the older one is right)."""
    with _locked(home):
        st = load(home)
        for p in (st.get("review") or {}).get("proposals", []):
            if p["id"] == pid and p["kind"] == "resolve" and p.get("status") == "pending" and len(p["facts"]) == 2:
                p["facts"] = [p["facts"][1], p["facts"][0]]
                p["text"] = p["facts"][0]["text"]
                save(home, st)
                return {"ok": True, "proposal": p}
    raise S.MemoryError("not_found", "no open proposal with that id")
