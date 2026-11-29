"""Neuron-like memory on top of the fact tree: association (Hebbian links + spreading activation), consolidation
("sleep") and superseded history. The tree (store.MemoryTree) owns the facts; this module owns what the tree learns about
how they relate and when each was last used, in ``<home>/.hermes-cloud/memory-graph.json`` (graph.py). A fact is known
here by its stable id (tiering.Meta.id), so an edit or a move keeps its links.

* **Association** - ``associate`` seeds activation at the facts a request matched (and at working memory), spreads it over
  structural links (a fact and its node, a fact and the person it names) and learned links (``learn_recall`` strengthens
  facts that were retrieved together, ``learn_write`` facts said together), and returns the strongly connected facts the
  words did not match, at most ASSOC_MAX, ranked by activation. Sensitive and expired facts neither receive nor pass on
  activation.
* **Consolidation** - ``sleep`` (at session start, once a day) replays strongly linked or repeatedly reinforced
  short-term facts into long-term, merges exact repeats in a node (the newest wording wins, the counts add up), moves
  what is no longer current to the archive (expired short-term facts, projects nobody touched for months), turns the
  days facts were used into stability (retrieval practice), strengthens links used often and prunes dead ones. Nothing
  is deleted by it: everything it removes from the live tree is in the archive (archive.py), and what it did is logged.
* **Interference** - a replaced fact goes to the archive (never selected, shown by ``history`` and by search as
  history); forgetting the fact or its node scrubs it there too.
"""
from __future__ import annotations

import json
import logging
import re
import sys
import time
from dataclasses import replace
from datetime import date
from pathlib import Path
from typing import Any

try:
    from . import entities, graph, textsearch, tiering
except ImportError:  # loaded as a top-level module (tests)
    import entities  # type: ignore
    import graph  # type: ignore
    import textsearch  # type: ignore
    import tiering  # type: ignore

logger = logging.getLogger("vixi_memory")

ASSOC_MIN = 0.10          # an associated fact needs this much activation
ASSOC_MAX = 2             # and at most this many come along with a request
ASSOC_REL = 0.30          # ...with at least this share of the best seed's activation (seeds are 1.0)
ASSOC_CHARS = 360         # ...and at most this much text in all
LINK_STRONG = 0.60        # a learned link this strong (>= 4 spaced co-activations) may carry a fact without a named entity
STRICT = True             # the gates below; False = the first release (kept for the offline replay baseline)
LINK_GUARD = True         # no learned links between two different people's facts
SEED_TOP = 4              # the best matches that seed activation / are linked by co-retrieval
SLEEP_PROMOTE_LINK = 0.30 # a short-term fact whose strongest learned link is this strong is replayed into long-term
HISTORY_MAX = 100
HISTORY_DAYS = 90
FREQUENT_EVENTS = 4       # a link co-activated this often gets the long-term floor
WRITE_WINDOW_S = 120
_NAME_TOKEN = re.compile(r"[a-z]+")
_FOR_PERSON = re.compile(r"(?i)\b(?:gift|present|get|buy|bring|surprise|card|message|note|write|send|call|visit|see|host|invite|plan)\b")
_PERSONAL_CONCEPTS = frozenset(("people", "food", "preferences"))


class Assoc:
    def __init__(self, tree: Any) -> None:
        self.tree = tree
        home = tree.root.parent / ".hermes-cloud"
        self.graph = graph.Graph(home / "memory-graph.json")
        self._old_hist = home / "memory-superseded.json"     # the previous release's replaced values: folded into the archive
        self._stamp: Any = None
        self.ids: list[str] = []
        self.ix: dict[str, int] = {}
        self.members: dict[str, list[int]] = {}
        self.mentions: dict[int, list[str]] = {}
        self.mentioned_by: dict[str, list[int]] = {}
        self._recent: list[tuple[str, float, str]] = []     # (fact id, time, source) of this process's latest writes
        self.names: dict[str, str] = {}
        self.holders: dict[str, list[str]] = {}
        self.via: dict[tuple[str, str], list[str]] = {}     # the activation path of the facts the last call brought along

    # ------------------------------------------------------------------ structure (derived from the files each refresh)
    def index(self) -> None:
        t = self.tree
        t._refresh()
        if self._stamp == t._stamp:
            return
        self.graph.load()
        self.ids = ["f:" + m.id for m in t._meta]
        self.ix = {k: i for i, k in enumerate(self.ids)}
        self.members, self.mentions, self.mentioned_by = {}, {}, {}
        for i, (n, _) in enumerate(t._facts):
            self.members.setdefault(n, []).append(i)
        holders: dict[str, list[str]] = {}
        names: dict[str, str] = {}
        self.names, self.holders = names, holders
        people = entities.people_index(t._facts)
        for slug, p in people.items():
            hub = "people/" + slug
            for tok in slug.split("-"):
                names.setdefault(tok, hub)
            for rel in p.rels:
                holders.setdefault(rel, []).append(hub)
        for i, (n, f) in enumerate(t._facts):
            words = set(_NAME_TOKEN.findall(f.lower()))
            hubs = {names[w] for w in words if w in names} | {h[0] for r, h in holders.items() if r in words and len(h) == 1}
            hubs.discard(n)
            if hubs:
                self.mentions[i] = sorted(hubs)
                for h in hubs:
                    self.mentioned_by.setdefault(h, []).append(i)
        self._stamp = t._stamp

    def _factor(self, i: int, today: str) -> float:
        return min(1.0, self.tree._factor(i, today))

    def _structural(self, node: str, today: str):
        if node.startswith("f:"):
            i = self.ix.get(node)
            if i is None:
                return []
            hubs = [self.tree._facts[i][0]] + self.mentions.get(i, [])
            return [("h:" + h, (graph.MEMBER if h == self.tree._facts[i][0] else graph.MENTION)) for h in hubs]
        h = node[2:]
        out = [(self.ids[j], graph.MEMBER * (0.6 + 0.4 * self._factor(j, today))) for j in self.members.get(h, [])]
        out += [(self.ids[j], graph.MENTION * (0.6 + 0.4 * self._factor(j, today))) for j in self.mentioned_by.get(h, [])]
        return out

    def _allowed(self, node: str, today: str) -> bool:
        if node.startswith("h:"):
            return node[2:] in self.members
        i = self.ix.get(node)
        if i is None:
            return False
        m = self.tree._meta[i]
        return m.sens != "s" and not tiering.expired(m, today)

    # ------------------------------------------------------------------ retrieval
    def activate(self, seeds: dict[int, float], today: str, session: str = "") -> dict[int, tuple[float, list[str]]]:
        """{fact index: (activation, path)} for every fact reached from the seed facts (seeds included)."""
        self.index()
        res = self.graph.spread({self.ids[i]: a for i, a in seeds.items()}, lambda n: self._structural(n, today),
                                lambda n: self._allowed(n, today), today, session=session)
        out = {}
        for node, (a, path) in res.items():
            i = self.ix.get(node)
            if i is not None:
                out[i] = (a, path)
        return out

    def resolve(self, query: str) -> set[str]:
        """The people a request names ('Maria', 'Sam') or points at by relation ('my mom' when one person is the mom):
        the people/<slug> hubs it is about."""
        self.index()
        words = _NAME_TOKEN.findall((query or "").lower())
        out = {self.names[w] for w in words if w in self.names}
        for w in words:
            canon = entities._CANON.get(w)
            if canon and len(self.holders.get(canon, [])) == 1:
                out.add(self.holders[canon][0])
        return out

    def _person_hubs(self, i: int) -> set[str]:
        """The people hubs a fact belongs to: its own node when under people/, and the people it names."""
        n = self.tree._facts[i][0]
        return ({n} if n.startswith("people/") else set()) | set(self.mentions.get(i, []))

    def associate(self, hits: list[tuple[int, float]], today: str, query: str = "", intents: frozenset = frozenset(),
                  dense: frozenset = frozenset(), session: str = "") -> list[tuple[int, float, list[str]]]:
        """Facts reached through the links of ``hits`` (index, score), not among them: [(index, activation, path)].

        Gates (STRICT): a fact comes along only when (1) its activation path runs through a person the request names (or
        a learned link of at least LINK_STRONG carries it), (2) it keeps ASSOC_REL of the best seed's activation, (3) it is
        relevant to the request itself: its topic is one the request's intent points at, it shares a content word with
        the request, the dense retriever finds it, or the request asks for something for that person (a gift, a message, a
        visit); and the extras fit ASSOC_MAX facts and ASSOC_CHARS characters."""
        if not hits:
            return []
        top = max(s for _, s in hits) or 1.0
        seeds = {i: min(1.0, s / top) for i, s in hits[:SEED_TOP]}
        act = self.activate(seeds, today, session)
        have = {i for i, _ in hits}
        cand = sorted(((a, i, p) for i, (a, p) in act.items() if i not in have and a >= ASSOC_MIN), key=lambda x: (-x[0], x[1]))
        out, used = [], 0
        named = self.resolve(query) if STRICT else set()
        # a request that names a person none of whose facts the words matched ("Plan a trip to see Priya", the trip fact won):
        # her best facts are candidates, through her hub, and still pass every gate below
        have_hubs = set().union(*(self._person_hubs(i) for i in have)) if have else set()
        for hub in sorted(named - have_hubs):
            best = sorted(self.members.get(hub, []) + self.mentioned_by.get(hub, []), key=lambda j: (-self._factor(j, today), j))[:ASSOC_MAX]
            cand += [(0.6, j, ["h:" + hub, self.ids[j]]) for j in best if j not in have and self._allowed(self.ids[j], today)]
        cand.sort(key=lambda x: (-x[0], x[1]))
        qterms = set(textsearch.analyze(query)) if STRICT else set()
        t = self.tree
        for a, i, p in cand:
            if len(out) >= ASSOC_MAX:
                break
            if STRICT:
                if a < ASSOC_REL:
                    continue
                hubs = {x[2:] for x in p if x.startswith("h:") and x[2:].startswith("people/")}
                strong = len(p) == 2 and self.graph.weight(p[0], p[1], today) >= LINK_STRONG
                if not ((hubs | self._person_hubs(i)) & named or strong):
                    continue
                if not self._relevant(i, qterms, intents, dense, bool(named & (hubs | self._person_hubs(i))), query):
                    continue
                if used + len(t._facts[i][1]) > ASSOC_CHARS:
                    continue
            used += len(t._facts[i][1])
            self.via[t._facts[i]] = p
            out.append((i, a, p))
        return out

    def _relevant(self, i: int, qterms: set, intents: frozenset, dense: frozenset, about_named: bool, query: str) -> bool:
        """Is fact ``i`` relevant to the request itself (not merely connected)?"""
        t = self.tree
        node, fact = t._facts[i]
        if (node, fact) in dense:
            return True
        if intents and (t._concepts[i] & intents):
            return True
        if qterms & set(textsearch.analyze(fact + " " + t._meta[i].gloss)):
            return True
        # "get my mom a gift", "write to Maria", "visit Dad": a request for something for a named person is relevant
        # to what she likes, owns and celebrates
        return about_named and bool(_FOR_PERSON.search(query)) and t._concepts[i] & _PERSONAL_CONCEPTS != frozenset()

    def link_info(self, node: str, fact: str, today: str, indexed: bool = False) -> dict[str, Any]:
        """What the API shows about a fact's connections: how many learned links, the strongest, when last active, the
        facts it is most strongly linked to (never a sensitive one), and its priority (tier, recency, mentions)."""
        if not indexed:      # a caller that lists every fact indexes once (rows)
            self.index()
        key = (self.graph.rev, today, self._stamp)
        if getattr(self, "_tab_key", None) != key:
            # one pass over the edges for every fact of a listing (graph.neighbors scans them all per call: 10,000
            # facts x the edges was most of a GET /memory at scale)
            self._tab, self._adj, self._tab_key = self.graph.table(today), self.graph.adjacency(today), key
        k = self.fid(node, fact)
        deg, best, last = self._tab.get(k, (0, 0.0, 0))
        out = {"degree": deg, "link_strength": round(best, 3), "last_activated": date.fromordinal(last).isoformat() if last else "",
               "linked": []}
        i = self.ix.get(k)
        if i is not None:
            out["strength"] = round(tiering.priority(self.tree._meta[i], 1.0, today), 3)
            if deg:
                out["linked"] = [{"path": self.tree._facts[self.ix[nb]][0], "fact": self.tree._facts[self.ix[nb]][1], "weight": round(w, 3)}
                                 for nb, w in self._adj.get(k, ()) if nb in self.ix
                                 and self.tree._meta[self.ix[nb]].sens != "s"][:3]
        return out

    def fid(self, node: str, fact: str) -> str:
        """The graph id of a stored fact ("" when the tree does not hold it)."""
        i = self.tree._pos.get((node, fact))
        return self.ids[i] if i is not None and i < len(self.ids) else ""

    # ------------------------------------------------------------------ learning
    def _floor(self, i: int, j: int) -> float:
        a, b = self.tree._meta[i], self.tree._meta[j]
        if a.user or b.user:
            return graph.FLOOR_USER
        return graph.FLOOR_LONG if a.tier == "l" and b.tier == "l" else 0.0

    def _person(self, i: int) -> str:
        """The one person a fact is about: its own people/ node, else the single person it names ('' when none or several)."""
        n = self.tree._facts[i][0]
        if n.startswith("people/"):
            return n
        m = self.mentions.get(i) or []
        return m[0] if len(m) == 1 else ""

    def _link(self, i: int, j: int, today: str) -> None:
        a, b = self.tree._meta[i], self.tree._meta[j]
        if a.sens == "s" or b.sens == "s":        # a sensitive memory is never linked into other contexts
            return
        pa, pb = self._person(i), self._person(j)
        if LINK_GUARD and pa and pb and pa != pb:  # two different people are not one context: one query that matched both
            return                                # ("birthday") must not teach that Sam's facts imply Maria's
        self.graph.strengthen(self.ids[i], self.ids[j], today, self._floor(i, j))
        ha, hb = self.tree._facts[i][0], self.tree._facts[j][0]
        if ha != hb:
            self.graph.strengthen(graph.hid(ha), graph.hid(hb), today, self._floor(i, j), eta=graph.ETA / 2)

    def learn_recall(self, used: list[tuple[str, str]], today: str, session: str = "") -> None:
        """Facts selected into one turn are co-active: strengthen their links, note the day they were used and prime
        them in this chat's working memory."""
        self.index()
        every = [self.ix[k] for k in (self.fid(n, f) for n, f in used) if k in self.ix]
        idx = every[:SEED_TOP]
        for a in range(len(idx)):
            for b in range(a + 1, len(idx)):
                self._link(idx[a], idx[b], today)
        self.graph.touch([self.ids[i] for i in every], today)
        self.graph.prime([self.ids[i] for i in idx if self.tree._meta[i].sens != "s"], session)
        self.graph.save()

    def learn_write(self, node: str, fact: str, source: str, today: str) -> None:
        """Facts said together (same session, within WRITE_WINDOW_S) are linked."""
        self.index()
        k = self.fid(node, fact)
        now = time.time()
        self._recent = [r for r in self._recent if now - r[1] <= WRITE_WINDOW_S][-8:]
        i = self.ix.get(k)
        if i is not None and source:
            for rk, _, rs in self._recent[-2:]:
                j = self.ix.get(rk)
                if j is not None and rs == source and j != i:
                    self._link(i, j, today)
        if k:
            self._recent.append((k, now, source))
        self.graph.save()

    # ------------------------------------------------------------------ consolidation ("sleep")
    def due(self, today: str) -> bool:
        self.graph.load()
        return self.graph.slept != today

    def sleep(self, today: str | None = None) -> dict[str, int]:
        """One consolidation pass over the tree (call under the tree lock). Idempotent for a day. Everything it takes
        out of the live tree goes to the archive."""
        t = self.tree
        today = today or tiering.today()
        stats = {"expired": 0, "merged": 0, "promoted": 0, "pruned": 0, "built": 0, "projects": 0, "ids": 0}
        self._fold_old_history(today)
        stats["ids"] = t.materialize()
        stats["expired"] = t.sweep(today)
        stats["merged"] = self._merge_duplicates(today)
        t._refresh()
        stats["projects"] = t.archive_idle_projects(today)
        t.archive.purge(today)
        t._refresh()
        self.index()
        if not self.graph.built:
            stats["built"] = self._build_initial(today)
        adj = self.graph.adjacency(today)
        for n in t.nodes():
            summary, facts = t._load(n)
            changed = False
            for k, (d, f, src) in enumerate(facts):
                plain, m = tiering.unpack(src, f, d, today, n)
                used = self.graph.used_day("f:" + m.id)
                if used > (m.used or ""):      # retrieval practice since the last pass: it strengthens, spaced uses more
                    m = replace(m, stab=tiering.grow(m, used, tiering.RETRIEVAL_GAIN), used=used)
                    facts[k] = (d, f, tiering.pack(plain, m, d))
                    changed = True
                if m.tier != "s" or m.sens == "s" or m.until:
                    continue
                link = max((w for _, w in adj.get("f:" + m.id, [])), default=0.0)
                replay = link >= SLEEP_PROMOTE_LINK and m.n >= 2
                if replay or tiering.promote(m).tier == "l":
                    facts[k] = (d, f, tiering.pack(plain, replace(m, tier="l"), d))
                    changed = True
                    stats["promoted"] += 1
            if changed:
                t._put(n, t.render(n, summary, facts))
        t._refresh()
        self.index()
        for key, e in self.graph.edges.items():       # a link used often becomes durable
            if e[2] >= FREQUENT_EVENTS and e[3] < graph.FLOOR_LONG:
                e[3] = graph.FLOOR_LONG
                self.graph.dirty = True
        stats["pruned"] = self.graph.prune(lambda n: n in self.ix or (n.startswith("h:") and n[2:] in self.members), today)
        self.graph.slept = today
        self.graph.dirty = True
        self.graph.save()
        if any(stats[k] for k in ("expired", "merged", "promoted", "projects")):
            logger.info("vixi-memory sleep %s: %s archived as expired, %s duplicates merged, %s promoted to long-term, "
                        "%s facts of idle projects archived", today, stats["expired"], stats["merged"], stats["promoted"],
                        stats["projects"])
        return stats

    def _fold_old_history(self, today: str) -> None:
        """The previous release kept replaced values in memory-superseded.json, outside the tree (a reset left them
        behind): move them into the archive once."""
        try:
            rows = json.loads(self._old_hist.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        try:
            self.tree.archive.add([{"id": "", "n": r.get("n", ""), "f": r.get("o", ""), "d": r.get("d", today), "src": "",
                                    "why": "replaced", "by": r.get("w", "")} for r in rows if isinstance(r, dict)], today)
            self._old_hist.unlink(missing_ok=True)
        except OSError:
            pass

    def _build_initial(self, today: str) -> int:
        """First run on an account that has facts but no graph: link facts written in the same session on the same day
        (consecutive ones, a few each). Entity links need no building (they are structural). Idempotent."""
        t = self.tree
        n = 0
        by_key: dict[tuple[str, str], list[int]] = {}
        for i, ((_, _), m) in enumerate(zip(t._facts, t._meta)):
            if m.last_session and m.sens != "s":
                by_key.setdefault((m.last_session, m.created), []).append(i)
        for _, idx in sorted(by_key.items()):
            for a, i in enumerate(idx):
                for j in idx[a + 1:a + 3]:
                    self.graph.strengthen(self.ids[i], self.ids[j], today, self._floor(i, j), eta=0.1)
                    n += 1
        self.graph.built = True
        self.graph.dirty = True
        return n

    def _merge_duplicates(self, today: str) -> int:
        """Within a node, facts that say the same thing become one: the newest wording stays, mentions add up."""
        from_store = sys.modules[type(self.tree).__module__]
        merged = 0
        dropped: list[dict] = []
        for node in self.tree.nodes():
            summary, facts = self.tree._load(node)
            if len(facts) < 2:
                continue
            keep: list[tuple[str, str, str]] = []
            terms = from_store.content_terms
            for d, f, src in facts:
                hit = None
                tf = terms(f)
                for k, (d0, f0, s0) in enumerate(keep):
                    # two facts with no content word in common never say the same thing (a cheap test first: this
                    # pass runs over every node once a day, 10,000 facts at scale)
                    if f0 != f and not (tf & terms(f0)):
                        continue
                    if f0 == f or from_store.says_known(f, f0) or from_store.says_known(f0, f) or \
                            (from_store.paraphrase(f, f0) and from_store.paraphrase(f0, f)):
                        hit = k
                        break
                if hit is None:
                    keep.append((d, f, src))
                    continue
                d0, f0, s0 = keep[hit]
                p0, m0 = tiering.unpack(s0, f0, d0, today, node)
                p1, m1 = tiering.unpack(src, f, d, today, node)
                newer = (d, f, p1, m1) if (m1.edited or d) >= (m0.edited or d0) else (d0, f0, p0, m0)
                ld, lf, lp, lm = newer
                other = m0 if newer[3] is m1 else m1
                gone_f, gone_d, gone_s = (f0, d0, s0) if newer[3] is m1 else (f, d, src)
                if gone_f != lf:
                    dropped.append({"id": "", "n": node, "f": gone_f, "d": gone_d, "src": gone_s, "why": "merged", "by": lf})
                mm = replace(lm, n=lm.n + other.n, ses=min(99, lm.ses + other.ses - 1), user=max(lm.user, other.user),
                             imp=max(lm.imp, other.imp), tier="l" if "l" in (lm.tier, other.tier) else "s",
                             stab=max(lm.stab, other.stab), created=min(lm.created or ld, other.created or ld))
                keep[hit] = (ld, lf, tiering.pack(lp, mm, ld))
                merged += 1
            if len(keep) != len(facts):
                self.tree._put(node, self.tree.render(node, summary, keep))
        if dropped:
            self.tree.archive.add(dropped, today)
        return merged

    # ------------------------------------------------------------------ replaced values (interference)
    def history(self) -> list[dict]:
        """The values a newer one replaced, oldest first: {n: node, o: old, w: what replaced it, d: day}."""
        return [{"n": r.get("n", ""), "o": r["f"], "w": r.get("by", ""), "d": r.get("at", "")}
                for r in self.tree.archive.rows() if r.get("why") == "replaced"]
