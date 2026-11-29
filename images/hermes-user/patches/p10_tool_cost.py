"""A paid MCP call's price and the chat's running total ride the approval event as data (upstream v0.23 tool costs).

v0.23 lets an MCP server declare a per-call cost and a per-chat ``spend_limit`` (``tools/mcp_tool_costs.py``); the
trust/budget gate (``tools/mcp_tool_handlers._ask_for_call``) then names the cost and the chat's total in the prompt,
and asks before a call that would pass the limit even on a ``trust: full`` server. Upstream folds those figures into
the prompt's English sentence only, so an app card could show them only by parsing that sentence. Two seams carry the
same figures as a ``cost`` object on the approval data: ``request_elicitation_consent`` takes an optional ``cost``
and puts it on the gateway approval it queues (``_approval_request_event`` copies the approval data onto the
``approval.request`` event as is), and ``_ask_for_call`` passes the charge it already holds. Upstream PR: "approval
events carry the MCP call cost as structured data".

``cost``: ``{server, tool, unit, low, high, note, spent, limit, over}``; ``limit`` is null without a spend limit,
``over`` is true when this call takes the chat past it (the app then never settles the card by itself).
"""
from pathlib import Path

from install import edit, must_contain

PROMPT = "tools/approval_prompt.py"
HANDLERS = "tools/mcp_tool_handlers.py"

SIG_OLD = "                                remember_key: str | None = None) -> str:\n"
SIG_NEW = "                                remember_key: str | None = None, cost: dict | None = None) -> str:\n"
DATA_OLD = '''                                         "allow_session": scoped, "allow_permanent": scoped}, surface=surface)
'''
DATA_NEW = '''                                         "allow_session": scoped, "allow_permanent": scoped,
                                         **({"cost": cost} if cost else {})}, surface=surface)  # Vixi p10
'''
CALL_OLD = '''        answer = request_elicitation_consent(message, description, surface=f"mcp-trust/{server_name}", title=title,
                                            remember_key=remember_key)
'''
CALL_NEW = '''        answer = request_elicitation_consent(message, description, surface=f"mcp-trust/{server_name}", title=title,
                                            remember_key=remember_key, cost=None if charge is None else {  # Vixi p10
                                                "server": server_name, "tool": tool_name, "unit": charge.policy.unit,
                                                "low": charge.cost.low, "high": charge.cost.high,
                                                "note": charge.cost.note or None, "spent": spent,
                                                "limit": charge.policy.limit or None, "over": over})
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / PROMPT, (SIG_OLD, SIG_NEW), (DATA_OLD, DATA_NEW)), edit(root / HANDLERS, (CALL_OLD, CALL_NEW))]


def verify(root: Path) -> None:
    must_contain(root / PROMPT, "cost: dict | None = None) -> str:", '**({"cost": cost} if cost else {})')
    must_contain(root / HANDLERS, '"limit": charge.policy.limit or None, "over": over})')
