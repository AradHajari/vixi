"""Windows (the on-device runner's sidecar): folders inherit their parent's ACL.

CPython 3.13+ turns `os.mkdir(path, 0o700)` (tempfile.mkdtemp, the state import's staging folder) into a protected
DACL: SYSTEM, Administrators, OWNER RIGHTS only. A file made there and moved into the agent's home keeps that DACL, so
the agent in its AppContainer cannot open it ("state.db did not open: unable to open database file", seen in the VM).
The node's home is already private to the user; under the folders granted to the box the box should see everything,
as the same uid would on Linux/macOS. The box-side launcher does the same (`_box_mkdir`).
"""
from __future__ import annotations

import os
import sys


def inherit_folder_acls() -> None:
    if sys.platform != "win32" or getattr(os.mkdir, "_vixi_inherit", False):
        return
    real = os.mkdir

    def mkdir(path, mode=0o777, *, dir_fd=None):  # noqa: ANN001, ARG001 - os.mkdir's signature
        return real(path, 0o777, dir_fd=dir_fd) if dir_fd is not None else real(path, 0o777)

    mkdir._vixi_inherit = True  # type: ignore[attr-defined]
    os.mkdir = mkdir
