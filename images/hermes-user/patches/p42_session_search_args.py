"""session_search ergonomics (R3-H2, docs/benchmarks/locomo/LOG.md): any-word retry, batched ``calls``, explicit
errors for malformed arguments (tools/vixi_session_args.py), and session_search kept direct once the user has past chats.

1. ``tools/session_search_tool.py``: the module-level ``session_search`` is wrapped (any-word retry on an empty
   discovery answer) and the registry handler routes ``calls`` / malformed arguments.
2. ``agent/inline_tool_executors.py``: the inline executor (the path a normal call takes) routes the raw arguments
   before upstream's argument mapping drops ``calls``.
3. ``tools/deferral.py`` (was tools/tool_search.py): ``VIXI_KEEP_DIRECT`` (set by the hermes-cloud plugin, recall.keep_direct) names deferred
   tools to keep in the request this assembly; ``is_deferrable_tool_name`` honours it. The plugin keeps session_search
   direct once the account has past chats (a lookup without tool_search; ~8 tool_search calls of ~4 s in one task).
4. ``tools/schemas.py`` (was model_tools.py): the tool-definition memo key carries that set, so the change takes effect without a restart.
"""
from pathlib import Path

from install import edit, must_contain

SST = "tools/session_search_tool.py"
SST_OLD = '''    check_fn=check_session_search_requirements,
    emoji="🔍")
'''
SST_NEW = SST_OLD + '''
# Vixi p42: any-word retry on an empty discovery answer; batched calls and malformed arguments (vixi_session_args.py)
from tools import vixi_session_args as _vixi_session_args  # noqa: E402
session_search = _vixi_session_args.wrap_search(session_search)
_vixi_session_args.wrap_entry(registry, "session_search")
'''

ITE = "agent/inline_tool_executors.py"
ITE_OLD = '''def _session_search(agent, args: dict, ctx: InlineToolContext) -> Any:
    session_db = agent._get_session_db_for_recall()
'''
ITE_NEW = '''def _session_search(agent, args: dict, ctx: InlineToolContext) -> Any:
    from tools import vixi_session_args as _vixi_ssa  # Vixi p42: batched calls, malformed arguments
    routed = _vixi_ssa.route(args, lambda a: _session_search(agent, a, ctx))
    if routed is not None:
        return routed
    session_db = agent._get_session_db_for_recall()
'''

TS = "tools/deferral.py"  # tools/tool_search.py is a shim to it now
TS_DEF_OLD = 'VIXI_NAMED_TOOLS = ""\n'
TS_DEF_NEW = TS_DEF_OLD + '''# Vixi p42: a callable -> names in the deferral list kept direct right now (hermes_plugin/recall.keep_direct).
VIXI_KEEP_DIRECT = None


def vixi_keep_direct() -> frozenset:
    try:
        return frozenset(VIXI_KEEP_DIRECT() or ()) if VIXI_KEEP_DIRECT else frozenset()
    except Exception:
        return frozenset()
'''
TS_DEFER_OLD = '''    if defer_tools is not None and name in defer_tools:
        return True
'''
TS_DEFER_NEW = '''    if defer_tools is not None and name in defer_tools and name not in vixi_keep_direct():  # Vixi p42
        return True
'''

MT = "tools/schemas.py"  # model_tools.py is a compat module now
MT_OLD = '''        _is_delegated_child_context(), _is_dispatcher_owned_worker(), profile_scope, check_fn_cache_epoch(),
        hosted_scope() is not None,
    )
'''
MT_NEW = '''        _is_delegated_child_context(), _is_dispatcher_owned_worker(), profile_scope, check_fn_cache_epoch(),
        hosted_scope() is not None,
        __import__("tools.deferral", fromlist=["vixi_keep_direct"]).vixi_keep_direct(),  # Vixi p42
    )
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / SST, (SST_OLD, SST_NEW)), edit(root / ITE, (ITE_OLD, ITE_NEW)),
            edit(root / TS, (TS_DEF_OLD, TS_DEF_NEW), (TS_DEFER_OLD, TS_DEFER_NEW)), edit(root / MT, (MT_OLD, MT_NEW))]


def verify(root: Path) -> None:
    must_contain(root / SST, "_vixi_session_args.wrap_search(session_search)", '_vixi_session_args.wrap_entry(registry')
    must_contain(root / ITE, "_vixi_ssa.route(args")
    must_contain(root / TS, "VIXI_KEEP_DIRECT = None", "name not in vixi_keep_direct()")
    must_contain(root / MT, "vixi_keep_direct(),  # Vixi p42")
