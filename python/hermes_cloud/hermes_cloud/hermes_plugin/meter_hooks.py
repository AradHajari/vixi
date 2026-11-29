"""Exact token usage for every chat: the hooks that feed ``context_meter`` (the sidecar's stdlib module, sidecar_mods.py).

- ``pre_api_request``: upstream's rough figure for the request about to go out (images priced as the instance learned).
- ``post_api_request``: the provider's usage for that call (prompt incl. cache and images, output, cache read/write).
  Then one ``context.usage`` event with the whole meter payload goes onto the chat's stream, so every open device updates
  at once without a request (journaled like ``context.compacted``).
- ``post_compaction``: before/after tokens of the compaction.
Observers only: nothing here raises into a turn.
"""
from __future__ import annotations

import hashlib
import logging
import os
from pathlib import Path
from typing import Any, Callable

from . import sidecar_mods, swarm_events

log = logging.getLogger("hermes_cloud.meter_hooks")

CONTEXT_USAGE = "context.usage"
Sink = Callable[[str, str, dict[str, Any]], None]
_sink: Sink = swarm_events.default_sink
_IMAGE_PARTS = ("image_url", "input_image", "image")


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data")


def _cm() -> Any:
    return sidecar_mods.load("context_meter")


def _part_chars(p: Any) -> tuple[int, int]:
    """(text chars, images) of one content part across OpenAI and Anthropic block shapes."""
    if isinstance(p, str):
        return len(p), 0
    if not isinstance(p, dict):
        return 0, 0
    kind = str(p.get("type") or "")
    if kind in _IMAGE_PARTS:
        return 0, 1
    if kind == "tool_result":
        c = p.get("content")
        if isinstance(c, list):
            ch = im = 0
            for sub in c:
                sc, si = _part_chars(sub)
                ch += sc
                im += si
            return ch, im
        return len(str(c or "")), 0
    if kind == "tool_use":
        return len(str(p.get("name") or "")) + len(str(p.get("input") or "")), 0
    if kind in ("thinking", "redacted_thinking"):
        return len(str(p.get("thinking") or p.get("data") or "")), 0
    return len(str(p.get("text") or "")), 0


def _count(messages: Any) -> tuple[int, int, int]:
    """(system chars, other message chars, images) of a request's messages."""
    sys_c = msg_c = imgs = 0
    for m in messages or ():
        if not isinstance(m, dict):
            continue
        c = m.get("content")
        n = 0
        if isinstance(c, list):
            for p in c:
                pc, pi = _part_chars(p)
                n += pc
                imgs += pi
        else:
            n = len(str(c or ""))
        n += len(str(m.get("tool_calls") or "")) if m.get("tool_calls") else 0
        if m.get("role") == "system":
            sys_c += n
        else:
            msg_c += n
    return sys_c, msg_c, imgs


def _tools_chars(request: Any) -> int:
    """Serialized character size of tool definitions in the outbound request payload."""
    if not isinstance(request, dict):
        return 0
    body = request.get("body")
    tools = body.get("tools") if isinstance(body, dict) else request.get("tools")
    if not isinstance(tools, list) or not tools:
        return 0
    try:
        import json as _json
        return len(_json.dumps(tools, separators=(",", ":"), default=str))
    except Exception:  # noqa: BLE001
        return len(str(tools))


def _is_steer_request(request_messages: Any) -> bool:
    """True when the newest user message carries an out-of-band steer marker."""
    if not isinstance(request_messages, list):
        return False
    for m in reversed(request_messages):
        if not isinstance(m, dict):
            continue
        if m.get("role") == "user":
            if m.get("display_kind") == "steer":
                return True
            c = m.get("content")
            if isinstance(c, str):
                return "[OUT-OF-BAND USER MESSAGE" in c
            if isinstance(c, list):
                return any(isinstance(p, dict) and "[OUT-OF-BAND USER MESSAGE" in str(p.get("text") or "") for p in c)
            return False
    return False


def pre_api_request(session_id: Any = None, approx_input_tokens: Any = None, request_messages: Any = None, system_prompt: Any = None,
                    request: Any = None, model: Any = None, **_: Any) -> None:
    cm = _cm()
    if cm is None or not session_id or not approx_input_tokens:
        return None
    sys_c, msg_c, imgs = _count(request_messages)
    sp_str = str(system_prompt or "")
    pid = hashlib.sha1(sp_str.encode("utf-8", "replace")).hexdigest()[:8] if sp_str else None
    cm.on_request(_home(), str(session_id), approx=int(approx_input_tokens), model=model,
                  system_chars=len(sp_str) or sys_c, tools_chars=_tools_chars(request),
                  message_chars=msg_c, images=imgs, prompt_id=pid, steer=_is_steer_request(request_messages))
    return None


def post_api_request(session_id: Any = None, usage: Any = None, model: Any = None, context_length: Any = None, **_: Any) -> None:
    cm = _cm()
    if cm is None or not session_id:
        return None
    sid, home = str(session_id), _home()
    u = usage if isinstance(usage, dict) else {k: getattr(usage, k, None) for k in (
        "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens", "prompt_tokens")}
    if cm.on_call(home, sid, usage=u, model=model, context_length=context_length, rewinds=cm.rewind_count(home, sid)):
        _sink(sid, CONTEXT_USAGE, cm.meter(home, sid))
    return None


def post_compaction(session_id: Any = None, kind: Any = None, reason: Any = None, before_tokens: Any = None, after_tokens: Any = None,
                    **_: Any) -> None:
    cm = _cm()
    if cm is None or not session_id or str(kind or "summarize") == "prune_tool_results":
        return None
    sid, home = str(session_id), _home()
    cm.on_compaction(home, sid, before=before_tokens, after=after_tokens, kind=str(kind or "summarize"), reason=str(reason or ""))
    _sink(sid, CONTEXT_USAGE, cm.meter(home, sid))
    return None


def _safe(fn: Callable[..., Any]) -> Callable[..., None]:
    def wrapped(**kw: Any) -> None:
        try:
            fn(**kw)
        except Exception:  # noqa: BLE001 - an observer never breaks a turn
            log.debug("meter hook %s failed", fn.__name__, exc_info=True)
    wrapped.__name__ = fn.__name__
    return wrapped


def register(ctx: Any) -> None:
    for name, fn in (("pre_api_request", pre_api_request), ("post_api_request", post_api_request), ("post_compaction", post_compaction)):
        try:
            ctx.register_hook(name, _safe(fn))
        except Exception:  # noqa: BLE001
            log.debug("%s hook not registered", name, exc_info=True)
