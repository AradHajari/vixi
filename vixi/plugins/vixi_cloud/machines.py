"""The owner's paired computers, as this agent sees them: online now, or when it last saw each one.

Pairing is upstream's: a Vixi desktop app connected to this agent with "Execution on this computer" on
declares its computer (``client.capabilities {device}``), and upstream records the declaration on that
connection (``transport.user_device``, ``gateway/user_device_bridge.py``). This module only reads those
declarations across the gateway's live connections and remembers each computer it saw, so one that went
away is listed as offline with its last-seen time instead of disappearing. Nothing here grants anything:
the device bridge still decides every ``device="user"`` call, and Electron still mints every grant.

Kept in ``$HERMES_HOME/vixi/paired-computers.json`` (mode 0600; the newest ``MAX_KEPT``). A background
thread in the gateway process looks every ``POLL_S`` seconds, so a computer that connects and leaves
between two reads of the list is still remembered.
"""

from __future__ import annotations

import calendar
import json
import logging
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Optional

logger = logging.getLogger(__name__)

POLL_S = 15.0
MAX_KEPT = 20
# The facts a listing shows; the rest of the descriptor (home, username, cwd, shell paths) stays out.
SHOWN = ("hostname", "os", "os_version", "arch", "app_version", "computer_use", "shell_available")


def store_path() -> Path:
    from hermes_constants import get_hermes_home
    return Path(get_hermes_home()) / "vixi" / "paired-computers.json"


def live_declarations() -> list[Mapping[str, Any]]:
    """The device each live connection of this gateway declared (upstream's ``transport.user_device``),
    one per connection; ``[]`` outside a gateway process."""
    try:
        from gateway.run import _gateway_runner_ref
        from gateway.session_authorities import all_authorities
    except ImportError:
        return []
    runner = _gateway_runner_ref()
    if runner is None:
        return []
    seen: set[int] = set()
    out: list[Mapping[str, Any]] = []
    for authority in all_authorities(runner):
        for transport in list((getattr(authority, "events", None) or {}).values()):
            if transport is None or id(transport) in seen or getattr(transport, "closed", False):
                continue
            seen.add(id(transport))
            declared = getattr(transport, "user_device", None)
            if isinstance(declared, Mapping) and declared.get("device_id"):
                out.append(declared)
    return out


class PairedComputers:
    """The remembered list plus what is live now. Thread-safe; the file is rewritten only on a change."""

    def __init__(self, path_fn: Callable[[], Path] = store_path,
                 live_fn: Callable[[], Iterable[Mapping[str, Any]]] = live_declarations,
                 clock: Callable[[], float] = time.time) -> None:
        self._path_fn = path_fn
        self._live_fn = live_fn
        self._clock = clock
        self._lock = threading.Lock()
        self._kept: Optional[dict[str, dict[str, Any]]] = None
        self._thread: Optional[threading.Thread] = None

    # ---- storage ------------------------------------------------------------

    def _load(self) -> dict[str, dict[str, Any]]:
        if self._kept is None:
            try:
                raw = json.loads(self._path_fn().read_text(encoding="utf-8"))
                rows = raw.get("computers") if isinstance(raw, dict) else None
                self._kept = {r["device_id"]: r for r in rows or [] if isinstance(r, dict) and r.get("device_id")}
            except (OSError, ValueError):
                self._kept = {}
        return self._kept

    def _save(self, kept: dict[str, dict[str, Any]]) -> None:
        path = self._path_fn()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".paired-", suffix=".json")
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump({"version": 1, "computers": list(kept.values())}, fh, indent=2)
            os.chmod(tmp, 0o600)
            os.replace(tmp, path)
        except OSError:
            logger.debug("vixi machines: could not save %s", path, exc_info=True)

    # ---- reading ------------------------------------------------------------

    def refresh(self) -> dict[str, Mapping[str, Any]]:
        """Fold what is live now into the remembered list; returns the live declarations by device id."""
        live: dict[str, Mapping[str, Any]] = {}
        for declared in self._live_fn():
            device_id = str(declared.get("device_id"))
            # One computer on two connections (two windows): a declaration with facts beats an Off one.
            if device_id not in live or live[device_id].get("mode") == "off":
                live[device_id] = declared
        now = self._clock()
        with self._lock:
            kept = self._load()
            changed = False
            for device_id, declared in live.items():
                before = kept.get(device_id) or {"device_id": device_id, "first_seen": now}
                row = dict(before)
                row["execution"] = declared.get("mode") if declared.get("mode") in ("ask", "always", "off") else "off"
                for key in SHOWN:  # an Off declaration carries no facts: keep the ones seen before
                    if key in declared:
                        row[key] = declared[key]
                row["last_seen"] = now
                kept[device_id] = row
                # Only new facts, or a minute passing, is worth a write.
                stale = now - float(before.get("last_seen") or 0) > 60
                changed = changed or stale or _facts(before) != _facts(row)
            if len(kept) > MAX_KEPT:
                for stale in sorted(kept, key=lambda d: float(kept[d].get("last_seen") or 0))[:len(kept) - MAX_KEPT]:
                    del kept[stale]
                changed = True
            if changed:
                self._save(kept)
        return live

    def listing(self) -> list[dict[str, Any]]:
        """Every remembered computer, online ones first, then the most recently seen."""
        live = self.refresh()
        with self._lock:
            rows = [dict(row) for row in self._load().values()]
        for row in rows:
            row["online"] = row["device_id"] in live
            row["name"] = str(row.get("hostname") or "") or "Computer"
            row["last_seen"] = _iso(row.get("last_seen"))
            row.pop("first_seen", None)
        rows.sort(key=lambda r: (not r["online"], -_epoch(r.get("last_seen"))))
        return rows

    def forget(self, device_id: str) -> bool:
        with self._lock:
            kept = self._load()
            if kept.pop(device_id, None) is None:
                return False
            self._save(kept)
            return True

    # ---- background ---------------------------------------------------------

    def start(self) -> None:
        """Look every ``POLL_S`` seconds from a daemon thread (once per process)."""
        with self._lock:
            if self._thread is not None:
                return
            self._thread = threading.Thread(target=self._run, name="vixi-paired-computers", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while True:
            try:
                self.refresh()
            except Exception:
                logger.debug("vixi machines: refresh failed", exc_info=True)
            time.sleep(POLL_S)


def _facts(row: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in row.items() if key != "last_seen"}


def _iso(epoch: Any) -> Optional[str]:
    try:
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(epoch)))
    except (TypeError, ValueError):
        return None


def _epoch(iso: Optional[str]) -> float:
    if not iso:
        return 0.0
    try:
        return float(calendar.timegm(time.strptime(iso, "%Y-%m-%dT%H:%M:%SZ")))
    except ValueError:
        return 0.0


COMPUTERS = PairedComputers()
