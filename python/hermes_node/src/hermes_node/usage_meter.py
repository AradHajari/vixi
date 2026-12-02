"""Coding-agent usage meters. Stdlib only.

One compact shape per connected agent (see docs/factory/USAGE-METERS.md). Every number is read the way the tool itself
reports it (its local session logs, its own stats database, or the rate-limit event its own CLI prints). A number a
provider does not expose is `None` (shown as "not reported"); nothing is estimated and no subscription token is ever read:
the only provider call is a one-word turn through the provider's own CLI, which prints its own limit event.

Meter shape::

    {agent, label, installed, connected, plan, planDetail,
     windows: [{id: "5h"|"7d"|"30d"|"day", label, usedFraction: 0..1|None, resetsAt: iso|None, status, source}],
     tokens: {day|week|month: {input, output, cacheRead, cacheWrite, reasoning, costUsd|None, sessions}},
     byProject: [{project, tokens(total), costUsd|None}],
     notReported: [str], source: str, asOf: iso}
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

HOME = Path(os.environ.get("HOME", "~")).expanduser()
_PROBE_CACHE: dict[str, tuple[float, Any]] = {}
PROBE_TTL = 600.0


def _iso(ts: float | None) -> str | None:
    return None if ts is None else datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse(ts: str) -> float:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()


def _zero(cost: float | None = None) -> dict[str, Any]:
    return {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "costUsd": cost, "sessions": 0}


def _spans(now: float) -> dict[str, float]:
    """Rolling windows, the way ccusage and opencode stats count: today (UTC midnight), 7 days, 30 days."""
    day0 = now - (now % 86400)
    return {"day": day0, "week": now - 7 * 86400, "month": now - 30 * 86400}


def _meter(agent: str, label: str) -> dict[str, Any]:
    return {"agent": agent, "label": label, "installed": False, "connected": False, "plan": None, "planDetail": None,
            "windows": [], "tokens": {}, "byProject": [], "notReported": [], "source": "", "asOf": _iso(time.time())}


def _run(argv: list[str], timeout: float = 20, cwd: str | None = None, both: bool = False) -> str | None:
    try:
        r = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, cwd=cwd or "/tmp", stdin=subprocess.DEVNULL)
        return r.stdout + (r.stderr if both else "")
    except (OSError, subprocess.SubprocessError):
        return None


def _which(name: str, extra: list[str] | None = None) -> str | None:
    p = shutil.which(name)
    if p:
        return p
    for d in (extra or []) + [str(HOME / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", str(HOME / ".opencode/bin")]:
        c = Path(d) / name
        if c.exists() and os.access(c, os.X_OK):
            return str(c)
    return None


# ---------------------------------------------------------------- Claude Code

def _claude_entries(root: Path, since: float) -> dict[tuple[str, str], dict[str, Any]]:
    """Assistant turns from ~/.claude/projects/**/*.jsonl, de-duplicated by (message id, request id) like ccusage."""
    seen: dict[tuple[str, str], dict[str, Any]] = {}
    if not root.is_dir():
        return seen
    for f in root.rglob("*.jsonl"):
        try:
            if f.stat().st_mtime < since:
                continue
            with f.open("r", errors="replace") as fh:
                for line in fh:
                    if '"usage"' not in line or '"assistant"' not in line:
                        continue
                    try:
                        o = json.loads(line)
                    except ValueError:
                        continue
                    m = o.get("message") or {}
                    u = m.get("usage")
                    if o.get("type") != "assistant" or not isinstance(u, dict) or not o.get("timestamp"):
                        continue
                    ts = _parse(o["timestamp"])
                    if ts < since or m.get("model") == "<synthetic>":
                        continue
                    key = (str(m.get("id") or o.get("uuid")), str(o.get("requestId") or ""))
                    seen[key] = {"ts": ts, "u": u, "cwd": o.get("cwd") or "", "sid": o.get("sessionId") or f.stem}
        except OSError:
            continue
    return seen


def _add(bucket: dict[str, Any], inp: int, out: int, cr: int, cw: int, reasoning: int = 0, cost: float | None = None) -> None:
    bucket["input"] += inp; bucket["output"] += out; bucket["cacheRead"] += cr; bucket["cacheWrite"] += cw; bucket["reasoning"] += reasoning
    if cost is not None:
        bucket["costUsd"] = (bucket["costUsd"] or 0.0) + cost


def claude_code(probe: bool = False, now: float | None = None, projects_root: Path | None = None) -> dict[str, Any]:
    now = now or time.time()
    m = _meter("claude-code", "Claude Code")
    exe = _which("claude")
    m["installed"] = bool(exe)
    if not exe:
        return m
    out = _run([exe, "auth", "status"], 15)
    try:
        auth = json.loads(out or "{}")
    except ValueError:
        auth = {}
    m["connected"] = bool(auth.get("loggedIn"))
    if auth.get("subscriptionType"):
        m["plan"] = str(auth["subscriptionType"])
        m["planDetail"] = auth.get("planTier")
    sp = _spans(now)
    ents = _claude_entries(projects_root or HOME / ".claude/projects", sp["month"])
    toks = {k: _zero() for k in sp}  # Claude Code logs carry no dollar cost, so costUsd stays None ("not reported")
    sess: dict[str, set[str]] = {k: set() for k in sp}
    proj: dict[str, int] = {}
    block_start = None
    for e in sorted(ents.values(), key=lambda x: x["ts"]):
        u = e["u"]; t = (int(u.get("input_tokens") or 0), int(u.get("output_tokens") or 0),
                         int(u.get("cache_read_input_tokens") or 0), int(u.get("cache_creation_input_tokens") or 0))
        for k, since in sp.items():
            if e["ts"] >= since:
                _add(toks[k], *t); sess[k].add(e["sid"])
        proj[e["cwd"] or "(unknown)"] = proj.get(e["cwd"] or "(unknown)", 0) + sum(t)
        # ccusage 5-hour block: starts at the first message after a 5 h gap, floored to the hour.
        if e["ts"] >= now - 5 * 3600 and block_start is None:
            block_start = e["ts"] - (e["ts"] % 3600)
    for k in sp:
        toks[k]["sessions"] = len(sess[k])
    m["tokens"] = toks
    m["byProject"] = [{"project": p, "tokens": n, "costUsd": None} for p, n in sorted(proj.items(), key=lambda x: -x[1])[:25]]
    m["source"] = "~/.claude/projects session logs (ccusage-style); limits from the claude CLI's own rate-limit event"
    m["notReported"] = ["costUsd (Claude Code logs carry no dollar cost)"]
    # A cache-only read never runs the (up to 90 s) probe itself, however old the cached window is; warm_async() refreshes it in the background.
    lim = _claude_limits(exe, now) if probe else (_PROBE_CACHE.get("claude") or (0, None))[1]
    if lim:
        m["windows"] = lim
        m["notReported"].append("windows the CLI does not print (it reports a window only when it is near its limit)")
    else:
        m["notReported"].append("limit windows (run a check to read them)")
    return m


_WARMING = {"on": False}


def warm_async() -> None:
    """Refresh Claude's limit window in a daemon thread when the cached one is missing or older than PROBE_TTL. Callers (the account
    menu's bridge op, the 5-minute coding report) never wait for it: they read whatever the cache holds now."""
    import threading
    exe = _which("claude")
    hit = _PROBE_CACHE.get("claude")
    if not exe or _WARMING["on"] or (hit and time.time() - hit[0] < PROBE_TTL):
        return
    _WARMING["on"] = True

    def run() -> None:
        try:
            _claude_limits(exe, time.time())
        except Exception:
            pass
        finally:
            _WARMING["on"] = False

    threading.Thread(target=run, name="usage-warm", daemon=True).start()


def _claude_limits(exe: str, now: float) -> list[dict[str, Any]] | None:
    hit = _PROBE_CACHE.get("claude")
    if hit and now - hit[0] < PROBE_TTL:
        return hit[1]
    out = _run([exe, "-p", "ok", "--output-format", "stream-json", "--verbose", "--model", "haiku"], 90)
    if not out:
        return hit[1] if hit else None
    wins: dict[str, dict[str, Any]] = {}
    for line in out.splitlines():
        if '"rate_limit_event"' not in line:
            continue
        try:
            info = json.loads(line).get("rate_limit_info") or {}
        except ValueError:
            continue
        for wid, w in (info.get("unifiedWindows") or {}).items():
            wins[wid] = w
        if info.get("rateLimitType") and info["rateLimitType"] not in wins:
            wins[info["rateLimitType"]] = info
    labels = {"five_hour": ("5h", "5-hour window"), "seven_day": ("7d", "Weekly window"), "seven_day_opus": ("7d", "Weekly (Opus)")}
    res = []
    for wid, w in wins.items():
        i, lab = labels.get(wid, (wid, wid.replace("_", " ")))
        res.append({"id": i, "label": lab, "usedFraction": w.get("utilization"),
                    "resetsAt": _iso(w["resetsAt"]) if w.get("resetsAt") else None,
                    "status": w.get("status") or "ok", "source": "claude CLI rate_limit_event"})
    _PROBE_CACHE["claude"] = (now, res)
    return res


# ---------------------------------------------------------------- Codex

def codex(probe: bool = False, now: float | None = None, root: Path | None = None) -> dict[str, Any]:
    now = now or time.time()
    m = _meter("codex", "Codex")
    exe = _which("codex")
    m["installed"] = bool(exe)
    if not exe:
        return m
    st = _run([exe, "login", "status"], 15, both=True) or ""
    m["connected"] = "logged in" in st.lower()
    sp = _spans(now)
    toks = {k: _zero() for k in sp}
    proj: dict[str, int] = {}
    latest: tuple[float, dict[str, Any]] | None = None
    sroot = root or HOME / ".codex/sessions"
    files = sorted(sroot.rglob("rollout-*.jsonl"), key=lambda p: p.stat().st_mtime) if sroot.is_dir() else []
    for f in files:
        if f.stat().st_mtime < sp["month"]:
            continue
        last_total, cwd, ts_first, ts_last = None, "", None, 0.0
        try:
            for line in f.open("r", errors="replace"):
                if '"token_count"' not in line and '"session_meta"' not in line:
                    continue
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                p = o.get("payload") or {}
                ts = _parse(o["timestamp"]) if o.get("timestamp") else 0.0
                if o.get("type") == "session_meta":
                    cwd = p.get("cwd") or ""; ts_first = ts
                elif p.get("type") == "token_count":
                    if (p.get("info") or {}).get("total_token_usage"):
                        last_total = p["info"]["total_token_usage"]; ts_last = ts
                    if p.get("rate_limits") and (latest is None or ts >= latest[0]):
                        latest = (ts, p["rate_limits"])
        except OSError:
            continue
        if not last_total:
            continue
        cached = int(last_total.get("cached_input_tokens") or 0)
        t = (max(0, int(last_total.get("input_tokens") or 0) - cached), int(last_total.get("output_tokens") or 0), cached,
             int(last_total.get("cache_write_input_tokens") or 0), int(last_total.get("reasoning_output_tokens") or 0))
        for k, since in sp.items():
            if (ts_first or ts_last) >= since:
                _add(toks[k], *t); toks[k]["sessions"] += 1
        proj[cwd or "(unknown)"] = proj.get(cwd or "(unknown)", 0) + sum(t[:4])
    m["tokens"] = toks
    m["byProject"] = [{"project": p, "tokens": n, "costUsd": None} for p, n in sorted(proj.items(), key=lambda x: -x[1])[:25]]
    m["source"] = "~/.codex/sessions rollout logs (token_count events, incl. the server's rate_limits)"
    m["notReported"] = ["costUsd (Codex reports tokens only)"]
    if latest is None and probe:
        _codex_probe(exe)
        return codex(False, now, root)
    if latest:
        rl = latest[1]
        m["plan"] = rl.get("plan_type")
        for key, default in (("primary", "primary"), ("secondary", "secondary")):
            w = rl.get(key)
            if not w:
                continue
            mins = w.get("window_minutes")
            wid = "5h" if mins == 300 else "7d" if mins == 10080 else "30d" if mins == 43200 else default
            lab = {"5h": "5-hour window", "7d": "Weekly window", "30d": "Monthly window"}.get(wid, wid)
            frac = None if w.get("used_percent") is None else round(float(w["used_percent"]) / 100.0, 4)
            m["windows"].append({"id": wid, "label": lab, "usedFraction": frac, "resetsAt": _iso(w.get("resets_at")),
                                 "status": "limited" if rl.get("rate_limit_reached_type") else "ok",
                                 "source": f"codex rate_limits as of {_iso(latest[0])}"})
    else:
        m["notReported"].append("limit windows (no Codex turn has run yet)")
    return m


def _codex_probe(exe: str) -> None:
    _run([exe, "exec", "--json", "--skip-git-repo-check", "reply ok"], 120)


# ---------------------------------------------------------------- OpenCode

def opencode(now: float | None = None, db: Path | None = None) -> dict[str, Any]:
    now = now or time.time()
    m = _meter("opencode", "OpenCode")
    exe = _which("opencode", [str(HOME / ".opencode/bin")])
    m["installed"] = bool(exe)
    if not exe:
        return m
    m["connected"] = True  # OpenCode runs against any configured provider/key; usage comes from its own database
    path = db or HOME / ".local/share/opencode/opencode.db"
    if not path.exists():
        m["notReported"].append("no OpenCode sessions yet")
        return m
    sp = _spans(now)
    toks = {k: _zero(0.0) for k in sp}
    proj: dict[str, list[float]] = {}
    try:   # what `opencode stats` sums: the tokens and cost on each assistant message (not the session rollup, which adds side calls)
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=3)
        rows = con.execute("select s.directory, m.time_created, m.data from session_message m join session_v2 s on s.id = m.session_id where m.type = 'assistant'").fetchall()
        sess_rows = con.execute("select id, time_created from session_v2 where parent_id is null or parent_id = ''").fetchall()
        con.close()
    except sqlite3.Error as e:
        m["notReported"].append(f"database unreadable ({type(e).__name__})")
        return m
    for sid, tc in sess_rows:
        for k, since in sp.items():
            if (tc or 0) / 1000.0 >= since:
                toks[k]["sessions"] += 1
    for d, tc, data in rows:
        try:
            o = json.loads(data)
        except ValueError:
            continue
        tk = o.get("tokens") or {}; ca = tk.get("cache") or {}
        t = (int(tk.get("input") or 0), int(tk.get("output") or 0), int(ca.get("read") or 0), int(ca.get("write") or 0), int(tk.get("reasoning") or 0))
        cost = float(o.get("cost") or 0); ts = (tc or 0) / 1000.0
        for k, since in sp.items():
            if ts >= since:
                _add(toks[k], *t, cost=cost)
        if ts >= sp["month"]:
            p = proj.setdefault(d or "(unknown)", [0.0, 0.0]); p[0] += sum(t[:4]); p[1] += cost
    m["tokens"] = toks
    m["byProject"] = [{"project": p, "tokens": int(v[0]), "costUsd": round(v[1], 4)} for p, v in sorted(proj.items(), key=lambda x: -x[1][0])[:25]]
    m["source"] = "OpenCode's own database (the data behind `opencode stats`); cost is what OpenCode computes from its price table"
    m["notReported"] = ["limit windows (OpenCode runs on your own provider or key; the provider sets limits)"]
    return m


# ---------------------------------------------------------------- Cursor, Antigravity

def cursor(now: float | None = None) -> dict[str, Any]:
    m = _meter("cursor", "Cursor")
    exe = _which("cursor-agent") or _which("agent")
    m["installed"] = bool(exe)
    if not exe:
        return m
    out = _run([exe, "about"], 20) or ""
    for line in out.splitlines():
        if line.startswith("Subscription Tier"):
            m["plan"] = line.split("Subscription Tier", 1)[1].strip() or None
    st = _run([exe, "status"], 20) or ""
    m["connected"] = "logged in" in st.lower()
    m["source"] = "cursor-agent about / status (the Cursor CLI prints the plan only)"
    m["notReported"] = ["limit windows", "tokens", "cost (the Cursor CLI exposes no usage; the dashboard is account-only)"]
    return m


def antigravity(now: float | None = None) -> dict[str, Any]:
    m = _meter("antigravity", "Antigravity")
    exe = _which("agy") or _which("antigravity")
    m["installed"] = bool(exe)
    if not exe:
        return m
    log = HOME / ".gemini/antigravity-cli/cli.log"
    try:
        tail = log.read_text(errors="replace")[-200_000:]
        m["connected"] = "applyAuthResult" in tail and "not logged in" not in tail.rsplit("applyAuthResult", 1)[-1][:400]
    except OSError:
        pass
    m["source"] = "agy (the CLI shows models only)"
    m["notReported"] = ["plan", "limit windows", "tokens", "cost (Antigravity's CLI exposes no usage)"]
    return m


def gemini(now: float | None = None) -> dict[str, Any]:
    m = _meter("gemini", "Gemini CLI")
    exe = _which("gemini")
    m["installed"] = bool(exe)
    if not exe:
        return m
    from hermes_node.coders.gemini import signed_in
    m["connected"] = signed_in()
    m["source"] = "counted by Vixi from the Gemini CLI runs it started (the CLI keeps no usage history)"
    m["notReported"] = ["plan", "limit windows", "runs started outside Vixi"]
    return m


# ---------------------------------------------------------------- Vixi's own counted tokens (BYOK and anything not reported)

def _ledger() -> Path:
    return Path(os.environ.get("VIXI_USAGE_LEDGER") or HOME / ".vixi/usage-ledger.jsonl")


def record(agent: str, usage: dict[str, Any], project: str | None = None, key_label: str | None = None, ts: float | None = None) -> None:
    """Count a `usage` event (ADAPTER-EVENTS.md) the node saw: Vixi's own tally, used for BYOK and as the fallback."""
    p = _ledger(); p.parent.mkdir(parents=True, exist_ok=True)
    row = {"ts": ts or time.time(), "agent": agent, "project": project, "key": key_label,
           "input": int(usage.get("input_tokens") or 0), "output": int(usage.get("output_tokens") or 0),
           "cacheRead": int(usage.get("cache_read_tokens") or 0), "cacheWrite": int(usage.get("cache_write_tokens") or 0),
           "reasoning": int(usage.get("reasoning_tokens") or 0), "costUsd": usage.get("cost_usd"), "model": usage.get("model")}
    with p.open("a") as fh:
        fh.write(json.dumps(row) + "\n")


def counted(now: float | None = None, ledger: Path | None = None) -> dict[str, Any]:
    """Vixi's own count per agent (key label for BYOK). Cost is the sum of reported costs only."""
    now = now or time.time(); sp = _spans(now)
    p = ledger or _ledger(); res: dict[str, dict[str, Any]] = {}
    if not p.exists():
        return res
    for line in p.read_text(errors="replace").splitlines():
        try:
            r = json.loads(line)
        except ValueError:
            continue
        a = r["agent"] if not r.get("key") else f"byok:{r['key']}"
        m = res.setdefault(a, {"tokens": {k: _zero() for k in sp}, "proj": {}})
        for k, since in sp.items():
            if r["ts"] >= since:
                _add(m["tokens"][k], r["input"], r["output"], r["cacheRead"], r["cacheWrite"], r["reasoning"], r.get("costUsd")); m["tokens"][k]["sessions"] += 1
        if r["ts"] >= sp["month"]:
            m["proj"][r.get("project") or "(none)"] = m["proj"].get(r.get("project") or "(none)", 0) + r["input"] + r["output"] + r["cacheRead"] + r["cacheWrite"]
    return res


def byok(now: float | None = None, ledger: Path | None = None) -> list[dict[str, Any]]:
    out = []
    for a, v in counted(now, ledger).items():
        if not a.startswith("byok:"):
            continue
        m = _meter(a, f"API key ({a[5:]})"); m["installed"] = m["connected"] = True
        m["tokens"] = v["tokens"]; m["byProject"] = [{"project": p, "tokens": n, "costUsd": None} for p, n in sorted(v["proj"].items(), key=lambda x: -x[1])]
        m["source"] = "counted by Vixi from the runs it started with this key"
        m["notReported"] = ["limit windows (the key's provider sets them)"]
        out.append(m)
    return out


def meters(probe: bool = False, now: float | None = None) -> dict[str, Any]:
    """All agents on this computer. The Vixi plan meter comes from control (`GET /v1/usage/meters`) and is merged by the app."""
    items = [claude_code(probe, now), codex(probe, now), opencode(now), cursor(now), antigravity(now), gemini(now)] + byok(now)
    c = counted(now)
    for m in items:
        if not m["tokens"] and m["agent"] in c:   # "not reported" -> Vixi's own count, labelled as such
            m["tokens"] = c[m["agent"]]["tokens"]; m["source"] = "counted by Vixi (the tool reports no usage)"
    return {"meters": items, "asOf": _iso(time.time())}
