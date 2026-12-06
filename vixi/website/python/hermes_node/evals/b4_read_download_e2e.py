#!/usr/bin/env python3
"""S13-B4 e2e (no docker): the P9 case "download it and tell me what's in it", from a real Chrome download to the file's
text, through the real layers: hermes_plugin's user_browser_downloads result (the read hint) -> hermes_plugin's
node_read_file handler (the Downloads grant) -> the agent's /nodes/read argument whitelist (agent.py) -> the node's
Dispatcher tool.invoke file.read. Chrome (part 1, b4_chrome_downloads.mjs) downloads report.csv three times, so Chrome
saves report.csv, report (1).csv, report (2).csv and reports "report.csv" each time. Prints the calls the agent needs
and checks the newest copy is the one read; a file the browser never reported is refused.

    PW_FROM=<dir with node_modules/playwright-core> uv run python evals/b4_read_download_e2e.py --out report.json
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "python" / "hermes_cloud"))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out")
    a = ap.parse_args()
    t0 = time.monotonic()
    home = Path(tempfile.mkdtemp(prefix="b4-home-"))
    dl = home / "Downloads"
    dl.mkdir()
    (dl / "statement.pdf").write_text("bank statement the user saved themselves")
    chrome = json.loads(subprocess.run(["node", str(HERE / "b4_chrome_downloads.mjs")], env={**os.environ, "DOWNLOADS": str(dl)},
                                       capture_output=True, text=True, check=True, timeout=120).stdout.strip().splitlines()[-1])
    os.environ["HOME"] = str(home)           # the node resolves ~/Downloads from HOME

    from hermes_cloud.hermes_plugin import browser, client, session_devices  # noqa: E402
    import hermes_cloud.hermes_plugin as plugin  # noqa: E402
    from hermes_node.config import Config  # noqa: E402
    from hermes_node.hnp import Dispatcher  # noqa: E402

    ws = home / "ws"
    ws.mkdir()
    cfg = Config(api_url="http://control", edge_url="http://edge", home=home / "node", name="Mac")
    cfg.home.mkdir()
    cfg.add_workspace(str(ws))
    disp = Dispatcher(cfg, notify=None)  # type: ignore[arg-type]
    calls = []

    def node_action(action, body):
        # agent.py /nodes/read: the same whitelist, plus the plugin's download grant
        d = dict(body)
        args = {k: d[k] for k in ("path", "offset", "length", "encoding") if d.get(k) is not None}
        if d.get("download") is True:
            args["download"] = True
        r = asyncio.run(disp.handle({"jsonrpc": "2.0", "id": 1, "method": "tool.invoke", "params": {
            "call_id": f"c{len(calls)}", "tool": "file.read", "stream": False, "args": args}}))
        calls.append({"tool": "node_read_file", "args": args, "result": r.get("result") or r.get("error")})
        return r.get("result") or {"ok": False, "error": r.get("error")}

    client.node_action = node_action
    session_devices.pick = lambda *a, **k: None
    nodes = [{"name": "Mac", "online": True, "platform": "macos", "caps": ["file.read", "file.read_downloads"]},
             {"name": "Chrome on Mac", "online": True, "browser": {"kind": "chrome"}}]
    # call 1: user_browser_downloads (the extension's result, as the plugin's handler post-processes it)
    hinted = browser.downloads_read_hint(chrome["extension_result"], nodes, session_id="p9")
    m = re.search(r'node_read_file\(node="([^"]+)", path="([^"]+)"\)', hinted.get("read", ""))
    # call 2: the one call the hint names
    out = json.loads(plugin._node_handler("node_read_file")({"node": m.group(1), "path": m.group(2)}, session_id="p9"))
    content = str((out.get("result") or out).get("content") if isinstance(out, dict) else out)
    # not reported by the browser in this chat: refused
    refused = json.loads(plugin._node_handler("node_read_file")({"node": "Mac", "path": "~/Downloads/statement.pdf"}, session_id="p9"))
    rep = {"chrome_saved": chrome["saved_files"], "extension_names": [d["name"] for d in chrome["extension_result"]["result"]["downloads"]],
           "read_hint": hinted.get("read"), "agent_calls": 2, "content": content, "refused_other_file": refused,
           "wall_s": round(time.monotonic() - t0, 2), "node_calls": calls}
    ok = ("version,3" in content and rep["chrome_saved"][:3] == ["report (1).csv", "report (2).csv", "report.csv"]
          and "download_not_seen" in json.dumps(refused))
    rep["pass"] = ok
    print(json.dumps({k: v for k, v in rep.items() if k != "node_calls"}, indent=1))
    if a.out:
        Path(a.out).write_text(json.dumps(rep, indent=1, default=str))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
