#!/usr/bin/env python3
"""S7: prove the plan's daily allowance is enforced end to end on a LOCAL stack (docs/BILLING.md "Today's allowance").

  DEV_SLOT=<n> scripts/dev up
  set -a; . .dev/env.<n>; set +a   # local-only values; nothing is printed
  DEV_API=http://api.s<n>.localhost:<front> DEV_EDGE=http://edge.s<n>.localhost:<front> \\
    python3 services/control/scripts/plan-allowance-e2e.py

A fresh Free account (…@example.com) signs up, its instance starts and a chat turn works. The account's real LiteLLM key
must carry the Free allowance (max_budget, budget_duration 1d, reset at 00:00 UTC). Its spend is then set just past the
allowance (what a day of use leaves behind) and the next turn must be stopped with `plan_limit` and the plain-words
message, while /v1/usage/plan says reached, 0 left. Resetting the spend (what a plan change or 00:00 UTC does) lets
the next turn through again. Refuses anything but localhost. Stdlib only; exit 1 on failure.

Repair pass (2026-11-19): real calls must add to the key's spend; the stop must be a `run.failed` (or 429) whose code is
`plan_limit` (any other failure fails the check); and the day's spend must survive the plan being applied to a key
whose plan_state.key_plan was never recorded (a new account's first apply used to set spend back to 0: a second
allowance). That step needs DEV_PSQL (e.g. "scripts/dev psql" with DEV_SLOT) and a short BILLING_RECONCILE_INTERVAL_MS
on the local control (.dev/control-extra.env.<n>); without DEV_PSQL it is skipped.
"""
from __future__ import annotations

import json
import os
import http.client
import secrets
import shlex
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "infra" / "dev"))
os.environ.setdefault("DEV_USER_EMAIL", "unused@example.com")
os.environ.setdefault("DEV_USER_PASSWORD", "unused")
import devstack as ds  # noqa: E402  (req, device, sse_turn)

API, EDGE = ds.API, ds.EDGE
MODELS = os.environ.get("DEV_MODELS", f"http://localhost:{os.environ.get('DEV_MODELS_PORT', '4000')}").rstrip("/")
MASTER = os.environ["LITELLM_MASTER_KEY"]
for u in (API, EDGE, MODELS):
    if urllib.parse.urlparse(u).hostname not in ("localhost", "127.0.0.1") and not urllib.parse.urlparse(u).hostname.endswith(".localhost"):
        raise SystemExit(f"refusing a non-local target: {u}")

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  ' + detail) if detail else ''}", flush=True)


def litellm(path: str, body=None):
    import urllib.request
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(f"{MODELS}{path}", data=data, method="POST" if data else "GET",
                               headers={"authorization": f"Bearer {MASTER}", "content-type": "application/json"})
    with urllib.request.urlopen(r, timeout=30) as resp:
        return json.loads(resp.read().decode() or "null")


def user_key(uid: str) -> dict:
    keys: list = []
    for _ in range(90):  # the key is generated while the instance is provisioned, a moment after sign-up
        keys = litellm(f"/key/list?user_id={uid}&return_full_object=true").get("keys") or []
        if keys:
            break
        time.sleep(1)
    assert keys, "no LiteLLM key for the user"
    k = keys[0] if isinstance(keys[0], dict) else litellm(f"/key/info?key={keys[0]}")["info"] | {"token": keys[0]}
    return k


def turn(token: str, sid: str, message: str, timeout: float = 120) -> tuple[int, str, list[str], dict]:
    """devstack.sse_turn, plus the terminal event's payload (run.failed's ``code`` / ``error``)."""
    u = urllib.parse.urlparse(EDGE)
    c = http.client.HTTPConnection(u.hostname, u.port or 80, timeout=timeout)
    c.request("POST", f"/u/api/sessions/{sid}/chat/stream", body=json.dumps({"message": message}),
              headers={"authorization": f"Bearer {token}", "accept": "text/event-stream", "content-type": "application/json"})
    resp = c.getresponse()
    if resp.status >= 300:
        body = resp.read().decode()[:800]
        try:
            j = json.loads(body)
        except ValueError:
            j = {}
        return resp.status, body, [], j if isinstance(j, dict) else {}
    text, events, ev, data, last, end = [], [], None, [], {}, time.time() + timeout
    while time.time() < end:
        line = resp.readline()
        if not line:
            break
        line = line.decode().rstrip("\r\n")
        if line.startswith("event:"):
            ev = line[6:].strip()
        elif line.startswith("data:"):
            data.append(line[5:].strip())
        elif line == "" and data:
            events.append(ev or "message")
            try:
                d = json.loads("\n".join(data))
            except ValueError:
                d = {}
            if isinstance(d, dict):
                for k in ("delta", "text", "content"):
                    if isinstance(d.get(k), str):
                        text.append(d[k])
                        break
            if ev in ("done", "error", "run.completed", "run.failed", "end"):
                last = d if isinstance(d, dict) else {}
                break
            ev, data = None, []
    c.close()
    return 200, "".join(text), events, last


PSQL = os.environ.get("DEV_PSQL")


def psql(q: str) -> str:
    assert PSQL
    return subprocess.run([*shlex.split(PSQL), "-At", "-c", q], capture_output=True, text=True, timeout=60, check=True).stdout.strip()


def key_spend(token_: str) -> float:
    return float(litellm(f"/key/info?key={token_}")["info"].get("spend") or 0)


def main() -> None:
    t0 = time.time()
    email = f"s7-allowance-{secrets.token_hex(3)}@example.com"
    password = secrets.token_urlsafe(18)
    st, a = ds.req(f"{API}/v1/auth/signup", {"email": email, "password": password, "name": "S7 Allowance", "device": ds.device("s7"), "ageConfirmed": True})
    if st >= 300:
        raise SystemExit(f"signup failed: {st} {a}")
    token, uid = a["accessToken"], a["user"]["id"]
    print(f"signed up a fresh Free account {email} ({time.time() - t0:.1f}s)")

    _, u = ds.req(f"{API}/v1/usage/plan", token=token)
    check("a new Free account starts with the full allowance", u["plan"] == "free" and u["limitUsd"] == 0.5 and not u["reached"],
          f"plan={u['plan']} limitUsd={u['limitUsd']} usedUsd={u['usedUsd']} display={u.get('display')}")

    k = user_key(uid)
    reset_at = str(k.get("budget_reset_at") or "")
    check("the real LiteLLM key carries the allowance as a 1-day budget", k.get("max_budget") == 0.5 and k.get("budget_duration") == "1d",
          f"max_budget={k.get('max_budget')} budget_duration={k.get('budget_duration')} budget_reset_at={reset_at}")
    check("the budget resets at 00:00 UTC", "T00:00:00" in reset_at or " 00:00:00" in reset_at, reset_at)

    t1 = time.time()
    status = None
    while time.time() - t1 < 240:
        _, s = ds.req(f"{API}/v1/instance", token=token)
        status = (s or {}).get("status") if isinstance(s, dict) else s
        if status == "running":
            break
        if status in ("asleep", "stopped", None, "error"):
            ds.req(f"{API}/v1/instance/wake", {}, token=token)
        time.sleep(1)
    if status != "running":
        raise SystemExit(f"instance not running after 240s (last {status})")
    print(f"instance running ({time.time() - t1:.1f}s)")
    sid = None
    for _ in range(120):
        _, s = ds.req(f"{EDGE}/u/api/sessions", {"title": "S7 allowance"}, token=token)
        sid = ((s.get("session") or s).get("id")) if isinstance(s, dict) else None
        if sid:
            break
        time.sleep(1)
    assert sid, "no chat"

    word = f"under-{secrets.token_hex(2)}"
    before = key_spend(k["token"])
    st, text, ev, _ = turn(token, sid, f"hello {word}")
    check("under the allowance a turn is answered", st == 200 and "run.failed" not in ev and "error" not in ev, f"status={st} events={ev[-3:]} reply={text.strip()[:60]!r}")
    grown = before
    for _ in range(30):  # LiteLLM books the call's cost a moment after it answers
        grown = key_spend(k["token"])
        if grown > before:
            break
        time.sleep(1)
    check("real calls add to the key's spend (that is what the allowance measures)", grown > before, f"spend {before:.6f} -> {grown:.6f} USD")

    # A day of use: the key's spend just past the allowance (LiteLLM books every call's cost onto it).
    litellm("/key/update", {"key": k["token"], "spend": 0.5004})

    if PSQL:
        # The account's plan is applied to a key whose key_plan was never recorded (what a new account's key looked like
        # when it was generated before its plan_state row): the reconcile job applies the plan. The spend must survive.
        uid_q = uid.replace("'", "")
        psql(f"update plan_state set key_plan = null where user_id = '{uid_q}'")
        applied = ""
        for _ in range(90):
            applied = psql(f"select coalesce(key_plan, '') from plan_state where user_id = '{uid_q}'")
            if applied:
                break
            time.sleep(1)
        after = key_spend(k["token"])
        check("applying the plan to a key with no recorded key_plan keeps today's spend (no second allowance)",
              applied == "free" and after >= 0.5, f"key_plan={applied!r} spend after apply={after:.4f} USD")
    else:
        print("skip  spend-survives-apply (set DEV_PSQL)")
    _, u = ds.req(f"{API}/v1/usage/plan", token=token)
    d = u.get("display") or {}
    check("/v1/usage/plan: reached, nothing left, the stop message names the reset and the upgrade",
          u["reached"] and u["fraction"] == 1 and d.get("left") == 0 and "stopped this chat" in (u["message"] or "") and "Upgrade to Plus" in (u["message"] or ""),
          f"usedUsd={u['usedUsd']} display={d} message={u['message']!r}")

    # Over the allowance the next turn is stopped: by the instance guard (429 plan_limit, once its cached answer refreshes)
    # or, before that, by LiteLLM's hard wall (run.failed code plan_limit). Only plan_limit counts: any other failure is a
    # FAIL, not a stop.
    stopped, detail, other = False, "", []
    for i in range(12):
        st, text, ev, last = turn(token, sid, f"over the limit {i}")
        if st == 429 and (last.get("code") == "plan_limit" or "plan_limit" in text):
            stopped, detail = True, f"sidecar guard 429 plan_limit: {(last.get('message') or text)[:220]!r}"
            break
        if ev and ev[-1] == "run.failed" and last.get("code") == "plan_limit":
            stopped, detail = True, f"run.failed code=plan_limit error={str(last.get('error') or '')[:260]!r}"
            break
        other.append(f"status={st} events={ev[-2:]} code={last.get('code')}")
        time.sleep(5)
    check("over the allowance the next turn is stopped with code plan_limit", stopped, detail or f"never plan_limit: {other[-3:]}")
    msg = detail.lower()
    check("the stop says when it resets in relative time and offers the upgrade (same words as Settings/control)",
          stopped and "resets in" in msg and "upgrade" in msg and "00:00 utc" not in msg, detail[-160:])

    # A plan change or 00:00 UTC opens a fresh window (spend 0): work resumes.
    litellm("/key/update", {"key": k["token"], "spend": 0})
    ok = False
    for i in range(16):
        st, text, ev, _ = turn(token, sid, f"fresh window {i}")
        if st == 200 and "run.failed" not in ev and "error" not in ev:
            ok = True
            break
        time.sleep(5)
    check("after the window resets the chat works again", ok, f"status={st} events={ev[-3:]}")

    failed = [n for n, good, _ in results if not good]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed in {time.time() - t0:.1f}s; test account {email} (uid {uid})")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
