"""Safety net for the write_file / patch system-path refusal wording (images/hermes-user/patches/p05_vixi_copy.py is the
primary fix; this covers a build where that seam was loosened). Model-side only."""
from __future__ import annotations

import os
from typing import Any

_UPSTREAM = ("sensitive system path", "Use the terminal tool with sudo")


def refusal_text(path: str) -> str:
    workspace = os.path.join(os.environ.get("HERMES_HOME") or "/opt/data", "workspaces")
    return (f"I can't save to '{path}': it is outside the folders Vixi can save files in. "
            f"Save it in the workspace ({workspace}) instead, then tell the user the file name and that it is in "
            "their workspace. Do not use the terminal or sudo to get around this.")


def file_refusal_copy(tool_name: str = "", args: Any = None, result: Any = None, **_: Any) -> str | None:
    """transform_tool_result hook. None = leave as is."""
    if tool_name not in ("write_file", "patch") or not isinstance(result, str):
        return None
    if not any(m in result for m in _UPSTREAM):
        return None
    path = args.get("path") if isinstance(args, dict) else None
    return refusal_text(str(path or "that location"))
