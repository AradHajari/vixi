"""Vixi's own desktop on Windows: a hidden desktop in the user's session (HiddenBackend), and Windows Sandbox for steps that need a
real mouse (SandboxBackend). Built and verified on a Windows PC: docs/handoffs/cu-windows-pc.md §3C (this file is replaced there).
"""

from __future__ import annotations

from pathlib import Path

from hermes_node.tools.computer.desk_backend import Backend, UnavailableBackend


def default_windows_backend(home: Path) -> Backend:
    return UnavailableBackend("Vixi's own desktop on Windows is not available in this version yet")
