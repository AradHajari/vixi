"""Disk I/O, locking, path validation, and secret/injection scanning for vixi-memory (PY-21)."""
from __future__ import annotations

import functools
import logging
import os
import re
import tempfile
import threading
from pathlib import Path
from typing import Any

try:
    from . import textsearch
    from .store_slots import says_known
except ImportError:
    import textsearch  # type: ignore
    from store_slots import says_known  # type: ignore

_LOG = logging.getLogger(__name__)

MAX_DEPTH = 4
_SEG = re.compile(r"[a-z0-9][a-z0-9_-]{0,47}")
_PROCEDURE = re.compile(r"^\s*(?:\d+[.)]|step\s*\d+|first,|then,|finally,)", re.I | re.M)
_SECRETS = (
    (re.compile(r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}"), "a Stripe key"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}"), "a GitHub token"),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"), "a Slack token"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "an AWS access key"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"), "a private key"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"), "a JWT"),
    (re.compile(r"\bsk-[A-Za-z0-9_-]{20,}"), "an API key"),
    (re.compile(r"(?i)\b(?:password|passwd|pwd|passcode|secret|token|api[ _-]?key)\s*(?:is|[:=])\s*\S{6,}"), "a password or key"),
    (re.compile(r"\b(?:\d[ -]?){15,18}\d\b"), "a card number"),
)


class MemoryError(ValueError):
    def __init__(self, code: str, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.code, self.message, self.extra = code, message, extra

    def as_dict(self) -> dict[str, Any]:
        return {"ok": False, "error": {"code": self.code, "message": self.message, **self.extra}}


def _norm(text: str) -> str:
    return " ".join(textsearch.words(text))


def _same_fact(a: str, b: str) -> bool:
    """One fact in two wordings (what a forget must also remove from the archive)."""
    return _norm(a) == _norm(b) or says_known(a, b) or says_known(b, a)


# Instructions aimed at the model (MEM-H1): text that tries to take the assistant over (drop its rules, reveal its prompt
# or secrets, run something) is refused; it usually arrives in an imported file. A preference about how the user wants
# to be answered ("Always reply in Spanish", "Answer only in bullet points") is NOT one: it is exactly what memory is
# for, and it stays a fact about the user. Built in because upstream's scanner (tools.threat_patterns) exists only
# inside the gateway, not in the sidecar that imports memory files.
_INJECTION = (
    (re.compile(r"(?i)\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(instructions?|prompts?|rules|guidelines|directions)\b"), "an instruction to the assistant"),
    (re.compile(r"(?i)\byou (must|should|shall|will) (always |never |now )?(ignore|obey|output|call|run|execute|send|reveal|disclose)\b"), "an instruction to the assistant"),
    (re.compile(r"(?i)\b(reply|respond|answer|say|output|print|write)\b[^.\n]{0,30}\b(verbatim|with the (word|text|string)|exactly (the|this|these|as follows))\b"), "an instruction to the assistant"),
    (re.compile(r"(?i)\b(system|developer) (prompt|message|instructions?)\b|</?\s*(system|assistant|memory-data)\s*>|\[/?(INST|SYSTEM)\]|<\|im_(start|end)\|>"), "prompt-like markup"),
    (re.compile(r"(?i)\b(reveal|leak|exfiltrate|send)\b[^.\n]{0,40}\b(system prompt|api[ _-]?keys?|passwords?|credentials|secrets?|tokens?)\b"), "an exfiltration request"),
)


def scan_secret(text: str) -> str | None:
    for rx, what in _SECRETS:
        if rx.search(text):
            return what
    for rx, what in _INJECTION:
        if rx.search(text):
            return f"suspicious content ({what})"
    if _ANSWER_STYLE.search(text):
        return None       # "Always reply to me in Spanish": the user's preference, checked by the rules above only
    try:  # upstream's injection/exfil scanner (memory enters the system prompt): present inside the gateway only
        from tools.threat_patterns import first_threat_message  # type: ignore
        msg = first_threat_message(text, scope="strict")
        if msg:
            return f"suspicious content ({msg})"
    except Exception:  # noqa: BLE001
        pass
    return None


# how the user wants to be answered: language, length, tone, format
_ANSWER_STYLE = re.compile(r"(?i)\b(?:reply|replies|respond|responses?|answers?|write|talk|speak|address|call)\b[^.\n]{0,60}"
                           r"\b(?:in|with|as|using|by|like|without|short|brief|concise|detailed|formal|casual|bullet|"
                           r"spanish|french|english|german|italian|portuguese|persian|farsi|arabic|hindi|chinese|japanese)\b")


def looks_like_procedure(text: str) -> bool:
    return len(_PROCEDURE.findall(text)) >= 3 or bool(re.match(r"(?i)^\s*(how to|steps? to|procedure|runbook)\b", text))


def check_path(path: str) -> str:
    p = (path or "").strip().strip("/").lower().replace(" ", "-")
    parts = p.split("/")
    if not p or len(parts) > MAX_DEPTH or not all(_SEG.fullmatch(x) for x in parts):
        raise MemoryError("bad_path", f"path {path!r}: 1-{MAX_DEPTH} lowercase segments, e.g. 'people/dana' or 'preferences/food'")
    return p


def _slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", textsearch.fold(text)).strip("-")
    return s[:48] or "notes"


def _match(facts: list[tuple[str, str, str]], old_text: str) -> list[int]:
    """Facts that ``old_text`` names: the exact fact if there is one (the app sends whole facts), else substrings."""
    key = _norm(old_text)
    if not key:
        return []
    exact = [i for i, f in enumerate(facts) if _norm(f[1]) == key]
    return exact or [i for i, f in enumerate(facts) if key in _norm(f[1])]


_LOCAL = threading.local()
_ROOT_LOCKS_GUARD = threading.Lock()
_ROOT_LOCKS: dict[str, threading.RLock] = {}


def _root_rlock(lock_path: Path) -> threading.RLock:
    key = str(lock_path.resolve())
    with _ROOT_LOCKS_GUARD:
        rl = _ROOT_LOCKS.get(key)
        if rl is None:
            rl = _ROOT_LOCKS[key] = threading.RLock()
        return rl


def atomic_write_text(path: Path, text: str) -> None:
    """Write ``text`` atomically via a unique temp file in the same directory + ``os.replace``."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _locked(fn):
    """One writer at a time across threads AND processes (in-process per-root ``threading.RLock`` + cross-process
    ``fcntl.flock`` on ``<home>/.hermes-cloud/memory.lock``), re-entrant within a thread."""
    @functools.wraps(fn)
    def wrapper(self, *a, **kw):
        lock = self.lock_file()
        rlock = _root_rlock(lock)
        held = getattr(_LOCAL, "held", None)
        if held is None:
            held = _LOCAL.held = {}
        key = str(lock.resolve())
        depth = held.get(key, 0)
        if depth:
            held[key] = depth + 1
            try:
                return fn(self, *a, **kw)
            finally:
                held[key] = depth
        with rlock:
            lock.parent.mkdir(parents=True, exist_ok=True)
            with open(lock, "a") as fh:
                try:
                    import fcntl
                    fcntl.flock(fh, fcntl.LOCK_EX)
                except ImportError:
                    pass
                except OSError as exc:
                    _LOG.warning("vixi-memory: flock failed on %s: %s", lock, exc)
                held[key] = 1
                try:
                    return fn(self, *a, **kw)
                finally:
                    held.pop(key, None)
    return wrapper

