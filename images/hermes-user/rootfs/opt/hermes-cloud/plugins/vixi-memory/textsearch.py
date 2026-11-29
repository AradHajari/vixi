"""Small stdlib-only search engine for the skill tree and the memory tree.

- ``analyze(text)``: Unicode-aware, accent-folding, Arabic/Persian-normalising tokenizer with a light English stemmer.
- ``expand(query)``: query terms plus (a) English terms for words of other languages (``lexicon.py``, phrase and
  CJK substring matching) and (b) typo/prefix corrections against the index vocabulary (trigram candidates +
  bounded Damerau-Levenshtein), each with a lower weight than an exact term.
- ``Index``: an inverted index (term -> postings) with per-field weights (BM25F-style weighted term frequency), so
  scoring touches only the postings of the query terms: O(sum of postings) instead of O(documents x terms).

``images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory/textsearch.py`` and ``lexicon.py`` are verbatim
copies (tests/test_textsearch.py asserts they stay identical).
"""
from __future__ import annotations

import math
import re
import unicodedata
from functools import lru_cache
from typing import Iterable, Mapping, Sequence

try:
    from . import lexicon as _lexicon
except ImportError:  # loaded as a top-level module (build scripts, the memory plugin copy)
    import lexicon as _lexicon  # type: ignore

# Letters plus combining marks: Python's \w leaves out vowel signs (Devanagari, Bengali, Thai...), which would cut
# "फ्लाइट" into pieces.
_WORD = re.compile(r"(?:[^\W_]|[\u0300-\u036f\u0900-\u0dff\u0e00-\u0e7f\u1ab0-\u1aff])+", re.UNICODE)
_CJK = re.compile(r"[぀-ヿ㐀-䶿一-鿿가-힯]")
_AR_MAP = str.maketrans({"ي": "ی", "ى": "ی", "ك": "ک", "ة": "ه", "أ": "ا", "إ": "ا", "آ": "ا", "ؤ": "و", "ئ": "ی",
                         "ـ": None, "‌": " ", "‍": None})
_AR_MARKS = re.compile(r"[ً-ٰٟ]")
MIN_FIX_LEN = 5
STOP = frozenset(
    "a an and are as at be by can could do for from have how i i'd i'm in into is it its just me my need of on or "
    "please the this that to up us want we what when where which will with would you your can't dont don't get got "
    "some any all also there then them they it's im ill pls plz".split())


def fold(text: str) -> str:
    """Lowercase, NFKC, Latin accents removed, Arabic/Persian letter variants unified."""
    t = unicodedata.normalize("NFKC", text or "").lower().translate(_AR_MAP)
    t = _AR_MARKS.sub("", t)
    if any(ord(c) > 127 for c in t):
        t = "".join(c for c in unicodedata.normalize("NFKD", t)
                    if not (unicodedata.category(c) == "Mn" and ord(c) < 0x0600)) if not _CJK.search(t) else t
        t = unicodedata.normalize("NFC", t)
    return t


_IRREGULAR = {"reminder": "remind", "reminders": "remind", "payment": "pay", "payments": "pay", "paid": "pay",
              "shipment": "ship", "shipments": "ship", "attachment": "attach", "attachments": "attach", "bought": "buy",
              "purchase": "buy", "purchases": "buy", "purchased": "buy", "sent": "send", "summary": "summariz",
              "summarise": "summariz", "summarize": "summariz", "children": "child", "people": "person"}


@lru_cache(maxsize=65536)
def stem(tok: str) -> str:
    """Crude, self-consistent English suffix folding ("refunds"/"refunded"/"refunding" -> "refund",
    "companies" -> "company", "shipping" -> "ship"). Non-Latin tokens pass through."""
    if tok in _IRREGULAR:
        return _IRREGULAR[tok]
    if len(tok) <= 3 or not tok.isascii():
        return tok
    if tok.endswith("ies") and len(tok) > 4:
        tok = tok[:-3] + "y"
    elif tok.endswith("sses"):
        tok = tok[:-2]
    elif tok.endswith("es") and tok[-3] in "sxzh":
        tok = tok[:-2]
    elif tok.endswith("s") and not tok.endswith(("ss", "us", "is")):
        tok = tok[:-1]
    if tok.endswith("ing") and len(tok) > 5:
        tok = tok[:-3]
    elif tok.endswith("ed") and len(tok) > 4:
        tok = tok[:-2]
    if len(tok) > 3 and tok[-1] == tok[-2] and tok[-1] not in "aeiouls":
        tok = tok[:-1]
    if tok.endswith("e") and len(tok) > 4:
        tok = tok[:-1]
    return tok


_CJK_RUN = re.compile(r"([\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+)")


def words(text: str) -> list[str]:
    """Folded words; a run of CJK characters is its own word (so "把这份PDF总结" yields "pdf")."""
    return _WORD.findall(_CJK_RUN.sub(r" \1 ", fold(text)))


@lru_cache(maxsize=32768)
def _analyzed(text: str) -> tuple[str, ...]:
    return tuple(stem(w) for w in words(text) if w not in STOP)


def analyze(text: str) -> list[str]:
    """Index/query terms: folded words minus stopwords, stemmed. Memoised: an index is rebuilt from the same texts
    after every write, and the tokenising is most of that cost."""
    return list(_analyzed(text or ""))


# --------------------------------------------------------------------------- lexicon (other languages -> English)
@lru_cache(maxsize=1)
def _lex() -> tuple[dict[str, tuple[str, ...]], dict[str, tuple[str, ...]], tuple[str, ...]]:
    """(single-word map, multi-word phrase map, CJK keys sorted longest first)."""
    single: dict[str, tuple[str, ...]] = {}
    phrase: dict[str, tuple[str, ...]] = {}
    for foreign, english in _lexicon.entries():
        key = fold(foreign).strip()
        terms = tuple(analyze(english))
        if not key or not terms:
            continue
        if _CJK.search(key):
            phrase[key] = terms
        elif " " in key:
            phrase[" " + " ".join(_WORD.findall(key)) + " "] = terms
        else:
            single[key] = single.get(key, ()) + tuple(t for t in terms if t not in single.get(key, ()))
    cjk = tuple(sorted((k for k in phrase if _CJK.search(k)), key=len, reverse=True))
    return single, phrase, cjk


def translate(query: str) -> list[str]:
    """English terms for the non-English words and phrases of ``query`` (empty for plain English)."""
    single, phrase, cjk = _lex()
    q = fold(query)
    out: list[str] = []
    if _CJK.search(q):
        rest = q
        for k in cjk:
            if k in rest:
                out.extend(phrase[k])
                rest = rest.replace(k, " ")
    ws = words(query)
    spaced = " " + " ".join(ws) + " "
    for k, terms in phrase.items():
        if not k.startswith(" "):
            continue
        if k in spaced:
            out.extend(terms)
            continue
        kw = k.split()
        if kw[0].isascii():
            continue
        # inflected forms (Arabic case endings, Persian/Russian/Turkish suffixes): every key word a prefix of the next words
        for i in range(len(ws) - len(kw) + 1):
            if all(ws[i + j].startswith(kw[j]) and len(ws[i + j]) <= len(kw[j]) + 3 for j in range(len(kw))):
                out.extend(terms)
                break
    for w in ws:
        hit = single.get(w)
        if hit is None and len(w) > 4 and not w.isascii():
            # Persian/Arabic/Russian/Turkish/Hindi words carry suffixes: try the longest known prefix (>= 4 letters)
            for n in range(len(w) - 1, 3, -1):
                hit = single.get(w[:n])
                if hit:
                    break
        if hit is None and len(w) > 5 and w.isascii() and w not in STOP:
            for n in range(len(w) - 1, 4, -1):  # Romance/German inflections: "recuérdame" -> "recuerda", "erinnere"
                hit = single.get(w[:n])
                if hit:
                    break
        if hit:
            out.extend(hit)
    return out


# --------------------------------------------------------------------------- fuzzy matching (typos)
def _osa(a: str, b: str, limit: int) -> int:
    """Optimal-string-alignment distance, bailing out above ``limit``."""
    if abs(len(a) - len(b)) > limit:
        return limit + 1
    prev2: list[int] | None = None
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i] + [0] * len(b)
        lo = cur[0]
        for j, cb in enumerate(b, 1):
            cost = 0 if ca == cb else 1
            v = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if prev2 is not None and i > 1 and j > 1 and ca == b[j - 2] and a[i - 2] == cb:
                v = min(v, prev2[j - 2] + 1)
            cur[j] = v
            lo = min(lo, v)
        if lo > limit:
            return limit + 1
        prev2, prev = prev, cur
    return prev[-1]


def _grams(term: str) -> set[str]:
    t = f"${term}$"
    return {t[i:i + 3] for i in range(len(t) - 2)}


class Index:
    """Inverted index over documents made of weighted fields.

    ``docs``: one mapping per document, field name -> text. ``weights``: field name -> weight (BM25F: a term's tf
    in a document is the weighted sum over fields; document length is the weighted term count)."""

    K1 = 1.2
    B = 0.6

    def __init__(self, docs: Sequence[Mapping[str, str]], weights: Mapping[str, float]) -> None:
        self.n = len(docs)
        self.postings: dict[str, dict[int, float]] = {}
        self.dl: list[float] = []
        for i, doc in enumerate(docs):
            length = 0.0
            for field, text in doc.items():
                w = weights.get(field, 1.0)
                if not text or not w:
                    continue
                for t in analyze(text):
                    p = self.postings.setdefault(t, {})
                    p[i] = p.get(i, 0.0) + w
                    length += w
            self.dl.append(length)
        self.avgdl = (sum(self.dl) / self.n) if self.n else 1.0
        self.idf = {t: math.log(1 + (self.n - len(p) + 0.5) / (len(p) + 0.5)) for t, p in self.postings.items()}
        self._grams: dict[str, list[str]] = {}
        for t in self.postings:
            if len(t) >= 4 and t.isascii():
                for g in _grams(t):
                    self._grams.setdefault(g, []).append(t)
        self._fix_cache: dict[str, tuple[tuple[str, float], ...]] = {}

    # -- query expansion ----------------------------------------------------------------------------------------
    def correct(self, term: str) -> tuple[tuple[str, float], ...]:
        """Vocabulary terms close to an unknown ``term``: (term, weight). Typos within 1 edit (2 for long words), and
        prefixes of 5+ letters ("spreadsh" -> "spreadsheet")."""
        if term in self._fix_cache:
            return self._fix_cache[term]
        out: list[tuple[str, float]] = []
        # Short words are usually real words the index simply lacks ("rent" is not a typo of "cent"): only 5+ letters.
        if len(term) >= MIN_FIX_LEN and term.isascii() and not term.isdigit():
            limit = 1 if len(term) <= 7 else 2
            counts: dict[str, int] = {}
            for g in _grams(term):
                for cand in self._grams.get(g, ()):
                    counts[cand] = counts.get(cand, 0) + 1
            best = None
            for cand, shared in sorted(counts.items(), key=lambda kv: -kv[1])[:200]:
                if len(term) >= 5 and cand.startswith(term) and len(cand) > len(term):
                    out.append((cand, 0.7))
                    continue
                d = _osa(term, cand, limit)
                if d <= limit and (best is None or d < best):
                    best = d
                    out = [x for x in out if x[1] == 0.7] + [(cand, 0.8 if d == 1 else 0.6)]
                elif d <= limit and d == best:
                    out.append((cand, 0.8 if d == 1 else 0.6))
            out = sorted(out, key=lambda x: -x[1])[:3]
        self._fix_cache[term] = tuple(out)
        return self._fix_cache[term]

    def expand(self, query: str) -> dict[str, float]:
        """Query term -> weight: exact terms 1.0, translated terms 0.9, corrected terms 0.6-0.8."""
        terms: dict[str, float] = {}

        def put(t: str, w: float) -> None:
            if w > terms.get(t, 0.0):
                terms[t] = w

        raw = analyze(query)
        for t in translate(query):
            put(t, 0.9)
        for t in raw:
            if t in self.postings:
                put(t, 1.0)
            elif t not in terms:
                for c, w in self.correct(t):
                    put(c, w)
        return terms

    # -- scoring ------------------------------------------------------------------------------------------------
    def score(self, query: str | dict[str, float]) -> dict[int, float]:
        q = self.expand(query) if isinstance(query, str) else query
        out: dict[int, float] = {}
        k1, b, avg = self.K1, self.B, self.avgdl or 1.0
        for t, qw in q.items():
            p = self.postings.get(t)
            if not p:
                continue
            idf = self.idf[t]
            for i, tf in p.items():
                s = idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * self.dl[i] / avg))
                out[i] = out.get(i, 0.0) + qw * s
        return out

    def vocabulary(self) -> Iterable[str]:
        return self.postings.keys()
