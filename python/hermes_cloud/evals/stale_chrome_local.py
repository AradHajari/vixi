#!/usr/bin/env python3
"""A stale paired Chrome ("Chrome on Mac" that never comes online) still gets the user a Reconnect button, and offline
Chrome is stated as the extension link, never "no internet" (owner PDF p1-3, items S9/S10). Local stack, mock model.

    eval "$(DEV_SLOT=3 scripts/dev env)"; python3 python/hermes_cloud/evals/stale_chrome_local.py --base "$VIXI_API" \
        --dev-key local --slot 3 [--keep] [--out report.json]

A throwaway account gets a browser device row (platform browser, os chrome, last seen days ago) straight in the LOCAL
control DB (scripts/dev psql; refuses anything but a localhost API): control then lists Chrome as connected while no
extension is online, which is what the owner's account had. Checks: connectors(action="connect", id="chrome") returns a
Reconnect card (before: "Already connected; use it now." and no button); user_browser_tabs fails with a card attached;
the new chat's system prompt (seen by the mock model) says offline is the extension link, never an internet problem.
--keep leaves the account for a screenshot (EMAIL printed).
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "evals", "swarm"))
import lib  # noqa: E402


def psql(slot: str, sql: str) -> str:
    return subprocess.run([os.path.join(ROOT, "scripts", "dev"), "psql", "-At", "-c", sql], env={**os.environ, "DEV_SLOT": slot},
                          capture_output=True, text=True, timeout=60, cwd=ROOT).stdout.strip()


def instance_prompt_section(user_id: str) -> str:
    r = subprocess.run(["docker", "--context", "orbstack", "ps", "--filter", f"label=hermes.user={user_id}", "--format", "{{.Names}}"],
                       capture_output=True, text=True, timeout=30)
    name = (r.stdout.split() or [""])[0]
    code = "from hermes_cloud.hermes_plugin import prompt; print(prompt.section()())"
    for py in ("/opt/hermes-cloud/venv/bin/python", "/opt/hermes/.venv/bin/python", "python3"):
        r = subprocess.run(["docker", "--context", "orbstack", "exec", name, "sh", "-c", f"{py} -c '{code}'"],
                           capture_output=True, text=True, timeout=60)
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout
    return f"(could not render in {name!r}: {r.stderr[-300:]})"


def previews(t: lib.Turn) -> str:
    return " ".join(str(d.get("preview") or "") for e, d in t.events if e == "tool.completed")


def main() -> int:
    def extra(p: argparse.ArgumentParser) -> None:
        p.add_argument("--slot", default=os.environ.get("DEV_SLOT", "3"))
        p.add_argument("--mock", default=os.environ.get("VIXI_MOCK", "http://127.0.0.1:21401"))
        p.add_argument("--out")
        p.add_argument("--wait", type=float, default=400, help="seconds to wait for the instance (a loaded laptop boots slowly)")
    a = lib.parse_args(extra=extra, description=__doc__)
    if (urllib.parse.urlparse(a.base).hostname or "").split(".")[-1] != "localhost":
        raise SystemExit("local stack only")
    env = lib.Env(a, "stale-chrome")
    rep: dict = {}
    try:
        email = env.signup()
        env.wait_instance(a.wait)
        esc = email.replace("'", "''")
        psql(a.slot, "insert into devices (user_id, name, platform, public_key, os, last_seen_at) select id, 'Chrome on Mac', "
                     f"'browser', 'stale-test-key', 'chrome', now() - interval '3 days' from users where email = '{esc}'")
        sid = env.new_chat("Ways to connect Chrome")
        t = env.turn(sid, 'give me suggestion to connect my chrome\n[[mock:tool connectors {"action": "connect", "id": "chrome"}]]')
        res = " ".join(json.dumps(d) for e, d in t.events if e == "tool.completed")
        rep["connect_result"] = res[:1500]
        env.r.check("connect chrome with a stale paired Chrome gives a Reconnect card (not 'Already connected')",
                    '"need": "reconnect"' in previews(t) and "Already connected" not in previews(t), sample=res[:600])
        t2 = env.turn(sid, '[[mock:tool user_browser_tabs {}]]')
        res2 = " ".join(json.dumps(d) for e, d in t2.events if e == "tool.completed")
        rep["tabs_result"] = res2[:1500]
        tool_rows = [str(m.get("content")) for m in env.messages(sid) if m.get("role") == "tool"]
        env.r.check("user_browser_tabs with only a stale Chrome carries a Reconnect card (not a Connect card that reads connected)",
                    any('"need": "reconnect"' in r and "no_browser" in r for r in tool_rows), rows=[r[:300] for r in tool_rows])
        # The system prompt section the agent gets, rendered inside the instance from the live connection and node
        # lists (the mock model does not log system prompts): offline Chrome must read as the extension link.
        uid = psql(a.slot, f"select id from users where email = '{esc}'")
        rep["prompt_section"] = section = instance_prompt_section(uid)
        env.r.check("the chat's prompt says offline Chrome is the extension link, not the internet",
                    "never an internet problem" in section and 'id="chrome"' in section, section=section[:800])
        rep["email"], rep["sid"] = email, sid
        print("EMAIL", email, "CHAT", sid, flush=True)
    except Exception as e:  # noqa: BLE001
        env.r.check("no_crash", False, error=f"{type(e).__name__}: {e}")
    finally:
        if env.email and not a.keep:
            env.admin_delete()
        env.close()
    rep["checks"], rep["result"] = env.r.items, "PASS" if env.r.passed else "FAIL"
    if a.out:
        json.dump(rep, open(a.out, "w"), indent=1, default=str)
    print(json.dumps({"result": rep["result"]}))
    return 0 if env.r.passed else 1


if __name__ == "__main__":
    sys.exit(main())
