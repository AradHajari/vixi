"""Live token meter (exact provider numbers) and the coding model catalog.

``meter(home, session)``: the chat's context window and usage, served at ``GET /hermes-cloud/sessions/<id>/context`` and
pushed on the chat stream as ``context.usage`` after every model call (hermes_plugin/meter_hooks.py). Numbers:

- ``used_tokens`` is what the provider reported for the LAST call's whole prompt (non-cached + cache read + cache write,
  images included): ``source: "exact"``. Never a sum over calls. Between calls it is an estimate (``source: "estimate"``):
  upstream's own pre-request figure while a call is in flight, the compactor's figure right after a compaction, or a count
  from the stored active messages after a rewind / edit (``rewind_count`` changed). The next call makes it exact again.
- ``totals`` are sums over the chat's calls (state.db's session row, or this meter's own sums when it has seen more).
- ``breakdown`` splits the last prompt into system+tools / messages / images: the shares are estimates scaled to the exact
  total (``breakdown_source: "estimate"``); ``cache_read_tokens`` is the provider's own figure.
- ``compactions`` keeps the last few (when, before -> after tokens).
A figure the data does not hold is None ("Not reported"), never invented. No text of the chat is stored.

``catalog(tiers, ...)``: the model picker's options: Vixi's own tiers (people see tier names, never model ids: model_choice.py)
plus what connected coding subscriptions and keys expose, read from each tool's own config on this machine. Served at
``GET /hermes-cloud/coding-models``. A model a tool does not report is not invented.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Mapping

CHARS_PER_TOKEN = 3.6
FIXED_TOKENS = 22_000       # system prompt + tool schemas when no call has measured them (measured 22.6k on the Vixi instance)
WINDOW = 200_000
COMPACT_AT = 150_000        # a non-Gemini 200K model compacts at 75% (upstream's floor for small windows)
IMAGE_TOKENS = 1500         # agent.image_token_cost.DEFAULT_IMAGE_TOKEN_COST (the instance learns a per-model figure)
MAX_COMPACTIONS = 12
MAX_CALL_LOG = 50
FILE_V = 2                  # the per-session file's format (the estimate-only meter wrote none)
# Gemini 4 tiers: config_init.MODEL_CONTEXT_LENGTHS / MODEL_THRESHOLD_TOKENS (window, compaction trigger)
GEMINI_LIMITS = (1_048_576, 250_000)
COMPACTION_MIN = 100_000
COMPACTION_MAX = 800_000
_THRESHOLD_RE = re.compile(r"(?m)^\s+threshold_tokens\s*:\s*(\d+)\s*(?:#.*)?$")
# Stat-keyed caches ((path, mtime_ns, size) -> parsed value) so hot-path reads never re-parse unchanged files.
_overrides_cache: tuple[str, int, int, dict[str, int]] = ("", -1, -1, {})
_default_limit_cache: tuple[str, int, int, int | None] = ("", -1, -1, None)


def limits(model: str | None) -> tuple[int, int]:
    """(window, compaction trigger) in tokens for a model id; every Gemini model has a 1M window and compacts at 250K."""
    name = str(model or "").lower()
    if name.startswith("gemini-") or "gemini-" in name:
        return GEMINI_LIMITS
    return WINDOW, COMPACT_AT


def _overrides_path(home: Path) -> Path:
    return home / ".hermes-cloud" / "compaction_overrides.json"


def _load_overrides_cached(home: Path) -> dict[str, int]:
    global _overrides_cache
    path = _overrides_path(home)
    sp = str(path)
    try:
        st = path.stat()
    except OSError:
        if _overrides_cache[0] == sp:
            _overrides_cache = (sp, -1, -1, {})
        return {}
    if _overrides_cache[0] == sp and _overrides_cache[1] == st.st_mtime_ns and _overrides_cache[2] == st.st_size:
        return _overrides_cache[3]
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        parsed = {str(k): v for k, v in raw.items()
                  if isinstance(v, int) and not isinstance(v, bool) and COMPACTION_MIN <= v <= COMPACTION_MAX} if isinstance(raw, dict) else {}
    except (OSError, ValueError):
        parsed = {}
    _overrides_cache = (sp, st.st_mtime_ns, st.st_size, parsed)
    return parsed


def read_session_compaction(home: Path, sid: str) -> int | None:
    """Per-chat compaction override in tokens, or None if the chat follows the default."""
    return _load_overrides_cached(home).get(sid) if sid else None


def set_session_compaction(home: Path, sid: str, tokens: int | None) -> int | None:
    """Set (or clear with None) a chat's compaction threshold override in tokens."""
    global _overrides_cache
    if not sid:
        raise ValueError("session id required")
    if tokens is not None:
        if not isinstance(tokens, int) or isinstance(tokens, bool) or not (COMPACTION_MIN <= tokens <= COMPACTION_MAX):
            raise ValueError(f"compact_at_tokens must be between {COMPACTION_MIN} and {COMPACTION_MAX} or null")
    path = _overrides_path(home)
    with _lock:
        d = dict(_load_overrides_cached(home))
        if tokens is None:
            d.pop(sid, None)
        else:
            d[sid] = tokens
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".co")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(d))
        os.replace(tmp, path)
        try:
            st = path.stat()
            _overrides_cache = (str(path), st.st_mtime_ns, st.st_size, d)
        except OSError:
            _overrides_cache = ("", -1, -1, {})
    return tokens


def default_compaction_limit(home: Path, model: str | None) -> int:
    """Configured default trigger from $HERMES_HOME/config.yaml (mtime-cached), clamped to model window."""
    global _default_limit_cache
    window, fallback = limits(model)
    cfg = home / "config.yaml"
    sp = str(cfg)
    val: int | None = None
    try:
        st = cfg.stat()
        if _default_limit_cache[0] == sp and _default_limit_cache[1] == st.st_mtime_ns and _default_limit_cache[2] == st.st_size:
            val = _default_limit_cache[3]
        else:
            m = _THRESHOLD_RE.search(cfg.read_text(encoding="utf-8"))
            parsed = int(m.group(1)) if m else None
            val = parsed if parsed is not None and COMPACTION_MIN <= parsed <= COMPACTION_MAX else None
            _default_limit_cache = (sp, st.st_mtime_ns, st.st_size, val)
    except (OSError, ValueError):
        pass
    return min(val, window) if val is not None else fallback


CACHE_TTL_S = 300           # Anthropic prompt cache (5 min; a 1 h write is used where the gateway asks for it)
_lock = threading.Lock()


def _dir(home: Path) -> Path:
    return home / "cache" / "meter"


def _file(home: Path, sid: str) -> Path:
    return _dir(home) / (re.sub(r"[^\w-]", "_", sid)[:80] + ".json")


def _load(home: Path, sid: str) -> dict[str, Any]:
    try:
        d = json.loads(_file(home, sid).read_text())
        # Files the estimate-only meter wrote (no "v", "compactions" a bare number) are not read: the chat is rebuilt from state.db.
        return d if isinstance(d, dict) and d.get("v") == FILE_V else {}
    except (OSError, ValueError):
        return {}


def _write(home: Path, sid: str, snap: dict[str, Any]) -> None:
    snap["v"] = FILE_V
    try:
        f = _file(home, sid)
        f.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=f.parent, prefix=".m")
        with os.fdopen(fd, "w") as fh:
            fh.write(json.dumps(snap))
        os.replace(tmp, f)
    except OSError:
        pass


def _int(v: Any) -> int:
    try:
        return max(0, int(v))
    except (TypeError, ValueError):
        return 0


# ------------------------------------------------------------------------------------------------ cost (USD)
# Mirror of services/control/src/services/model-costs.ts (the source of truth; tests/test_context_meter.py fails when they drift).
# (input, output, cache write, cache read) USD per 1M tokens; `changes`: (UTC date, rate) replacing the base from then on.
_FLASH = (0.75, 3.75, 0.75, 0.075)
_FLASH_2027 = (1.5, 7.5, 1.5, 0.15)
PRICES: dict[str, dict[str, Any]] = {
    "gemini-4-neon": {"base": (3.0, 15.0, 3.0, 0.15)},
    "gemini-4-carbon": {"base": (2.0, 10.0, 2.0, 0.1), "changes": [("2026-12-01", (4.0, 20.0, 4.0, 0.2))]},
    "gemini-3.8-flash": {"base": _FLASH, "changes": [("2027-01-01", _FLASH_2027)]},
    "gemini-3.6-flash": {"base": _FLASH, "changes": [("2027-01-01", _FLASH_2027)]},
    "gemini-3.7-flash": {"base": _FLASH},
    "gemini-3.5-flash": {"base": _FLASH},
    "gemini-3.1-pro-preview": {"base": (2.0, 12.0, 2.0, 0.2), "long": (200_000, (4.0, 18.0, 4.0, 0.4))},
    "gemini-4-hydrogen": {"base": (1.5, 7.5, 1.5, 0.075)},
}


def price_key(model: str | None) -> str | None:
    for k in PRICES:
        if model and k in str(model):
            return k
    return None


def cost_usd(model: str | None, *, prompt: int, output: int, cache_read: int = 0, cache_write: int = 0, at: float | None = None) -> float | None:
    """Cost of one call from its tokens (uncached input, cache reads/writes, output); None when the model has no price."""
    key = price_key(model)
    if key is None:
        return None
    p = PRICES[key]
    rate = p["base"]
    day = time.strftime("%Y-%m-%d", time.gmtime(at if at is not None else time.time()))
    for frm, r in p.get("changes", ()):
        if day >= frm:
            rate = r
    if "long" in p and prompt > p["long"][0]:
        rate = p["long"][1]
    fresh = max(0, prompt - cache_read - cache_write)
    return (fresh * rate[0] + output * rate[1] + cache_write * rate[2] + cache_read * rate[3]) / 1_000_000


# ------------------------------------------------------------------------------------------------ state.db (read only)
def _session_row(home: Path, sid: str) -> dict[str, Any]:
    try:
        db = sqlite3.connect(f"file:{home / 'state.db'}?mode=ro", uri=True, timeout=2)
    except sqlite3.Error:
        return {}
    try:
        db.row_factory = sqlite3.Row
        r = db.execute("SELECT model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, "
                       "api_call_count, rewind_count, estimated_cost_usd, actual_cost_usd FROM sessions WHERE id=?", (sid,)).fetchone()
        return dict(r) if r else {}
    except sqlite3.Error:
        return {}
    finally:
        db.close()


def helpers_totals(home: Path, sid: str, now: float | None = None) -> dict[str, Any] | None:
    """The chat's helpers (delegate_task children and theirs, via sessions.parent_session_id): summed tokens and cost,
    priced per helper at its own model; None when the chat has none. Helpers have their own context windows, so this is
    spend only, never part of the context figure."""
    try:
        db = sqlite3.connect(f"file:{home / 'state.db'}?mode=ro", uri=True, timeout=2)
    except sqlite3.Error:
        return None
    try:
        db.row_factory = sqlite3.Row
        if "parent_session_id" not in {r[1] for r in db.execute("PRAGMA table_info(sessions)")}:
            return None
        rows: list[dict[str, Any]] = []
        todo, seen = [sid], {sid}
        for _ in range(4):                      # helpers of helpers (max_spawn_depth is at most 3)
            if not todo:
                break
            q = ",".join("?" * len(todo))
            kids = [dict(r) for r in db.execute(
                "SELECT id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, estimated_cost_usd, "
                f"actual_cost_usd FROM sessions WHERE parent_session_id IN ({q})", todo)]
            kids = [k for k in kids if k["id"] not in seen]
            seen.update(k["id"] for k in kids)
            rows += kids
            todo = [k["id"] for k in kids]
    except sqlite3.Error:
        return None
    finally:
        db.close()
    if not rows:
        return None
    t = {"sessions": len(rows), "input": 0, "cache_read": 0, "cache_write": 0, "output": 0}
    cost, approx, unpriced = 0.0, False, False
    for k in rows:
        cr, cw, out = _int(k.get("cache_read_tokens")), _int(k.get("cache_write_tokens")), _int(k.get("output_tokens"))
        inp = _int(k.get("input_tokens")) + cr + cw
        t["input"] += inp
        t["cache_read"] += cr
        t["cache_write"] += cw
        t["output"] += out
        known = k.get("actual_cost_usd") or k.get("estimated_cost_usd")
        if known:
            cost += float(known)
            continue
        c = cost_usd(k.get("model") or "", prompt=inp, output=out, cache_read=cr, cache_write=cw, at=now or time.time()) \
            if price_key(k.get("model") or "") else None
        if c is None:
            unpriced = True
        else:
            cost, approx = cost + float(c), True
    t["fresh"] = max(0, t["input"] - t["cache_read"] - t["cache_write"])
    t["total"] = t["input"] + t["output"]
    t["cost_usd"] = None if unpriced and not cost else round(cost, 6)
    t["cost_approx"] = approx or unpriced
    return t


def rewind_count(home: Path, sid: str) -> int:
    return _int(_session_row(home, sid).get("rewind_count"))


def image_tokens(home: Path, model: str | None) -> int:
    """The per-image price the instance learned for this model (agent.image_token_cost), else its default."""
    try:
        t = json.loads((home / "cache" / "image_token_costs.json").read_text())
        name = str(model or "")
        for k, v in t.items():
            if name and str(k).split("@", 1)[0] == name and isinstance(v, int) and v > 0:
                return v
    except (OSError, ValueError, AttributeError):
        pass
    return IMAGE_TOKENS


def _active_estimate(home: Path, sid: str, model: str | None, base: int) -> tuple[int, int] | None:
    """(tokens, images) estimated from the chat's ACTIVE stored messages (about 3.6 chars a token, images priced as the
    instance learned) plus the fixed system+tools block. None when the chat is not in state.db."""
    try:
        db = sqlite3.connect(f"file:{home / 'state.db'}?mode=ro", uri=True, timeout=2)
    except sqlite3.Error:
        return None
    chars = imgs = 0
    try:
        found = False
        for content, api, calls in db.execute("SELECT content, api_content, tool_calls FROM messages WHERE session_id=? AND active=1 "
                                              "AND role IN ('user','assistant','tool')", (sid,)):
            found = True
            c = api if api else content
            if isinstance(c, str) and c[:1] == "[":
                try:
                    parts = json.loads(c)
                except ValueError:
                    parts = None
                if isinstance(parts, list):
                    for p in parts:
                        if isinstance(p, dict) and str(p.get("type") or "") in ("image_url", "input_image", "image"):
                            imgs += 1
                        elif isinstance(p, dict):
                            chars += len(str(p.get("text") or ""))
                    c = ""
            chars += len(c) if isinstance(c, str) else 0
            chars += len(calls) if isinstance(calls, str) else 0
        if not found and not _session_row(home, sid):
            return None
    except sqlite3.Error:
        return None
    finally:
        db.close()
    return int(chars / CHARS_PER_TOKEN) + imgs * image_tokens(home, model) + base, imgs


# ------------------------------------------------------------------------------------------------ recording (plugin hooks)
def on_request(home: Path, sid: str, *, approx: int, model: str | None = None, system_chars: int = 0, tools_chars: int = 0,
               message_chars: int = 0, images: int = 0, prompt_id: str | None = None, steer: bool = False,
               now: float | None = None) -> None:
    """Before a model call: upstream's rough figure for the whole request (system + messages + tool schemas + images), kept as
    the estimate until the call reports its real usage. ``raw`` is the unscaled split the breakdown is scaled from."""
    now = now or time.time()
    img = images * image_tokens(home, model)
    sys_t = int(system_chars / CHARS_PER_TOKEN)
    tools_t = int(tools_chars / CHARS_PER_TOKEN)
    msg_t = int(message_chars / CHARS_PER_TOKEN)
    if tools_chars > 0:
        # Direct measurement of system prompt + serialized tool definitions: never dumps approx drift into system_tools.
        st_t = sys_t + tools_t
    elif system_chars > 0:
        # Legacy caller without tools_chars: cap fallback residual so estimator drift cannot inflate system+tools.
        residual = max(0, int(approx) - msg_t - img)
        st_t = max(sys_t, min(residual, sys_t + 25_000))
    else:
        st_t = max(0, int(approx) - msg_t - img)
    raw = {"system_tools": st_t, "messages": msg_t, "images": img}
    with _lock:
        s = _load(home, sid)
        s["est"] = {"tokens": _int(approx), "at": now, "kind": "request"}
        s["raw"] = raw
        s["images"] = int(images)
        if model:
            s["model"] = str(model)
        if prompt_id is not None:
            s["pending_prompt_id"] = str(prompt_id)
        if steer:
            s["pending_steer"] = True
        _write(home, sid, s)


def on_call(home: Path, sid: str, *, usage: Mapping[str, Any] | None, model: str | None = None, context_length: int | None = None,
            rewinds: int | None = None, now: float | None = None) -> bool:
    """After a model call: the provider's usage replaces the estimate. False when the call reported none."""
    u = usage or {}
    cache_read, cache_write, fresh = _int(u.get("cache_read_tokens")), _int(u.get("cache_write_tokens")), _int(u.get("input_tokens"))
    prompt = _int(u.get("prompt_tokens")) or fresh + cache_read + cache_write
    if prompt <= 0:
        return False
    now = now or time.time()
    out = _int(u.get("output_tokens"))
    with _lock:
        s = _load(home, sid)
        prev_last = s.get("last") if isinstance(s.get("last"), dict) else None
        prev_at = float(prev_last["at"]) if prev_last and prev_last.get("at") else None
        gap_s = round(max(0.0, now - prev_at), 1) if prev_at is not None else None
        pending_pid = s.pop("pending_prompt_id", None)
        prev_pid = s.get("last_prompt_id")
        prompt_changed = bool(pending_pid and prev_pid and pending_pid != prev_pid)
        if pending_pid:
            s["last_prompt_id"] = pending_pid
        post_compact = bool(s.pop("pending_post_compact", False))
        steer = bool(s.pop("pending_steer", False))
        mdl = str(model or s.get("model") or "")
        cost = cost_usd(mdl, prompt=prompt, output=out, cache_read=cache_read, cache_write=cache_write, at=now)
        uncached = max(0, prompt - cache_read - cache_write)
        s["last"] = {"prompt": prompt, "input": fresh, "cache_read": cache_read, "cache_write": cache_write, "output": out, "at": now, "cost": cost}
        rec = {"at": round(now, 1), "gap_s": gap_s, "in": prompt, "cr": cache_read, "cw": cache_write, "unc": uncached,
               "out": out, "prompt_changed": prompt_changed, "post_compact": post_compact, "steer": steer}
        s["recent_calls"] = (list(s.get("recent_calls") or []) + [rec])[-MAX_CALL_LOG:]
        s.pop("est", None)
        if model:
            s["model"] = str(model)
        if context_length and _int(context_length):
            s["context_length"] = _int(context_length)
        if rewinds is not None:
            s["rewinds"] = int(rewinds)
        t = s.setdefault("totals", {"prompt": 0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "reasoning": 0, "calls": 0})
        if cost is None:
            t["unpriced"] = _int(t.get("unpriced")) + 1
        else:
            t["cost"] = float(t.get("cost") or 0.0) + cost
        for k, v in (("prompt", prompt), ("input", fresh), ("output", out), ("cache_read", cache_read), ("cache_write", cache_write),
                     ("reasoning", _int(u.get("reasoning_tokens"))), ("calls", 1)):
            t[k] = _int(t.get(k)) + v
        raw = s.get("raw")
        if isinstance(raw, dict):   # scale the estimated split to the real total; images keep their (calibrated) price
            img = min(_int(raw.get("images")), prompt)
            rest, a, b = prompt - img, _int(raw.get("system_tools")), _int(raw.get("messages"))
            st = int(rest * a / (a + b)) if a + b else rest
            s["breakdown"] = {"system_tools": st, "messages": rest - st, "images": img}
            s["base"] = st
        _write(home, sid, s)
        return True


def on_compaction(home: Path, sid: str, *, before: Any = None, after: Any = None, kind: str = "summarize", reason: str = "",
                  now: float | None = None) -> None:
    """A compaction committed: record it and show its (rough) after-figure until the next call reports the real one."""
    now = now or time.time()
    with _lock:
        s = _load(home, sid)
        rec = {"at": now, "kind": str(kind or "summarize"), "reason": str(reason or ""),
               "before": _int(before) or None, "after": _int(after) or None}
        s["compaction_count"] = _int(s.get("compaction_count")) + 1
        s["compactions"] = (list(s.get("compactions") or []) + [rec])[-MAX_COMPACTIONS:]
        s["pending_post_compact"] = True
        if rec["after"]:
            s["est"] = {"tokens": rec["after"], "at": now, "kind": "compaction"}
        s.pop("breakdown", None)
        _write(home, sid, s)


# ------------------------------------------------------------------------------------------------ the payload
def meter(home: Path, sid: str, model: str | None = None, *, now: float | None = None) -> dict[str, Any]:
    """The chat's context and usage. ``model``: the chat's current model id when the caller knows it (a picker switch moves
    the window before the next call); else the last call's."""
    now = now or time.time()
    s = _load(home, sid)
    row = _session_row(home, sid)
    last = s.get("last") if isinstance(s.get("last"), dict) else None
    est = s.get("est") if isinstance(s.get("est"), dict) else None
    given, model = model, model or s.get("model") or row.get("model")
    window, _ = limits(model)
    if _int(s.get("context_length")) and not given:   # the compressor's own window (upstream) beats the table
        window = _int(s["context_length"])
    compact_default = min(default_compaction_limit(home, model), window)
    compact_override = read_session_compaction(home, sid)
    compact_at = min(compact_override, window) if compact_override is not None else compact_default
    base = _int(s.get("base")) or _int(_shared_base(home)) or FIXED_TOKENS
    used: int | None = None
    source, stale = "none", None
    images = _int(s.get("images"))
    if last and not est:
        used, source = last["prompt"], "exact"
    elif est:
        used, source = est["tokens"], "estimate"
    if last and _int(row.get("rewind_count")) != _int(s.get("rewinds", row.get("rewind_count"))) and not (est and est["at"] > last["at"]):
        stale = "rewind"   # the history changed since the last call (rewind / edit): what the figure counted is partly gone
    if (used is None and (row or s)) or stale:
        guess = _active_estimate(home, sid, model, base)
        if guess:
            used, source, images = guess[0], "estimate", guess[1]
    t = s.get("totals") if isinstance(s.get("totals"), dict) else {}
    calls_db = _int(row.get("api_call_count"))
    mine = {"input": _int(t.get("prompt")), "output": _int(t.get("output")), "cache_read": _int(t.get("cache_read")),
            "cache_write": _int(t.get("cache_write")), "reasoning": _int(t.get("reasoning")), "calls": _int(t.get("calls"))}
    cost: float | None = None
    approx = False
    if row and calls_db >= mine["calls"]:
        totals = {"input": _int(row.get("input_tokens")) + _int(row.get("cache_read_tokens")) + _int(row.get("cache_write_tokens")),
                  "output": _int(row.get("output_tokens")), "cache_read": _int(row.get("cache_read_tokens")),
                  "cache_write": _int(row.get("cache_write_tokens")), "reasoning": _int(row.get("reasoning_tokens")), "calls": calls_db}
        if mine["calls"] == calls_db and not _int(t.get("unpriced")):
            cost = t.get("cost")                       # every call was priced when it happened (its own date and prompt size)
        elif calls_db and price_key(model) and "long" not in PRICES[price_key(model)]:
            cost, approx = cost_usd(model, prompt=totals["input"], output=totals["output"], cache_read=totals["cache_read"],
                                    cache_write=totals["cache_write"], at=now), True   # calls this meter did not see: today's rate, this model
    elif t:
        totals = mine
        cost = None if _int(t.get("unpriced")) else t.get("cost")
    else:
        totals = None
    if totals is not None:
        totals["fresh"] = max(0, totals["input"] - totals["cache_read"] - totals["cache_write"])
        totals["total"] = totals["input"] + totals["output"]
        totals["cost_usd"] = float(cost) if cost is not None else None
        totals["cost_approx"] = bool(approx and cost is not None)
    comps = list(s.get("compactions") or [])
    out: dict[str, Any] = {
        "v": 2, "session_id": sid, "source": source, "stale": stale, "updated_at": (last or est or {}).get("at"),
        "used_tokens": used, "window_tokens": window, "compact_at_tokens": compact_at, "compact_at_default": compact_default, "compact_at_override": compact_override,
        "percent": round(100 * used / window, 1) if used is not None else None,
        "percent_to_compaction": round(100 * used / compact_at, 1) if used is not None else None,
        "images": images, "image_tokens_each": image_tokens(home, model),
        "model": str(model) if model else None, "model_last": s.get("model"),
        "last_call": ({"input_tokens": last["prompt"], "fresh_tokens": max(0, last["prompt"] - last["cache_read"] - last["cache_write"]),
                       "cache_read_tokens": last["cache_read"], "cache_write_tokens": last["cache_write"], "output_tokens": last["output"],
                       "total_tokens": last["prompt"] + last["output"], "cost_usd": last.get("cost")} if last else None),
        "breakdown": s.get("breakdown") if source == "exact" and isinstance(s.get("breakdown"), dict) else None,
        "breakdown_source": "estimate", "totals": totals, "helpers": helpers_totals(home, sid, now),
        "compactions": {"count": _int(s.get("compaction_count")), "last": comps[-1] if comps else None},
        "cache_ttl_s": CACHE_TTL_S, "cache_warm": bool(last and now < last["at"] + CACHE_TTL_S),
    }
    return out


def _shared_base(home: Path) -> int:
    """Newest measured system+tools block of any chat here (a new or rewound chat starts from it)."""
    try:
        best = (0.0, 0)
        for f in _dir(home).glob("*.json"):
            d = json.loads(f.read_text())
            at = float((d.get("last") or {}).get("at") or 0)
            if d.get("base") and at > best[0]:
                best = (at, int(d["base"]))
        return best[1]
    except (OSError, ValueError, TypeError):
        return 0


# ------------------------------------------------------------------------------------------------ model catalog
CLAUDE_ALIASES = [("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")]


def _read(p: Path) -> str:
    try:
        return p.read_text(errors="replace")
    except OSError:
        return ""


def _opencode_models() -> list[str]:
    exe = shutil.which("opencode")
    if not exe:
        return []
    try:
        r = subprocess.run([exe, "models"], capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.TimeoutExpired):
        return []
    return [ln.strip() for ln in r.stdout.splitlines() if re.fullmatch(r"[\w.-]+/[\w.:-]+", ln.strip())][:60]


def catalog(tiers: Mapping[str, str] | None, *, home_dir: Path | None = None, env: Mapping[str, str] | None = None, default_tier: str | None = None) -> dict[str, Any]:
    """Options: {id, agent, label, model, payer, cost, default?}. ``tiers`` is {tier: model} (model ids are not returned for Vixi)."""
    home_dir = home_dir or Path.home()
    env = env if env is not None else os.environ
    opts: list[dict[str, Any]] = []
    for t in (tiers or {}):
        opts.append({"id": f"vixi:{t}", "agent": "vixi", "label": t.capitalize(), "model": None, "payer": "Vixi plan",
                     "cost": "counts against your Vixi plan", "default": t == (default_tier or "fast")})   # the account default (Fast); Smart is opt-in
    if shutil.which("claude") or (home_dir / ".claude").is_dir():
        cfg = _read(home_dir / ".claude" / "settings.json")
        cur = (re.search(r'"model"\s*:\s*"([^"]+)"', cfg) or [None, None])[1]
        for alias, label in CLAUDE_ALIASES:
            opts.append({"id": f"claude-code:{alias}", "agent": "claude-code", "label": f"Claude Code, {label}", "model": alias,
                         "payer": "your Claude subscription or Anthropic key", "cost": "counts against your Claude limits",
                         "default": cur == alias})
    if shutil.which("codex") or (home_dir / ".codex").is_dir():
        cfg = _read(home_dir / ".codex" / "config.toml")
        cur = (re.search(r'^\s*model\s*=\s*"([^"]+)"', cfg, re.M) or [None, None])[1]
        if cur:
            opts.append({"id": f"codex:{cur}", "agent": "codex", "label": f"Codex, {cur}", "model": cur,
                         "payer": "your ChatGPT subscription or OpenAI key", "cost": "counts against your Codex limits", "default": True})
    oc = _opencode_models()
    if oc and (env.get("GOOGLE_GENERATIVE_AI_API_KEY") or env.get("GEMINI_API_KEY")):   # OpenCode's catalog can lag: the node adapter adds these when a Google key is injected
        oc += [f"google/{g}" for g in ("gemini-4-neon", "gemini-4-carbon", "gemini-3.8-flash") if f"google/{g}" not in oc]
    for m in oc:
        opts.append({"id": f"opencode:{m}", "agent": "opencode", "label": f"OpenCode, {m}", "model": m,
                     "payer": "the provider key OpenCode has", "cost": "billed by that provider", "default": False})
    for var, agent, label in (("ANTHROPIC_API_KEY", "byok-anthropic", "Anthropic key"), ("OPENAI_API_KEY", "byok-openai", "OpenAI key"),
                              ("OPENROUTER_API_KEY", "byok-openrouter", "OpenRouter key")):
        if env.get(var):   # only presence is reported, never the value
            opts.append({"id": f"{agent}:*", "agent": agent, "label": label, "model": None, "payer": "your own API key",
                         "cost": "billed to your key", "default": False})
    return {"options": opts, "reported": sorted({o["agent"] for o in opts})}
