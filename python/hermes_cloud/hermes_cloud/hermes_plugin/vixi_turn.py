"""Per-turn timing, one log line per turn: `vixi-turn ...` (no message text, only ids, counts and times).

Uses only three hooks (pre_llm_call, pre_api_request, post_api_request). The stream hooks are deliberately NOT
registered: they run through a queue and dispatcher thread and change upstream's streaming path. The logger name starts
with `hermes_plugins` so upstream routes it to gateway.log as well as agent.log.
"""
from __future__ import annotations

import hashlib
import logging
import threading
import time
from typing import Any


LOG = logging.getLogger("hermes_plugins.hermes_cloud.vixi_turn")

MAX_STATES = 64
MAX_AGE_S = 600.0
HOOKS = ("pre_llm_call", "pre_api_request", "post_api_request")

_lock = threading.Lock()
_states: dict[str, dict[str, Any]] = {}
_last_call_meta: dict[str, dict[str, Any]] = {}
_count = 0


def _num(v: Any, default: float = -1) -> float:
    try:
        return float(v) if v is not None else default
    except (TypeError, ValueError):
        return default


def _ms(a: Any, b: Any) -> int:
    x, y = _num(a), _num(b)
    return int(round((x - y) * 1000)) if x >= 0 and y >= 0 else -1


def _int(v: Any) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return -1


def _wanted(platform: Any, session_id: Any) -> bool:
    return bool(session_id) and (platform or "") in ("api_server", "")


def pre_llm_call(**kw: Any) -> None:
    sid = kw.get("session_id")
    if not _wanted(kw.get("platform"), sid):
        return None
    global _count
    now = time.time()
    with _lock:
        cur = _states.get(sid)
        turn = kw.get("turn_id")
        if cur is not None and turn is not None and cur.get("turn_id") == turn:
            return None
        for k in [k for k, v in _states.items() if now - v["t_llm"] > MAX_AGE_S]:
            del _states[k]
        while len(_states) >= MAX_STATES:
            del _states[next(iter(_states))]
        _count += 1
        _states[sid] = {"t_llm": now, "turn_id": turn, "n": _count, "cold": _count == 1, "retries": 0, "req": False}
    return None


def pre_api_request(**kw: Any) -> None:
    sid = kw.get("session_id")
    with _lock:
        st = _states.get(sid)
        if st is None:
            return None
        st["retries"] = max(st["retries"], _int(kw.get("retry_count")) if kw.get("retry_count") is not None else 0)
        if st["req"]:
            return None
        sp = kw.get("system_prompt") or ""
        pid = hashlib.sha1(sp.encode("utf-8", "replace")).hexdigest()[:8] if sp else "-"
        msgs = kw.get("request_messages")
        steer = False
        if isinstance(msgs, list):
            for m in reversed(msgs):
                if isinstance(m, dict) and m.get("role") == "user":
                    c = m.get("content")
                    steer = (m.get("display_kind") == "steer"
                             or (isinstance(c, str) and "[OUT-OF-BAND USER MESSAGE" in c)
                             or (isinstance(c, list) and any(isinstance(p, dict) and "[OUT-OF-BAND USER MESSAGE" in str(p.get("text") or "") for p in c)))
                    break
        st.update(
            req=True, t_req=kw.get("started_at"), tools=_int(kw.get("tool_count")), sys_chars=len(sp),
            prompt_id=pid, approx_in=_int(kw.get("approx_input_tokens")), steer=steer,
        )
    return None


def post_api_request(**kw: Any) -> None:
    sid = kw.get("session_id")
    now = time.time()
    with _lock:
        st = _states.pop(sid, None)
        prev = _last_call_meta.get(sid) if sid else None
        if st is not None and sid:
            if len(_last_call_meta) >= MAX_STATES and sid not in _last_call_meta:
                del _last_call_meta[next(iter(_last_call_meta))]
            _last_call_meta[sid] = {"at": now, "prompt_id": st.get("prompt_id", "-")}
    if st is None:
        return None
    usage = kw.get("usage")
    u = (lambda k: _int(usage.get(k) if isinstance(usage, dict) else getattr(usage, k, None)))
    # `started_at` of the post hook is the API attempt's start (after the request was assembled); the pre hook of the
    # first iteration still carries None for it, so prep_ms (turn start -> request sent) comes from here.
    started = kw.get("started_at") if kw.get("started_at") is not None else st.get("t_req")
    gap_s = round(max(0.0, now - prev["at"]), 1) if prev and prev.get("at") else -1.0
    pid = st.get("prompt_id", "-")
    prompt_changed = int(bool(prev and prev.get("prompt_id") not in (None, "-") and pid != "-" and pid != prev.get("prompt_id")))
    in_tok, cr_tok, cw_tok = u("input_tokens"), u("cache_read_tokens"), u("cache_write_tokens")
    prompt_tok = u("prompt_tokens")
    unc_tok = max(0, prompt_tok - max(0, cr_tok) - max(0, cw_tok)) if prompt_tok >= 0 else in_tok
    LOG.info(
        "vixi-turn session=%s n=%d cold=%d llm_call_at=%.3f prep_ms=%d ttfb_ms=%d api_ms=%d retries=%d model=%s tools=%d "
        "sys_chars=%d prompt_id=%s input=%d cache_read=%d cache_write=%d output=%d gap_s=%.1f unc=%d prompt_changed=%d steer=%d",
        sid, st["n"], int(st["cold"]), st["t_llm"], _ms(started, st["t_llm"]),
        _ms(kw.get("first_chunk_at"), started), int(_num(kw.get("api_duration")) * 1000) if _num(kw.get("api_duration")) >= 0 else -1,
        st["retries"], kw.get("model") or "-", st.get("tools", -1), st.get("sys_chars", -1), pid,
        in_tok, cr_tok, cw_tok, u("output_tokens"), gap_s, unc_tok, prompt_changed, int(bool(st.get("steer"))),
    )
    return None


def register(ctx: Any) -> None:
    for name, fn in zip(HOOKS, (pre_llm_call, pre_api_request, post_api_request)):
        try:
            ctx.register_hook(name, _safe(fn))
        except Exception:  # noqa: BLE001 - timing must never break plugin start
            pass


def _safe(fn):
    def wrapped(**kw: Any) -> None:
        try:
            return fn(**kw)
        except Exception:  # noqa: BLE001
            return None
    wrapped.__name__ = fn.__name__
    return wrapped


def _reset() -> None:  # tests
    global _count
    with _lock:
        _states.clear()
        _last_call_meta.clear()
        _count = 0
