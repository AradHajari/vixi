"""Vixi's context handling inside upstream's compactor (patch p32; docs/handoffs/context/DESIGN.md CTX-1..CTX-6, CON-2).

Installed at ``agent/vixi_context.py``. p32 calls into this module from a few seams in ``agent/context_compressor.py``,
``agent/context_compressor_window.py``, ``agent/conversation_compression.py`` and ``run_agent.py``. Every entry point fails
soft: on any error it returns the value that leaves upstream exactly as it was.

- Model-family triggers (CTX-2): ``compression.vixi_model_threshold_tokens`` ({model substring: tokens}, longest key wins)
  caps the compaction trigger next to the global ``compression.threshold_tokens``; the lower one wins.
- Canonical tool content (CTX-1): the compaction window is planned on a pruned copy whose tool results are one-line stubs,
  and both the inline summary and the background (``prepare_ahead``) pass summarised that copy. ``stash_canonical`` keeps
  each tool result's full text (from the live list, or the archived twin in state.db when the live row is already a
  prune / demotion stub); ``canonical_turns`` hands the summariser and the anchor index that text, images left out.
- Summariser input (CTX-1, banners): ``summary_record`` bounds each record (a helper's ``delegate_task`` result keeps
  12,000 chars, an ``[ASYNC DELEGATION BATCH COMPLETE`` row keeps every helper's section) and marks Vixi's machine rows as
  not the user's words. The cut says it is in the summariser's copy only, and the rules tell the summariser that the
  assistant read every result in full, so what it extracted or wrote down is carried as established, not "unverified".
- Summary quality across repeated compactions (CTX-3): the verbatim user quotes and the anchor index are cumulative (the
  previous summary's sections are merged, newest first, not dropped when the new summary lacks them), machine rows are
  never quoted as the user, the pinned plan / live-state blocks are stripped from quotes, the auto focus no longer tells
  the summariser to omit other topics, the summariser is told that the latest value wins, and the deterministic fallback
  keeps the previous summary in full.
- Head-preserving prune stubs (CTX-6): a pruned tool result keeps its first ~600 chars and how to get the rest back, and is
  still recognised as a stub so later passes never re-summarise it. It says the full result was read when it arrived
  and that what was concluded from it stands (the bare head read as "the read returned only the first lines").
- Durable plan (CTX-4): ``todo_from_db`` restores the todo list from state.db when compaction archived its tool rows.
- Live state (CTX-5): the bound ``live_state(session_id)`` is pinned next to the plan at compaction commit.
- Task digest (CON-2): the bound ``task_digest(messages, session_id)`` (vixi-memory) reaches the summary prompt on both the
  inline and the background path, without upstream's memory-provider gate that turns ``prepare_ahead`` off.

Bindings: plugins call :func:`bind` at load (``live_state`` from the hermes-cloud plugin's context_state, ``task_digest``
and ``preferences_brief`` from vixi-memory). The machine-row prefixes mirror ``hermes_cloud.activity.system_turn_prefixes``
and the plugin's ``title_prompt.MACHINE_PREFIXES`` (the gateway cannot import the sidecar package); a test keeps the three
in sync.
"""
from __future__ import annotations

import json
import logging
import re
import threading
from collections import OrderedDict
from typing import Any, Callable, Optional

log = logging.getLogger("agent.vixi_context")

_BOUND: dict[str, Callable[..., Any]] = {}


def bind(name: str, fn: Callable[..., Any]) -> None:
    """Register a plugin callable: ``live_state(session_id) -> str``, ``task_digest(messages, session_id) -> str``,
    ``preferences_brief() -> str``."""
    if callable(fn):
        _BOUND[name] = fn


def _call(name: str, *args: Any, default: Any = "") -> Any:
    fn = _BOUND.get(name)
    if fn is None:
        return default
    try:
        return fn(*args)
    except Exception:  # noqa: BLE001 - a plugin bug must never break compaction
        log.warning("vixi_context: bound %s failed", name, exc_info=True)
        return default


# ------------------------------------------------------------------------------------------------ machine rows
#: hermes_cloud.delegation.PROMPT: the turn the sidecar starts to merge finished background helpers.
MERGE_PROMPT = ("The background subagents you started have finished; their results are in the message above. "
                "Now give the user the final, merged answer to what they asked.")
#: Openers of the user rows Vixi, upstream's delegation and control write into a person's chat (mirror of
#: hermes_cloud.activity.system_turn_prefixes() and hermes_plugin/title_prompt.MACHINE_PREFIXES).
MACHINE_PREFIXES = ("[VIXI WAKE]", "[VIXI RESUME]", "[VIXI BACKGROUND]", "[ASYNC DELEGATION ", "[Vixi automation",
                    "[Message from another of your chats", MERGE_PROMPT.split(";", 1)[0] + ";")
#: Control's workflow-step / teammate tasks: one of these openers AND the mark (activity.TASK_OPENERS / TASK_MARK).
TASK_OPENERS = ("New task", "You haven't reported the result of task")
TASK_MARK = "report_to_owner"
#: display_kind values of rows the person never typed (upstream internal events, hidden scaffolding).
MACHINE_DISPLAY_KINDS = frozenset({"internal_notification", "hidden"})
BANNER = "[ASYNC DELEGATION BATCH COMPLETE"


def is_machine_text(text: Any) -> bool:
    """A 'user' message Vixi, upstream or control wrote, not the person (same rule as activity.is_machine_text)."""
    if not isinstance(text, str):
        return False
    t = text.lstrip()
    return t.startswith(MACHINE_PREFIXES) or (t.startswith(TASK_OPENERS) and TASK_MARK in t)


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        out = []
        for part in content:
            if isinstance(part, str):
                out.append(part)
            elif isinstance(part, dict) and part.get("type") in ("text", "input_text"):
                out.append(str(part.get("text") or ""))
        return "\n".join(out)
    return "" if content is None else str(content)


def is_machine_row(msg: Any) -> bool:
    """A user-role row that carries no words of the person."""
    if not isinstance(msg, dict) or msg.get("role") != "user":
        return False
    return msg.get("display_kind") in MACHINE_DISPLAY_KINDS or is_machine_text(_text(msg.get("content")))


# ------------------------------------------------------------------------------------------------ pinned blocks
TODO_HEADER = "[Your active task list was preserved across context compression]"
LIVE_HEADER = "[Live state at compaction — what is still running for this chat]"
_PINNED = (TODO_HEADER, LIVE_HEADER)


def strip_pinned(text: str) -> str:
    """A real user row minus the plan / live-state blocks compaction appended to it (state, not the person's words)."""
    if not isinstance(text, str):
        return text
    cut = min((i for i in (text.find(h) for h in _PINNED) if i >= 0), default=-1)
    return text if cut < 0 else text[:cut].rstrip()


# ------------------------------------------------------------------------------------------------ CTX-2 triggers
_OVERRIDE_CACHE: tuple[str, int, int, dict[str, int]] = ("", -1, -1, {})


def _session_compaction_override(session_id: str) -> Optional[int]:
    """Per-chat compaction override saved by Vixi ($HERMES_HOME/.hermes-cloud/compaction_overrides.json), mtime-cached."""
    global _OVERRIDE_CACHE
    if not session_id:
        return None
    try:
        import os
        from pathlib import Path
        path = Path(os.environ.get("HERMES_HOME", os.path.expanduser("~/.hermes"))) / ".hermes-cloud" / "compaction_overrides.json"
        sp = str(path)
        try:
            st = path.stat()
        except OSError:
            if _OVERRIDE_CACHE[0] == sp:
                _OVERRIDE_CACHE = (sp, -1, -1, {})
            return None
        if _OVERRIDE_CACHE[0] == sp and _OVERRIDE_CACHE[1] == st.st_mtime_ns and _OVERRIDE_CACHE[2] == st.st_size:
            return _OVERRIDE_CACHE[3].get(session_id)
        raw = json.loads(path.read_text(encoding="utf-8"))
        parsed = {str(k): v for k, v in raw.items()
                  if isinstance(v, int) and not isinstance(v, bool) and 100_000 <= v <= 800_000} if isinstance(raw, dict) else {}
        _OVERRIDE_CACHE = (sp, st.st_mtime_ns, st.st_size, parsed)
        return parsed.get(session_id)
    except Exception:  # noqa: BLE001
        return None


def model_threshold_cap(cap: Optional[int], model: str, session_id: str = "") -> Optional[int]:
    """Effective compaction cap: per-chat override when set (replaces default), else min(global, model family)."""
    override = _session_compaction_override(session_id)
    if override is not None:
        return override
    try:
        from hermes_cli.config import load_config_readonly
        table = (load_config_readonly().get("compression") or {}).get("vixi_model_threshold_tokens")
    except Exception:  # noqa: BLE001
        return cap
    return apply_model_cap(cap, model, table)


def apply_model_cap(cap: Optional[int], model: str, table: Any) -> Optional[int]:
    if not isinstance(table, dict) or not model:
        return cap
    name = str(model).lower()
    hits = [(len(str(k)), v) for k, v in table.items() if str(k).lower() in name]
    if not hits:
        return cap
    try:
        family = int(max(hits, key=lambda h: h[0])[1])
    except (TypeError, ValueError):
        return cap
    if family <= 0:
        return cap
    return min(cap, family) if isinstance(cap, int) and cap > 0 else family


# ------------------------------------------------------------------------------------------------ CTX-1 canonical tool content
_DUPLICATE_PREFIX = "[Duplicate tool output"
_CLEARED = "[Old tool output cleared to save context space]"


_UNREAD_EXCERPT = " — the full output was demoted unread; "


def is_stub(content: Any) -> bool:
    """A tool result the prune / demotion / dedupe passes already replaced (its full text is elsewhere)."""
    if not isinstance(content, str):
        return False
    if content == _CLEARED or content.startswith(_DUPLICATE_PREFIX) or content.startswith("[screenshot removed"):
        return True
    if content.startswith("[") and _UNREAD_EXCERPT in content[:600]:   # upstream's unread head/tail excerpt (#137105)
        return True
    try:
        from agent.context_compressor import _is_summary_stub
        if _is_summary_stub(content):
            return True
    except Exception:  # noqa: BLE001
        pass
    return is_vixi_stub(content)


def _flat(content: Any) -> Any:
    """Text of a tool result with image payloads replaced by labels (the summariser never gets base64 back)."""
    if isinstance(content, dict) and content.get("_multimodal"):
        content = content.get("content")
    if not isinstance(content, list):
        return content
    out = []
    for part in content:
        if isinstance(part, str):
            out.append(part)
        elif isinstance(part, dict):
            kind = part.get("type")
            if kind in ("text", "input_text"):
                out.append(str(part.get("text") or ""))
            elif kind in ("image_url", "input_image", "image"):
                out.append("[image]")
            else:
                out.append(f"[{kind or 'attachment'}]")
    return "\n".join(out)


def _read_holder(db: Any) -> Any:
    """Something with ``_read_ctx()`` for raw state.db reads: an old SessionDB, or the store holder behind the agent's
    storage-interface handle (``open_persistence``: ``persistence.messages._store.holder()``). None when neither."""
    if hasattr(db, "_read_ctx"):
        return db
    try:
        return db.messages._store.holder()
    except Exception:  # noqa: BLE001 - another backend: no raw reads
        return None


def _archived_twins(db: Any, session_id: str, call_ids: list[str]) -> dict[str, str]:
    """call id -> the longest full (non-stub) copy of that tool result in this session's lineage.

    Any row counts, not only ``compacted = 1`` ones: an in-place compaction re-inserts the carried tail and leaves the
    originals ``active = 0, compacted = 0``, while the carried copies (stubbed by the prune pass) are what the next
    compaction archives. Filtering on ``compacted`` found only those stubs, so the second compaction's summariser saw
    every carried read as a 600-char head and wrote that the assistant had read only the start of those files."""
    if db is None or not session_id or not call_ids:
        return {}
    db = _read_holder(db)
    if db is None:
        return {}
    try:
        if hasattr(db, "_resume_lineage_ids"):
            sids = db._resume_lineage_ids(session_id)
        else:  # the storage-interface holder: a module-level helper
            from persistence.sqlite.conversation._store.messages import _resume_lineage_ids
            sids = _resume_lineage_ids(db, session_id)
    except Exception:  # noqa: BLE001
        sids = [session_id]
    out: dict[str, str] = {}
    try:
        with db._read_ctx() as conn:
            for i in range(0, len(call_ids), 200):
                chunk = call_ids[i:i + 200]
                rows = conn.execute(
                    f"SELECT tool_call_id, content FROM messages WHERE session_id IN ({','.join('?' * len(sids))}) "
                    f"AND role = 'tool' AND tool_call_id IN ({','.join('?' * len(chunk))})",
                    (*sids, *chunk)).fetchall()
                for row in rows:
                    cid, content = row[0], row[1]
                    if isinstance(content, str) and not is_stub(content) and len(content) > len(out.get(cid, "")):
                        out[cid] = content
    except Exception:  # noqa: BLE001 - no twin: the stub stays
        log.debug("vixi_context: archived twin lookup failed", exc_info=True)
    return out


def stash_canonical(compressor: Any, messages: list[dict[str, Any]]) -> None:
    """Remember every tool result's full text before the window is planned on a pruned copy (both compress() and the
    prepared pass call _plan_compaction_window; the prepared worker is a shallow copy, so it carries the stash)."""
    by_id: dict[str, Any] = {}
    stubs: list[str] = []
    for m in messages or ():
        if not isinstance(m, dict) or m.get("role") != "tool":
            continue
        cid = str(m.get("tool_call_id") or "")
        if not cid:
            continue
        content = m.get("content")
        by_id[cid] = content
        if is_stub(content):
            stubs.append(cid)
    if stubs:
        by_id.update(_archived_twins(getattr(compressor, "_session_db", None), getattr(compressor, "_session_id", ""), stubs))
    compressor._vixi_canon = {"by_id": by_id, "messages": messages, "before": head_quotes(messages)}


def tool_names(turns: list[dict[str, Any]]) -> dict[str, tuple[str, str]]:
    """call id -> (tool name, raw args) for the assistant tool calls in ``turns``."""
    out: dict[str, tuple[str, str]] = {}
    for m in turns or ():
        if not isinstance(m, dict) or m.get("role") != "assistant":
            continue
        for tc in m.get("tool_calls") or ():
            fn = tc.get("function") if isinstance(tc, dict) else getattr(tc, "function", None)
            cid = tc.get("id") if isinstance(tc, dict) else getattr(tc, "id", "")
            if isinstance(fn, dict):
                name, args = fn.get("name") or "", fn.get("arguments") or ""
            else:
                name, args = getattr(fn, "name", "") or "", getattr(fn, "arguments", "") or ""
            if cid:
                out[str(cid)] = (str(name), args if isinstance(args, str) else json.dumps(args, default=str))
    return out


def canonical_turns(compressor: Any, turns: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """``turns`` with each pruned tool result swapped back to its full text (images as labels). Rows are copied, never
    mutated: the turns are the window of the live transcript."""
    try:
        canon = getattr(compressor, "_vixi_canon", None) or {}
        by_id = canon.get("by_id") or {}
        missing = [str(m.get("tool_call_id")) for m in turns if isinstance(m, dict) and m.get("role") == "tool"
                   and is_stub(m.get("content")) and str(m.get("tool_call_id") or "") not in by_id]
        if missing and getattr(compressor, "_session_db", None) is not None:
            by_id = {**by_id, **_archived_twins(compressor._session_db, getattr(compressor, "_session_id", ""), missing)}
        out = []
        for m in turns:
            if not isinstance(m, dict) or m.get("role") != "tool":
                out.append(m)
                continue
            cur = m.get("content")
            full = by_id.get(str(m.get("tool_call_id") or ""))
            new = cur
            if (full is not None and full is not cur and not (isinstance(cur, str) and cur.startswith(_DUPLICATE_PREFIX))
                    and not is_stub(full)):
                flat_full, flat_cur = _flat(full), _flat(cur)
                if is_stub(cur) or len(_text(flat_full)) > len(_text(flat_cur)):
                    new = flat_full
            elif isinstance(cur, (list, dict)):
                new = _flat(cur)
            out.append(m if new is cur else {**m, "content": new})
        compressor._vixi_tool_cap = tool_cap(out)
        return out
    except Exception:  # noqa: BLE001
        log.warning("vixi_context: canonical_turns failed; summarising the pruned copy", exc_info=True)
        return turns


SUMMARY_INPUT_TARGET = 150_000   # upstream samples (drops whole records) past 160K chars of summariser input
TOOL_CAP_MAX = 6_000             # upstream's per-record cap (_CONTENT_MAX)
TOOL_CAP_MIN = 1_200


def tool_cap(turns: list[dict[str, Any]]) -> int:
    """Per-tool-result chars for this window so the whole summariser input stays under upstream's sampling bound: the
    full tool text must not push the person's and the assistant's words out of the summary input."""
    tools = 0
    other = 0
    for m in turns:
        if not isinstance(m, dict):
            continue
        if m.get("role") == "tool":
            tools += 1
        else:
            other += min(len(_text(m.get("content"))), 6_000) + 200 + len(json.dumps(m.get("tool_calls") or "", default=str)[:1_200])
    if not tools:
        return TOOL_CAP_MAX
    per = (SUMMARY_INPUT_TARGET - other) // tools - 120
    return max(TOOL_CAP_MIN, min(TOOL_CAP_MAX, per))


def canonical_messages(compressor: Any, fallback: list[dict[str, Any]]) -> list[dict[str, Any]]:
    canon = getattr(compressor, "_vixi_canon", None) or {}
    msgs = canon.get("messages")
    return msgs if isinstance(msgs, list) and msgs else fallback


def with_digest(compressor: Any, memory_context: str, turns: list[dict[str, Any]]) -> str:
    """CON-2: vixi-memory's deterministic task-state digest of the whole chat, next to any provider context."""
    if "task_digest" not in _BOUND:
        return memory_context
    digest = _call("task_digest", canonical_messages(compressor, turns), getattr(compressor, "_session_id", "") or "")
    if not isinstance(digest, str) or not digest.strip():
        return memory_context
    digest = "Task-state digest (extracted from the whole chat, latest values):\n" + digest.strip()[:1500]
    return f"{memory_context}\n\n{digest}" if (memory_context or "").strip() else digest


# ------------------------------------------------------------------------------------------------ summariser records
DELEGATE_RESULT_MAX = 12_000
BANNER_MAX = 24_000
_TASK_SECTION = re.compile(r"^--- [^\n]{0,4}TASK \d+/\d+", re.M)


#: The cut in the summariser's copy of a long record. Upstream's marker ("N of M chars omitted here by Hermes's context
#: compressor") read to the summariser as a gap in what the ASSISTANT had seen: it filed every value the assistant had
#: extracted from a long read under "Unverified" ("not visible in the retained text") and added "facts from those gaps
#: are not visible", and the model then deleted its own correct notes and re-read the sources. Same non-imitable
#: prefix and counts (the dispatch guard's artifact matcher still catches a copy); the words say whose copy is short.
INPUT_CUT = ("⟪HERMES-CONTEXT-COMPRESSION: {omitted:,} of {total:,} chars left out of this summary input only; the "
             "assistant received and read the full text.⟫")
_INPUT_CUT_ROOM = len(INPUT_CUT.format(omitted=10**9, total=10**9))


def _bound(text: str, limit: int, head_share: float = 0.7) -> str:
    """``text`` cut in the middle to about ``limit`` chars for the summariser, with :data:`INPUT_CUT` in the gap."""
    if len(text) <= limit:
        return text
    head = int(limit * head_share)
    tail = max(200, limit - head - _INPUT_CUT_ROOM)
    if len(text) <= head + tail:
        return text
    return text[:head] + INPUT_CUT.format(omitted=len(text) - head - tail, total=len(text)) + text[len(text) - tail:]


def compact_banner(text: str, limit: int = BANNER_MAX) -> str:
    """An async helper batch row with every helper's section kept (each bounded), not only the first one or two."""
    starts = [m.start() for m in _TASK_SECTION.finditer(text)]
    if len(text) <= limit or not starts:
        return _bound(text, limit)
    pre = _bound(text[:starts[0]], 1_500)
    sections = [text[a:b] for a, b in zip(starts, starts[1:] + [len(text)])]
    each = max(1_200, (limit - len(pre)) // len(sections))
    return pre + "".join(_bound(s, each, head_share=0.45) for s in sections)


#: In the summariser's copy of a long tool result, the lines from the cut middle that the assistant's next message drew
#: on. Without them the summary described a 65K read from its 6K head and tail ("key content": small talk), the
#: assistant's values for it sat in the kept tail with nothing behind them, and it discarded them as "never verified".
SUMMARY_CITED_NOTE = "[from the part left out above: some of the lines the assistant's next message drew on]"


def _reply_for(compressor: Any, msg: dict[str, Any]) -> str:
    """The assistant's next message after this tool result in the whole chat (it is often in the kept tail)."""
    msgs = canonical_messages(compressor, [])
    cid = str(msg.get("tool_call_id") or "")
    if not msgs or not cid:
        return ""
    cache = getattr(compressor, "_vixi_reply_idx", None)
    if not cache or cache[0] is not msgs:
        index = {str(m.get("tool_call_id")): i for i, m in enumerate(msgs)
                 if isinstance(m, dict) and m.get("role") == "tool" and m.get("tool_call_id")}
        cache = (msgs, index)
        compressor._vixi_reply_idx = cache
    i = cache[1].get(cid)
    return reply_after(msgs, i) if i is not None else ""


def _bound_cited(compressor: Any, msg: dict[str, Any], content: str, cap: int) -> str:
    """``content`` bounded for the summariser, with the cited lines of the cut part kept next to the cut."""
    bounded = _bound(content, cap)
    if bounded is content or len(content) <= cap:
        return bounded
    try:
        cited = cited_lines(content, _reply_for(compressor, msg), bounded)
        if not cited:
            return bounded
        extra = f"\n{SUMMARY_CITED_NOTE}\n{cited}\n"
        smaller = _bound(content, max(cap // 2, cap - len(extra)))
        cut = smaller.find("\u27eaHERMES-CONTEXT-COMPRESSION: ")
        end = smaller.find("\u27eb", cut)
        if cut < 0 or end < 0:
            return bounded
        visible = smaller[:cut] + smaller[end + 1:]
        kept = "\n".join(ln for ln in cited.split("\n") if re.sub(r"\s+", " ", ln) not in re.sub(r"\s+", " ", visible))
        if not kept:
            return bounded
        return smaller[:end + 1] + f"\n{SUMMARY_CITED_NOTE}\n{kept}\n" + smaller[end + 1:]
    except Exception:  # noqa: BLE001
        return bounded


def summary_record(compressor: Any, msg: dict[str, Any], content: str, names: dict[str, tuple[str, str]]) -> str:
    """One summariser record body: bounded per kind, labelled when it is a tool result or not the person's words."""
    try:
        role = msg.get("role")
        cap = getattr(compressor, "_CONTENT_MAX", 6000)
        if role == "tool":
            name, args = names.get(str(msg.get("tool_call_id") or ""), (str(msg.get("tool_name") or msg.get("name") or ""), ""))
            cap = getattr(compressor, "_vixi_tool_cap", None) or cap
            if name == "delegate_task":
                cap = max(DELEGATE_RESULT_MAX * cap // TOOL_CAP_MAX, cap)
            label = f"({name}{_target(name, args)}) " if name else ""
            return label + _bound_cited(compressor, msg, content, cap)
        if role == "user":
            if content.lstrip().startswith(BANNER):
                return "(automated: results of background helpers, not the user's words) " + compact_banner(content)
            if is_machine_row(msg) or is_machine_text(content):
                return "(automated message from Vixi, not the user's words) " + _bound(content, cap)
            return _bound(strip_pinned(content), cap)
        return _bound(content, cap)
    except Exception:  # noqa: BLE001
        return _bound(content, getattr(compressor, "_CONTENT_MAX", 6000))


def _args(raw: Any) -> dict:
    if isinstance(raw, dict):
        return raw
    try:
        val = json.loads(raw) if isinstance(raw, str) and raw.strip() else {}
    except (ValueError, TypeError):
        return {}
    return val if isinstance(val, dict) else {}


def _target(name: str, raw_args: Any) -> str:
    """`` url`` / `` path`` / `` command`` of a call: the handle to look the full result up again."""
    a = _args(raw_args)
    urls = a.get("urls") or a.get("url")
    if isinstance(urls, list) and urls:
        first = urls[0].get("url") if isinstance(urls[0], dict) else urls[0]
        more = f" +{len(urls) - 1} more" if len(urls) > 1 else ""
        return f" {str(first)[:160]}{more}"
    if isinstance(urls, str) and urls:
        return f" {urls[:160]}"
    for key in ("path", "file", "file_path", "command", "query", "goal"):
        v = a.get(key)
        if isinstance(v, str) and v.strip():
            v = " ".join(v.split())
            return f" {v[:120]}"
    return ""


# ------------------------------------------------------------------------------------------------ CTX-3 summary prompt
AUTO_FOCUS_PREFIX = "Recent user focus:"


def is_auto_focus(focus: Any) -> bool:
    return isinstance(focus, str) and focus.lstrip().startswith(AUTO_FOCUS_PREFIX)


RULES = """

LATEST VALUES WIN: when a value, decision, date, name, number, file or plan changed during the conversation, record ONLY the current one and add "(changed from X)". The user's corrections override earlier facts. Remove superseded items from "Active State" and "Key Decisions" instead of listing old and new as if both were current. Never present an old value as current.
NOT THE USER: records marked "(automated ...)" were written into the chat by Vixi or by background helpers (wake-ups, resumes, background results, merge prompts, automations). Never attribute them to the user and never treat them as the user's request; keep the facts they carry.
KEEP TOOL FINDINGS: facts that appear only in tool results (pages read, files, command output, helper results) must be kept concretely: exact numbers, names, prices, dates, identifiers, URLs and file paths, each with where it came from. After this compaction the raw tool output is gone from the context and can only be searched for again.
ONLY YOUR COPY IS SHORT: the "⟪... left out of this summary input only ...⟫" cuts and any "... more chars pruned to save context" stubs above were made for this summary or later to save room. The assistant received and read every tool result in full when it arrived. Values the assistant extracted, computed, stated or wrote to files right after a read are established findings from the full text: record them as completed work and carry the values or rows it recorded verbatim (compactly). Never list them as unverified because the source text is not in your copy, never write that a read returned only part of a source (unless the assistant itself read just a range), and never add notes that text in those cuts is not visible. Lines shown after a cut as the ones the assistant's next message drew on come from the full text: keep them as the evidence for its findings. Facts you take from the visible part of a cut record are only part of it: never present them as its full or key content. Unverified is only for what the assistant itself called uncertain; do not add doubts of your own about the sources (their consistency, labels or completeness).
RECENT MESSAGES STAY: the newest messages of this chat are kept word for word after your summary and are not in your input; they can hold the assistant's conclusions, notes and rows about the reads above. Never write that something was not recorded, is missing or must be re-checked or re-extracted only because your input does not show it.
NO ABSENCE FROM A CUT: a record with a "⟪... left out ...⟫" cut is only partly in your input, and the part left out can hold exactly what is asked (an agreement, an amount, a date, a status change). Never write that such a source has no X, X is none or zero, or X is not mentioned: write what the shown part says and that the rest is not in your copy. Never draft result values (rows, totals, answers) that the assistant itself did not state or write."""


SUMMARY_WORDS_MAX = 6_000   # ~8K tokens of body; the verbatim quotes and anchor index are added after generation


def summary_rules(focus_topic: Any, budget: Any = None) -> str:
    """Rules appended to every summary prompt; an automatic focus gets soft wording instead of upstream's 60-70 % /
    'omit' rule (which dropped decisions about other topics at every compaction). ``budget`` (upstream's summary token
    budget) sets the length rule: Haiku wrote 20-37K-token bodies against a ~14K target and rewrote them 2-3 times per
    compaction, so the summary itself became most of the context floor and of the compaction cost."""
    text = RULES
    try:
        words = min(SUMMARY_WORDS_MAX, max(1_500, int(int(budget) * 0.6))) if budget else SUMMARY_WORDS_MAX
    except (TypeError, ValueError):
        words = SUMMARY_WORDS_MAX
    text += (f"\nLENGTH: keep the whole summary under about {words:,} words. It replaces the previous summary, so it must "
             "not grow with every update: condense the previous summary's older Completed Actions and Detailed Session "
             "Log entries into one short line each (or one line per group of similar entries) and drop repetition and "
             "chit-chat. Never drop a decision, a current value, a user correction, a constraint, an identifier, a "
             "tool finding or an open item. The user's own messages are appended verbatim after your summary, so do not "
             "copy them out at length.")
    if is_auto_focus(focus_topic):
        text += ("\nRECENT FOCUS: give the work in the user's latest messages extra detail, but never drop decisions, "
                 "constraints, user corrections, open items, identifiers or values about other topics.\n" + str(focus_topic))
    return text


# ------------------------------------------------------------------------------------------------ CTX-3 cumulative lean sections
def _headings() -> tuple[str, str, str]:
    from agent.context_compressor import _LEAN_ANCHOR_HEADING, _LEAN_RECOVERY_HEADING, _LEAN_USER_MESSAGES_HEADING
    return _LEAN_ANCHOR_HEADING, _LEAN_USER_MESSAGES_HEADING, _LEAN_RECOVERY_HEADING


TRUST_HEADING = "## How to read this summary"
TRUST_TEXT = (
    TRUST_HEADING + "\n"
    "This is the record of the earlier part of THIS chat, written when it was compacted. The names, numbers, dates, "
    "decisions, preferences and tool findings in it are what the person really said and what the tools really returned, "
    "and they are still true unless a later message changes them. Answer questions about them directly from this "
    "summary and the messages after it; do not tell the person something is not saved when it is written here. Saved "
    "memory and past-chat search can predate a correction: when they disagree with this chat, the most recent "
    "statement in this chat wins. Search them only for what this chat does not cover. (\"Reference only\" above means "
    "do not redo requests that were already handled; it does not make these facts uncertain.) Your own results are "
    "part of this record: what you worked out, stated or wrote to files (notes, rows, drafts) came from the full tool "
    "output you had at the time, so it stands. For finished items, continue from those results; do not re-read their "
    "sources to check them. A tool result shown shortened below was read in full when it arrived; open a source again "
    "only for a detail you never recorded. This summary was written from shortened copies of long tool output, so it "
    "can leave out or get wrong details it never saw: when it omits or contradicts a value that one of your own messages "
    "or files states, your message or file wins (your files are also newer than this summary)."
)


def with_trust(body: str) -> str:
    """The summary body with the reading note first (once; a previous note is replaced, never stacked)."""
    rest = strip_trust(body)
    return f"{TRUST_TEXT}\n\n{rest.lstrip()}" if rest.strip() else rest


def strip_trust(text: str) -> str:
    if not isinstance(text, str) or TRUST_HEADING not in text:
        return text
    i = text.find(TRUST_HEADING)
    j = text.find("\n## ", i + len(TRUST_HEADING))
    return (text[:i].rstrip() + ("\n\n" + text[j + 1:] if j >= 0 else "")).strip()


def split_lean(summary: str) -> tuple[str, dict[str, str]]:
    """``(body, {heading: section text})``: the deterministic sections cut out of a summary (any order, each from its
    heading to the next ``## `` heading or the end); the reading note is dropped (augment_lean puts it back)."""
    if not isinstance(summary, str) or not summary:
        return summary or "", {}
    summary = strip_trust(summary)
    heads = (*_headings(), HELPERS_HEADING)
    found: dict[str, str] = {}
    body = summary
    for h in heads:
        i = body.find("\n" + h) if not body.startswith(h) else 0
        if i < 0:
            continue
        start = i + (0 if body.startswith(h) and i == 0 else 1)
        j = body.find("\n## ", start + len(h))
        end = len(body) if j < 0 else j
        found[h] = body[start:end].strip()
        body = (body[:i].rstrip() + ("\n\n" + body[end:].lstrip() if j >= 0 else "")).rstrip()
    return body, found


def prompt_previous_summary(compressor: Any) -> str:
    """The previous summary as the iterative prompt shows it: without the deterministic sections, which are merged back
    after generation (so the LLM neither paraphrases nor drops them)."""
    prev = getattr(compressor, "_previous_summary", None) or ""
    try:
        return split_lean(prev)[0] or prev
    except Exception:  # noqa: BLE001
        return prev


_QUOTE_NOTE = "\n(Every real user message"


def _parse_quotes(section: str) -> list[str]:
    if not section:
        return []
    lines = section.split("\n", 1)
    text = lines[1] if len(lines) > 1 else ""
    k = text.find(_QUOTE_NOTE.lstrip("\n"))
    if k >= 0:
        text = text[:k]
    out = []
    for block in re.split(r"\n\s*\n(?=> )", text.strip()):
        block = block.strip()
        if not block.startswith(">"):
            continue
        out.append("\n".join(ln[2:] if ln.startswith("> ") else ln.lstrip(">") for ln in block.split("\n")).strip())
    return [q for q in out if q]


def _quote_text(msg: dict[str, Any]) -> str:
    try:
        from agent.context_compressor import _synthetic_user_row, _typed_user_text
    except Exception:  # noqa: BLE001
        _synthetic_user_row, _typed_user_text = (lambda t: not t.strip()), (lambda t: t)
    if not isinstance(msg, dict) or msg.get("role") != "user" or is_machine_row(msg):
        return ""
    text = strip_pinned(_typed_user_text(_text(msg.get("content"))))
    if _synthetic_user_row(text) or is_machine_text(text):
        return ""
    return text.strip()


def _carrier_quotes(msg: dict[str, Any]) -> list[str]:
    """Real user words inside a compaction handoff row: the tail message the summary was merged into (before the
    delimiter) and the still-running request restated after the boundary. Both are skipped as scaffolding by a plain
    prefix check, so without this they were never quoted once the handoff itself was compacted."""
    try:
        from agent.context_compressor import (_INFLIGHT_TASK_REPLAY_HEADER, _MERGED_SUMMARY_DELIMITER,
                                              _SUMMARY_END_MARKER)
    except Exception:  # noqa: BLE001
        return []
    text = _text(msg.get("content"))
    out = []
    if _INFLIGHT_TASK_REPLAY_HEADER in text:
        out.append(text.split(_INFLIGHT_TASK_REPLAY_HEADER, 1)[1])
    elif _SUMMARY_END_MARKER in text and msg.get("role") == "user":
        out.append(text.split(_SUMMARY_END_MARKER, 1)[1])
    if _MERGED_SUMMARY_DELIMITER in text and msg.get("role") == "user":
        out.append(text.split(_MERGED_SUMMARY_DELIMITER, 1)[0])
    quotes = []
    for part in out:
        part = strip_pinned(part).strip()
        if part and not is_machine_text(part) and not part.startswith("[CONTEXT"):
            quotes.append(part)
    return quotes


def _real_user_quotes(turns: list[dict[str, Any]], before: frozenset = frozenset()) -> tuple[list[str], list[str]]:
    """The person's own messages in ``turns`` as ``(newer, older)`` than the previous summary, each newest first
    (machine rows skipped, pinned blocks stripped). ``older`` are rows that sat before the previous handoff (the
    protected head, which a later compaction folds in); ``before`` holds their normalised texts."""
    try:
        from agent.context_compressor import is_compaction_summary_message
    except Exception:  # noqa: BLE001
        is_compaction_summary_message = lambda m: False  # noqa: E731
    newer: list[str] = []
    older: list[str] = []
    for m in reversed([m for m in turns or [] if isinstance(m, dict)]):
        if is_compaction_summary_message(m):
            newer.extend(_carrier_quotes(m))
            continue
        q = _quote_text(m)
        if q:
            (older if _norm(q) in before else newer).append(q)
    return newer, older


def head_quotes(messages: list[dict[str, Any]]) -> frozenset:
    """Normalised texts of the real user rows before the latest compaction handoff in the live list."""
    try:
        from agent.context_compressor import is_compaction_summary_message
        h = max((i for i, m in enumerate(messages or []) if isinstance(m, dict) and is_compaction_summary_message(m)),
                default=-1)
    except Exception:  # noqa: BLE001
        return frozenset()
    return frozenset(_norm(q) for q in (_quote_text(m) for m in messages[:max(h, 0)]) if q)


def _norm(q: str) -> str:
    return " ".join(q.split()).lower()[:600]


QUOTE_MIN_CHARS = 300


def quote_cap(lengths: list[int], budget: int, max_each: int, min_each: int) -> int:
    """The largest per-message cap (between min_each and max_each) at which every message fits the budget; min_each
    when even that does not fit (then the oldest drop out)."""
    if sum(min(n, max_each) for n in lengths) <= budget:
        return max_each
    lo, hi = min_each, max_each
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if sum(min(n, mid) for n in lengths) <= budget:
            lo = mid
        else:
            hi = mid - 1
    return lo


def quotes_section(turns: list[dict[str, Any]], previous: str, before: frozenset = frozenset()) -> str:
    """Cumulative verbatim section: this region's real user messages, then the previous summary's, newest first,
    deduplicated, inside upstream's budget (24K chars, at most 4K per message, the same cap for each)."""
    from agent.compression_marker import ELISION_MARKER_MAX_LEN, elide
    from agent.context_compressor import (_LEAN_USER_MESSAGE_MAX_CHARS, _LEAN_USER_MESSAGES_BUDGET_CHARS,
                                          _LEAN_USER_MESSAGES_HEADING)
    seen: set[str] = set()
    quotes: list[str] = []
    newer, older = _real_user_quotes(turns, before)
    for q in [*newer, *_parse_quotes(previous), *older]:
        key = _norm(q)
        if key and key not in seen:
            seen.add(key)
            quotes.append(q)
    # Fair share, not first come: a few long pastes (newest first) used to fill the whole budget, and the short early
    # message that held a fact ("Internally we're calling the launch 'Project Juniper'") was dropped. Every message
    # gets the same cap, short ones fit whole; only past QUOTE_MIN_CHARS each do the oldest drop out.
    floor = max(QUOTE_MIN_CHARS, ELISION_MARKER_MAX_LEN + 100)
    cap = quote_cap([len(q) for q in quotes], _LEAN_USER_MESSAGES_BUDGET_CHARS, _LEAN_USER_MESSAGE_MAX_CHARS, floor)
    collected: list[str] = []
    used = 0
    for q in quotes:
        q = elide(q, cap) if len(q) > cap else q
        if used + len(q) > _LEAN_USER_MESSAGES_BUDGET_CHARS:
            break
        collected.append("> " + q.replace("\n", "\n> "))
        used += len(q)
    if not collected:
        return ""
    return ("\n\n" + _LEAN_USER_MESSAGES_HEADING + "\n" + "\n\n".join(collected)
            + "\n(Every real user message from the compacted regions, newest first, quoted verbatim. These are the "
            "user's actual words and override any paraphrase of them above; where a later message changes or corrects "
            "an earlier one, the later one is what holds now.)")


_ANCHOR_LINE = re.compile(r"^([A-Za-z/ ]{2,40}): (.+)$")
_ANCHOR_VAL = re.compile(r"^(.*?)(?:\(x(\d+)\))?$")


def _parse_anchors(section: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for line in (section or "").split("\n")[1:]:
        m = _ANCHOR_LINE.match(line.strip())
        if not m:
            continue
        vals = [_ANCHOR_VAL.match(v.strip()).group(1).strip() for v in m.group(2).split(", ")]
        out.setdefault(m.group(1), []).extend(v for v in vals if v)
    return out


def _anchor_view(turns: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Turns as the anchor index should see them: tool results bounded like the summariser sees them (a whole web page
    would flood the index with navigation links), people's and the assistant's words in full."""
    out = []
    for m in turns or []:
        if not isinstance(m, dict):
            continue
        c = m.get("content")
        if m.get("role") == "tool" and isinstance(c, str) and len(c) > 6000:
            c = c[:4000] + "\n" + c[-1500:]
        elif m.get("role") == "user":
            c = strip_pinned(_text(c)) if not is_machine_row(m) else _text(c)
        out.append({**m, "content": c if isinstance(c, str) else _text(c)})
    return out


def anchors_section(turns: list[dict[str, Any]], previous: str) -> str:
    """Cumulative anchor index: this region's identifiers (people's and assistant's words first, then tool results), then
    the previous summary's, newest first per category, inside upstream's caps and 7K budget."""
    from agent.context_compressor import (_ANCHOR_PATTERNS, _LEAN_ANCHOR_BUDGET_CHARS, _LEAN_ANCHOR_HEADING,
                                          _build_anchor_index)
    view = _anchor_view(turns)
    talk = [m for m in view if m.get("role") in ("user", "assistant")]
    tools = [m for m in view if m.get("role") == "tool"]
    merged: dict[str, list[str]] = {}
    for src in (_parse_anchors(_build_anchor_index(talk)), _parse_anchors(_build_anchor_index(tools)),
                _parse_anchors(previous)):
        for label, vals in src.items():
            bucket = merged.setdefault(label, [])
            bucket.extend(v for v in vals if v not in bucket)
    caps = {label: cap for label, _p, cap in _ANCHOR_PATTERNS}
    lines, used = [], 0
    for label in [*caps, *(k for k in merged if k not in caps)]:
        vals = merged.get(label)
        if not vals:
            continue
        line = f"{label}: " + ", ".join(vals[:caps.get(label, 40)])
        if used + len(line) > _LEAN_ANCHOR_BUDGET_CHARS:
            break
        lines.append(line)
        used += len(line)
    if not lines:
        return ""
    return ("\n\n" + _LEAN_ANCHOR_HEADING + "\n" + "\n".join(lines)
            + "\n(Exact identifiers from the compacted regions, newest first — use these verbatim, and as session_search "
            "query anchors to recover their full context. An identifier listed here is not necessarily the current "
            "choice: the summary above says which one holds now.)")


def augment_lean(compressor: Any, summary: str, turns: list[dict[str, Any]]) -> Optional[str]:
    """Replacement for upstream's _augment_summary_lean (lean mode): the deterministic sections are rebuilt every time
    from this region plus the previous summary's sections, instead of being appended only when the heading is absent
    (which dropped every earlier region's quotes from the 2nd compaction on). None = let upstream run."""
    try:
        from agent.context_compressor import _build_recovery_footer, _redact_compaction_text
        _a, _q, _r = _headings()
        body, _echoed = split_lean(summary)
        _prev_body, prev = split_lean(getattr(compressor, "_previous_summary", None) or "")
        out = with_trust(body).rstrip()
        out += _redact_compaction_text(helpers_section(turns, prev.get(HELPERS_HEADING, "")))
        out += _redact_compaction_text(anchors_section(turns, prev.get(_a, "")))
        before = (getattr(compressor, "_vixi_canon", None) or {}).get("before") or frozenset()
        out += _redact_compaction_text(quotes_section(turns, prev.get(_q, ""), before))
        out += _build_recovery_footer(getattr(compressor, "_session_id", "") or "", len(turns))
        return out
    except Exception:  # noqa: BLE001
        log.warning("vixi_context: cumulative lean sections failed; upstream's apply", exc_info=True)
        return None


def fallback_previous_summary(compressor: Any, previous: str) -> str:
    """The deterministic fallback keeps the previous summary's body in full (bounded by the summary budget), not 3,000
    chars: one failed summary call no longer wipes the history. Its lean sections are re-merged by augment_lean."""
    from agent.compression_marker import elide
    body = split_lean(previous)[0] or previous
    limit = max(3_000, int(getattr(compressor, "max_summary_tokens", 10_000) or 10_000) * 4)
    return elide(body, limit)


# ------------------------------------------------------------------------------------------------ CTX-11 helper results
HELPERS_HEADING = "## Background helper results (verbatim, from compacted messages)"
HELPERS_BUDGET_CHARS = 8_000
HELPER_ENTRY_MAX = 900
HELPER_ENTRY_MIN = 240
_DELEG_HEAD = re.compile(r"^\[ASYNC DELEGATION (?:BATCH )?COMPLETE\s*[\u2014-]+\s*([^\]\s]+)\]")
_TASK_NUM = re.compile(r"TASK (\d+)/(\d+)")
_STATUS = re.compile(r"\(status=([A-Za-z_]+)")
_ENTRY_KEY = re.compile(r"^- (\S+) task (\d+)/(\d+)\b")
_HELPER_NOISE = ("Full live transcript", "Handed off to you:", "Child left ", "Child's process ", "Live transcript:")


def _one_line(text: str) -> str:
    return " ".join(str(text or "").split())


def _helper_result(body: str) -> str:
    """A helper's result as one line: its JSON envelope's summary and findings when it replied with one, else its
    text (fences, transcript paths and process accounting dropped)."""
    lines = [ln for ln in body.split("\n") if ln.strip() and not ln.strip().startswith(_HELPER_NOISE)
             and not ln.strip().startswith("```")]
    for ln in lines:
        t = ln.strip()
        if t.startswith("{") and '"summary"' in t:
            try:
                env = json.loads(t)
            except ValueError:
                continue
            if isinstance(env, dict) and env.get("summary"):
                found = [str(f) for f in env.get("findings") or [] if str(f).strip()]
                rest = [ln2 for ln2 in lines if ln2 is not ln]
                head = _one_line(" ".join(rest))
                out = _one_line(env["summary"]) + (" | findings: " + "; ".join(_one_line(f) for f in found) if found else "")
                return (head + " | " + out) if head and len(head) < 240 else out
    return _one_line(" ".join(lines))


def helper_entries(text: str) -> list[tuple[tuple[str, str], str]]:
    """``[((delegation id, task index), entry line)]`` of one async helper row (batch or single)."""
    m = _DELEG_HEAD.match(text.lstrip())
    if not m:
        return []
    deleg = m.group(1)
    starts = [x.start() for x in _TASK_SECTION.finditer(text)]
    out = []
    if starts:
        for a, b in zip(starts, starts[1:] + [len(text)]):
            sec = text[a:b]
            head, _, body = sec.partition("\n")
            num = _TASK_NUM.search(head)
            if not num:
                continue
            st = _STATUS.search(head)
            goal = head[num.end():]
            goal = goal[:st.start()] if st else goal
            goal = _one_line(goal.lstrip(": ")).rstrip(" -")
            goal = goal if len(goal) <= 110 else goal[:107].rstrip() + "..."
            key = (deleg, f"{num.group(1)}/{num.group(2)}")
            res = _helper_result(body) or "(no result text)"
            out.append((key, f"- {deleg} task {key[1]} [{st.group(1) if st else '?'}] {goal}: {res}"))
    elif "--- RESULT ---" in text:
        res = _helper_result(text.split("--- RESULT ---", 1)[1])
        out.append(((deleg, "1/1"), f"- {deleg} task 1/1 [done]: {res or '(no result text)'}"))
    return out


def _parse_helpers(section: str) -> list[tuple[tuple[str, str], str]]:
    out = []
    for ln in (section or "").split("\n")[1:]:
        m = _ENTRY_KEY.match(ln)
        if m:
            out.append(((m.group(1), f"{m.group(2)}/{m.group(3)}"), ln.rstrip()))
    return out


def helpers_section(turns: list[dict[str, Any]], previous: str) -> str:
    """Cumulative section of every background helper's result from the compacted regions (CTX-11). The summariser
    paraphrased the '[ASYNC DELEGATION ...]' rows and a later compaction kept 4-5 of 6 vendor codes, so the model
    re-read the dossiers; these lines are carried verbatim like the user's own words: previous summary's first
    (older), then this region's, one per helper, the same per-line cap for all inside HELPERS_BUDGET_CHARS (the
    oldest drop out only past HELPER_ENTRY_MIN each)."""
    from agent.compression_marker import elide
    seen: set = set()
    entries: list[str] = []
    fresh: list[tuple[tuple[str, str], str]] = []
    for m in turns or []:
        if isinstance(m, dict) and m.get("role") == "user":
            t = _text(m.get("content"))
            if t.lstrip().startswith("[ASYNC DELEGATION"):
                fresh.extend(helper_entries(t))
    for key, line in [*_parse_helpers(previous), *fresh]:
        if key not in seen:
            seen.add(key)
            entries.append(line)
    if not entries:
        return ""
    cap = quote_cap([len(e) for e in entries], HELPERS_BUDGET_CHARS, HELPER_ENTRY_MAX, HELPER_ENTRY_MIN)
    entries = [elide(e, cap) if len(e) > cap else e for e in entries]
    while entries and sum(len(e) + 1 for e in entries) > HELPERS_BUDGET_CHARS:
        entries.pop(0)
    return ("\n\n" + HELPERS_HEADING + "\n" + "\n".join(entries)
            + "\n(What each background helper returned, carried verbatim across compactions: use these values instead "
            "of re-reading or re-running the helpers' sources.)")


# ------------------------------------------------------------------------------------------------ CTX-12 display columns
def carry_display_columns(db: Any, conn: Any, session_id: str, messages: list[dict[str, Any]]) -> int:
    """In-place compaction inserts its carried tail from the live dicts. A row whose display kind was stamped after its
    flush (an async helper result: ``display_kind=async_delegation_complete``, a notice) has a live dict without it,
    so the carried copy lost it: the clients painted the helper result as the person's message and p37's
    exactly-once check (display_kind + delegation_id) no longer found it. Hand the source row's display_kind /
    display_metadata to a carried dict that lacks them (same row id or message_uid, same content; never to the
    summary row). Returns how many dicts got them. Never raises."""
    n = 0
    try:
        decode, decode_meta = getattr(db, "_decode_content", None), getattr(db, "_decode_display_metadata", None)
        if decode is None or decode_meta is None:  # the storage-interface holder: module-level helpers
            from persistence.sqlite.conversation._store import messages as _store
            decode, decode_meta = _store._decode_content, _store._decode_display_metadata
        for m in messages or []:
            if not isinstance(m, dict) or m.get("display_kind") or m.get("_compressed_summary"):
                continue
            content = m.get("content")
            if isinstance(content, str) and content.lstrip().startswith("[CONTEXT COMPACTION"):
                continue
            row = None
            rid, uid = m.get("_row_id"), m.get("message_uid")
            if isinstance(rid, int) and not isinstance(rid, bool):
                row = conn.execute("SELECT content, display_kind, display_metadata FROM messages WHERE id = ? AND session_id = ?",
                                   (rid, session_id)).fetchone()
            if row is None and uid:
                row = conn.execute("SELECT content, display_kind, display_metadata FROM messages WHERE session_id = ? AND "
                                   "message_uid = ? ORDER BY id DESC LIMIT 1", (session_id, uid)).fetchone()
            if row is None or not row[1]:
                continue
            if decode(row[0]) != content:
                continue
            m["display_kind"] = row[1]
            if row[2] is not None and m.get("display_metadata") is None:
                meta = decode_meta(row[2])
                if meta is not None:
                    m["display_metadata"] = meta
            n += 1
    except Exception:  # noqa: BLE001 - presentation metadata never blocks a compaction
        log.debug("vixi_context: carry_display_columns failed", exc_info=True)
    return n


# ------------------------------------------------------------------------------------------------ CTX-6 prune stubs
STUB_MIN_CHARS = 2_000
STUB_HEAD_CHARS = 600
DELEGATE_HEAD_CHARS = 1_500
_STUB_TAIL = " more chars pruned to save context. Recover: "
_STUB_RE = re.compile(r"\n\[[\d,]+" + re.escape(_STUB_TAIL))


def is_vixi_stub(content: Any) -> bool:
    return isinstance(content, str) and len(content) < 3_000 and content.startswith("[") and _STUB_RE.search(content) is not None


def _readable_head(content: str, limit: int) -> str:
    return _result_text(content, limit)[:limit]


def _result_text(content: str, limit: int) -> str:
    """About the first ``limit`` chars (or more) of what a result says: JSON envelopes ({"results": [{"content": ...}]}, {"output": ...})
    are unwrapped to their text so the head is not spent on braces."""
    text = content
    s = content.lstrip()
    if s[:1] in "{[":
        try:
            data = json.loads(s)
        except (ValueError, TypeError):
            data = None
        if data is not None:
            texts: list[str] = []

            def walk(v: Any, depth: int = 0) -> None:
                if depth > 6 or sum(map(len, texts)) > limit * 2:
                    return
                if isinstance(v, str) and len(v) > 40:
                    texts.append(v)
                elif isinstance(v, dict):
                    for k in ("title", "url", "summary", "content", "text", "output", "stdout", "result", "error"):
                        if k in v:
                            walk(v[k], depth + 1)
                    for k, child in v.items():   # envelopes: {"results": [...]}, {"data": {...}}
                        if isinstance(child, (list, dict)) and k not in ("title", "url", "summary", "content", "text",
                                                                          "output", "stdout", "result", "error"):
                            walk(child, depth + 1)
                elif isinstance(v, list):
                    for item in v[:8]:
                        walk(item, depth + 1)
            walk(data)
            if texts:
                text = "\n".join(texts)
    return re.sub(r"[ \t]+", " ", re.sub(r"\n{3,}", "\n\n", text)).strip()


def _recover_hint(name: str, raw_args: Any, content: str) -> str:
    a = _args(raw_args)
    urls = a.get("urls") or a.get("url")
    if name in ("web_extract", "browser_navigate", "user_browser_text", "web_crawl") and urls:
        return f"{name} the same URL again, or session_search(query='<keywords>')."
    path = a.get("path") or a.get("file_path") or a.get("file")
    if isinstance(path, str) and path:
        return f"read_file(path='{path[:160]}') with an offset, or session_search(query='<keywords>')."
    ref = re.search(r'"result_ref"\s*:\s*"([^"]{1,200})"', content)
    if ref:
        return f"read the stored result {ref.group(1)} (board_read / read_file), or session_search(query='<keywords>')."
    return "session_search(query='<keywords>') finds the full output in this chat's history."


#: Between upstream's line and the head. "Head: <600 chars> [N more chars pruned ...]" read to the model as what the
#: tool had returned: after a compaction Haiku said "the 05 to 08 reads returned only the first lines of each file",
#: deleted the correct notes it had written from those full reads and read the files again (eval task, F1).
STUB_NOTE = ("[Shortened later to save room. This result came back in full ({total:,} chars) and you read all of it "
             "at the time; what you concluded, said or wrote from it then stands, even where the lines behind it are "
             "cut here. Its opening:]")
STUB_RECOVER_WHEN = " Only for a detail you never recorded."
#: A result no model call has followed yet. Since v0.23.x upstream's own ``_demote_unread_at`` stubs the pending round
#: with a head/tail excerpt that says it was unread; this wording stays for an unread row reached by the ordinary pass.
STUB_UNSEEN_NOTE = ("[Shortened to save room before you read it: you have seen only the opening below of this "
                    "{total:,}-char result. Get the rest before you use it. Its opening:]")


def spare_pending(compressor: Any, messages: list[dict[str, Any]]) -> range:
    """The unread tool round the prune pass leaves whole. Upstream spares it only when ALL of it fits the tail's hard
    share (TAIL_MAX_CONTEXT_FRACTION of the input window); one result too many and every result in it was stubbed
    before the model read any of them, so it had to read them all again (eval task2: a 7-file batch with two 50K
    threads -> 4 of 7 stubbed unread and re-read). Here the round keeps its newest results that fit the same share;
    a single result over the share (#61932) still gives way."""
    spared = compressor._spared_pending_tool_round(messages)
    if spared:
        return spared
    try:
        from agent.context_compressor import TAIL_MAX_CONTEXT_FRACTION, _estimate_msg_budget_tokens, _pending_tool_round
        pending = _pending_tool_round(messages)
        if not pending:
            return spared
        window = compressor._effective_input_window(getattr(compressor, "context_length", 0) or 0,
                                                    getattr(compressor, "max_tokens", None))
        share = int(window * TAIL_MAX_CONTEXT_FRACTION)
        used, start = 0, pending.stop
        for i in range(pending.stop - 1, pending.start - 1, -1):
            cost = _estimate_msg_budget_tokens(messages[i])
            if used + cost > share:
                break
            used += cost
            start = i
        return range(start, pending.stop) if start < pending.stop else spared
    except Exception:  # noqa: BLE001
        log.debug("vixi_context: partial pending spare failed", exc_info=True)
        return spared


def read_after(messages: Any, idx: int) -> bool:
    """Whether the model had a call after the tool result at ``idx`` (an assistant row follows it), i.e. read it."""
    try:
        return any(isinstance(m, dict) and m.get("role") == "assistant" for m in messages[idx + 1:])
    except Exception:  # noqa: BLE001
        return True


#: The lines of a stubbed result that the model's reply right after it drew on (its numbers, names and "line N" refs).
#: Haiku checks its earlier statements against what it can still see: when a stub showed only the opening it said
#: "the 04 read I can see has no $1,100 figure or Clarion mention", called its correct values unverified and dropped
#: them (eval task, 60K trigger). Keeping those few lines leaves the evidence next to the statement.
STUB_CITED_NOTE = "[Kept from it: some of the lines your next message drew on]"
STUB_CITED_LINES = 5
STUB_CITED_LINE_CHARS = 240
STUB_CITED_CHARS = 1_000
STUB_MAX_CHARS = 2_900           # is_vixi_stub (and upstream's stub guard) stop at 3,000
REPLY_SCAN_CHARS = 8_000
_LINE_NO = re.compile(r"^\s*(\d{1,6})\|")
_CITE_NUM = re.compile(r"(?<![\w.:/-])\$?(\d[\d,]*(?:\.\d+)?)")
_MONTH = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?"
#: Dates and clock times are everywhere in mail and logs; "23 of 30" in a reply must not pull in "Fri 23 Oct, 13:30".
_DATE_TIME = re.compile(r"(?i)\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}(?:/\d{2,4})?\b|\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?|"
                        r"(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+\d{1,2}\b|\d{1,2}(?:st|nd|rd|th)?\s+" + _MONTH +
                        r"(?:,?\s+\d{4})?|" + _MONTH + r"\s+\d{1,2}(?:st|nd|rd|th)?\b(?:,?\s+\d{4})?)")
_CITE_NAME = re.compile(r"\b[A-Z][\w'-]*(?:\s+(?:&\s+)?[A-Z][\w'-]*)*")
_CITE_QUOTE = re.compile(r'["\u201c]([^"\u201c\u201d\n]{12,160})["\u201d]')
_CITE_LINE_REF = re.compile(r"(?i)\blines?\s+(\d{1,6}(?:\s*(?:,|and|to|-|\u2013)\s*\d{1,6})*)")


def reply_after(messages: Any, idx: int) -> str:
    """What the model said and did right after the tool result at ``idx``: the text and tool-call arguments of the
    next assistant message (and the one after it when the first is nearly empty)."""
    out: list[str] = []
    try:
        for m in messages[idx + 1:]:
            if not isinstance(m, dict) or m.get("role") != "assistant":
                continue
            part = [_text(m.get("content"))]
            for tc in m.get("tool_calls") or []:
                fn = tc.get("function") if isinstance(tc, dict) else getattr(tc, "function", None)
                a = fn.get("arguments") if isinstance(fn, dict) else getattr(fn, "arguments", None)
                part.append(a if isinstance(a, str) else json.dumps(a or {}, ensure_ascii=False))
            out.append("\n".join(p for p in part if p))
            if len("\n".join(out)) >= 200:
                break
    except Exception:  # noqa: BLE001
        return ""
    return "\n".join(out)[:REPLY_SCAN_CHARS]


_STOP = frozenset("""a an the and or but if so of to in on at by for from with as into than then there here this that these
those it its it's is are was were be been being am do does did done have has had will would can could should may might
must i i'm i've i'll i'd we we're we've we'll we'd you you're your they they're their them he she his her our us me my
not no yes just also only about all any some each every more most very much many one two per what which who when where
how why after before again still now next this up out over under""".split())
_WORD = re.compile(r"[a-z][a-z']+")


def _nums(text: str) -> dict[str, set[str]]:
    """Number tokens -> the words right after them ("17 people" -> {"peop"}). A reply's "$22" never matches a bare "22"
    in the text (the other way round it does, see cited_lines); leading zeros ("08") are ids, not values."""
    out: dict[str, set[str]] = {}
    clean = _DATE_TIME.sub(" ", text)
    for m in _CITE_NUM.finditer(clean):
        d = m.group(1).replace(",", "").rstrip(".")
        money = m.group(0).startswith("$")
        if sum(c.isdigit() for c in d) < 2 and not money or (not money and d.startswith("0")):
            continue
        nxt = re.match(r"\s+([a-z][a-z-]{2,})", clean[m.end():m.end() + 30].lower())
        word = nxt.group(1)[:4] if nxt and nxt.group(1) not in _STOP else ""
        out.setdefault(("$" if money else "") + d, set()).add(word)
    return out


def _bigrams(text: str) -> set[tuple[str, str]]:
    words = _WORD.findall(text.lower().replace("-", " "))
    return {(a, b) for a, b in zip(words, words[1:]) if a not in _STOP and b not in _STOP}


def _reply_names(reply: str) -> set[str]:
    """Capitalised names in the reply: multi-word ones anywhere, single words only mid-sentence (not "Next", "Before")."""
    out = set()
    for m in _CITE_NAME.finditer(reply):
        n = m.group(0)
        n = n[:-2] if n.endswith("'s") else n
        before = reply[:m.start()].rstrip()
        if len(n) < 4 or (" " not in n and (not before or before[-1] in ".!?:;|\n-*#(")):
            continue
        out.add(n)
    return out


def cited_lines(content: str, reply: str, head: str = "") -> str:
    """Some of the lines of ``content`` that ``reply`` drew on: explicit "line N" refs to an ``N|`` numbered line,
    quoted phrases, money and 3+ digit numbers, a small number with the same word after it ("27 people"), names, and
    shared rare word pairs ("deciding factor", "old system export"). Only rare matches count; deterministic; empty
    when nothing clearly matches. Progress counts and ids in the reply ("08, 09 and 10", "23 of 30") match nothing."""
    try:
        if not reply or not isinstance(content, str):
            return ""
        text = _result_text(content, len(content))
        lines = [ln for ln in text.split("\n") if ln.strip()]
        if len(lines) < 3:
            return ""
        refs: set[int] = set()
        for m in _CITE_LINE_REF.finditer(reply):
            refs.update(int(n) for n in re.findall(r"\d+", m.group(1)))
        nums = _nums(reply)
        names = _reply_names(reply)
        quotes = {q.strip().lower() for q in _CITE_QUOTE.findall(reply) if not q.lstrip().startswith(("/", "{"))}
        grams = _bigrams(reply)
        bodies = [_LINE_NO.sub("", ln) for ln in lines]
        line_nums = [_nums(b) for b in bodies]
        for ln_n in line_nums:      # a bare value in the reply ("| 410 |" in a notes table) is the text's "$410"
            for k in [k for k in ln_n if k.startswith("$") and k[1:] not in ln_n]:
                ln_n[k[1:]] = ln_n[k]
        line_grams = [_bigrams(b) for b in bodies]
        rare = 3

        def num_weight(n: str, after: set[str]) -> int:
            if n.startswith("$") or sum(c.isdigit() for c in n) >= 3:
                return 2
            return 2 if (nums[n] - {""}) & (after - {""}) else 0     # "27 people" ~ "27 people", never "× 27"
        num_lines = {n: sum(n in ln for ln in line_nums) for n in nums}
        nums = {n: w for n, w in nums.items() if 0 < num_lines[n] <= rare}
        pats = {n: re.compile(r"(?<![\w])" + re.escape(n) + r"(?![\w])") for n in names}   # whole words only
        names = {n for n in names if 0 < sum(bool(pats[n].search(b)) for b in bodies) <= rare}
        gram_lines = {g: sum(g in lg for lg in line_grams) for g in grams}
        grams = {g for g in grams if 0 < gram_lines[g] <= 2}
        head_norm = re.sub(r"\s+", " ", head)
        feats: list[dict] = []
        seen_text: set[str] = set()
        for ln, body, ns, lg in zip(lines, bodies, line_nums, line_grams):
            f: dict = {}
            norm = re.sub(r"\s+", " ", ln.strip())
            if norm in head_norm or re.sub(r"\s+", " ", body.strip()) in seen_text:
                feats.append(f)
                continue
            seen_text.add(re.sub(r"\s+", " ", body.strip()))
            m = _LINE_NO.match(ln)
            if m and int(m.group(1)) in refs:
                f[("ref", m.group(1))] = 3
            for n in nums:
                if n in ns and num_weight(n, ns[n]):
                    f[("num", n)] = num_weight(n, ns[n])
            low = body.lower()
            for q in quotes:
                if q in low:
                    f[("quote", q)] = 3
            for n in names:
                if pats[n].search(body):
                    f[("name", n)] = 2 if (" " in n or len(n) >= 6) else 1
            for g in grams & lg:
                f[("gram", g)] = 1
            feats.append(f)
        covered: set = set()
        keep: list[int] = []

        def gain(f: dict) -> int:
            new = {k: w for k, w in f.items() if k not in covered}
            return sum(w for k, w in new.items() if k[0] != "gram") + min(3, sum(1 for k in new if k[0] == "gram"))
        while len(keep) < STUB_CITED_LINES:      # greedy: each kept line must back something not yet shown
            best = max(((gain(f), -i) for i, f in enumerate(feats) if i not in keep), default=(0, 0))
            if best[0] < 2:
                break
            keep.append(-best[1])
            covered.update(feats[-best[1]])
        for k in sorted(covered):        # a value seen twice (asked, then agreed): show its last line too
            if k[0] != "num" or len(keep) >= STUB_CITED_LINES:
                continue
            later = [i for i, f in enumerate(feats) if k in f and i not in keep]
            if later and later[-1] > max(i for i in keep if k in feats[i]):
                keep.append(later[-1])
        keep.sort()
        out, used = [], 0
        for i in keep:
            ln = re.sub(r"\s+", " ", lines[i].strip())
            ln = ln if len(ln) <= STUB_CITED_LINE_CHARS else ln[:STUB_CITED_LINE_CHARS - 1] + "…"
            if used + len(ln) > STUB_CITED_CHARS:
                break
            out.append(ln)
            used += len(ln) + 1
        return "\n".join(out)
    except Exception:  # noqa: BLE001
        return ""


def prune_stub(name: str, raw_args: Any, content: Any, base: str, seen: bool = True, reply: str = "") -> str:
    """CTX-6: upstream's one-line stub, a note that the full result was read when it arrived (``seen``) or that it
    was not, its head and how to get the rest back (observation masking)."""
    try:
        if not isinstance(content, str) or not isinstance(base, str) or len(content) < STUB_MIN_CHARS:
            return base
        if "[SKILL_PRUNED:" in base or not base.startswith("["):
            return base   # a skill body is all-or-nothing (reload marker); unknown shapes stay upstream's
        limit = DELEGATE_HEAD_CHARS if name == "delegate_task" else STUB_HEAD_CHARS
        head = _readable_head(content, limit)
        if not head:
            return base
        note = (STUB_NOTE if seen else STUB_UNSEEN_NOTE).format(total=len(content))
        tail_hint = f"{_STUB_TAIL}{_recover_hint(name, raw_args, content)}{STUB_RECOVER_WHEN if seen else ''}]"
        cited = cited_lines(content, reply, head) if seen else ""
        body = f"{base}\n{note}\n{head}…"
        with_cited = f"{body}\n{STUB_CITED_NOTE}\n{cited}" if cited else body
        more = max(0, len(content) - len(head) - (len(cited) if cited else 0))
        stub = f"{with_cited}\n[{more:,}{tail_hint}"
        if cited and len(stub) >= STUB_MAX_CHARS:
            stub = f"{body}\n[{max(0, len(content) - len(head)):,}{tail_hint}"
        return stub
    except Exception:  # noqa: BLE001
        return base


# ------------------------------------------------------------------------------------------------ CTX-4 durable plan
def todo_from_db(agent: Any) -> Optional[tuple[list, Any]]:
    """(todos, revision) of the newest valid todo result in state.db (archived compaction rows included), or None."""
    db = getattr(agent, "_session_db", None)
    sid = getattr(agent, "session_id", "") or ""
    if db is None or not sid:
        return None
    try:
        if hasattr(db, "get_latest_todo_result"):
            raw = db.get_latest_todo_result(sid)
        else:  # the storage-interface handle
            from tools.todo_tool import MAX_TODO_RESULT_CHARS
            raw = db.messages.latest_todo_result(sid, max_chars=MAX_TODO_RESULT_CHARS)
        if not raw:
            return None
        data = json.loads(raw)
    except Exception:  # noqa: BLE001
        return None
    if isinstance(data, dict) and isinstance(data.get("todos"), list):
        return data["todos"], data.get("revision", 1)
    return None


# ------------------------------------------------------------------------------------------------ CTX-5 live state
LIVE_MAX_CHARS = 1_500


FINISHED_MAX_CHARS = 600


def finished_items(agent: Any) -> str:
    """'4 of 6 done: 1. …; 2. …' for the plan's finished items. Upstream's snapshot lists only the open ones, so after a
    compaction the model saw 2 of 6 and rewrote the list from it (todo_list without merge), dropping the rest."""
    try:
        items = list(agent._todo_store.read())
    except Exception:  # noqa: BLE001
        return ""
    live = [t for t in items if isinstance(t, dict) and t.get("status") != "cancelled"]
    done = [t for t in live if t.get("status") == "completed"]
    if not done:
        return ""
    out = f"Finished so far ({len(done)} of {len(live)} done, do not redo): "
    parts = []
    for t in done:
        part = f"{t.get('id')}. {str(t.get('content') or '').strip()[:60]}"
        if len(out) + len("; ".join(parts + [part])) > FINISHED_MAX_CHARS:
            parts.append("…")
            break
        parts.append(part)
    return out + "; ".join(parts) + (". Change the list with todo_list(merge=true) and only the items that changed; "
                                     "a call without merge replaces the whole plan.")


def with_live_state(agent: Any, snapshot: Optional[str]) -> Optional[str]:
    """The plan snapshot compaction pins, plus what is still running for this chat (computed at commit time, so a
    message or helper that arrived during a background summary pass is counted). No live state: unchanged."""
    if snapshot:
        done = finished_items(agent)
        if done:
            snapshot = f"{snapshot}\n{done}"
    if "live_state" not in _BOUND:
        return snapshot
    live = _call("live_state", getattr(agent, "session_id", "") or "")
    if not isinstance(live, str) or not live.strip():
        return snapshot
    live = live.strip()
    if len(live) > LIVE_MAX_CHARS:
        live = live[:LIVE_MAX_CHARS - 1].rstrip() + "…"
    # a block that brings its own header (the plugin's "[Your work so far …]" with nothing running) is pinned as is
    block = live if live.startswith("[") else f"{LIVE_HEADER}\n{live}"
    if snapshot:
        return f"{snapshot}\n\n{block}"
    return f"{TODO_HEADER}\n(no open plan items)\n\n{block}"


# ------------------------------------------------------------------------------------------------ CTX-7 prepared summaries
PREPARED_MAX_SESSIONS = 64
_prepared: "OrderedDict[str, Any]" = OrderedDict()
_prepared_lock = threading.Lock()


def _home_key() -> str:
    try:
        from hermes_constants import get_hermes_home
        return str(get_hermes_home())
    except Exception:  # noqa: BLE001 - outside a hermes tree (tests)
        return ""


def shared_prepared(session_id: Any, factory: Callable[[], Any]) -> Any:
    """One prepared-compaction state per chat, not per agent object.

    The api_server builds a fresh AIAgent for every request (gateway/platforms/api_server_memory_sessions.py), and upstream
    keeps the prepared summary on the compressor: a pass started in turn N died with turn N's agent, so turn N+k's
    compaction never found it and summarised again, inline, while the person waited 50-120 s (and the old passes kept
    running: 2-3 summary calls per compaction). With one state per session the next request's compaction splices the
    finished pass, or waits for the running one; upstream's identity check (message uids / digests of the whole prefix)
    still refuses a pass whose window no longer matches (rewind, edit, another compaction)."""
    sid = str(session_id or "")
    if not sid:
        return factory()
    key = f"{_home_key()}\x1f{sid}"
    evicted = []
    with _prepared_lock:
        state = _prepared.get(key)
        if state is None:
            state = _prepared[key] = factory()
        _prepared.move_to_end(key)
        while len(_prepared) > PREPARED_MAX_SESSIONS:
            evicted.append(_prepared.popitem(last=False)[1])
    for old in evicted:
        try:
            old.discard("idle chat evicted", "agent_released")
        except Exception:  # noqa: BLE001
            log.debug("vixi_context: prepared state eviction failed", exc_info=True)
    return state


# ------------------------------------------------------------------------------------------------ CTX-8 breaker reopens
REOPEN_GROWTH = 0.35   # of the trigger: content added since the last compaction that makes another one worth it
REOPEN_MIN = 1.25      # never below 1.25 x the trigger
_pressure: "OrderedDict[str, dict]" = OrderedDict()


def _session_key(compressor: Any) -> str:
    sid = str(getattr(compressor, "_session_id", "") or "")
    return f"{_home_key()}\x1f{sid}" if sid else ""


def note_real_prompt(compressor: Any, tokens: Any, after_compaction: bool) -> None:
    """Remember the chat's latest real prompt size, and the floor a compaction left (the first real reading after it),
    for the per-request agents and the gateway's hygiene agent that come next (in process; lost on restart)."""
    try:
        apply_session_override(compressor)
        key, tokens = _session_key(compressor), int(tokens or 0)
        if not key or tokens <= 0:
            return
        with _prepared_lock:
            rec = _pressure.get(key) or {}
            rec["real"] = tokens
            if after_compaction:
                rec["floor"] = tokens
            _pressure[key] = rec
            _pressure.move_to_end(key)
            while len(_pressure) > PREPARED_MAX_SESSIONS:
                _pressure.popitem(last=False)
    except Exception:  # noqa: BLE001
        log.debug("vixi_context: note_real_prompt failed", exc_info=True)


def reopen_at(compressor: Any) -> int:
    """The prompt size at which a tripped breaker lets compaction run again: past the floor the last compaction left
    by REOPEN_GROWTH x trigger, never below REOPEN_MIN x trigger. 0 when there is no trigger."""
    threshold = int(getattr(compressor, "threshold_tokens", 0) or 0)
    if threshold <= 0:
        return 0
    key = _session_key(compressor)
    rec = (_pressure.get(key) or {}) if key else {}
    floor = int(rec.get("floor") or threshold)
    return max(int(threshold * REOPEN_MIN), floor + int(threshold * REOPEN_GROWTH))


#: CTX-13: how far a compaction may wait for unrecorded reads: this share of the window (x trigger when it is unknown).
DEFER_MAX = 1.5
DEFER_WINDOW = 0.8
_deferred_lock = threading.Lock()
_deferred: "OrderedDict[str, tuple[int, int]]" = OrderedDict()   # session key -> (write epoch, reads stamp) it waited for


def apply_session_override(compressor: Any) -> int | None:
    """Apply a chat's per-session compaction override (mtime-cached) onto ``compressor.threshold_tokens``; returns
    the effective override (clamped to window) if active, else None. Zero extra I/O when the file is unchanged."""
    sid = str(getattr(compressor, "_session_id", "") or "")
    override = _session_compaction_override(sid)
    if override is None:
        return None
    window = int(getattr(compressor, "context_length", 0) or 0)
    eff = min(override, window) if window > 0 else override
    if eff > 0 and getattr(compressor, "_threshold_tokens", None) != eff:
        compressor._threshold_tokens = eff
    return eff


def defer_for_unrecorded(compressor: Any, tokens: int) -> bool:
    """Over the trigger: (1) honor any per-chat compaction override raised above the default trigger, and (2) wait with
    the compaction for one model call when the chat read sources since it last wrote anything."""
    try:
        override = apply_session_override(compressor)
        if override is not None and tokens < override:
            return True
        key = _session_key(compressor)
        threshold = int(getattr(compressor, "threshold_tokens", 0) or 0)
        if not key or threshold <= 0 or "unrecorded_reads" not in _BOUND:
            return False
        window = int(getattr(compressor, "context_length", 0) or 0)
        # The window bounds the wait, not the trigger: at a 60K trigger a compaction that keeps the newest batch of reads
        # leaves ~90-100K behind, so a 1.5 x trigger cap never let it wait and each batch was dropped before its notes
        # were written, then read again, 3x per interview (long-task-2 c3). DEFER_MAX x trigger only without a window.
        cap = int(window * DEFER_WINDOW) if window > 0 else int(threshold * DEFER_MAX)
        if int(tokens or 0) >= cap:
            return False
        got = _call("unrecorded_reads", str(getattr(compressor, "_session_id", "") or ""), default=None)
        if not isinstance(got, (tuple, list)) or len(got) < 3 or int(got[0] or 0) <= 0:
            return False
        stamp, epoch = int(got[1] or 0), int(got[2] or 0)
        with _deferred_lock:
            seen = _deferred.get(key)
            if seen is not None and seen[0] == epoch and seen[1] != stamp:
                return False                         # waited once this epoch, and it read on instead of writing
            if seen is None or seen[0] != epoch:
                _deferred[key] = (epoch, stamp)
                _deferred.move_to_end(key)
                while len(_deferred) > PREPARED_MAX_SESSIONS * 8:
                    _deferred.popitem(last=False)
                log.info("vixi_context: compaction waits one call for %s unrecorded source read(s) (%s tokens, "
                         "trigger %s)", got[0], tokens, threshold)
        return True
    except Exception:  # noqa: BLE001 - never block a compaction over this
        log.debug("vixi_context: defer_for_unrecorded failed", exc_info=True)
        return False


def breaker_reopens(compressor: Any) -> bool:
    """Upstream's anti-thrash breaker counts a compaction as ineffective when the next real prompt is still over the
    trigger, and after two it blocks automatic compaction (5 min, then one probe). When the floor a compaction leaves
    (system prompt + tools + summary + protected tail) sits at or above the trigger, that blocked compaction outright
    while the chat kept growing: 61K -> 229K in the baseline (device2), 60K -> 170K here before the gateway's hygiene
    pass hit the same breaker. Compacting is worth it again once the chat has grown well past that floor; the next
    compaction still reclaims what was added since, and one compaction per REOPEN_GROWTH x trigger cannot thrash."""
    try:
        at = reopen_at(compressor)
        if at <= 0:
            return False
        key = _session_key(compressor)
        rec = (_pressure.get(key) or {}) if key else {}
        tokens = max(int(getattr(compressor, "last_prompt_tokens", 0) or 0),
                     int(getattr(compressor, "last_real_prompt_tokens", 0) or 0),
                     int(getattr(compressor, "_vixi_pressure", 0) or 0), int(rec.get("real") or 0))
        return tokens >= at
    except Exception:  # noqa: BLE001
        return False


def prepare_band_floor(compressor: Any, band_floor: int, ratio: float) -> int:
    """Where the prepared summary pass starts (CTX-10). Upstream starts it ``ratio`` x trigger below the trigger. While
    the breaker holds compaction until ``reopen_at``, the prompt sits above that band right after every compaction, so
    the next pass started at once and summarised only what the last compaction had kept; everything said until the
    reopen stayed in the tail and the floor ratcheted (eval banners at a 60K trigger: 62K -> 81K -> 96K after each
    compaction). The band then sits the same distance below the reopen point instead."""
    try:
        override = apply_session_override(compressor)
        if override is not None:
            band_floor = int(override * (1 - ratio))
        if int(getattr(compressor, "_ineffective_compression_count", 0) or 0) < 2:
            return band_floor
        at = reopen_at(compressor)
        threshold = int(getattr(compressor, "threshold_tokens", 0) or 0)
        return max(band_floor, at - int(threshold * ratio)) if at > 0 else band_floor
    except Exception:  # noqa: BLE001
        return band_floor
