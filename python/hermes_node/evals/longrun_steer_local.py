#!/usr/bin/env python3
"""A long node_run on a REAL local node, steered mid-command, on the LOCAL stack (owner PDF p7, item S6). Mock model, free.

    eval "$(DEV_SLOT=3 scripts/dev env)"; python3 python/hermes_node/evals/longrun_steer_local.py --base "$VIXI_API" [--secs 20]

One throwaway account (deleted at the end) and one real hermes-node on this computer (its own HERMES_NODE_HOME, no
keychain, one temp "shared folder" as its only workspace; never the installed node). The mock model calls
node_run `for i in $(seq 1 N); do echo tick $i | tee -a ticks.txt; sleep 1; done`; a few seconds in, the person's
message arrives the way the app sends "Vixi will read this at its next step" (POST /u/v1/runs/<run>/steer).

Checks: the turn ends run.completed (not cancelled / "Stopped"); the command ran to the end on the node (ticks.txt has N
lines); node_run's result is the finished command (exit_code 0, not moved to the background or stopped); the steer
reached the model after the command (the next model call carries it); the result names the device and the folder.
--no-steer runs the same command without the steer (the control case). Writes a JSON report with --out.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "evals", "swarm"))
import lib  # noqa: E402

NODE = os.path.join(ROOT, "python", "hermes_node")
HN = ["uv", "run", "--quiet", "--project", NODE, "hermes-node"]
NODE_API = os.environ.get("VIXI_NODE_API", "http://localhost:21080")
NODE_EDGE = os.environ.get("VIXI_NODE_EDGE", "http://localhost:21081")


def mock_log(mock: str, q: str) -> list[dict]:
    try:
        d = json.loads(urllib.request.urlopen(f"{mock}/__mock/log?q={urllib.parse.quote(q)}", timeout=10).read())
    except Exception:  # noqa: BLE001
        return []
    return d if isinstance(d, list) else d.get("log") or d.get("calls") or []


def pair_node(env: lib.Env, name: str) -> tuple[str, str, dict, subprocess.Popen]:
    home = tempfile.mkdtemp(prefix=f"s6-{name}-")
    shared = tempfile.mkdtemp(prefix="s6-shared-")
    envv = {**os.environ, "HERMES_NODE_HOME": home, "HERMES_NODE_KEYCHAIN": "0"}
    # the node only talks plain http to localhost: the slot's direct ports (scripts/dev env: --node-api / --node-edge)
    login = subprocess.Popen(HN + ["login", "--api", NODE_API, "--edge", NODE_EDGE, "--name", name], env=envv, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True)
    code = None
    for line in login.stdout:  # type: ignore[union-attr]
        print("login>", line.rstrip(), flush=True)
        m = re.search(r"\b([A-Z0-9]{4}-[A-Z0-9]{4}|[A-Z0-9]{6,8})\b", line)
        if m and not code:
            code = m.group(1)
            st, b = env.api_("/v1/nodes/pair/approve", {"code": code})
            env.r.check("node paired", st < 300, status=st)
        if "paired" in line.lower() or "done" in line.lower():
            break
    login.wait(60)
    subprocess.run(HN + ["workspaces", "add", shared], env=envv, check=False, capture_output=True, timeout=60)
    run = subprocess.Popen(HN + ["run"], env=envv, stdout=open(os.path.join(home, "run.log"), "w"), stderr=subprocess.STDOUT)
    return home, shared, envv, run


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--base", default=os.environ.get("VIXI_API"))
    p.add_argument("--edge", default=os.environ.get("VIXI_EDGE"))
    p.add_argument("--mock", default=os.environ.get("VIXI_MOCK"))
    p.add_argument("--secs", type=int, default=20)
    p.add_argument("--steer-at", type=float, default=5.0)
    p.add_argument("--no-steer", action="store_true")
    p.add_argument("--quiet", action="store_true", help="the command prints nothing until the end (sleep N; then the ticks)")
    p.add_argument("--out")
    p.add_argument("--keep", action="store_true")
    a = p.parse_args()
    argv = ["--base", a.base, "--dev-key", "local", "--timeout", "600"] + (["--edge", a.edge] if a.edge else [])
    env = lib.Env(lib.parse_args(argv), "s6-longrun")
    mock = a.mock or env.api.replace("://api.", "://mock.")
    report: dict = {"secs": a.secs, "steer": not a.no_steer}
    node = None
    try:
        env.signup()
        env.wait_instance()
        name = f"s6-node-{int(time.time()) % 100000}-{os.getpid() % 1000}"
        home, shared, envv, node = pair_node(env, name)
        report.update(node=name, shared=shared)
        time.sleep(10)   # the node registers with the instance
        sid = env.new_chat("S6 long node_run")
        env.approval_mode(sid, "auto")
        cmd = (f"sleep {a.secs}; for i in $(seq 1 {a.secs}); do echo tick $i >> ticks.txt; done; echo finished" if a.quiet
               else f"for i in $(seq 1 {a.secs}); do echo tick $i | tee -a ticks.txt; sleep 1; done")
        tag = f"STEER-{int(time.time())}"
        msg = ("Using node_run on " + name + ", run exactly this in the shared folder and wait for it to finish: " + cmd +
               "\n[[mock:tool node_run " + json.dumps({"node": name, "command": cmd, "timeout_s": a.secs + 60}) + "]]")
        steer_res: dict = {}

        def on_event(t: lib.Turn, ev: str, d: dict) -> None:
            if a.no_steer or steer_res or ev != "tool.started":
                return
            rid = d.get("run_id") or next((x.get("run_id") for _, x in t.events if x.get("run_id")), None)

            def later() -> None:
                time.sleep(a.steer_at)
                t0 = time.time()
                st, b = env.u(f"/v1/runs/{rid}/steer", {"text": f"{tag}: after it finishes, also say STEER-OK."})
                steer_res.update(status=st, body=b, at=t0, run_id=rid)
                print("steer>", st, b, flush=True)
            steer_res["pending"] = True
            threading.Thread(target=later, daemon=True).start()

        t0 = time.time()
        t = env.turn(sid, msg, on_event=on_event, timeout=a.secs + 240)
        report["turn_s"] = round(time.time() - t0, 1)
        report["ended"] = t.ended
        report["events"] = [e for e, _ in t.events][-40:]
        done = [d for e, d in t.events if e == "tool.completed"]
        report["tool_completed"] = [json.dumps(d)[:1500] for d in done]
        ticks_path = os.path.join(shared, "ticks.txt")
        time.sleep(2)
        ticks = open(ticks_path).read().split("\n") if os.path.exists(ticks_path) else []
        ticks = [x for x in ticks if x.strip()]
        report["ticks"] = len(ticks)
        report["steer_res"] = {k: v for k, v in steer_res.items() if k != "pending"}
        env.r.check("turn ended run.completed (not Stopped)", t.ended == "run.completed", ended=t.ended)
        env.r.check(f"command ran to the end on the node ({a.secs} ticks)", len(ticks) == a.secs, ticks=len(ticks))
        # the full tool row from the transcript (the stream's preview is cut)
        res_txt = " ".join(report["tool_completed"]) + " " + " ".join(
            json.dumps(m) for m in env.messages(sid) if m.get("role") == "tool")
        env.r.check("node_run returned the finished command (not moved/stopped)",
                    "moved_to_background" not in res_txt and '\\"exit_code\\": 0' in res_txt and done, sample=res_txt[:400])
        env.r.check("result says where it ran (`ran`: device + folder; the temp-folder wording is unit tested)",
                    '\\"ran\\": \\"on ' + name in res_txt, sample=res_txt[-400:])
        env.r.check("result names the folder it ran in", os.path.realpath(shared) in res_txt or shared in res_txt)
        if not a.no_steer:
            env.r.check("steer accepted (200)", steer_res.get("status") == 200, res=report["steer_res"])
            calls = mock_log(mock, tag)
            report["model_calls_with_steer"] = len(calls)
            env.r.check("the steer reached the model (a later model call carries it)", len(calls) >= 1, n=len(calls))
            env.r.check("steer reached the model only after the command finished",
                        not calls or min(c.get("at", 0) for c in calls) / 1000 >= t0 + a.secs - 1,
                        first_at=calls and min(c.get("at", 0) for c in calls) / 1000 - t0)
        report["final_text"] = t.text[-600:]
    except Exception as e:  # noqa: BLE001
        env.r.check("no_crash", False, error=f"{type(e).__name__}: {e}")
    finally:
        if node:
            node.terminate()
            try:
                subprocess.run(HN + ["logout"], env=envv, capture_output=True, timeout=60)
            except Exception:  # noqa: BLE001
                pass
            if not a.keep:
                shutil.rmtree(home, ignore_errors=True)
                shutil.rmtree(shared, ignore_errors=True)
        try:
            env.admin_delete()
        except Exception:  # noqa: BLE001
            pass
    report["checks"] = env.r.items
    report["result"] = "PASS" if env.r.passed else "FAIL"
    print(json.dumps({k: report[k] for k in ("result", "ended", "ticks", "turn_s") if k in report}), flush=True)
    if a.out:
        with open(a.out, "w") as f:
            json.dump(report, f, indent=1, default=str)
    return 0 if env.r.passed else 1


if __name__ == "__main__":
    import urllib.parse  # noqa: F401
    sys.exit(main())
