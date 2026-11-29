"""Post-turn memory writer (docs/qa/2026-10-29/tree/rounds/round-3.md, R3-C4; reworked in the round-3 fix).

A backstop, not a replacement: the chat model still saves the lasting facts it hears in the turn (Memory prompt,
memory_tree description and the self/memory leaf are unchanged). After the turn ``VixiMemoryProvider.sync_turn``
(upstream's background worker) calls ``maybe_write``:
1. ``statements``: a lexical check, ~0 ms, no model call. It keeps the user's statements (not questions or requests
   to the assistant) about themselves or a person in their life, including a fact said after a request in the same
   sentence ("..., I'm X btw"). Recall matters more than precision here: what it lets through is judged by step 2,
   and what it misses was the chat model's to save anyway.
   A fact can start anywhere in a sentence, punctuated or not ("find me a printer under 300 i live in montreal",
   QA-011); ``_clauses`` cuts before a first-person subject unless the request embeds it.
2. When every such statement is already in the store (``MemoryTree.known``: the chat model saved it, or a turn before
   did), no call. Otherwise one small call on the plan's Fast model, else the chat model (``upstream_complete``), with
   the user message, the reply, the turn's tool calls, the memory outline and its node list, and a short policy. No tool
   schemas. It answers JSON ``{"remember": [{"fact", "path", "sensitivity", "until", "english"}], "update": [{"old_text",
   "new_text", "until", "english"}], "forget": [{"old_text"}], "describe": [{"path", "summary"}]}``: the model reads
   the fact once and says what the word rules cannot know in every language (how private it is, the day it is for,
   what it says in English), and keeps the summary of an ongoing effort (``projects/<name>``) current.
   Cost (bench R4-H3): the request is the fixed POLICY, then the memory snapshot (outline + nodes, reused while fresh,
   ``_snapshot``), then the turn; both stable parts carry a cache point, so repeated writer calls pay a cache read for
   them. A message longer than USER_MAX_CHARS is read in consecutive windows (``windows``), not head + tail.
3. Each item goes through the store as a model write would (``MemoryTree.remember`` / ``update``): dedup, slot
   replacement, secret and procedure refusal, never-fuzzy delete. A fact about a named person is filed under
   ``people/<name>`` (any other path the model gives it is dropped). A fact the user deleted in the app is not saved.
   The gate also lets a message in another language through (``foreign_statements``, QA-103): the lexical rules above
   are English, so a French/Spanish/German/... or non-Latin-script message goes to the Fast model, which reads any
   language (its policy says to save in the user's words).
   The writer reads every user message of the turn: the first one, and each steer delivered after a tool batch
   (``turn_user_texts``, QA-102). A stopped or Send-now-ended turn is written too (``sync_interrupted_turn`` in the
   provider; patch p21 is the upstream seam).
Off with ``memory.background_writer: false`` (config.yaml; rollback without a new image), for school accounts, and
whenever the account's safety settings are not known (``personal_account`` fails closed).
"""
from __future__ import annotations

import json
import logging
import re
import sys
import time
from typing import Any, Callable, Optional

from . import tiering
from .store import _CHANGE, _NOT_NAMES, _RELATIONS, MemoryError, MemoryTree, _slug, check_path, is_forgotten, subject_of

logger = logging.getLogger("vixi_memory.writer")

MAX_ITEMS = 8
REPLY_MAX_CHARS = 700
USER_MAX_CHARS = 6000        # what the gate and the model read of one message at a time: a longer one is read in windows
USER_HEAD_CHARS = 4500       # _fit (head + tail) stays for the cheap lexical checks of a long message
MAX_WINDOWS = 8              # a pasted book is not read whole: at most 8 windows (48K chars) per message, in order
TOOLS_MAX_CHARS = 600
MAX_TOKENS = 400
NO_THINKING = {"enabled": False, "effort": "none"}

# ---------------------------------------------------------------------------------------------------- 1. the gate
_DONT = re.compile(r"(?i)\b(?:do\s*n[o']?t|never|please don'?t)\s+(?:remember|save|store|keep|note)\b|"
                   r"\b(?:off the record|forget (?:this|that|it|what i said))\b")
# Discourse openers: up to four words closed by a comma or colon ("By the way, ..."), or one filler word.
_LEAD = re.compile(r"(?i)^(?:(?:[a-z']+\s+){0,3}[a-z']+\s*[,:]\s+|(?:btw|fyi|also|oh|and|but|so|well|ok|okay|actually|"
                   r"anyway|remember(?:\s+that)?)\s+)+")
_TAIL = re.compile(r"(?i)[\s,]+(?:btw|fyi|by the way|too|as well|lol|haha)$")
_SELF = ("i", "i'm", "i’m", "im", "i've", "i’ve", "i'd", "i’d", "i'll", "i’ll", "we", "we're", "we’re", "we've",
         "we’ve", "our", "my", "me")
_ASK = frozenset((
    "what what's whats who who's whos whom whose when where where's why how how's which is are was were do does did can "
    "could will would should shall may might has have had").split())
_FACT_VERB = re.compile(
    r"(?i)(?:\b(?:am|im|is|are|was|were|be|been|being|have|has|had|got|get|gets|getting|live|lives|lived|living|"
    r"moved|moving|work|works|worked|working|started|start|starts|bought|buy|own|owns|drive|drives|study|studies|studying|"
    r"learn|learning|prefer|prefers|like|likes|liked|love|loves|loved|hate|hates|take|takes|eat|eats|"
    r"drink|drinks|use|uses|switched|sold|left|quit|joined|signed|launch|launching|fly|flying|allergic|called|named|"
    r"need|needs|want|wants|always|never|usually|became|married|born|teach|teaches|play|plays|run|runs|go|goes|going|"
    r"passed|died|broke|divorced|separated|engaged|pregnant|expecting|adopted|retired|graduated|lost|turned|turns|"
    r"diagnosed|recovering|grew|raised|pay|pays|handle|handles|manage|manages|speak|speaks|support|"
    r"supports|follow|follows|enjoy|enjoys|into)\b|['’](?:m|re|s|ve|d)\b)")
_TO_ASSISTANT = re.compile(r"(?i)\b(?:you|your|yours|vixi)\b")
# "I'd like" / "we'd like" take the request's object like "want" does; "I'd like my answers short" stays a preference.
_REQUEST = re.compile(r"(?i)^(?:i|we)(?:\s+(?:want|need|would\s+like)|['’]d\s+like)\s+(?:a|an|some|the|you|help|"
                      r"it|this|that|"
                      r"to\s+(?:get|find|know|make|see|book|buy|order|write|send|check|plan|create|draft|fix))\b")
# Capitalised first words that are not people: requests, connectives, and the store's own list.
_NOT_A_NAME = frozenset(w.lower() for w in _NOT_NAMES) | frozenset((
    "if when while after before then there here this that these those it its use open go make find check put list add "
    "post play download take look fill turn convert give search show tell send read write run book pay remind every "
    "stop solve quiz plot save connect explain help create draw summarise summarize translate compare plan schedule "
    "set start keep let please can could would should what who where why how which is are was do does did need want "
    "suggest recommend get try text call email message ping reply forward share print edit fix update delete remove "
    "cancel move copy paste sort order buy sign login log install upload type click scroll navigate browse visit "
    "today tomorrow yesterday tonight on in at for from with to by about into of a an the all any some no yes hi hey "
    "hello thanks thank sorry just").split())
_KIN = _RELATIONS | frozenset("grandma grandpa granny nana nan gran mama papa mum mommy daddy baby kids family".split())
# Where a clause starts inside a sentence (_clauses): after , ; : or a spaced dash, and, since people type run-on
# lowercase messages ("find me a printer under 300 i live in montreal"), before a first-person subject or
# "my/our <relation>" that begins a new clause: not one the request embeds. Embedded are a subject after a
# subordinator ("text Sarah that I'm late") or a question's auxiliary ("where does my brother work"), and a relative
# clause, whose verb is a wish for this task or lacks its object ("a dinner I can make", "the language I'm learning",
# "the tabs I have open").
_PUNCT_CUT = re.compile(r"\s*(?:[,;:]|\s[–—-])\s+")
_SUBJECT_AT = re.compile(r"(?i)(?<=\s)(?:(?:i|im|i['’](?:m|ve|d|ll)|we|we['’](?:re|ve))\s|(?:my|our)\s+(?:"
                         + "|".join(sorted(_KIN)) + r")\b)")
_EMBEDS = _ASK | frozenset("am that which whatever whenever whether if because as than so though although unless until "
                           "while".split())
_RELATIVE = re.compile(
    r"(?i)^(?:i|im|i['’](?:m|ve|d|ll)|we|we['’](?:re|ve))\s+(?:"
    r"(?:can|could|would|will|should|might|may|must|shall)\b|"           # a wish for this task
    r"(?:\w+\s+)?\w+ing$|"                                               # an object-less progressive at the end
    r"(?:have|has|had|got|bought|own|use|used|like|love|need|want|saw|found|made|sent|wrote|left|saved)\s+(?:open|on|"
    r"up|out|here|there|now|left|saved|ready|best|most|last|already|yet|before|earlier|recently)\b)")


def _fit(text: str) -> str:
    """A long message (a pasted document with "I'm a nurse in Leeds, can you ..." around it) is read by its head and
    its tail: that is where people speak about themselves. It used to be skipped whole."""
    t = " ".join((text or "").split())
    if len(t) <= USER_MAX_CHARS:
        return t
    return t[:USER_HEAD_CHARS] + " … " + t[-(USER_MAX_CHARS - USER_HEAD_CHARS - 3):]


def _sentences(text: str) -> list[tuple[str, bool]]:
    """(sentence, is_question) pairs."""
    out = []
    for m in re.finditer(r"[^.!?\n]+[.!?]*", text or ""):
        s = m.group(0).strip()
        if s:
            out.append((s.rstrip(".!?").strip(), s.endswith("?")))
    return out


def _states(s: str) -> bool:
    """One clause: a statement about the user or a person in their life with a lasting-fact verb. Read as said and
    without its opener ("By the way, I ..."): an opener rule must not cut the subject off ("Kim, my friend, ...")."""
    s = _TAIL.sub("", s.strip()).strip()
    return any(_states1(x) for x in dict.fromkeys((s, _LEAD.sub("", s).strip())))


def _states1(s: str) -> bool:
    words = s.split()
    if len(words) < 2 or words[0].lower().strip(",") in _ASK or _TO_ASSISTANT.search(s) or _REQUEST.match(s):
        return False
    first = re.sub(r"['’]s$", "", words[0].strip(",")).lower()
    if first in _SELF or first in _KIN:
        pass                                    # I/we/my ..., "Grandma passed away"
    elif re.match(r"[A-Z][\w'’-]+\s+and\s+(?:I|me)\b", s) or re.match(r"(?i)(?:me|my\s+\w+)\s+and\s+[A-Z]", s):
        pass                                    # "Sophie and I ...", "Me and Jo ..."
    elif words[0][:1].isupper() and first not in _NOT_A_NAME:
        # a name: a fact verb within its first five words ("Paris is lovely" passes too; the model call filters it)
        if not _FACT_VERB.search(" ".join(words[:6])):
            return False
    else:
        return False                            # a request ("Make me...", "Need a recipe") or something else
    return bool(_FACT_VERB.search(s))


# Text the user relays from someone else ("my friend Jo posted: \"I'm allergic to kiwi\"") is that person's, not the owner's.
_QUOTED = re.compile(r"[\"“«„]([^\"”»“]{6,}?)[\"”»]")
_RELAY = re.compile(r"(?i)\b(?:post(?:ed)?|said|says|wrote|writes|text(?:ed)?|messag(?:ed|es)|sent|replied|told|shared|"
                    r"tweeted|commented|quote[sd]?|forwarded|group chat|chat|thread|email(?:ed)?|dm)\b")


def _unquote(t: str) -> str:
    """The message without quoted spans that follow a relay cue (said/posted/wrote/...): not the user's own words."""
    def drop(m: re.Match) -> str:
        return " " if _RELAY.search(t[max(0, m.start() - 80):m.start()]) else m.group(0)
    return " ".join(_QUOTED.sub(drop, t).split())


def has_relayed(user_text: str) -> bool:
    return _unquote(" ".join((user_text or "").split())) != " ".join((user_text or "").split())


def statements(user_text: str) -> list[str]:
    """The sentences or clauses that state a lasting fact about the user or a person in their life (English,
    lexical; ~0 ms; other languages: ``foreign_statements``). A sentence that is a request or a question is also read clause by clause, so a fact said after
    it is kept, punctuated or not ("Need a recipe for tonight, I'm gluten-free btw"; "Any podcast ideas? I'm into
    true crime"; "find me a 3d printer under 300 i live in montreal")."""
    t = _unquote(_fit(user_text))
    found: list[str] = []
    if len(t) < 5 or _DONT.search(t):
        return found
    for s, question in _sentences(t):
        if not question and _states(s):
            found.append(s)
            continue
        found += [c for c in _clauses(s)[1:] if _states(c)]
    return found


def _clauses(s: str) -> list[str]:
    """A sentence's clauses, in order: cut at punctuation, then before each first-person subject that starts a new
    clause (see _SUBJECT_AT). A clause whose subject cut leaves the verb without its object is folded back."""
    out: list[str] = []
    for part in _PUNCT_CUT.split(s):
        start = 0
        for m in _SUBJECT_AT.finditer(part):
            before = part[start:m.start()].split()
            if before and before[-1].lower() not in _EMBEDS and not _RELATIVE.match(part[m.start():]):
                out.append(part[start:m.start()].strip())
                start = m.start()
        out.append(part[start:].strip())
    return [c for c in out if c]


# ------------------------------------------------------------------------------- 1b. other languages (QA-103)
# The English gate cannot read "J'habite à Montréal". A lexicon of fact verbs per locale (23 and growing) would rot, so
# for a message that is clearly not English the gate asks only "does the user speak about themselves?": a first-person
# subject pronoun of the language ("je", "yo", "ich", "я", "我"...). What follows is the Fast model's call, whose policy
# answers "nothing to save" for requests and chit-chat. Imperatives and questions have no such pronoun, so the common
# non-English requests ("Recuérdame pagar...", "Fais-moi 6 fiches") never reach the model; a pronoun that opens a wish
# ("je voudrais", "quiero", "ich möchte") is a request too. "Clearly not English" = a non-Latin script, or more function
# words of fr/es/de/pt/it/nl than English ones. Questions stay out.
_FIRST_PERSON = re.compile(
    r"(?i)(?<![\w'’])(?:(?:je|nous|yo|nosotros|nosotras|ich|wir|eu|nós|io|noi|ik|wij|ben|biz|я|мы|أنا|نحن|"
    r"من|मैं|हम|मेरी|मेरा|저는|나는|우리|"
    # Spanish / Portuguese / Italian drop the subject: first-person forms of the common fact verbs
    r"vivo|vivimos|tengo|tenemos|soy|somos|estoy|trabajo|estudio|nací|me\s+mudé|me\s+case|moro|tenho|sou|trabalho|"
    r"estudo|nasci|mudei|abito|ho|sono|siamo|lavoro|vivo|mi\s+sono)(?!\w)|j['’]|"
    r"mon\s+(?:mari|épouse|femme|fils|fille|frère|père|mère|chat|chien)|ma\s+(?:femme|fille|soeur|sœur|mère|chatte)|"
    r"mi\s+(?:esposa|mujer|marido|hijo|hija|hermano|hermana|padre|madre|perro|gato)|"
    r"mein(?:e|en)?\s+(?:frau|mann|sohn|tochter|bruder|schwester|vater|mutter|hund|katze))|"
    r"(?<![帮給给替请請让讓叫跟陪为為])我|私|僕|俺|わたし|ぼく|咱")
_CLAUSE_CUT = re.compile(r"(?i)\s*[,;:，、；：]\s*|\s+(?:y|et|und|and|и|mais|pero|aber|maar)\s+")
_FIRST_WISH = re.compile(
    r"(?i)\b(?:je|j['’])\s*(?:voudrais|veux|aimerais|cherche|besoin|aimerai)\b|\byo\s+(?:quiero|necesito|busco|quisiera)\b|"
    r"\b(?:quiero|necesito|busco|quisiera)\b|\bich\s+(?:m[oö]chte|will|brauche|suche|h[aä]tte gern)\b|"
    r"\beu\s+(?:quero|preciso|procuro|gostaria)\b|\bio\s+(?:voglio|vorrei|cerco)\b|\bik\s+(?:wil|zoek|heb nodig)\b|"
    r"я\s+(?:хочу|ищу|хотел|хотела)|我(?:想要|想找|要找|需要|想)|(?:私は)?(?:を)?探して")
_FOREIGN_WORDS = frozenset((
    "le la les un une des du de au aux et est je j' tu il elle nous vous ils elles mon ma mes ton ta son sa ses notre "
    "nos votre vos leur que qui dans pour avec sur pas ne ce cette ces suis habite ai vit moi trouve "
    "el los las un una unos unas y es soy yo mi mis tu tus su sus nuestro vivo vivimos tengo con por para en del al "
    "que no se lo me mejor busca "
    "der die das ein eine einen und ist bin ich wir mein meine meinen dein sein ihr unser wohne habe mit von zu im "
    "nicht auf für mich "
    "o os as um uma uns umas e é sou eu meu minha meus minhas nosso moro tenho com por para em do da dos das não "
    "il lo gli i sono io mio mia miei mie noi nostro vivo ho con per di da in che non "
    "het de een en is ben ik mijn wij ons woon heb met van voor op niet").split())
_ENGLISH_WORDS = frozenset((
    "the a an and is are am was were be i i'm im we my our me you your it this that of to in on for with at by from as "
    "have has had do does did not no so if or but what who where when why how can will would should").split())
# "do not remember / save this" and "off the record" in the same languages (the model call is the one that would save).
_DONT_FOREIGN = re.compile(
    r"(?i)\bne\s+(?:le\s+|la\s+|l['’])?(?:retiens|retenez|sauvegarde|sauvegardez|enregistre|enregistrez|garde|gardez|"
    r"mémorise|memorise)\b|\bpas\s+(?:de\s+)?(?:sauvegard|enregistr|mémoris)|\bhors\s+(?:du\s+)?record\b|"
    r"\bno\s+(?:lo\s+|la\s+)?(?:recuerdes|guardes|guarde|memorices|anotes|apuntes)\b|\bnicht\s+(?:speichern|merken|"
    r"abspeichern)\b|\bmerk(?:e)?\s+(?:dir\s+)?(?:das\s+)?nicht\b|\bn[ãa]o\s+(?:o\s+|a\s+)?(?:guardes|guarde|"
    r"lembres|salves|memorize)\b|\bnon\s+(?:lo\s+|la\s+)?(?:ricordare|ricordarlo|salvare|salvarlo|salvare|"
    r"memorizzare)\b|\b(?:non|no)\s+(?:ricordarlo|salvarlo)\b|"
    r"\bniet\s+(?:onthouden|opslaan|bewaren)\b|не\s+(?:запоминай|сохраняй|запомина)|不要(?:记住|保存|记录)|"
    r"記憶しないで|覚えないで|保存しないで|(?:لا|ما)\s+(?:تحفظ|تتذكر|تخزن)|yaddaşa\s+alma|hatırlama|kaydetme|"
    r"याद\s+मत|सेव\s+मत|به\s+خاطر\s+نسپار|ذخیره\s+نکن")
_NON_LATIN = re.compile(r"[\u0370-\u03ff\u0400-\u052f\u0590-\u06ff\u0700-\u074f\u0900-\u0dff\u0e00-\u0eff"
                        r"\u1000-\u109f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")


def is_foreign(text: str) -> bool:
    t = " ".join((text or "").split())
    if len(_NON_LATIN.findall(t)) >= 2:
        return True
    words = re.findall(r"[^\W\d_]+(?:['’][^\W\d_]+)?", t.lower())
    if len(words) < 3:
        return False
    fr = sum(1 for w in words if w in _FOREIGN_WORDS or re.split("['’]", w)[0] + "'" in _FOREIGN_WORDS)   # j'habite
    en = sum(1 for w in words if w in _ENGLISH_WORDS)
    return fr >= 2 and fr > en


def foreign_statements(user_text: str) -> list[str]:
    """For a message that is not English: its non-question sentences (the model decides what is a lasting fact)."""
    t = _fit(user_text)
    if len(t) < 5 or _DONT.search(t) or _DONT_FOREIGN.search(t) or not is_foreign(t):
        return []
    t = t.replace("？", "?").replace("。", ".").replace("！", "!")
    out: list[str] = []
    for s, question in _sentences(t):
        if not question:   # clause by clause: "Vivo en Madrid y busco un portátil" keeps the first half
            out += [c for c in _CLAUSE_CUT.split(s) if len(c) >= 4 and _FIRST_PERSON.search(c) and not _FIRST_WISH.search(c)]
    return out


# ------------------------------------------------------------------------- 1c. every user message of the turn (QA-102)
_STEER_OPEN = "[OUT-OF-BAND USER MESSAGE"
_STEER_CLOSE = "[/OUT-OF-BAND USER MESSAGE]"


def _text_of(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(p.get("text") or "") for p in content
                         if isinstance(p, dict) and p.get("type") in ("text", "input_text"))
    return ""


def _is_steer(m: dict[str, Any]) -> bool:
    return m.get("display_kind") == "steer" or _text_of(m.get("content")).lstrip().startswith(_STEER_OPEN)


def _steer_text(text: str) -> str:
    text = text.strip()
    if text.startswith(_STEER_OPEN):
        text = text.split("]", 1)[1] if "]" in text else ""   # the marker's own "]" ends its opening line
    return text.replace(_STEER_CLOSE, "").strip()


def turn_user_texts(user_content: str, messages: Optional[list[dict[str, Any]]]) -> str:
    """What the user said this turn: the turn's first message and every steer delivered after a tool batch (a
    standalone user row after the last real user message). User rows only: never an assistant or tool row."""
    parts = [user_content or ""]
    start = 0
    for i, m in enumerate(messages or []):
        if isinstance(m, dict) and m.get("role") == "user" and not _is_steer(m):
            start = i + 1
    for m in (messages or [])[start:]:
        if isinstance(m, dict) and m.get("role") == "user" and _is_steer(m):
            t = _steer_text(_text_of(m.get("content")))
            if t:
                parts.append(t)
    return "\n".join(p for p in parts if p.strip())


def turn_reply(messages: Optional[list[dict[str, Any]]]) -> str:
    """The last assistant text of the turn (an interrupted turn has no final answer)."""
    for m in reversed(messages or []):
        if isinstance(m, dict) and m.get("role") == "user" and not _is_steer(m):
            break
        if isinstance(m, dict) and m.get("role") == "assistant" and _text_of(m.get("content")).strip():
            return _text_of(m.get("content"))
    return ""


# ------------------------------------------------------------------------- 1d. the extractor runs on every personal turn
# Lexical rules cannot list every way people mention themselves ("so tired lately, my three kids will do that"). A
# message with a first-person marker that is not only a request or a question goes to the small model; the model
# decides (its policy answers "nothing" for most turns). A message with no marker ("Summarize this article") never does.
_MARKER = re.compile(r"(?i)(?<![\w'’])(?:i|i['’](?:m|ve|d|ll)|im|my|mine|myself|we|we['’](?:re|ve)|our|ours|us)(?![\w'’])")
_ME_OBJECT = re.compile(r"(?i)\b(?:tell|give|show|find|send|get|make|help|remind|teach|book|buy|write|text|email|call|bring|"
                        r"order|let|pass|read|draw|ask|lend|gimme|save|pull|fetch|grab|pick|set|add|for|to|with|about)\s+me\b")


def might_hold_fact(user_text: str) -> bool:
    """Cheap, 0 ms: the message speaks about the user (a first-person marker) outside a pure question or request."""
    t = _fit(user_text)
    if len(t) < 12 or _DONT.search(t):
        return False
    kept = []
    for s_, question in _sentences(t):
        if question:   # "I live in Oslo, any good bakeries?": only the last clause is the question
            parts = re.split(r"\s*(?:,|;|\s[-–—]\s)\s*", s_)
            s_ = ", ".join(parts[:-1]) if len(parts) > 1 else ""
        kept.append(_ME_OBJECT.sub(" ", s_))
    return bool(_MARKER.search(" ".join(kept)))


def gate(user_text: str) -> bool:
    return bool(statements(user_text) or foreign_statements(user_text))


# ------------------------------------------------------------------------------------------- 1e. forget requests
_FORGET = re.compile(r"(?i)(?:^|[.!?;,]\s*|\b(?:and|but|also|then)\s+)(?:please\s+)?(?:forget|erase)\s+"
                     r"(?:about\s+|that\s+|the\s+thing\s+about\s+|what\s+i\s+(?:said|told you)\s+about\s+)?"
                     r"(?P<what>[^.!?\n;]{3,160})")
_DELETE = re.compile(r"(?i)\b(?:delete|remove|erase|drop)\s+(?:that\s+|the\s+fact\s+that\s+)?(?P<what>[^.!?\n;]{3,160}?)\s+"
                     r"from\s+(?:your\s+|my\s+)?(?:memory|memories|notes)\b")
_FORGET_JUNK = re.compile(r"(?i)^(?:it|this|that|about it|everything|all of it|the (?:last|previous) (?:one|thing|message))\b")


def forget_requests(user_text: str) -> list[str]:
    """What the user asked to forget, as the words they used ("I wear contact lenses"): "Please forget that ...",
    "Forget the thing about me not liking horror movies", "Delete X from your memory"."""
    t = " ".join((user_text or "").split())
    out = []
    for m in list(_FORGET.finditer(t)) + list(_DELETE.finditer(t)):
        what = re.sub(r"(?i)\s*,?\s*(?:please|thanks|thank you|for me)\s*$", "", m.group("what")).strip(" ,")
        what = re.sub(r"(?i)\s+from\s+(?:your\s+)?(?:memory|memories|notes)\b.*$", "", what).strip(" ,")
        if what and not _FORGET_JUNK.match(what) and what not in out:
            out.append(what)
    return out


# ------------------------------------------------------------------------------------ 1f. owner vs third party
def third_party(author: Optional[dict[str, Any]]) -> bool:
    """The turn was written by someone other than the account's owner (a person in a shared or messaging chat):
    what they say about themselves is not the owner's fact. Only explicit evidence counts (``is_owner`` False)."""
    return isinstance(author, dict) and author.get("is_owner") is False and not author.get("is_bot")


def _as_third_person(fact: str, name: str) -> str:
    """"I am allergic to shellfish" said by Sam -> "Sam is allergic to shellfish"."""
    f = fact.strip()
    for rx, rep_ in ((r"(?i)^i['’]m\s+", f"{name} is "), (r"(?i)^i\s+am\s+", f"{name} is "), (r"(?i)^i['’]ve\s+", f"{name} has "),
                     (r"(?i)^i\s+have\s+", f"{name} has "), (r"(?i)^i\s+", f"{name} "), (r"(?i)^my\s+", f"{name}'s ")):
        if re.match(rx, f):
            return re.sub(rx, rep_, f, count=1)
    return f


# ---------------------------------------------------------------------------------------------- 2. the model call
POLICY = """You keep the user's long-term memory. After each chat turn you check which lasting facts from the user's message are not saved yet. Answer with JSON only:
{"remember": [{"fact": "...", "path": "...", "sensitivity": "normal|personal|sensitive", "until": "", "english": ""}], "update": [{"old_text": "...", "new_text": "...", "until": "", "english": ""}], "forget": [{"old_text": "..."}], "describe": [{"path": "projects/...", "summary": "..."}]}
All lists are empty for most turns.

Save only what the USER said that stays true beyond this task: where they live, people in their life and how they relate, job, employer, team and clients, projects and launches, plans with dates (trips, exams, events, appointments), health and allergies, diet, devices and things they own, what they are learning, habits, work schedule and shifts, what they are training for (a race, a ride, an event), a shop or side business they run, fears, teams they follow, and preferences (how they like answers, apps, food, music).
The message may be in any language: read it as said and write each fact in the user's own language ("J'habite à Montréal" -> remember "J'habite à Montréal", english "I live in Montreal"). english: the same fact in English, only when the fact is not in English; otherwise "".
A lasting fact said in passing inside a request still counts, even when the request is about something else (a workout, a font, the weather): "give me a desk workout, i work night shifts three times a week" -> remember "I work night shifts three times a week"; and "find me a 3d printer under 300 i live in montreal" -> remember "I live in Montreal"; the printer and the budget are the task. A fact on the same topic as a stored one but about another thing (another shift pattern, another event, a second hobby) is new: remember it beside the old one. A new value for the same thing (a count, a duration, an amount, a time or personal best, which car or phone they have, where they live or work, who holds a role) is an update, even when the user does not say it changed: "I've run 4 marathons" when memory says "I've run 3 marathons" -> update; "my Kia needs winter tyres" when memory says "I drive a Ford Focus" -> update.
Never save: one-off task details or requests, questions, small talk about the day that will not matter next month (what they ate, bought, watched or noticed today, a chore, a delay, a dream: "had pasta for lunch", "my bus was packed", "I fixed the shelf"), general remarks about the world or about places and things that are not theirs, anything the assistant said or did, facts already in the memory below with the same meaning (the assistant may have saved them this turn), anything the user asked you not to remember or to forget, and passwords, keys, one-time or security codes, card, account or ID numbers.

remember: one fact per item, a short plain statement from the user's point of view in their words (for example "My neighbour Karim runs a bakery", "I prefer window seats on flights"); keep names exactly. path: leave it "" and the memory files it (a named person gets people/<name>); give a path only when an existing node from the node list is clearly the place, or for an ongoing effort (below).
Keep the details exact: write numbers, amounts, prices, counts, durations, dates, times and named places, shops, organisations, products and titles verbatim as the user said them, and keep whether a thing was started, finished, booked, bought, sold, moved or cancelled ("I've finished 3 of the 5 courses" stays that, not "I'm taking courses"). A new value or a new state of something already saved is an update of that fact (below), not a new fact or an opinion.
Dates: the user message starts with today's date. Write real dates, never relative words: "my interview is tomorrow" said on 2026-11-11 -> "My interview is on 2026-11-12". until: for a fact that is for one day or true only up to a day (an appointment, an interview, a deadline, a trip, an exam, "this week"), that day as YYYY-MM-DD; otherwise "".
sensitivity: "sensitive" for health and medication, money (salary, debt), identity documents, religion and beliefs, sexuality, legal or immigration matters, details of a child, or something told in confidence; "personal" for family, relationships, home, birthdays; otherwise "normal".
Ongoing efforts: something the user works on across chats (a job search, a course or degree, an exam they prepare, a move, a trip being planned, a launch, training for an event). Every step they report (applied to a company, interview booked, offer or rejection, chapter or module done, a grade, a deadline, what they decided, the next step) is a fact with its date under projects/<short-name>: use the node from the node list when one exists, otherwise name it (projects/job-search, projects/statistics-course). When the turn changed where the effort stands, add describe for that node: one line saying where it stands now ("Job search for product roles: 4 applications, interview at Shopify on 2026-11-18, waiting on Wealthsimple").
forget: when the user asks to forget or delete something ("forget that I ..."), old_text quotes the stored fact; the memory removes it.
update: when the message changes something the memory already holds (moved, switched, sold, left, no longer, new manager, rescheduled, a new count or duration, a different value than the stored one; the saved facts closest to the message are listed with the day each was saved), old_text quotes the stored fact and new_text says only what is true now, never the old value or that it replaced one. Do not also put it in remember. Use update only when the message says the old fact is no longer true; otherwise remember."""


def _clip(text: str, n: int) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


def turn_tool_calls(messages: Optional[list[dict[str, Any]]]) -> list[str]:
    """The tool calls of the last turn (after the last user message), in order, as ``name(args)`` lines."""
    turn: list[dict[str, Any]] = []
    for m in reversed(messages or []):
        if isinstance(m, dict) and m.get("role") == "user" and not _is_steer(m):
            break
        if isinstance(m, dict):
            turn.insert(0, m)
    out: list[str] = []
    for m in turn:
        for tc in m.get("tool_calls") or []:
            fn = (tc or {}).get("function") or {}
            raw = fn.get("arguments")
            if fn.get("name") == "memory_tree":   # action first, so a clip never hides that memory was written
                try:
                    a = json.loads(raw) if isinstance(raw, str) else dict(raw or {})
                except (ValueError, TypeError):
                    a = {}
                what = a.get("fact") or a.get("new_text") or a.get("old_text") or a.get("query") or a.get("path") or ""
                out.append(f"memory_tree({a.get('action', '?')}: {_clip(what, 160)})")
            else:
                out.append(f"{fn.get('name')}({_clip(raw, 160)})")
    return out


class Prompt(str):
    """The writer's user message, plus where its stable part ends: ``head`` (the memory as read at the snapshot, the same
    bytes for every turn until the snapshot is refreshed) and ``tail`` (this turn). ``upstream_complete`` sends them as
    two blocks with a cache point after the head (and after the fixed POLICY), so the model proxy bills the repeated
    prefix as a cache read. As a plain string it is the whole message (tests and injected completes read it as before)."""
    head: str = ""
    tail: str = ""

    @classmethod
    def of(cls, head: str, tail: str) -> "Prompt":
        p = cls(head + "\n\n" + tail)
        p.head, p.tail = head, tail
        return p


# The memory snapshot the writer shows (outline + node list). It is read once and then reused while it is fresh, so
# consecutive writer calls share a byte-identical prefix (the cache point). Facts the writer saved since are listed in
# the turn's part ("Saved since"), and the closest saved facts are always searched live, so nothing written is hidden.
# Refreshed on a new day (the outline's consolidation and expiry are per day), after SNAP_IDLE_S without a call (the
# provider's prompt cache has expired by then anyway), after SNAP_MAX_SINCE saved items, and whenever the chat model
# wrote to memory in the turn (a write the writer did not make itself).
SNAP_IDLE_S = 240.0
SNAP_MAX_SINCE = 12
_SNAPS: dict[str, dict[str, Any]] = {}


def _snapshot(tree: MemoryTree, tool_calls: list[str]) -> dict[str, Any]:
    key = str(getattr(tree, "root", id(tree)))
    now, day = time.monotonic(), tiering.today()
    snap = _SNAPS.get(key)
    chat_wrote = any(t.startswith("memory_tree(") and not t.startswith(("memory_tree(search", "memory_tree(read",
                                                                          "memory_tree(recall", "memory_tree(?"))
                     for t in tool_calls)
    if (snap is None or snap["day"] != day or now - snap["used"] > SNAP_IDLE_S or len(snap["since"]) >= SNAP_MAX_SINCE
            or chat_wrote):
        try:
            outline = tree.outline() or "(nothing remembered yet)"
            nodes = ", ".join(tree.nodes()) or "(none)"
        except Exception:  # noqa: BLE001
            outline, nodes = "(unreadable)", "(none)"
        snap = {"day": day, "text": f"Memory now:\n{outline}\n\nNodes: {nodes}", "since": [], "used": now, "fresh": True}
        _SNAPS[key] = snap
    else:
        snap["fresh"] = False
    snap["used"] = now
    return snap


def _note_saved(tree: MemoryTree, done: list[dict[str, Any]]) -> None:
    """What this writer call changed, for the next calls that reuse the snapshot."""
    snap = _SNAPS.get(str(getattr(tree, "root", id(tree))))
    if snap is None:
        return
    for d in done:
        if not d.get("ok") or d.get("duplicate"):
            continue
        if "remember" in d:
            snap["since"].append(f"- ({d.get('path') or ''}) {d['remember'].get('fact', '')}")
        elif "update" in d:
            snap["since"].append(f"- updated: {d['update'].get('new_text', '')} (no longer: {d['update'].get('old_text', '')})")
        elif "forget" in d:
            snap["since"].append(f"- forgotten: {d['forget'].get('old_text', '')}")
        elif "describe" in d:
            snap["since"].append(f"- {d['describe'].get('path', '')} now: {d['describe'].get('summary', '')}")


def reset_snapshots() -> None:
    _SNAPS.clear()


def build_request(tree: MemoryTree, user_text: str, reply: str, tool_calls: list[str],
                  author: Optional[dict[str, Any]] = None, part: str = "", extra: str = "") -> tuple[str, str]:
    """(POLICY, Prompt). ``user_text`` is read whole up to USER_MAX_CHARS (``maybe_write`` cuts a longer message into
    windows, ``part`` says which one); the memory comes first and the turn after it, so the prefix repeats."""
    snap = _snapshot(tree, tool_calls)
    tools = _clip("; ".join(tool_calls), TOOLS_MAX_CHARS) if tool_calls else "(none)"
    who = ""
    if third_party(author):
        who = (f"Speaker: {author.get('name') or author.get('id') or 'someone else'} is not the owner of this memory. What "
               "they say about themselves is a fact about them, never about the owner: write it in the third person with "
               "their name (\"Sam is allergic to shellfish\"). Do not update or forget the owner's facts.\n\n")
    if not who and has_relayed(user_text):
        who = ("Relayed words: the message quotes what someone else said or posted. A fact inside those quotes is about that "
               "person, never the owner: write it in the third person with their name (\"Jo is allergic to kiwi\", path "
               "people/jo), or skip it. Save only what the user says about themselves outside the quotes.\n\n")
    today = tiering.today()
    try:
        weekday = __import__("datetime").date.fromisoformat(today).strftime("%A")
    except ValueError:
        weekday = ""
    tail = f"Today is {today}{' (' + weekday + ')' if weekday else ''}.\n\n"
    if snap["since"]:
        tail += "Saved since the memory above was read:\n" + "\n".join(snap["since"]) + "\n\n"
    said = user_text if len(" ".join((user_text or "").split())) <= USER_MAX_CHARS else _fit(user_text)
    tail += (f"{who}User said{(' (' + part + ')') if part else ''}:\n{' '.join(said.split())}\n\n"
             f"Assistant replied:\n{_clip(reply, REPLY_MAX_CHARS)}\n\nTools called this turn: {tools}")
    near = closest_facts(tree, user_text)
    if near:
        tail += ("\n\nSaved facts closest to this message (day saved, node); an older value here may be what the "
                 "message updates:\n" + near)
    if extra:
        tail += extra
    return POLICY, Prompt.of(snap["text"], tail)


def windows(user_text: str) -> list[str]:
    """A message longer than USER_MAX_CHARS, cut into consecutive windows of at most USER_MAX_CHARS at word boundaries
    (its middle used to be dropped: head + tail only). Up to MAX_WINDOWS; a shorter message is one window."""
    t = " ".join((user_text or "").split())
    if len(t) <= USER_MAX_CHARS:
        return [t]
    out: list[str] = []
    i = 0
    while i < len(t) and len(out) < MAX_WINDOWS:
        j = min(len(t), i + USER_MAX_CHARS)
        if j < len(t):
            k = t.rfind(" ", i + USER_MAX_CHARS // 2, j)
            j = k if k > i else j
        out.append(t[i:j].strip())
        i = j
    return [w for w in out if w]


RELATED_MAX = 8
RELATED_CHARS = 900


def closest_facts(tree: MemoryTree, user_text: str) -> str:
    """The saved facts nearest to what the message states (the store's hybrid search per statement), each with the day
    it was saved. The outline is capped and undated, so in a large memory the fact a message updates may be missing
    from it, and two values of one thing cannot be told apart; these lines give the writer both. Live facts only."""
    said = statements(user_text) or foreign_statements(user_text) or [_fit(user_text)[:400]]
    seen: set[tuple[str, str]] = set()
    lines: list[str] = []
    used = 0
    try:
        for s in said[:4]:
            for r in (tree.search(s, k=4).get("facts") or []):
                key = (r.get("path", ""), r.get("fact", ""))
                if r.get("archived") or key in seen:
                    continue
                seen.add(key)
                ln = f"- ({str(r.get('date', ''))[:10]}, {key[0]}) {key[1]}"
                if used + len(ln) > RELATED_CHARS or len(lines) >= RELATED_MAX:
                    break
                lines.append(ln)
                used += len(ln) + 1
    except Exception:  # noqa: BLE001 - a search failure never blocks the writer
        return ""
    return "\n".join(lines)


def parse(text: str) -> dict[str, list[dict[str, str]]]:
    m = re.search(r"\{.*\}", text or "", re.S)
    try:
        d = json.loads(m.group(0)) if m else {}
    except ValueError:
        d = {}
    out: dict[str, list[dict[str, str]]] = {"remember": [], "update": [], "forget": [], "describe": []}
    for key, fields in (("remember", ("fact", "path", "sensitivity", "until", "english")),
                        ("update", ("old_text", "new_text", "until", "english")), ("forget", ("old_text",)),
                        ("describe", ("path", "summary"))):
        for item in (d.get(key) or [])[:MAX_ITEMS] if isinstance(d, dict) else []:
            if isinstance(item, dict) and str(item.get(fields[0]) or "").strip():
                out[key].append({f: str(item.get(f) or "").strip() for f in fields})
    return out


def fast_model() -> Optional[str]:
    """The plan's Fast option (``delegation.backends.vixi.tiers.fast``, written by model_config.py from control's
    modelTiers), or None when the plan names none. A small extraction does not need the chat model (Opus in a Best
    chat)."""
    try:
        from hermes_cli.config import load_config
        tiers = (((load_config() or {}).get("delegation") or {}).get("backends") or {}).get("vixi") or {}
        fast = (tiers.get("tiers") or {}).get("fast") if isinstance(tiers, dict) else None
    except Exception:  # noqa: BLE001 - outside the gateway (tests, bench): no pin
        return None
    return fast.strip() if isinstance(fast, str) and fast.strip() else None


CACHE = {"type": "ephemeral"}


def _messages(system: str, user: str, cache: bool) -> list[dict[str, Any]]:
    """Two cache points (Bedrock cachePoint through the model proxy): after the fixed POLICY and after the memory
    snapshot. Without ``cache`` (a route that refuses content blocks) the same text as plain strings."""
    if not cache:
        return [{"role": "system", "content": system}, {"role": "user", "content": str(user)}]
    sys_c = [{"type": "text", "text": system, "cache_control": CACHE}]
    if isinstance(user, Prompt) and user.head:
        user_c = [{"type": "text", "text": user.head, "cache_control": CACHE}, {"type": "text", "text": user.tail}]
    else:
        user_c = [{"type": "text", "text": str(user)}]
    return [{"role": "system", "content": sys_c}, {"role": "user", "content": user_c}]


def usage_of(resp: Any) -> dict[str, int]:
    """input = every prompt token (cached ones included), plus cache_read / cache_write as the proxy reports them."""
    u = getattr(resp, "usage", None)
    g = (lambda o, k: (o.get(k) if isinstance(o, dict) else getattr(o, k, None)) or 0)   # noqa: E731
    details = g(u, "prompt_tokens_details") or {}
    cr = int(g(u, "cache_read_input_tokens") or g(details, "cached_tokens") or 0)
    cw = int(g(u, "cache_creation_input_tokens") or g(details, "cache_creation_tokens") or 0)
    return {"input": int(g(u, "prompt_tokens") or 0), "output": int(g(u, "completion_tokens") or 0),
            "cache_read": cr, "cache_write": cw}


_NO_BLOCKS: set[str] = set()   # routes that refused content blocks: plain strings from then on
# Thinking off ON THE WIRE (R4-H3). ``reasoning_config=NO_THINKING`` alone never reached the request on the instance's
# model-proxy route: the aux client builds the Anthropic body with no ``thinking`` field, and Haiku 5.5 thinks by default
# (measured: 486-521 thinking tokens of 755-858 output per writer call, ~3x the cost and latency of the JSON). The
# explicit ``thinking: disabled`` in the body turns it off (0 thinking tokens, 226-233 output). A model that refuses
# the disable (thinking-mandatory families) answers 400 once; that route then gets no field (_THINK_REQUIRED).
NO_THINKING_BODY = {"thinking": {"type": "disabled"}}
_THINK_REQUIRED: set[str] = set()


def upstream_complete(system: str, user: str) -> tuple[str, dict[str, int]]:
    """One call on the instance's own model route through the model proxy: on the plan's Fast model, else (no Fast
    option, or that call failed: a key or provider without it) the chat model. The fixed POLICY and the memory
    snapshot are sent as cached blocks (``_messages``)."""
    from agent.auxiliary_client import call_llm, extract_content_or_reasoning
    model = fast_model()
    resp = None

    def ask(**kw: Any) -> Any:
        # no thinking: Haiku 5.5 thinks by default, and on a long message it sometimes ended the turn with only its
        # thinking and no JSON (no write at all; 3 of 3 tries on the F2 bench case), at twice the output tokens.
        # Upstream's own compression fast lane disables it the same way.
        route = str(kw.get("model") or "")
        cache = route not in _NO_BLOCKS
        if route not in _THINK_REQUIRED:
            kw["extra_body"] = dict(NO_THINKING_BODY)
        try:
            msgs = _messages(system, user, cache)
            try:
                return call_llm(task="memory_writer", messages=msgs, max_tokens=MAX_TOKENS,
                                reasoning_config=NO_THINKING, **kw)
            except TypeError:   # an older call_llm without reasoning_config
                return call_llm(task="memory_writer", messages=msgs, max_tokens=MAX_TOKENS, **kw)
        except Exception as exc:  # noqa: BLE001
            if "extra_body" in kw and "thinking" in str(exc).lower():
                _THINK_REQUIRED.add(route)   # this model must think: same request without the disable
                logger.info("vixi-memory writer: thinking cannot be disabled on %r (%s)", route, str(exc)[:120])
                kw.pop("extra_body")
                return ask(**kw)
            if not cache or "content" not in str(exc).lower():
                raise
            _NO_BLOCKS.add(route)   # a route that takes only string content: same text, no cache points
            logger.info("vixi-memory writer: cached blocks refused on %r (%s), plain text", route, str(exc)[:120])
            return call_llm(task="memory_writer", messages=_messages(system, user, False), max_tokens=MAX_TOKENS,
                            reasoning_config=NO_THINKING, **kw)
    if model:
        try:   # no temperature: the chat model on Bedrock rejects it
            resp = ask(model=model)
        except Exception as exc:  # noqa: BLE001
            logger.info("vixi-memory writer: %s unavailable (%s), using the chat model", model, str(exc)[:120])
    if resp is None:
        resp = ask()
    return extract_content_or_reasoning(resp) or "", usage_of(resp)


# ---------------------------------------------------------------------------------------------- 3. apply
def apply(tree: MemoryTree, plan: dict[str, list[dict[str, str]]], source: str = "",
          forgotten: Optional[list[str]] = None, changed: bool = False,
          speaker: Optional[str] = None) -> list[dict[str, Any]]:
    """``changed``: the user's message said something changed (a new fact may supersede the old one). ``speaker``: the
    turn was a third party's: their facts go to ``people/<name>``; the owner's facts are never updated or forgotten."""
    done: list[dict[str, Any]] = []
    for f in [] if speaker else plan.get("forget", []):
        done.append({"forget": f, **tree.forget_matching(f["old_text"])})
    for u in [] if speaker else plan.get("update", []):
        try:
            if u["new_text"] and not is_forgotten(u["new_text"], forgotten or []):
                done.append({"update": u, **tree.update("", u["old_text"], u["new_text"], source=source,
                                                        until=u.get("until") or None, english=u.get("english", ""))})
        except (MemoryError, OSError) as exc:
            done.append({"update": u, "ok": False, "error": getattr(exc, "code", "io")})
    for r in plan.get("remember", []):
        try:
            if is_forgotten(r["fact"], forgotten or []):
                continue
            fact, path = r["fact"], person_path(r["fact"], r.get("path", ""))
            if speaker:
                fact, path = _as_third_person(fact, speaker), f"people/{_slug(speaker)}"
            extra = {"sensitivity": r.get("sensitivity", ""), "until": r.get("until", ""), "english": r.get("english", "")}
            try:
                res = tree.remember(fact, path, source=source, changed=changed, **extra)
            except MemoryError as exc:
                if exc.code != "bad_path" or not path:
                    raise
                res = tree.remember(fact, "", source=source, changed=changed, **extra)   # an invented path: let the store file it
            done.append({"remember": r, **res})
        except (MemoryError, OSError) as exc:
            done.append({"remember": r, "ok": False, "error": getattr(exc, "code", "io")})
    for d in [] if speaker else plan.get("describe", []):
        # where an ongoing effort stands: only for a node of an effort (projects/<name>, learning/<name>) that holds facts
        try:
            node = check_path(d.get("path", ""))
            parts = node.split("/")
            if parts[0] in tiering.ONGOING_BRANCHES and len(parts) >= 2 and d.get("summary") and (
                    tree.file(node).is_file() or tree.children(node)):
                done.append({"describe": d, **tree.describe(node, d["summary"][:200])})
        except (MemoryError, OSError) as exc:
            done.append({"describe": d, "ok": False, "error": getattr(exc, "code", "io")})
    return done


def person_path(fact: str, path: str) -> str:
    """The path a remembered fact may take. A fact about a named person belongs in ``people/<name>``: when the fact
    names their relation ("My wife Elena is ...", "Rafa, my accountant, ...") or the model chose the people branch,
    it goes there; any other path becomes "" so the store files it (its own person rule applies). The bare ``people``
    branch is never a fact's node. A fact about the user keeps the model's path."""
    path = (path or "").strip().strip("/")
    if path.split("/")[0] in tiering.ONGOING_BRANCHES and path.count("/") >= 1:
        return path                  # a step of a named effort stays with it, whoever it mentions
    who = subject_of(fact)
    if who == "user" or who in _KIN:
        return "" if path == "people" else path
    node = f"people/{_slug(who)}"
    if path == node or path.startswith(node + "/"):
        return path
    rel = "|".join(sorted(_KIN))
    name = re.escape(who)
    if path.startswith("people") or re.search(rf"(?i)\b(?:my|our)\s+(?:{rel})(?:\s+\w+)?\s+{name}\b|\b{name}\s*,"
                                              rf"\s*(?:my|our)\s+(?:\w+\s+)?\w+", fact):
        return node
    return ""


def personal_account() -> bool:
    """True only when the account is known not to be a school account. A student account under a school keeps only
    the memory it asks for, so this fails closed: no edu module (the hermes-cloud plugin), a failed safety read, or
    settings never loaded all mean no post-turn writes."""
    for name, mod in list(sys.modules.items()):
        if name.endswith(".edu") and callable(getattr(mod, "current_safety", None)):
            try:
                sf = mod.current_safety()
            except Exception:  # noqa: BLE001
                return False
            return isinstance(sf, dict) and not sf.get("schoolId") and not sf.get("under13")
    return False


def maybe_write(tree: MemoryTree, user_text: str, reply: str, *, tool_calls: Optional[list[str]] = None,
                source: str = "", forgotten: Optional[list[str]] = None,
                complete: Optional[Callable[[str, str], tuple[str, dict[str, int]]]] = None,
                author: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """Forget requests first (applied by words, no model call, verified), then the extractor: the lexical gate (a stated
    fact), else any message that speaks about the user (``might_hold_fact``), then one model call, then the store.
    A message longer than USER_MAX_CHARS is read in windows (``windows``), one gated call per window, in order.
    Returns what happened (for logs, tests and the bench). No call when the store already holds every statement of the
    message, or when the chat model already wrote to memory this turn and the lexical gate saw nothing."""
    result: dict[str, Any] = {"gated": False, "calls": 0}
    other = third_party(author)
    unresolved: list[str] = []
    if not other:
        for what in forget_requests(user_text):
            res = tree.forget_matching(what)
            result.setdefault("forgot", []).append({"what": what, **res})
            if not res.get("ok"):
                unresolved.append(what)
        if result.get("forgot"):
            result["gated"] = True
    parts = windows(user_text)
    if len(parts) == 1:
        return _write_window(tree, user_text, reply, tool_calls or [], source, forgotten, complete, author, other,
                             unresolved, result, "")
    total: dict[str, Any] = dict(result, windows=len(parts), calls=0, statements=0,
                                 usage={"input": 0, "output": 0, "cache_read": 0, "cache_write": 0},
                                 plan={"remember": [], "update": [], "forget": [], "describe": []}, done=[])
    for i, w in enumerate(parts):
        r = _write_window(tree, w, reply, tool_calls or [], source, forgotten, complete, author, other,
                          unresolved if i == 0 else [], {"gated": False, "calls": 0},
                          f"part {i + 1} of {len(parts)} of one long message")
        total["calls"] += r.get("calls", 0)
        total["statements"] += r.get("statements", 0)
        total["gated"] = total["gated"] or r.get("gated", False)
        for k, v in (r.get("usage") or {}).items():
            total["usage"][k] = total["usage"].get(k, 0) + int(v or 0)
        for k, v in (r.get("plan") or {}).items():
            total["plan"].setdefault(k, []).extend(v)
        total["done"].extend(r.get("done") or [])
    if not total["calls"]:
        total["skipped"] = "known" if total["gated"] else None
        if not total["skipped"]:
            total.pop("skipped")
    return total


def _write_window(tree: MemoryTree, user_text: str, reply: str, tool_calls: list[str], source: str,
                  forgotten: Optional[list[str]], complete: Optional[Callable[[str, str], tuple[str, dict[str, int]]]],
                  author: Optional[dict[str, Any]], other: bool, unresolved: list[str], result: dict[str, Any],
                  part: str) -> dict[str, Any]:
    said = statements(user_text) or foreign_statements(user_text)
    if not said and not unresolved:
        if not might_hold_fact(user_text) or any(t.startswith("memory_tree(remember") or t.startswith("memory_tree(update")
                                                 for t in tool_calls):
            return result
        result["broad"] = True
    elif said and not unresolved and all(tree.known(x) for x in said):
        return {**result, "gated": True, "skipped": "known"}
    extra = ""
    if unresolved:
        extra = ("\n\nThe user asked to forget (no unique saved fact matched by words; quote the stored fact in forget): "
                 + "; ".join(unresolved))
    system, user = build_request(tree, user_text, reply, tool_calls, author, part=part, extra=extra)
    text, usage = (complete or upstream_complete)(system, user)
    plan = parse(text)
    done = apply(tree, plan, source, forgotten, changed=bool(_CHANGE.search(user_text)),
                 speaker=(author.get("name") or author.get("id") or "someone") if other else None)
    _note_saved(tree, done)
    return {**result, "gated": True, "calls": 1, "statements": len(said), "usage": usage, "plan": plan, "done": done}


def summary(result: dict[str, Any]) -> str:
    """One log line per writer run that looked at a turn, so "decided nothing" is told from "failed" or "skipped"."""
    if result.get("skipped"):
        return f"skipped ({result['skipped']})"
    plan, done, u = result.get("plan") or {}, result.get("done") or [], result.get("usage") or {}
    saved = [(d.get("path"), "replaced" if d.get("replaced") else "duplicate" if d.get("duplicate") else "new")
             for d in done if d.get("ok")]
    refused = [d.get("error") for d in done if not d.get("ok")]
    return (f"{result.get('statements', 0)} statement(s), plan {len(plan.get('remember', []))} remember / "
            f"{len(plan.get('update', []))} update, saved {len(saved)} {saved}, refused {refused}, "
            f"tokens {u.get('input', 0)}/{u.get('output', 0)} (cache read {u.get('cache_read', 0)}, "
            f"write {u.get('cache_write', 0)})")
