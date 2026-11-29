"""Turn the WhatsApp platform on or off for this instance (called by hermes-cloud-agent after QR linking).

  whatsapp_config.py enable --allowed <owner phone>[,<owner lid>]
  whatsapp_config.py disable

Runs as the hermes user in Hermes' own venv (comment-preserving ``hermes_yaml``), like config_init.py.
Mirrors upstream's dashboard "apply" step (hermes_cli/web_routers/messaging.py) with the mode pinned to
self-chat, so Vixi only ever answers its owner in their "Message yourself" chat:

* ``$HERMES_HOME/.env``: WHATSAPP_ENABLED, WHATSAPP_MODE=self-chat, WHATSAPP_DM_POLICY=allowlist (never reply to strangers), WHATSAPP_GROUP_POLICY=disabled,
  WHATSAPP_ALLOWED_USERS=<owner>;
* ``config.yaml``: ``platforms.whatsapp.enabled`` and ``extra.bridge_script`` (the image's pre-installed
  bridge, so nothing is npm-installed at runtime), and the ``whatsapp-platform`` plugin out of
  ``plugins.disabled`` (config_init disables every platform plugin on first boot).
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from io import StringIO
from pathlib import Path

PLUGIN = "whatsapp-platform"
BRIDGE_SCRIPT = os.environ.get("HERMES_CLOUD_WHATSAPP_BRIDGE", os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud") + "/whatsapp-bridge/bridge.js")


def _yaml():
    sys.path.insert(0, os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes"))
    from hermes_yaml import roundtrip_yaml  # noqa: PLC0415
    return roundtrip_yaml()


def set_env(path: Path, values: dict[str, str]) -> None:
    """Replace or append KEY=value lines (also ``export KEY=``), keeping everything else byte for byte."""
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True) if path.exists() else []
    pending = dict(values)
    out: list[str] = []
    for line in lines:
        m = re.match(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        key = m.group(1) if m else None
        if key in values:
            if key in pending:
                out.append(f"{key}={pending.pop(key)}\n")
            continue  # drop duplicates of a managed key
        out.append(line if line.endswith("\n") else line + "\n")
    out.extend(f"{k}={v}\n" for k, v in pending.items())
    tmp = path.with_name(path.name + ".hermes-cloud.tmp")
    tmp.write_text("".join(out), encoding="utf-8")
    if path.exists():
        os.chmod(tmp, path.stat().st_mode & 0o777)
    else:
        os.chmod(tmp, 0o600)
    tmp.replace(path)


def edit_config(cfg: dict, enable: bool) -> dict:
    plugins = cfg.get("plugins")
    if not isinstance(plugins, dict):
        plugins = cfg["plugins"] = {}
    enabled = plugins.get("enabled") if isinstance(plugins.get("enabled"), list) else []
    disabled = plugins.get("disabled") if isinstance(plugins.get("disabled"), list) else []
    if enable:
        while PLUGIN in disabled:
            disabled.remove(PLUGIN)
        if PLUGIN not in enabled:
            enabled.append(PLUGIN)
    else:
        while PLUGIN in enabled:
            enabled.remove(PLUGIN)
        if PLUGIN not in disabled:
            disabled.append(PLUGIN)  # keeps gateway boot lean again (W2.4)
    plugins["enabled"], plugins["disabled"] = enabled, disabled
    platforms = cfg.get("platforms")
    if not isinstance(platforms, dict):
        platforms = cfg["platforms"] = {}
    wa = platforms.get("whatsapp")
    if not isinstance(wa, dict):
        wa = platforms["whatsapp"] = {}
    wa["enabled"] = enable
    extra = wa.get("extra")
    if not isinstance(extra, dict):
        extra = wa["extra"] = {}
    extra["bridge_script"] = BRIDGE_SCRIPT
    return cfg


def main(argv: list[str] | None = None, yaml=None) -> int:
    ap = argparse.ArgumentParser(prog="whatsapp_config.py")
    ap.add_argument("action", choices=["enable", "disable"])
    ap.add_argument("--allowed", default="")
    a = ap.parse_args(argv)
    home = Path(os.environ.get("HERMES_HOME", "/opt/data"))
    enable = a.action == "enable"
    allowed = ",".join(x for x in (re.sub(r"\D+", "", p) for p in a.allowed.split(",")) if x)
    if enable and not allowed:
        print("enable needs --allowed <owner's own number>", file=sys.stderr)
        return 2

    if enable:
        set_env(home / ".env", {"WHATSAPP_ENABLED": "true", "WHATSAPP_MODE": "self-chat",
                                "WHATSAPP_DM_POLICY": "allowlist", "WHATSAPP_GROUP_POLICY": "disabled",
                                "WHATSAPP_ALLOWED_USERS": allowed})
    else:
        set_env(home / ".env", {"WHATSAPP_ENABLED": "false"})

    yaml = yaml or _yaml()
    cfg_path = home / "config.yaml"
    original = cfg_path.read_text(encoding="utf-8") if cfg_path.exists() else ""
    cfg = yaml.load(original) if original.strip() else None
    if not isinstance(cfg, dict):
        cfg = {}
    edit_config(cfg, enable)
    buf = StringIO()
    yaml.dump(cfg, buf)
    tmp = cfg_path.with_name(cfg_path.name + ".hermes-cloud.tmp")
    tmp.write_text(buf.getvalue(), encoding="utf-8")
    os.chmod(tmp, 0o640)
    tmp.replace(cfg_path)
    print(f"[hermes-cloud] whatsapp {'enabled (self-chat)' if enable else 'disabled'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
