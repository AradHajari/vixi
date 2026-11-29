"""Direct calls to deferred tools run through the tool_call bridge instead of failing (docs/qa/2026-10-29/fixes/deferred-tools-eager.md, B1).

With tool search on, ``validate_tool_calls`` answered a direct call to a registered deferred tool with
"Tool 'X' does not exist" (or fuzzy-repaired it into the wrong visible tool) and the model spent 2-3 turns on
tool_search / tool_describe / tool_call. One seam, right before upstream's name repair, hands the calls to
``agent/vixi_bridge.py`` (``route_deferred``), which rewrites those calls into ``tool_call`` in place.
Upstream PR: "dispatch direct calls to deferred tools through tool_call".
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/turn_tool_validation.py"
IMPORT_OLD = "from hermes_constants import FINISH_REASON_LENGTH\n"
IMPORT_NEW = "from hermes_constants import FINISH_REASON_LENGTH\nfrom agent import vixi_bridge as _vixi_bridge\n"
SEAM_OLD = "    # Repair mismatched tool names before validating (model hallucinations).\n"
SEAM_NEW = ("    # Vixi (images/hermes-user/patches/p05_deferred_direct_call.py): a direct call to a registered deferred tool runs\n"
            "    # through the tool_call bridge instead of failing as \"does not exist\" and costing a turn.\n"
            "    _vixi_bridge.route_deferred(agent, tool_calls, valid_names)\n" + SEAM_OLD)


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (IMPORT_OLD, IMPORT_NEW), (SEAM_OLD, SEAM_NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "from agent import vixi_bridge as _vixi_bridge\n",
                 "    _vixi_bridge.route_deferred(agent, tool_calls, valid_names)\n" + SEAM_OLD)
