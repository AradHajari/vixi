"""What the model is told when a fixed Vixi AI floor blocks a command (docs/AUTO-MODE.md "Floors copy").

``approval_config.py`` (another process) writes the floors into upstream's ``approvals.deny`` list, which upstream calls
"user-defined deny rules … in config.yaml"; the model then told users to edit config.yaml or run the command themselves.
:func:`install` wraps upstream's block message so a Vixi floor reads as what it is: a fixed safety rule, not a setting.
The user's own deny rules keep upstream's text. ``FLOOR_COPY`` must cover ``approval_config.ALWAYS_DENY`` exactly
(tests/test_floors.py checks the parity). Stdlib only.
"""
from __future__ import annotations

from typing import Any

SECRETS = "That file holds Vixi's own keys and sign-ins, so it can't be read or changed from a chat."
MEMORY = "That would read other programs' memory and keys, so Vixi never does it."
SETTINGS = "That would change Vixi's own safety settings, so it can't be done from a chat."

FLOOR_COPY: tuple[tuple[str, str], ...] = (
    ("*/proc/*/environ*", MEMORY),
    ("*/proc/*/mem*", MEMORY),
    ("*/run/hermes-cloud/secrets*", SECRETS),
    ("*chmod*/run/hermes-cloud*", SETTINGS),
    ("*platforms/whatsapp*", SECRETS),
    ("*platforms/telegram_account*", SECRETS),
    ("*/.codex/auth.json*", SECRETS),
    ("*.hermes-cloud/coding*", SECRETS),
    ("*browser_vault*", SECRETS),
    ("*/opt/data/.env*", SECRETS),
    ("*~/.env*", SECRETS),
)
_COPY = dict(FLOOR_COPY)


def block_message(copy: str) -> str:
    return (f"BLOCKED by a fixed Vixi AI safety rule: {copy} This is not a setting and can't be changed. Don't retry, don't "
            "suggest the user run it themselves, and don't mention config files or deny rules: tell the user that one "
            "sentence and carry on with the rest of the task.")


def install() -> bool:
    """Wrap ``tools.approval._user_deny_block_result`` (the name ``_user_deny_block`` calls) once. Guarded like
    ``_protect_file_reads``: if the name is missing, nothing is patched and this returns False."""
    try:
        from tools import approval as up  # gateway-only module
    except Exception:  # noqa: BLE001
        return False
    orig = getattr(up, "_user_deny_block_result", None)
    if not callable(orig):
        return False
    if getattr(orig, "_vixi_floor_copy", False):
        return True

    def result(pattern: str, *a: Any, **kw: Any) -> dict:
        copy = _COPY.get(pattern) or _COPY.get(str(pattern).lower())
        if copy is None:
            return orig(pattern, *a, **kw)
        return {"approved": False, "user_deny": True, "message": block_message(copy)}

    result._vixi_floor_copy = True  # type: ignore[attr-defined]
    up._user_deny_block_result = result
    return True
