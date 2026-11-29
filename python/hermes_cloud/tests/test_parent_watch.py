"""parent_watch: a desktop agent/gateway stops when the node that started it dies (items 19, 66)."""
from __future__ import annotations

import os
import subprocess
import sys
import time

CHILD = """
import os, sys, time
from hermes_cloud.hermes_plugin import parent_watch
assert parent_watch.start() is not None
assert "HERMES_PARENT_FD" not in os.environ
print("ready", flush=True)
time.sleep(60)
"""


def test_child_stops_when_the_parent_pipe_closes():
    r, w = os.pipe()
    child = subprocess.Popen([sys.executable, "-c", CHILD], pass_fds=(r,), stdout=subprocess.PIPE, text=True,
                             env={**os.environ, "HERMES_PARENT_FD": str(r)})
    os.close(r)
    try:
        assert child.stdout.readline().strip() == "ready"
        time.sleep(0.3)
        assert child.poll() is None          # parent alive: keeps running
        os.close(w)                          # what the node dying does to the write end
        assert child.wait(10) != 0           # SIGTERM'd itself
    finally:
        if child.poll() is None:
            child.kill()


def test_nothing_to_watch_without_the_fd():
    from hermes_cloud.hermes_plugin import parent_watch
    assert parent_watch.start({}) is None
