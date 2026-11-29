"""What the node's projects modules import from the rest of hermes_node, for the cloud sidecar (which has no hermes_node)."""
from __future__ import annotations

import base64
from pathlib import Path


class ToolError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def default_home() -> Path:
    import os
    return Path(os.environ.get("VIXI_PROJECTS_HOME_ROOT") or "/opt/data/.hermes-cloud")


def auth_header(token: str) -> str:
    return "Authorization: Basic " + base64.b64encode(f"x-access-token:{token}".encode()).decode()
