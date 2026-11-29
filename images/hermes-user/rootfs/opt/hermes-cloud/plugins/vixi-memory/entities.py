"""Who a fact is about: one node per person (``people/<slug>``), with aliases.

The tree has no entity table; people are nodes. This module reads the people nodes and the text of a new fact and
answers "which person node is this about?" so that

- ``My manager is Dana Okafor`` and ``Dana prefers email`` land in ``people/dana`` whatever branch the model chose;
- a title makes the surname the key (``Dr. Helen Lee`` -> ``people/lee``), and later ``Helen's office`` or ``Dr. Lee``
  find the same node (any name token seen in a node's facts points to it);
- a relation word is an alias (``Mom loves gardening`` -> the node whose facts say ``my mom Maria``);
- two people who share a first name but have different surnames get separate nodes (``alex`` and ``alex-chen``).

Pure functions over (fact, facts of the tree): no I/O. Used by ``MemoryTree.remember``.
"""
from __future__ import annotations

import re
from typing import Iterable

try:
    from . import textsearch
except ImportError:  # loaded as a top-level module (tests)
    import textsearch  # type: ignore

# alias groups: any word of a group stands for the group's first word
_GROUPS = ("mom mother mum mama mommy", "dad father papa daddy", "grandma grandmother granny nana nan gran",
           "grandpa grandfather grandad", "sister sis", "brother bro", "wife", "husband", "partner", "boss manager",
           "dentist", "doctor gp physician", "landlord", "neighbor neighbour", "stylist hairdresser barber", "mentor",
           "teacher", "coach", "trainer", "therapist", "accountant", "lawyer", "vet", "friend", "cousin", "aunt", "uncle",
           "son", "daughter", "niece", "nephew", "roommate", "colleague coworker", "girlfriend", "boyfriend", "fiance fiancee",
           "brother-in-law", "sister-in-law", "stepmom", "stepdad", "tutor", "nanny", "babysitter", "physio physiotherapist", "mechanic")
_CANON = {w: g.split()[0] for g in _GROUPS for w in g.split()}
# relations that name one person for the user, so a bare "Mom ..." is a person fact
_SINGLE_RELS = frozenset("mom dad grandma grandpa sister brother wife husband partner boss dentist doctor landlord "
                         "therapist accountant lawyer girlfriend boyfriend".split())
# roles that name exactly one person for the user at a time
_REL_WORDS = sorted(set(_CANON) | {"hair stylist"}, key=lambda w: (-len(w), w))
_REL = "(?i:" + "|".join(re.escape(w) for w in _REL_WORDS).replace(r"\ ", r"\s+") + ")"
_TITLE = r"(?:Dr|Mr|Mrs|Ms|Prof|Professor)\.?"
_NAME = r"[A-Z][a-z]+(?:['’][A-Z][a-z]+)?(?:-[A-Z][a-z]+)?"
_FULL = rf"(?:(?P<title>{_TITLE})\s+)?(?P<n1>{_NAME})(?:\s+(?P<n2>{_NAME}))?"
_NOT_PEOPLE = frozenset(
    "I My The Her His Our Their She He They It We You Mom Dad Mother Father Monday Tuesday Wednesday Thursday Friday "
    "Saturday Sunday January February March April May June July August September October November December Just Also "
    "Please Remember Note Yesterday Today Tomorrow Last Next This That Studio At In On For With And But So If When "
    "Canada Montreal Toronto Vancouver Dublin Halifax Lisbon Paris London "
    # function words that open a sentence about the user ("These days I run", "Currently working at ..."): a closed class
    "These Those Currently Lately Recently Nowadays Every Each Some Many Most All Both Now Then Here There Since After "
    "Before During While Because Although Once Sometimes Usually Often Always Never Still Already Soon Later Maybe "
    "Probably Actually Basically Honestly Anyway However Meanwhile Instead Otherwise Until Unless Whenever Whatever "
    "Nobody Everybody Everyone Someone Anyone Nothing Everything Something What Who Where Why How Which Is Are Was Were "
    "Do Does Did Can Could Will Would Should Have Has Had Not No Yes A An "
    # counts and ordinals open sentences too ("Two months of eating vegetarian", "First week at ...")
    "One Two Three Four Five Six Seven Eight Nine Ten Twelve Twenty Several Few First Second Third Half Another".split())
_FIRST_PERSON_START = re.compile(r"(?i)^\s*(?:i|i['’]m|im|i['’]ve|i['’]d|i['’]ll|we|we['’]re|me)\b")

_P_MY_REL_NAME = re.compile(rf"\b(?:[Mm]y|[Oo]ur)\s+(?:new\s+)?(?P<rel>{_REL})(?:['’]s)?,?\s+{_FULL}\b")
_P_MY_REL_IS = re.compile(rf"\b(?:[Mm]y|[Oo]ur)\s+(?:new\s+|current\s+)?(?P<rel>{_REL})\s+(?:is|was)\s+(?:now\s+)?{_FULL}\b")
_P_MY_REL_REL = re.compile(rf"\b(?:[Mm]y|[Oo]ur)\s+{_REL}(?:\s+{_NAME})?['’]s\s+(?P<rel>{_REL})\s+{_FULL}\b")   # my sister's husband Jonah
_P_IS_MY_REL = re.compile(rf"\b{_FULL}\s+(?:is|was)\s+(?:now\s+)?(?:my|our)\s+(?:new\s+)?(?P<rel>{_REL})\b")
_P_NAME_COMMA_REL = re.compile(rf"\b{_FULL},\s*(?:my|our)\s+(?P<rel>{_REL})\b")
_REL2 = rf"{_REL}(?:['’]s\s+{_REL})?"       # "sister" / "sister's husband"
# the model's third-person wording: "The user's sister's husband Jonah ...", "Jonah, the user's sister's husband, ..."
_P_USER_REL_NAME = re.compile(rf"\b(?:[Tt]he\s+user['’]s|[Uu]ser['’]s)\s+(?:new\s+)?(?P<rel>{_REL2}),?\s+{_FULL}\b")
_P_NAME_APPOS = re.compile(rf"^\W*{_FULL}\s*[,(]\s*(?:the\s+)?(?:(?:user['’]s|my)\s+)?(?P<rel>{_REL2})\b")
_P_TITLE = re.compile(rf"\b(?P<title>{_TITLE})\s+(?P<n1>{_NAME})(?:\s+(?P<n2>{_NAME}))?")
_P_LEAD_NAME = re.compile(rf"^\W*{_FULL}(?:['’]s)?\b")
_P_LEAD_REL = re.compile(rf"^\W*(?:[Mm]y\s+)?(?P<rel>{_REL})(?:['’]s)?\b")


class Person:
    """What the tree knows about one people node: name tokens (lowercase), full names, alias relations."""

    def __init__(self, slug: str) -> None:
        self.slug = slug
        self.tokens: set[str] = set(slug.split("-"))
        self.surnames: set[str] = set()
        self.rels: set[str] = set()


def slug_of(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", textsearch.fold(text)).strip("-")
    return s[:48] or "notes"


def _mention(m: re.Match) -> tuple[str, str, str]:
    """(slug, first name, surname) of a matched name group. A title makes the surname the key."""
    g = m.groupdict()
    n1, n2, title = g.get("n1") or "", g.get("n2") or "", g.get("title")
    if n1 in _NOT_PEOPLE:
        return "", "", ""
    if n2 in _NOT_PEOPLE:
        n2 = ""
    if title:
        return slug_of(n2 or n1), n1 if n2 else "", n2
    return slug_of(n1), n1, n2


def people_index(facts: Iterable[tuple[str, str]]) -> dict[str, Person]:
    """slug -> Person, from the (node, fact) pairs under ``people/``."""
    out: dict[str, Person] = {}
    for node, fact in facts:
        if not node.startswith("people/"):
            continue
        slug = node.split("/")[1]
        p = out.setdefault(slug, Person(slug))
        for m in re.finditer(rf"\b{_FULL}\b", fact):
            if m.group("n1") in _NOT_PEOPLE:
                continue
            p.tokens.add(m.group("n1").lower())
            if m.group("n2") and m.group("n2") not in _NOT_PEOPLE:
                p.tokens.add(m.group("n2").lower())
                p.surnames.add(m.group("n2").lower())
        for rx in (_P_MY_REL_NAME, _P_MY_REL_IS, _P_IS_MY_REL, _P_NAME_COMMA_REL):
            for m in rx.finditer(fact):
                p.rels.add(_CANON.get(re.sub(r"\s+", " ", m.group("rel").lower()), m.group("rel").lower()))
    return out


_ANIMAL = (r"dog|cat|puppy|kitten|pet|beagle|labrador|lab|poodle|terrier|retriever|spaniel|husky|corgi|dachshund|"
           r"pug|collie|shepherd|greyhound|horse|pony|rabbit|bunny|hamster|guinea pig|parrot|budgie|bird|fish|goldfish|"
           r"turtle|tortoise|lizard|gecko|snake|ferret|chicken|hen|goat")
_P_PET = re.compile(rf"(?i:\b(?:{_ANIMAL})s?\b[^.;]{{0,24}}?\b(?:named|called)\s+|\b(?:my|our)\s+(?:\w+\s+)?(?:{_ANIMAL}),?\s+)"
                    rf"(?P<n>{_NAME})\b")
# "Biscuit, my beagle, turned four", "Miso (our cat) ..."
_P_PET_APPOS = re.compile(rf"(?P<n>{_NAME}),?\s+\(?(?i:my|our|the\s+user['’]s)\s+(?:\w+\s+)?(?i:{_ANIMAL})\b")


def pet_names(facts: Iterable[tuple[str, str]]) -> dict[str, str]:
    """name (lowercase) -> the node of the fact that introduced it, for the user's animals ("I have a beagle named
    Biscuit", "my cat Miso"): a later "Biscuit turned four" is about the dog, never a person called Biscuit."""
    out: dict[str, str] = {}
    for node, fact in facts:
        for m in [*_P_PET.finditer(fact or ""), *_P_PET_APPOS.finditer(fact or "")]:
            if m.group("n") not in _NOT_PEOPLE:
                out.setdefault(m.group("n").lower(), node)
    return out


def _by_token(index: dict[str, Person], token: str) -> list[Person]:
    return [p for p in index.values() if token in p.tokens]


def _resolve(index: dict[str, Person], slug: str, first: str, last: str, title: bool) -> str:
    """The node for a mentioned name: an existing node that knows the name, else a new slug (a second person with
    the same first name and another surname gets ``first-last``)."""
    cands = [p for p in _by_token(index, slug)] or ([p for p in _by_token(index, first.lower())] if first else [])
    if len(cands) == 1:
        p = cands[0]
        if last and p.surnames and last.lower() not in p.surnames and not title and slug == p.slug:
            return slug_of(f"{first} {last}")          # another Alex: do not merge two people
        return p.slug
    if len(cands) > 1:
        exact = [p for p in cands if p.slug == slug]
        return (exact or cands)[0].slug
    return slug


def person_of(fact: str, index: dict[str, Person]) -> str:
    """The ``people/<slug>`` slug the fact is about, or "" when it is about the user (or nobody in particular)."""
    f = " ".join((fact or "").split())
    f = re.sub(r"\b[Tt]he user['’]s\b|\b[Uu]ser['’]s\b", "my", f)   # the model's third person: "The user's manager is Dana"
    for rx in (_P_MY_REL_REL, _P_MY_REL_NAME, _P_MY_REL_IS, _P_IS_MY_REL, _P_NAME_COMMA_REL, _P_USER_REL_NAME,
               _P_NAME_APPOS):
        m = rx.search(f)
        if m:
            slug, first, last = _mention(m)
            if slug:
                canon = _CANON.get(re.sub(r"\s+", " ", m.group("rel").lower().split("'")[0].split("’")[0]), "")
                # "My mom Maria ..." after facts filed under people/mom (no name then): the same person, one node
                if canon in index and canon != slug and not _by_token(index, slug) and not (first and _by_token(index, first.lower())):
                    index[canon].tokens.add(slug)
                    return canon
                return _resolve(index, slug, first, last, bool(m.groupdict().get("title")))
    first_person = bool(_FIRST_PERSON_START.match(f))
    if not first_person:
        m = _P_TITLE.search(f)
        if m:
            slug, first, last = _mention(m)
            if slug:
                return _resolve(index, slug, first, last, True)
        m = _P_LEAD_REL.match(f)
        if m:
            canon = _CANON.get(re.sub(r"\s+", " ", m.group("rel").lower()), "")
            holders = [p for p in index.values() if canon in p.rels]
            if len(holders) == 1:
                return holders[0].slug
            named = any(w not in _NOT_PEOPLE for w in re.findall(r"(?<!^)\b[A-Z][a-z]{2,}\b", f[m.end():]))
            if not holders and canon in index and not named:
                return canon
            if not holders and canon and canon in _SINGLE_RELS and not named:
                return canon       # "Mom prefers tea" before any name: people/mom, never a topic branch
        m = _P_LEAD_NAME.match(f)
        if m:
            slug, first, last = _mention(m)
            if slug and (_by_token(index, slug) or _by_token(index, first.lower()) or not _is_place_or_thing(f, m)):
                return _resolve(index, slug, first, last, bool(m.groupdict().get("title")))
    return ""


def _is_place_or_thing(fact: str, m: re.Match) -> bool:
    """A leading capitalised word that starts a sentence about no one ("Paris is lovely"): a person fact needs a
    verb of life next to the name (a name followed by is/has/likes/prefers/works/lives/loves/...) -> the model call
    and the store file by keywords otherwise."""
    rest = fact[m.end():].strip().lower()
    if re.match(r"[a-z]{3,}(?:s|ed|ing)\b", rest):     # "Sam started learning piano", "Sam enjoys hiking": a verb of life
        return False
    return not re.match(r"(?:is|was|has|had|likes?|loves?|prefers?|hates?|works?|lives?|moved|plays?|birthday|wants?|"
                        r"needs?|uses?|runs?|teaches|studies|got|just|recently|will|can|doesn|don|isn|wasn|office|"
                        r"practice|number|email|phone|address)\b", rest)


def relation_node(fact: str) -> str:
    """``people/<relation>`` for a fact about an unnamed relative ("My grandfather was a lighthouse keeper")."""
    m = re.search(rf"\b(?:[Mm]y|[Oo]ur)\s+(?P<rel>{_REL})\b", fact or "")
    return f"people/{_CANON.get(re.sub(chr(92) + 's+', ' ', m.group('rel').lower()), m.group('rel').lower())}" if m else ""


_P_LABELLED = re.compile(rf"^\s*[A-Za-z_][\w ]{{0,40}}:\s*{_FULL}\b")


def labelled_person(fact: str) -> str:
    """The person slug of an import-style fact ``<label>: <Name> ...`` ("hair_stylist: Noor at Studio Lumen"), else ""."""
    m = _P_LABELLED.match((fact or "").replace("_", " "))
    if not m:
        return ""
    slug, _first, _last = _mention(m)
    return slug
