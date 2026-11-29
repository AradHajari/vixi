"""Turn the Telegram bot platform on or off (called by hermes-cloud-agent's connection applier).

  telegram_config.py enable      # stdin: the bot token, or JSON {"token": ..., "owner_id": "<digits>"} (never argv:
                                 # argv is visible in `ps`)
  telegram_config.py disable

Runs as the hermes user in Hermes' own venv, like whatsapp_config.py.

Owner-only access (upstream gateway authz, gateway/authz_mixin.py): with no TELEGRAM_ALLOWED_USERS and no
allow-all flag, every Telegram user is denied by default; an unknown DM gets a one-time pairing code (rate
limited upstream) and nothing else, groups get nothing. The owner sends the bot a message, receives a code and
gives it to Hermes in the Hermes app; the plugin tool ``telegram_bot_pair`` approves it and pins
TELEGRAM_ALLOWED_USERS to the owner's Telegram id, after which unknown DMs are ignored silently (upstream
switches unauthorized_dm_behavior to "ignore" once an allowlist exists). TELEGRAM_ALLOW_ALL_USERS is forced off.

Bots connected through the guided flow (Vixi creates the bot, or the owner taps Start in it) arrive with the owner's
Telegram id: TELEGRAM_ALLOWED_USERS is set to it and the owner is written to the pairing store's approved list, so
there is no pairing code at all and every other Telegram user is ignored from the first message.

* ``$HERMES_HOME/.env``: TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOW_ALL_USERS=false (disable removes the token);
* ``config.yaml``: ``platforms.telegram.enabled`` and the ``telegram-platform`` plugin in/out of
  ``plugins.disabled`` (config_init disables every platform plugin on first boot).
"""
from __future__ import annotations

import argparse
import json
import os
import time
import re
import sys
from io import StringIO
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from whatsapp_config import set_env  # noqa: E402

PLUGIN = "telegram-platform"
TOKEN_RE = re.compile(r"^\d{5,16}:[A-Za-z0-9_-]{30,}$")
OWNER_RE = re.compile(r"^\d{1,20}$")


def read_input(raw: str) -> tuple[str, str | None]:
    """(token, owner telegram id or None) from stdin: a bare token (legacy) or JSON {"token", "owner_id"}."""
    raw = raw.strip()
    if raw.startswith("{"):
        try:
            d = json.loads(raw)
        except ValueError:
            return "", None
        owner = str(d.get("owner_id") or "").strip()
        return str(d.get("token") or "").strip(), owner if OWNER_RE.match(owner) else None
    return raw, None


def approve_owner(home: Path, owner_id: str) -> None:
    """The owner as upstream's PairingStore would record an approved code (gateway/pairing.py `_approve_user`)."""
    path = home / "platforms" / "pairing" / "telegram-approved.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        approved = json.loads(path.read_text(encoding="utf-8"))
        approved = approved if isinstance(approved, dict) else {}
    except (OSError, ValueError):
        approved = {}
    if owner_id not in approved:
        approved[owner_id] = {"user_name": "", "approved_at": time.time()}
    tmp = path.with_name(path.name + ".hermes-cloud.tmp")
    tmp.write_text(json.dumps(approved), encoding="utf-8")
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def _yaml():
    sys.path.insert(0, os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes"))
    from hermes_yaml import roundtrip_yaml  # noqa: PLC0415
    return roundtrip_yaml()


def remove_env(path: Path, keys: set[str]) -> None:
    if not path.exists():
        return
    out = []
    for line in path.read_text(encoding="utf-8").splitlines(keepends=True):
        m = re.match(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if m and m.group(1) in keys:
            continue
        out.append(line)
    tmp = path.with_name(path.name + ".hermes-cloud.tmp")
    tmp.write_text("".join(out), encoding="utf-8")
    os.chmod(tmp, path.stat().st_mode & 0o777)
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
            disabled.append(PLUGIN)
    plugins["enabled"], plugins["disabled"] = enabled, disabled
    platforms = cfg.get("platforms")
    if not isinstance(platforms, dict):
        platforms = cfg["platforms"] = {}
    tg = platforms.get("telegram")
    if not isinstance(tg, dict):
        tg = platforms["telegram"] = {}
    tg["enabled"] = enable
    return cfg


def main(argv: list[str] | None = None, yaml=None, stdin=None) -> int:
    ap = argparse.ArgumentParser(prog="telegram_config.py")
    ap.add_argument("action", choices=["enable", "disable"])
    a = ap.parse_args(argv)
    home = Path(os.environ.get("HERMES_HOME", "/opt/data"))
    enable = a.action == "enable"
    owner = None
    if enable:
        token, owner = read_input((stdin or sys.stdin).read())
        if not TOKEN_RE.match(token):
            print("enable needs a Telegram bot token (from @BotFather) on stdin", file=sys.stderr)
            return 2
        env = {"TELEGRAM_BOT_TOKEN": token, "TELEGRAM_ALLOW_ALL_USERS": "false"}
        if owner:
            env["TELEGRAM_ALLOWED_USERS"] = owner
            approve_owner(home, owner)
        set_env(home / ".env", env)
    else:
        remove_env(home / ".env", {"TELEGRAM_BOT_TOKEN"})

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
    how = "owner preset" if owner else "owner pairing"
    print(f"[hermes-cloud] telegram {f'enabled ({how})' if enable else 'disabled'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
