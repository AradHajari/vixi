"""p65: keep the system prompt byte-stable across compaction unless static tiers changed (prompt cache, 2026-11-29).

At every compaction boundary upstream calls ``_rebuild_system_prompt_at_boundary`` which invalidates and rebuilds
the full system prompt. On Vixi chats the volatile tail (``hermes-cloud.now`` minute timestamp, ``<memory-data>``
fact count / project summary churn, ``hermes-cloud.z-connections``) changed on 11 of 12 compactions even when
instructions, SOUL, skills, and tools were completely untouched — wiping the ~20K static ``system + tools`` cache
prefix to ``cache_read=0`` after every compaction.

Because Vixi already delivers fresh time (``Now: ...``), memory recall (``<memory-context>``), device changes, and
connection changes on the newest user turn, replacing the cached system prompt solely for volatile-tail churn has
zero quality benefit and burns the entire static prefix cache.

Fix: in ``agent/conversation_compression.py``, before committing a rebuilt prompt, compare the ``stable`` + ``context``
prefix (SOUL, guidance, tools, coding context, caller system_message, project context files). If the stored prompt
still starts with the rebuilt ``stable`` + ``context`` tiers AND the tool definitions did not change, keep
``cached_system_prompt`` verbatim (preserving byte and object identity so ``system + tools`` stays cached). If
anything in ``stable``/``context`` or ``tools`` actually changed (an app update, SOUL edit, config/model change, or
explicit ``/prompt`` refresh), commit the new prompt as upstream does.
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/conversation_compression.py"

OLD = r'''    cached_system_prompt = agent._cached_system_prompt
    agent._invalidate_system_prompt()

    # Refresh dynamic tool schemas at the same admitted-commit boundary that rebuilds the system prompt
    # (maintainer-directed, #95681 arc): forever-sessions (Bot Mode chats, gateway channels) never
    # restart, so compaction is the ONLY point where a config change — image model swap, delegation
    # depth, code_execution mode — can reach agent.tools. The prompt cache is already broken here, so
    # the refresh is free; when nothing changed the snapshot is byte-equal and we keep the existing list
    # object (identity matters to provider-side tool-block caching on some backends).
    try:
        _refresh_agent_tool_definitions(agent)
    except Exception:
        logger.warning(
            "compaction tool-definition refresh failed; keeping the session's existing tool snapshot", exc_info=True
        )

    # ALWAYS rebuild the prompt here: keeping old bytes meant prompt-builder changes
    # never reached long sessions. Equal bytes keep KV; preserve object identity.
    # ALWAYS rebuild the prompt at the admitted-commit boundary (maintainer-directed, #95681 arc). The
    # previous "keep-prompt" containment branch put the OLD bytes back whenever the reloaded memory blocks
    # were already embedded — which meant prompt-builder changes (guidance diets, new blocks, renames) NEVER
    # reached a long-lived session. The cache argument for keeping bytes was hollow: when nothing changed,
    # the rebuild is byte-identical and local KV prefixes survive on equality; when something changed, the
    # cache was stale by definition and propagation is the point. Preserve OBJECT identity on byte-equality
    # for backends that key on it.
    rebuilt_system_prompt = agent._build_system_prompt(system_message)
    if cached_system_prompt is not None and rebuilt_system_prompt == cached_system_prompt:
        new_system_prompt = agent._cached_system_prompt = cached_system_prompt
        from agent.system_prompt import reconstruct_static_prefix
        reconstruct_static_prefix(agent, system_message=system_message, log_label="compression keep-prompt")
    else:
        new_system_prompt = agent._cached_system_prompt = rebuilt_system_prompt
'''

NEW = r'''    cached_system_prompt = agent._cached_system_prompt
    _vixi_prev_tools = getattr(agent, "tools", None)  # Vixi p65: detect real tool-schema change
    agent._invalidate_system_prompt()

    # Refresh dynamic tool schemas at the same admitted-commit boundary that rebuilds the system prompt
    # (maintainer-directed, #95681 arc): forever-sessions (Bot Mode chats, gateway channels) never
    # restart, so compaction is the ONLY point where a config change — image model swap, delegation
    # depth, code_execution mode — can reach agent.tools. The prompt cache is already broken here, so
    # the refresh is free; when nothing changed the snapshot is byte-equal and we keep the existing list
    # object (identity matters to provider-side tool-block caching on some backends).
    try:
        _refresh_agent_tool_definitions(agent)
    except Exception:
        logger.warning(
            "compaction tool-definition refresh failed; keeping the session's existing tool snapshot", exc_info=True
        )

    # ALWAYS rebuild the prompt here: keeping old bytes meant prompt-builder changes
    # never reached long sessions. Equal bytes keep KV; preserve object identity.
    # ALWAYS rebuild the prompt at the admitted-commit boundary (maintainer-directed, #95681 arc). The
    # previous "keep-prompt" containment branch put the OLD bytes back whenever the reloaded memory blocks
    # were already embedded — which meant prompt-builder changes (guidance diets, new blocks, renames) NEVER
    # reached a long-lived session. The cache argument for keeping bytes was hollow: when nothing changed,
    # the rebuild is byte-identical and local KV prefixes survive on equality; when something changed, the
    # cache was stale by definition and propagation is the point. Preserve OBJECT identity on byte-equality
    # for backends that key on it.
    rebuilt_system_prompt = agent._build_system_prompt(system_message)
    # Vixi p65: keep cached_system_prompt when only volatile-tail metadata (timestamp, memory counts,
    # plugin snapshots) drifted — SOUL/guidance/context/tools are unchanged, and Vixi injects fresh
    # time/memory/connections on the user turn. Keeps the ~20K static system+tools prefix cached.
    _vixi_keep_cached = False
    if cached_system_prompt is not None and rebuilt_system_prompt != cached_system_prompt:
        try:
            _vixi_tools_same = getattr(agent, "tools", None) == _vixi_prev_tools
            if _vixi_tools_same:
                from agent.system_prompt import build_system_prompt_parts
                _vixi_parts = build_system_prompt_parts(agent, system_message=system_message)
                _vixi_static = "\n\n".join(p for p in (_vixi_parts.get("stable"), _vixi_parts.get("context")) if p)
                if _vixi_static and cached_system_prompt.startswith(_vixi_static):
                    _vixi_keep_cached = True
        except Exception:  # noqa: BLE001 - fail open to upstream rebuild
            _vixi_keep_cached = False
    if cached_system_prompt is not None and (rebuilt_system_prompt == cached_system_prompt or _vixi_keep_cached):
        new_system_prompt = agent._cached_system_prompt = cached_system_prompt
        from agent.system_prompt import reconstruct_static_prefix
        reconstruct_static_prefix(agent, system_message=system_message, log_label="compression keep-prompt")
    else:
        new_system_prompt = agent._cached_system_prompt = rebuilt_system_prompt
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "Vixi p65", "_vixi_keep_cached")
