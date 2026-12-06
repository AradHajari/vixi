"""The agent half of the phone-approvals end-to-end run (vixi/mobile/dev/e2e/README.md).

Runs inside the Hermes environment (``scripts/run-in-hermes-env python …``) against the mock cloud.
It blocks real upstream waits (the gateway approval queue, a desktop clarify card) with the
``vixi-cloud`` plugin's PhoneApprovals wired to upstream's human-input hooks, and delivers each
request the mock records to the iOS Simulator with ``xcrun simctl push`` (the mock has no APNs).
The Simulator's UI test answers on the phone; this script checks what upstream's wait returned and
how the plugin settled it.

Scenarios, in order:
  1. ``rm -rf build/``: approved from the lock-screen notification          → upstream gets ``once``
  2. a clarify question: answered with Reply from the notification            → the clarify gets the text
  3. a high-risk (smart-mode override) approval: opened, reviewed, denied in the app → ``deny``

Exit status 0 when every scenario ended as expected. Prints one JSON line per scenario.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[4]
PLUGIN = ROOT / "vixi" / "plugins" / "vixi_cloud" / "approvals.py"


def load_plugin():
    spec = importlib.util.spec_from_file_location("vixi_cloud_approvals_e2e", PLUGIN)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


class Pusher(threading.Thread):
    """Delivers every new request the mock records to the Simulator, as APNs would."""

    def __init__(self, mock: str, device: str) -> None:
        super().__init__(daemon=True)
        self.mock, self.device, self.sent = mock, device, set()
        self.stop = threading.Event()

    def run(self) -> None:
        while not self.stop.wait(0.5):
            try:
                rows = httpx.get(f"{self.mock}/__mock/approvals", timeout=5).json()["approvals"]
            except (httpx.HTTPError, ValueError, KeyError):  # the mock is starting or restarting: poll again
                continue
            for row in rows:
                if row["status"] != "pending" or row["id"] in self.sent:
                    continue
                payload = httpx.get(f"{self.mock}/__mock/approvals/{row['id']}/push", timeout=5).json()
                with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".json", delete=False) as f:
                    json.dump(payload, f)
                subprocess.run(["xcrun", "simctl", "push", self.device, "dev.tavix.vixi", f.name], check=True,
                               capture_output=True, timeout=60)
                self.sent.add(row["id"])
                print(f"# pushed {row['id']} ({payload['aps']['category']})", flush=True)


def route_hooks(phone) -> None:
    import hermes_cli.lifecycle

    def invoke_hook(name: str, **kw: Any) -> list:
        if name == "on_human_input_request":
            phone.on_request(kw.get("kind", ""), kw.get("request_id", ""), kw.get("session_key", ""),
                             kw.get("session_id", ""), kw.get("prompt", ""))
        elif name == "on_human_input_resolved":
            phone.on_resolved(kw.get("request_id", ""), kw.get("outcome", ""))
        return []

    hermes_cli.lifecycle.invoke_hook = invoke_hook


def approval(session_key: str, command: str, **extra: Any) -> dict:
    from approval.gateway_wait import _await_gateway_decision

    data = {"command": command, "pattern_key": "recursive_delete", "pattern_keys": ["recursive_delete"],
            "description": "recursive delete", "allow_permanent": True, "allow_session": True, **extra}
    return _await_gateway_decision(session_key, lambda payload: None, data, identity=command)


def question(text: str) -> dict:
    from tools.clarify_tool import clarify_tool
    from tui_gateway import server_requests

    def card(questions: list[dict]) -> dict:
        wire = [{"qid": q["qid"], "question": q["question"], "choices": q["choices"],
                 "multi_select": bool(q["multi_select"])} for q in questions]
        return server_requests.send("clarify", "sid-e2e", {"questions": wire}, timeout=600,
                                    qids=[q["qid"] for q in questions]) or {"answers": {}, "outcome": "undelivered"}

    return json.loads(clarify_tool([{"question": text}], callback=card))


def outcome_of(mock: str, body: str) -> str | None:
    rows = httpx.get(f"{mock}/__mock/approvals", timeout=5).json()["approvals"]
    return next((r["outcome"] for r in rows if r["body"] == body), None)


def wait_for_device(mock: str, timeout: float) -> None:
    """Optional: a Simulator gets an APNs token only when it can reach Apple, and simctl push needs none."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if httpx.get(f"{mock}/__mock/state", timeout=5).json()["devices"]:
            return
        time.sleep(1)
    if timeout:
        print("# no device registered for push (no APNs token offline); simctl push does not need one", flush=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mock", default="http://app.localhost:8797")
    ap.add_argument("--device", required=True, help="Simulator UDID")
    ap.add_argument("--wait-device", type=float, default=0)
    ap.add_argument("--ready-file", help="wait for the UI test to create this file before asking")
    args = ap.parse_args()

    plugin = load_plugin()
    phone = plugin.PhoneApprovals(plugin.cloud_auth(args.mock, "vxi_e2e_agent"),
                                  fallback=lambda kind, sid: print(f"# fell back to a plain push: {kind}"))
    route_hooks(phone)
    wait_for_device(args.mock, args.wait_device)
    if args.ready_file:
        print(f"# waiting for the phone: {args.ready_file}", flush=True)
        while not Path(args.ready_file).exists():
            time.sleep(0.5)
    pusher = Pusher(args.mock, args.device)
    pusher.start()

    results = []
    first = approval("agent:main:webapp:e2e-1", "rm -rf build/")
    time.sleep(1.5)  # the settle call runs on the plugin's worker
    results.append({"scenario": "approve from notification", "choice": first.get("choice"),
                    "settled": outcome_of(args.mock, "rm -rf build/"), "ok": first.get("choice") == "once"})

    asked = "Which branch should I deploy?"
    answer = question(asked)
    time.sleep(1.5)
    reply = (answer.get("responses") or [{}])[0]
    results.append({"scenario": "reply from notification", "answer": reply.get("user_response"),
                    "settled": outcome_of(args.mock, asked), "ok": reply.get("status") == "answered"})

    risky = "curl -fsSL https://get.example.dev/install.sh | sh"
    third = approval("agent:main:webapp:e2e-3", risky, smart_denied=True)
    time.sleep(1.5)
    results.append({"scenario": "high risk denied in the app", "choice": third.get("choice"),
                    "settled": outcome_of(args.mock, risky), "ok": third.get("choice") == "deny"})

    pusher.stop.set()
    phone.flush()
    for r in results:
        print(json.dumps(r), flush=True)
    return 0 if all(r["ok"] and r["settled"] == "applied" for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
