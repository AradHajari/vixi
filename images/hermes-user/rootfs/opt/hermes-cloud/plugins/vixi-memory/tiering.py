"""Two-tier memory with per-tier sensitivity rules and a priority score. Pure functions, stdlib only.

Every fact carries a small metadata record, stored in the fact line's source parentheses so it survives every
rewrite of a node file and old files need no migration::

    - 2026-11-10 Moving to Lisbon in March (source: sess123 | t=s v=n n=2 ses=2 c=2026-11-08 e=2026-11-10 r=2026-11-10 u=2026-11-10 x=0 ls=sess123)

Fields: ``t`` tier (``s`` short-term, ``l`` long-term), ``v`` sensitivity (``n`` normal, ``p`` personal, ``s``
sensitive), ``n`` mention_count, ``ses`` distinct sessions that mentioned it, ``c`` created_at, ``e`` last_edited_at
(text changed), ``r`` last reinforced (re-mentioned), ``u`` last_used_at (selected into a prompt), ``x`` 1 when the user
wrote or edited it themselves, ``ls`` the last session that mentioned it.

Rules (RULES below is the table the docs and tests quote):

==========  =========================  =========================  =================================================
sensitivity short-term                 long-term                  injection
==========  =========================  =========================  =================================================
normal      default for new auto       promote at n>=3, ses>=2    profile block + per-turn recall
personal    allowed                    promote at n>=5, ses>=3    profile block + per-turn recall
sensitive   never (see below)          always                     per-turn recall only, when directly relevant;
                                                                  never in the profile block, never in shared chats
secret      refused (store.scan_secret): credentials are never stored
==========  =========================  =========================  =================================================

A sensitive fact (health, money, identity documents, beliefs ...) is kept long-term from the first mention: a user who
said "I have ADHD" expects it to be known next month. What protects it is where it may appear (recall-only, never the
profile block, never a shared chat), not how soon it is dropped.

Short-term is for what is true only for a while: a dated fact (``til``: the day it stops being current, "dentist on
2026-11-20") or in-progress context with no date ("this week I'm ..."). A dated fact leaves DATED_GRACE_DAYS after its
day; an undated one SHORT_TTL_DAYS after its last reinforcement. Leaving means the ARCHIVE (archive.py: still
searchable, restorable in the app), never deletion. Facts of a named effort (``projects/<name>``, ``learning/<name>``:
a job search, a course) are long-term: they belong to something ongoing and are archived with it (store.PROJECT_IDLE_DAYS), not one by one.
A user edit, an app add or an explicit "remember ..." / "always ..." writes long-term at once.

Every fact has a stable ``id`` (8 hex) that survives edits and moves: links, usage and history are keyed by it.
``g`` holds an English rendering of a fact written in another language (url-quoted), so the rules that read words
(sensitivity, food constraints, slots, lexical search) work in every language.

Priority (selection under a prompt budget)::

    score = relevance x recency x frequency x tier x edit_boost
    recency   = 0.5 ** (age_days / half_life), age from max(last_edited_at, last_used_at); half-life 3 days short, 90 long; floor 0.05
    frequency = 1 + 0.25 * ln(mention_count)
    tier      = 1.0 long, 0.85 short
    edit_boost= 1.25 when the user wrote or edited it

Deterministic: the same files and the same ``today`` give the same order (ties break on (node, text)).
"""
from __future__ import annotations

import hashlib
import math
import re
from urllib.parse import quote, unquote
from dataclasses import dataclass, replace
from datetime import date

SHORT_TTL_DAYS = 14
EPISODIC_DAYS = 90                         # an episodic fact nobody recalled or mentioned again for this long goes to the archive
DATED_GRACE_DAYS = 7                       # a dated fact stays this long after its day ("how did the interview go?")
ONGOING_BRANCHES = ("projects", "learning")   # facts of something the user keeps working on: never transient
HALF_LIFE = {"s": 3.0, "l": 90.0}
TIER_WEIGHT = {"s": 0.85, "l": 1.0}
EDIT_BOOST = 1.25
FREQ_SLOPE = 0.25
RECENCY_FLOOR = 0.05
PROMOTE = {"n": (3, 2), "p": (5, 3)}      # sensitivity -> (mention_count, sessions); sensitive never auto-promotes
LEGACY_SHORT_DAYS = 2                      # an old line with no metadata, written this recently and not by the user, is short-term
RULES = {
    "secret": "refused",
    "sensitive": "long-term; recall-only when directly relevant; never profile/shared",
    "personal": "promote at n>=5 and >=3 sessions",
    "normal": "promote at n>=3 and >=2 sessions",
}

# ------------------------------------------------------------------------------------------- sensitivity
_SENSITIVE = re.compile(r"""(?ix)\b(?:
    allerg\w*|diagnos\w*|medicat\w*|prescri\w*|therap(?:y|ist)\b|diabet\w*|cancer|hiv|pregnan\w*|depress\w*|anxiety|
    adhd|autis\w*|bipolar|surgery|chemo\w*|disorder|disabilit\w*|insulin|blood\s+pressure|mental\s+health|
    salary|income|debt|loan|mortgage|credit\s+score|net\s+worth|bank\s+account|account\s+number|iban|routing\s+number|
    tax(?:es)?\s+(?:id|return)|bankrupt\w*|
    passport|driver'?s?\s+licen[sc]e|social\s+(?:security|insurance)|ssn|sin\s+number|national\s+id|visa\s+number|
    immigration\s+status|
    sexual\s+orientation|gay|lesbian|bisexual|transgender|religio\w*|political\s+(?:party|views?)|
    criminal\s+record|arrest\w*|convict\w*|probation|
    miscarr\w*|abortion|infertil\w*|fertility|ivf|alcoholi\w*|addict\w*|rehab|sobriety|in\s+recovery|
    antidepress\w*|anti-?anxiety|ssri|ozempic|wegovy|chemotherapy|dialysis|epilep\w*|seizures?|asthma\w*|migraines?|
    ptsd|ocd|dyslexi\w*|eating\s+disorder|anorexi\w*|bulimi\w*|suicid\w*|self[- ]harm|panic\s+attacks?|psychiatr\w*|
    herpes|chronic\s+\w+|tumou?r|stroke|heart\s+(?:attack|condition)|
    muslim|catholic|jewish|hindu|buddhist|sikh|atheist|mormon|protestant|orthodox|
    queer|non-?binary|asexual|came\s+out|
    owe[sd]?|bailiff|foreclos\w*|evict\w*|unemploy\w*\s+benefit|welfare|food\s+stamps|child\s+support|alimony|
    asylum|refugee|undocumented|deport\w*|green\s+card|work\s+permit|
    custody|restraining\s+order|lawsuit|sued|
    # the same things in other languages (the model's English rendering covers the rest)
    al[eé]rgi\w*|allergi\w*|intol[eé]ran\w*|diab[eé]t\w*|diagn[oó]s\w*|diagnosti\w*|m[eé]dica\w*|medika\w*|
    enceinte|embaraz\w*|schwanger\w*|gr[aá]vida|incinta|d[eé]pres\w*|depresi\w*|
    salaire|salario|sal[aá]rio|gehalt|stipendio|dette|deuda|d[ií]vida|schulden|debito|hypoth[eè]que|hipoteca|hypothek|
    passeport|pasaporte|passaporte|reisepass|passaporto
)\b""")
_STREET = re.compile(r"(?i)\b\d{1,5}\s+[A-Za-z0-9.' -]{2,30}\s+(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|court|ct|way)\b")
_MINOR = re.compile(r"(?i)\bmy\s+(?:\d{1,2}[- ]year[- ]old\s+)?(?:son|daughter|kid|child|baby|toddler)\b.{0,60}\b(?:school|born|birthday|age[sd]?|\d{1,2}\s*(?:years?|yo)\b)")
_THIRD_PARTY_PRIVATE = re.compile(r"(?i)\b(?:told me in confidence|secret(?:ly)?|between us|private(?:ly)?|confidential)\b")
_PERSONAL = re.compile(r"""(?ix)\b(?:birthday|born|married|divorc\w*|girlfriend|boyfriend|partner|husband|wife|ex[- ]\w+|
    my\s+(?:mom|mother|dad|father|sister|brother|son|daughter|kid|child)|live[sd]?\s+in|home\s+city|address|phone\s+number|
    email\s+address|relationship|dating|nationality|age\s+is|years\s+old)\b""")


# a protective constraint the user states about themselves or someone they feed/care for: forgetting it is harmful, so
# it is kept long-term even when auto-saved (it stays "sensitive" for injection: recall-only, never the profile block)
SAFETY = re.compile(r"(?i)\b(?:allerg\w*|intoleran\w*|celiac|coeliac|diabet\w*|anaphyla\w*|epipen|insulin)\b")


def classify(text: str) -> str:
    """``s`` sensitive, ``p`` personal, ``n`` normal, from the fact's own words."""
    t = text or ""
    if _SENSITIVE.search(t) or _STREET.search(t) or _MINOR.search(t) or _THIRD_PARTY_PRIVATE.search(t):
        return "s"
    return "p" if _PERSONAL.search(t) else "n"


_EXPLICIT = re.compile(r"(?i)^\s*(?:(?:ok(?:ay)?|so|please|btw|and)\s*,?\s+)*(?:remember(?:\s+that)?|always|never forget|don'?t forget|keep in mind)\b|\bremember (?:this|that)\b")


def explicit_request(text: str) -> bool:
    """The user's own words ask to keep it ("Remember that ...", "Always ...")."""
    return bool(_EXPLICIT.search(text or ""))


# Time-bound context is short-term: the words must say WHEN ("today", "this week", "next month"). How the user describes
# a standing state ("currently", "these days", "I'm working on", "I'm going to university") does not make it temporary:
# a job said with "currently" is still their job next month.
_TRANSIENT = re.compile(r"""(?ix)\b(?:today|tonight|tomorrow|yesterday|this\s+(?:week|weekend|morning|afternoon|evening|month)|
    next\s+(?:week|weekend|month)|right\s+now|at\s+the\s+moment|for\s+now|
    this\s+(?:coming\s+)?(?:friday|monday|tuesday|wednesday|thursday|saturday|sunday)|
    (?:on|by|until)\s+(?:friday|monday|tuesday|wednesday|thursday|saturday|sunday))\b""")


def initial_tier(text: str, path: str = "", explicit: bool = False, until: str = "") -> str:
    """Short-term for a dated fact (``until``) and for in-progress or time-bound context with no date ("this weekend",
    "right now"); long-term for standing facts (people, preferences, where they live), for anything the user asked to
    remember, and for the facts of something ongoing (``projects/``, ``learning/``): those live as long as it does."""
    if explicit:
        return "l"
    if until:
        return "s"
    parts = (path or "").split("/")
    top = parts[0]
    if top in ONGOING_BRANCHES and len(parts) >= 2:      # projects/job-search, learning/statistics-101: a named effort
        return "l"
    return "s" if _TRANSIENT.search(text or "") and top not in ("people", "about", "preferences") else "l"


# ------------------------------------------------------------------------------------------- episodic vs semantic
# Semantic memory is what is true about the user (who they are, what they like, who is in their life); episodic memory
# is one experience at one time ("I saw a heron by the river", "I lost my umbrella yesterday", "I'm reading a thriller").
# An episode is kept and found by search and per-turn recall when a request points at it, but it is not part of the
# always-on profile block, and it fades to the archive EPISODIC_DAYS after it was last recalled or mentioned. Said again
# with "remember ..." or "important" it consolidates into semantic memory (reinforce); a plain repeat only keeps it fresh. The store adds what words cannot show: a fact that
# fills a single-valued slot ("I bought a Tesla": the user's car) or is said as a change is never an episode.
_EP_LIFE = re.compile(r"""(?ix)\b(?:moved|relocated|started|joined|quit|left|switched|graduated|married|engaged|divorced|
    adopted|born|hired|promoted|retired|diagnosed|became|signed|enrolled|bought\s+(?:a|an|our|my)\s+(?:house|home|flat|
    apartment|condo|car)|had\s+(?:a|our|my)\s+(?:baby|son|daughter)|lost\s+(?:my|our)\s+(?:job|mother|father|mom|dad|
    husband|wife|partner|brother|sister|grandmother|grandfather)|got\s+(?:a|an|my)\s+(?:dog|cat|puppy|kitten|pet|job|
    tattoo|degree|diploma|licen[cs]e|visa|citizenship)|new\s+(?:job|role|position|car|phone|home|house|apartment|flat|manager|boss|partner|address))\b""")
# a named possession bought or got ("I bought a Tesla Model 3", "got a new iPhone 17"): what the user owns now
_EP_OWN = re.compile(r"\b(?:[Bb]ought|[Gg]ot|[Pp]icked up|[Ll]eased)\s+(?:a|an|my|our)\s+(?:new\s+|used\s+)?[A-Z][\w-]+")
_EP_STANDING = re.compile(r"(?i)\b(?:always|usually|every|each|often|never|tend to|love|loves|hate|hates|prefer|prefers|"
                          r"favou?rite|allergic|since|for (?:\d+|many|several|a few) years)\b")
_EP_TIME = re.compile(r"""(?ix)\b(?:today|tonight|yesterday|last\s+(?:night|evening|weekend|week|monday|tuesday|wednesday|
    thursday|friday|saturday|sunday)|this\s+(?:morning|afternoon|evening)|earlier\s+today|the\s+other\s+day|just\s+now|
    again)\b""")
_EP_PAST = re.compile(r"""(?ix)^\s*(?:I|we)\s+(?:just\s+|finally\s+|accidentally\s+)?(?:
    watched|saw|spotted|noticed|found|bought|ordered|tried|ate|had\s+(?:a|an|some|the)\b|cooked|baked|made|cleaned|fixed|
    had\s+\S+(?:\s+\S+)?\s+for\s+(?:breakfast|brunch|lunch|dinner|supper)|
    visited|went|walked|ran|hiked|biked|swam|lost|dreamt|dreamed|heard|listened|finished|played|picked\s+up|took|caught|
    spent|got\s+(?:a|an|some|caught|stuck|soaked|lost)\b|missed|forgot|broke|spilled|tidied|painted|repaired)\b""")
_EP_NOW = re.compile(r"(?ix)^\s*I(?:'m|\s+am)\s+(?:currently\s+)?(?:reading|watching|listening\s+to|playing|binging|"
                     r"re-?watching|feeling)\b")
_EP_THING = re.compile(r"(?i)^\s*(?:my|our|the)\s+(?:[\w'’-]+\s+){0,3}(?:was|were|got|is)\s+(?:late|cancel+ed|delayed|broken|"
                       r"(?:stolen|lost))\b|\b(?:visited|came by|stopped by)\b")
_EP_WEATHER = re.compile(r"(?i)^\s*it\s+(?:rained|snowed|poured|hailed|was\s+(?:sunny|freezing|so\s+hot|so\s+cold|windy))\b")
_EP_KEEP_BRANCHES = ("people", "projects", "learning")      # a person's fact, a step of a named effort


def episodic(text: str, path: str = "") -> bool:
    """A one-off experience, not a standing fact about the user (see above). Conservative: when in doubt, semantic."""
    t = " ".join((text or "").split())
    if not t or (path or "").split("/", 1)[0] in _EP_KEEP_BRANCHES:
        return False
    if _EP_LIFE.search(t) or _EP_OWN.search(t) or _EP_STANDING.search(t) or _RECURRING.search(t):
        return False
    if _EP_PAST.search(t) or _EP_NOW.search(t) or _EP_WEATHER.search(t):
        return True
    return bool(_EP_THING.search(t) and _EP_TIME.search(t))


# an ISO day: the only form ``until`` takes
_ISO_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def clean_until(value: str) -> str:
    v = (value or "").strip()[:10]
    if not _ISO_DAY.match(v):
        return ""
    try:
        date.fromisoformat(v)
    except ValueError:
        return ""
    return v


# a fact that comes back every year (or week) has no day it stops being true: "our anniversary is June 2", "I kayak in
# the Bay of Fundy every summer"
_RECURRING = re.compile(r"(?i)\b(?:every|each|annual(?:ly)?|yearly|birthdays?|anniversar(?:y|ies))\b")


def plausible_until(until: str, text: str, today_: str) -> str:
    """The ``until`` a model gave for a fact it is saving now, made safe: none for a recurring fact, and a day already
    gone by that the fact's words do not name (a month with the wrong year: "a charity ride in August" said in
    November and dated to the August just past) moves to that day's next occurrence. Dropping the date or moving it
    forward only keeps a fact longer; a wrong past date would archive it at once."""
    until = clean_until(until)
    if not until or _RECURRING.search(text or ""):
        return ""
    try:
        t = date.fromisoformat(today_[:10])
        u = date.fromisoformat(until)
    except ValueError:
        return until
    if u >= t or until[:4] in (text or "") or until in (text or ""):
        return until
    for years in range(1, 3):
        try:
            v = u.replace(year=u.year + years)
        except ValueError:          # 29 February
            v = u.replace(year=u.year + years, day=28)
        if v >= t:
            return v.isoformat()
    return until


SENS_ORDER = {"n": 0, "p": 1, "s": 2}
_SENS_WORD = {"normal": "n", "personal": "p", "sensitive": "s", "n": "n", "p": "p", "s": "s"}


def sens_code(word: str) -> str:
    """``normal`` / ``personal`` / ``sensitive`` (what the model and the app say) -> n / p / s; "" when unknown."""
    return _SENS_WORD.get((word or "").strip().lower(), "")


def strongest(*codes: str) -> str:
    """The most protective of several sensitivity codes: a model's label never lowers what the words show."""
    return max((c for c in codes if c in SENS_ORDER), key=lambda c: SENS_ORDER[c], default="n")


def new_id(node: str, text: str) -> str:
    """The id a fact gets when it has none: a hash of where and what it is (so a line written before ids existed gets
    the same id every time it is read, and the links learned for it still fit). Stored from the first rewrite on."""
    return hashlib.sha1(f"{node}\x00{' '.join((text or '').lower().split())}".encode()).hexdigest()[:8]


# ------------------------------------------------------------------------------------------- metadata record
@dataclass(frozen=True)
class Meta:
    tier: str = "l"
    sens: str = "n"
    n: int = 1
    ses: int = 1
    created: str = ""
    edited: str = ""
    reinforced: str = ""
    used: str = ""
    user: int = 0
    last_session: str = ""
    stab: float = 0.0       # memory stability in days (0 = the tier's default); grows more when reinforcement is spaced
    imp: int = 0            # 1 = the user stressed it ("important", "never forget"): salience
    id: str = ""            # stable identity (8 hex): survives edits and moves
    until: str = ""         # ISO day a dated fact stops being current ("" = no date)
    gloss: str = ""         # English rendering of a fact written in another language
    kind: str = ""          # "e" = episodic (a one-off experience: "I saw a heron by the river"); "" = semantic

    def as_dict(self) -> dict:
        return {"tier": "short" if self.tier == "s" else "long",
                "sensitivity": {"n": "normal", "p": "personal", "s": "sensitive"}[self.sens],
                "mention_count": self.n, "sessions": self.ses, "created_at": self.created,
                "last_edited_at": self.edited, "last_reinforced_at": self.reinforced, "last_used_at": self.used,
                "user_edited": bool(self.user), "id": self.id, "until": self.until,
                "kind": "episodic" if self.kind == "e" else "semantic",
                **({"english": self.gloss} if self.gloss else {})}


_KEYS = {"t": "tier", "v": "sens", "n": "n", "ses": "ses", "c": "created", "e": "edited", "r": "reinforced", "u": "used",
         "x": "user", "ls": "last_session", "s": "stab", "i": "imp", "id": "id", "til": "until", "g": "gloss", "k": "kind"}
_PACK = re.compile(r"^(.*?)(?: \| (t=[sl] .*))?$", re.S)


def unpack(raw: str, fact: str = "", day: str = "", today: str | None = None, node: str = "") -> tuple[str, Meta]:
    """(plain source, Meta) from a stored source string. A line with no metadata is a legacy fact: long-term/normal,
    except one written within LEGACY_SHORT_DAYS by a session (not the user's app) which is short-term. A line with no
    id gets ``new_id(node, fact)``."""
    m = _PACK.match(raw or "")
    src, blob = (m.group(1), m.group(2)) if m else (raw or "", None)
    if not blob:
        short = bool(src) and not src.startswith(("api_", "import", "app")) and _age(day, today) <= LEGACY_SHORT_DAYS and initial_tier(fact) == "s"
        sens = classify(fact)
        return src, Meta(tier="s" if short and sens != "s" else "l", sens=sens, created=day, edited=day, reinforced=day,
                         last_session=src[:16], id=new_id(node, fact))
    kv = dict(p.split("=", 1) for p in blob.split() if "=" in p)
    f: dict = {"created": day, "edited": day, "reinforced": day}
    for k, name in _KEYS.items():
        if k in kv:
            f[name] = kv[k]
    for k in ("n", "ses", "user", "imp"):
        if k in f:
            try:
                f[k] = int(f[k])
            except ValueError:
                f.pop(k)
    if "stab" in f:
        try:
            f["stab"] = float(f["stab"])
        except ValueError:
            f.pop("stab")
    if f.get("tier") not in ("s", "l"):
        f["tier"] = "l"
    if f.get("sens") not in SENS_ORDER:
        f["sens"] = classify(fact)
    f["until"] = clean_until(f.get("until", ""))
    if f.get("kind") != "e":
        f["kind"] = ""
    if "gloss" in f:
        f["gloss"] = unquote(f["gloss"])[:GLOSS_MAX]
    if not re.fullmatch(r"[0-9a-f]{6,16}", f.get("id") or ""):
        f["id"] = new_id(node, fact)
    return src, Meta(**f)


GLOSS_MAX = 400


def clean_source(src: str) -> str:
    """A source label as it may be stored: one line, no parenthesis (it closes the line's source field) and no
    metadata separator (a file someone imports must not be able to write tier or sensitivity fields)."""
    s = " ".join((src or "").split()).replace("(", "[").replace(")", "]")
    return s.split(" | ")[0].replace("|", "/")[:80]


def pack(src: str, meta: Meta, day: str = "") -> str:
    """The stored source string. Fields at their default are left out (n=1, ses=1, c/e/r = the line's date, no use,
    not user-written), so a typical fact carries ~30 extra characters."""
    src = clean_source(src)
    kv = [f"t={meta.tier}", f"v={meta.sens}"]
    if meta.id:
        kv.append(f"id={meta.id}")
    if meta.n != 1:
        kv.append(f"n={meta.n}")
    if meta.ses != 1:
        kv.append(f"ses={meta.ses}")
    for k, val in (("c", meta.created), ("e", meta.edited), ("r", meta.reinforced)):
        if val and val != day:
            kv.append(f"{k}={val}")
    if meta.used:
        kv.append(f"u={meta.used}")
    if meta.user:
        kv.append("x=1")
    if meta.stab:
        kv.append(f"s={meta.stab:g}")
    if meta.imp:
        kv.append("i=1")
    if meta.until:
        kv.append(f"til={meta.until}")
    if meta.gloss:
        kv.append("g=" + quote(meta.gloss[:GLOSS_MAX], safe=""))
    if meta.kind == "e":
        kv.append("k=e")
    if meta.last_session:
        kv.append("ls=" + re.sub(r"[\s()|]+", "_", meta.last_session))
    return f"{src} | {' '.join(kv)}".strip()


def new_meta(text: str, source: str, today: str, path: str = "", explicit: bool = False, user: bool = False,
             important: bool = False, sens: str = "", until: str = "", gloss: str = "", kind: str = "") -> Meta:
    """Metadata of a fact written now. ``sens`` is the writer's label (the model's or the app's); the stored
    sensitivity is the most protective of it and what the words (and their English rendering) show. User writes,
    explicit requests and sensitive facts are long-term at once."""
    sens = strongest(sens_code(sens), classify(text), classify(gloss) if gloss else "n")
    until = clean_until(until)
    explicit = explicit or user or important
    tier = "l" if sens == "s" else initial_tier(gloss or text, path, explicit, until)
    return Meta(tier=tier, sens=sens, n=1, ses=1, created=today, edited=today, reinforced=today, used="",
                user=1 if user else 0, last_session=source[:16], imp=1 if important or salient(text) else 0,
                id=new_id(path, text), until=until, gloss=(gloss or "")[:GLOSS_MAX],
                kind="e" if kind == "e" and not explicit and sens != "s" else "")


def reinforce(meta: Meta, source: str, today: str, explicit: bool = False, important: bool = False) -> Meta:
    """The fact was mentioned again: count it, count a new session, maybe promote."""
    ses = meta.ses + (1 if source and source[:16] != meta.last_session else 0)
    out = replace(meta, n=meta.n + 1, ses=ses, last_session=source[:16] or meta.last_session,
                  stab=grow(meta, today, SPACING_GAIN), reinforced=today)
    if important:
        out = replace(out, imp=1)
    if out.kind == "e" and (explicit or important):
        # consolidation: an experience the user asks to keep becomes part of who they are. A plain repeat ("it rained
        # all day here", said again a month later) is another episode of the same kind: it only keeps the memory
        # fresh (its EPISODIC_DAYS clock restarts), it does not make small talk part of the profile
        out = replace(out, kind="")
    return promote(out, explicit)


def edit(meta: Meta, text: str, source: str, today: str, user: bool = False, sens: str = "", until: str | None = None,
         gloss: str | None = None) -> Meta:
    """The fact's text changed (a newer value or a user edit): the latest edit wins; a user edit is long-term. The id
    stays. ``until`` / ``gloss``: None keeps the old one (the English rendering of the old text is dropped unless a new
    one comes with the new text)."""
    gloss = "" if gloss is None else gloss[:GLOSS_MAX]
    sens = strongest(sens_code(sens), classify(text), classify(gloss) if gloss else "n")
    out = replace(meta, sens=sens, edited=today, reinforced=today, last_session=source[:16] or meta.last_session,
                  imp=1 if meta.imp or salient(text) else 0, gloss=gloss,
                  until=meta.until if until is None else clean_until(until))
    if user or sens == "s":
        out = replace(out, user=1 if user else out.user, tier="l", kind="")
    return out


# ------------------------------------------------------------------------------------------- forgetting curve
# Retrievability R = exp(-idle_days / S). Each reinforcement multiplies the stability S by 1 + gain * (1 - R): a repeat
# after the memory has faded (spaced) strengthens it a lot, a repeat while it is still fresh (massed) barely at all.
SPACING_GAIN = 1.5
RETRIEVAL_GAIN = 0.5        # being selected into a prompt (retrieval practice) counts, at a third of a spoken reinforcement
IMPORTANCE_STAB = 2.0       # a stressed memory starts twice as stable
PRIMING = 1.15              # priority factor of a stressed memory
STAB_MAX = 3650.0
_SALIENT = re.compile(r"(?i)\b(?:important|very important|never forget|don'?t ever forget|must remember|always remember|"
                      r"critical|really matters?|top priority|essential|non-?negotiable)\b")


def salient(text: str) -> bool:
    """The user stressed it: an explicit importance cue."""
    return bool(_SALIENT.search(text or ""))


def base_stability(meta: Meta) -> float:
    s = meta.stab or HALF_LIFE[meta.tier] / math.log(2)
    return s * IMPORTANCE_STAB if meta.imp and not meta.stab else s


def retrievability(meta: Meta, today: str | None = None) -> float:
    stamp = max(meta.edited or "", meta.used or "", meta.reinforced or "") or meta.created
    return math.exp(-max(0.0, _age(stamp, today)) / base_stability(meta))


def grow(meta: Meta, today: str | None, gain: float) -> float:
    """The stability after one more reinforcement today."""
    return round(min(STAB_MAX, base_stability(meta) * (1.0 + gain * (1.0 - retrievability(meta, today)))), 2)


def touch_used(meta: Meta, today: str) -> Meta:
    """Selected into a prompt today: retrieval practice (spaced uses strengthen, a second use the same day does not)."""
    if meta.used == today:
        return meta
    return replace(meta, used=today, stab=grow(meta, today, RETRIEVAL_GAIN))


def promote(meta: Meta, explicit: bool = False) -> Meta:
    if meta.tier == "l":
        return meta
    if explicit and meta.sens != "s":
        return replace(meta, tier="l")
    need = PROMOTE.get(meta.sens)       # sensitive: None, never automatic
    if need and meta.n >= need[0] and meta.ses >= need[1]:
        return replace(meta, tier="l")
    return meta


def today() -> str:
    """Today where the user is (upstream ``hermes_time`` reads ``timezone:`` from config.yaml; gateway only), else the
    process's day. A fact said at 23:30 in Toronto is dated that day, not the next one in UTC."""
    try:
        import hermes_time  # type: ignore  # noqa: PLC0415
        return hermes_time.now().date().isoformat()
    except Exception:  # noqa: BLE001 - the sidecar, tests
        return date.today().isoformat()


def _age(day: str, today_: str | None = None) -> float:
    """Whole days from ``day`` to today (negative when ``day`` is still ahead: a dated fact not yet due)."""
    try:
        d = date.fromisoformat((day or "")[:10])
    except ValueError:
        return 0.0
    return (date.fromisoformat(today_ or today()) - d).days


def expired(meta: Meta, today: str | None = None) -> bool:
    """A short-term fact that is no longer current: a dated one DATED_GRACE_DAYS after its day, an undated one
    SHORT_TTL_DAYS after its last reinforcement. Never a long-term, user-written or sensitive fact."""
    if meta.user or meta.sens == "s":
        return False
    if meta.kind == "e" and not (meta.until and _age(meta.until, today) <= 0):
        # an experience fades unless it is recalled (used) or mentioned again: EPISODIC_DAYS after the last of those
        return _age(max(meta.reinforced or "", meta.used or "", meta.edited or "") or meta.created, today) > EPISODIC_DAYS \
            or (meta.tier == "s" and bool(meta.until) and _age(meta.until, today) > DATED_GRACE_DAYS)
    if meta.tier != "s":
        return False
    if meta.until:
        return _age(meta.until, today) > DATED_GRACE_DAYS
    return _age(meta.reinforced or meta.edited or meta.created, today) > SHORT_TTL_DAYS


def past(meta: Meta, today: str | None = None) -> bool:
    """A dated fact whose day has gone by (still kept for DATED_GRACE_DAYS): shown as past, not as a plan."""
    return bool(meta.until) and _age(meta.until, today) > 0


def components(meta: Meta, relevance: float = 1.0, today: str | None = None) -> dict:
    stamp = max(meta.edited or "", meta.used or "", meta.reinforced or "") or meta.created
    age = max(0.0, _age(stamp, today))
    rec = max(RECENCY_FLOOR, retrievability(meta, today))
    freq = 1.0 + FREQ_SLOPE * math.log(max(1, meta.n))
    tw = TIER_WEIGHT[meta.tier]
    eb = (EDIT_BOOST if meta.user else 1.0) * (PRIMING if meta.imp else 1.0)
    return {"relevance": round(relevance, 4), "recency": round(rec, 4), "frequency": round(freq, 4), "tier": tw,
            "edit_boost": eb, "age_days": age, "score": round(relevance * rec * freq * tw * eb, 6)}


def priority(meta: Meta, relevance: float = 1.0, today: str | None = None) -> float:
    return components(meta, relevance, today)["score"]


def injectable(meta: Meta, directly_relevant: bool, shared: bool = False, profile: bool = False) -> bool:
    """Sensitivity gate for prompt injection."""
    if meta.sens != "s":
        return True
    return directly_relevant and not shared and not profile
