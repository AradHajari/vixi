"""Wiring shared by the agent tools and the dashboard routes: settings, database, services.

Everything is resolved per call for the active profile (one process can serve several profiles):
the database is cached per Hermes home, settings are read from that profile's config.
"""

from __future__ import annotations

import logging
import sqlite3
import threading
from datetime import UTC, datetime, tzinfo
from pathlib import Path
from typing import Any, Callable, Optional

from .calendars.service import CalendarService
from .connectors import PLUGIN_KEY, Connectors
from .db import open_db
from .tasks.store import TaskStore
from .timeutil import parse_hhmm, user_tz

logger = logging.getLogger(__name__)

DEFAULTS: dict[str, Any] = {
    "confirm_calendar_changes": True, "default_calendar": "", "working_hours": "09:00-18:00",
    "task_sync": "none", "task_reminders": True, "reminder_deliver": "local", "reminder_push": False,
    "reminder_time": "09:00",
    "weather_location": "", "brief_mail": True,
}


def read_setting(key: str, default: Any = None) -> Any:
    """``plugins.entries.vixi-planner.settings.<key>`` of the active profile, else the default."""
    fallback = DEFAULTS.get(key, default) if default is None else default
    try:
        from hermes_cli.config import load_config_readonly
        config = load_config_readonly()
    except (ImportError, OSError, ValueError):
        logger.debug("vixi-planner: config unreadable; %s uses its default", key, exc_info=True)
        return fallback
    node: Any = config
    for part in ("plugins", "entries", PLUGIN_KEY, "settings"):
        node = node.get(part) if isinstance(node, dict) else None
    if isinstance(node, dict) and node.get(key) is not None:
        return node[key]
    return fallback


_dbs: dict[str, sqlite3.Connection] = {}
_dbs_lock = threading.Lock()


def _home_key() -> str:
    try:
        from hermes_constants import get_hermes_home, hermes_home_key
        return str(hermes_home_key(get_hermes_home()))
    except (ImportError, OSError, ValueError):  # outside a Hermes install (tests, a bare script)
        return "default"


class Planner:
    """Factory for the services, with injectable parts for tests."""

    def __init__(self, *, connectors: Optional[Connectors] = None, db_path: Optional[Path] = None,
                 tz: Optional[tzinfo] = None, settings: Optional[Callable[[str, Any], Any]] = None,
                 clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self._connectors = connectors
        self._db_path = db_path
        self._tz = tz
        self.setting = settings or read_setting
        self.clock = clock

    @property
    def connectors(self) -> Connectors:
        if self._connectors is None:
            self._connectors = Connectors()
        return self._connectors

    @property
    def tz(self) -> tzinfo:
        return self._tz or user_tz()

    def db(self) -> sqlite3.Connection:
        key = str(self._db_path) if self._db_path else _home_key()
        with _dbs_lock:
            conn = _dbs.get(key)
            if conn is None:
                conn = _dbs[key] = open_db(self._db_path)
            return conn

    def calendar(self) -> CalendarService:
        return CalendarService(self.connectors, self.db(), self.tz, settings=self.setting, clock=self.clock)

    def tasks(self) -> TaskStore:
        from datetime import time
        return TaskStore(self.db(), self.tz, clock=self.clock,
                         reminder_time=parse_hhmm(str(self.setting("reminder_time", "09:00")), time(9)))

    def now(self) -> datetime:
        return self.clock().astimezone(self.tz)


def close_all() -> None:
    with _dbs_lock:
        for conn in _dbs.values():
            try:
                conn.close()
            except sqlite3.Error:
                logger.debug("vixi-planner: closing a database failed", exc_info=True)
        _dbs.clear()
