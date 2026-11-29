"""A chat's history never resolves to one of its helpers' transcripts (QA-016).

``SessionDB.resolve_resume_session_id`` (``GET /api/sessions/{id}/messages``, delegation delivery in ``gateway/wake.py``,
``POST /v1/runs`` and delegate control all use it) walks ``parent_session_id`` forward to the newest child that carries no
``_branched_from`` / ``_delegate_from`` / ``_reset_from`` marker, meant for compression continuations. Upstream only
skips ``source='tool'`` children, so a helper (``source='subagent'``) whose row lost its ``_delegate_from`` marker
hijacked the whole chat: after a refresh the web showed the trade researcher's 57 rows instead of the final answer and
three file cards, and the lead's "delegation complete" notice was delivered into that helper.

Three seams:

1. The resolver also skips ``source='subagent'`` children and only steps into a child whose parent has ENDED. A
   compression continuation always ends its parent first (``publish_compression_child`` closes the parent and inserts
   the child in one transaction), so a live parent never has a continuation to follow.
2. Why the marker went missing: ``delegate_tool_child_run._reserve_child_transcript`` reserves the in-process child row
   with ``model_config`` NULL. Once an operator prompt refresh exists (``hermes sessions refresh-prompts``, the Vixi
   sidecar requests one on every prompt-source change), the child's first prompt build stamps
   ``{"prompt_refresh_epoch": n}`` (and ``_usage_anchor``) into that NULL config BEFORE the constructor upsert runs,
   and the keep-existing upsert then keeps the sidecar-only config and drops the constructor's, including
   ``_delegate_from``. For a ``subagent`` row whose stored config lacks the marker while the incoming constructor
   config has it, the upsert now merges: constructor keys fill in under the stored ones (stored keys win), so the
   epoch / usage sidecars stay and the lineage marker lands.
3. The compression-chain step (``get_compression_tip``, the resolver's first move) has the same marker-only filter
   and prefers a LIVE child: a chat that compressed while an unmarked helper of the ended row was still running (the
   rows seam 2 cannot fix retroactively) resolved to that helper. A non-helper session's continuation is never a
   ``subagent`` row; a helper's own compression chain (subagent under subagent) is unchanged.

Upstream PR: "state: resume resolution skips subagent children and live parents; constructor upsert keeps
_delegate_from after an early sidecar write".
"""
from pathlib import Path

from install import edit, must_contain

MESSAGES = "hermes_state_messages.py"
LIFECYCLE = "hermes_state_worker_lifecycle.py"
COMPRESSION = "hermes_state_compression.py"

RESOLVE_OLD = (
    "                        f\"  AND NOT {_legacy_reset_child_sql('child', _RESET_END_REASONS_SQL)} \"\n"
    "                        \"  AND COALESCE(child.source, '') != 'tool' \"\n"
    "                        \"ORDER BY child.started_at DESC, child.id DESC LIMIT 1\", (current,)).fetchone()\n")
RESOLVE_NEW = (
    "                        f\"  AND NOT {_legacy_reset_child_sql('child', _RESET_END_REASONS_SQL)} \"\n"
    "                        # Vixi p17: a helper (subagent) is never the chat's continuation, and a compression\n"
    "                        # continuation only exists under a parent that has ended (QA-016).\n"
    "                        \"  AND COALESCE(child.source, '') NOT IN ('tool', 'subagent') \"\n"
    "                        \"  AND EXISTS (SELECT 1 FROM sessions AS vixi_parent WHERE vixi_parent.id = child.parent_session_id \"\n"
    "                        \"              AND vixi_parent.ended_at IS NOT NULL) \"\n"
    "                        \"ORDER BY child.started_at DESC, child.id DESC LIMIT 1\", (current,)).fetchone()\n")

UPSERT_OLD = (
    "               model_config = CASE\n"
    "                   WHEN excluded.model_config IS NOT NULL\n")
UPSERT_NEW = (
    "               model_config = CASE\n"
    "                   WHEN sessions.source = 'subagent'\n"
    "                        AND excluded.model_config IS NOT NULL\n"
    "                        AND sessions.model_config IS NOT NULL\n"
    "                        AND json_type(excluded.model_config, '$._delegate_from') IS NOT NULL\n"
    "                        AND json_type(sessions.model_config, '$._delegate_from') IS NULL\n"
    "                   THEN json_patch(excluded.model_config, sessions.model_config)\n"
    "                   WHEN excluded.model_config IS NOT NULL\n")

CHAIN_OLD = (
    "                      AND COALESCE(child.source, '') != 'tool'\n"
    "                    ORDER BY\n")
CHAIN_NEW = (
    "                      AND COALESCE(child.source, '') != 'tool'\n"
    "                      AND NOT (COALESCE(child.source, '') = 'subagent' AND COALESCE(parent.source, '') != 'subagent')\n"
    "                    ORDER BY\n")


def apply(root: Path) -> list[Path]:
    return [edit(root / MESSAGES, (RESOLVE_OLD, RESOLVE_NEW)), edit(root / LIFECYCLE, (UPSERT_OLD, UPSERT_NEW)),
            edit(root / COMPRESSION, (CHAIN_OLD, CHAIN_NEW))]


def verify(root: Path) -> None:
    must_contain(root / MESSAGES, "NOT IN ('tool', 'subagent')", "vixi_parent.ended_at IS NOT NULL")
    must_contain(root / LIFECYCLE, "THEN json_patch(excluded.model_config, sessions.model_config)")
    must_contain(root / COMPRESSION, "COALESCE(child.source, '') = 'subagent' AND COALESCE(parent.source, '') != 'subagent'")
