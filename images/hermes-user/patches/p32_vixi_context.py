"""Context handling in long chats and long tasks (docs/handoffs/context/DESIGN.md CTX-1..CTX-6, CTX-2, CON-2;
``agent/vixi_context.py`` holds the logic, each seam below only calls it).

Seams:
- ``context_compressor._effective_threshold_cap`` / ``_derive_trigger``: the compaction trigger is also capped by the model
  family's absolute value (``compression.vixi_model_threshold_tokens``; Haiku 130K, Sonnet / Opus 150K) (CTX-2).
- ``context_compressor_window._plan_compaction_window``: before the window is planned on a pruned copy, every tool
  result's full text is stashed (archived state.db twins for rows a prune or demotion already stubbed) (CTX-1).
- ``context_compressor._generate_summary`` (inline AND prepare_ahead background pass) and
  ``_build_static_fallback_summary``: the summariser and the anchor index get that full text, images as labels; the
  vixi-memory task digest rides along as context without upstream's provider-context gate that turns prepare_ahead off
  (CTX-1, CON-2).
- ``_serialize_records_for_summary``: per-record bounds (helper results 12K, async helper batches keep every helper) and
  machine rows labelled as not the user's words (CTX-1, CTX-3e).
- ``_build_summary_prompt``: the previous summary without its deterministic sections; latest-value / correction rules;
  an automatic focus no longer says "omit" (CTX-3a, d).
- ``_augment_summary_lean``: cumulative verbatim quotes and anchors across compactions, machine rows and pinned blocks
  never quoted as the user (CTX-3b, e).
- fallback: the previous summary kept whole, not 3,000 chars (CTX-3c).
- ``_derive_auto_focus_topic``: machine rows are not the user's focus (CTX-3e).
- ``_is_summary_stub`` / ``_demote_tool_result_at``: head-preserving prune stubs, still recognised as stubs, that say
  whether the model had already read the result and keep the lines its reply drew on (CTX-6); a pending (unread)
  round too big for the tail's hard share keeps its newest results up to that share instead of none.
- ``run_agent._hydrate_todo_store``: the plan comes back from state.db when compaction archived its rows (CTX-4).
- ``conversation_compression._fold_todo_snapshot``: live state pinned next to the plan at commit (CTX-5).
- ``agent_init._build_context_engine`` / ``ContextCompressor.bind_session_state``: one prepared-compaction state per
  chat, so the api_server's per-request agents splice the summary a previous request prepared (CTX-7).
- ``ContextCompressor._tripped`` / ``should_compress_info`` / ``_apply_real_prompt_verdict``: the anti-thrash breaker
  reopens once the chat has grown well past the floor the last compaction left (CTX-8).
- ``PreparedCompaction._blocked``: while that breaker holds, the prepared pass starts its usual band below the reopen
  point, not right after the last compaction (CTX-10: a pass that early summarised only what the last one kept).
- ``_augment_summary_lean`` (again): every background helper's result ('[ASYNC DELEGATION ...]' rows) is carried
  verbatim in its own cumulative section, so no later summary loses a helper's values (CTX-11).
- ``_store/messages._archive_and_compact_on_conn``: a carried dict without the display kind its row got after the flush
  (async helper results) takes it from the row, so the in-place copy keeps it (CTX-12).
- ``ContextCompressor.should_compress_info``: over the trigger, a compaction waits one model call while the latest tool
  round holds sources read since the chat last wrote anything (bound ``unrecorded_reads``), so they are recorded before
  the compaction drops them, below DEFER_MAX x trigger and the window's share (CTX-13).
- ``COMPRESSION_CONTINUATION_USER_CONTENT``: the row after a mid-turn compaction says it is not a new message and to
  carry on until done (Haiku answered the old wording with a status and ended the turn); the old text stays scaffolding.
- ``persistence/sqlite/conversation/_store/coverage._index_held_dicts``: a held dict whose ``_row_id`` went stale (a carried row re-sequenced by
  an earlier in-place compaction) still claims the live row with its ``message_uid``, so the commit does not clone it
  a second time (CTX-9; eval device2: the phone's message live twice).
"""
from pathlib import Path

from install import edit, must_contain

CC = "agent/context_compressor.py"
WIN = "agent/context_compressor_window.py"
CONV = "agent/conversation_compression.py"
RUN = "run_agent.py"
INIT = "agent/agent_init.py"
COV = "persistence/sqlite/conversation/_store/coverage.py"  # was hermes_state_coverage.py
TAIL = "agent/context_compressor_tail.py"
PREP = "agent/prepared_compaction.py"
MSGS = "persistence/sqlite/conversation/_store/messages.py"  # was hermes_state_messages.py

IMPORT_OLD = "from tools.todo_tool import TODO_INJECTION_HEADER\n"
IMPORT_NEW = IMPORT_OLD + "from agent import vixi_context as _vixi_context  # Vixi p32 (agent/vixi_context.py)\n"

CAP_OLD = ('    def _effective_threshold_cap(self, context_length: int) -> int | None:\n'
           '        """The configured ``threshold_tokens`` cap clamped to the window; None when no cap is configured."""\n'
           '        cap = self.threshold_tokens_cap\n')
CAP_NEW = ('    def _effective_threshold_cap(self, context_length: int, model: str | None = None) -> int | None:\n'
           '        """The configured ``threshold_tokens`` cap clamped to the window; None when no cap is configured."""\n'
           '        cap = self.threshold_tokens_cap\n'
           '        # Vixi p32: the model family\'s absolute trigger (compression.vixi_model_threshold_tokens) also caps it.\n'
           '        cap = _vixi_context.model_threshold_cap(cap, getattr(self, "model", "") if model is None else model)\n')
DERIVE_OLD = "        cap = self._effective_threshold_cap(context_length)\n"
DERIVE_NEW = "        cap = self._effective_threshold_cap(context_length, model)  # Vixi p32: per model family\n"

STUB_OLD = ('    return (s := without_skill_safety_rule(content)).startswith("[") and (" chars)" in s or " chars result)" in s) '
            'and len(s) < 400 or is_demoted_stub(s)\n')
STUB_NEW = ('    return ((s := without_skill_safety_rule(content)).startswith("[") and (" chars)" in s or " chars result)" in s) '
            'and len(s) < 400 or is_demoted_stub(s)\n'
            '            or _vixi_context.is_vixi_stub(s))  # Vixi p32: head-preserving prune stubs (CTX-6) stay stubs\n')
DEMOTE_OLD = '        result[idx] = {**msg, "content": _summarize_tool_result(tool_name, tool_args, content)}\n'
DEMOTE_NEW = ('        result[idx] = {**msg, "content": _vixi_context.prune_stub(  # Vixi p32: head + how to recover (CTX-6)\n'
              '            tool_name, tool_args, content, _summarize_tool_result(tool_name, tool_args, content),\n'
              '            _vixi_context.read_after(result, idx), _vixi_context.reply_after(result, idx))}'
              '  # read already (keeps the lines the reply used), or stubbed before the model saw it\n')

SER_OLD = ("        from agent.agent_runtime_helpers import strip_think_blocks\n        parts = []\n        for msg in turns:\n")
SER_NEW = ("        from agent.agent_runtime_helpers import strip_think_blocks\n        parts = []\n"
           "        _vixi_names = _vixi_context.tool_names(turns)  # Vixi p32\n        for msg in turns:\n")
REC_OLD = ('            if len(content) > self._CONTENT_MAX:\n'
           '                content = elide_middle(content, self._CONTENT_HEAD, self._CONTENT_TAIL)\n'
           '            if role == "tool":\n')
REC_NEW = ('            # Vixi p32: bounded per kind (helper results 12K, async helper batches keep every helper), tool\n'
           '            # results named, machine rows marked as not the user\'s words.\n'
           '            content = _vixi_context.summary_record(self, msg, content, _vixi_names)\n'
           '            if role == "tool":\n')

FB_OLD = "        anchors = self._fallback_anchors(turns_to_summarize)\n"
FB_NEW = ("        turns_to_summarize = _vixi_context.canonical_turns(self, turns_to_summarize)  # Vixi p32: full tool text\n"
          + FB_OLD)
FB_PREV_OLD = "            previous_summary = elide(previous_summary, _FALLBACK_PREVIOUS_SUMMARY_MAX_CHARS)\n"
FB_PREV_NEW = ("            previous_summary = _vixi_context.fallback_previous_summary(self, previous_summary)"
               "  # Vixi p32: kept whole\n")
FB_CAP_OLD = "        summary = elide(summary, _FALLBACK_SUMMARY_MAX_CHARS)\n"
FB_CAP_NEW = "        summary = elide(summary, _FALLBACK_SUMMARY_MAX_CHARS + len(previous_summary_note))  # Vixi p32\n"

LEAN_OLD = ('        if getattr(self, "tail_mode", "lean") != "lean":\n            return summary\n'
            '        for heading, build in (\n')
LEAN_NEW = ('        if getattr(self, "tail_mode", "lean") != "lean":\n            return summary\n'
            '        # Vixi p32: quotes and anchors are cumulative across compactions, machine rows never quoted (CTX-3).\n'
            '        _vixi_augmented = _vixi_context.augment_lean(self, summary, turns_to_summarize)\n'
            '        if _vixi_augmented is not None:\n            return _vixi_augmented\n'
            '        for heading, build in (\n')

GEN_OLD = ("        # Strict-redact inputs that bypass _serialize_for_summary (focus string, prior summary).\n"
           "        if focus_topic:\n")
GEN_NEW = ("        # Vixi p32: the summariser and the anchor index read each tool result's full text, not the prune stub\n"
           "        # (CTX-1), and the chat's task digest rides along (CON-2). The inline summary and the prepare_ahead\n"
           "        # background pass both come through here.\n"
           "        turns_to_summarize = _vixi_context.canonical_turns(self, turns_to_summarize)\n"
           "        memory_context = _vixi_context.with_digest(self, memory_context, turns_to_summarize)\n" + GEN_OLD)

PREV_OLD = "            _bounded_previous_summary = self._bound_summary_input(self._previous_summary)\n"
PREV_NEW = ("            # Vixi p32: without its quotes / anchors / recovery sections (merged back after generation).\n"
            "            _bounded_previous_summary = self._bound_summary_input(_vixi_context.prompt_previous_summary(self))\n")
FOCUS_OLD = "        # Focus guidance goes last so it takes precedence.\n        if focus_topic:\n"
FOCUS_NEW = ("        instructions += _vixi_context.summary_rules(focus_topic, summary_budget)  # Vixi p32: latest value, length\n"
             "        if _vixi_context.is_auto_focus(focus_topic):\n"
             "            focus_topic = None  # Vixi p32: the automatic focus got soft wording above, not the 'omit' rule\n"
             + FOCUS_OLD)

AUTO_OLD = ('            if msg.get("role") != "user" or cls._is_synthetic_compression_user_turn(msg) or msg.get("display_kind"):\n'
            '                continue\n')
AUTO_NEW = AUTO_OLD + ('            if _vixi_context.is_machine_row(msg):  # Vixi p32: wake / resume / merge turns are not the user\n'
                       '                continue\n')

WIN_OLD = ("        working, pruned_count = self._prune_old_tool_results(\n"
           "            messages, protect_tail_count=self.protect_last_n, protect_tail_tokens=self.tail_token_budget,\n"
           "        )\n")
WIN_NEW = ("        try:  # Vixi p32: keep every tool result's full text for the summariser (agent/vixi_context.py, CTX-1)\n"
           "            from agent.vixi_context import stash_canonical as _vixi_stash_canonical\n"
           "            _vixi_stash_canonical(self, messages)\n"
           "        except Exception:\n"
           "            pass\n" + WIN_OLD)

LIVE_OLD = "    todo_snapshot = agent._todo_store.format_for_injection()\n"
LIVE_NEW = (LIVE_OLD + "    try:  # Vixi p32: pin what is still running next to the plan, computed at commit (CTX-5)\n"
            "        from agent.vixi_context import with_live_state as _vixi_with_live_state\n"
            "        todo_snapshot = _vixi_with_live_state(agent, todo_snapshot)\n"
            "    except Exception:\n"
            "        pass\n")

TODO_OLD = "        found = self._latest_todo_response(history)\n        if found is not None:\n"
TODO_NEW = ("        found = self._latest_todo_response(history)\n"
            "        if found is None:  # Vixi p32: compaction archived the todo rows; state.db still has them (CTX-4)\n"
            "            try:\n"
            "                from agent.vixi_context import todo_from_db as _vixi_todo_from_db\n"
            "                found = _vixi_todo_from_db(self)\n"
            "            except Exception:\n"
            "                found = None\n"
            "        if found is not None:\n")


PREP_OLD = ("        from agent.prepared_compaction import PreparedCompaction\n"
            "        _cc.prepared_compaction = PreparedCompaction()\n")
PREP_NEW = ("        from agent.prepared_compaction import PreparedCompaction\n"
            "        from agent import vixi_context as _vixi_context  # Vixi p32: one prepared state per chat (CTX-7)\n"
            "        _cc.prepared_compaction = _vixi_context.shared_prepared(getattr(_cc, \"_session_id\", \"\"), PreparedCompaction)\n")
BIND_OLD = ('        self._session_db, self._persistence = session_db, persistence\n'
            '        self._session_id = session_id or ""\n'
            '        self._summary_failure_cooldown_until = 0.0\n')
BIND_NEW = ('        self._session_db, self._persistence = session_db, persistence\n'
            '        self._session_id = session_id or ""\n'
            '        if self.prepared_compaction is not None:  # Vixi p32: the new session\'s shared prepared state (CTX-7)\n'
            '            self.prepared_compaction = _vixi_context.shared_prepared(self._session_id, type(self.prepared_compaction))\n'
            '        self._summary_failure_cooldown_until = 0.0\n')

TRIP_OLD = "        return self._ineffective_compression_count >= 2\n"
TRIP_NEW = ("        # Vixi p32: reopened once the chat has grown well past the floor the last compaction left (CTX-8)\n"
            "        return self._ineffective_compression_count >= 2 and not _vixi_context.breaker_reopens(self)\n")
PRESS_OLD = "        tokens = prompt_tokens if prompt_tokens is not None else self.last_prompt_tokens\n"
PRESS_NEW = PRESS_OLD + "        self._vixi_pressure = tokens  # Vixi p32: the breaker sees the size being judged (CTX-8)\n"
DEFER_OLD = ("        if tokens < self.threshold_tokens:\n"
             "            return False, None\n"
             "        if self._automatic_compression_blocked():\n")
DEFER_NEW = ("        if tokens < self.threshold_tokens:\n"
             "            return False, None\n"
             "        if _vixi_context.defer_for_unrecorded(self, tokens):  # Vixi p32: record before compaction (CTX-13)\n"
             "            return False, None\n"
             "        if self._automatic_compression_blocked():\n")
REAL_OLD = "            self.last_real_prompt_tokens = self.last_prompt_tokens\n"
REAL_NEW = REAL_OLD + ("            _vixi_context.note_real_prompt(  # Vixi p32: per-chat real size and post-compaction floor (CTX-8)\n"
                       "                self, self.last_prompt_tokens, bool(getattr(self, \"_verify_compaction_cleared_threshold\", False)))\n")

UID_OLD = ("            by_row.setdefault(row_id, (index, identity, uid))\n"
           "        elif uid is not None:\n"
           "            by_uid.setdefault(uid, []).append((index, identity))\n")
UID_NEW = ("            by_row.setdefault(row_id, (index, identity, uid))\n"
           "        if uid is not None:  # Vixi p32: a stale _row_id still claims the live copy of its uid (CTX-9)\n"
           "            by_uid.setdefault(uid, []).append((index, identity))\n")

BAND_OLD = "        band_floor = int(compressor.threshold_tokens * (1 - PREPARE_BAND_RATIO))\n"
BAND_NEW = ("        from agent import vixi_context as _vixi_context  # Vixi p32: the band follows a held breaker (CTX-10)\n"
            "        band_floor = _vixi_context.prepare_band_floor(\n"
            "            compressor, int(compressor.threshold_tokens * (1 - PREPARE_BAND_RATIO)), PREPARE_BAND_RATIO)\n")

DISP_OLD = "    proved = _proved_coverage(holder, conn, session_id, covered_ids, unresolved_held, watermark)\n"
DISP_NEW = ("    try:  # Vixi p32: carried rows keep a display kind stamped after their flush (CTX-12)\n"
            "        from agent import vixi_context as _vixi_context\n"
            "        _vixi_context.carry_display_columns(holder, conn, session_id, compacted_messages)\n"
            "    except ImportError:\n"
            "        pass\n" + DISP_OLD)

SPARE_OLD = "        spared = self._spared_pending_tool_round(result)\n"
SPARE_NEW = ("        spared = _vixi_context.spare_pending(self, result)  # Vixi p32: an oversized unread round keeps its "
             "newest results up to the share\n")


# The continuation row after a mid-turn compaction read like a new turn: Haiku answered it with a progress status and
# ended the turn ("I've read 5 of the 24 ... I'll keep reading them") in 60K-trigger runs (long-task lane). The old
# wording stays recognised as scaffolding for rows already in state.db.
MARK_OLD = ('COMPRESSION_CONTINUATION_USER_CONTENT = (\n'
            '    "Continue from the compressed conversation context above. "\n'
            '    "This marker exists because no human user turn was available."\n'
            ')\n')
MARK_NEW = ('COMPRESSION_CONTINUATION_USER_CONTENT = (  # Vixi p32: not a new turn; carry on\n'
            '    "Continue from the compressed conversation context above. This is not a new message: carry on with the "\n'
            '    "work in progress where you left off until it is done, without stopping to report progress or to ask "\n'
            '    "whether to go on."\n'
            ')\n'
            '_VIXI_UPSTREAM_CONTINUATION = (\n'
            '    "Continue from the compressed conversation context above. "\n'
            '    "This marker exists because no human user turn was available."\n'
            ')\n')
MARKSET_OLD = "            COMPRESSION_CONTINUATION_USER_CONTENT, _LEGACY_COMPRESSION_CONTINUATION_USER_CONTENT,\n"
MARKSET_NEW = ("            COMPRESSION_CONTINUATION_USER_CONTENT, _LEGACY_COMPRESSION_CONTINUATION_USER_CONTENT,\n"
               "            _VIXI_UPSTREAM_CONTINUATION,\n")


TAIL_ROUNDS_OLD = "_LEAN_TAIL_KEEP_TOOL_ROUNDS = 6\n"
TAIL_ROUNDS_NEW = "_LEAN_TAIL_KEEP_TOOL_ROUNDS = 4  # Vixi p32: keep newest 4 tool rounds verbatim; older tail tool outputs demote to session_search stubs\n"

def apply(root: Path) -> list[Path]:
    return [
        edit(root / CC, (IMPORT_OLD, IMPORT_NEW), (CAP_OLD, CAP_NEW), (DERIVE_OLD, DERIVE_NEW), (STUB_OLD, STUB_NEW),
             (DEMOTE_OLD, DEMOTE_NEW), (SER_OLD, SER_NEW), (REC_OLD, REC_NEW), (FB_OLD, FB_NEW), (FB_PREV_OLD, FB_PREV_NEW),
             (FB_CAP_OLD, FB_CAP_NEW), (LEAN_OLD, LEAN_NEW), (GEN_OLD, GEN_NEW), (PREV_OLD, PREV_NEW),
             (FOCUS_OLD, FOCUS_NEW), (AUTO_OLD, AUTO_NEW), (BIND_OLD, BIND_NEW),
             (TRIP_OLD, TRIP_NEW), (PRESS_OLD, PRESS_NEW), (DEFER_OLD, DEFER_NEW), (REAL_OLD, REAL_NEW), (SPARE_OLD, SPARE_NEW),
             (MARK_OLD, MARK_NEW), (MARKSET_OLD, MARKSET_NEW)),
        edit(root / WIN, (WIN_OLD, WIN_NEW)),
        edit(root / CONV, (LIVE_OLD, LIVE_NEW)),
        edit(root / RUN, (TODO_OLD, TODO_NEW)),
        edit(root / INIT, (PREP_OLD, PREP_NEW)),
        edit(root / COV, (UID_OLD, UID_NEW)),
        edit(root / PREP, (BAND_OLD, BAND_NEW)),
        edit(root / MSGS, (DISP_OLD, DISP_NEW)),
        edit(root / TAIL, (TAIL_ROUNDS_OLD, TAIL_ROUNDS_NEW)),
    ]


def verify(root: Path) -> None:
    must_contain(root / CC, "from agent import vixi_context as _vixi_context", "_vixi_context.model_threshold_cap(",
                 "self._effective_threshold_cap(context_length, model)", "_vixi_context.is_vixi_stub(s)",
                 "_vixi_context.prune_stub(", "_vixi_context.read_after(result, idx)", "_vixi_context.reply_after(result, idx)", "_vixi_context.spare_pending(self, result)", "_vixi_context.tool_names(turns)", "_vixi_context.summary_record(",
                 "_vixi_context.fallback_previous_summary(", "len(previous_summary_note))  # Vixi p32",
                 "_vixi_context.augment_lean(", "turns_to_summarize = _vixi_context.canonical_turns(self, turns_to_summarize)\n"
                 "        memory_context = _vixi_context.with_digest(", "_vixi_context.prompt_previous_summary(self)",
                 "instructions += _vixi_context.summary_rules(focus_topic, summary_budget)", "_vixi_context.is_machine_row(msg)",
                 "self.prepared_compaction = _vixi_context.shared_prepared(self._session_id,",
                 "not _vixi_context.breaker_reopens(self)", "self._vixi_pressure = tokens", "_vixi_context.defer_for_unrecorded(self, tokens)", "_vixi_context.note_real_prompt(",
                 "_VIXI_UPSTREAM_CONTINUATION,", "This is not a new message: carry on")
    must_contain(root / WIN, "_vixi_stash_canonical(self, messages)")
    must_contain(root / CONV, "_vixi_with_live_state(agent, todo_snapshot)")
    must_contain(root / RUN, "_vixi_todo_from_db(self)")
    must_contain(root / INIT, "_vixi_context.shared_prepared(getattr(_cc, \"_session_id\", \"\"), PreparedCompaction)")
    must_contain(root / COV, "Vixi p32: a stale _row_id still claims the live copy of its uid")
    must_contain(root / PREP, "band_floor = _vixi_context.prepare_band_floor(")
    must_contain(root / MSGS, "_vixi_context.carry_display_columns(holder, conn, session_id, compacted_messages)")
    must_contain(root / TAIL, "_LEAN_TAIL_KEEP_TOOL_ROUNDS = 4")
