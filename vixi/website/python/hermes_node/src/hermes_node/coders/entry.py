"""Fast entry for the two internal subcommands a coding run starts: `coder-host <dir>` and `mcp-coder --run <dir>`.

Dispatched before cli.py is imported (httpx, websockets, crypto: ~0.5 s), because a coding agent waits for its MCP server to start.
"""

from __future__ import annotations

import sys


def run(argv: list[str]) -> int:
    if argv[:1] == ["mcp-coder"]:
        from hermes_node.coders.mcp_server import main
        return main(argv[1:])
    from hermes_node.coders.host import main as host_main
    return host_main(argv[1:])


def fast(argv: list[str] | None = None) -> int | None:
    """The exit code when argv is one of the internal subcommands, else None (the normal CLI handles it)."""
    a = sys.argv[1:] if argv is None else argv
    return run(a) if a[:1] in (["coder-host"], ["mcp-coder"]) else None
