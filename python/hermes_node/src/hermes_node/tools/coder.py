"""Detect the user's own Claude Code / Codex CLIs and their login state (HANDOFF B9).

Only coarse, non-secret facts are reported (installed, version, logged in, auth method). Raw command output
is never forwarded, so tokens, emails or org ids printed by the CLIs never leave the machine.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
from typing import Any
from hermes_node.userpath import extend_path

extend_path()   # a launch agent's short PATH must still find the person's own `claude`, `opencode`, `cursor-agent`

PROBE_TIMEOUT_S = 15.0
_VERSION = re.compile(r"\d+\.\d+(?:\.\d+)?(?:[-+.][0-9A-Za-z.]+)?")


async def _run(argv: list[str], env: dict[str, str]) -> tuple[int | None, str]:
    try:
        p = await asyncio.create_subprocess_exec(
            *argv, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
            env=env, start_new_session=True,
        )
    except OSError:
        return None, ""
    try:
        out, _ = await asyncio.wait_for(p.communicate(), PROBE_TIMEOUT_S)
    except asyncio.TimeoutError:
        try:
            p.kill()
        except ProcessLookupError:
            pass
        await p.wait()
        return None, ""
    return p.returncode, out.decode("utf-8", "replace")


def _version(text: str) -> str | None:
    m = _VERSION.search(text)
    return m.group(0) if m else None


async def detect_claude(env: dict[str, str]) -> dict[str, Any]:
    path = shutil.which("claude", path=env.get("PATH"))
    info: dict[str, Any] = {"installed": bool(path), "path": path, "version": None, "logged_in": False, "auth_method": None}
    if not path:
        return info
    _, v = await _run([path, "--version"], env)
    info["version"] = _version(v)
    code, out = await _run([path, "auth", "status"], env)
    try:
        j = json.loads(out)
        info["logged_in"] = bool(j.get("loggedIn"))
        if isinstance(j.get("authMethod"), str):
            info["auth_method"] = j["authMethod"][:40]
        if isinstance(j.get("subscriptionType"), str):
            info["subscription"] = j["subscriptionType"][:40]
    except (ValueError, AttributeError):
        low = out.lower()
        info["logged_in"] = code == 0 and "not logged in" not in low and "logged in" in low
    return info


async def detect_codex(env: dict[str, str]) -> dict[str, Any]:
    path = shutil.which("codex", path=env.get("PATH"))
    info: dict[str, Any] = {"installed": bool(path), "path": path, "version": None, "logged_in": False, "auth_method": None}
    if not path:
        return info
    _, v = await _run([path, "--version"], env)
    info["version"] = _version(v)
    code, out = await _run([path, "login", "status"], env)
    low = out.lower()
    info["logged_in"] = code == 0 and "not logged in" not in low and "logged in" in low
    if info["logged_in"]:
        info["auth_method"] = "chatgpt" if "chatgpt" in low else "api_key" if "api key" in low else "unknown"
    return info


async def detect(env: dict[str, str] | None = None) -> dict[str, Any]:
    env = dict(env if env is not None else os.environ)
    claude, codex = await asyncio.gather(detect_claude(env), detect_codex(env))
    return {"claude_code": claude, "codex": codex}


def coder_caps(detected: dict[str, Any]) -> list[str]:
    """Capabilities advertised in node.register: a coder counts only when installed and signed in."""
    caps = []
    for key in ("claude_code", "codex"):
        d = detected.get(key) or {}
        if d.get("installed") and d.get("logged_in"):
            caps.append(f"coder.{key}")
    return caps
