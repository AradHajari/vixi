"""Settings -> Coding agents, the computer's side.

Control never reaches this computer: the app/node REPORTS what `coder.detect` found (plus usage meters when the usage module is
present) with PUT /v1/coding/report, and POLLS GET /v1/coding/requests for what the Settings screen queued (a live test, a login),
answering with POST /v1/coding/requests/<id>/done. Only coarse non-secret facts leave the machine; API keys never do.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import time
import urllib.request
from typing import Any, Callable

from hermes_node.tools import coder as coder_mod

HINTS = {"claude-code": "npm i -g @anthropic-ai/claude-code", "codex": "npm i -g @openai/codex", "opencode": "npm i -g opencode-ai",
         "gemini": "npm i -g @google/gemini-cli"}
# Tiny test turn: one short answer, no tools, no files. argv per agent.
CHECK_ARGV = {
    "claude-code": ["{bin}", "-p", "Reply with the single word OK.", "--max-turns", "1", "--output-format", "text"],
    "codex": ["{bin}", "exec", "--skip-git-repo-check", "Reply with the single word OK."],
    "gemini": ["{bin}", "-p", "Reply with the single word OK.", "--output-format", "text"],
}
CHECK_TIMEOUT_S = 40.0


def build_report(detected: dict[str, Any], computer_name: str, meters: dict[str, Any] | None = None) -> dict[str, Any]:
    """`coder.detect` output -> the report body. Keys use `-` (claude_code -> claude-code)."""
    agents: dict[str, Any] = {}
    for key, d in detected.items():
        if not isinstance(d, dict) or "installed" not in d:
            continue
        aid = key.replace("_", "-")
        installed, logged_in = bool(d.get("installed")), bool(d.get("logged_in"))
        method = d.get("auth_method")
        auth = None
        if logged_in:
            auth = "api_key" if method in ("api_key", "apikey") else "subscription"
        connect = [c for c in (d.get("connect") or {}).get("kind", "") and [d["connect"]["kind"]] or [] if c in ("cli_login", "api_key", "none")] or ["cli_login", "api_key"]
        agents[aid] = {
            "installed": installed, "version": d.get("version"), "loggedIn": logged_in, "auth": auth,
            "plan": d.get("subscription") if isinstance(d.get("subscription"), str) else None,
            "connect": connect if aid not in ("claude-code", "codex", "antigravity", "gemini") else ["cli_login", "api_key"],
            "keySet": bool(d.get("key_set") or d.get("has_key")), "installHint": None if installed else HINTS.get(aid),
        }
    body: dict[str, Any] = {"computerName": computer_name[:120], "agents": agents}
    if meters:
        body["meters"] = {k.replace("_", "-"): v for k, v in meters.items() if isinstance(v, dict)}
    return body


async def run_check(agent: str, env: dict[str, str] | None = None) -> dict[str, Any]:
    """One tiny real turn through the tool's own CLI. {ok, ms, message}: the message says what to do next."""
    env = dict(env if env is not None else os.environ)
    name = {"claude-code": "Claude Code", "codex": "Codex", "opencode": "OpenCode", "gemini": "Gemini CLI"}.get(agent, agent)
    exe = shutil.which("claude" if agent == "claude-code" else agent, path=env.get("PATH"))
    argv = CHECK_ARGV.get(agent)
    if not argv:
        return {"ok": False, "ms": None, "message": f"Vixi can’t run a test turn through {name} yet."}
    if not exe:
        return {"ok": False, "ms": None, "message": f"{name} isn’t installed on this computer."}
    argv = [exe if a == "{bin}" else a for a in argv]
    t0 = time.monotonic()
    try:
        p = await asyncio.create_subprocess_exec(*argv, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, env=env, start_new_session=True)
        out, _ = await asyncio.wait_for(p.communicate(), CHECK_TIMEOUT_S)
    except asyncio.TimeoutError:
        try:
            p.kill()
        except ProcessLookupError:
            pass
        return {"ok": False, "ms": None, "message": f"{name} didn’t answer in time. Check your connection and press Test again."}
    except OSError:
        return {"ok": False, "ms": None, "message": f"{name} couldn’t start. Reinstall it, then press Test again."}
    ms = int((time.monotonic() - t0) * 1000)
    text = out.decode("utf-8", "replace")
    if p.returncode == 0 and text.strip():
        return {"ok": True, "ms": ms, "message": None}
    low = text.lower()
    if any(w in low for w in ("log in", "login", "not logged", "unauthor", "401", "api key")):
        return {"ok": False, "ms": None, "message": f"{name} isn’t signed in. Press Connect to sign in, then Test again."}
    if any(w in low for w in ("limit", "quota", "rate")):
        return {"ok": False, "ms": None, "message": f"{name} reports a usage limit. Try again when it resets."}
    return {"ok": False, "ms": None, "message": f"{name} didn’t answer. Open it once in a terminal to see why, then press Test again."}


Http = Callable[[str, str, Any], Any]


def make_http(base: str, token: str) -> Http:
    def call(method: str, path: str, body: Any = None) -> Any:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method, headers={"authorization": f"Bearer {token}", "content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read() or b"{}")
    return call


def _meters() -> dict[str, Any] | None:
    try:
        from hermes_node import usage_meter  # optional module
        usage_meter.warm_async()
        r = usage_meter.meters(probe=False)
        items = r.get("meters", r) if isinstance(r, dict) else r
        return {m["agent"]: m for m in items if isinstance(m, dict) and m.get("agent")} if isinstance(items, list) else None
    except Exception:
        return None


async def detect_all(env: dict[str, str] | None = None) -> dict[str, Any]:
    """Every coding agent this computer can run: Claude Code and Codex from their own probes, then OpenCode, Cursor, Antigravity and
    Gemini CLI (coders/registry.py). The report must carry them all: control offers Vixi only the agents it lists as ready, so a
    report with just the first two left the others "not connected" however they were signed in (prod 2026-12-02)."""
    from hermes_node.coders import registry
    found = await coder_mod.detect(env)
    more = await registry.detect_all(env)
    found.update({k: v for k, v in more.items() if k not in found})
    return found


async def sync_once(http: Http, computer_name: str, env: dict[str, str] | None = None, connect: Callable[[str], Any] | None = None, report: bool = True) -> dict[str, Any]:
    """Report (unless `report` is False), then answer every queued request once. `connect(agent)` starts the tool's own login
    (browser); None = not offered here. `detect` starts a few CLI processes, so the loop reports every few minutes, not every poll."""
    detected = await detect_all(env) if report else {}
    if report:
        await asyncio.to_thread(http, "PUT", "/v1/coding/report", build_report(detected, computer_name, _meters()))
    handled = []
    for r in (await asyncio.to_thread(http, "GET", "/v1/coding/requests", None)).get("requests", []):
        agent = r["agent"]
        if r["kind"] == "check":
            res = await run_check(agent, env)
        elif connect:
            try:
                out = await connect(agent) if asyncio.iscoroutinefunction(connect) else connect(agent)
                res = {"ok": True, "ms": None, "message": out.get("message") if isinstance(out, dict) else None}
            except Exception:
                res = {"ok": False, "ms": None, "message": "Couldn’t start the sign-in. Open the tool once in a terminal, sign in there, then come back."}
        else:
            res = {"ok": False, "ms": None, "message": "Sign in from the Vixi app on your computer."}
        await asyncio.to_thread(http, "POST", f"/v1/coding/requests/{r['id']}/done", res)
        handled.append((agent, r["kind"], res["ok"]))
    return {"agents": sorted(build_report(detected, computer_name)["agents"]) if report else None, "reported": report, "handled": handled}


async def connect_cli(agent: str, env: dict[str, str] | None = None) -> dict[str, Any]:
    """Start the tool's own sign-in for a queued Connect (browser, or a Terminal window for OpenCode and Antigravity).
    Raises when it cannot start; returns what the app shows (message, link, the Terminal command)."""
    from hermes_node.coders import registry
    r = await registry.connect(agent, env)
    if not r.get("started"):
        raise OSError(r.get("error") or f"{agent} cannot sign in from here")
    return r


REPORT_EVERY_S = 300.0   # detect + report: a few CLI processes and a PUT, so not every poll (audit 2026-11-23: it ran every 5 s for every computer)
IDLE_POLL_S = 15.0       # the Settings > Coding agents screen queues a test or a sign-in; most computers never get one
BUSY_POLL_S = 5.0
MAX_BACKOFF_S = 1800.0   # a failing round waits 15 s, 30 s, 60 s ... up to 30 min
DENIED_RETRY_S = 300.0   # after that many 401/403, keep asking every 5 minutes (the loop used to stop, so control's copy stayed stale forever)
GIVE_UP_AFTER = 5        # this many 401/403 answers in a row: control does not accept this computer for these routes; stop asking


def backoff_s(failures: int, base: float = IDLE_POLL_S) -> float:
    """Wait after `failures` failed rounds in a row (1 = the first): base, 2x, 4x ... capped."""
    return min(MAX_BACKOFF_S, base * 2 ** max(0, failures - 1))


async def sync_loop(api_url: str, access_token: Callable[[], Any], computer_name: str, every_s: float = IDLE_POLL_S, stop: asyncio.Event | None = None) -> None:
    """The real node's loop: report once at start and every 5 minutes, poll for queued requests every 15 s (every 5 s for a minute
    after one was answered). Never raises. A failed round backs off exponentially; repeated 401/403 end the loop."""
    import logging
    import urllib.error
    last_report = float("-inf")
    busy_until = 0.0
    failures = 0
    denied = 0
    while not (stop and stop.is_set()):
        wait = every_s
        try:
            now = time.monotonic()
            tok = await access_token()
            r = await sync_once(make_http(api_url, tok), computer_name, connect=connect_cli, report=now - last_report >= REPORT_EVERY_S)
            failures = denied = 0
            if r.get("reported"):
                last_report = now
            if r.get("handled"):
                busy_until = time.monotonic() + 60.0
                last_report = float("-inf")      # a sign-in or test changes what detect finds: report again on the next round
            if time.monotonic() < busy_until:
                wait = min(wait, BUSY_POLL_S)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001 - offline, signed out, old control without /v1/coding
            failures += 1
            if isinstance(e, urllib.error.HTTPError) and e.code in (401, 403):
                denied += 1
                if denied == GIVE_UP_AFTER:
                    logging.warning("coding sync: control refused this computer %d times (HTTP %s); will keep trying slowly", denied, e.code)
            wait = backoff_s(failures, every_s)
            if denied >= GIVE_UP_AFTER:
                wait = max(wait, DENIED_RETRY_S)     # never stop for good: control may start accepting this computer after its next deploy
            last_report = float("-inf")             # whatever the next round does first is a full report
            logging.debug("coding sync: %s (retry in %.0f s)", e, wait)
        try:
            await asyncio.wait_for((stop or asyncio.Event()).wait(), wait)
        except asyncio.TimeoutError:
            pass
