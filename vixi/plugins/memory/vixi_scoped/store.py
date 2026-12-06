"""The scoped store: one JSON document per profile, ``$HERMES_HOME/vixi_scoped/store.json``.

Shape (``version`` 1)::

    scopes:    {id: {id, kind, name, aliases, match: {remotes, paths, platforms, tools}, created, updated,
                     last_active, archived}}
    facts:     {id: {id, scope, text, kind, created, updated, source_session, origin, sensitivity,
                     until, pinned, hits, last_hit, status}}            status: active | archived
    notes:     {scope id: {text, updated, session}}                    "where we left off"
    proposals: {id: {id, action, scope, text, kind, sensitivity, origin, created, session, builtin_entry}}
    seen_builtin: [sha1 of MEMORY.md entries already looked at]

Every write is lock -> re-read -> mutate -> atomic replace (temp file + rename), so the dashboard, a
gateway and a CLI on the same profile never drop each other's writes. Text that enters a prompt goes
through upstream's strict threat scan first, as MEMORY.md entries do.
"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import os
import re
import secrets
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone, UTC
from pathlib import Path
from typing import Any, Iterator, Optional

from .scopes import KINDS, parse_scope_ref, scope_id, slugify

logger = logging.getLogger(__name__)

VERSION = 1
DIRNAME = "vixi_scoped"
MAX_FACT_CHARS = 600
MAX_NOTE_CHARS = 900  # ~200 tokens
MAX_PROPOSALS = 200

DEFAULT_SETTINGS: dict[str, Any] = {
    # Per-turn injection budget (tokens, chars/4) across every scope that activates.
    "inject_budget_tokens": 700,
    # Active facts a scope keeps; past it the least useful unpinned fact is archived (never deleted).
    "max_facts_per_scope": 40,
    # Session-end extraction: a left-off note per scope worked on, plus new scoped facts (one aux call).
    "extract_on_session_end": True,
    # Automatic writes (session-end facts, MEMORY.md entries that belong to a scope) wait for approval.
    "review_writes": False,
    # A MEMORY.md entry that names one scope moves there without asking (removed from MEMORY.md).
    "auto_move_builtin": False,
    # Lexical matching only by default; embeddings re-rank when this is on and a local model is installed.
    "embeddings": False,
}

try:  # POSIX
    import fcntl  # type: ignore
except ImportError:  # pragma: no cover - Windows
    fcntl = None  # type: ignore
try:
    import msvcrt  # type: ignore
except ImportError:
    msvcrt = None  # type: ignore


class StoreError(ValueError):
    """A refused write: the message is safe to show to the model and the person."""


def now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat()


def parse_until(value: Any) -> Optional[str]:
    """``"30d"`` / ``"12h"`` / ``"2027-01-31"`` / ISO -> ISO timestamp (UTC); falsy -> None."""
    if value in (None, "", False):
        return None
    text = str(value).strip().lower()
    m = re.fullmatch(r"(\d+)\s*([dhw])", text)
    if m:
        n, unit = int(m.group(1)), m.group(2)
        delta = {"d": timedelta(days=n), "h": timedelta(hours=n), "w": timedelta(weeks=n)}[unit]
        return (datetime.now(UTC) + delta).replace(microsecond=0).isoformat()
    try:
        parsed = datetime.fromisoformat(text.replace("z", "+00:00"))
    except ValueError as exc:
        raise StoreError(f"'until' must be like 30d, 12h or 2027-01-31, not {value!r}") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.replace(microsecond=0).isoformat()


def is_expired(fact: dict[str, Any], at: Optional[datetime] = None) -> bool:
    until = fact.get("until")
    if not until:
        return False
    try:
        return datetime.fromisoformat(until) <= (at or datetime.now(UTC))
    except ValueError:
        return False


_NORM_RE = re.compile(r"[^a-z0-9]+")


def normalize_text(text: str) -> str:
    return _NORM_RE.sub(" ", (text or "").lower()).strip()


def similar(a: str, b: str) -> bool:
    """Same fact said twice: identical once normalized, one containing the other, or >= 75% word overlap."""
    na, nb = normalize_text(a), normalize_text(b)
    if not na or not nb:
        return False
    if na == nb or (min(len(na), len(nb)) >= 24 and (na in nb or nb in na)):
        return True
    wa, wb = set(na.split()), set(nb.split())
    return len(wa & wb) / max(1, len(wa | wb)) >= 0.75


def entry_hash(text: str) -> str:
    return hashlib.sha1(normalize_text(text).encode("utf-8")).hexdigest()[:16]


def threat_error(text: str) -> Optional[str]:
    """Upstream's strict scan (the one MEMORY.md writes use); None when clean."""
    from approval.threat_patterns import first_threat_message  # upstream always ships it; never skip the scan

    return first_threat_message(text, scope="strict")


def empty_document() -> dict[str, Any]:
    return {"version": VERSION, "scopes": {}, "facts": {}, "notes": {}, "proposals": {}, "seen_builtin": []}


def _new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(5)}"


class ScopedStore:
    """File-backed store bound to one profile directory (``hermes_home``) for its whole life."""

    def __init__(self, hermes_home: str | Path) -> None:
        self.home = Path(hermes_home)
        self.dir = self.home / DIRNAME
        self.path = self.dir / "store.json"
        self.settings_path = self.dir / "settings.json"
        self._cache: Optional[tuple[tuple[int, int], dict[str, Any]]] = None
        self._lock = threading.RLock()

    # -- files ---------------------------------------------------------------------------------------

    def _ensure_dir(self) -> None:
        try:
            from hermes_constants import mkdir_under_hermes_home

            mkdir_under_hermes_home(self.dir)
        except (OSError, ValueError):  # a store outside the Hermes home (tests, exports): a plain mkdir
            self.dir.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def _file_lock(self) -> Iterator[None]:
        self._ensure_dir()
        lock_path = self.dir / "store.lock"
        flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(lock_path, flags, 0o600)
        try:
            if fcntl is not None:
                fcntl.flock(fd, fcntl.LOCK_EX)
            elif msvcrt is not None:  # pragma: no cover - Windows
                msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
            yield
        finally:
            try:
                if fcntl is not None:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                elif msvcrt is not None:  # pragma: no cover
                    os.lseek(fd, 0, 0)
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
            finally:
                os.close(fd)

    def _stat_key(self) -> Optional[tuple[int, int]]:
        try:
            st = self.path.stat()
        except OSError:
            return None
        return st.st_mtime_ns, st.st_size

    def _load_disk(self) -> dict[str, Any]:
        try:
            raw = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return empty_document()
        try:
            data = json.loads(raw)
        except ValueError:
            # Never overwrite what we cannot read: keep a copy, start fresh beside it.
            backup = self.path.with_name(f"store.corrupt-{datetime.now().strftime('%Y%m%d%H%M%S')}.json")
            try:
                backup.write_text(raw, encoding="utf-8")
            except OSError:
                pass
            logger.warning("vixi_scoped: %s was unreadable; kept a copy at %s", self.path, backup)
            return empty_document()
        doc = empty_document()
        if isinstance(data, dict):
            for key in ("scopes", "facts", "notes", "proposals"):
                if isinstance(data.get(key), dict):
                    doc[key] = data[key]
            if isinstance(data.get("seen_builtin"), list):
                doc["seen_builtin"] = [str(h) for h in data["seen_builtin"]][-2000:]
        return doc

    def read(self) -> dict[str, Any]:
        """The current document (cached on mtime/size). Callers must not mutate it."""
        with self._lock:
            key = self._stat_key()
            if self._cache is not None and key is not None and self._cache[0] == key:
                return self._cache[1]
            data = self._load_disk()
            if key is not None:
                self._cache = (key, data)
            return data

    @contextmanager
    def transaction(self) -> Iterator[dict[str, Any]]:
        """Lock, re-read, yield a mutable copy, then write it atomically (unless the block raised)."""
        with self._lock, self._file_lock():
            data = copy.deepcopy(self._load_disk())
            yield data
            from utils import atomic_write_text

            atomic_write_text(self.path, json.dumps(data, ensure_ascii=False, indent=1, sort_keys=True),
                              tmp_prefix=".vixi_scoped_")
            try:
                os.chmod(self.path, 0o600)
            except OSError:
                pass
            self._cache = None

    # -- settings ------------------------------------------------------------------------------------

    def settings(self) -> dict[str, Any]:
        merged = dict(DEFAULT_SETTINGS)
        try:
            stored = json.loads(self.settings_path.read_text(encoding="utf-8"))
            if isinstance(stored, dict):
                merged.update({k: v for k, v in stored.items() if k in DEFAULT_SETTINGS})
        except (OSError, ValueError):
            pass
        return merged

    def save_settings(self, values: dict[str, Any]) -> dict[str, Any]:
        current = self.settings()
        for key, value in (values or {}).items():
            if key not in DEFAULT_SETTINGS or value is None:
                continue
            default = DEFAULT_SETTINGS[key]
            if isinstance(default, bool):
                current[key] = value if isinstance(value, bool) else str(value).lower() in ("1", "true", "yes", "on")
            elif isinstance(default, int):
                try:
                    current[key] = max(1, int(value))
                except (TypeError, ValueError) as exc:
                    raise StoreError(f"{key} must be a whole number") from exc
        with self._lock, self._file_lock():
            from utils import atomic_write_text

            atomic_write_text(self.settings_path, json.dumps(current, indent=1, sort_keys=True), tmp_prefix=".vixi_scoped_")
        return current

    # -- scopes --------------------------------------------------------------------------------------

    @staticmethod
    def find_scope(data: dict[str, Any], ref: str) -> Optional[dict[str, Any]]:
        """A scope by id, ``kind:name``, name or alias (case-insensitive); archived ones included."""
        ref = (ref or "").strip()
        if not ref:
            return None
        scopes = data.get("scopes", {})
        if ref in scopes:
            return scopes[ref]
        kind, name = parse_scope_ref(ref)
        if kind and scope_id(kind, name) in scopes:
            return scopes[scope_id(kind, name)]
        wanted = name.strip().lower()
        for scope in scopes.values():
            if kind and scope.get("kind") != kind:
                continue
            names = [scope.get("name", "")] + list(scope.get("aliases") or [])
            if any(wanted == str(n).strip().lower() for n in names if n):
                return scope
        return None

    @staticmethod
    def _make_scope(kind: str, name: str, *, sid: Optional[str] = None, **match: Any) -> dict[str, Any]:
        if kind not in KINDS:
            raise StoreError(f"scope kind must be one of {', '.join(KINDS)}")
        if not slugify(name):
            raise StoreError("scope name is empty")
        stamp = now_iso()
        return {
            "id": sid or scope_id(kind, name), "kind": kind, "name": name.strip()[:80], "aliases": [],
            "match": {"remotes": list(match.get("remotes") or []), "paths": list(match.get("paths") or []),
                      "platforms": list(match.get("platforms") or []), "tools": list(match.get("tools") or [])},
            "created": stamp, "updated": stamp, "last_active": None, "archived": False,
        }

    def ensure_scope_in(self, data: dict[str, Any], ref: str, *, default_kind: str = "topic",
                        repo: Optional[dict[str, str]] = None) -> dict[str, Any]:
        """Find or create the scope *ref* names inside an open transaction. ``repo`` (from
        :func:`scopes.repo_for_cwd`) gives a new repo scope its remote and path to match on."""
        found = self.find_scope(data, ref)
        if found is not None:
            if found.get("archived"):
                found["archived"] = False
                found["updated"] = now_iso()
            return found
        kind, name = parse_scope_ref(ref)
        kind = kind or default_kind
        if repo and kind == "repo":
            scope = self._make_scope("repo", repo["name"], sid=repo["id"],
                                     remotes=[repo["remote"]] if repo.get("remote") else [],
                                     paths=[] if repo.get("remote") else [repo["root"]])
            if name and name.lower() != repo["name"].lower() and not name.startswith(("github.com", "gitlab.com")):
                scope["aliases"].append(name)
        else:
            scope = self._make_scope(kind, name)
            if kind == "app":
                scope["match"]["tools"].append(slugify(name).replace("-", "_"))
        data["scopes"][scope["id"]] = scope
        return scope

    def update_scope(self, sid: str, *, name: Optional[str] = None, aliases: Optional[list[str]] = None,
                     match: Optional[dict[str, list[str]]] = None, archived: Optional[bool] = None) -> dict[str, Any]:
        with self.transaction() as data:
            scope = data["scopes"].get(sid)
            if scope is None:
                raise StoreError(f"no scope {sid!r}")
            if name is not None and name.strip():
                scope["name"] = name.strip()[:80]
            if aliases is not None:
                scope["aliases"] = sorted({a.strip()[:80] for a in aliases if isinstance(a, str) and a.strip()})
            if match is not None:
                for key in ("remotes", "paths", "platforms", "tools"):
                    if isinstance(match.get(key), list):
                        scope["match"][key] = [str(v).strip() for v in match[key] if str(v).strip()]
            if archived is not None:
                scope["archived"] = bool(archived)
            scope["updated"] = now_iso()
            return copy.deepcopy(scope)

    def mark_active(self, scope_ids: list[str]) -> None:
        if not scope_ids:
            return
        with self.transaction() as data:
            stamp = now_iso()
            for sid in scope_ids:
                if sid in data["scopes"]:
                    data["scopes"][sid]["last_active"] = stamp

    # -- facts ---------------------------------------------------------------------------------------

    @staticmethod
    def active_facts(data: dict[str, Any], sid: str) -> list[dict[str, Any]]:
        return [f for f in data.get("facts", {}).values()
                if f.get("scope") == sid and f.get("status", "active") == "active" and not is_expired(f)]

    def _clean_text(self, text: str, *, limit: int = MAX_FACT_CHARS) -> str:
        text = " ".join((text or "").split())
        if not text:
            raise StoreError("text is empty")
        if len(text) > limit:
            raise StoreError(f"keep a fact under {limit} characters (one fact per entry)")
        if err := threat_error(text):
            raise StoreError(err)
        return text

    def add_fact_in(self, data: dict[str, Any], scope: dict[str, Any], text: str, *, kind: str = "fact",
                    sensitivity: str = "normal", until: Any = None, pinned: bool = False,
                    source_session: str = "", origin: str = "tool", cap: int = 40) -> tuple[dict[str, Any], str]:
        """Add inside an open transaction; ``(fact, "added" | "merged" | "exists")``. A near-duplicate
        in the same scope is merged (newer wording wins) instead of stored twice."""
        text = self._clean_text(text)
        sensitivity = "sensitive" if str(sensitivity).lower() == "sensitive" else "normal"
        until_iso = parse_until(until)
        stamp = now_iso()
        for fact in self.active_facts(data, scope["id"]):
            if similar(fact["text"], text):
                if normalize_text(fact["text"]) == normalize_text(text) and not until_iso and not pinned:
                    return fact, "exists"
                fact.update(text=text, updated=stamp)
                if sensitivity == "sensitive":
                    fact["sensitivity"] = "sensitive"
                if until_iso:
                    fact["until"] = until_iso
                if pinned:
                    fact["pinned"] = True
                return fact, "merged"
        fact = {
            "id": _new_id("f"), "scope": scope["id"], "text": text, "kind": kind if kind in (
                "instruction", "preference", "fact") else "fact",
            "created": stamp, "updated": stamp, "source_session": source_session or "", "origin": origin,
            "sensitivity": sensitivity, "until": until_iso, "pinned": bool(pinned), "hits": 0, "last_hit": None,
            "status": "active",
        }
        data["facts"][fact["id"]] = fact
        scope["updated"] = stamp
        self._enforce_cap(data, scope["id"], cap)
        return fact, "added"

    @staticmethod
    def _enforce_cap(data: dict[str, Any], sid: str, cap: int) -> list[str]:
        """Archive the least useful unpinned facts past *cap* (lowest hits, then oldest use)."""
        active = ScopedStore.active_facts(data, sid)
        over = len(active) - max(1, int(cap))
        if over <= 0:
            return []
        candidates = sorted((f for f in active if not f.get("pinned")),
                            key=lambda f: (f.get("hits", 0), f.get("last_hit") or f.get("updated") or ""))
        archived = []
        for fact in candidates[:over]:
            fact["status"] = "archived"
            fact["archived_reason"] = "cap"
            archived.append(fact["id"])
        return archived

    def add_fact(self, scope_ref: str, text: str, *, repo: Optional[dict[str, str]] = None, **kw: Any
                 ) -> tuple[dict[str, Any], str, dict[str, Any]]:
        cap = int(self.settings().get("max_facts_per_scope") or 40)
        with self.transaction() as data:
            scope = self.ensure_scope_in(data, scope_ref, repo=repo)
            fact, status = self.add_fact_in(data, scope, text, cap=cap, **kw)
            return copy.deepcopy(fact), status, copy.deepcopy(scope)

    def update_fact(self, fid: str, **changes: Any) -> dict[str, Any]:
        """Edit text / pin / until / sensitivity / status / scope of one fact."""
        with self.transaction() as data:
            fact = data["facts"].get(fid)
            if fact is None:
                raise StoreError(f"no fact {fid!r}")
            if changes.get("text") is not None:
                fact["text"] = self._clean_text(changes["text"])
            if changes.get("pinned") is not None:
                fact["pinned"] = bool(changes["pinned"])
            if "until" in changes and changes["until"] is not ...:
                fact["until"] = parse_until(changes["until"])
            if changes.get("sensitivity") is not None:
                fact["sensitivity"] = "sensitive" if changes["sensitivity"] == "sensitive" else "normal"
            if changes.get("status") in ("active", "archived"):
                fact["status"] = changes["status"]
                fact.pop("archived_reason", None)
            if changes.get("scope"):
                scope = self.ensure_scope_in(data, str(changes["scope"]))
                fact["scope"] = scope["id"]
            fact["updated"] = now_iso()
            return copy.deepcopy(fact)

    def forget(self, fid: str) -> dict[str, Any]:
        """Archive (restorable from the Memory screen); a forgotten fact is never injected again."""
        return self.update_fact(fid, status="archived")

    def delete_fact(self, fid: str) -> None:
        with self.transaction() as data:
            if data["facts"].pop(fid, None) is None:
                raise StoreError(f"no fact {fid!r}")

    def record_hits(self, fact_ids: list[str]) -> None:
        if not fact_ids:
            return
        with self.transaction() as data:
            stamp = now_iso()
            for fid in fact_ids:
                fact = data["facts"].get(fid)
                if fact:
                    fact["hits"] = int(fact.get("hits") or 0) + 1
                    fact["last_hit"] = stamp

    def sweep_expired(self) -> int:
        """Archive facts whose ``until`` passed (they are already skipped at read time)."""
        data = self.read()
        expired = [f["id"] for f in data["facts"].values() if f.get("status") == "active" and is_expired(f)]
        if not expired:
            return 0
        with self.transaction() as data:
            for fid in expired:
                if fid in data["facts"]:
                    data["facts"][fid]["status"] = "archived"
                    data["facts"][fid]["archived_reason"] = "expired"
        return len(expired)

    # -- notes ---------------------------------------------------------------------------------------

    def set_note(self, scope_ref: str, text: str, *, session: str = "", repo: Optional[dict[str, str]] = None) -> dict[str, Any]:
        text = (text or "").strip()
        if len(text) > MAX_NOTE_CHARS:
            text = text[: MAX_NOTE_CHARS - 1].rstrip() + "…"
        if not text:
            raise StoreError("note is empty")
        if err := threat_error(text):
            raise StoreError(err)
        with self.transaction() as data:
            scope = self.ensure_scope_in(data, scope_ref, repo=repo)
            note = {"text": text, "updated": now_iso(), "session": session}
            data["notes"][scope["id"]] = note
            return {"scope": scope["id"], **note}

    def clear_note(self, sid: str) -> None:
        with self.transaction() as data:
            data["notes"].pop(sid, None)

    # -- proposals (approval queue) ------------------------------------------------------------------

    def propose(self, *, action: str, scope: str, text: str, kind: str = "fact", sensitivity: str = "normal",
                origin: str = "", session: str = "", builtin_entry: Optional[str] = None) -> Optional[dict[str, Any]]:
        text = " ".join((text or "").split())
        if not text or threat_error(text):
            return None
        with self.transaction() as data:
            for existing in data["proposals"].values():
                if existing.get("scope") == scope and similar(existing.get("text", ""), text):
                    return None
            target = self.find_scope(data, scope)
            if target is not None and any(similar(f["text"], text) for f in self.active_facts(data, target["id"])):
                return None
            proposal = {"id": _new_id("p"), "action": action, "scope": scope, "text": text[:MAX_FACT_CHARS],
                        "kind": kind, "sensitivity": sensitivity, "origin": origin, "created": now_iso(),
                        "session": session, "builtin_entry": builtin_entry}
            data["proposals"][proposal["id"]] = proposal
            if len(data["proposals"]) > MAX_PROPOSALS:
                for old in sorted(data["proposals"].values(), key=lambda p: p["created"])[:-MAX_PROPOSALS]:
                    data["proposals"].pop(old["id"], None)
            return copy.deepcopy(proposal)

    def resolve_proposal(self, pid: str, approve: bool, *, scope: Optional[str] = None,
                         text: Optional[str] = None) -> dict[str, Any]:
        """Approve (apply; a ``move`` also removes the entry from MEMORY.md) or reject one proposal."""
        cap = int(self.settings().get("max_facts_per_scope") or 40)
        builtin_entry = None
        with self.transaction() as data:
            proposal = data["proposals"].pop(pid, None)
            if proposal is None:
                raise StoreError(f"no proposal {pid!r}")
            if not approve:
                return {"rejected": pid}
            target = self.ensure_scope_in(data, scope or proposal["scope"])
            fact, status = self.add_fact_in(data, target, text or proposal["text"], kind=proposal.get("kind", "fact"),
                                            sensitivity=proposal.get("sensitivity", "normal"),
                                            source_session=proposal.get("session", ""),
                                            origin=proposal.get("origin") or "approved", cap=cap)
            if proposal.get("action") == "move":
                builtin_entry = proposal.get("builtin_entry")
            result = {"approved": pid, "fact": copy.deepcopy(fact), "status": status}
        if builtin_entry:
            result["builtin_removed"] = remove_builtin_entry(builtin_entry)
        return result

    # -- builtin MEMORY.md bookkeeping ---------------------------------------------------------------

    def unseen_builtin(self, entries: list[str]) -> list[str]:
        seen = set(self.read().get("seen_builtin") or [])
        return [e for e in entries if entry_hash(e) not in seen]

    def mark_builtin_seen(self, entries: list[str]) -> None:
        if not entries:
            return
        with self.transaction() as data:
            seen = list(data.get("seen_builtin") or [])
            known = set(seen)
            seen.extend(h for h in (entry_hash(e) for e in entries) if h not in known)
            data["seen_builtin"] = seen[-2000:]

    # -- export / import -----------------------------------------------------------------------------

    def export(self) -> dict[str, Any]:
        data = copy.deepcopy(self.read())
        data.pop("seen_builtin", None)
        data["exported"] = now_iso()
        return data

    def import_document(self, doc: dict[str, Any]) -> dict[str, int]:
        """Merge an export: scopes by id, facts by id (or as new facts when the id is taken by other text)."""
        if not isinstance(doc, dict):
            raise StoreError("not a scoped memory export")
        counts = {"scopes": 0, "facts": 0, "notes": 0}
        with self.transaction() as data:
            for sid, scope in (doc.get("scopes") or {}).items():
                if isinstance(scope, dict) and sid not in data["scopes"] and scope.get("kind") in KINDS:
                    data["scopes"][sid] = scope
                    counts["scopes"] += 1
            for fid, fact in (doc.get("facts") or {}).items():
                if not isinstance(fact, dict) or fact.get("scope") not in data["scopes"]:
                    continue
                text = str(fact.get("text") or "")
                if not text or threat_error(text):
                    continue
                if any(similar(f["text"], text) for f in self.active_facts(data, fact["scope"])):
                    continue
                new_id = fid if fid not in data["facts"] else _new_id("f")
                data["facts"][new_id] = {**fact, "id": new_id}
                counts["facts"] += 1
            for sid, note in (doc.get("notes") or {}).items():
                if sid in data["scopes"] and isinstance(note, dict) and sid not in data["notes"]:
                    data["notes"][sid] = note
                    counts["notes"] += 1
        return counts


def remove_builtin_entry(entry: str) -> bool:
    """Remove one MEMORY.md entry through upstream's own store (lock, re-read, atomic write)."""
    try:
        from tools.memory_tool import load_on_disk_store

        result = load_on_disk_store().remove("memory", entry)
        return bool(result.get("success"))
    except (OSError, ValueError, RuntimeError) as exc:  # pragma: no cover - logged, the fact is already in its scope
        logger.warning("vixi_scoped: could not remove the moved entry from MEMORY.md: %s", exc)
        return False


def read_builtin_entries(hermes_home: Path) -> list[str]:
    """MEMORY.md entries as upstream parses them (read-only)."""
    try:
        from tools.memory_tool_store import MemoryStore

        return MemoryStore._read_file(Path(hermes_home) / "memories" / "MEMORY.md")
    except (OSError, ValueError):
        logger.debug("vixi_scoped: MEMORY.md is unreadable", exc_info=True)
        return []
