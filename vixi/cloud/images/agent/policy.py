"""Pin an organization's policy in the agent's managed scope, at every container start.

Run as root by /etc/cont-init.d/03-vixi-cloud after configure.py. The provisioner passes the
member's organization policy as VIXI_ORG_POLICY (JSON); this writes it to upstream's managed scope,
/etc/hermes/config.yaml (root-owned, 0644), whose values win over the member's own config.yaml and
which the agent (running as the hermes user) cannot change. Without VIXI_ORG_POLICY (not in an
organization, or no longer) the file is removed.

| VIXI_ORG_POLICY | Managed key | Value |
|---|---|---|
| approvalFloor ("smart" or "manual") | approvals.mode | the stricter of the member's mode and the floor |
| disabledToolsets | agent.disabled_toolsets | the member's own list plus the organization's |

Model limits need nothing here: the provisioner already narrows VIXI_MODELS and the model key.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

sys.path.insert(0, "/opt/hermes")
import hermes_yaml as yaml  # upstream's YAML: the same dialect the agent reads
from approval.context import _normalize_approval_mode  # upstream's reading of approvals.mode

MARKER = "# Written by Vixi Cloud from your organization's policy. Do not edit: it is rewritten at every start."
STRICTNESS = {"off": 0, "smart": 1, "manual": 2}


def _section(cfg: dict[str, Any], key: str) -> dict[str, Any]:
    value = cfg.get(key)
    return value if isinstance(value, dict) else {}


def _str_list(value: Any) -> list[str]:
    if isinstance(value, str):
        return [s.strip() for s in value.split(",") if s.strip()]
    if isinstance(value, list):
        return [s for s in value if isinstance(s, str) and s]
    return []


def managed_config(policy: dict[str, Any], user_cfg: dict[str, Any]) -> dict[str, Any]:
    """The managed layer for a policy, given the member's own config.yaml."""
    out: dict[str, Any] = {}
    floor = policy.get("approvalFloor") or ""
    if floor in ("smart", "manual"):
        approvals = _section(user_cfg, "approvals")
        # Read the member's mode the way the agent does (YAML's bare `off` is False, say).
        own = _normalize_approval_mode(approvals["mode"]) if "mode" in approvals else "smart"
        out["approvals"] = {"mode": own if STRICTNESS[own] >= STRICTNESS[floor] else floor}
    org_disabled = _str_list(policy.get("disabledToolsets"))
    if org_disabled:
        own_disabled = _str_list(_section(user_cfg, "agent").get("disabled_toolsets"))
        out["agent"] = {"disabled_toolsets": sorted(set(own_disabled) | set(org_disabled))}
    return out


def write_managed(path: Path, policy: dict[str, Any] | None, user_cfg: dict[str, Any]) -> str:
    """Write (or remove) the managed config. Returns what it did."""
    layer = managed_config(policy, user_cfg) if policy else {}
    if not layer:
        if path.exists() and path.read_text(encoding="utf-8").startswith(MARKER):
            path.unlink()
            return "removed"
        return "none"
    path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    text = f"{MARKER}\n# Organization: {policy.get('org', '')}\n" + yaml.safe_dump(layer, sort_keys=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".config.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return "written"


def main() -> None:
    raw = (os.environ.get("VIXI_ORG_POLICY") or "").strip()
    policy = json.loads(raw) if raw else None
    if policy is not None and not isinstance(policy, dict):
        sys.exit("[vixi-cloud] VIXI_ORG_POLICY must be a JSON object")
    home = Path(os.environ.get("HERMES_HOME") or "/opt/data")
    user_path = home / "config.yaml"
    user_cfg: Any = yaml.safe_load(user_path.read_text(encoding="utf-8")) if user_path.exists() else {}
    result = write_managed(Path("/etc/hermes/config.yaml"), policy, user_cfg if isinstance(user_cfg, dict) else {})
    print(f"[vixi-cloud] organization policy: {result}")


if __name__ == "__main__":
    main()
