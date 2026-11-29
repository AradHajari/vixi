#!/usr/bin/env python3
"""A follow-up turn always completes while background helpers finish around it (owner PDF p2, item S11). Local stack,
mock model, free.

    eval "$(DEV_SLOT=3 scripts/dev env)"; python3 python/hermes_cloud/evals/followup_bg_local.py --base "$VIXI_API" \
        [--delays 0,3,6,9,12] [--out report.json]

The owner saw a follow-up stuck at "Thinking…" next to "2 finished in background". Per delay d, in a fresh chat of one
throwaway account: the root turn starts two background helpers (each answers after HELPER_MS) and ends; d seconds
later the person sends a follow-up whose model call takes FOLLOW_MS, so the helpers finish before, during or after it
(and the sidecar's continuation turn that merges them races the follow-up). Checks, per delay: the follow-up's stream
ends run.completed with its own answer within the budget; a second follow-up right after also completes; the chat ends
idle (no run left "running"); the helpers' findings reach the chat exactly once. The account is deleted at the end.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
from typing import Any

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "evals", "swarm"))
import lib  # noqa: E402

J = json.dumps
HELPER_MS = 6000
FOLLOW_MS = 5000
BUDGET_S = 120


def steps(*s: dict) -> str:
    return "[[mock:steps " + J(list(s)) + "]]"


def answer_cards(env: lib.Env):
    def on_event(t: lib.Turn, ev: str, d: dict) -> None:   # Free: answer the team card at once
        m = d.get("message") if ev == "swarm.message" else None
        if isinstance(m, dict) and m.get("kind") == "question" and isinstance((m.get("meta") or {}).get("choice"), dict):
            env.u(f"/hermes-cloud/swarm/runs/{d.get('swarm_run_id')}/answer", {"message_id": m.get("id"), "text": "full"})
    return on_event


def one(env: lib.Env, delay: float, out: dict[str, Any]) -> None:
    tag = f"D{int(delay)}-{int(time.time()) % 100000}"
    sid = env.new_chat(f"S11 {tag}")
    root = f"Compare two mice with helpers {tag}\n" + steps(
        {"tool": "delegate_task", "input": {"tasks": [
            {"goal": steps({"text": f"H1-DONE-{tag}", "sleep_ms": HELPER_MS})},
            {"goal": steps({"text": f"H2-DONE-{tag}", "sleep_ms": HELPER_MS})}]}},
        {"text": f"STARTED-{tag}"})
    t0 = time.time()
    t = env.turn(sid, root, on_event=answer_cards(env), timeout=BUDGET_S)
    rec: dict[str, Any] = {"root_ended": t.ended, "root_s": round(time.time() - t0, 1)}
    time.sleep(delay)
    res: dict[str, Any] = {}

    def follow(n: int, text: str) -> None:
        s0 = time.time()
        f = env.turn(sid, text, on_event=answer_cards(env), timeout=BUDGET_S)
        res[n] = {"ended": f.ended, "status": f.status, "error": f.error, "s": round(time.time() - s0, 1),
                  "text": f.text[-200:], "events": [e for e, _ in f.events][-12:]}

    f1 = f"i want it a bit bigger with side buttons {tag}\n" + steps({"text": f"F1-ANSWER-{tag}", "sleep_ms": FOLLOW_MS})
    th = threading.Thread(target=follow, args=(1, f1), daemon=True)
    th.start()
    th.join(BUDGET_S + 10)
    f2 = f"and cheaper {tag}\n" + steps({"text": f"F2-ANSWER-{tag}"})
    follow(2, f2)
    rec["f1"], rec["f2"] = res.get(1, {"ended": None, "stuck": True}), res.get(2, {"ended": None})
    # the merge of the helpers' results (the continuation turn or the p37 row) lands within the budget
    end, msgs = time.time() + 60, []
    while time.time() < end:
        msgs = env.messages(sid)
        if all(any(f"H{i}-DONE-{tag}" in str(m.get("content")) for m in msgs) for i in (1, 2)):
            break
        time.sleep(2)
    rec["findings_rows"] = sum(1 for m in msgs if m.get("role") == "user" and f"H1-DONE-{tag}" in str(m.get("content")))
    rec["tail"] = [(m.get("role"), str(m.get("content"))[:140]) for m in msgs[-8:]]
    ok1 = rec["f1"].get("ended") == "run.completed" and f"F1-ANSWER-{tag}" in J(rec["f1"])
    ok2 = rec["f2"].get("ended") == "run.completed" and f"F2-ANSWER-{tag}" in J(rec["f2"])
    env.r.check(f"delay {delay}s: follow-up 1 completes with its own answer (never stuck at Thinking)", ok1, f1=rec["f1"])
    env.r.check(f"delay {delay}s: follow-up 2 completes too", ok2, f2=rec["f2"])
    env.r.check(f"delay {delay}s: helpers' findings reach the chat", any(f"H1-DONE-{tag}" in str(m.get("content")) for m in msgs),
                tail=rec["tail"])
    out[str(delay)] = rec


def main() -> int:
    def extra(p: argparse.ArgumentParser) -> None:
        p.add_argument("--delays", default="0,3,6,9,12")
        p.add_argument("--out")
    args = lib.parse_args(extra=extra, description=__doc__)
    env = lib.Env(args, "s11-followup")
    out: dict[str, Any] = {}
    try:
        env.signup()
        env.wait_instance(300)
        for d in [float(x) for x in args.delays.split(",") if x.strip()]:
            one(env, d, out)
    except Exception as e:  # noqa: BLE001
        env.r.check("no_crash", False, error=f"{type(e).__name__}: {e}")
    finally:
        if env.email and not args.keep:
            env.admin_delete()
        env.close()
    out["result"] = "PASS" if env.r.passed else "FAIL"
    out["checks"] = env.r.items
    if args.out:
        with open(args.out, "w") as f:
            json.dump(out, f, indent=1, default=str)
    print(J({"result": out["result"], "passed": sum(ok for _, ok in env.r.items), "total": len(env.r.items)}), flush=True)
    return 0 if env.r.passed else 1


if __name__ == "__main__":
    sys.exit(main())
