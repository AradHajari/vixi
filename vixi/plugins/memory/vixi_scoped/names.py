"""Which scope names and aliases are too broad to load a scope on their own.

A one-word name that is an everyday English word ("website", "cooking") or a common first name ("Sam")
turns up in conversations that are not about the scope: another Sam, someone else's website. Such a
name still counts as a mention, but only when the turn backs it up (see ``Matcher.activate``). Names of
two or more words, and distinctive single words (``vixi``, ``LiteLLM``, ``hermes-worker``, ``Priya``),
load the scope by themselves.

``first_names.txt`` is the BSD ``/usr/share/dict/propernames`` list, lowercased.
"""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path

# Everyday English words people also use as names for things they work on. Not exhaustive: a word
# missing here is treated as distinctive, which is the old behaviour.
COMMON_WORDS = frozenset("""
able account act action active activity actor add address admin adult advice age agency agent agenda air
album alarm alert all amount analysis animal answer app apple area arm army art article artist asset
audio author auto award baby back bag bake baker baking ball band bank bar base basic basket bath battery
beach bean bear beauty bed beer bell belt bench bike bill bird birthday bit black blank block blog blood
blue board boat body bone book boot border boss bottle bottom box boy brain branch brand bread break
breakfast brick bridge brother brown budget bug build builder building bus business butter button buyer
cabin cable cafe cake call camera camp campaign campus car card care career cart case cash castle cat
catch cell center chain chair challenge change channel chapter charge chart chat check cheese chef chess
chicken child church circle city class classic clean client climate clinic clock closet cloud club coach
coast code coffee coin cold college color comic community company computer concert config contact
content contract control cook cooking cool copy core corner cost couch council country course court cover
craft credit crew crop cross crowd cup customer cycle dad daily dance data date daughter deal debt deck
degree delivery demo dental design desk dev device diary diet dinner direct doc doctor document dog door
draft drama draw dream dress drink drive driver drum duty earth east editor education egg election email
energy engine entry estate event exam exercise expert face factory fair faith family fan farm fashion
father feed field figure file film finance fire fish fitness flat flight floor flower fly focus folder
food foot football force forest form forum frame free friend front fruit fun fund furniture game garage
garden gas gate gear gift girl glass goal gold golf grade grand grant graph green grid group growth guide
guitar gym habit hair half hall health heart heat help hero history hobby holiday home homework honey
horse hospital host hotel house housing idea image import inbox income index info inside insurance
island issue item job joke journal journey judge juice key kid kids kitchen knife lab label lake land
language laptop launch law lawn layer lead leader league lesson letter level library license light line
link list loan local lock log logo lunch machine magazine mail main manager map market match math meal
media medical meeting member memory menu message metal method middle milk mind mobile model mom money
monitor mood morning mother motor mountain mouse movie music name nature network news night node note
notes novel nurse office oil online open orange order outside owner page paint painting pair palace panel
paper parent park party pass password past patient pattern pay payment peace pen pension phone photo
piano picture piece pilot pipeline pizza plan planet plant plate play player plot pocket podcast poem
point police policy pool post power practice press price print prison private prize problem process
product profile program project property pub queen question quiz race radio rain range rate reader
recipe record red rent repair report research reserve rest restaurant review river road robot rock role
roof room root rose round route rule run running safety salary sale salt sample savings school science
score screen script sea search season seat second secret security seed server service set share shift
ship shirt shoe shop shopping show side sign signal site skill sky sleep slide snow soccer social soft
software son song sound source space speech sport sports spring square staff stage star start state
station status step stock store story street student studio study style sugar summer sun support survey
system table tank task tax taxes tea teacher team tech test text theory therapy thesis ticket time tool
tooth top tour town toy track trade traffic train training travel tree trip truck trust tv uncle union
unit university update user vacation van video view village visit voice wall war watch water wealth
weather web website wedding weight wife wind window wine winter wood word work worker workout world
writer writing yard yoga youth zone
""".split())

_DISTINCT_RE = re.compile(r"[0-9@/._+#-]|[a-z][A-Z]")


@lru_cache(maxsize=1)
def first_names() -> frozenset[str]:
    try:
        text = (Path(__file__).with_name("first_names.txt")).read_text(encoding="utf-8")
    except OSError:
        return frozenset()
    return frozenset(line.strip() for line in text.splitlines() if line.strip())


def is_broad(name: str) -> bool:
    """True for a one-word name that is an everyday word or a common first name."""
    name = (name or "").strip()
    if not name or len(name.split()) > 1:
        return False
    if _DISTINCT_RE.search(name):
        return False  # vixi-next, v2, LiteLLM, @sam
    word = name.lower()
    if len(word) < 3:
        return True
    from .matcher import STOPWORDS

    return word in COMMON_WORDS or word in STOPWORDS or word in first_names()


def broad_names(scope: dict) -> list[str]:
    """The scope's name and aliases that need backing up before they load it."""
    out: dict[str, str] = {}  # case-folded -> first spelling ("sam" and "Sam" are one name)
    for name in [scope.get("name") or ""] + list(scope.get("aliases") or []):
        if name and is_broad(name):
            out.setdefault(name.lower(), name)
    return list(out.values())
