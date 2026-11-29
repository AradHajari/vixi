"""User edits journal, tombstone scrubbing, and turn-note formatting for vixi-memory (PY-21)."""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

try:
    from . import textsearch
    from .store_io import _norm, atomic_write_text
except ImportError:
    import textsearch  # type: ignore
    from store_io import _norm, atomic_write_text  # type: ignore

EDITS_TTL = 7 * 86400

# ---------------------------------------------------------------------- edits the user made in the app
# The sidecar's user API (hermes_cloud/knowledge.py) appends one JSON line per change to
# ``<home>/.hermes-cloud/knowledge-edits.jsonl``; the provider turns the ones made after a chat began into a note on
# every later turn of that chat (its system prompt still holds the outline from when it started) and refuses to
# re-save what the user deleted there. Ops: fact_add, fact_edit {text,new}, fact_delete {text}, fact_move, node_edit,
# node_delete {facts}, node_move, merge, import, reset {facts}, undo_reset, skill_edit, skill_move, skill_delete,
# skill_revert, skill_lock, skill_unlock (path / to fields as named).
EDITS_FILE = "knowledge-edits.jsonl"
EDITS_KEEP = 400
NOTE_MAX_LINES = 14


def forget_after_rewind(home: Path, session_id: str, since: float | None = None) -> dict[str, Any]:
    """Undo what chat ``session_id`` saved in the turns its last rewind cut (rewind.py). Here so a process that loads
    only this module (the sidecar's knowledge.load_store) can call it right after a rewind; never raises."""
    try:
        from . import rewind
    except ImportError:  # loaded as a top-level module (tests)
        import rewind  # type: ignore
    return rewind.forget_after_rewind(home, session_id, since)


def edits_path(home: Path) -> Path:
    return Path(home) / ".hermes-cloud" / EDITS_FILE


_PLAIN: dict[float, dict[str, Any]] = {}   # in this process only: the words of recent deletes, for this process's turn notes


def _h(text: str, n: int = 12) -> str:
    import hashlib
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:n]


def fingerprint(text: str) -> dict[str, Any]:
    """What the journal keeps of a forgotten fact instead of its words (MEM-FORGET-RESIDUE): a hash of the normalised
    text and hashes of its search terms. Enough for is_forgotten, not readable."""
    return {"k": _h(_norm(text)), "t": sorted({_h(w, 8) for w in textsearch.analyze(text)})}


def _harden(e: dict[str, Any]) -> bool:
    """Replace the plain forgotten text in a journal entry by fingerprints. True when the entry changed."""
    changed = False
    if e.get("op") in ("fact_delete", "fact_edit") and "text" in e:
        e["fp"] = fingerprint(str(e.pop("text")))
        changed = True
    if e.get("op") in ("node_delete", "reset") and isinstance(e.get("facts"), list):
        e["fps"] = [fingerprint(str(x)) for x in e.pop("facts")]
        changed = True
    return changed


def append_edit(home: Path, entry: dict[str, Any]) -> None:
    import json
    p = edits_path(home)
    p.parent.mkdir(parents=True, exist_ok=True)
    entry = dict(entry)
    ts = time.time()
    plain = {k: entry[k] for k in ("text", "facts") if k in entry and entry.get("op") in ("fact_delete", "fact_edit", "node_delete", "reset")}
    if plain:
        _PLAIN[ts] = plain
        for k in sorted(_PLAIN)[:-50]:
            _PLAIN.pop(k, None)
    e = {"ts": ts, **entry}
    _harden(e)
    line = json.dumps(e, ensure_ascii=False)
    with open(p, "a", encoding="utf-8") as fh:
        fh.write(line + "\n")
    try:
        lines = p.read_text(encoding="utf-8").splitlines()
        trimmed = len(lines) > EDITS_KEEP and p.stat().st_size > 512_000
        if trimmed:
            lines = lines[-EDITS_KEEP:]
        lines, dirty = _scrub(lines, time.time() - EDITS_TTL)
        if trimmed or dirty:
            atomic_write_text(p, "\n".join(lines) + "\n")
    except OSError:
        pass


def _scrub(lines: list[str], before: float) -> tuple[list[str], bool]:
    """The journal never keeps the words of what the user deleted (fingerprints only; older plain entries are converted
    here). A replacement text ("new", an add) goes after EDITS_TTL, or at once when a later delete forgot it."""
    import json
    parsed: list[Any] = []
    for line in lines:
        try:
            parsed.append(json.loads(line))
        except ValueError:
            parsed.append(line)
    forgot: list[dict[str, Any]] = []
    for e in parsed:
        if isinstance(e, dict):
            if _harden(e):
                e["_dirty"] = True
            if e.get("fp"):
                forgot.append(e["fp"])
            forgot += [x for x in (e.get("fps") or []) if isinstance(x, dict)]
    out, dirty = [], False
    for line, e in zip(lines, parsed):
        if isinstance(e, dict):
            hit = e.pop("_dirty", False)
            old = float(e.get("ts") or 0) < before
            for k in ("text", "new"):
                if k in e:
                    if old or (forgot and is_forgotten(str(e[k]), forgot)):
                        e.pop(k, None)
                        e["scrubbed"] = True
                        hit = True
            if old and isinstance(e.get("facts"), list):
                e.pop("facts", None)
                e["scrubbed"] = True
                hit = True
            if hit:
                line, dirty = json.dumps(e, ensure_ascii=False), True
        out.append(line)
    return out, dirty


def edits_since(home: Path, since: float) -> list[dict[str, Any]]:
    import json
    p = edits_path(home)
    try:
        if p.stat().st_mtime < since:
            return []
        raw = p.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in raw:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if isinstance(e, dict) and float(e.get("ts") or 0) > since:
            out.append(e)
    return out


def forgotten_texts(edits: list[dict[str, Any]]) -> list[Any]:
    """What the user removed (deleted, replaced by an edit, under a deleted node, wiped by a reset not undone): fingerprints
    (see ``fingerprint``), or plain text for an entry written before fingerprints."""
    undone = {e.get("id") for e in edits if e.get("op") == "undo_reset"}
    out: list[Any] = []
    for e in edits:
        op = e.get("op")
        if op in ("fact_delete", "fact_edit"):
            if e.get("fp"):
                out.append(e["fp"])
            elif e.get("text"):
                out.append(str(e["text"]))
        elif op == "node_delete" or (op == "reset" and e.get("id") not in undone):
            out += [x for x in (e.get("fps") or []) if isinstance(x, dict)]
            out += [str(x) for x in (e.get("facts") or [])]
    return out


def is_forgotten(fact: str, forgotten: list[Any]) -> bool:
    """Same fact in other words counts: equal after normalising, one inside the other (plain entries only), or >= 80%
    shared terms. Fingerprint entries match on the hash of the text or of the term sets."""
    key = _norm(fact)
    terms = set(textsearch.analyze(fact))
    hterms = {_h(w, 8) for w in terms}
    hkey = _h(key)
    for old in forgotten:
        if isinstance(old, dict):
            if old.get("k") == hkey:
                return True
            t2 = set(old.get("t") or [])
            if hterms and t2 and len(hterms & t2) / len(hterms | t2) >= 0.8:
                return True
            continue
        k2 = _norm(old)
        if not k2:
            continue
        if key == k2 or (min(len(key), len(k2)) >= 12 and (key in k2 or k2 in key)):
            return True
        t2 = set(textsearch.analyze(old))
        if terms and t2 and len(terms & t2) / len(terms | t2) >= 0.8:
            return True
    return False


def _q(text: str, n: int = 160) -> str:
    text = " ".join(str(text).split())
    return '"' + (text if len(text) <= n else text[: n - 1] + "…") + '"'


SKILL_TEXT_MAX = 900


def _skill_text(home: Path | None, path: str) -> str:
    if home is None or not path:
        return ""
    try:
        text = (Path(home) / "skills" / path / "SKILL.md").read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ""
    body = text.split("\n---\n", 1)[1].strip() if text.startswith("---") and "\n---\n" in text else text.strip()
    return body if len(body) <= SKILL_TEXT_MAX else body[: SKILL_TEXT_MAX - 1] + "…"


_SKILL_CONTENT_OPS = ("skill_edit", "skill_revert", "skill_move", "skill_delete")


def _said(e: dict[str, Any], key: str, n: int = 160) -> str:
    """The words of a deleted fact when this process still has them (the journal itself keeps none)."""
    text = e.get(key) or (_PLAIN.get(e.get("ts")) or {}).get(key)
    return _q(text, n) if text else "a saved fact (its words are not kept; the current memory below is the truth)"


def edits_note(edits: list[dict[str, Any]], outline: str, home: Path | None = None) -> str:
    """The turn note for a chat that began before these edits (empty when there are none)."""
    if not edits:
        return ""
    lines: list[str] = []
    undone = {e.get("id") for e in edits if e.get("op") == "undo_reset"}
    for e in edits:
        op = e.get("op")
        if op == "fact_delete":
            lines.append(f"- Deleted {_said(e, 'text')}: it is no longer true or wanted. Do not use it, mention it or save it again.")
        elif op == "fact_edit":
            lines.append(f"- Corrected {_said(e, 'text', 100)} to {_q(e.get('new', '')) if e.get('new') else 'a new version'}: use the corrected version only.")
        elif op == "fact_add":
            lines.append(f"- Added {_q(e.get('text', ''))} ({e.get('path', '')}).")
        elif op == "node_delete":
            lines.append(f"- Deleted everything under {e.get('path', '')} ({len(e.get('facts') or e.get('fps') or [])} facts). Do not use or save those facts again.")
        elif op in ("node_move", "fact_move", "merge"):
            lines.append(f"- Reorganised: {e.get('path', '')} -> {e.get('to', '')}.")
        elif op == "reset" and e.get("id") not in undone:
            lines.append("- RESET: the user wiped all memory" + (" and every skill learned with them" if e.get("scope") == "memory+skills" else "")
                         + ". Treat them as a new user: do not use or repeat anything you knew or were told before the reset"
                         " (including earlier in this chat) and do not save it again unless they say it again.")
        elif op == "undo_reset":
            lines.append("- The user undid the reset: memory is restored (current memory below).")
        elif op == "import":
            lines.append(f"- Imported {e.get('facts', 0)} facts from a file.")
        elif op == "skill_delete":
            lines.append(f"- Deleted the skill {e.get('path', '')}: it no longer exists; do not follow it or recreate it.")
        elif op in ("skill_edit", "skill_revert"):
            path = e.get("path", "")
            later = any(x.get("path") == path and x.get("op") in _SKILL_CONTENT_OPS for x in edits[edits.index(e) + 1:])
            text = "" if later else _skill_text(home, path)
            lines.append(f"- {'Reverted' if op == 'skill_revert' else 'Edited'} the skill {path}. Follow this text from now on, "
                         "not an earlier version or what was said about it earlier in this chat"
                         + (f":\n  ---\n  " + text.replace("\n", "\n  ") + "\n  ---" if text else " (skill_find(path=...) shows it)."))
        elif op == "skill_move":
            lines.append(f"- Moved the skill {e.get('path', '')} to {e.get('to', '')}.")
        elif op == "skill_lock":
            lines.append(f"- Locked the skill {e.get('path', '')}: follow it as written; you can't change it (skill_edit, file "
                         "writes and the terminal refuse). Tell the user what you would change instead.")
        elif op == "skill_unlock":
            lines.append(f"- Unlocked the skill {e.get('path', '')}: you may improve it again.")
    if not lines:
        return ""
    if len(lines) > NOTE_MAX_LINES:
        lines = lines[-NOTE_MAX_LINES:]
    return ("The user changed what you remember in the Vixi app after this chat began. This overrides the memory "
            "outline in your instructions and anything said earlier in this chat:\n" + "\n".join(lines)
            + "\nCurrent memory:\n" + (outline or "(nothing remembered)"))
