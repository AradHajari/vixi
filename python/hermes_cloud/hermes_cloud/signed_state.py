"""Small state files the model's terminal must not be able to forge (per-chat approval modes, answer-timer settings).

They live in ``$HERMES_HOME/.hermes-cloud`` and the terminal runs as the same unix user as this agent, so file
permissions cannot protect them. Each file therefore carries an HMAC made with a secret only this process holds (the
API server key: root-only on disk, handed over on a descriptor, stable across boots). A file without a valid MAC is
ignored, which puts the account defaults back: the terminal can still delete or roll back such a file, it cannot
write a new permission into it. Without a key (tests, a dev run) files are plain JSON as before.
"""
from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any


def _mac(key: str, name: str, data: Any) -> str:
    body = json.dumps(data, sort_keys=True, separators=(",", ":"))
    return hmac.new(key.encode(), f"vixi-state-v1\0{name}\0{body}".encode(), hashlib.sha256).hexdigest()


def dumps(data: Any, key: str, name: str) -> str:
    return json.dumps({"v": 1, "data": data, "mac": _mac(key, name, data)} if key else data)


def loads(text: str, key: str, name: str) -> Any:
    """The stored data; None when a key is set and the file is unsigned, forged or signed for another file."""
    d = json.loads(text)
    if not key:
        # a file signed earlier, read without a key: the data is still the data
        return d["data"] if isinstance(d, dict) and set(d) == {"v", "data", "mac"} else d
    if not (isinstance(d, dict) and isinstance(d.get("mac"), str) and "data" in d):
        return None
    return d["data"] if hmac.compare_digest(d["mac"], _mac(key, name, d["data"])) else None
