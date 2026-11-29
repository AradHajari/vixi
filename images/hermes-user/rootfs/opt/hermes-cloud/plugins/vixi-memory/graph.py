"""The association graph of memory: learned links between memories that get stronger with use, and spreading
activation over them. Pure Python, stdlib only; the store (store.py) owns the file and tells it what was co-active.

Nodes are strings: ``f:<8 hex>`` a fact (hash of node path + normalised text) and ``h:<path>`` a hub (a memory node:
``h:people/maria``). Two kinds of edges:

* structural (never stored, always consistent with the files, so migration is free and idempotent): a fact belongs to its
  hub (weight MEMBER) and a fact that names a person belongs to that person's hub too (weight MENTION);
* learned (stored in ``<home>/.hermes-cloud/memory-graph.json``): ``a|b -> [w, last_day, events, floor]``.

Learning (Hebbian, long-term potentiation with saturation and the spacing effect)::

    w' = w + ETA * (1 - w) * spacing        spacing = 1 if the last co-activation was >= 1 day ago, MASSED if the same day
    1 event .20, 2 spaced .36, 3 spaced .49, 4 .59 ...  (saturates at 1; massed repeats add 35 %)

Decay (synaptic): ``w(t) = floor + (w - floor) * 0.5 ** (idle_days / HALF_LIFE)``; the floor is 0 for a plain link,
FLOOR_LONG when both memories are long-term, FLOOR_USER when the user wrote or confirmed one of them (a stronger floor:
those links never fade away). Links under PRUNE_BELOW are dropped in consolidation; at most MAX_EDGES are kept
(the weakest go first).

Spreading activation: seeds {id: a0 in 0..1} (the query's matches plus the working-memory priming) spread MAX_HOPS hops
along the strongest FANOUT links of each node with DECAY per hop (noisy-or accumulation, so a node reached by two paths
is stronger than by one); a node must be ``allowed`` (the store refuses sensitive, expired and other-tier-blocked facts,
so activation never travels through or into them). The result keeps the path that gave each node its activation.

Working memory: per chat (``session``), the WM_SLOTS most recently active nodes, each with a priming value that decays
WM_DECAY per turn. Priming boosts a node a request already reached (x1 + WM_GAIN * priming); it never retrieves anything
by itself, and one chat never primes another (the last WM_SESSIONS chats are kept).

Usage: ``used`` {fact id: the last day it was selected into a prompt}. Kept here, not in the fact's own line, so that
reading a memory never rewrites the memory files (no reindex after every turn, no race with an edit in the app).
Deterministic throughout: ties break on the node id.
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from datetime import date
from pathlib import Path
from typing import Callable, Iterable

ETA = 0.20
MASSED = 0.35
HALF_LIFE = 60.0            # days of idleness per halving of a link's learned part
FLOOR_LONG = 0.08
FLOOR_USER = 0.15
PRUNE_BELOW = 0.03
MAX_EDGES = 2500
MEMBER = 0.7                # fact <-> its hub
MENTION = 0.8               # fact <-> the hub of a person it names
DECAY = 0.6                 # per hop between facts
HUB_DECAY = 0.85            # a hub only relays: fact -> its node -> a sibling fact is one hop
MAX_HOPS = 2
FANOUT = 6
MIN_ACT = 0.05
WM_SLOTS = 5
WM_DECAY = 0.6
WM_GAIN = 0.35              # priming adds this much (times its value) to a node's seed activation
WM_SESSIONS = 24            # chats whose working memory is kept


def fid(node: str, fact: str) -> str:
    return "f:" + hashlib.sha1(f"{node}\x00{' '.join((fact or '').lower().split())}".encode()).hexdigest()[:8]


def hid(node: str) -> str:
    return "h:" + node


def _key(a: str, b: str) -> str:
    return f"{a}|{b}" if a <= b else f"{b}|{a}"


def _ord(today: str | None = None) -> int:
    return (date.fromisoformat(today) if today else date.today()).toordinal()


class Graph:
    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self.edges: dict[str, list] = {}     # key -> [w, last_ordinal, events, floor]
        self.wm: dict[str, dict[str, float]] = {}   # session -> {node: priming}
        self.used: dict[str, int] = {}              # fact node id -> ordinal of the last day it was used
        self.slept = ""
        self.built = False
        self._mtime = -1
        self.dirty = False
        self.rev = 0              # bumped on every change (callers cache derived tables by it)
        self.load()

    # ------------------------------------------------------------------ persistence
    def load(self) -> None:
        try:
            m = self.path.stat().st_mtime_ns
        except OSError:
            self._mtime = -1
            return
        if m == self._mtime:
            return
        try:
            d = json.loads(self.path.read_text(encoding="utf-8"))
            self.edges = {k: list(v) for k, v in (d.get("e") or {}).items()}
            wm = d.get("wm") or {}
            # v1 kept one working memory for every chat ({node: value}); it is not carried over
            self.wm = {s_: {k: float(v) for k, v in m.items()} for s_, m in wm.items() if isinstance(m, dict)}
            self.used = {k: int(v) for k, v in (d.get("u") or {}).items()}
            self.slept, self.built = d.get("slept") or "", bool(d.get("built"))
        except (OSError, ValueError, TypeError):
            self.edges, self.wm, self.used = {}, {}, {}
        self._mtime = m
        self.dirty = False
        self.rev += 1

    def save(self) -> None:
        if not self.dirty:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps({"v": 2, "e": {k: [round(v[0], 4), *v[1:]] for k, v in sorted(self.edges.items())},
                              "wm": {s_: {k: round(v, 3) for k, v in sorted(m.items())} for s_, m in self.wm.items()},
                              "u": dict(sorted(self.used.items())),
                              "slept": self.slept, "built": self.built}, separators=(",", ":"))
        fd, tmp_name = tempfile.mkstemp(dir=self.path.parent, prefix=f".{self.path.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(payload)
            os.replace(tmp_name, self.path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        self._mtime = self.path.stat().st_mtime_ns
        self.dirty = False

    # ------------------------------------------------------------------ learning and decay
    def weight(self, a: str, b: str, today: str | None = None) -> float:
        e = self.edges.get(_key(a, b))
        return self._eff(e, _ord(today)) if e else 0.0

    @staticmethod
    def _eff(e: list, now: int) -> float:
        w, last, _, floor = e[0], e[1], e[2], e[3]
        idle = max(0, now - last)
        return floor + max(0.0, w - floor) * 0.5 ** (idle / HALF_LIFE)

    def strengthen(self, a: str, b: str, today: str | None = None, floor: float = 0.0, eta: float = ETA) -> float:
        """One co-activation of a and b. Returns the new weight."""
        if a == b:
            return 0.0
        now, k = _ord(today), _key(a, b)
        e = self.edges.get(k)
        if e is None:
            e = self.edges[k] = [0.0, now, 0, 0.0]
        w = self._eff(e, now)
        spacing = 1.0 if now - e[1] >= 1 or e[2] == 0 else MASSED
        e[0] = min(1.0, w + eta * (1.0 - w) * spacing)
        e[1], e[2], e[3] = now, e[2] + 1, max(e[3], floor)
        self.dirty = True
        self.rev += 1
        return e[0]

    def neighbors(self, node: str, today: str | None = None) -> list[tuple[str, float]]:
        """Learned links of ``node`` (decayed to today), strongest first."""
        now = _ord(today)
        out = []
        for k, e in self.edges.items():
            a, b = k.split("|", 1)
            if node == a or node == b:
                out.append((b if node == a else a, self._eff(e, now)))
        return sorted(out, key=lambda x: (-x[1], x[0]))

    def adjacency(self, today: str | None = None) -> dict[str, list[tuple[str, float]]]:
        now = _ord(today)
        adj: dict[str, list[tuple[str, float]]] = {}
        for k, e in self.edges.items():
            a, b = k.split("|", 1)
            w = self._eff(e, now)
            adj.setdefault(a, []).append((b, w))
            adj.setdefault(b, []).append((a, w))
        for v in adj.values():
            v.sort(key=lambda x: (-x[1], x[0]))
        return adj

    def table(self, today: str | None = None) -> dict[str, tuple[int, float, int]]:
        """{node: (degree, strongest decayed weight, last co-activation ordinal)} for every node with a learned link; one pass."""
        now = _ord(today)
        out: dict[str, tuple[int, float, int]] = {}
        for k, e in self.edges.items():
            w = self._eff(e, now)
            for node in k.split("|"):
                d, best, last = out.get(node, (0, 0.0, 0))
                out[node] = (d + 1, max(best, w), max(last, e[1]))
        return out

    def prune(self, alive: Callable[[str], bool] | None = None, today: str | None = None) -> int:
        """Drop dead links (an endpoint is gone, or the weight faded under PRUNE_BELOW) and the weakest beyond MAX_EDGES."""
        now, n0 = _ord(today), len(self.edges)
        for k in list(self.edges):
            a, b = k.split("|", 1)
            if self._eff(self.edges[k], now) < PRUNE_BELOW or (alive and not (alive(a) and alive(b))):
                del self.edges[k]
        if len(self.edges) > MAX_EDGES:
            keep = sorted(self.edges, key=lambda k: (-self._eff(self.edges[k], now), k))[:MAX_EDGES]
            self.edges = {k: self.edges[k] for k in keep}
        if alive:
            for k in [k for k in self.used if not alive(k)]:
                del self.used[k]
                self.dirty = True
        if len(self.edges) != n0:
            self.dirty = True
            self.rev += 1
        return n0 - len(self.edges)

    def forget(self, node: str) -> None:
        for k in [k for k in self.edges if node in k.split("|")]:
            del self.edges[k]
            self.dirty = True
            self.rev += 1
        for m in self.wm.values():
            if m.pop(node, None) is not None:
                self.dirty = True
        if self.used.pop(node, None) is not None:
            self.dirty = True

    # ------------------------------------------------------------------ usage
    def touch(self, ids: Iterable[str], today: str | None = None) -> list[str]:
        """These facts were selected into a prompt today. Returns the ids whose day changed."""
        now, out = _ord(today), []
        for i in ids:
            if self.used.get(i) != now:
                self.used[i] = now
                out.append(i)
        if out:
            self.dirty = True
        return out

    def used_day(self, node: str) -> str:
        o = self.used.get(node)
        return date.fromordinal(o).isoformat() if o else ""

    # ------------------------------------------------------------------ working memory
    def prime(self, ids: Iterable[str], session: str = "") -> None:
        """A turn of chat ``session`` ended: everything primed in it fades one step; the nodes active in the turn enter
        at full priming (<= WM_SLOTS)."""
        cur = self.wm.get(session, {})
        wm = {k: v * WM_DECAY for k, v in cur.items() if v * WM_DECAY >= 0.1}
        for i in ids:
            wm[i] = 1.0
        keep = sorted(wm, key=lambda k: (-wm[k], k))[:WM_SLOTS]
        wm = {k: wm[k] for k in keep}
        if wm != cur:
            self.wm.pop(session, None)
            if wm:
                self.wm[session] = wm          # most recent chat last
            while len(self.wm) > WM_SESSIONS:
                self.wm.pop(next(iter(self.wm)))
            self.dirty = True

    # ------------------------------------------------------------------ spreading activation
    def spread(self, seeds: dict[str, float], structural: Callable[[str], list[tuple[str, float]]],
               allowed: Callable[[str], bool], today: str | None = None, hops: int = MAX_HOPS,
               session: str = "") -> dict[str, tuple[float, list[str]]]:
        """{node: (activation, path from a seed)} for every node reached (seeds included). ``structural(node)`` gives the
        implicit links; learned links come from this graph. Nodes the store does not ``allow`` neither receive nor pass on
        activation (seeds are the query's own matches and are always kept)."""
        adj = self.adjacency(today)
        act = {k: v for k, v in seeds.items() if v > 0}
        via: dict[str, list[str]] = {k: [k] for k in act}
        frontier = dict(act)
        for _ in range(hops):
            new: dict[str, float] = {}
            for node in sorted(frontier):
                a = frontier[node]
                links = sorted(structural(node) + adj.get(node, []), key=lambda x: (-x[1], x[0]))[:FANOUT]
                for nb, w in links:
                    if not allowed(nb):
                        continue
                    v = a * w * (HUB_DECAY if node.startswith("h:") else DECAY)
                    if v < MIN_ACT:
                        continue
                    old = act.get(nb, 0.0)
                    act[nb] = 1.0 - (1.0 - old) * (1.0 - v)
                    if v > new.get(nb, 0.0):
                        new[nb] = v
                    if v >= old:
                        via[nb] = via[node] + [nb]
            frontier = new
            if not frontier:
                break
        # working memory primes, it never retrieves on its own: a node the request reached that was active in the last turns
        # gets a boost, one nothing pointed at gets nothing
        wm = self.wm.get(session, {})
        return {k: (round(min(1.0, v * (1.0 + WM_GAIN * wm.get(k, 0.0))), 4), via[k]) for k, v in act.items()}
