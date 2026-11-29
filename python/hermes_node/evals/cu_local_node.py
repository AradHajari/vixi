"""The node's computer-use path without the cloud link, for live evals on a test machine that is not paired (a Linux/Windows VM).

Starts exactly what `hermes-node run` starts for computer use (Computer + its local socket API with the same token rules) and nothing
else; `evals/cu_eval.py` then drives it through `node.sock` as it drives the installed node. Folders from $VIXI_EVAL_FOLDERS (":"-separated)
are what Vixi's own desktops share. Ctrl-C / SIGTERM shuts everything down the way the node does (desktops stopped, driver stopped).

    HERMES_NODE_HOME=~/vixi/node uv run python evals/cu_local_node.py
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal
from pathlib import Path

from hermes_node.approver import Approver
from hermes_node.local_api import LocalApi, LocalApprovals
from hermes_node.tools.computer import Computer


async def main() -> None:
    home = Path(os.environ.get("HERMES_NODE_HOME") or Path.home() / "vixi" / "node").expanduser()
    home.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(filename=str(home / "node.log"), level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    folders = [f for f in os.environ.get("VIXI_EVAL_FOLDERS", "").split(os.pathsep) if f]
    approvals = LocalApprovals()
    computer = Computer(home, approval=approvals.ask, folders=lambda: folders)
    api = LocalApi(home, computer, approvals, info={"version": "eval", "node_id": "eval", "name": "eval"},
                   approver=Approver(home, "eval", required=False))
    await api.start()
    print(f"ready {home / 'node.sock'}", flush=True)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    await api.close()
    await computer.emergency_stop_driver()
    await asyncio.wait_for(computer.desktops.shutdown(), 90)


if __name__ == "__main__":
    asyncio.run(main())
