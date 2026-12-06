"""Vixi scoped memory: facts that belong to one repository, project, person, app or topic, loaded only
when a conversation turns to that scope, plus a "where we left off" note per scope.

Runs beside upstream's built-in MEMORY.md / USER.md (which stay the always-on core profile; nothing of
upstream's memory code is replaced). What it adds to a request:

* System prompt (frozen per session, so the prompt cache holds): a short paragraph telling the agent
  when to use ``scoped_memory`` and a one-line index of known scopes.
* Each turn, through ``prefetch`` (upstream places it in the user turn, after the cache breakpoint):
  the facts of the scopes this turn activates, once per session; later turns add only what changed.
  Sensitive facts never appear in shared (group/channel) chats.

Discovered beside upstream's bundled memory providers (``plugins/memory/__init__.py``, listed in
``vixi/UPSTREAM-EDITS.md``). Select it with ``memory.provider: vixi_scoped``. The desktop's Memory screen
talks to ``dashboard/plugin_api.py`` (``/api/plugins/vixi_scoped/*``).
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from datetime import datetime, timezone, UTC
from importlib import import_module
from pathlib import Path
from typing import Any, Optional

from agent.memory_provider import MemoryProvider, RecallStatus

store_mod = import_module(f"{__package__}.store")
scopes_mod = import_module(f"{__package__}.scopes")
matcher_mod = import_module(f"{__package__}.matcher")
extract_mod = import_module(f"{__package__}.extract")

ScopedStore = store_mod.ScopedStore
StoreError = store_mod.StoreError

logger = logging.getLogger(__name__)

PROVIDER_NAME = "vixi_scoped"
SHARED_CHAT_TYPES = frozenset({"group", "supergroup", "channel", "thread", "forum", "public", "guild"})
_HASHTAG_RE = re.compile(r"(?<![\w&])#([A-Za-z][\w-]{1,40})")
_INDEX_SCOPES = 12

TOOL_SCHEMA: dict[str, Any] = {
    "name": "scoped_memory",
    "description": (
        "Save, change or forget a fact that applies only within one scope (a repository, project, person, "
        "app/connector or topic). Scoped facts load automatically when the conversation turns to that scope "
        "and never into unrelated chats, so use this, not `memory`, for per-project instructions (build, test, "
        "deploy steps), one person's preferences, an app's quirks. 'list' shows scopes, or one scope's facts "
        "with their ids."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["add", "update", "forget", "list"]},
            "scope": {"type": "string", "description": (
                "'current' (this repository or the scope in play), a known scope name, or kind:name with "
                "kind repo|project|person|app|topic.")},
            "text": {"type": "string", "description": "One self-contained fact (add, update)."},
            "id": {"type": "string", "description": "Fact id from list (update, forget)."},
            "sensitive": {"type": "boolean", "description": "Private detail: never shown in group chats."},
            "until": {"type": "string", "description": "Expiry, e.g. 30d or 2027-01-31."},
            "pin": {"type": "boolean", "description": "Always load first for this scope."},
        },
        "required": ["action"],
    },
}


def _age(iso: Optional[str]) -> str:
    if not iso:
        return ""
    try:
        delta = datetime.now(UTC) - datetime.fromisoformat(iso)
    except ValueError:
        return ""
    days = delta.days
    if days >= 2:
        return f"{days} days ago"
    if days == 1:
        return "yesterday"
    hours = delta.seconds // 3600
    return f"{hours}h ago" if hours >= 1 else "just now"


class _SessionState:
    __slots__ = ("authors", "extracted", "injected", "noted", "scopes", "tools")

    def __init__(self) -> None:
        self.injected: dict[str, str] = {}  # fact id -> its "updated" when injected
        self.noted: set[str] = set()  # scope ids whose left-off note was shown
        self.scopes: list[str] = []  # strongly activated scope ids, in order
        self.tools: tuple[str, ...] = ()  # tools the previous turn used
        self.authors: tuple[str, ...] = ()
        self.extracted = False


class VixiScopedMemoryProvider(MemoryProvider):
    """Scoped facts + left-off notes; see the module docstring."""

    def __init__(self) -> None:
        self._store: Optional[Any] = None
        self._matcher = matcher_mod.Matcher()
        self._lock = threading.RLock()
        self._sessions: dict[str, _SessionState] = {}
        self._session_id = ""
        self._platform = ""
        self._shared = False
        self._writes = True
        self._cwd = ""
        self._resumed = False
        self._prompt_block: Optional[str] = None
        self._last_recall: Optional[RecallStatus] = None
        self._pending_hits: list[str] = []
        self._pending_active: set[str] = set()
        self._builtin_stat: Optional[tuple[int, int]] = None
        self._llm = None  # tests and the eval inject a callable(system, user) -> str
        self._semantic = None

    # -- identity -------------------------------------------------------------------------------------

    @property
    def name(self) -> str:
        return PROVIDER_NAME

    def is_available(self) -> bool:
        return True

    @property
    def store(self) -> Any:
        if self._store is None:
            from hermes_constants import get_hermes_home

            self._store = ScopedStore(get_hermes_home())
        return self._store

    # -- lifecycle ------------------------------------------------------------------------------------

    def initialize(self, session_id: str, **kwargs: Any) -> None:
        home = kwargs.get("hermes_home")
        if not home:
            from hermes_constants import get_hermes_home

            home = str(get_hermes_home())
        self._store = ScopedStore(home)
        self._session_id = session_id or ""
        self._platform = str(kwargs.get("platform") or "")
        chat_type = str(kwargs.get("chat_type") or "").lower()
        self._shared = chat_type in SHARED_CHAT_TYPES
        self._writes = str(kwargs.get("agent_context") or "primary") == "primary"
        self._cwd = str(kwargs.get("cwd") or "")
        self._resumed = bool(kwargs.get("resumed"))
        if kwargs.get("user_name"):
            self._state(self._session_id).authors = (str(kwargs["user_name"]),)
        try:
            self.store.sweep_expired()
        except (OSError, ValueError) as exc:  # the store's file or its JSON (StoreError is a ValueError)
            logger.debug("vixi_scoped: expiry sweep failed: %s", exc)
        self._prompt_block = None

    def _state(self, session_id: str = "") -> _SessionState:
        sid = session_id or self._session_id
        with self._lock:
            state = self._sessions.get(sid)
            if state is None:
                state = self._sessions[sid] = _SessionState()
            return state

    def _settings(self) -> dict[str, Any]:
        return self.store.settings()

    def _current_cwd(self) -> str:
        cwd = ""
        try:
            from agent.runtime_cwd import resolve_context_cwd

            resolved = resolve_context_cwd()
            cwd = str(resolved) if resolved else ""
        except (OSError, ValueError):  # an unreadable or vanished directory: fall back to the session's cwd
            cwd = ""
        return cwd or self._cwd

    def _current_repo(self) -> Optional[dict[str, str]]:
        return scopes_mod.repo_for_cwd(self._current_cwd())

    # -- system prompt (static per session) -----------------------------------------------------------

    def system_prompt_block(self) -> str:
        if self._prompt_block is not None:
            return self._prompt_block
        data = self.store.read()
        live = [s for s in data.get("scopes", {}).values() if not s.get("archived")]
        live.sort(key=lambda s: (s.get("last_active") or s.get("updated") or ""), reverse=True)
        by_kind: dict[str, list[str]] = {}
        for scope in live[:_INDEX_SCOPES]:
            by_kind.setdefault(scope.get("kind", "topic"), []).append(scope.get("name") or scope["id"])
        plural = {"repo": "repos", "project": "projects", "person": "people", "app": "apps", "topic": "topics"}
        index = "; ".join(f"{plural.get(kind, kind)}: {', '.join(names)}" for kind, names in sorted(by_kind.items()))
        more = f"; {len(live) - _INDEX_SCOPES} more" if len(live) > _INDEX_SCOPES else ""
        block = (
            "## Scoped memory\n"
            "Facts for one repository, project, person, app or topic live in scoped memory and appear in "
            "<memory-context> (with where work was left off) when the conversation turns to that scope. Save "
            "those with `scoped_memory`; `memory`/`user` are for what applies everywhere."
        )
        if index:
            block += f"\nScopes — {index}{more}."
        self._prompt_block = block
        return block

    # -- recall ---------------------------------------------------------------------------------------

    def _signals(self, query: str, state: _SessionState) -> Any:
        cwd = self._current_cwd()
        try:
            cwd = str(Path(cwd).expanduser().resolve()) if cwd else ""
        except (OSError, RuntimeError):
            pass
        return matcher_mod.TurnSignals(
            query=" ".join([query or "", *state.authors]), repo=scopes_mod.repo_for_cwd(cwd), cwd=cwd,
            platform=self._platform, tools=state.tools, topics=tuple(_HASHTAG_RE.findall(query or "")),
            recent=tuple(state.scopes),
        )

    def prefetch(self, query: str, *, session_id: str = "") -> str:
        self._last_recall = None
        try:
            text, count = self._render_recall(query, session_id)
        except (OSError, ValueError) as exc:
            logger.warning("vixi_scoped: recall failed: %s", exc)
            return ""
        if count:
            self._last_recall = RecallStatus(provider_label="Scoped memory", count=count)
        return text

    def _render_recall(self, query: str, session_id: str) -> tuple[str, int]:
        data = self.store.read()
        if not data.get("scopes"):
            return "", 0
        state = self._state(session_id)
        acts = self._matcher.activate(data, self._signals(query, state))
        if not acts:
            return "", 0
        settings = self._settings()
        budget = max(200, int(settings.get("inject_budget_tokens") or 700) * 4)
        used = 0
        blocks: list[str] = []
        shown: list[tuple[str, str]] = []
        notes_shown: list[str] = []
        for act in acts:
            scope = data["scopes"].get(act.scope_id)
            if scope is None:
                continue
            facts = [f for f in ScopedStore.active_facts(data, act.scope_id)
                     if not (self._shared and f.get("sensitivity") == "sensitive")]
            if act.strong:
                facts.sort(key=lambda f: (not f.get("pinned"), -act.fact_scores.get(f["id"], 0.0),
                                          f.get("kind") not in ("instruction", "preference"),
                                          -int(f.get("hits") or 0), f.get("created") or ""))
            else:
                facts = sorted((f for f in facts if f["id"] in act.fact_scores),
                               key=lambda f: -act.fact_scores[f["id"]])
            # (line, fact or None for the note)
            lines: list[tuple[str, Optional[dict[str, Any]]]] = []
            note = data.get("notes", {}).get(act.scope_id) if act.strong else None
            if note and act.scope_id not in state.noted and not self._shared:
                lines.append((f"Where we left off ({_age(note.get('updated'))}): {note.get('text', '')}", None))
            lines += [(f"- {f['text']}", f) for f in facts if state.injected.get(f["id"]) != f.get("updated")]
            if not lines:
                continue
            label = scope.get("name") or act.scope_id
            header = f"[{act.scope_id}" + (f" · {label}" if label.lower() != act.scope_id.split(':', 1)[-1] else "") \
                + f" — {', '.join(act.reasons)}]"
            room = budget - used - len(header) - 1
            kept: list[str] = []
            for line, fact in lines:
                if len(line) + 1 > room:
                    break  # by priority: what does not fit waits for a turn with room
                kept.append(line)
                room -= len(line) + 1
                if fact is None:
                    notes_shown.append(act.scope_id)
                else:
                    shown.append((fact["id"], fact.get("updated") or ""))
            if not kept:
                continue
            blocks.append("\n".join([header, *kept]))
            used += len(blocks[-1]) + 1
        if not blocks:
            return "", 0
        with self._lock:
            for fid, updated in shown:
                state.injected[fid] = updated
            state.noted.update(notes_shown)
            for act in acts:
                if act.strong and act.scope_id not in state.scopes:
                    state.scopes.append(act.scope_id)
                if act.strong:
                    self._pending_active.add(act.scope_id)
            self._pending_hits.extend(fid for fid, _ in shown)
        text = "Scoped memory (applies within the named scope only):\n" + "\n".join(blocks)
        return text, len(shown) + len(notes_shown)

    def recall_status(self) -> Optional[RecallStatus]:
        return self._last_recall

    def _flush_pending(self) -> None:
        with self._lock:
            hits, self._pending_hits = self._pending_hits, []
            active, self._pending_active = sorted(self._pending_active), set()
        if not (hits or active):
            return
        try:
            with self.store.transaction() as data:
                stamp = store_mod.now_iso()
                for fid in hits:
                    fact = data["facts"].get(fid)
                    if fact:
                        fact["hits"] = int(fact.get("hits") or 0) + 1
                        fact["last_hit"] = stamp
                for sid in active:
                    if sid in data["scopes"]:
                        data["scopes"][sid]["last_active"] = stamp
        except (OSError, ValueError, KeyError) as exc:  # the store file, its JSON, or a hand-edited record
            logger.debug("vixi_scoped: could not record hits: %s", exc)

    # -- turn hooks -----------------------------------------------------------------------------------

    def on_turn_start(self, turn_number: int, message: str, **kwargs: Any) -> None:
        if kwargs.get("author_name") and not kwargs.get("author_is_bot"):
            self._state().authors = (str(kwargs["author_name"]),)
        if self._writes:
            self._observe_builtin()

    def sync_turn(self, user_content: str, assistant_content: str, *, session_id: str = "",
                  messages: Optional[list[dict[str, Any]]] = None) -> None:
        state = self._state(session_id)
        tools: list[str] = []
        for msg in reversed(messages or []):
            if msg.get("role") == "user":
                break
            for call in msg.get("tool_calls") or []:
                name = (call.get("function") or {}).get("name") if isinstance(call, dict) else None
                if name:
                    tools.append(str(name).lower())
        state.tools = tuple(dict.fromkeys(tools))
        self._flush_pending()

    # -- tool -----------------------------------------------------------------------------------------

    def get_tool_schemas(self) -> list[dict[str, Any]]:
        return [TOOL_SCHEMA]

    def handle_tool_call(self, tool_name: str, args: dict[str, Any], **kwargs: Any) -> str:
        if tool_name != "scoped_memory":
            return json.dumps({"success": False, "error": f"unknown tool {tool_name}"})
        try:
            return json.dumps({"success": True, **self._tool(args or {})}, ensure_ascii=False)
        except StoreError as exc:
            return json.dumps({"success": False, "error": str(exc)}, ensure_ascii=False)
        except Exception as exc:  # pragma: no cover - logged; the model gets a plain refusal
            logger.warning("vixi_scoped: tool call failed: %s", exc, exc_info=True)
            return json.dumps({"success": False, "error": "scoped memory is unavailable right now"})

    def _resolve_scope_ref(self, ref: str) -> tuple[str, Optional[dict[str, str]]]:
        """``(scope ref, repo info)``; ``current`` -> this repository, else the scope last in play."""
        repo = self._current_repo()
        ref = (ref or "").strip()
        if ref.lower() in ("", "current", "this", "here", "this repo", "this project"):
            if repo:
                return repo["id"], repo
            if self._state().scopes:
                return self._state().scopes[-1], None
            raise StoreError("no current scope here: name one, e.g. project:website or person:Sam")
        if repo and ref.lower() in (repo["id"], f"repo:{repo['name'].lower()}", repo["name"].lower()):
            return repo["id"], repo
        return ref, None

    def _tool(self, args: dict[str, Any]) -> dict[str, Any]:
        action = str(args.get("action") or "").lower()
        if action == "list":
            return self._tool_list(args.get("scope"))
        if action == "add":
            ref, repo = self._resolve_scope_ref(str(args.get("scope") or ""))
            fact, status, scope = self.store.add_fact(
                ref, str(args.get("text") or ""), repo=repo,
                sensitivity="sensitive" if args.get("sensitive") else "normal", until=args.get("until"),
                pinned=bool(args.get("pin")), source_session=self._session_id, origin="tool",
                kind=_guess_kind(str(args.get("text") or "")))
            self._state().injected[fact["id"]] = fact.get("updated") or ""
            return {"status": status, "scope": scope["id"], "fact": _public_fact(fact)}
        if action in ("update", "forget"):
            fid = str(args.get("id") or "").strip() or self._find_fact_id(args)
            if action == "forget":
                fact = self.store.forget(fid)
                return {"status": "forgotten", "fact": _public_fact(fact)}
            changes: dict[str, Any] = {}
            if args.get("text"):
                changes["text"] = str(args["text"])
            if "pin" in args:
                changes["pinned"] = bool(args["pin"])
            if "sensitive" in args:
                changes["sensitivity"] = "sensitive" if args["sensitive"] else "normal"
            if "until" in args:
                changes["until"] = args.get("until") or None
            fact = self.store.update_fact(fid, **changes)
            self._state().injected[fact["id"]] = fact.get("updated") or ""
            return {"status": "updated", "fact": _public_fact(fact)}
        raise StoreError("action must be add, update, forget or list")

    def _find_fact_id(self, args: dict[str, Any]) -> str:
        text = str(args.get("text") or "").strip()
        if not text:
            raise StoreError("give the fact's id (from list) or its text")
        data = self.store.read()
        ref = str(args.get("scope") or "").strip()
        scope = None
        if ref:
            ref, _repo = self._resolve_scope_ref(ref)
            scope = ScopedStore.find_scope(data, ref)
        pool = [f for f in data["facts"].values() if f.get("status", "active") == "active"
                and (scope is None or f.get("scope") == scope["id"])]
        wanted = store_mod.normalize_text(text)
        matches = [f for f in pool if wanted and (wanted in store_mod.normalize_text(f["text"])
                                                  or store_mod.similar(f["text"], text))]
        if len(matches) != 1:
            raise StoreError("no single fact matches that text; use list to get its id" if not matches
                             else "several facts match; use list and pass the id")
        return matches[0]["id"]

    def _tool_list(self, ref: Any) -> dict[str, Any]:
        data = self.store.read()
        if not ref:
            rows = []
            for scope in sorted(data["scopes"].values(), key=lambda s: s.get("last_active") or s.get("updated") or "",
                                reverse=True)[:50]:
                if scope.get("archived"):
                    continue
                rows.append({"scope": scope["id"], "name": scope.get("name"),
                             "facts": len(ScopedStore.active_facts(data, scope["id"])),
                             "left_off": scope["id"] in data.get("notes", {})})
            return {"scopes": rows}
        ref, _repo = self._resolve_scope_ref(str(ref))
        scope = ScopedStore.find_scope(data, ref)
        if scope is None:
            return {"scope": ref, "facts": [], "note": "no such scope yet"}
        facts = [_public_fact(f) for f in ScopedStore.active_facts(data, scope["id"])
                 if not (self._shared and f.get("sensitivity") == "sensitive")]
        note = data.get("notes", {}).get(scope["id"])
        return {"scope": scope["id"], "name": scope.get("name"), "aliases": scope.get("aliases") or [],
                "facts": facts, "left_off": note.get("text") if note and not self._shared else None}

    # -- writes the agent did not make with scoped_memory --------------------------------------------

    def on_memory_write(self, action: str, target: str, content: str,
                        metadata: Optional[dict[str, Any]] = None) -> None:
        if not self._writes or target != "memory" or action not in ("add", "replace") or not content:
            return
        self._route_builtin_entries([content], origin=str((metadata or {}).get("write_origin") or "memory_tool"))

    def _observe_builtin(self) -> None:
        """New MEMORY.md entries (e.g. upstream's background review, which mirrors to no provider)."""
        path = Path(self.store.home) / "memories" / "MEMORY.md"
        try:
            st = path.stat()
            key = (st.st_mtime_ns, st.st_size)
        except OSError:
            return
        if key == self._builtin_stat:
            return
        self._builtin_stat = key
        entries = store_mod.read_builtin_entries(self.store.home)
        unseen = self.store.unseen_builtin(entries)
        if unseen:
            self._route_builtin_entries(unseen, origin="memory_file")

    def _route_builtin_entries(self, entries: list[str], *, origin: str) -> None:
        try:
            data = self.store.read()
            repo = self._current_repo()
            settings = self._settings()
            for entry in entries:
                target = extract_mod.classify_entry(entry, data, repo)
                if not target:
                    continue
                if settings.get("auto_move_builtin") and not settings.get("review_writes"):
                    self.store.add_fact(target, entry, repo=repo if target == (repo or {}).get("id") else None,
                                        origin=f"moved:{origin}", source_session=self._session_id,
                                        kind=_guess_kind(entry))
                    store_mod.remove_builtin_entry(entry)
                else:
                    self.store.propose(action="move", scope=target, text=entry, kind=_guess_kind(entry),
                                       origin=origin, session=self._session_id, builtin_entry=entry)
            self.store.mark_builtin_seen(entries)
        except (OSError, ValueError) as exc:
            logger.debug("vixi_scoped: could not route MEMORY.md entries: %s", exc)

    # -- session boundaries ---------------------------------------------------------------------------

    def on_session_end(self, messages: list[dict[str, Any]]) -> None:
        self._flush_pending()
        state = self._state()
        if not self._writes or state.extracted or not messages:
            return
        settings = self._settings()
        if not settings.get("extract_on_session_end", True):
            return
        state.extracted = True
        repo = self._current_repo()
        session_scopes = list(state.scopes)
        if repo and repo["id"] not in session_scopes:
            session_scopes.insert(0, repo["id"])
        data = self.store.read()
        known = [f["text"] for sid in session_scopes for f in ScopedStore.active_facts(data, sid)]
        result = extract_mod.extract_session(messages, scopes=data.get("scopes", {}), session_scopes=session_scopes,
                                             known_facts=known, llm=self._llm)
        self.apply_extraction(result, repo=repo)

    def apply_extraction(self, result: dict[str, list[dict[str, Any]]], *, repo: Optional[dict[str, str]] = None) -> None:
        settings = self._settings()
        for note in (result.get("notes") or [])[:3]:
            try:
                ref = note["scope"]
                use_repo = repo if repo and ref in (repo["id"], f"repo:{repo['name'].lower()}") else None
                self.store.set_note(use_repo["id"] if use_repo else ref, note["text"], session=self._session_id,
                                    repo=use_repo)
            except (StoreError, KeyError) as exc:
                logger.debug("vixi_scoped: note skipped: %s", exc)
        for fact in result.get("facts") or []:
            try:
                ref = fact["scope"]
                use_repo = repo if repo and ref in (repo["id"], f"repo:{repo['name'].lower()}") else None
                ref = use_repo["id"] if use_repo else ref
                sensitivity = "sensitive" if fact.get("sensitive") else "normal"
                if settings.get("review_writes"):
                    self.store.propose(action="add", scope=ref, text=fact["text"], kind=fact.get("kind", "fact"),
                                       sensitivity=sensitivity, origin="session_end", session=self._session_id)
                else:
                    self.store.add_fact(ref, fact["text"], repo=use_repo, kind=fact.get("kind", "fact"),
                                        sensitivity=sensitivity, source_session=self._session_id,
                                        origin="session_end")
            except (StoreError, KeyError) as exc:
                logger.debug("vixi_scoped: extracted fact skipped: %s", exc)

    def on_session_switch(self, new_session_id: str, *, parent_session_id: str = "", reset: bool = False,
                          rewound: bool = False, **kwargs: Any) -> None:
        old = self._session_id
        self._session_id = new_session_id or old
        with self._lock:
            if reset or rewound:
                self._sessions.pop(self._session_id, None)
            elif old and old != self._session_id and old in self._sessions and self._session_id not in self._sessions:
                # /branch and /resume keep the transcript (and what it already shows).
                carried = self._sessions[old]
                fresh = self._state(self._session_id)
                fresh.injected, fresh.noted, fresh.scopes = dict(carried.injected), set(carried.noted), list(carried.scopes)

    def on_pre_compress(self, messages: list[dict[str, Any]]) -> str:
        # Compaction drops the turns that carried earlier recall: let the next turn bring the scope back.
        with self._lock:
            state = self._state()
            state.injected.clear()
            state.noted.clear()
        return ""

    def shutdown(self) -> None:
        self._flush_pending()

    # -- setup ----------------------------------------------------------------------------------------

    def get_config_schema(self) -> list[dict[str, Any]]:
        return [
            {"key": "inject_budget_tokens", "type": "integer", "default": 700, "minimum": 100, "maximum": 4000,
             "description": "Most tokens scoped memory adds to one turn"},
            {"key": "max_facts_per_scope", "type": "integer", "default": 40, "minimum": 5, "maximum": 500,
             "description": "Active facts one scope keeps (older, unused ones are archived)"},
            {"key": "extract_on_session_end", "type": "boolean", "default": True,
             "description": "Write a where-we-left-off note and new scoped facts when a session ends"},
            {"key": "review_writes", "type": "boolean", "default": False,
             "description": "Hold automatic writes for your approval on the Memory screen"},
            {"key": "auto_move_builtin", "type": "boolean", "default": False,
             "description": "Move MEMORY.md entries that name one scope into it without asking"},
        ]

    def save_config(self, values: dict[str, Any], hermes_home: str) -> None:
        ScopedStore(hermes_home).save_settings(values)


def _guess_kind(text: str) -> str:
    lowered = (text or "").lower()
    if re.search(r"\b(always|never|must|use|run|don't|do not|should|before|after)\b", lowered):
        return "instruction"
    if re.search(r"\b(prefer|prefers|likes?|dislikes?|wants?|hates?)\b", lowered):
        return "preference"
    return "fact"


def _public_fact(fact: dict[str, Any]) -> dict[str, Any]:
    out = {"id": fact["id"], "scope": fact.get("scope"), "text": fact.get("text")}
    for key in ("pinned", "until"):
        if fact.get(key):
            out[key] = fact[key]
    if fact.get("sensitivity") == "sensitive":
        out["sensitive"] = True
    return out


def register(ctx: Any) -> None:
    """Plugin entry point: one new provider per load (the manager binds it to one profile)."""
    ctx.register_memory_provider(VixiScopedMemoryProvider())
