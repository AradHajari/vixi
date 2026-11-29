#!/usr/bin/env python3
"""Apply the user's Hermes Cloud permission mode to upstream Hermes' approval config.

Runs as the hermes user in Hermes' own venv (comment-preserving ``hermes_yaml``), like whatsapp_config.py.
Upstream re-reads config.yaml when it changes, so no gateway restart is needed.

    approval_config.py --mode manual|smart|auto

* ``approvals.mode``: manual → ``manual`` (ask before every risky command), smart → ``smart`` (a guardian model
  approves routine commands and asks about risky ones), auto → ``off`` (don't ask).
* ``approvals.deny``: Hermes Cloud's floors, which upstream enforces BEFORE the mode check (even in ``off`` and
  under ``/yolo``). The user's own deny rules are kept; ours are tracked in ``hermes_cloud.managed_deny`` so
  they can be updated without touching the user's entries.
  - always: reading other processes' environment, the instance's own .env, the agent's private runtime dir, the instance's saved WhatsApp /
    Telegram / coding sign-ins, and tampering with the agent socket permissions.
  Uploads are not denied here any more: the plugin's pre_tool_call asks before them in every mode, and in Auto they
  run without asking only when the user allowed ``uploads`` in Settings → Auto mode (docs/AUTO-MODE.md). Rules this
  script managed earlier (the old auto-only upload globs) are removed on the next run via ``managed_deny``.

These rules are defense in depth for the terminal; the vault and messaging endpoints are additionally refused to
anything but the gateway process (hermes_cloud.localapi).
"""
from __future__ import annotations

import argparse
import os
import sys
from io import StringIO
from pathlib import Path

MODES = {"manual": "manual", "smart": "smart", "auto": "off"}

# fnmatch globs, matched case-insensitively against normalized command variants (upstream approval_floors).
ALWAYS_DENY = [
    "*/proc/*/environ*",
    "*/proc/*/mem*",
    "*/run/hermes-cloud/secrets*",
    "*chmod*/run/hermes-cloud*",
    "*platforms/whatsapp*",
    "*platforms/telegram_account*",
    "*/.codex/auth.json*",
    "*.hermes-cloud/coding*",
    "*browser_vault*",
    "*/opt/data/.env*",   # the instance's own provider/connector secrets file
    "*~/.env*",           # HOME is /opt/data
]
# On a computer running the agent (docs/perf/on-device-offload.md) the home is elsewhere: deny its .env too.
_HOME = os.environ.get("HERMES_HOME", "/opt/data").rstrip("/")
if _HOME != "/opt/data":
    ALWAYS_DENY.append(f"*{_HOME}/.env*")


def _yaml():
    sys.path.insert(0, os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes"))
    from hermes_yaml import roundtrip_yaml  # noqa: PLC0415
    return roundtrip_yaml()


def apply(cfg: dict, mode: str) -> dict:
    """Return cfg with approvals.mode and our managed deny rules for ``mode`` (manual|smart|auto)."""
    if mode not in MODES:
        raise ValueError(f"unknown mode {mode!r}")
    approvals = cfg.get("approvals")
    if not isinstance(approvals, dict):
        approvals = {}
        cfg["approvals"] = approvals
    approvals["mode"] = MODES[mode]
    meta = cfg.get("hermes_cloud")
    if not isinstance(meta, dict):
        meta = {}
        cfg["hermes_cloud"] = meta
    previous = set(meta.get("managed_deny") or [])
    wanted = list(ALWAYS_DENY)
    current = [d for d in (approvals.get("deny") or []) if isinstance(d, str)]
    users_own = [d for d in current if d not in previous and d not in wanted]
    approvals["deny"] = users_own + wanted
    meta["managed_deny"] = list(wanted)
    meta["permission_mode"] = mode
    return cfg


MANAGED_SIZE = 4096  # the managed file is rewritten in place at one fixed size (no torn shorter/longer states)


def managed_doc(mode: str | None) -> bytes:
    """The approvals pin for upstream's managed layer (``/etc/hermes/config.yaml``, root-owned; JSON is YAML).

    Upstream overlays that file on config.yaml at every read and the hermes user cannot write it, so the floors
    (and the mode, when known) hold even when the model's terminal edits config.yaml. The sidecar later updates
    only ``approvals.mode`` through a descriptor root opened for it (hermes_cloud.permissions.pin_managed)."""
    import json  # noqa: PLC0415
    approvals: dict = {"deny": list(ALWAYS_DENY)}
    if mode in MODES:
        approvals["mode"] = MODES[mode]
    return json.dumps({"approvals": approvals}).encode().ljust(MANAGED_SIZE - 1) + b"\n"


def pin_boot(env=None) -> bool:
    """Write ``managed_doc`` through the descriptor cont-init opened as root (``HERMES_CLOUD_MANAGED_FD``); False
    when there is none (an image without the pin) or the write fails. Never raises: the boot goes on."""
    env = os.environ if env is None else env
    try:
        fd = int(env.get("HERMES_CLOUD_MANAGED_FD", ""))
        data = managed_doc(env.get("HERMES_APPROVAL_MODE", "").strip())
        os.pwrite(fd, data, 0)
        os.ftruncate(fd, len(data))
    except (ValueError, OSError):
        return False
    return True


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", required=True, choices=sorted(MODES))
    ap.add_argument("--home", default=os.environ.get("HERMES_HOME", "/opt/data"))
    a = ap.parse_args(argv)
    path = Path(a.home) / "config.yaml"
    yaml = _yaml()
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    cfg = yaml.load(text) if text.strip() else None
    if cfg is None:
        cfg = {}
    before = StringIO()
    yaml.dump(cfg, before)
    apply(cfg, a.mode)
    after = StringIO()
    yaml.dump(cfg, after)
    if after.getvalue() != before.getvalue():
        tmp = path.with_suffix(".yaml.tmp")
        tmp.write_text(after.getvalue(), encoding="utf-8")
        tmp.replace(path)
        print(f"approvals: mode={MODES[a.mode]} ({a.mode}), {len(cfg['approvals']['deny'])} deny rules")
    else:
        print("approvals: unchanged")
    return 0


if __name__ == "__main__":
    sys.exit(main())
