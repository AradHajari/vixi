"""Exit when the desktop node that started this process dies (items 19, 66: defense in depth).

The node (hermes_node runner) can hand its child the read end of a pipe whose write end only the node holds, as the fd
number in ``HERMES_PARENT_FD``. The node dying closes the write end, the read returns EOF and this process stops itself
with SIGTERM (its normal, graceful stop). On Linux, ``PR_SET_PDEATHSIG`` is armed as well, for a node that died without
closing anything (SIGKILL of the whole node still closes its fds, so the pipe covers it on every OS).

Without ``HERMES_PARENT_FD`` (the cloud: s6 supervises the processes) nothing happens. Standard library only.
"""
from __future__ import annotations

import logging
import os
import signal
import sys
import threading
from typing import Callable

log = logging.getLogger("hermes_cloud.parent_watch")

ENV = "HERMES_PARENT_FD"
_started = False


def _default_stop() -> None:
    os.kill(os.getpid(), getattr(signal, "SIGTERM", signal.SIGINT))


def _pdeathsig() -> None:
    if not sys.platform.startswith("linux"):
        return
    try:
        import ctypes  # noqa: PLC0415

        ctypes.CDLL(None, use_errno=True).prctl(1, int(signal.SIGTERM), 0, 0, 0)   # PR_SET_PDEATHSIG
    except (OSError, AttributeError):
        log.debug("prctl(PR_SET_PDEATHSIG) unavailable", exc_info=True)


def start(environ: dict[str, str] | None = None, *, on_parent_gone: Callable[[], None] | None = None) -> threading.Thread | None:
    """Watch the inherited pipe named by ``HERMES_PARENT_FD`` (removed from the environment so this process's own
    children never inherit the job). Idempotent; returns the watcher thread, or None when there is nothing to watch."""
    global _started
    env = os.environ if environ is None else environ
    raw = env.pop(ENV, "")
    if not raw.isdigit() or _started:
        return None
    fd = int(raw)
    try:
        os.set_inheritable(fd, False)   # a grandchild holding it open would keep the read from ever seeing EOF
    except OSError:
        log.warning("parent watch: fd %s is not open", fd)
        return None
    _started = True
    _pdeathsig()
    stop = on_parent_gone or _default_stop

    def watch() -> None:
        try:
            while os.read(fd, 4096):
                pass
        except OSError:
            pass
        log.warning("parent watch: the node that started this process is gone; stopping")
        stop()

    t = threading.Thread(target=watch, name="vixi-parent-watch", daemon=True)
    t.start()
    return t
