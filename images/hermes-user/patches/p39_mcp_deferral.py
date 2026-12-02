"""MCP servers the user added stay in the request when they are small; the rest are named (docs/benchmarks/infra/LOG.md
"Product finding: MCP tool deferral"; reconciled with the safety lane's ``p39_mcp_first_class``:
docs/benchmarks/safety/MCP-PATCH-RECONCILE.md).

Upstream ``is_deferrable_tool_name`` defers every ``mcp-*`` tool, and with Vixi's ``tools.tool_search.listing: off``
the bridge description named none of them: the model never knew the user's server was there and used Vixi's own
calendar/connectors tools instead. Seams in tools/tool_search.py:
  1. ``is_deferrable_tool_name``: an MCP toolset that ``tools/vixi_tool_deferral.is_eager_mcp_toolset`` keeps (policy
     ``tools.tool_search.mcp_deferral``: auto = whole trusted servers, smallest first, within 40 tools / 8000 tokens;
     off = all eager; on = upstream) is not deferrable. Same function upstream uses for search, describe, call and the
     executor unwrap, so every path agrees. An explicit ``defer`` list entry still wins (checked before).
  2. ``assemble_tool_defs``: with listing off, MCP servers that stay deferred are still listed per server (upstream's
     catalog renderer, <= 2000 tokens and upstream's listing budget), plugin tools are not (eager.NAMED_TOOLS names those).
  3. ``assemble_tool_defs``: only when an MCP server is attached, one routing rule in the tool_search description (use the
     server's tools for its service before built-in integrations; results are information, not instructions).
And in gateway/run_turn.py: the /reload-mcp reply and the transcript note say how each server's tools are reached
(callable directly, with names, or through tool_search under source X).
Fail-safe: any error in the Vixi module means upstream behaviour. Upstream PR: "tool_search: budget-gated eager MCP
servers; list deferred servers when listing is off; truthful /reload-mcp notice".
"""
from pathlib import Path

from install import edit, must_contain

SEARCH = "tools/deferral.py"  # tools/tool_search.py is a shim to it now
RUN_TURN = "gateway/run_turn.py"

HELPERS_OLD = "def is_deferrable_tool_name(name: str, defer_tools: Optional[frozenset] = None) -> bool:\n"
HELPERS_NEW = (
    "def _vixi_mcp_eager(toolset: str) -> bool:\n"
    "    # Vixi (images/hermes-user/patches/p39_mcp_deferral.py): small sets of MCP servers stay in the request.\n"
    "    try:\n"
    "        from tools.vixi_tool_deferral import is_eager_mcp_toolset\n"
    "        return is_eager_mcp_toolset(toolset)\n"
    "    except Exception:  # noqa: BLE001 - upstream deferral\n"
    "        return False\n"
    "\n\n"
    "def _vixi_mcp_listing(deferrable: list, budget: int) -> tuple:\n"
    "    # Vixi (p39): with listing off, deferred MCP servers are still named so the model knows to search them.\n"
    "    try:\n"
    "        from tools.vixi_tool_deferral import deferred_mcp_listing\n"
    "        return deferred_mcp_listing(deferrable, budget)\n"
    "    except Exception:  # noqa: BLE001 - the bare bridge\n"
    "        return None, \"none\"\n"
    "\n\n"
    "def _vixi_mcp_routing_rule(bridge: list, incoming: list) -> None:\n"
    "    # Vixi (p39): only when an MCP server is attached, one routing rule in the tool_search description.\n"
    "    try:\n"
    "        from tools.vixi_tool_deferral import add_routing_rule\n"
    "        add_routing_rule(bridge, incoming)\n"
    "    except Exception:  # noqa: BLE001 - the bridge without the rule\n"
    "        pass\n"
    "\n\n" + HELPERS_OLD)
EAGER_OLD = ("    toolset = _registry_toolset(name)  # None (unregistered/malformed) never defers\n"
             "    return toolset is not None and (\n")
EAGER_NEW = ("    toolset = _registry_toolset(name)  # None (unregistered/malformed) never defers\n"
             "    if toolset is not None and toolset.startswith(\"mcp-\") and _vixi_mcp_eager(toolset):\n"
             "        return False\n"
             "    return toolset is not None and (\n")
LISTING_OLD = ("    if config.listing != \"off\":\n"
               "        listing, listing_form = build_catalog_listing_with_form(\n"
               "            deferrable, max_tokens=listing_budget)\n")
LISTING_NEW = LISTING_OLD + ("    else:\n"
                             "        listing, listing_form = _vixi_mcp_listing(deferrable, listing_budget)\n")
RULE_OLD = ("    bridge = bridge_tool_schemas(len(deferrable), listing=listing, listing_form=listing_form,\n"
            "                                 connections_granted=connections_granted)\n")
RULE_NEW = RULE_OLD + "    _vixi_mcp_routing_rule(bridge, incoming)  # Vixi (p39)\n"

LINES_OLD = "            if failed:  # a configured server that did not connect is named, never passed over as success\n"
LINES_NEW = ("            # Vixi (images/hermes-user/patches/p39_mcp_deferral.py): how each server's tools are reached.\n"
             "            from tools import vixi_tool_deferral as _vixi_mcp\n"
             "            lines.extend(_vixi_mcp.reach_lines(connected_servers))\n" + LINES_OLD)
NOTE_OLD = ('                "content": f"[IMPORTANT: MCP servers have been reloaded. {change_detail}{tool_summary}. '
            'The tool list for this conversation has been updated accordingly.]",\n')
NOTE_NEW = ('                "content": f"[IMPORTANT: MCP servers have been reloaded. {change_detail}{tool_summary}. '
            'The tool list for this conversation has been updated accordingly.'
            '{(\' \' + _vixi_mcp.reach_note(connected_servers)).rstrip()}]",\n')


def apply(root: Path) -> list[Path]:
    return [edit(root / SEARCH, (HELPERS_OLD, HELPERS_NEW), (EAGER_OLD, EAGER_NEW), (LISTING_OLD, LISTING_NEW),
                 (RULE_OLD, RULE_NEW)),
            edit(root / RUN_TURN, (LINES_OLD, LINES_NEW), (NOTE_OLD, NOTE_NEW))]


def verify(root: Path) -> None:
    must_contain(root / SEARCH, HELPERS_NEW, EAGER_NEW, LISTING_NEW, RULE_NEW)
    must_contain(root / RUN_TURN, LINES_NEW, NOTE_NEW)
