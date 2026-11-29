"""Canonicalization, single-valued slot extraction, deduplication, and date resolution for vixi-memory (PY-21)."""
from __future__ import annotations

import functools
import re
from datetime import date, timedelta
from typing import Any, NamedTuple

try:
    from . import entities, textsearch, tiering
except ImportError:
    import entities  # type: ignore
    import textsearch  # type: ignore
    import tiering  # type: ignore

FACT_MAX_CHARS = 400


def _slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", textsearch.fold(text)).strip("-")
    return s[:48] or "notes"


# --------------------------------------------------------------------- canonical facts (dedup and single-valued slots)
_FILLER = re.compile(
    r"(?i)^\s*(?:(?:ok(?:ay)?|so|oh|btw|by the way|also|and)\s*,?\s+)*"
    r"(?:just so you know|for the record|fyi|heads[ -]up|(?:please )?(?:remember|note|keep in mind|don'?t forget)"
    r"(?: that)?|for your info(?:rmation)?)\s*[,:;-]?\s*")
_FILLER_TAIL = re.compile(r"(?i)\s*[,;.-]?\s*(?:please keep (?:that|this|it) in mind|keep (?:that|this|it) in mind|"
                          r"(?:just )?so you know|for the record|fyi|remember that|remember this)\s*[.!]*\s*$")
_CONTRACTIONS = ((r"\bcan'?t\b", "can not"), (r"\bwon'?t\b", "will not"), (r"\b(\w+)n't\b", r"\1 not"),
                 (r"\b(do|does|did|is|was|are|were|has|have|had|could|would|should)nt\b", r"\1 not"),
                 (r"\bi'?m\b", "i am"), (r"\b(\w+)'re\b", r"\1 are"), (r"\b(\w+)'ve\b", r"\1 have"),
                 (r"\b(\w+)'ll\b", r"\1 will"), (r"\b(\w+)'d\b", r"\1 would"))
# "n't" needs its apostrophe: "client", "want" and "different" are not negations
_NEG = re.compile(r"(?i)\b(?:not|no|never|nobody|none|without|dont|doesnt|didnt|isnt|wasnt|arent|cant|wont)\b|n't\b")
_NAMING = frozenset(("name", "named", "call", "called"))   # "my dog's name is X" = "my dog is called X"
DUP_CONTAIN = 0.8
DUP_JACCARD = 0.6
# Single-valued slots, recognised by the sentence's FORM, not by a word in it: "My dentist is Dr. Lee" fills the
# user's dentist slot, "I have a dentist appointment on Friday" fills nothing; "I live in Toronto" fills residence,
# "I'm living with my partner" does not. Each form yields a Slot: whose it is (frame -> subject), which one (key), and
# the value. ``strict`` forms hold one value at a time, so a new value replaces the old; the others ("I drive a ...",
# "I work at ...", "I eat fish") replace only when the new fact says it is a change ("now", "switched", "sold", ...).
# A replacement never drops anything but the old value: the old fact's frame ("my sister Ana") must be in the new one.
_ROLE = (r"manager|boss|dentist|doctor|gp|physician|physio|physiotherapist|therapist|accountant|landlord|partner|wife|"
         r"husband|girlfriend|boyfriend|fianc[eé]e?")
_ROLE_KEY = {"boss": "manager", "gp": "doctor", "physician": "doctor", "physiotherapist": "physio", "wife": "partner",
             "husband": "partner", "girlfriend": "partner", "boyfriend": "partner", "fiance": "partner",
             "fiancee": "partner", "fiancé": "partner", "fiancée": "partner"}
_PERSON = r"(?:(?:Dr|Mr|Mrs|Ms|Prof)\.?\s+)?[A-Z][\w'’.-]*(?:\s+[A-Z][\w'’.-]*){0,2}"
_WHEN = (r"(?=.*(?:\d|\b(?:mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|daily|weekly|"
         r"mornings?|afternoons?|evenings?|noon|weekdays?|weekends?)\b))")
_PHONE = r"(?:an?\s+)?(?:iphone|pixel|galaxy|samsung|android|oneplus|motorola|nokia)\b.*"
_SLOT_FORMS: tuple[tuple[str, bool, re.Pattern], ...] = tuple((k, strict, re.compile(rx, re.I)) for k, strict, rx in (
    ("meeting", True, rf"^(?P<frame>(?:my|our)\s+(?P<k>[a-z' -]{{0,30}}?\b(?:stand-?up|meeting|sync|retro|check-in|"
                      rf"one-on-one|class|lesson|practice|training)s?))\s+(?:is|are|has moved|have moved|moved)\s+"
                      rf"(?:now\s+)?(?:to\s+)?{_WHEN}(?P<val>.+)$"),
    ("residence", True, r"^(?P<frame>.{0,40}?)\b(?:now\s+)?(?:live|lives|living|based|reside|"
                        r"resides)\s+in\s+(?P<val>.+)$"),
    ("residence", True, r"^(?P<frame>.{0,40}?)\b(?:just\s+)?(?:have\s+|has\s+)?(?:moved|relocated)\s+"
                        r"(?:from\s+[^.;]+?\s+)?to\s+(?P<val>.+)$"),
    ("residence", True, r"^(?P<frame>my|our)\s+home is (?:now\s+)?in\s+(?P<val>.+)$"),
    ("role", True, rf"^(?P<frame>my|our)\s+(?:new\s+|current\s+)?(?P<k>{_ROLE})\s+is\s+(?:now\s+)?(?P<val>.+)$"),
    ("role", True, rf"^(?P<val>{_PERSON})\s+is\s+(?:now\s+)?(?:my|our)\s+(?:new\s+)?(?P<k>{_ROLE})\b(?P<tail>.*)$"),
    ("job", False, r"^(?P<frame>i|i'm|i’m|i am|we)\s+(?:now\s+)?(?:work|working)\s+(?:as|at|for)\s+(?P<val>.+)$"),
    ("job", False, r"^(?P<frame>i|we)\s+(?:just\s+|have\s+)?(?:joined|started at|started working at)\s+(?P<val>.+)$"),
    ("car", False, r"^(?P<frame>i|we)\b(?:[^.;]{0,40}?\b)?(?:now\s+)?drive\s+(?P<val>.+)$"),
    ("car", True, r"^(?P<frame>my|our)\s+(?:new\s+|current\s+)?car is (?:now\s+)?(?P<val>.+)$"),
    ("phone", True, r"^(?P<frame>my)\s+(?:new\s+|current\s+)?phone is (?:now\s+)?(?P<val>.+)$"),
    ("phone", False, rf"^(?P<frame>i)\b(?:[^.;]{{0,30}}?\b)?(?:use|have|got|switched to|changed to)\s+(?P<val>{_PHONE})$"),
    # how the user gets to work: "I commute by bike", "The user commutes to work by metro", "I take the metro to work now"
    ("commute", False, r"^(?P<frame>i|we|the user)\s+(?:now\s+|no longer\s+)?(?:commute|commutes|go|goes|get|gets|travel|"
                       r"travels|ride|rides|cycle|cycles|bike|bikes|walk|walks|drive|drives)\s+(?:to\s+(?:work|the office)\s+)?"
                       r"(?P<val>(?:by|on)\s+\w+(?:\s+\w+)?)(?:\s+now)?$"),
    ("commute", False, r"^(?P<frame>i|we|the user)\s+(?:now\s+)?(?:take|takes)\s+(?P<val>(?:the|a)\s+\w+)\s+to\s+"
                       r"(?:work|the office)(?:\s+now)?$"),
    ("diet", True, r"^(?P<frame>i|i'm|i’m|i am)\s+(?:am\s+)?(?P<val>(?:now\s+|no longer\s+|not\s+)?(?:an?\s+)?"
                   r"(?:vegetarian|vegan|pescatarian)\b.*)$"),
    ("diet", False, r"^(?P<frame>i)\s+(?P<val>(?:now\s+|no longer\s+|don'?t\s+|do not\s+)?eat\s+(?:meat|fish|dairy)\b.*)$"),
))
_CHANGE = re.compile(r"(?i)\b(?:moved|switched|changed|now|no longer|anymore|any more|sold|left|quit|instead|became|"
                     r"replaced|joined)\b")
_USER_FRAMES = frozenset(("", "i", "i'm", "i’m", "i am", "im", "we", "my", "our", "the user"))
_RELATIONS = frozenset(("mom mother mum dad father sister brother wife husband partner girlfriend boyfriend friend son "
                        "daughter boss manager colleague coworker cousin aunt uncle grandma grandpa grandmother "
                        "grandfather niece nephew neighbor neighbour dentist doctor teacher roommate fiance fiancee "
                        "stepmom stepdad mentor").split())
_ROLE_SLOTS = frozenset(("manager", "boss", "dentist", "doctor", "partner", "wife", "husband", "girlfriend", "boyfriend",
                         "physio", "physiotherapist", "therapist", "accountant", "landlord", "gp"))
_NOT_NAMES = frozenset(("I My The Her His Our Their She He They It We You Mom Dad Monday Tuesday Wednesday Thursday "
                        "Friday Saturday Sunday January February March April May June July August September October "
                        "November December Just Also Please Remember Note FYI Heads For So Ok Okay Btw And But My "
                        "Yesterday Today Tomorrow Last Next This That").split())


class Slot(NamedTuple):
    key: str          # "residence", "role:dentist", "meeting:team standup", ...
    subject: str      # "user", "ana", "brother"
    value: frozenset  # content terms of the value
    frame: frozenset  # content terms outside the value ("sister ana" in "My sister Ana lives in Rome")
    strict: bool


def canonical(fact: str) -> str:
    """The fact without conversational filler, as it is stored."""
    f = " ".join((fact or "").split())
    for _ in range(2):
        f = _FILLER_TAIL.sub("", _FILLER.sub("", f)).strip()
    f = f.strip(" ,;:-")
    return (f[:1].upper() + f[1:]) if f else " ".join((fact or "").split())


@functools.lru_cache(maxsize=16384)
def content_terms(fact: str) -> frozenset[str]:
    """Analyzed content terms with contractions expanded and negation kept ("not")."""
    t = (fact or "").replace("’", "'").lower()
    for rx, rep_ in _CONTRACTIONS:
        t = re.sub(rx, rep_, t)
    t = re.sub(r"\b(\d+)(?:st|nd|rd|th)\b", r"\1", t)          # 3rd of March = March 3
    terms = {x for x in textsearch.analyze(t) if (len(x) > 1 or x.isdigit()) and x not in _NAMING}
    if _NEG.search(t):
        terms.add("not")
    terms.discard("am")
    return frozenset(terms)


def _bare(word: str) -> str:
    return re.sub(r"['’]s$", "", word)


@functools.lru_cache(maxsize=16384)
def subject_of(fact: str) -> str:
    """Whom the fact is about: the user (``user``), a named person (``tomas``) or a relation (``brother``).
    "I ..." and "my manager is X" are the user's; "my brother Tomas ..." is Tomas's; "Dana's birthday ..." is Dana's;
    "my son is vegetarian" is the son's."""
    toks = re.findall(r"[A-Za-z][A-Za-z'’-]*", fact or "")
    if not toks:
        return "user"
    first = toks[0]
    if first.lower() in ("i", "i'm", "i’m", "im", "i've", "i’ve", "i'd", "i’d", "i'll", "i’ll", "me", "we", "we're",
                         "our"):
        return "user"
    m = re.match(r"\s*[A-Z][\w'’-]*\s+(?:is|was)\s+(?:my|our)\s+(\w+)", fact or "")
    if m and m.group(1).lower() in _ROLE_SLOTS:
        return "user"            # "Priya is my manager": the user's manager slot
    for i, w in enumerate(toks[:6]):
        rel = _bare(w).lower()
        if rel in _RELATIONS and i > 0 and toks[i - 1].lower() in ("my", "our"):
            nxt = toks[i + 1] if i + 1 < len(toks) else ""
            if nxt[:1].isupper() and nxt not in _NOT_NAMES:
                return _slug(_bare(nxt))
            if rel in _ROLE_SLOTS and nxt.lower() in ("is", "was", "are") and not w.endswith(("'s", "’s")):
                return "user"          # "my manager is Priya": the user's manager slot
            return rel                 # "my son is vegetarian": the son's
    if first[:1].isupper() and first not in _NOT_NAMES and len(_bare(first)) > 2:
        return _slug(_bare(first))
    return "user"


@functools.lru_cache(maxsize=8192)
def slot_of(fact: str) -> Slot | None:
    """The single-valued slot this fact states, by its form (see _SLOT_FORMS), or None."""
    f = " ".join((fact or "").split()).rstrip(" .!")
    for key, strict, rx in _SLOT_FORMS:
        m = rx.match(f)
        if not m:
            continue
        g = m.groupdict()
        frame, val = (g.get("frame") or "").strip(), (g.get("val") or "").strip()
        if key == "residence" or (key == "role" and frame):
            if not val[:1].isupper():
                continue           # a place or a person: "I live in Lyon", not "I live in a flat"
        if key == "residence" and not _person_frame(frame):
            continue               # "Our office moved to Lyon" is not where anyone lives
        elif key == "car" and (not re.match(r"(?:[Aa]n?|[Tt]he|[Mm]y|[Oo]ur)\s|[A-Z0-9]", val) or re.search(r"\bto\b", val)):
            continue               # "I drive a Civic", not "I now drive to work" or "the kids to school"
        if key == "role":
            k = (g.get("k") or "").lower()
            key, subject = "role:" + _ROLE_KEY.get(k, k), "user"
            value = content_terms(val + " " + (g.get("tail") or ""))
            frame_terms = frozenset()
        else:
            if key == "meeting":
                key = "meeting:" + " ".join(sorted(content_terms(g.get("k") or "")))
            subject = "user" if frame.lower() in _USER_FRAMES else subject_of(frame + " x")
            value = content_terms(_CHANGE.sub(" ", val))
            frame_terms = content_terms(frame)
        if value:
            return Slot(key, subject, value, frame_terms, strict)
    return None


def _person_frame(frame: str) -> bool:
    """``frame`` names a person: the user ("I", "we"), "my <relation>" (+ a name), or a name ("Dana", "Dana's mum")."""
    toks = frame.split()
    if not toks or frame.lower() in _USER_FRAMES:
        return True
    if toks[0].lower() in ("my", "our"):
        return len(toks) >= 2 and _bare(toks[1]).lower() in _RELATIONS and len(toks) <= 3
    return len(toks) <= 3 and toks[0][:1].isupper() and toks[0] not in _NOT_NAMES


def same_slot(a: Slot, b: Slot) -> bool:
    if a.subject != b.subject:
        return False
    if a.key.startswith("meeting:") and b.key.startswith("meeting:"):
        ka, kb = set(a.key[8:].split()), set(b.key[8:].split())   # "standup" is "team standup"; "client meeting" is not
        return ka <= kb or kb <= ka
    return a.key == b.key


_DIGIT = re.compile(r"\d")


def _flip(a: frozenset[str], b: frozenset[str]) -> bool:
    """Not the same fact whatever the overlap: they differ only by a negation ("I eat meat" / "I don't eat meat"), or
    the new one carries a number the old one lacks ("standup at 10" / "standup at 9")."""
    return (a ^ b) == {"not"} or bool(_DIGIT.search(" ".join(a - b)))


def _adds(a: frozenset[str], b: frozenset[str]) -> frozenset[str]:
    """The content terms ``a`` has and ``b`` lacks, without words that carry no information of their own."""
    return (a - b) - _FILL_TERMS


def says_known(new: str, old: str) -> bool:
    """``new`` adds nothing to ``old`` (same subject assumed): every content term of it is already in old's, or both
    fill the same slot with the same value ("I'm based in Lisbon" / "I live in Lisbon"). One differing word is enough
    to be a different fact: it may be the value that changed (September -> January, Zurich -> Dublin)."""
    a, b = content_terms(new), content_terms(old)
    if a and b and not _adds(a, b) and not _flip(a, b):
        return True
    sa, sb = slot_of(new), slot_of(old)
    return bool(sa and sb and same_slot(sa, sb) and not _CHANGE.search(new) and sa.value <= sb.value)


def extends(new: str, old: str) -> bool:
    """``new`` says everything ``old`` says, and more: every one of old's terms is in new's, and new is not mostly a
    negation of old ("I like Dana" -> "I don't like Dana's cooking" is not a richer version)."""
    a, b = content_terms(new), content_terms(old)
    extra = a - b
    return bool(a and b) and b <= a and bool(extra) and not ("not" in extra and len(extra) <= 2) and not _flip(a, b)


def paraphrase(new: str, old: str) -> bool:
    """The same statement in a slightly different shape: mostly the same terms and nothing in ``new`` that ``old``
    lacks. (A word swapped for another is a variant, not a paraphrase: see ``variant``.)"""
    a, b = content_terms(new), content_terms(old)
    return bool(a and b) and len(a & b) / len(a | b) >= DUP_JACCARD and not _adds(a, b) and not _flip(a, b)


VARIANT_JACCARD = 0.5
VARIANT_MAX_DIFF = 3


def variant(new: str, old: str) -> bool:
    """Two facts with the same frame and a different value: mostly the same terms, and each has a few the other lacks
    ("Lily starts school at Oakwood in September" / "... in January"; "Tom works in the Zurich office" / "... the
    Dublin office"). Either a correction of the old fact or a second fact beside it: the words alone cannot tell, so
    neither is dropped."""
    a, b = content_terms(new), content_terms(old)
    da, db = _adds(a, b), _adds(b, a)
    return (bool(da) and bool(db) and len(da) <= VARIANT_MAX_DIFF and len(db) <= VARIANT_MAX_DIFF
            and len(a & b) / len(a | b) >= VARIANT_JACCARD and len(a & b) >= 2)


def replaces(new: str, old: str) -> str:
    """How ``new`` relates to ``old`` on a single-valued slot: "replace" (same subject and slot, another value, said as
    a change or on a strict slot, and the old fact holds nothing beyond its value that the new one drops), "conflict"
    (same slot, another value, but not safe to replace) or "" (unrelated)."""
    sa, sb = slot_of(new), slot_of(old)
    if not (sa and sb and same_slot(sa, sb)) or sa.value == sb.value:
        return ""
    if not (sa.strict or _CHANGE.search(new)):
        return "conflict"
    if not sb.frame <= content_terms(new):
        return "conflict"          # "My sister Ana lives in Rome" vs "Ana moved to Milan": 'sister' would be lost
    return "replace"


# update(new_text): a clause that names the replaced value with one of these is history, not the current fact
# ("My phone is an iPhone 16 (the Pixel 8 is gone)"). "now" is not one: it marks the new value.
_PAST_CUE = re.compile(r"(?i)\b(?:no longer|not anymore|anymore|any more|sold|gone|instead of|used to|previously|formerly|"
                       r"replaced|replaces|replacing|in place of|(?:up|down) from|"
                       r"(?:moved|switched|changed|upgraded|updated|revised|corrected) from)\b|^\s*(?:not|rather than)\b|"
                       r"^\s*(?:i['’]?m|i am|we['’]?re)\s+(?:over|off|done with)\b")
_CLAUSE_SPLIT = re.compile(r"\s*(?:;|(?<!\d),|,(?!\d)|\(|\)|—|–|\s-\s)\s*")   # "$9,500" is one number


def current_only(new: str, old: str, force: bool = False) -> str:
    """``new`` without the clauses that restate the replaced fact's old value as history. A clause is dropped when it
    carries a past cue (_PAST_CUE) and a content term that only the old fact has (not said by any clause without a
    cue), and the rest still says what the old fact was about. Never returns an empty text; returns ``new`` unchanged
    when nothing is dropped."""
    parts = [p for p in _CLAUSE_SPLIT.split(new or "") if p.strip(" .")]
    if len(parts) < 2:
        return new
    cue = [bool(_PAST_CUE.search(p)) for p in parts]
    plain_terms = set().union(*[content_terms(p) for p, c in zip(parts, cue) if not c]) if not all(cue) else set()
    old_only = content_terms(old) - plain_terms - {"not"}
    kept = [p for p, c in zip(parts, cue) if not (c and content_terms(p) & old_only)]
    if not kept or len(kept) == len(parts):
        return new
    # only when what is kept restates the same thing with its new value ("my phone is ..." for "my phone is a Pixel 8");
    # "I am no longer vegetarian; I eat fish" keeps its first clause: it is the current fact, not history
    if not force and not (set().union(*[content_terms(p) for p in kept]) & (content_terms(old) - {"not"})):
        return new
    text = ", ".join(p.strip(" ,;") for p in kept).strip()
    if not text.endswith((".", "!", "?")) and new.rstrip().endswith("."):
        text += "."
    return text[:1].upper() + text[1:]


_GENERIC = frozenset(("not now instead anymor switch chang user new old lately recent still just also really very").split())
_FILL_TERMS = _GENERIC - {"not", "new", "old"}


def supersedes(new: str, old: str, said_as_change: bool = False) -> int:
    """How many content words ``new`` shares with ``old`` when ``new`` is a change of it: said as one (a change word
    in the fact, or ``said_as_change``: the user's message was), the same subject, new information, and at least two
    shared topic words (one when the old fact is that short). 0 when it is not."""
    if not (said_as_change or _CHANGE.search(new) or _PAST_CUE.search(new)):
        return 0
    if subject_of(new) != subject_of(old):
        return 0
    a, b = content_terms(new), content_terms(old)
    shared = (a & b) - _GENERIC
    if not (a - b) or _flip(a, b):
        return 0
    return len(shared) if len(shared) >= 2 or (shared and len(b - _GENERIC) <= 2) else 0


def _jaccard(a: frozenset, b: frozenset) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


UPDATE_JACCARD = 0.6   # old_text that quotes no fact: the closest fact about the same subject, if this similar


def _related_table() -> dict[str, tuple[str, ...]]:
    raw = {
        "allergy allergies allergic allergen": "allergy allergies allergic allergen intolerant intolerance",
        "diet eat eating food": "vegan vegetarian pescatarian gluten kosher halal dairy lactose keto vegetarian diet",
        "living job career profession occupation employed": "work works worked nurse teacher engineer developer designer "
                                                           "manager job employer company hospital",
        "grow grew raised hometown childhood": "grew raised born hometown childhood",
        "degree studying study major school": "degree masters master bachelor bachelors phd university college studying "
                                              "student course",
        "afraid scared fear fears phobia": "afraid scared fear fears phobia terrified phobic",
        "animal animals pet pets": "dog cat snakes snake spiders spider bird fish horse rabbit",
        "chronic condition illness disease": "asthma diabetes diabetic arthritis epilepsy migraines migraine condition "
                                              "diagnosed",
        "commute travel": "bus train subway metro bike cycle drive drives walk walks commute",
        "bake baking cook cooking": "bake bakes baking cook cooks cooking bread cake",
        "grocery groceries shop shopping buy": "grocery groceries store market shop shops shopping",
        "wifi internet": "wifi network router internet",
        "business platform marketplace online": "etsy shopify ebay amazon shop store sell sells selling sold business "
                                                "online ecommerce",
        "event race training train": "marathon race ride charity triathlon tournament competition training half walk run",
        "shift shifts overnight asleep sleep": "night nights overnight shift shifts early evening weekend schedule",
        "jersey fan sports": "fan team raptors lakers yankees basketball nba hockey football soccer baseball supports",
        "instrument instruments": "guitar piano violin cello drums flute saxophone plays play musician",
        "alumni alumnus school": "university college school graduated degree bsc bachelor nursing attended",
        "bank banking": "bank banks banking credit union cooperative account",
        "dish potluck signature": "dish recipe cook cooks cooking known specialty",
        # health words a question uses for a condition it does not name (the fact is often sensitive: recall-only)
        "breathing breathe lungs lung inhaler wheezing": "asthma asthmatic inhaler",
        "carb carbs sugar sugars dessert desserts glucose insulin": "diabetes diabetic insulin",
        "medicine medicines medication medications antibiotic antibiotics prescription prescribed drug drugs": (
            "penicillin allergic allergy medication medications vitamin supplement"),
        "supplement supplements": "vitamin supplement",
        "dental teeth tooth cleaning": "dentist dental clinic",
        "prescription prescriptions": "pharmacy pharmacist",
        "children child niece nephew": "kids kid son sons daughter daughters niece nephew",
        "hearing ear ears headphones": "deaf hearing ear",
    }
    out: dict[str, set[str]] = {}
    for keys, vals in raw.items():
        for k in textsearch.analyze(keys):
            out.setdefault(k, set()).update(textsearch.analyze(vals))
    return {k: tuple(sorted(v - {k})) for k, v in out.items()}


_RELATED = _related_table()


# A fact is read weeks later: "tomorrow" must not be stored as a word. Only the plain day words are rewritten here (the
# models are told to write absolute dates themselves; this is the floor under them).
_REL_DAY = re.compile(r"(?i)\b(today|tonight|this (?:morning|afternoon|evening)|tomorrow(?: (?:morning|afternoon|evening|night))?|"
                      r"yesterday)\b(?! \(\d{4}-)")


_REL_SPAN = re.compile(r"(?i)\b((?:last|next) (?:week|month))\b(?! \((?:week of )?\d{4}-)")


def dated(fact: str, today: str, until: str = "") -> tuple[str, str]:
    """(fact with its day words made absolute, until). "I have a dentist appointment tomorrow at 3pm" said on
    2026-10-30 -> "... tomorrow (2026-10-31) at 3pm", until 2026-10-31. A day in the past sets no ``until``."""
    try:
        base = date.fromisoformat(today[:10])
    except ValueError:
        return fact, tiering.clean_until(until)
    found: list[str] = []

    def put(m: re.Match) -> str:
        w = m.group(1).lower()
        d = base.fromordinal(base.toordinal() + (1 if w.startswith("tomorrow") else -1 if w == "yesterday" else 0))
        if w != "yesterday":
            found.append(d.isoformat())
        return f"{m.group(1)} ({d.isoformat()})"

    out = _REL_DAY.sub(put, fact)

    def span(m: re.Match) -> str:       # "last week" read in March means nothing: the week or month it was
        w = m.group(1).lower()
        step = -1 if w.startswith("last") else 1
        if w.endswith("month"):
            y, mo = divmod(base.year * 12 + base.month - 1 + step, 12)
            return f"{m.group(1)} ({y:04d}-{mo + 1:02d})"
        d = base.fromordinal(base.toordinal() + 7 * step)
        monday = d.fromordinal(d.toordinal() - d.weekday())
        return f"{m.group(1)} (week of {monday.isoformat()})"

    out = _REL_SPAN.sub(span, out)
    if len(out) > FACT_MAX_CHARS:
        out = fact
    return out, tiering.clean_until(until) or (max(found) if found else "")

