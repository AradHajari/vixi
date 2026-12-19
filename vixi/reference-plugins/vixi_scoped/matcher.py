"""Which scopes a turn is about, and which of their facts to inject.

Strong signals activate a whole scope (its facts by priority, plus its left-off note):
the working directory's repository, a scope name or alias said in the message (a broad one-word name such
as "Sam" or "website" only when the turn backs it up, see ``names``), the session's platform,
a connector tool used on the previous turn. Without one, a BM25 pass over fact text may surface a few
single facts, but only on a confident match (several rare words shared), so a passing word never pulls a
scope into an unrelated conversation. Repository facts never load lexically: a repo's build steps and
conventions apply only when that repo is the working directory or is named. Everything here is in-process and lexical: a turn costs well under
a millisecond per hundred facts.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from .names import is_broad
from .store import ScopedStore, is_expired

_WORD_RE = re.compile(r"[a-z0-9][a-z0-9_+#.-]*[a-z0-9+#]|[a-z0-9]")
STOPWORDS = frozenset("""
a about above after again all also am an and any are as at be because been before being below between both
but by can could did do does doing done don down during each few for from further get got had has have having he
her here hers herself him himself his how i if in into is it its itself just let like me more most my myself no nor
not now of off on once only or other our ours out over own please same she should so some such than that the their
them then there these they this those through to too under until up us use used using very want was we were what
when where which while who whom why will with would you your yours yourself yourselves ok okay yes yeah thanks
thank hi hey hello need make sure one thing things way also still really much many go going know think tell
""".split()) | frozenset(
    # Everyday words: a store is small, so any word is "rare" in it by IDF; these never count as a match.
    """time times work works working day days week weeks month months year years today tomorrow yesterday night
    morning evening last first next new old good best better great help start stop take give find look keep put
    try call ask show feel back part place case point number life world hand high small large big long little
    right left every usually always never often total home thing people person something anything everything
    usual typical recently previous earlier later soon around""".split())


def tokens(text: str) -> list[str]:
    """Lowercased content words with a light suffix fold (``builds`` / ``building`` -> ``build``)."""
    out = []
    for word in _WORD_RE.findall((text or "").lower()):
        word = word.strip(".-")
        if len(word) < 2 or word in STOPWORDS:
            continue
        for suffix in ("ing", "ed", "es", "s"):
            if len(word) > len(suffix) + 3 and word.endswith(suffix) and not word.endswith("ss"):
                word = word[: -len(suffix)]
                break
        out.append(word)
    return out


def _phrase_re(phrase: str) -> Optional[re.Pattern[str]]:
    phrase = (phrase or "").strip()
    if len(phrase) < 2:
        return None
    return re.compile(r"(?<![\w@/.-])" + re.escape(phrase.lower()) + r"(?![\w@/-])")


@dataclass
class Activation:
    scope_id: str
    reasons: list[str] = field(default_factory=list)
    strong: bool = False
    fact_scores: dict[str, float] = field(default_factory=dict)


@dataclass
class TurnSignals:
    query: str = ""
    repo: Optional[dict[str, str]] = None  # scopes.repo_for_cwd
    cwd: str = ""
    platform: str = ""
    tools: tuple[str, ...] = ()
    topics: tuple[str, ...] = ()  # explicit scope refs (``#taxes`` in the message)
    recent: tuple[str, ...] = ()  # scopes already strongly active earlier in this session


class Index:
    """BM25 over active fact texts (with their scope's names folded in), rebuilt when the store changes."""

    k1, b = 1.2, 0.75

    def __init__(self, data: dict[str, Any]) -> None:
        self.docs: dict[str, Counter[str]] = {}
        self.lengths: dict[str, int] = {}
        self.fact_scope: dict[str, str] = {}
        df: Counter[str] = Counter()
        scopes = data.get("scopes", {})
        for fact in data.get("facts", {}).values():
            if fact.get("status", "active") != "active" or is_expired(fact):
                continue
            scope = scopes.get(fact.get("scope"))
            if scope is None or scope.get("archived"):
                continue
            terms = Counter(tokens(fact.get("text", "")))
            if not terms:
                continue
            self.docs[fact["id"]] = terms
            self.lengths[fact["id"]] = sum(terms.values())
            self.fact_scope[fact["id"]] = scope["id"]
            df.update(terms.keys())
        n = max(1, len(self.docs))
        self.avg_len = (sum(self.lengths.values()) / n) if self.docs else 1.0
        self.idf = {t: math.log(1 + (n - c + 0.5) / (c + 0.5)) for t, c in df.items()}
        self.n = n

    def score(self, query_terms: Iterable[str]) -> dict[str, tuple[float, int]]:
        """``{fact_id: (bm25, distinct matched terms)}`` for facts sharing at least one term."""
        q = set(query_terms)
        out: dict[str, tuple[float, int]] = {}
        for fid, terms in self.docs.items():
            matched = [t for t in q if t in terms]
            if not matched:
                continue
            length_norm = 1 - self.b + self.b * self.lengths[fid] / self.avg_len
            s = sum(self.idf.get(t, 0.0) * terms[t] * (self.k1 + 1) / (terms[t] + self.k1 * length_norm)
                    for t in matched)
            out[fid] = (s, len(matched))
        return out


# Wanting to reach someone, or to act through an app: backs a broad person or app name.
_REACH_RE = re.compile(r"\b(?:ask|tell|message|email|e-mail|text|reply|respond|write\s+to|draft|send|ping|call|reach|"
                       r"meet|invite|remind|schedule|update|forward|cc|dm|follow\s+up)\w*\b")


class Matcher:
    """Turn signals -> activations. Holds a BM25 index cached on the store document's identity."""

    # A fact surfaces lexically only with this many distinct shared content words, each fairly rare.
    MIN_TERMS = 2
    MIN_IDF = 1.0
    MIN_SCORE = 3.0
    MAX_LEXICAL_FACTS = 3
    LEXICAL_KINDS = frozenset({"project", "person", "app", "topic"})

    def __init__(self) -> None:
        self._index: Optional[Index] = None
        self._index_data: Optional[dict[str, Any]] = None
        self._phrase_cache: dict[str, Optional[re.Pattern[str]]] = {}

    def index(self, data: dict[str, Any]) -> Index:
        # The store hands out the same cached document until the file changes; holding it keeps its id unique.
        if self._index is None or self._index_data is not data:
            self._index, self._index_data = Index(data), data
        return self._index

    def _mentioned(self, phrase: str, lowered: str) -> bool:
        if phrase not in self._phrase_cache:
            self._phrase_cache[phrase] = _phrase_re(phrase)
        pattern = self._phrase_cache[phrase]
        return bool(pattern and pattern.search(lowered))

    def activate(self, data: dict[str, Any], signals: TurnSignals) -> list[Activation]:
        acts: dict[str, Activation] = {}

        def hit(sid: str, reason: str, strong: bool = True) -> Activation:
            act = acts.setdefault(sid, Activation(sid))
            if reason not in act.reasons:
                act.reasons.append(reason)
            act.strong = act.strong or strong
            return act

        lowered = (signals.query or "").lower()
        cwd = signals.cwd or ""
        broad_only: dict[str, list[str]] = {}  # scope id -> broad names said, waiting for backing
        for sid, scope in data.get("scopes", {}).items():
            if scope.get("archived"):
                continue
            match = scope.get("match") or {}
            if signals.repo and (sid == signals.repo.get("id") or (
                    signals.repo.get("remote") and signals.repo["remote"] in (match.get("remotes") or []))):
                hit(sid, "repo")
            elif cwd and any(cwd == p or cwd.startswith(p.rstrip("/") + "/") for p in match.get("paths") or [] if p):
                hit(sid, "cwd")
            names = [scope.get("name", "")] + list(scope.get("aliases") or [])
            said = [n for n in names if n and len(n) >= 2 and lowered and self._mentioned(n.lower(), lowered)]
            if any(not is_broad(n) for n in said):
                hit(sid, "mention")
            elif said:
                broad_only[sid] = said
            if signals.platform and signals.platform in (match.get("platforms") or []):
                hit(sid, "platform")
            tool_prefixes = [t for t in match.get("tools") or [] if t]
            if tool_prefixes and any(tool.startswith(p) or f"_{p}_" in f"_{tool}_" for tool in signals.tools
                                     for p in tool_prefixes):
                hit(sid, "connector")
            if signals.topics and any(ScopedStore.find_scope(data, t) is scope for t in signals.topics):
                hit(sid, "topic")

        query_terms = [t for t in dict.fromkeys(tokens(signals.query)) if t]
        if broad_only:
            self._back_broad(data, acts, broad_only, query_terms, lowered, signals, hit)
        if query_terms:
            index = self.index(data)
            rare = [t for t in query_terms if index.idf.get(t, 0.0) >= self.MIN_IDF]
            scored = index.score(rare)
            ranked = sorted(scored.items(), key=lambda kv: -kv[1][0])
            lexical = 0
            for fid, (score, matched) in ranked:
                sid = index.fact_scope[fid]
                if sid in acts and acts[sid].strong:
                    acts[sid].fact_scores[fid] = score  # ranks the scope's facts by relevance
                    continue
                # A repository's facts are its working rules: they load in that repository or when it is named,
                # never because another repository's question shares words ("install dependencies").
                if data["scopes"][sid].get("kind") not in self.LEXICAL_KINDS:
                    continue
                if matched >= self.MIN_TERMS and score >= self.MIN_SCORE and lexical < self.MAX_LEXICAL_FACTS:
                    hit(sid, "related", strong=False).fact_scores[fid] = score
                    lexical += 1
            # Once a confident fact brought a scope in, its other facts that share a rare word come along
            # ("who is the design lead, how do they like updates" -> the lead's update preference).
            for fid, (score, _matched) in ranked:
                act = acts.get(index.fact_scope[fid])
                if act is not None and not act.strong and fid not in act.fact_scores \
                        and len(act.fact_scores) < self.MAX_LEXICAL_FACTS:
                    act.fact_scores[fid] = score
        return sorted(acts.values(), key=lambda a: (not a.strong, a.scope_id))

    def _back_broad(self, data: dict[str, Any], acts: dict[str, Activation], broad_only: dict[str, list[str]],
                    query_terms: list[str], lowered: str, signals: TurnSignals, hit: Any) -> None:
        """A broad name ("Sam", "website") loads its scope only when the turn backs it up: another signal
        for the scope, the scope already active this session, the owner's own reference ("my website",
        "the thesis"), a message to a person or through an app ("ask Sam", "reply to the email"), or another
        content word from the scope's facts."""
        index = self.index(data)
        for sid, said in broad_only.items():
            kind = data["scopes"][sid].get("kind")
            backed = (sid in acts and acts[sid].strong) or sid in signals.recent
            backed = backed or any(re.search(r"\b(?:my|our|the)\s+" + re.escape(n.lower()) + r"\b", lowered)
                                   for n in said)
            if not backed and kind in ("person", "app"):
                rest = lowered
                for n in said:  # the name itself ("email") is not the intent
                    rest = re.sub(r"\b" + re.escape(n.lower()) + r"\b", " ", rest)
                backed = bool(_REACH_RE.search(rest))
            if not backed:
                own = {t for n in said for t in tokens(n)}
                # Any content word of its facts will do: the name already points at this scope.
                rest = {t for t in query_terms if t not in own}
                backed = any(index.fact_scope.get(fid) == sid and rest & terms.keys()
                             for fid, terms in index.docs.items())
            if backed:
                hit(sid, "mention")
