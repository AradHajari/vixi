"""Swarm extensions of delegate_task: per-task device/board/budget/timeout, run title, lineage, root-chat approvals
(docs/SWARM.md §4, lane A2).

Every seam calls ``tools/vixi_swarm.py`` (copied in by install.py), a fail-soft dispatcher the hermes-cloud plugin fills
at load (``hermes_plugin/delegation_ext.py``). Without the plugin, or when a hook raises, each call returns the value that
leaves upstream exactly as it was.

- schema: ``tasks[].node / board_item / budget_usd / timeout_s`` and top-level ``run_title``; the description gains the
  device + coordination rules and no longer says children cannot ask questions (they have ask_user);
- ``run_title`` reaches ``delegate_task`` from both dispatch paths (``AIAgent._dispatch_delegate_task`` and the registry
  handler);
- ``prepare`` after task validation (may refuse: run budget spent / run paused), ``child_built`` per built child,
  ``child_started`` / ``child_finished`` / ``child_ended`` around ``_run_single_child``;
- the subagent approval callback asks the root chat (``vixi_swarm.approval_callback``) instead of auto-denying;
- the inline executor hands the tool call id + top-level ``budget_usd`` to ``prepare`` (``_vixi_delegate_call``);
- the progress relay carries ``swarm_run_id``, ``member_id``, ``node``, ``board_item`` on every ``subagent.*`` event
  (p01 forwards them through ``vixi_events.SUBAGENT_KEYS``);
- the batch-complete notice for a unit that is the whole call (Vixi keeps ``independent_completions`` off) says it is
  the call's one report instead of "other units report separately".
Upstream PR: none (Vixi product layer); the seams are small enough to rebase by hand.
"""
from pathlib import Path

from install import edit, must_contain

DT = "agent/subagents/spawn.py"
TOOL = "tools/delegate_task_tool.py"  # v0.23.6: the schema, description and registration left spawn.py
CFG = "agent/subagents/config.py"
PROG = "agent/subagents/progress.py"
AGENT = "run_agent.py"
INLINE = "agent/inline_tool_executors.py"
PROV = "agent/delegation_provider.py"
NOTIFY = "agent/completion_notices/rendering.py"

IMPORT_OLD = "from utils import is_truthy_value\n"
IMPORT_NEW = IMPORT_OLD + "from tools import vixi_swarm as _vixi_swarm  # Vixi p08 (docs/SWARM.md §4)\n"
TOOL_IMPORT_OLD = "from tools.registry import registry\n"
TOOL_IMPORT_NEW = TOOL_IMPORT_OLD + "from tools import vixi_swarm as _vixi_swarm  # Vixi p08 (docs/SWARM.md §4)\n"
SIG_OLD = "    credentials_cfg: Optional[dict[str, Any]] = None,\n) -> str:\n"
SIG_NEW = "    credentials_cfg: Optional[dict[str, Any]] = None,\n    run_title: Optional[str] = None,\n) -> str:\n"
PREP_OLD = "    task_list, err = _normalize_task_list(goal, context, tasks, output_schema, top_role, max_children)\n"
PREP_NEW = PREP_OLD + ("    if not err:  # Vixi p08: node/board/budget fields, default output schema, per-run budget gate\n"
                       "        err = _vixi_swarm.prepare(parent_agent, task_list, run_title=run_title, output_schema=output_schema)\n")
BUILT_OLD = "                child._delegate_output_schema = _task_schema\n"
BUILT_NEW = BUILT_OLD + "        _vixi_swarm.child_built(parent_agent, child, t)  # Vixi p08\n"
START_OLD = "    run = _ChildRun(child, parent_agent, task_index, goal, _subagent_id, child_progress_cb, heartbeat=heartbeat)\n"
START_NEW = START_OLD + "    run.goal = _vixi_swarm.child_started(child, parent_agent, run.goal)  # Vixi p08: lineage, approvals, context pack\n"
FAIL_OLD = "        if failure_entry is not None:\n            return run.settle(failure_entry)\n"
FAIL_NEW = ("        if failure_entry is not None:\n            _vixi_swarm.child_finished(child, failure_entry)  # Vixi p08\n"
            "            return run.settle(failure_entry)\n")
DONE_OLD = "        entry = _build_result_entry(child, result, task_index, duration, schema)\n"
DONE_NEW = DONE_OLD + "        _vixi_swarm.child_finished(child, entry)  # Vixi p08: offload, lineage, spend\n"
END_OLD = ("        run.cleanup(heartbeat=heartbeat, child_pool=child_pool, leased_cred_id=leased_cred_id, "
           "close_deferred=_child_close_deferred)\n")
END_NEW = "        _vixi_swarm.child_ended(child)  # Vixi p08\n" + END_OLD
TASKS_OLD = '                    },\n                    "required": ["goal"],\n'
TASKS_NEW = '                        **_vixi_swarm.TASK_FIELDS,  # Vixi p08\n' + TASKS_OLD
TOP_OLD = "            # `background` (bool) is also accepted"
TOP_NEW = "            **_vixi_swarm.TOP_FIELDS,  # Vixi p08\n" + TOP_OLD
TAIL_OLD = ('    "- Children inherit the parent model unless pinned via delegation.provider / delegation.model in config.yaml."\n'
            ')\n')
TAIL_NEW = ('    "- Children inherit the parent model unless pinned via delegation.provider / delegation.model in config.yaml."\n'
            ') + _vixi_swarm.DESCRIPTION_ADDENDUM  # Vixi p08\n')
ASK_OLD = '    "- Tasks needing user interaction -> subagents cannot ask questions\\n"\n'
ASK_NEW = '    + _vixi_swarm.QUESTIONS_NEW +  # Vixi p08: children have ask_user\n'
REG_OLD = '        images=args.get("images"), action=args.get("action"),'
REG_NEW = '        images=args.get("images"), run_title=args.get("run_title"), action=args.get("action"),'
CB_OLD = "        return _subagent_auto_approve\n    return _subagent_auto_deny\n"
CB_NEW = ("        return _subagent_auto_approve\n"
          "    from tools import vixi_swarm as _vixi_swarm  # Vixi p08: a child's ask goes to the ROOT chat, not a silent deny\n"
          "    _root_cb = _vixi_swarm.approval_callback()\n"
          "    return _root_cb if _root_cb is not None else _subagent_auto_deny\n")
PROG_OLD = 'for src, dst in (("session_id", "child_session_id"), ("delegation_id", "delegation_id")):'
PROG_NEW = ('for src, dst in (("session_id", "child_session_id"), ("delegation_id", "delegation_id"),  # + Vixi p08\n'
            '                         ("swarm_run_id", "swarm_run_id"), ("member_id", "member_id"), ("node", "node"),\n'
            '                         ("board_item", "board_item")):')
AGENT_OLD = 'background=not (getattr(self, "_delegate_depth", 0) > 0), images=function_args.get("images"),\n'
AGENT_NEW = ('background=not (getattr(self, "_delegate_depth", 0) > 0), images=function_args.get("images"),\n'
             '            run_title=function_args.get("run_title"),  # Vixi p08\n')
# The model's delegate_task runs as an inline executor: its tool call id (where the app draws the run card) and the
# top-level `budget_usd` (run budget; upstream's delegate_task has no such parameter) reach delegation_ext.prepare
# through one attribute on the calling agent, read and cleared there.
INLINE_OLD = '    "delegate_task": lambda agent, args, ctx: agent._dispatch_delegate_task(args),\n'
INLINE_NEW = ('    "delegate_task": lambda agent, args, ctx: (setattr(agent, "_vixi_delegate_call", {  # Vixi p08\n'
              '        "call_id": ctx.tool_call_id, "budget_usd": args.get("budget_usd")}), agent._dispatch_delegate_task(args))[1],\n')

# v0.23: agent/subagents/routes.py refuses a task key that the session's delegation backend did not declare and that is
# not core-owned (RESERVED_TASK_PARAMETERS). Our per-task swarm fields are core-owned on Vixi (p08 adds them to the schema
# for every backend), so they join the reserved set: they pass the gate under any backend and no plugin can redefine them.
RES_OLD = '    "acp_command", "acp_args", "provider", "model", "base_url", "api_key", "api_mode",\n})\n'
RES_NEW = RES_OLD + ("from tools import vixi_swarm as _vixi_swarm  # Vixi p08: swarm task fields are core-owned\n"
                     "RESERVED_TASK_PARAMETERS = RESERVED_TASK_PARAMETERS | frozenset(_vixi_swarm.TASK_FIELDS)\n")


DEPTH_OLD = (
    '            f"Delegation depth limit reached (depth={depth}, max_spawn_depth={max_spawn}). Raise "\n'
    '            f"delegation.max_spawn_depth in config.yaml if deeper nesting is required (no hard ceiling, but each level "\n'
    '            f"multiplies API cost)."\n')
# QA-110: the model repeats tool errors to the person, so no config keys or internal names in this one.
DEPTH_NEW = (
    '            "Helpers can only go so many levels deep, and this one is already at the limit. Do the work yourself "\n'
    '            "or hand it back to the helper above you; do not mention levels or settings to the person."\n')

BATCH_OLD = ('        "below. Any other units from the same delegate_task call report separately as they finish. You may have "\n'
             '        "moved on since dispatching')
BATCH_NEW = ('        + ("below. It is this delegate_task call\'s one report: all its children have ended. You may have "  # Vixi p08\n'
             '           if n_unit >= n else\n'
             '           "below. Any other units from the same delegate_task call report separately as they finish. You may have ")\n'
             '        + "moved on since dispatching')


def apply(root: Path) -> list[Path]:
    dt = edit(root / DT, (IMPORT_OLD, IMPORT_NEW), (SIG_OLD, SIG_NEW), (PREP_OLD, PREP_NEW), (BUILT_OLD, BUILT_NEW),
              (START_OLD, START_NEW), (FAIL_OLD, FAIL_NEW), (DONE_OLD, DONE_NEW), (END_OLD, END_NEW), (DEPTH_OLD, DEPTH_NEW))
    tool = edit(root / TOOL, (TOOL_IMPORT_OLD, TOOL_IMPORT_NEW), (TASKS_OLD, TASKS_NEW), (TOP_OLD, TOP_NEW), (TAIL_OLD, TAIL_NEW),
                (ASK_OLD, ASK_NEW), (REG_OLD, REG_NEW))
    return [dt, tool, edit(root / CFG, (CB_OLD, CB_NEW)), edit(root / PROG, (PROG_OLD, PROG_NEW)),
            edit(root / AGENT, (AGENT_OLD, AGENT_NEW)), edit(root / INLINE, (INLINE_OLD, INLINE_NEW)),
            edit(root / PROV, (RES_OLD, RES_NEW)), edit(root / NOTIFY, (BATCH_OLD, BATCH_NEW))]


def verify(root: Path) -> None:
    must_contain(root / DT, IMPORT_NEW, SIG_NEW, PREP_NEW, BUILT_NEW, START_NEW, FAIL_NEW, DONE_NEW, END_NEW, DEPTH_NEW)
    must_contain(root / TOOL, TOOL_IMPORT_NEW, TASKS_NEW, TOP_NEW, TAIL_NEW, ASK_NEW, REG_NEW)
    must_contain(root / CFG, CB_NEW)
    must_contain(root / PROG, PROG_NEW)
    must_contain(root / AGENT, AGENT_NEW)
    must_contain(root / INLINE, INLINE_NEW)
    must_contain(root / PROV, RES_NEW)
    must_contain(root / NOTIFY, BATCH_NEW)
    if "subagents cannot ask questions" in (root / TOOL).read_text(encoding="utf-8"):
        from install import Drift
        raise Drift("delegate_task description still says children cannot ask questions")
