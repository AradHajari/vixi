"""p25 (QA-095): a session turn lease of a killed container generation is reclaimed at once, not after its 300 s TTL.

After ``docker kill`` + restart the volume still holds the dead container's ``session_turn_leases`` row, stamped with its
(now gone) PID namespace. Upstream never probes a foreign-namespace holder, so the resumed run of the killed chat printed
"Another Hermes process is using this session; waiting..." for the full TTL and the user's new messages got 409
``run_active``. ``vixi_lease_reclaim.foreign_generation`` marks such a holder dead (Vixi mounts a volume in one
container only); the existing reclaim paths (turn leases, compression locks) pick it up through the one predicate.

Upstream PR: "state: reclaim turn leases whose PID namespace no longer exists (single-writer deployments)".
"""
from pathlib import Path

from install import edit, must_contain

STATE = "process_identity.py"  # holder_process_is_dead and the pidns token moved here in v0.23.6
OLD = '''    if not holder_pid_checkable(holder):
        return False  # foreign / unknown namespace: defer to TTL
'''
NEW = '''    if not holder_pid_checkable(holder):
        from vixi_lease_reclaim import foreign_generation as _vixi_foreign_generation  # Vixi p25: a killed container's holder
        return _vixi_foreign_generation(holder)  # foreign / unknown namespace: defer to TTL, unless a previous generation
'''
OLD_SAME = """    if pid <= 0 or pid == os.getpid():
        return False
"""
NEW_SAME = """    if pid == os.getpid():  # Vixi p25: our pid, but written by a previous life of this process (sandboxes reuse pids)
        from vixi_lease_reclaim import stale_same_pid as _vixi_stale_same_pid
        return _vixi_stale_same_pid(holder)
    if pid <= 0:
        return False
"""
OLD_TOKEN = '    return f":pidns={ns}" if ns else ""\n'
NEW_TOKEN = '''    from vixi_lease_reclaim import boot_token as _vixi_boot_token  # Vixi p25: tell this process life from an earlier one
    return (f":pidns={ns}" if ns else "") + _vixi_boot_token()
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / STATE, (OLD, NEW), (OLD_SAME, NEW_SAME), (OLD_TOKEN, NEW_TOKEN))]


def verify(root: Path) -> None:
    must_contain(root / STATE, "return _vixi_foreign_generation(holder)", "_vixi_stale_same_pid(holder)", "_vixi_boot_token()")
