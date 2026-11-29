"""The plan's Fast model for the instance's own small calls (memory review, skill review, notes writer).

Control puts the plan's named options into the instance env (``HERMES_MODEL_TIERS``, ``tier=model,...``). The top plan's Fast
option is ``gemini-4-neon-low`` (neon only, owner 2026-11-27: Fast = low thinking); these background calls take it. An older tier
map's ``gemini-4-neon-medium`` is lowered to ``gemini-4-neon-low`` (backgroundModel in models.ts). Other plans' is ``gemini-3.8-flash``.
Without the variable (older control, tests) the flash model is used, as before.
"""
from __future__ import annotations

import os
import re

FALLBACK = "gemini-3.8-flash"
_MODEL_RE = re.compile(r"^[a-z0-9][a-z0-9.\-]{1,63}$")


def fast_model(fallback: str = FALLBACK, env: dict[str, str] | None = None) -> str:
    raw = (env if env is not None else os.environ).get("HERMES_MODEL_TIERS", "")
    for pair in raw.split(","):
        tier, _, model = pair.partition("=")
        if tier.strip() == "fast" and _MODEL_RE.match(model.strip()):
            model = model.strip()
            return "gemini-4-neon-low" if model == "gemini-4-neon-medium" else model
    return fallback
