#!/usr/bin/env python3
"""Manual smoke test of Safari control against the REAL Safari on this Mac (docs/BROWSER.md).

    python/hermes_node/.venv/bin/python python/hermes_node/scripts/safari_smoke.py           # read-only checks
    python/hermes_node/.venv/bin/python python/hermes_node/scripts/safari_smoke.py --act     # + open/act/close a tab

Read-only: `hermes-node browser status` diagnostics, browser.tabs, and browser.snapshot / text / evaluate on the
active tab (these need "Allow JavaScript from Apple Events"; when it is off the script shows the not_allowed
message the model would get). --act also opens https://example.com in a background tab, snapshots it, clicks its
link, waits, goes back, takes a screenshot (needs Screen Recording) and closes the tab again.
macOS may ask once for the Automation permission (control Safari) and, with --act, Screen Recording.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from hermes_node.tools import ToolError  # noqa: E402
from hermes_node.tools.safari import SafariBrowser  # noqa: E402


def show(label: str, value: object) -> None:
    s = json.dumps(value, ensure_ascii=False, default=str)
    print(f"{label}: {s[:600]}{'…' if len(s) > 600 else ''}")


async def step(label: str, coro) -> object:
    try:
        res = await coro
        if isinstance(res, dict) and "data" in res:
            res = {**res, "data": f"<{len(res['data'])} base64 chars>"}
        show(f"OK   {label}", res)
        return res
    except ToolError as e:
        print(f"ERR  {label}: {e.code}: {e.message}")
        return None


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--act", action="store_true", help="also open, operate and close a tab (example.com)")
    args = ap.parse_args()
    s = SafariBrowser()
    show("diagnose", await s.diagnose())
    tabs = await step("browser.tabs", s.invoke("tabs", {}))
    if not tabs or not tabs.get("tabs"):
        print("No Safari tabs: open a Safari window and run again.")
        return 0
    active = next((t for t in tabs["tabs"] if t["active"]), tabs["tabs"][0])["tab"]
    await step(f"browser.text {active}", s.invoke("text", {"tab": active, "max_chars": 2000}))
    await step(f"browser.snapshot {active}", s.invoke("snapshot", {"tab": active, "max_chars": 2000}))
    await step(f"browser.evaluate {active}", s.invoke("evaluate", {"tab": active, "expression": "document.title"}))
    if not args.act:
        return 0
    opened = await step("browser.open example.com", s.invoke("open", {"url": "https://example.com/"}, 45))
    if not opened:
        return 1
    tab = opened["tab"]
    snap = await step("browser.snapshot", s.invoke("snapshot", {"tab": tab}))
    ref = None
    if snap:
        import re
        m = re.search(r"\[ref=(e\d+)\]", snap.get("snapshot", ""))
        ref = m.group(1) if m else None
    if ref:
        await step(f"browser.click {ref}", s.invoke("click", {"tab": tab, "ref": ref}))
        await step("browser.wait", s.invoke("wait", {"tab": tab, "ms": 1500}))
        await step("browser.navigate back", s.invoke("navigate", {"tab": tab, "action": "back"}, 45))
    await step("browser.scroll", s.invoke("scroll", {"tab": tab, "direction": "down"}))
    await step("browser.screenshot", s.invoke("screenshot", {"tab": tab}))
    await step("browser.close", s.invoke("close", {"tab": tab}))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
