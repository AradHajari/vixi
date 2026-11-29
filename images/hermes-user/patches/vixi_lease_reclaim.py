"""A lease held by a previous container generation is dead (image patch p25; copied to ``vixi_lease_reclaim.py`` in the tree).

``hermes_state._compression_lock_holder_process_is_dead`` decides whether a ``session_turn_leases`` / ``compression_locks``
holder (``pid=<n>:pidns=<inode>:turn=...``) can be reclaimed before its TTL. A holder stamped with a PID namespace other
than this process's is never probed (``hermes_state_pidns``: two containers on one volume must not steal each other's
live turn), so it waits for the row's expiry: 300 s. Every container kill+restart gets a new PID namespace, so the
resumed run of a killed chat sat on "Another Hermes process is using this session" for ~5 minutes and the user's new
messages were refused (QA-095).

A Vixi user volume is mounted by exactly one container at a time, so a foreign-namespace holder on it is by
definition a previous generation of this container. ``foreign_generation`` says so (``VIXI_LEASE_RECLAIM_FOREIGN_PIDNS=0``
restores upstream behaviour).
"""
from __future__ import annotations

import os
import uuid

# One nonce per process start. Holder strings carry it (``:vboot=``), so a holder written by an earlier life of this
# container is told apart even when the sandbox hands the new gateway the same PID and PID-namespace id (gVisor: pid=132
# pidns=5 on every boot; the stuck run then waited on a lease held by "itself", QA-095 run 2).
BOOT = uuid.uuid4().hex[:8]


def boot_token() -> str:
    return f":vboot={BOOT}"


def stale_same_pid(holder: str) -> bool:
    """True when a holder claiming OUR pid was written by a previous life of the process (no or different boot nonce)."""
    if os.environ.get("VIXI_LEASE_RECLAIM_FOREIGN_PIDNS", "1") in ("0", "false", "no"):
        return False
    import re
    m = re.search(r"(?:^|:)vboot=([0-9a-f]+)(?::|$)", holder or "")
    return m is None or m.group(1) != BOOT


def foreign_generation(holder: str) -> bool:
    """True when ``holder`` carries a ``pidns=`` stamp that is not this process's namespace (and ours is known)."""
    if os.environ.get("VIXI_LEASE_RECLAIM_FOREIGN_PIDNS", "1") in ("0", "false", "no"):
        return False
    try:
        from hermes_state_pidns import _local_pid_namespace, _recorded_namespace
        local = _local_pid_namespace()
        recorded = _recorded_namespace(holder)
    except Exception:  # noqa: BLE001 - never turn a lease probe into a crash
        return False
    return bool(local.supported and local.id and recorded and recorded != local.id)
