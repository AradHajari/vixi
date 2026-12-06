"""Vixi brand for log text people read: Python log lines and a detached gateway's stdio log.

Two chokepoints, both installed from the end of ``hermes_logging`` (vixi/UPSTREAM-EDITS.md):

- ``branding_log_records`` wraps ``hermes_logging.display_record``, which every Hermes log format calls
  (``RedactingFormatter`` for agent.log, errors.log, gateway.log, gui.log and the stderr handlers;
  ``DisplayNameFormatter`` for the plugin host and MCP children). Only the formatted message changes, on
  a copy: the record itself, its logger name, level, stamp and exception text are untouched, so filters,
  other handlers (pytest's caplog, gateway health) and ``hermes logs`` (which parses stamp, level and
  logger name) see what upstream wrote.
- ``branding_stdio_write`` wraps ``_RedactingStdio.write``: a detached gateway's stdout/stderr is
  ``logs/gateway-stdio.log`` (the startup banner, status lines). Interactive stdio is not wrapped.

The rules are the Python copy rules plus the ``logs`` groups of vixi/brand/copy-rules.json: the product
name and command examples, the ``[hermes]`` tag, and a bare "Nous" said as "Nous Portal". Identifiers,
paths, env var names and lowercase ``hermes`` outside a command example never match.
"""

from __future__ import annotations

import copy
import logging
from collections.abc import Callable
from functools import wraps
from typing import Any

from vixi.backend.brand import LOG_SCOPES, rebrand_text


def rebrand_log_text(text: str) -> str:
    """Brand one piece of log text. Cheap when there is nothing to do: two substring checks."""
    if "ermes" not in text and "Nous" not in text:
        return text
    return rebrand_text(text, scopes=LOG_SCOPES)


def branding_log_records(display_record: Callable[[logging.LogRecord], logging.LogRecord]):
    """Wrap ``hermes_logging.display_record`` so the record a log format prints carries a branded message."""

    @wraps(display_record)
    def wrapper(record: logging.LogRecord) -> logging.LogRecord:
        shown = display_record(record)
        message = shown.__dict__.get("message")
        if not isinstance(message, str):
            return shown
        branded = rebrand_log_text(message)
        if branded == message:
            return shown
        if shown is record:
            shown = copy.copy(record)
        shown.message = branded
        return shown

    return wrapper


def branding_stdio_write(write: Callable[[Any, Any], Any]):
    """Wrap a text stream proxy's ``write`` (``hermes_logging._RedactingStdio``) so what it persists is branded.

    ``print`` hands each argument over whole, so a word is never split across writes; a box row keeps its
    width (vixi.backend.brand)."""

    @wraps(write)
    def wrapper(self: Any, text: Any) -> Any:
        return write(self, rebrand_log_text(text) if isinstance(text, str) else text)

    return wrapper
