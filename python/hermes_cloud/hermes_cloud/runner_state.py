"""The instance's state as one tarball, so it can move between runners (docs/perf/on-device-offload.md §3).

One runner at a time owns ``HERMES_HOME`` (the container on worker-1, or the user's computer through the desktop
runtime pack). Moving = a consistent tarball of the state set, stored by control (``/internal/instance/runner/checkpoint``):

* ``pack(home)``: SQLite DBs through the online-backup API (safe while the gateway writes), everything else as files.
  Everything under ``HERMES_HOME`` moves except what is per machine (workspaces, files, caches, logs, config.yaml, .env,
  locks, the root-only key dir) or rebuilt at boot (plugins/SOUL links). Symlinks never move.
* ``unpack(tar, home)``: replaces the moved paths (the previous ones are kept under ``.pre-import/`` until the imported
  state's first checkpoint is stored, and never when the checkpoint belongs to another instance).
  Only run while the gateway and the sidecar are stopped (cont-init in the container, the node before it starts the
  runtime on a computer).
* ``Checkpointer``: in the sidecar. On a computer it uploads a checkpoint a few seconds after the state changed (a turn
  started or ended, a memory was written) so the cloud can resume from it if the computer vanishes; everywhere it uploads
  one at shutdown (a container going to sleep therefore always leaves its state with control, and a claim never has to
  wake it).

CLI (the container's cont-init, the desktop node):
    python -m hermes_cloud.runner_state import            # fetch from control with the instance token, unpack (container boot)
    python -m hermes_cloud.runner_state unpack FILE HOME  # unpack a tarball the caller already fetched
    python -m hermes_cloud.runner_state pack HOME OUT     # write a tarball (debug)
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import os
import random
import shutil
import sqlite3
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from typing import Any, Iterable

log = logging.getLogger("hermes_cloud.runner_state")

# Top-level entries of HERMES_HOME that stay with the machine.
STAY_TOP = {
    "workspaces", "files", "cache", ".cache", "image_cache", "audio_cache", "logs", ".local", ".npm", "installs", "runtime",
    "backups", "home", "sandboxes", "browser-profile", "browser-workspace", "node_modules", ".vixi-root", ".pre-import", "tools",
    ".env", "config.yaml", "gateway.lock", "gateway.pid", "gateway_state.json", "gateway-starts.log", "processes.json",
    ".clean_shutdown", "models_dev_cache.json", "models_dev_cache.etag", "SOUL.md", "plugins", ".no-bundled-skills",
    ".bashrc", ".profile", ".bash_logout", ".bash_history", ".gitconfig", ".ssh", "sectest",
}
# Under .hermes-cloud: per machine.
STAY_HC = {"dbsnap", "restic-repo", "runner-ckpt.tgz", "config-initialized", "runner-ckpt-cache.json", "runner-ckpt-cache.tmp"}
SKIP_SUFFIX = (".lock", ".pid", ".sock", "-wal", "-shm", "-journal", ".tmp")
SQLITE_SUFFIX = (".db", ".sqlite", ".sqlite3")
SQLITE_MAGIC = b"SQLite format 3\x00"
GEN_FILE = ".hermes-cloud/runner-gen"
# The gateway keys session receipts and routing by the absolute profile path (`profile_id = str(home)`): /opt/data in the
# cloud, the app's data dir on a computer. Checkpoints always carry the cloud's; a computer rebases on pack/unpack.
CLOUD_HOME = "/opt/data"


def _is_sqlite(p: Path) -> bool:
    if not p.name.endswith(SQLITE_SUFFIX):
        return False
    try:
        with open(p, "rb") as fh:
            return fh.read(16) == SQLITE_MAGIC
    except OSError:
        return False


def moved_entries(home: Path) -> list[Path]:
    """Every file that moves, relative to ``home`` (no directories, no symlinks)."""
    out: list[Path] = []
    for root, dirs, files in os.walk(home):
        r = Path(root)
        rel_root = r.relative_to(home)
        if r == home:
            dirs[:] = [d for d in dirs if d not in STAY_TOP and not d.startswith(".import-")]
        elif rel_root == Path(".hermes-cloud"):
            dirs[:] = [d for d in dirs if d not in STAY_HC]
        dirs[:] = [d for d in dirs if d not in ("node_modules", "__pycache__") and not os.path.islink(os.path.join(root, d))]
        for f in files:
            p = r / f
            rel = p.relative_to(home)
            if r == home and f in STAY_TOP:
                continue
            if rel_root == Path(".hermes-cloud") and f in STAY_HC:
                continue
            if f.endswith(SKIP_SUFFIX) or p.is_symlink() or not p.is_file():
                continue
            out.append(rel)
    return sorted(out)


# Files that move but are rewritten on a timer while nothing happens (upstream's cron ticker, the gateway's liveness
# files): their mtimes are no state change, and counting them uploaded a checkpoint every ~12-30 s on an idle computer.
FP_IGNORE = {"cron/ticker_heartbeat", "cron/ticker_last_success"}
FP_IGNORE_SUFFIX = (".heartbeat",)
# swarm.db: the gateway's liveness heartbeat (its ``kv`` row) rewrites it every minute even with no swarm at all, so it
# is fingerprinted by what it holds (row counts and last updates of the state tables), not by its mtime.
# runs: some columns change without touching updated_at (notices, rewound, call_id, spend and budget flags).
_SWARM_SIG = ("SELECT (SELECT count(*) || ':' || ifnull(max(updated_at), 0) || ':' || total(spent_usd) || ':' || "
              "total(auto_resume + warned_80 + hit_100) || ':' || count(rewound) || ':' || count(call_id) || ':' || "
              "total(length(notices)) FROM runs), "
              "(SELECT count(*) || ':' || ifnull(max(updated_at), 0) FROM members), "
              "(SELECT count(*) || ':' || ifnull(max(updated_at), 0) FROM board), "
              "(SELECT count(*) || ':' || ifnull(max(id), 0) || ':' || count(read_at) FROM messages), "
              "(SELECT count(*) || ':' || count(delivered_at) FROM session_links), (SELECT count(*) FROM lineage)")


def _swarm_sig(p: Path) -> str | None:
    try:
        c = sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=2)
        try:
            return repr(c.execute(_SWARM_SIG).fetchone())
        finally:
            c.close()
    except sqlite3.Error:
        return None   # an older / odd file: its mtime, as before


def fingerprint(home: Path) -> str:
    """Cheap change detector: names, sizes and mtimes of what moves (plus each DB's WAL), minus timer-only files."""
    h = hashlib.sha1()
    for rel in moved_entries(home):
        key = rel.as_posix()
        if key in FP_IGNORE or rel.name.endswith(FP_IGNORE_SUFFIX):
            continue
        p = home / rel
        if key == "swarm.db":
            sig = _swarm_sig(p)
            if sig is not None:
                h.update(f"{p}\0{sig}\n".encode())
                continue
        for q in (p, p.with_name(p.name + "-wal")):
            try:
                st = q.stat()
            except OSError:
                continue
            h.update(f"{q}\0{st.st_size}\0{st.st_mtime_ns}\n".encode())
    return h.hexdigest()


def pack(home: Path, gen: int | None = None) -> bytes:
    """The state set as a gzip tarball (bytes; a few MB today)."""
    buf = io.BytesIO()
    with tempfile.TemporaryDirectory(prefix="vixi-ckpt-") as tmp, tarfile.open(fileobj=buf, mode="w:gz", compresslevel=6) as tar:
        for rel in moved_entries(home):
            src = home / rel
            if _is_sqlite(src):
                copy = Path(tmp) / hashlib.sha1(str(rel).encode()).hexdigest()
                try:
                    s = sqlite3.connect(f"file:{src}?mode=ro", uri=True, timeout=10)
                    d = None
                    try:
                        d = sqlite3.connect(str(copy))
                        s.backup(d)
                        d.execute("PRAGMA journal_mode=DELETE")
                    finally:
                        if d is not None:
                            d.close()
                        s.close()
                except sqlite3.Error as exc:
                    log.warning("checkpoint: %s not copied (%s)", rel, exc)
                    continue
                if str(rel) == "state.db":
                    # Checkpoints are canonical: paths read as the cloud's /opt/data, whoever wrote them (a container
                    # without this code imports them unchanged); the importer rebases to its own home.
                    _rebase_db(copy, _homes(home), CLOUD_HOME)
                tar.add(str(copy), arcname=str(rel), recursive=False)
            else:
                try:
                    tar.add(str(src), arcname=str(rel), recursive=False)
                except OSError:
                    continue
        if gen is not None:
            data = str(gen).encode()
            ti = tarfile.TarInfo(GEN_FILE)
            ti.size, ti.mtime = len(data), int(time.time())
            tar.addfile(ti, io.BytesIO(data))
    return buf.getvalue()


def _stays(name: Path) -> bool:
    """What stays with a machine never comes in, whoever packed it (an older runner moved tools/ binaries)."""
    return bool(name.parts) and (name.parts[0] in STAY_TOP or (name.parts[0] == ".hermes-cloud" and len(name.parts) > 1 and name.parts[1] in STAY_HC))


def _safe(name: Path) -> bool:
    return bool(name.parts) and not name.is_absolute() and ".." not in name.parts and not _stays(name)


PRE_IMPORT = ".pre-import"


def drop_pre_import(home: Path) -> bool:
    """The previous state kept by the last import, removed once the imported state is live (its first checkpoint was
    stored): a computer re-paired to another account must not keep the old account's state.db (items 20, 71)."""
    backup = home / PRE_IMPORT
    if not backup.exists():
        return False
    shutil.rmtree(backup, ignore_errors=True)
    return True


def _install_staged(staged: Path, home: Path, *, keep_backup: bool = True) -> dict[str, Any]:
    """Everything that moves is replaced as a set: what the old runner had and the new state lacks goes too.
    ``keep_backup=False`` (the checkpoint is another instance's): the replaced state is deleted, not kept."""
    backup = home / PRE_IMPORT
    shutil.rmtree(backup, ignore_errors=True)
    old = moved_entries(home)
    for rel in old:
        dst = backup / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        src = home / rel
        with_side = [src] + [src.with_name(src.name + s) for s in ("-wal", "-shm")]
        for i, q in enumerate(with_side):
            if q.exists():
                if i == 0:
                    shutil.move(str(q), str(dst))
                else:
                    q.unlink(missing_ok=True)
    count = 0
    for root, _dirs, files in os.walk(staged):
        for f in files:
            src = Path(root) / f
            rel = src.relative_to(staged)
            dst = home / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            for s in ("-wal", "-shm"):
                dst.with_name(dst.name + s).unlink(missing_ok=True)
            os.replace(src, dst)
            count += 1
    if not keep_backup:
        shutil.rmtree(backup, ignore_errors=True)
    rebased = _rebase_db(home / "state.db", [CLOUD_HOME], str(home.resolve()))
    return {"files": count, "replaced": len(old), "gen": local_gen(home), "rebased": rebased}


def unpack(data: bytes, home: Path) -> dict[str, Any]:
    """Replace the moved state in ``home`` with the tarball's (format 1). Stopped runtime only."""
    home.mkdir(parents=True, exist_ok=True)
    staged = Path(tempfile.mkdtemp(prefix=".import-", dir=str(home)))
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
            members = [m for m in tar.getmembers() if (m.isfile() or m.isdir()) and _safe(Path(m.name))]
            tar.extractall(staged, members=members, filter="data")
        res = _install_staged(staged, home)
        # A format-1 checkpoint replaced the stored manifest, and control dropped its layers: the cache is stale.
        _cache_path(home).unlink(missing_ok=True)
        return res
    finally:
        shutil.rmtree(staged, ignore_errors=True)


# ------------------------------------------------------------------------------------- format 2: layered chunks
# A checkpoint is a manifest (JSON) of the state set: every file as a list of content-addressed chunks (sha256 of
# CHUNK-sized slices), plus which layer blob holds each chunk. A layer is a gzip tar of chunks named by their sha. An
# upload sends one layer with only the chunks the server does not have yet, then the manifest: a turn re-sends the
# changed pages of state.db (the backup copy keeps page positions) and new session files, not the whole state.
# Measured 2026-11-16: the largest moved set on worker-1 is 368 MB (sessions/ 288 MB in 12k files, state.db 60 MB).
CHUNK = 256 << 10   # measured: a turn on a 67 MB state sends 0.38 MB at 256 KiB vs 1.4 MB at 1 MiB (v1: 38 MB)
CACHE_FILE = "runner-ckpt-cache.json"          # under .hermes-cloud: the last manifest this machine wrote or imported
COMPACT_LIVE = 0.5                              # rewrite one fresh layer when live chunks are under half the stored bytes
COMPACT_LAYERS = 24


def _cache_path(home: Path) -> Path:
    return home / ".hermes-cloud" / CACHE_FILE


def load_cache(home: Path) -> dict[str, Any]:
    try:
        c = json.loads(_cache_path(home).read_text())
        return c if isinstance(c, dict) and c.get("v") == 2 else {}
    except (OSError, ValueError):
        return {}


def _save_cache(home: Path, manifest: dict[str, Any]) -> None:
    p = _cache_path(home)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(manifest, separators=(",", ":")))
    os.replace(tmp, p)


def _chunks_of(path: Path) -> tuple[list[str], dict[str, bytes]]:
    shas, data = [], {}
    with open(path, "rb") as f:
        while True:
            b = f.read(CHUNK)
            if not b:
                break
            h = hashlib.sha256(b).hexdigest()
            shas.append(h)
            data[h] = b
    return shas, data


def build(home: Path, gen: int | None = None) -> tuple[dict[str, Any], dict[str, bytes]]:
    """(manifest without layers, every chunk this state needs that the last manifest does not already hold)."""
    prev = load_cache(home)
    have = prev.get("chunks", {})                  # sha -> layer id
    prev_files = prev.get("files", {})
    files: dict[str, Any] = {}
    new: dict[str, bytes] = {}
    with tempfile.TemporaryDirectory(prefix="vixi-ckpt-") as tmp:
        for rel in moved_entries(home):
            src = home / rel
            key = str(rel)
            try:
                st = src.stat()
            except OSError:
                continue
            if _is_sqlite(src):
                copy = Path(tmp) / hashlib.sha1(key.encode()).hexdigest()
                try:
                    sc = sqlite3.connect(f"file:{src}?mode=ro", uri=True, timeout=10)
                    dc = None
                    try:
                        dc = sqlite3.connect(str(copy))
                        sc.backup(dc)
                        dc.execute("PRAGMA journal_mode=DELETE")
                    finally:
                        if dc is not None:
                            dc.close()
                        sc.close()
                except sqlite3.Error as exc:
                    log.warning("checkpoint: %s not copied (%s)", rel, exc)
                    continue
                if key == "state.db":
                    _rebase_db(copy, _homes(home), CLOUD_HOME)
                shas, data = _chunks_of(copy)
                files[key] = {"s": copy.stat().st_size, "c": shas}
            else:
                pf = prev_files.get(key)
                if pf and pf.get("s") == st.st_size and pf.get("t") == st.st_mtime_ns and all(c in have for c in pf.get("c", [])):
                    files[key] = pf                    # unchanged since the last checkpoint: no read
                    continue
                try:
                    shas, data = _chunks_of(src)
                except OSError:
                    continue
                files[key] = {"s": st.st_size, "t": st.st_mtime_ns, "c": shas}
            for h in shas:
                if h not in have and h not in new:
                    new[h] = data[h]
    if gen is not None:
        b = str(gen).encode()
        h = hashlib.sha256(b).hexdigest()
        files[GEN_FILE] = {"s": len(b), "c": [h]}
        if h not in have:
            new[h] = b
    manifest: dict[str, Any] = {"v": 2, "files": files}
    if inst := os.environ.get("HERMES_INSTANCE_ID", "").strip():
        manifest["instance"] = inst   # unpack2: another instance's checkpoint never keeps this one's state in .pre-import
    return manifest, new


def layer_bytes(chunks: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=6) as tar:
        for h, b in sorted(chunks.items()):
            ti = tarfile.TarInfo(h)
            ti.size = len(b)
            tar.addfile(ti, io.BytesIO(b))
    return buf.getvalue()


def plan_upload(home: Path, gen: int | None = None) -> tuple[dict[str, Any], dict[str, bytes]]:
    """→ (manifest whose ``chunks`` maps the already-stored chunks to their layers, the chunks to send in a new layer).
    When the stored layers are mostly dead weight (or too many), every live chunk goes into one fresh layer."""
    manifest, new = build(home, gen)
    prev = load_cache(home)
    have = prev.get("chunks", {})
    layers = prev.get("layers", {})              # layer id -> stored bytes
    live = {h for f in manifest["files"].values() for h in f["c"]}
    used = {have[h] for h in live if h in have}
    stored = sum(layers.get(l, 0) for l in used)
    live_bytes = sum(f["s"] for f in manifest["files"].values())
    if used and (len(used) > COMPACT_LAYERS or (stored and live_bytes / stored < COMPACT_LIVE)):
        manifest, new = _rebuild_all(home, gen)
        have = {}
    manifest["chunks"] = {h: have[h] for h in live if h in have}
    return manifest, new


def _rebuild_all(home: Path, gen: int | None) -> tuple[dict[str, Any], dict[str, bytes]]:
    saved = _cache_path(home)
    keep = saved.read_bytes() if saved.exists() else None
    try:
        saved.unlink(missing_ok=True)
        return build(home, gen)
    finally:
        if keep is not None:
            saved.write_bytes(keep)


LAYER_MAX = 32 << 20   # raw bytes per uploaded layer (control buffers one request; Cloudflare caps bodies at 100 MB)


def split_layers(new: dict[str, bytes]) -> list[dict[str, bytes]]:
    out: list[dict[str, bytes]] = [{}]
    size = 0
    for h in sorted(new):
        if size and size + len(new[h]) > LAYER_MAX:
            out.append({})
            size = 0
        out[-1][h] = new[h]
        size += len(new[h])
    return [l for l in out if l]


def finalize(home: Path, manifest: dict[str, Any], placed: dict[str, str], sizes: dict[str, int]) -> dict[str, Any]:
    """The manifest to store: new chunks (``placed``: sha → layer id) mapped, and the stored size of every live layer."""
    layers = dict(load_cache(home).get("layers", {}))
    layers.update(sizes)
    manifest["chunks"].update(placed)
    used = set(manifest["chunks"].values())
    manifest["layers"] = {k: v for k, v in layers.items() if k in used}
    return manifest


def save_cache(home: Path, manifest: dict[str, Any]) -> None:
    _save_cache(home, manifest)


def unpack2(manifest: dict[str, Any], layers: dict[str, bytes], home: Path) -> dict[str, Any]:
    """Format 2 import: rebuild the state set from its chunks, then replace it as a set (like ``unpack``)."""
    home.mkdir(parents=True, exist_ok=True)
    chunks: dict[str, bytes] = {}
    for lid, data in layers.items():
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
            for m in tar.getmembers():
                if m.isfile() and len(m.name) == 64:
                    b = tar.extractfile(m).read()   # type: ignore[union-attr]
                    if hashlib.sha256(b).hexdigest() == m.name:
                        chunks[m.name] = b
    staged = Path(tempfile.mkdtemp(prefix=".import-", dir=str(home)))
    try:
        for rel, f in manifest.get("files", {}).items():
            name = Path(rel)
            if not _safe(name):
                continue
            missing = [h for h in f["c"] if h not in chunks]
            if missing:
                raise RuntimeError(f"checkpoint chunk missing for {rel}")
            dst = staged / name
            dst.parent.mkdir(parents=True, exist_ok=True)
            with open(dst, "wb") as out:
                for h in f["c"]:
                    out.write(chunks[h])
        mine, theirs = load_cache(home).get("instance"), manifest.get("instance")
        res = _install_staged(staged, home, keep_backup=not (mine and theirs and mine != theirs))
    finally:
        shutil.rmtree(staged, ignore_errors=True)
    stored = dict(manifest)
    _save_cache(home, stored)   # the next upload only sends what changed from here
    return res


def _rebase_db(db: Path, olds: list[str], new: str) -> int:
    """Rewrite the gateway's path-keyed rows (session binding receipts, routing scopes) and paths under the home in
    message text from any of ``olds`` to ``new``.

    A Windows home has backslashes: state_meta values are JSON, so there both sides are JSON-escaped (a raw
    ``C:\\Users`` made the binding receipt unparseable: "Invalid \\escape", every device turn failed); message
    columns mix plain text and JSON, so a Windows path goes in with forward slashes (valid in both, and to Python)."""
    def esc(x: str) -> str:
        return json.dumps(x)[1:-1]
    variants = []
    for o in olds:
        if isinstance(o, str) and o:
            variants += [o, o.replace("\\", "/"), esc(o)] if "\\" in o else [o]
    olds = [o for o in dict.fromkeys(variants) if o != new]
    if not olds or not db.exists():
        return 0
    n = 0
    c = sqlite3.connect(str(db), timeout=30)
    try:
        tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for old in sorted(olds, key=len, reverse=True):
            if "state_meta" in tables:
                jo = old if "\\\\" in old else esc(old)   # already JSON-escaped (a variant above) or raw
                for q, r in ((f'"{jo}"', f'"{esc(new)}"'), (f'"{jo}/', f'"{esc(new)}/')):
                    n += c.execute("UPDATE state_meta SET value = replace(value, ?, ?) WHERE key LIKE 'gateway.%' AND instr(value, ?) > 0",
                                   (q, r, q)).rowcount
            if "gateway_routing" in tables:
                like = old.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "/%"
                n += c.execute("UPDATE OR REPLACE gateway_routing SET scope = ? || substr(scope, ?) WHERE scope = ? OR scope LIKE ? ESCAPE '\\'",
                               (new, len(old) + 1, old, like)).rowcount
            if "messages" in tables and len(old) > 1:
                # Tool results and helper notices name files under the runtime home (a helper's live transcript in
                # cache/delegation/live/...): the same text names the same place on the other machine.
                cols = {r[1] for r in c.execute("PRAGMA table_info(messages)")}
                q, r = old.rstrip("/") + "/", new.replace("\\", "/").rstrip("/") + "/"
                for col in ("content", "api_content", "tool_calls"):
                    if col in cols:
                        n += c.execute(f"UPDATE messages SET {col} = replace({col}, ?, ?) WHERE instr({col}, ?) > 0", (q, r, q)).rowcount
        c.commit()
    finally:
        c.close()
    return n


def _homes(home: Path) -> list[str]:
    return sorted({str(home), str(home.resolve())})


def local_gen(home: Path) -> int:
    try:
        return int((home / GEN_FILE).read_text().strip() or 0)
    except (OSError, ValueError):
        return -1


# ---------------------------------------------------------------------------------------------------------- sidecar

class Checkpointer:
    """Uploads the state to control. ``device=True`` (a computer runs the agent): after every change, debounced."""

    QUIET_S = 3.0        # the state stopped changing this long (the message or the turn's end is on disk)
    MIN_GAP_S = 10.0     # at most one upload per this while a turn keeps writing
    POLL_S = 2.0
    IDLE_POLL_S = 15.0   # nothing changed for IDLE_AFTER_S: each poll walks and stats the whole home, so slow down
    IDLE_AFTER_S = 60.0

    def __init__(self, home: Path, api_url: str, token: str, *, device: bool, gen: int, http: Any) -> None:
        self.home, self.api_url, self.token, self.device, self.gen, self.http = home, api_url.rstrip("/"), token, device, gen, http
        self.uploaded_fp = ""
        self.last_upload = 0.0
        self.superseded = False
        self.uploads = 0
        # Failed uploads (round 2b deep-audit-2: a failing control got a full re-pack + PUT every 2 s, 76 MB in 2 min):
        # back off exponentially, and after a permanent refusal (4xx other than 408/409/429) wait for the state to change.
        self.failures = 0
        self.retry_at = 0.0
        self.refused_fp: str | None = None
        self.manifest_sha = ""   # format 2: the last manifest control accepted from this process

    RETRY_BASE_S = 10.0
    RETRY_MAX_S = 300.0

    def _failed(self, fp: str, status: int | None) -> None:
        self.failures += 1
        delay = min(self.RETRY_MAX_S, self.RETRY_BASE_S * 2 ** (self.failures - 1))
        self.retry_at = time.monotonic() + delay * random.uniform(0.8, 1.2)
        if status is not None and 400 <= status < 500 and status not in (408, 409, 429):
            self.refused_fp = fp

    def _succeeded(self, fp: str) -> None:
        self.uploaded_fp, self.last_upload = fp, time.monotonic()
        self.uploads += 1
        self.failures, self.retry_at, self.refused_fp = 0, 0.0, None

    async def _stored(self, fp: str) -> None:
        self._succeeded(fp)
        # the imported state is live and stored with control; off the loop (a large old state.db tree takes a while)
        if self.uploads == 1 and await asyncio.to_thread(drop_pre_import, self.home):
            log.info("checkpoint: removed the previous state kept by the last import")

    def may_retry(self, fp: str, now: float) -> bool:
        """The change loop may try ``fp`` now: not in a failure back-off, and not a state control already refused."""
        return now >= self.retry_at and fp != self.refused_fp

    async def upload(self, why: str) -> bool:
        if self.superseded or not (self.api_url and self.token):
            return False
        fp = await asyncio.to_thread(fingerprint, self.home)
        if fp == self.uploaded_fp and why != "force":
            return True
        if os.environ.get("HERMES_CKPT_FORMAT") == "2":
            return await self._upload2(why, fp)
        data = await asyncio.to_thread(pack, self.home, self.gen if self.device else None)
        try:
            r = await self.http.put(f"{self.api_url}/internal/instance/runner/checkpoint", content=data, timeout=60,
                                    headers={"authorization": f"Instance {self.token}", "content-type": "application/octet-stream"})
        except Exception as exc:  # noqa: BLE001 - retried after a back-off
            log.warning("checkpoint (%s): upload failed: %s", why, exc)
            self._failed(fp, None)
            return False
        if self._refused(why, r, fp):
            return False
        await self._stored(fp)
        log.info("checkpoint (%s): %d bytes, gen %s", why, len(data), self.gen)
        return True

    def _refused(self, why: str, r: Any, fp: str) -> bool:
        if r.status_code == 409:
            log.info("checkpoint (%s): refused (%s)", why, r.text[:200])
            if self.device:
                self.superseded = True   # another runner took over: stop writing the shared copy
            else:
                self._failed(fp, r.status_code)   # the cloud copy while a computer runs it: retried, not every poll
            return True
        if r.status_code >= 400:
            log.warning("checkpoint (%s): HTTP %s %s", why, r.status_code, r.text[:200])
            self._failed(fp, r.status_code)
            return True
        return False

    async def _upload2(self, why: str, fp: str) -> bool:
        """Format 2: one layer with only the new chunks, then the manifest (control keeps the live layers)."""
        gen = self.gen if self.device else None
        manifest, new = await asyncio.to_thread(plan_upload, self.home, gen)
        q = f"?gen={self.gen}" if self.device else ""
        h = {"authorization": f"Instance {self.token}"}
        placed: dict[str, str] = {}
        sizes: dict[str, int] = {}
        sent = 0
        try:
            for part in split_layers(new):
                data = await asyncio.to_thread(layer_bytes, part)
                r = await self.http.put(f"{self.api_url}/internal/instance/runner/layer{q}", content=data, timeout=180,
                                        headers={**h, "content-type": "application/gzip"})
                if self._refused(why, r, fp):
                    return False
                lid = r.json()["id"]
                placed.update({c: lid for c in part})
                sizes[lid] = len(data)
                sent += len(data)
            final = finalize(self.home, manifest, placed, sizes)
            body = json.dumps(final, separators=(",", ":")).encode()
            sha = hashlib.sha256(json.dumps(final, sort_keys=True, separators=(",", ":")).encode()).hexdigest()  # key order varies
            if not new and sha == self.manifest_sha:   # nothing control does not already hold (item 62)
                self.uploaded_fp = fp
                self.failures, self.retry_at, self.refused_fp = 0, 0.0, None
                return True
            r = await self.http.put(f"{self.api_url}/internal/instance/runner/manifest{q}", content=body, timeout=60,
                                    headers={**h, "content-type": "application/json"})
            if self._refused(why, r, fp):
                return False
        except Exception as exc:  # noqa: BLE001 - retried after a back-off
            log.warning("checkpoint (%s): upload failed: %s", why, exc)
            self._failed(fp, None)
            return False
        await asyncio.to_thread(save_cache, self.home, final)
        self.manifest_sha = sha
        await self._stored(fp)
        log.info("checkpoint (%s): v2 %d new chunks, %d bytes sent, manifest %d bytes, %d layers, gen %s", why, len(new), sent,
                 len(body), len(final["layers"]), self.gen)
        return True

    async def loop(self) -> None:
        """Device runner only: upload when the state changed and then stayed quiet for QUIET_S."""
        seen_fp, changed_at = await asyncio.to_thread(fingerprint, self.home), 0.0
        self.uploaded_fp = self.uploaded_fp or ""
        while not self.superseded:
            pending = seen_fp != self.uploaded_fp
            idle = not pending and time.monotonic() - changed_at >= self.IDLE_AFTER_S
            idle = idle or (pending and not self.may_retry(seen_fp, time.monotonic()))   # backing off: no need to poll fast
            await asyncio.sleep(self.IDLE_POLL_S if idle else self.POLL_S)
            try:
                fp = await asyncio.to_thread(fingerprint, self.home)
            except Exception:  # noqa: BLE001
                continue
            now = time.monotonic()
            if fp != seen_fp:
                seen_fp, changed_at = fp, now
                continue
            if fp != self.uploaded_fp and now - changed_at >= self.QUIET_S and now - self.last_upload >= self.MIN_GAP_S \
                    and self.may_retry(fp, now):
                await self.upload("change")


# ---------------------------------------------------------------------------------------------------------- CLI

def _import_from_control(home: Path) -> int:
    """Container boot (cont-init, before the gateway): fetch the computer's newest state and unpack it."""
    import urllib.request
    api = os.environ.get("HERMES_API_URL", "").rstrip("/")
    token = os.environ.get("HERMES_INSTANCE_TOKEN", "")
    if not (api and token):
        print("[vixi] runner import: no control URL/token", file=sys.stderr)
        return 1
    req = urllib.request.Request(f"{api}/internal/instance/runner/checkpoint", headers={"authorization": f"Instance {token}"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:  # noqa: S310 - control URL from the env
                if r.status == 204:
                    print("[vixi] runner import: nothing pending", file=sys.stderr)
                    return 0
                data, sha = r.read(), r.headers.get("x-runner-ckpt-sha256", "")
            break
        except Exception as exc:  # noqa: BLE001
            print(f"[vixi] runner import: fetch failed ({exc}), attempt {attempt + 1}", file=sys.stderr)
            time.sleep(2)
    else:
        return 1
    if sha and hashlib.sha256(data).hexdigest() != sha:
        print("[vixi] runner import: checksum mismatch, keeping the local state", file=sys.stderr)
        return 1
    if data[:1] == b"{":
        manifest = json.loads(data)
        layers = {}
        for lid in sorted(set(manifest.get("chunks", {}).values())):
            lreq = urllib.request.Request(f"{api}/internal/instance/runner/layer/{lid}", headers={"authorization": f"Instance {token}"})
            with urllib.request.urlopen(lreq, timeout=300) as r:  # noqa: S310
                layers[lid] = r.read()
        res = unpack2(manifest, layers, home)
        print(f"[vixi] runner import (v2, {len(layers)} layers): {res}", file=sys.stderr)
        return 0
    res = unpack(data, home)
    print(f"[vixi] runner import: {res}", file=sys.stderr)
    return 0


def main(argv: list[str] | None = None) -> int:
    a = list(sys.argv[1:] if argv is None else argv)
    if not a:
        print(__doc__)
        return 2
    from .winfs import inherit_folder_acls  # noqa: PLC0415
    inherit_folder_acls()   # Windows: staged files must stay readable by the boxed agent
    home = Path(os.environ.get("HERMES_HOME", "/opt/data"))
    if a[0] == "import":
        return _import_from_control(home)
    if a[0] == "unpack" and len(a) == 3:
        print(unpack(Path(a[1]).read_bytes(), Path(a[2])))
        return 0
    if a[0] == "unpack2" and len(a) == 4:
        manifest = json.loads(Path(a[1]).read_text())
        layers = {p.name: p.read_bytes() for p in Path(a[2]).iterdir() if p.is_file()}
        print(unpack2(manifest, layers, Path(a[3])))
        return 0
    if a[0] == "pack" and len(a) == 3:
        Path(a[2]).write_bytes(pack(Path(a[1])))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
