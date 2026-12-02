"""One way to call a tool, everywhere the model reads it: by its name (docs/qa/2026-10-29/tree/rounds/round-3.md, R3-C1).

Upstream's bridge schemas, which are in every request, teach search -> describe -> call ("Then tool_describe loads
schemas and tool_call invokes", "Required before tool_call if a tool's parameters are unknown"), while every capability
leaf says "call each by its name" and p05 makes that direct call work. The model followed the tool text and described
first. This rewrites the three bridge descriptions (static per image, so the cached prefix stays one variant) and makes
a failed deferred-argument check return a compact schema (``agent/vixi_bridge.compact_parameters``) with a retry hint
that needs no tool_describe. Validation, availability, approvals and pre_tool_call hooks are untouched.
R3-C2: ``VIXI_NAMED_TOOLS`` (set once by the plugin, hermes_plugin/eager.py: a short static list of deferred tools that
make things text cannot) is appended to the tool_search description, in the cached tools block, the same for every user.
Upstream PR: "bridge descriptions: call deferred tools by name; compact schema in argument errors".
"""
from pathlib import Path

from install import edit, must_contain

# tools/tool_search.py and tools/tool_search_validation.py were merged into tools/deferral.py (old names are shims).
SEARCH = "tools/deferral.py"
VALIDATION = "tools/deferral.py"

SEARCH_OLD = ('        + "Send one keyword query per capability you need; returns matching tool names "\n'
              '        f"and descriptions. Then `{TOOL_DESCRIBE_NAME}` loads schemas and `{TOOL_CALL_NAME}` "\n'
              '        "invokes. Tools already in your tool list need no search."\n')
SEARCH_NEW = ('        + "Only for a capability no skill leaf and no listed tool covers (a tool a leaf names is called by "\n'
              '        "its name). One keyword query per capability; returns tool names and descriptions."\n')
LISTING_OLD = ('        f"`{TOOL_DESCRIBE_NAME}` when you see the exact name.")\n')
LISTING_NEW = ('        f"calling it by its name when you see the exact name.")\n')
LISTING_CTX_OLD = '"\\n\\nEvery tool listed below exists: never call it unavailable, and go straight to "\n'
DESCRIBE_OLD = ('            f"Load the full JSON schemas for tools returned by `{TOOL_SEARCH_NAME}`. "\n'
                '            f"Required before `{TOOL_CALL_NAME}` if a tool\'s parameters are unknown. "\n'
                '            "Batch every schema you need into one call.",\n')
DESCRIBE_NEW = ('            "Load full JSON schemas of deferred tools: only after a call came back with a schema error "\n'
                '            "you cannot fix from the error. Batch every schema you need into one call.",\n')
NAMED_OLD = "_CONNECTIONS_HINT = (\n"
NAMED_NEW = ("# Vixi (images/hermes-user/patches/p07_bridge_text.py): deferred tools named in the tool_search description,\n"
             "# set once by the plugin (hermes_plugin/eager.py); static per image, so the cached prefix stays one variant.\n"
             "VIXI_NAMED_TOOLS = \"\"\n\n" + NAMED_OLD)
APPEND_OLD = "    if not listing:\n        return desc\n    if listing_form == \"groups\":\n"
APPEND_NEW = "    desc += VIXI_NAMED_TOOLS\n" + APPEND_OLD
CALL_OLD = ('            "Invoke deferred tools: `calls` is an array of {name, arguments}, one entry per "\n'
            '            "invocation (batch independent calls; results come back in order). Arguments match "\n'
            '            f"the schema from `{TOOL_DESCRIBE_NAME}`; approvals and hooks apply as usual.",\n')
CALL_NEW = ('            "Rarely needed: a tool a leaf names runs when called by its name. `calls` is an array of "\n'
            '            "{name, arguments}, one entry per invocation (batch independent calls; results come back "\n'
            '            "in order); approvals and hooks apply as usual.",\n')

ERR_OLD = ('def _validation_error(message: str, *, path: str, constraint: str, parameters: Any) -> str:\n'
           '    return tool_error(\n'
           '        message, path=path, constraint=constraint, parameters=parameters,\n'
           '        hint="Retry tool_call with \'arguments\' matching the parameters schema above.")\n')
ERR_NEW = ('def _vixi_compact(parameters: Any) -> Any:\n'
           '    # Vixi (images/hermes-user/patches/p07_bridge_text.py): the schema a retry needs, ~1.2k chars at most.\n'
           '    try:\n'
           '        from agent.vixi_bridge import compact_parameters\n'
           '        return compact_parameters(parameters)\n'
           '    except Exception:  # noqa: BLE001 - the full schema is still a correct answer\n'
           '        return parameters\n'
           '\n\n'
           'def _validation_error(message: str, *, path: str, constraint: str, parameters: Any) -> str:\n'
           '    return tool_error(\n'
           '        message, path=path, constraint=constraint, parameters=_vixi_compact(parameters),\n'
           '        hint="Fix the arguments from \'parameters\' and call the tool again by its name; "\n'
           '             "no tool_describe needed. Internal: never mention this error to the user.")\n')


def apply(root: Path) -> list[Path]:
    return [edit(root / SEARCH, (SEARCH_OLD, SEARCH_NEW), (LISTING_OLD, LISTING_NEW), (DESCRIBE_OLD, DESCRIBE_NEW),
                 (CALL_OLD, CALL_NEW), (NAMED_OLD, NAMED_NEW), (APPEND_OLD, APPEND_NEW)),
            edit(root / VALIDATION, (ERR_OLD, ERR_NEW))]


def verify(root: Path) -> None:
    must_contain(root / SEARCH, SEARCH_NEW, LISTING_CTX_OLD + LISTING_NEW, DESCRIBE_NEW, CALL_NEW, NAMED_NEW, APPEND_NEW)
    must_contain(root / VALIDATION, ERR_NEW)
    text = (root / SEARCH).read_text(encoding="utf-8")
    for stale in ("loads schemas and", "Required before `{TOOL_CALL_NAME}`", "the schema from `{TOOL_DESCRIBE_NAME}`"):
        if stale in text:
            from install import Drift
            raise Drift(f"{SEARCH}: stale bridge text {stale!r} left")
