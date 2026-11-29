"""Skill usage as memory: the capability tree learns which skills the user's work needs, the way the memory tree does
(plugins/vixi-memory/graph.py and tiering.py, same formulas).

* **Usage** (``skill-usage.json``): per leaf the number of times it was opened (``n``), the last day, its stability ``s``
  in days (a spaced use strengthens more than a repeat while still fresh: ``s *= 1 + GAIN * (1 - R)``,
  ``R = exp(-idle/s)``) and how often it was pre-opened (``pre``).
* **Co-usage** (``skill-graph.json``, a Graph): leaves opened in the same session are linked (Hebbian, saturating,
  spaced use counts more) and a leaf just used primes the leaves linked to it for the next turns.
* **Priority**: ``multiplier(path)`` = 1 + USE_GAIN * strength + PRIME_GAIN * priming, at most MAX_MULT. Search multiplies
  a leaf's score by it, so a skill used often, lately, or together with the one in use wins near ties and clears the
  pre-open floors a little sooner. A skill that is never used keeps multiplier 1: unused skills fade in ranking relative
  to the used ones but are never removed or penalised, and the prompt index stays bounded.

Files live in ``<HERMES_HOME>/.hermes-cloud`` (outside the skills tree, whose directory mtimes drive its rebuild).
"""
from __future__ import annotations

import importlib.util
import json
import logging
import math
import os
import sys
import threading
import time
from collections import OrderedDict
from datetime import date
from pathlib import Path
from typing import Any

USE_GAIN = 0.12
PRIME_GAIN = 0.08
MAX_MULT = 1.2
SPACING_GAIN = 1.0
STAB0 = 14.0                # days: a skill is remembered about two weeks after its first use
STAB_MAX = 720.0
USES_FOR_FULL = 20          # strength saturates at this many uses (log scale)
SESSIONS_MAX = 64
USAGE_MAX = 1500            # leaves tracked; the least recently used are forgotten past this (their skills stay)
LINK_LAST = 3               # co-usage links to the last few leaves opened in the session
log = logging.getLogger(__name__)
_lock = threading.RLock()
_graph_mod: Any = None
_sessions: "OrderedDict[str, list[str]]" = OrderedDict()
_state: dict[str, Any] = {"home": None, "stats": {}, "mtime": -1, "graph": None}


_SHIPPED_REL = "images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory"
_warned: set[str] = set()


def _warn_once(key: str, msg: str, exc: BaseException | None = None) -> None:
    """Log a problem once per process (usage is a hint, but a silent failure forever hides a broken install)."""
    if key in _warned:
        return
    _warned.add(key)
    log.warning("skill_usage: %s", msg, exc_info=exc)


def _candidates() -> list[Path]:
    out: list[Path] = []
    env = os.environ.get("HERMES_CLOUD_MEMORY_PLUGIN")
    if env:
        out.append(Path(env))
    out.append(Path(os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud")) / "plugins/vixi-memory")
    try:
        parents = Path(__file__).resolve().parents  # shallow at the deployed path (/opt/hermes-cloud/plugin/): guard it
        if len(parents) > 4:
            out.append(parents[4] / _SHIPPED_REL)
        out.append(parents[1] / "plugins" / "vixi-memory")  # sibling layout: <root>/plugin/ next to <root>/plugins/
    except (IndexError, OSError):
        pass
    return out


def _graph():
    global _graph_mod
    if _graph_mod is None:
        for c in _candidates():
            if (c / "graph.py").is_file():
                spec = importlib.util.spec_from_file_location("vixi_memory_graph", c / "graph.py")
                mod = importlib.util.module_from_spec(spec)
                sys.modules["vixi_memory_graph"] = mod
                spec.loader.exec_module(mod)
                _graph_mod = mod
                break
        else:
            raise RuntimeError("vixi-memory graph.py not found in " + ", ".join(str(c) for c in _candidates()))
    return _graph_mod


def _dir() -> Path:
    home = os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes")
    return Path(home) / ".hermes-cloud"


def _load() -> tuple[dict[str, list], Any]:
    d = _dir()
    if _state["home"] != d:
        _state.update(home=d, stats={}, mtime=-1, graph=None)
    f = d / "skill-usage.json"
    try:
        m = f.stat().st_mtime_ns
        if m != _state["mtime"]:
            _state["stats"] = json.loads(f.read_text(encoding="utf-8"))
            _state["mtime"] = m
    except (OSError, ValueError):
        if _state["mtime"] != -1:
            _state["stats"], _state["mtime"] = {}, -1
    if _state["graph"] is None:
        _state["graph"] = _graph().Graph(d / "skill-graph.json")
    else:
        _state["graph"].load()
    return _state["stats"], _state["graph"]


def _save(stats: dict) -> None:
    d = _dir()
    d.mkdir(parents=True, exist_ok=True)
    f = d / "skill-usage.json"
    tmp = f.with_name(f.name + ".tmp")
    tmp.write_text(json.dumps(stats, separators=(",", ":"), sort_keys=True), encoding="utf-8")
    os.replace(tmp, f)
    _state["mtime"] = f.stat().st_mtime_ns


def _ord(today: str | None) -> int:
    return (date.fromisoformat(today) if today else date.today()).toordinal()


def _retrievability(row: list, now: int) -> float:
    return math.exp(-max(0, now - row[1]) / (row[2] or STAB0))


def record(path: str, session_id: str = "", via: str = "find", today: str | None = None) -> None:
    """The leaf ``path`` was opened (``via``: find, preopen). Never raises."""
    try:
        with _lock:
            stats, g = _load()
            now = _ord(today)
            row = stats.get(path)
            if row is None:
                row = stats[path] = [0, now, STAB0, 0]
            elif row[1] != now or row[0] == 0:
                row[2] = round(min(STAB_MAX, (row[2] or STAB0) * (1.0 + SPACING_GAIN * (1.0 - _retrievability(row, now)))), 2)
            row[0] += 1
            row[1] = now
            if via == "preopen":
                row[3] += 1
            sid = session_id or "-"
            prev = [p for p in _sessions.get(sid, []) if p != path][-LINK_LAST:]
            for p in prev:
                g.strengthen(path, p, today)
            _sessions[sid] = (_sessions.get(sid, []) + [path])[-8:]
            _sessions.move_to_end(sid)
            while len(_sessions) > SESSIONS_MAX:
                _sessions.popitem(last=False)
            if len(stats) > USAGE_MAX:
                for p in sorted(stats, key=lambda k: (stats[k][1], k))[:len(stats) - USAGE_MAX]:
                    del stats[p]
            g.prime([path], session_id or "-")
            g.dirty = True
            if len(g.edges) > _graph().MAX_EDGES:
                g.prune(today=today)
            g.save()
            _save(stats)
    except Exception as e:  # noqa: BLE001 - usage is a hint, never a failure, but the first failure is logged
        _warn_once("record", f"record({path!r}) failed: {type(e).__name__}: {e}", e)


def strength(path: str, today: str | None = None) -> float:
    """0..1: how much this skill is used (log of the count) and how fresh the memory of it is."""
    stats, _ = _load()
    row = stats.get(path)
    if not row:
        return 0.0
    return min(1.0, math.log1p(row[0]) / math.log1p(USES_FOR_FULL)) * _retrievability(row, _ord(today))


def priming(path: str, session_id: str = "", today: str | None = None) -> float:
    """0..1: how strongly the skills used just now (working memory) and in this session point at ``path``."""
    _, g = _load()
    best = 0.0
    wm = g.wm.get(session_id or "-", {})      # this chat's working memory only
    for p in set(wm) | set(_sessions.get(session_id or "-", [])):
        if p != path:
            best = max(best, g.weight(p, path, today) * (wm.get(p, 0.0) or 0.5))
    return min(1.0, best)


def multipliers(session_id: str = "", today: str | None = None) -> dict[str, float]:
    """{leaf path: priority multiplier} for every leaf the usage or working memory knows (all others: 1.0). Never raises."""
    try:
        stats, g = _load()
        if not stats:
            return {}
        paths = set(stats) | {x for k in g.edges for x in k.split("|")}
        return {p: min(MAX_MULT, 1.0 + USE_GAIN * strength(p, today) + PRIME_GAIN * priming(p, session_id, today)) for p in sorted(paths)}
    except Exception:  # noqa: BLE001
        return {}


def multiplier(path: str, session_id: str = "", today: str | None = None) -> float:
    return multipliers(session_id, today).get(path, 1.0)


def info(path: str, today: str | None = None) -> dict[str, Any]:
    """What the 'What Vixi knows' page shows about a skill: usage count, last used, preopened, strongest links. Never raises."""
    try:
        stats, g = _load()
        row = stats.get(path)
        links = [(p, round(w, 3)) for p, w in g.neighbors(path, today) if p in stats][:3]
        return {"usage_count": row[0] if row else 0,
                "last_used": date.fromordinal(row[1]).isoformat() if row else "",
                "preopened": row[3] if row else 0,
                "strength": round(strength(path, today), 3),
                "linked": [{"path": p, "weight": w} for p, w in links]}
    except Exception:  # noqa: BLE001
        return {"usage_count": 0, "last_used": "", "preopened": 0, "strength": 0.0, "linked": []}


def reset_for_tests(home: Path | None = None) -> None:
    _warned.clear()
    with _lock:
        _sessions.clear()
        _state.update(home=None, stats={}, mtime=-1, graph=None)
