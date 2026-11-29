"""The restic snapshot of ``HERMES_HOME``, run by the agent itself (same steps as ``/usr/local/bin/hermes-backup``).

``env`` is restic's whole environment (``Agent.backup_env``): the scrubbed child env plus the repository, password and
R2 temporary credentials control mints per run, limited to ``users/<instanceId>/`` and short-lived. restic runs as the
same unix user as the model's terminal and gVisor cannot exec an execute-only binary, so its /proc/<pid>/environ is
readable while it runs: that is why nothing bucket-wide, long-lived or agent-only (instance token, API server key) is in it.
``hermes-backup`` stays for one-shot containers and drills, where nothing else runs as that user.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import logging
import os
import shutil
import tempfile
from pathlib import Path
from typing import Mapping

from .flush import snapshot_dbs

log = logging.getLogger("hermes_cloud.backup")

# Under HERMES_HOME; kept in step with hermes-backup. `.vixi-root` is root's (the API server key): unreadable here.
EXCLUDES = ("cache", "image_cache", "audio_cache", "logs", ".cache", "home/.cache", ".npm", "**/Cache", "**/Code Cache",
            "**/GPUCache", "**/node_modules/.cache", "*.lock", "*.pid", "*.sock", ".vixi-root")
KEEP = (("LAST", "10"), ("DAILY", "14"), ("WEEKLY", "8"), ("MONTHLY", "6"))


async def _restic(restic: str, args: list[str], env: Mapping[str, str], timeout: float | None = None) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(restic, *args, env=dict(env), stdin=asyncio.subprocess.DEVNULL,
                                                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout)
    except (asyncio.TimeoutError, asyncio.CancelledError) as exc:
        proc.kill()
        await proc.wait()
        if isinstance(exc, asyncio.CancelledError):
            raise
        return 124, "timed out"
    return proc.returncode or 0, out.decode("utf-8", "replace")


async def _ensure_repo(restic: str, home: Path, env: Mapping[str, str]) -> tuple[int, str]:
    """restic retries a missing bucket/repo for many minutes instead of failing, so probe with a bound; ``init``
    creates the bucket and fails safely ("already initialized") on a live repo."""
    marker, repo = home / ".hermes-cloud" / "restic-repo", env.get("RESTIC_REPOSITORY", "")
    try:
        if marker.read_text(encoding="utf-8") == repo:
            return 0, ""
    except OSError:
        pass
    rc, out = await _restic(restic, ["cat", "config"], env, float(env.get("HERMES_BACKUP_PROBE_TIMEOUT", "30")))
    if rc != 0:
        log.info("backup: initialising repository")
        rc, out = await _restic(restic, ["init"], env)
        if rc != 0:
            rc, out = await _restic(restic, ["cat", "config"], env, 60)
            if rc != 0:
                return rc, out
    try:
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(repo, encoding="utf-8")
    except OSError:
        pass
    return 0, ""


async def run(home: Path, reason: str, env: Mapping[str, str], restic: str = "restic") -> tuple[int, str]:
    """One snapshot (and, nightly, the retention pass). Returns (exit code, output tail): 0 ok, 3 a snapshot with
    some unreadable files (restic's own code), anything else failed. ``env`` carries the restic/AWS settings."""
    env = {**env, "RESTIC_CACHE_DIR": env.get("RESTIC_CACHE_DIR") or "/tmp/restic-cache",
           "RESTIC_PROGRESS_FPS": env.get("RESTIC_PROGRESS_FPS") or "0.016"}
    host = env.get("HERMES_INSTANCE_ID") or "hermes-user"
    rc, out = await _ensure_repo(restic, home, env)
    if rc != 0:
        return rc, out
    stage = home / ".hermes-cloud" / "dbsnap"
    fd, excl = tempfile.mkstemp(prefix="vixi-backup-excl-")
    try:
        # Consistent copies of every Hermes SQLite DB; exclude exactly the live files that were copied (a DB whose
        # copy failed is kept as a plain file rather than lost).
        shutil.rmtree(stage, ignore_errors=True)
        try:
            dbs = await asyncio.to_thread(snapshot_dbs, home, stage)
        except Exception as exc:  # noqa: BLE001 - the snapshot still runs, with the live files
            log.warning("backup: db copies failed (%s), keeping the live files", type(exc).__name__)
            dbs = {}
        bad = [rel for rel, st in dbs.items() if st != "ok"]
        if bad:
            log.warning("backup: db copy failed, keeping live file: %s", bad)
        lines = [f"{home}/{rel}{suf}" for rel, st in dbs.items() if st == "ok" for suf in ("", "-wal", "-shm", "-journal")]
        lines += [f"{home}/{e}" for e in EXCLUDES]
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        rc, out = await _restic(restic, ["backup", str(home), "--host", host, "--tag", "hermes-cloud", "--tag", reason,
                                         "--exclude-file", excl, "--exclude-caches", "--one-file-system", "--no-scan",
                                         "--json"], env)
        tail = "\n".join(out.strip().splitlines()[-1:])
        if rc in (0, 3) and reason == "nightly":
            keep = [x for name, default in KEEP
                    for x in (f"--keep-{name.lower()}", env.get(f"HERMES_BACKUP_KEEP_{name}") or default)]
            prune = ["--prune"] if dt.datetime.now(dt.timezone.utc).isoweekday() == 7 else []
            frc, fout = await _restic(restic, ["forget", "--host", host, *keep, *prune], env)
            tail += "\n" + "\n".join(fout.strip().splitlines()[-3:])
            rc = rc or frc
        return rc, tail
    finally:
        try:
            os.unlink(excl)
        except OSError:
            pass
        shutil.rmtree(stage, ignore_errors=True)
