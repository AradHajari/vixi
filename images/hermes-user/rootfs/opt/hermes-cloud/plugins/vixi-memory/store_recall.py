"""Outline rendering, lexical+dense ranking, search, and per-turn recall mixin for MemoryTree (PY-21)."""
from __future__ import annotations

from dataclasses import replace as _dc_replace
import logging
import re
import threading
import time
from datetime import date
from typing import Any

_LOG = logging.getLogger(__name__)

try:
    from . import archive, entities, neural, textsearch, tiering, vectors
    from .store_io import _norm
    from .store_slots import _RELATED, _bare, _related_table, content_terms, current_only, replaces, supersedes
except ImportError:
    import archive  # type: ignore
    import entities  # type: ignore
    import neural  # type: ignore
    import textsearch  # type: ignore
    import tiering  # type: ignore
    import vectors  # type: ignore
    from store_io import _norm  # type: ignore
    from store_slots import _RELATED, _bare, _related_table, content_terms, current_only, replaces, supersedes  # type: ignore

NODE_MAX_CHARS = 16000       # ~150 facts: a person or a project the user talks about for months fits; past it, split
READ_MAX_CHARS = 4000        # what the read action returns of one node (its newest facts; search finds the rest)
PROJECT_IDLE_DAYS = 120      # a projects/ node nobody touched for this long is archived as a whole (still searchable)
PROJECT_BRIEF = 5            # a request about a project brings its summary and this many latest entries
PROJECT_BRIEF_CHARS = 700
FACT_MAX_CHARS = 400
SUMMARY_MAX_CHARS = 200
OUTLINE_MAX_CHARS = 4500     # HARD cap of the always-on profile (structure + facts, ~1.1k tokens) at any tree size; a small tree is shown whole
BLOCK_MAX_CHARS = 6700       # the whole session block: provider header (<= 2000, a test pins it) + fence + the outline
RECALL_MAX_CHARS = 1400
RECALL_K = 8
# Dense thresholds, measured with real Titan v2 vectors on facts.yaml (evals/memory/ab_offline.py --embed): the
# right fact is the nearest one for 92/99 direct, 65/97 indirect and 85/99 inferred questions, but its cosine is low
# (median 0.43 / 0.23 / 0.37); a never-told question's nearest fact sits at 0.12-0.30 (2 of 30 above 0.30).
DENSE_MIN = 0.20             # search: a dense hit needs this cosine to the query (the model asked; RRF with lexical)...
DENSE_BAND = 0.15            # ...and to be within this of the best dense hit
DENSE_RECALL_MIN = 0.30      # per-turn recall adds dense facts only above this (0.45 shut it off for most questions)
DENSE_RECALL_MAX = 3
DENSE_RECALL_BELOW = 3       # ...when the lexical side found fewer facts than this
FORGET_COVER = 0.6           # forget by words: a fact must hold this share of the request's content terms
EDITS_TTL = 7 * 86400        # deleted text stays in the edits journal this long (open chats need it), then is scrubbed
MAX_DEPTH = 4
_SEG = re.compile(r"[a-z0-9][a-z0-9_-]{0,47}")
_FACT = re.compile(r"^- (\d{4}-\d{2}-\d{2}) (.*?)(?: \(source: ([^)]*)\))?$")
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
# Where a fact goes when the model gives no path and no existing node fits: branch -> words that point to it.
SEEDS: dict[str, str] = {
    "about": "my name i am im live living born age old years language speak timezone time zone from nationality pronouns "
             "job title student retired married single",
    "preferences": "prefer prefers like likes love loves hate hates dislike favorite favourite always never rather "
                   "style tone format metric imperial vegetarian vegan diet units short long concise",
    "people": "mom mother dad father sister brother wife husband partner girlfriend boyfriend friend son daughter kid "
              "kids child children boss manager colleague coworker cousin aunt uncle grandma grandpa family neighbor",
    "work": "work job company office employer team client clients customer customers business meeting standup salary "
            "career role startup store shop",
    "projects": "project projects building launch launching side app website thesis research book writing plan goal",
    "places": "home address city country moved flat apartment house travel trip vacation hotel airport",
    "health": "allergy allergic doctor medication medicine health diet gym workout sleep injury condition",
    "devices": "laptop mac macbook iphone android phone pc computer windows linux browser chrome safari account accounts",
    "learning": "study studying course class exam exams school university college degree learning homework teacher major",
}
# Recall: what a request is about -> where the facts for it live. SEEDS inverted (a word that files a fact under a
# branch also finds it there) plus intent cues for requests that never name the fact ("what should I cook" -> diet and
# allergies). Query cue -> concept names; a concept matches a fact by node path segment or by the fact's own words.
INTENTS: dict[str, str] = {
    "food": "cook cooking dinner lunch breakfast brunch supper meal meals recipe recipes restaurant restaurants eat "
            "eating food bake baking menu grocery groceries snack snacks takeaway takeout dish dishes dessert picnic "
            "fruit fruits vegetable vegetables seafood meat nuts drink drinks allergic allergy allergies "
            "wine beer whisky whiskey cocktail cocktails alcohol",
    "people": "gift gifts present presents birthday birthdays party anniversary card wedding surprise",
    "work": "email update report status manager boss colleague colleagues meeting standup sprint stakeholder client "
            "clients deadline presentation",
    "about": "timezone zone local clock weather near nearby home",
    "car": "car service mechanic oil tyre tire tyres tires garage mot insurance parking fuel",
    "learning": "practice practise vocabulary exam revise revision quiz flashcards lesson lessons homework",
    "finance": "pay payment bill bills rent mortgage budget bank due invoice savings",
}
# Food allergens (the common regulated list plus a few frequent ones): an allergy to one of these is a food constraint;
# an allergy to a drug, pollen or latex is not, and is never pulled into a dinner idea.
_ALLERGEN = (r"(?:pea)?nuts?|tree nuts?|cashews?|almonds?|walnuts?|hazelnuts?|pecans?|pistachios?|shellfish|shrimps?|"
             r"prawns?|crabs?|lobsters?|fish|eggs?|milk|dairy|lactose|gluten|wheat|soy|soya|sesame|mustard|celery|"
             r"lupin|molluscs?|kiwis?|strawberr\w*")
# Constraint facts: always recalled for a food request (a dinner idea must respect them).
CONSTRAINT = re.compile(rf"(?i)\b(?:vegetarian|vegan|pescatarian|gluten|lactose|celiac|coeliac|halal|kosher|"
                        rf"intoleran\w*|do(?:es)?n'?t eat|never eats?|can'?t eat|teetotal|(?:do(?:es)?n'?t|never) drinks?\s+alcohol|no alcohol|"
                        rf"allerg\w*\s+(?:to\s+)?(?:{_ALLERGEN})|"
                        rf"(?:{_ALLERGEN})\s+allerg\w*)\b")
# Concepts the fact side recognises by its words (node path segments are concepts too).
CONCEPT_FACTS: dict[str, re.Pattern] = {k: re.compile(v, re.I) for k, v in {
    "food": rf"{CONSTRAINT.pattern[4:]}|\b(?:diet|eat|eats|cuisine|food)\b",
    "people": r"\b(?:birthday|anniversary|my (?:mom|mother|dad|father|sister|brother|wife|husband|partner|son|daughter|"
              r"friend|cousin|aunt|uncle))\b",
    "work": r"\b(?:manager|boss|client|colleague|standup|stand-up|team|meeting|stakeholder)\b",
    "about": r"\b(?:time zone|timezone|live in|lives in|based in)\b",
    "car": r"\b(?:car|drive|drives)\b",
    "learning": r"\b(?:learning|studying|course|exam|lessons?)\b",
    "finance": r"\b(?:bank|rent|mortgage|salary|pay|payment)\b",
}.items()}
# Who a message is about. Per-turn recall serves messages about the user's own life: a first-person word ("my", "I",
# "we"), a person the tree has a node for ("Dana"), or a request ("Suggest a dinner") rather than a question about the
# world ("Who wrote ...?", "Explain ..."). A question about the world recalls nothing, whatever words it shares with a
# fact. This is a rule about the sentence, not a list of topics.
_FIRST_PERSON = frozenset("i i'm im i've i'd i'll my mine myself we we're our ours us me".split())
_LISTENER_ME = frozenset("tell give show teach".split())     # "tell me a joke": "me" is the listener, not the topic
_ASKS_ABOUT_WORLD = frozenset((
    "what what's whats who who's whos whom whose when where where's why how how's which is are was were do does did can "
    "could will would should shall may might has have had explain define describe tell translate summarise summarize "
    "calculate compute convert name list").split())
RECALL_TOP_TERMS = 3          # the ceiling counts the 3 rarest query words, so a long message can still recall
RECALL_MIN_IDF = 1.2          # abstain unless a matched query word is at least this rare among the user's facts...
RECALL_FLOOR = 0.3            # ...and the best fact earns this share of what the rarest query word could earn
RECALL_CONCEPT_ONLY = 2       # facts recalled only because the request's concept points to their node
RECALL_RELATIVE = 0.4         # a lexical match must earn this share of the best fact's score
RECALL_MIN_SHARE = 0.2        # each recalled fact earns at least this share (calibrated on test_vixi_memory's fixture)
RECALL_CONCEPT_W = 0.6        # a concept match is worth this share of the ceiling



def is_trivial(query: str) -> bool:
    """"ok", "thanks", "go on": nothing to recall for."""
    return len(textsearch.analyze(query or "")) < 2


# first-person words outside English (the per-turn recall serves any language; the English ones are _FIRST_PERSON)
_FIRST_PERSON_ANY = re.compile(
    r"(?i)(?<![\w'’])j['’](?=\w)|(?<![\w'’])(?:je|moi|mon|ma|mes|nous|notre|nos|yo|mi|mis|mío|mía|nosotros|nosotras|nuestro|nuestra|"
    r"ich|mein|meine|meinen|meinem|meiner|mir|mich|wir|unser|unsere|eu|meu|minha|meus|minhas|nós|nosso|nossa|"
    r"mio|mia|miei|mie|noi|nostro|nostra|ik|mijn|wij|onze|benim|bizim)(?![\w])|"
    r"(?<![\w'’])(?:я|мне|меня|мой|моя|моё|мои|мы|наш|наша)(?![\w])|أنا|نحن|لي\b|من\b|मैं|मेरा|मेरी|मेरे|हम|"
    r"저는|나는|제가|내가|우리|我|私|僕|俺|わたし|ぼく|咱")

def _intent_cues() -> dict[str, frozenset[str]]:
    """Query word -> concept, from one table: SEEDS inverted (minus _WEAK_CUES) plus INTENTS."""
    out: dict[str, set[str]] = {}
    for c, vocab in list(SEEDS.items()) + list(INTENTS.items()):
        out.setdefault(c, set()).update(t for t in textsearch.analyze(vocab) if t not in _WEAK_CUES)
    return {c: frozenset(v) for c, v in out.items()}


# SEEDS words too common in requests to say where a fact lives ("like", "always", "plan", "time")
_WEAK_CUES = frozenset(textsearch.analyze("like likes love loves always never rather prefer prefers style format short "
                                          "long plan goal writing building app website book account accounts old age "
                                          "time from language single name work city country years"))
_INTENT_CUES = _intent_cues()



class MemoryTreeRecallMixin:
    """Recall, outline, dense search, and ranking mixin for :class:`MemoryTree`."""

    @staticmethod
    def _when(m: "tiering.Meta", today: str) -> str:
        """The day a dated fact is for, as the model reads it: " [on 2026-11-20]" or, once gone by, " [was 2026-11-20]"."""
        if not m.until:
            return ""
        return f" [was {m.until}: past]" if tiering.past(m, today) else f" [on/until {m.until}]"

    def search(self, query: str, k: int = 8, shared: bool = False) -> dict[str, Any]:
        """Hybrid: the lexical ranking fused (RRF) with the dense one when vectors are available. Each fact comes with
        its date. When the live memory has little to say, facts from the archive follow, marked ``archived`` (why, and
        what replaced them): history, not what is true now. ``shared``: no sensitive facts."""
        lex = [(p, f) for p, f, _ in self._ranked(query, k, min_share=0.05)]
        self.embed_pending_soon()
        dense = [(p, f) for p, f, _ in self._dense(query, k)]
        if dense:
            score: dict[tuple[str, str], float] = {}
            for ranking in (lex, dense):
                for r, key in enumerate(ranking):
                    score[key] = score.get(key, 0.0) + 1.0 / (60 + r)
            lex = sorted(score, key=lambda x: -score[x])[:k]
        today = tiering.today()
        out = []
        with self._index_lock:
            for p, f in lex:
                i = self._pos.get((p, f))
                if i is None or i >= len(self._meta) or not self._live(i, today) or (shared and self._meta[i].sens == "s"):
                    continue
                out.append({"path": p, "fact": f, "date": self._dates[i],
                            **({"day": self._meta[i].until, "past": True} if tiering.past(self._meta[i], today) else
                               {"day": self._meta[i].until} if self._meta[i].until else {})})
        if len(out) < 3:   # little is live: what used to be known follows, as history (a replaced value only when
            have = {_norm(r["fact"]) for r in out}       # nothing current answers at all: it must not pass for the truth)
            for r in self.archive.search(query, 4, sensitive_ok=not shared):
                if _norm(r["f"]) not in have and (r.get("why") != "replaced" or not out):
                    out.append({"path": r.get("n", ""), "fact": r["f"], "date": r.get("d", ""), "archived": r.get("why", ""),
                                "archived_at": r.get("at", ""), **({"replaced_by": r["by"]} if r.get("by") else {})})
        return {"ok": True, "facts": out}

    def embed_pending(self, limit: int = 60) -> int:
        """Embed the facts that have no vector and drop the vectors of facts that are gone. Returns how many were
        embedded (0 without a proxy: search stays lexical)."""
        with self._index_lock:
            self._refresh()
            facts_snap = [f for _, f in self._facts]
        return self._vecs.sync(facts_snap, limit)

    def embed_pending_soon(self, limit: int = 200) -> None:
        """Catch up missing vectors on a background thread (at most one at a time): a search never waits on embedding
        requests. It used to embed 25 facts one request at a time inside every search (10 s after a bulk import)."""
        with self._index_lock:
            n_facts = len(self._facts)
        if not n_facts or len(self._vecs.keys()) >= n_facts:
            return
        with self._embed_lock:
            if getattr(self, "_embedding", None) and self._embedding.is_alive():
                return
            self._embedding = threading.Thread(target=self._embed_quietly, args=(limit,), daemon=True, name="vixi-memory-embed")
            self._embedding.start()

    def _embed_quietly(self, limit: int) -> None:
        try:
            self.embed_pending(limit)
        except Exception:  # noqa: BLE001 - search stays lexical for those facts
            pass

    def _dense(self, query: str, k: int, floor: float | None = None) -> list[tuple[str, str, float]]:
        floor = DENSE_MIN if floor is None else floor
        with self._index_lock:
            self._refresh()
            facts_snap = list(self._facts)
        if not facts_snap or not self._vecs.keys():
            return []
        q = self._vecs.query(query)
        if q is None:
            return []
        vecs = self._vecs.all()
        scored = []
        with self._index_lock:
            keys = self._fact_keys
            for node, fact in facts_snap:
                fk = keys.get(fact)
                if fk is None:
                    fk = keys[fact] = vectors.key_of(fact)
                v = vecs.get(fk)
                if v is not None:
                    scored.append((vectors.cosine(q, v), node, fact))
            if len(keys) > 4 * len(facts_snap) + 1000:   # facts edited away: keep the key cache bounded
                self._fact_keys = {f: keys[f] for _, f in facts_snap if f in keys}
        scored.sort(key=lambda x: -x[0])
        if not scored or scored[0][0] < floor:
            return []
        best = scored[0][0]
        return [(n, f, c) for c, n, f in scored[:k] if c >= floor and c >= best - DENSE_BAND]

    def recall_hits(self, query: str) -> list[tuple[str, str, float]]:
        """What per-turn recall would pick before the session's outline is subtracted."""
        return self._ranked(query, RECALL_K, min_share=RECALL_MIN_SHARE, gate=True)

    def about_user_question(self, query: str) -> bool:
        """A question about the user's own life ("Which herb do I hate?"): the recall gate's about-user test plus a
        question form. The provider nudges the model to search when nothing was recalled for one."""
        self._refresh()
        if not self._facts:
            return False
        about, _ = self._addressee(query or "")
        toks = re.findall(r"[a-z']+", (query or "").lower())
        return about and bool(toks) and ((query or "").strip().endswith("?") or toks[0] in _ASKS_ABOUT_WORLD)

    def outline(self, full: bool = False) -> str:
        """What the session starts with: every top branch (summary, fact count, children), the projects the user is in
        the middle of (summary and last update), then the facts themselves while they fit OUTLINE_MAX_CHARS (a small
        tree is shown whole). When they do not all fit, the highest-priority ones go in (_outline_order: ``about``
        itself, then ``preferences``, people, the rest); a long-known fact does not lose its place to newer small talk.
        ``full`` (the read action) lists every node and is not capped."""
        if not full and getattr(self, "_swept", "") != tiering.today():
            self._swept = tiering.today()
            try:
                self.sleep()      # consolidation: archive what expired, merge duplicates, replay into long-term, prune links
            except OSError:
                pass
        tops = self.children("")
        if not tops:
            return ""
        self._refresh()
        today = tiering.today()
        count: dict[str, int] = {}
        for n, _ in self._facts:
            count[n] = count.get(n, 0) + 1
        all_nodes = self.nodes()
        lines = []
        for top in tops:
            sub = [n for n in all_nodes if n == top or n.startswith(top + "/")]
            n_facts = sum(count.get(n, 0) for n in sub)
            summ = self._summaries.get(top, "")
            kids = [k.rsplit("/", 1)[-1] for k in self.children(top)]
            lines.append(f"- {top} ({n_facts})" + (f": {summ}" if summ else "")
                         + (f" [{', '.join(kids[:8])}{'…' if len(kids) > 8 else ''}]" if kids else ""))
            if full:
                for n in sub:
                    if n != top:
                        lines.append(f"  - {n}: {self._summaries.get(n, '')} ({count.get(n, 0)})")
            elif top in tiering.ONGOING_BRANCHES:
                for n, last in self.projects(top)[:6]:     # what the user is in the middle of, newest first
                    lines.append(f"  - {n} (updated {last}): {self._summaries.get(n, '') or 'no summary yet: describe it'}")
        if full:
            return "\n".join(lines)
        # the structure never takes more than ~45% of the budget; branches beyond it are named in one closing line
        cap, kept, used_s = int(OUTLINE_MAX_CHARS * 0.45), [], 0
        for i, ln in enumerate(lines):
            if used_s + len(ln) + 1 > cap:
                kept.append(f"- … {len(lines) - i} more branches (memory_tree read lists them)")
                break
            kept.append(ln)
            used_s += len(ln) + 1
        text = "\n".join(kept)
        order = sorted(all_nodes, key=lambda n: (self._group(n), n))
        # the profile block: never a sensitive fact (recall brings those when a request points at them), never an
        # expired short-term one
        rank = {n: j for j, n in enumerate(order)}
        # ... and never an episode (tiering.episodic: "I saw a heron by the river"): the profile is who the user is;
        # per-turn recall and search still bring an episode when a request points at it
        cand = [(n, f, i) for i, (n, f) in enumerate(self._facts) if self._live(i, today)
                and self._meta[i].kind != "e" and tiering.injectable(self._meta[i], False, False, True)]
        cand.sort(key=lambda c: (rank.get(c[0], 9), c[0]))     # stable branch order, file order within a node
        # facts are grouped under their node ("people/maria:" then "- fact" lines): the node is not repeated on every
        # line, so ~20% more facts fit the same cap
        lines_all = [f"- {f}" + self._when(self._meta[i], today) for n, f, i in cand]
        pick = list(range(len(cand)))
        head = {n: len(n) + 2 for n, _, _ in cand}
        if len(text) + 110 + sum(len(x) + 1 for x in lines_all) + sum(head.values()) > OUTLINE_MAX_CHARS:
            chosen = self._outline_pick(cand, lines_all, head, OUTLINE_MAX_CHARS - len(text) - 110, today)
            pick = [j for j in pick if j in chosen]
        shown, last = [], None
        for j in pick:
            if cand[j][0] != last:
                last = cand[j][0]
                shown.append(f"{last}:")
            shown.append(lines_all[j])
        self.outline_shown = frozenset((cand[j][0], cand[j][1]) for j in pick)   # recall skips these for a session that has this outline
        if pick:
            text += "\nKnown facts" + ("" if len(pick) == len(cand) else f" ({len(pick)} of {len(cand)}; read or search for more)") + ":\n" + "\n".join(shown)
        return text

    def _outline_order(self, cand: list[tuple[str, str, int]], today: str) -> list[int]:
        """The order the profile takes facts in when not all fit: by priority (_outline_score), which weighs the node:
        ``about`` itself first, then ``preferences``, the people in the user's life, then everything else (``about/<x>``
        included). r9's weighting: a strict branch order put 15 ``about/<topic>`` nodes before every person (live
        2026-11-14 run 1), and rounds over the nodes starved a big flat ``about`` (run 2: the user's own name, band,
        instrument and dislikes left the profile for one fact of each of 20 people)."""
        return sorted(range(len(cand)), key=lambda j: (-self._outline_score(cand[j][0], cand[j][2], today), j))

    def _outline_pick(self, cand: list[tuple[str, str, int]], lines: list[str], head: dict[str, int], budget: int,
                      today: str) -> set[int]:
        """Which facts fill ``budget`` chars. Who the user is (``about`` itself, ``preferences``) leads however old
        it is (a name said a year ago still beats last week's client notes), up to LEAD_SHARE of the budget; then
        everything by priority (people before the rest), the remaining lead facts included."""
        order = self._outline_order(cand, today)
        lead = [j for j in order if cand[j][0] == "about" or cand[j][0].split("/", 1)[0] == "preferences"]
        chosen: set[int] = set()
        opened: set[str] = set()

        def take(j: int) -> None:
            nonlocal budget
            n = cand[j][0]
            cost = len(lines[j]) + 1 + (0 if n in opened else head[n])
            if cost <= budget:
                budget -= cost
                chosen.add(j)
                opened.add(n)

        cap = budget - int(budget * self.LEAD_SHARE)
        for j in lead:
            if budget - (len(lines[j]) + 1) < cap:
                break
            take(j)
        for j in order:
            if j not in chosen:
                take(j)
        return chosen

    @staticmethod
    def _group(node: str) -> int:
        """Outline order: who the user is, how they like things, the people in their life, then everything else."""
        top = node.split("/", 1)[0]
        return 0 if top == "about" else 1 if top == "preferences" else 2 if top == "people" else 3

    def _outline_score(self, node: str, i: int, today: str) -> float:
        """Priority of a fact for the profile block. A long-term fact keeps at least half its weight however long ago it
        was said (the outline's facts are never "recalled", so recency alone would bury the oldest, truest ones)."""
        m = self._meta[i]
        if m.until and not tiering.past(m, today):
            # an upcoming dated fact (a wedding in July, a 70th birthday in May) ranks like a standing fact until its
            # day: it is the user's plan, not small talk that fades in days
            m = __import__("dataclasses").replace(m, tier="l")
        c = tiering.components(m, 1.0, today)
        rec = max(c["recency"], 0.5) if m.tier == "l" else c["recency"]
        top = node.split("/", 1)[0]
        weight = 1.0 if node == "about" else 0.9 if top == "preferences" else 0.8 if top == "people" else 0.6
        return weight * rec * c["frequency"] * c["tier"] * c["edit_boost"]

    def projects(self, top: str = "projects") -> list[tuple[str, str]]:
        """[(node, day of its last update)] of the things the user keeps working on (``projects/<x>``,
        ``learning/<x>``): the node right under ``top`` with everything below it, newest first."""
        self._refresh()
        last: dict[str, str] = {}
        for (n, _), d, m in zip(self._facts, self._dates, self._meta):
            parts = n.split("/")
            if parts[0] != top or len(parts) < 2:
                continue
            key = "/".join(parts[:2])
            last[key] = max(last.get(key, ""), d, m.edited or "", m.reinforced or "")
        return sorted(last.items(), key=lambda kv: (kv[1], kv[0]), reverse=True)

    def _refresh(self) -> None:
        with self._index_lock:
            files = self.nodes()
            stamp = []
            for n in files:
                try:
                    st = self.file(n).stat()
                    stamp.append((n, st.st_mtime_ns, st.st_size))
                except OSError:
                    continue
            stamp_t = tuple(stamp)
            if stamp_t == self._stamp and self._index is not None:
                return
            docs, facts, dates, concepts, metas = [], [], [], [], []
            today = tiering.today()
            self.assoc.graph.load()          # the day each fact was last used lives with the links, not in the files
            cache: dict[str, tuple] = {}
            seen: set[str] = set()
            summaries: dict[str, str] = {}
            for n, mt, sz in stamp:
                c = self._fcache.get(n)
                if c is None or c[0] != (mt, sz):
                    text = self._read(self.file(n))
                    segs = set(n.split("/"))
                    rows = []
                    for d, f, src in self.facts_of(text):
                        m = tiering.unpack(src, f, d, today, n)[1]
                        words = f + " " + m.gloss if m.gloss else f
                        cs = frozenset(segs | {k for k, rx in CONCEPT_FACTS.items() if rx.search(words)}
                                       | ({"constraint"} if CONSTRAINT.search(words) else set()))
                        rows.append((d, f, m, cs))
                    c = ((mt, sz), self.summary_of(text), rows)
                cache[n] = c
                summaries[n] = c[1]
                path_words = n.replace("/", " ").replace("-", " ")
                for d, f, m, cs in c[2]:
                    if m.id in seen:           # two lines with one id (an old edit): the later one gets its own, for this run
                        m = _dc_replace(m, id=tiering.new_id(n, f"{f}#{len(facts)}"))
                    seen.add(m.id)
                    used = self.assoc.graph.used_day("f:" + m.id)
                    if used > (m.used or ""):
                        m = _dc_replace(m, used=used)
                    facts.append((n, f))
                    dates.append(d)
                    metas.append(m)
                    concepts.append(cs)
                    docs.append({"fact": f, "gloss": m.gloss, "path": path_words, "summary": c[1]})
            new_index = textsearch.Index(docs, {"fact": 1.0, "gloss": 1.0, "path": 1.5, "summary": 0.5})
            new_pos = {nf: i for i, nf in enumerate(facts)}
            new_by_concept: dict[str, list[int]] = {}
            for i, cs in enumerate(concepts):
                for c_ in cs:
                    new_by_concept.setdefault(c_, []).append(i)
            self._fcache = cache
            self._summaries = summaries
            self._index = new_index
            self._facts = facts
            self._dates = dates
            self._meta = metas
            self._concepts = concepts
            self._pos = new_pos
            self._by_concept = new_by_concept
            self._stamp = stamp_t

    def _related(self, q: dict[str, float], ix: Any, query: str) -> None:
        """Search (not per-turn recall): a question's word brings the words facts use for the same thing ("diet" ->
        pescatarian, "grow up" -> raised), at half weight, only for terms the index has."""
        for t in textsearch.analyze(query):
            for r in _RELATED.get(t, ()):
                if r in ix.postings and r not in q:
                    q[r] = 0.5

    @staticmethod
    def _related_terms(query: str, ix: Any) -> dict[str, tuple[str, ...]]:
        """Query word -> the words facts use for the same thing (_RELATED), only those the index holds."""
        out = {}
        for t in textsearch.analyze(query):
            rs = tuple(r for r in _RELATED.get(t, ()) if r in ix.postings)
            if rs:
                out[t] = rs
        return out

    def _ranked(self, query: str, k: int, min_share: float = 0.25, gate: bool = False,
                shared: bool = False, session: str = "") -> list[tuple[str, str, float]]:
        with self._index_lock:
            return self._ranked_unlocked(query, k, min_share=min_share, gate=gate, shared=shared, session=session)

    def _ranked_unlocked(self, query: str, k: int, min_share: float = 0.25, gate: bool = False,
                         shared: bool = False, session: str = "") -> list[tuple[str, str, float]]:
        """Facts by score; a fact must earn ``min_share`` of what the query's 3 rarest words could earn (scale-free,
        and a long message still recalls). The request's concepts (INTENTS) add the facts that live where it points;
        for a food request every constraint fact (allergy, diet) comes along. ``gate`` (per-turn recall) abstains
        unless a rare, personal query word matched or a concept applies."""
        self._refresh()
        if not self._facts or self._index is None:
            return []
        ix = self._index
        q = {t: w for t, w in ix.expand(query or "").items() if len(t) > 1 or t.isdigit()}   # not the "s" of "what's"
        if not gate:
            self._related(q, ix, query or "")
        known = sorted((ix.idf[t] * w for t, w in q.items() if t in ix.idf), reverse=True)
        words = set(textsearch.analyze(query or ""))
        intents = {c for c, cues in _INTENT_CUES.items() if words & cues}
        rel_hits: set[int] = set()
        if gate and not shared and self._addressee(query or "")[0]:
            # a question about the user that names a sensitive fact by a related word ("a breathing condition" ->
            # asthma, "watch my carbs" -> diabetic) is about that fact: it never shows in the profile, so this is the
            # only way it reaches the turn. Only sensitive facts (the rest are in the profile or match by their own
            # words) and only in the owner's own chats.
            # the user's own (a person's sensitive fact only when the request names that person)
            qwords = set(textsearch.analyze(query or ""))
            for rs in self._related_terms(query or "", ix).values():
                rel_hits.update(i for r in rs for i in ix.postings[r] if self._meta[i].sens == "s"
                                and (not self._facts[i][0].startswith("people/")
                                     or set(textsearch.analyze(self._facts[i][0].split("/")[1].replace("-", " "))) & qwords))
        if not known and not intents and not rel_hits:
            return []
        ceiling = sum(known[:RECALL_TOP_TERMS]) * (ix.K1 + 1) or (ix.K1 + 1)
        scores = ix.score(q)
        if gate:
            # a question about the world recalls nothing; a request may bring the facts its topic needs; a message
            # about the user (or a person they know) may also recall by the rare words it shares with a fact
            about_user, request = self._addressee(query or "")
            if not (about_user or request):
                return []
            # only words the user wrote (not spelling guesses), not numbers
            personal = [t for t, w in q.items() if w >= 0.9 and t in ix.idf and not t.isdigit()
                        and ix.idf[t] >= RECALL_MIN_IDF] if about_user else []
            if not personal and not intents and not rel_hits:
                return []
            scores = {i: s for i, s in scores.items() if any(i in ix.postings[t] for t in personal)} if personal else {}
            for i in rel_hits:
                scores.setdefault(i, 0.5 * ceiling)
        lexical = set(scores)
        hit_nodes = {self._facts[i][0] for i in lexical}
        if "food" in intents:
            for i in self._by_concept.get("constraint", ()):
                scores[i] = scores.get(i, 0.0) + ceiling
        for i in sorted({i for c in intents for i in self._by_concept.get(c, ())}):
            if "food" in intents and "constraint" in self._concepts[i]:
                continue
            if scores.get(i) or not lexical or self._facts[i][0] in hit_nodes:
                named = any(c in CONCEPT_FACTS and CONCEPT_FACTS[c].search(self._facts[i][1]) for c in intents)
                scores[i] = scores.get(i, 0.0) + RECALL_CONCEPT_W * ceiling * (
                    1.0 if scores.get(i) else 0.5 if named else 0.35)
        if not scores:
            return []
        best = max(scores.values())
        if gate and best < RECALL_FLOOR * (known[0] if known else 1.0) * (ix.K1 + 1):   # vs its rarest word alone
            return []
        # facts the request's own words found first, then the ones its concepts point to
        today = tiering.today()
        # sensitive facts are selected only when the request itself points at them (a word it shares, or a food request
        # and an allergy), never in a shared chat; unreinforced short-term facts past their expiry are not selected
        named = self.assoc.resolve(query or "")      # the people the request is about (by name or relation)
        qterms = set(textsearch.analyze(query or ""))
        name_tokens = set(self.assoc.names)

        def person_of(i: int) -> set[str]:
            return {h[7:] for h in self.assoc._person_hubs(i)}

        def direct(i: int) -> bool:
            node, fact = self._facts[i]
            if not neural.STRICT:      # the first release: any lexical match, any constraint for a food request
                return i in lexical or ("food" in intents and "constraint" in self._concepts[i])
            if "food" in intents and "constraint" in self._concepts[i]:
                # a request that names someone gets that person's constraints, not another named-elsewhere person's
                return not (named and person_of(i) and not (person_of(i) & {h[7:] for h in named}))
            if self._meta[i].sens != "s":
                return i in lexical
            # a sensitive fact needs a content word of its own in the request ("salary", "allergic"), not just the name,
            # or a word the request uses for the same thing ("chronic condition" -> asthma)
            if i in rel_hits:
                return True
            return i in lexical and bool((qterms & set(textsearch.analyze(fact + " " + self._meta[i].gloss))) - name_tokens)

        if gate and named and neural.STRICT:
            # a request about particular people ("my mom", "Sam") brings their facts, not other people's that happen to
            # share a word ("birthday"); facts about no one in particular (the user's own) are unaffected
            slugs = {h[7:] for h in named}
            scores = {i: s for i, s in scores.items() if not person_of(i) or (person_of(i) & slugs)}
        # search (not ``gate``) is the model asking about the user in so many words: in the owner's own chat it sees a
        # sensitive fact whatever words it searched with ("chronic condition" finds asthma); a shared chat never does
        scores = {i: s for i, s in scores.items() if self._live(i, today)
                  and (not ("food" in intents and "constraint" in self._concepts[i]) or direct(i))
                  and tiering.injectable(self._meta[i], direct(i) or not gate, shared)}
        if not scores:
            return []
        # order: what the request's words found first, then by relevance x priority (recency, mentions, tier, user edit)
        ranked = sorted(scores.items(), key=lambda kv: (kv[0] not in lexical and not (
            "food" in intents and "constraint" in self._concepts[kv[0]]), -kv[1] * self._factor(kv[0], today), kv[0]))[:k]
        out = [(i, s) for i, s in ranked if s >= min_share * ceiling]
        keep = set(self._drop_superseded([i for i, _ in out]))
        out = [(i, s) for i, s in out if i in keep]
        if gate:   # the per-turn block: close seconds only, at most RECALL_CONCEPT_ONLY facts found by concept alone
            top = out[0][1] if out else 0.0
            kept, extra = [], 0
            for i, s in out:
                must = "food" in intents and "constraint" in self._concepts[i]
                if i not in lexical and not must:
                    if extra >= RECALL_CONCEPT_ONLY:
                        continue
                    extra += 1
                elif not must and s < RECALL_RELATIVE * top and i not in rel_hits:
                    continue
                kept.append((i, s))
            out = kept
            # association: facts strongly linked to the matches (same person, retrieved together before, said together)
            # come along even when the request's words do not name them, a few at a time
            if out and not self._no_assoc:
                dense = frozenset((n, f) for n, f, _ in self._dense(query or "", 6, DENSE_RECALL_MIN)) if self._vecs.keys() else frozenset()
                extra = self.assoc.associate(out, today, query or "", frozenset(intents), dense, session)
                out = out + [(i, a * ceiling) for i, a, _ in extra if tiering.injectable(self._meta[i], False, shared)]
        return [(self._facts[i][0], self._facts[i][1], s) for i, s in out]

    def meta_of(self, node: str, fact: str) -> "tiering.Meta | None":
        self._refresh()
        for (n, f), m in zip(self._facts, self._meta):
            if n == node and f == fact:
                return m
        return None

    def _factor(self, i: int, today: str | None = None) -> float:
        """Recency x frequency x tier x edit boost of fact ``i`` (relevance 1): what ranking multiplies a match by."""
        return tiering.priority(self._meta[i], 1.0, today)

    def _live(self, i: int, today: str | None = None) -> bool:
        return not tiering.expired(self._meta[i], today)

    def _drop_superseded(self, idx: list[int]) -> list[int]:
        """The latest edit wins: of two selected facts that fill the same slot, the older one is not selected."""
        gone = set()
        for a in idx:
            for b in idx:
                if a == b or a in gone or b in gone:
                    continue
                ma, mb = self._meta[a], self._meta[b]
                if (mb.edited or "") > (ma.edited or "") and self._facts[a][1] != self._facts[b][1] \
                        and replaces(self._facts[b][1], self._facts[a][1]) == "replace":
                    gone.add(a)
        return [i for i in idx if i not in gone]

    def explain(self, query: str = "", k: int = RECALL_K, shared: bool = False) -> list[dict[str, Any]]:
        """Why each fact would (or would not) be selected: the score components, the activation it receives and the path
        it came along (inspect / debug output)."""
        self._refresh()
        today = tiering.today()
        pos = {nf: i for i, nf in enumerate(self._facts)}
        rel = {(n, f): s for n, f, s in self._ranked(query, 64, min_share=0.0, shared=shared)} if query else {}
        act: dict[int, tuple[float, list[str]]] = {}
        if query and rel:
            top = max(rel.values()) or 1.0
            seeds = sorted(((s, pos[nf]) for nf, s in rel.items() if nf in pos), key=lambda x: (-x[0], x[1]))[:neural.SEED_TOP]
            act = self.assoc.activate({i: min(1.0, s / top) for s, i in seeds}, today)
        rows = []
        for i, ((n, f), m) in enumerate(zip(self._facts, self._meta)):
            a, path = act.get(i, (0.0, []))
            c = tiering.components(m, rel.get((n, f), 1.0) + a, today)
            rows.append({"path": n, "fact": f, **m.as_dict(), **c, "activation": a,
                         "via": [self._label(x) for x in path] if path else [],
                         **self.assoc.link_info(n, f, today),
                         "expired": tiering.expired(m, today),
                         "profile_eligible": m.sens != "s" and not tiering.expired(m, today)})
        rows.sort(key=lambda r: (-r["score"], r["path"], r["fact"]))
        return rows[:k] if query else rows

    def _label(self, node_id: str) -> str:
        """A graph node id as words: ``people/maria`` for a hub, the fact's text for a fact."""
        if node_id.startswith("h:"):
            return node_id[2:]
        i = self.assoc.ix.get(node_id)
        return self._facts[i][1] if i is not None else node_id

    def _addressee(self, query: str) -> tuple[bool, bool]:
        """(about the user, a request): see _FIRST_PERSON / _ASKS_ABOUT_WORLD. A person the tree has a node for
        ("Can Dana eat this?") counts as about the user. First-person words of other languages count too ("Où est-ce
        que j'habite ?", "¿Qué le regalo a mi madre?")."""
        toks = [t.replace("’", "'") for t in re.findall(r"[^\W\d_][^\W\d_'’]*(?:['’][^\W\d_]+)?", query.lower())]
        people = {n.split("/")[1] for n, _ in self._facts if n.startswith("people/") and n.count("/") >= 1}
        about = any(t in _FIRST_PERSON and not (t == "me" and i and toks[i - 1] in _LISTENER_ME)
                    for i, t in enumerate(toks))
        about = about or any(_bare(t) in people for t in toks) or bool(_FIRST_PERSON_ANY.search(query or ""))
        request = bool(toks) and toks[0] not in _ASKS_ABOUT_WORLD
        return about, request

    def _project_for(self, query: str, hits: list[tuple[str, str, float]]) -> str:
        """The ongoing thing a request is about: the project most of the matched facts live in, else one whose name the
        request says ("any news on my job search?" -> projects/job-search)."""
        found: dict[str, float] = {}
        for n, _, sc in hits:
            parts = n.split("/")
            if parts[0] in tiering.ONGOING_BRANCHES and len(parts) >= 2:
                key = "/".join(parts[:2])
                found[key] = found.get(key, 0.0) + sc
        if found:
            return max(sorted(found), key=lambda k_: found[k_])
        q = set(textsearch.analyze(query or ""))
        best, best_n = "", 0
        for top in tiering.ONGOING_BRANCHES:
            for node, _ in self.projects(top):
                name = set(textsearch.analyze(node.split("/", 1)[1].replace("-", " ")))
                if name and name <= q and len(name) + 10 > best_n:
                    best, best_n = node, len(name) + 10
        if best or self._index is None:
            return best
        # or by what the effort is about: two or more of the request's words are in its entries or its summary
        # ("help me prepare for the Shopify interview" -> the job search that holds both words)
        # ... or one word the user's memory holds nowhere else ("Shopify" lives only in the job search)
        seen: dict[str, set[str]] = {}
        own: dict[str, int] = {}
        for term in q:
            where = set()
            for i in self._index.postings.get(term, ()):
                parts = self._facts[i][0].split("/")
                where.add("/".join(parts[:2]) if parts[0] in tiering.ONGOING_BRANCHES and len(parts) >= 2 else "")
            for node in where - {""}:
                seen.setdefault(node, set()).add(term)
                if where == {node} and len(term) >= 4 and not term.isdigit():
                    own[node] = own.get(node, 0) + 1
        for node in sorted(seen):
            n = len(seen[node]) + own.get(node, 0)
            if n >= 2 and n > best_n:
                best, best_n = node, n
        return best

    def recall(self, query: str, k: int = RECALL_K, max_chars: int = RECALL_MAX_CHARS,
               skip: frozenset = frozenset(), shared: bool = False, session: str = "") -> str:
        """The per-turn block: the matching facts, a node's newest first, each with its date (``- people/dana
        (2026-10-26): ...``; a dated fact also says its day and whether it has passed), <= ``max_chars``; empty when
        nothing personal applies. ``skip``: (node, fact) pairs already in this session's prompt (the outline), not
        repeated, except a diet or allergy fact for a food request (it stays next to the request). A request about
        something the user keeps working on (a job search, a course) also brings where it stands: the project's summary
        and its latest entries."""
        hits = self._ranked(query, k, min_share=RECALL_MIN_SHARE, gate=True, shared=shared, session=session)
        about_user, request = self._addressee(query or "")
        today = tiering.today()
        if len(hits) < DENSE_RECALL_BELOW and about_user:
            # a question about the user that shares no rare word with the fact ("Which herb do I hate?"): the dense side
            seen = {(n, f) for n, f, _ in hits}
            hits = hits + [(n, f, c) for n, f, c in self._dense(query, DENSE_RECALL_MAX, DENSE_RECALL_MIN)
                           if (n, f) not in seen and (i := self._pos.get((n, f))) is not None and self._live(i, today)
                           and self._meta[i].sens != "s"]     # a dense match is never "directly relevant" for a sensitive fact
        brief: list[str] = []
        project = self._project_for(query, hits) if (about_user or request) and not is_trivial(query) else ""
        if project:
            have = {(n, f) for n, f, _ in hits}
            latest = sorted(((self._dates[i], i) for i, (n, _) in enumerate(self._facts)
                             if (n == project or n.startswith(project + "/")) and self._live(i, today)
                             and tiering.injectable(self._meta[i], False, shared)), reverse=True)[:PROJECT_BRIEF]
            extra, used_b = [], 0
            for _, i in latest:
                nf = self._facts[i]
                if nf in have or nf in skip or used_b + len(nf[1]) > PROJECT_BRIEF_CHARS:
                    continue
                used_b += len(nf[1])
                extra.append((nf[0], nf[1], 0.0))
            summ = self._summaries.get(project, "")
            if summ or extra or any(n == project or n.startswith(project + "/") for n, _, _ in hits):
                brief = [f"Ongoing: {project}" + (f" - {summ}" if summ else "") + " (latest entries below; memory_tree read "
                         f"path={project} shows all of it; save each new step there with its date and keep the summary current)"]
            hits = hits + extra
        if hits:
            hits = self._gate_episodes(query, hits)
        if hits and skip:
            words = set(textsearch.analyze(query or ""))
            food = bool(words & _INTENT_CUES.get("food", frozenset()))
            hits = [h for h in hits if (h[0], h[1]) not in skip or (food and CONSTRAINT.search(self._eng(h[0], h[1])))]
        if not hits:
            return "\n".join(brief)
        when = {(n, f): d for (n, f), d in zip(self._facts, self._dates)}
        # the budget goes to the highest-priority facts (match x recency x mentions x tier), shown grouped by node
        pri = {(n, f): max(c, 0.01) * self._factor(self._pos[(n, f)], today) for n, f, c in hits if (n, f) in self._pos}

        def line(h: tuple[str, str, float]) -> str:
            i = self._pos.get((h[0], h[1]))
            return f"- {h[0]} ({when.get((h[0], h[1]), '')[:10]}): {h[1]}" + (self._when(self._meta[i], today) if i is not None else "")

        by_pri = sorted(hits, key=lambda h: (-pri.get((h[0], h[1]), 0.0), h[0], h[1]))
        keep, used = [], sum(len(x) + 1 for x in brief)
        for h in by_pri:
            ln = len(line(h)) + 1
            if used + ln > max_chars:
                break
            keep.append(h)
            used += ln
        hits = keep
        order = {n: j for j, (n, _, _) in reversed(list(enumerate(hits)))}   # nodes in order of their best fact
        hits.sort(key=lambda h: (order[h[0]], [-int(x) for x in (when.get((h[0], h[1])) or "0-0-0").split("-")]))
        out = brief + [line(h) for h in hits]
        try:
            self.mark_used([(n, f) for n, f, _ in hits], session=session)
        except OSError:
            pass
        return "\n".join(out)

    def _gate_episodes(self, query: str, hits: list[tuple[str, str, float]]) -> list[tuple[str, str, float]]:
        """Relevance gate for episodes (tiering.episodic): one shares a word with the request (after stemming) or is a
        close match by meaning; a link from another recalled fact, a shared concept or a loose dense match is not
        enough. "Where am I based these days?" must not bring "I had a weird dream about elevators"."""
        words = set(textsearch.analyze(query or ""))
        out, strong = [], None
        for h in hits:
            i = self._pos.get((h[0], h[1]))
            if i is None or self._meta[i].kind != "e" or words & set(textsearch.analyze(self._eng(h[0], h[1]))):
                out.append(h)
                continue
            if strong is None:
                strong = {(n, f) for n, f, _ in self._dense(query, RECALL_K, self.EPISODE_DENSE_MIN)}
            if (h[0], h[1]) in strong:
                out.append(h)
        return out

