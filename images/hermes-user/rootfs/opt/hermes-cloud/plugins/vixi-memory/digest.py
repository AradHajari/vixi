"""Task-state digest of a chat transcript (CON-2, docs/handoffs/context/DESIGN.md).

Deterministic (no model call), stdlib only, <= DIGEST_MAX_CHARS of plain text built from the person's OWN words:
- Open goal: the latest real request (a bare "ok" / "thanks" is skipped);
- Constraints: their sentences with must / never / always / don't / only / at most / budget / deadline ...;
- Decisions / latest values: their corrections and changes ("actually", "instead", "change X to Y", "not X but Y",
  "switch to" ...). The newest wins: an older constraint or decision about the same thing (or naming the replaced
  value) is dropped, and the one that replaced it is marked "(changed)";
- Plan: the newest todo_list result in the transcript ({"todos": [...], "revision": n}): done/total and the open
  items (after a compaction, the "[Your active task list was preserved ...]" block when no result is left);
- Identifiers: URLs, file paths, ids, SHAs and order numbers the person mentioned, newest first.

Rows Vixi, upstream or control wrote as role=user (wakes, resumes, background-helper merges, automation runs, the
compaction handoff, task-list snapshots, system notes) are not the person and are never quoted. Secrets never appear:
key- and token-shaped strings are replaced by "[redacted]" before anything is extracted.

``task_digest`` is bound into the compactor through ``agent.vixi_context`` (plugin ``register``), which puts it in the
summary prompt on both the inline and the prepared (background) path. The provider's ``on_pre_compress`` uses
``analyze`` / ``store_line`` to keep the digest of a multi-turn plan chat in ``projects/<chat>``.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

DIGEST_MAX_CHARS = 1200
STORE_MAX_CHARS = 400          # store.FACT_MAX_CHARS: the one-line form kept in the memory tree
GOAL_MAX_CHARS = 280
ITEM_MAX_CHARS = 170
PLAN_ITEM_MAX_CHARS = 80
PLAN_OPEN_MAX = 5
IDS_MAX = 8
WINDOW_TURNS = 40              # constraints, decisions and ids come from this many latest real turns
TURN_MAX_CHARS = 8000          # of each (a pasted document is not read whole)
ID_MAX_CHARS = 100
REDACTED = "[redacted]"

# ------------------------------------------------------------------------------------------- which rows are the person
# Mirror of hermes_cloud.activity (SYSTEM_TURN_PREFIXES + delegation.PROMPT, TASK_OPENERS/TASK_MARK) for when the
# bound is_machine_text (agent.vixi_context) is not there; both are checked when it is.
MACHINE_PREFIXES = ("[VIXI WAKE]", "[VIXI RESUME]", "[VIXI BACKGROUND]", "[ASYNC DELEGATION ", "[Vixi automation",
                    "[Message from another of your chats", "The background subagents you started have finished;")
TASK_OPENERS = ("New task", "You haven't reported the result of task")
TASK_MARK = "report_to_owner"
# Upstream scaffolding rows (agent.context_compressor._SYNTHETIC_USER_ROW_PREFIXES and friends).
SCAFFOLD_PREFIXES = ("[System:", "[SYSTEM", "[CONTEXT", "[PRIOR CONTEXT", "[IMPORTANT: Background",
                     "[Your active task list", "[Planning state preserved", "[OUT-OF-BAND", "Cronjob Response:")
# Blocks folded into the trailing real user row at a compaction: not the person's words.
TODO_SNAPSHOT_HEADER = "[Your active task list was preserved across context compression]"
APPENDED_BLOCKS = (TODO_SNAPSHOT_HEADER, "[Live state at compaction")
STEER_OPEN = "[OUT-OF-BAND USER MESSAGE"
STEER_CLOSE = "[/OUT-OF-BAND USER MESSAGE]"
_ACK = frozenset(("ok okay k kk yes yep yeah yup sure thanks thank you thx ty great perfect cool nice good fine go "
                  "ahead continue proceed next done do it sounds lgtm please pls alright right").split())


def _bound_is_machine() -> Optional[Callable[[Any], bool]]:
    try:
        from agent.vixi_context import is_machine_text  # type: ignore  # patch p32 (copied into the hermes tree)
    except ImportError:
        return None
    except Exception:  # noqa: BLE001 - a broken patch module must not break the digest
        return None
    return is_machine_text if callable(is_machine_text) else None


def is_machine(text: Any) -> bool:
    """A role=user row Vixi, upstream or control wrote (not the person)."""
    if not isinstance(text, str):
        return False
    fn = _bound_is_machine()
    if fn is not None:
        try:
            if fn(text):
                return True
        except Exception:  # noqa: BLE001
            pass
    t = text.lstrip()
    return t.startswith(MACHINE_PREFIXES) or (t.startswith(TASK_OPENERS) and TASK_MARK in t)


def text_of(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(p.get("text") or "") for p in content
                         if isinstance(p, dict) and p.get("type") in ("text", "input_text"))
    return ""


def _strip_blocks(text: str) -> str:
    cut = len(text)
    for marker in APPENDED_BLOCKS:
        i = text.find(marker)
        if i != -1:
            cut = min(cut, i)
    return text[:cut]


def person_text(message: Any) -> Optional[str]:
    """The person's own words in a role=user row, or None (machine row, scaffolding, empty)."""
    if not isinstance(message, dict) or message.get("role") != "user":
        return None
    kind = message.get("display_kind")
    raw = text_of(message.get("content"))
    t = raw.strip()
    if kind == "steer" or t.startswith(STEER_OPEN):     # a busy-steer: the person's words inside the marker
        if t.startswith(STEER_OPEN):
            t = t.split("]", 1)[1] if "]" in t else ""
        t = t.replace(STEER_CLOSE, "")
    elif kind:                                          # display_kind rows are operational traffic
        return None
    elif is_machine(t) or t.startswith(SCAFFOLD_PREFIXES):
        return None
    t = _strip_blocks(t).strip()
    return t or None


# ------------------------------------------------------------------------------------------------------- secrets
_SECRET_RXS = (
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)"),
    re.compile(r"\b(?:sk|rk|pk)[-_][A-Za-z0-9_-]{16,}"),
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{30,}"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}"),
    re.compile(r"\b(?:\d[ -]?){15,18}\d\b"),                                       # a card number
)
# a value right after a key word ("password is hunter22", "token: abc...", "API key = ...")
_SECRET_VALUE = re.compile(r"(?i)\b(?:password|passwd|pwd|passcode|pin|secret|token|api[ _-]?key|private key|"
                           r"access key|client secret)\s*(?:is|was|=|:)\s*['\"]?([^\s'\"]{4,})")
# a long base64/hex run near a key word ("my key 3f9a...e1", "token abc...")
_SECRET_NEAR = re.compile(r"(?i)\b(?:api[ _-]?key|keys?|tokens?|secrets?|passwords?|passwd|pwd|bearer|auth(?:orization)?|"
                          r"credentials?)\b[^\n]{0,24}?([A-Za-z0-9+/=_.-]{32,})")
_URL_SECRET = re.compile(r"(?i)([?&](?:token|key|api_?key|access_token|auth|sig|signature|password|secret|code)=)[^&\s#]+")


def redact(text: str) -> str:
    """``text`` with anything key-, token- or password-shaped replaced by [redacted]."""
    if not text:
        return ""
    out = _URL_SECRET.sub(lambda m: m.group(1) + REDACTED, text)
    for rx in _SECRET_RXS:
        out = rx.sub(REDACTED, out)
    for rx in (_SECRET_VALUE, _SECRET_NEAR):
        out = rx.sub(lambda m: m.group(0)[: m.start(1) - m.start(0)] + REDACTED, out)
    return out


# ------------------------------------------------------------------------------------------- sentences and words
_SPLIT = re.compile(r"(?<=[.!?])\s+|\n+|;\s+")
_TOKEN = re.compile(r"[$€£]?\d+(?:[.,:]\d+)*%?|[^\W\d_][\w'’-]*", re.UNICODE)
STOP = frozenset((
    "a an the and or but nor so if then than that this these those there here it its it's they them their theirs "
    "you your yours we our ours us me my mine i i'm im i'd i've i'll he she his her him who whom whose what which "
    "when where why how is are was were be been being am do does did done doing have has had having can could will "
    "would shall should may might must not no yes yeah ok okay sure please pls thanks thank just also now still "
    "really very too more most less least much many any all each every some few other another such only own same "
    "for from with without into onto upon about above below over under after before between through during to of "
    "in on at by as up down out off again once let let's lets use using used make made keep get got go going want "
    "need needs like one two new old actually instead rather change changed changes switch switched move moved "
    "update updated set never always don't dont doesn't didn't won't can't cannot isn't aren't wasn't weren't "
    "ensure sure need via per etc thing things stuff way").split())
_CONSTRAINT = re.compile(
    r"(?i)\b(?:must(?:n['’]t| not)?|never|always|don['’]?t|do not|does not|doesn['’]t|only|no more than|not more than|"
    r"at most|at least|no later than|maximum|minimum|max|min|budget|deadline|due|by (?:mon|tues|wednes|thurs|fri|"
    r"satur|sun)day|by (?:tomorrow|tonight|eod|end of)|avoid|without|make sure|ensure|required?|has to|have to|"
    r"cannot|can['’]t|under [$€£]?\d|within|limit(?:ed)?|strictly|exactly)\b")
_DECISION = re.compile(
    r"(?i)(?:^\s*(?:no|nope|wait|correction)\s*[,.!:]|\b(?:actually|instead|rather than|chang(?:e|ed|ing)|"
    r"switch(?:ed|ing)?|swap(?:ped)?|replac(?:e|ed|ing)|scratch that|i meant|on second thought|let['’]?s go with|go with|"
    r"no longer|(?:is|are|will be|should be) now|now (?:is|are)|make it|move (?:it|that|this|them|the [\w-]+) to|update (?:the |my |our |it |that )?[\w -]{0,30}\bto)\b|"
    r"\bnot\b[^.!?\n]{1,40}?\bbut\b)")
_SUBJECT = (
    re.compile(r"(?i)\b(?:change|changed|switch|switched|swap|move|moved|update|updated|set|bump|raise|lower|increase|"
               r"decrease|reduce|push|shift|replace)\s+(?:the\s+|my\s+|our\s+|its\s+|this\s+|that\s+)?"
               r"(?P<s>[^\W\d_][\w'’ -]{0,40}?)\s+(?:to|into|from|with)\b"),
    re.compile(r"(?i)\b(?:the|my|our)\s+(?P<s>[^\W\d_][\w-]{1,30}(?:\s+[^\W\d_][\w-]{1,30})?)\s+(?:is|are|should be|"
               r"will be|must be|needs to be|has to be)\s+(?:now\s+|actually\s+)?"),
    re.compile(r"(?i)\bmake\s+(?:the|my|our)\s+(?P<s>[^\W\d_][\w-]{1,30}(?:\s+[^\W\d_][\w-]{1,30})?)\b"),
)
_OLD_VALUE = (
    re.compile(r"(?i)\binstead of\s+(?P<o>[^,.;!?\n]{1,40})"),
    re.compile(r"(?i)\brather than\s+(?P<o>[^,.;!?\n]{1,40})"),
    re.compile(r"(?i)\bnot\s+(?P<o>[^,.;!?\n]{1,40}?)\s*,?\s+but\b"),
    re.compile(r"(?i)\bfrom\s+(?P<o>[^,.;!?\n]{1,30}?)\s+to\b"),
    re.compile(r"(?i)\bno longer\s+(?P<o>[^,.;!?\n]{1,40})"),
)


def _stem(w: str) -> str:
    return w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith(("ss", "us", "is")) else w


def _tokens(text: str) -> list[str]:
    return [t.lower().replace("’", "'") for t in _TOKEN.findall(text)]


def content_words(text: str) -> frozenset[str]:
    """Words that say what a sentence is about: letters only, no stop or cue words, light plural stemming."""
    return frozenset(_stem(t) for t in _tokens(text) if t[0].isalpha() and len(t) >= 3 and t not in STOP)


def value_tokens(text: str) -> frozenset[str]:
    """Content words plus numbers and amounts ($1500, 9:30, 20%): what an old value is matched by."""
    return frozenset(_stem(t) if t[0].isalpha() else t for t in _tokens(text)
                     if (not t[0].isalpha()) or (len(t) >= 2 and t not in STOP))


def _clip(text: str, n: int) -> str:
    text = " ".join((text or "").split())
    if len(text) <= n:
        return text
    cut = text[: n - 1]
    sp = cut.rfind(" ")
    if sp >= n * 0.6:
        cut = cut[:sp]
    return cut.rstrip(" ,;:-") + "…"


def sentences(text: str) -> list[str]:
    return [s.strip() for s in _SPLIT.split(text or "") if s and s.strip()]


# ------------------------------------------------------------------------------------------------------ identifiers
_URL = re.compile(r"https?://[^\s<>\"'`)\]}]+")
_ID_RXS = (
    re.compile(r"(?<![\w/.~])(?:~|\.{1,2})?/(?:[\w.@+-]+/)+[\w.@+-]*"),                      # /abs/path, ~/x/y, ./a/b
    re.compile(r"(?<![\w/.])[\w.-]+/[\w./-]*\.[A-Za-z0-9]{1,6}\b"),                          # src/app.ts
    re.compile(r"\b[A-Za-z]:\\[^\s'\"]+"),                                                     # C:\Users\x
    re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b"),          # uuid
    re.compile(r"\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b"),                        # git SHA
    re.compile(r"(?<![\w&])#\d{3,}\b"),                                                        # #12345
    re.compile(r"\b[A-Z][A-Z0-9]{1,9}-\d{2,}\b"),                                              # ABC-1234
    re.compile(r"(?i)\b(?:order|ticket|invoice|booking|reservation|confirmation|reference|ref|case|tracking|po|id)"
               r"\s*(?:no\.?|number|num|code|#|:)?(?:\s+(?:is|was))?\s*#?(?P<v>(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,})\b"),
)
_FILE_EXT = re.compile(r"\b[\w-]+\.(?:py|js|mjs|ts|tsx|jsx|md|json|ya?ml|csv|tsv|pdf|docx?|xlsx?|pptx?|txt|png|jpe?g|gif|"
                       r"svg|html?|css|sh|sql|go|rs|java|rb|swift|kt|toml|ini|log|zip|ipynb)\b")


def identifiers(text: str) -> list[str]:
    """URLs, paths, ids, SHAs and order numbers in ``text`` (already redacted), in order of appearance."""
    found: list[tuple[int, str]] = []
    rest = text
    for m in _URL.finditer(text):
        found.append((m.start(), m.group(0).rstrip(".,;:!?")))
        rest = rest[: m.start()] + " " * (m.end() - m.start()) + rest[m.end():]
    taken: list[tuple[int, int]] = []
    for rx in (*_ID_RXS, _FILE_EXT):
        for m in rx.finditer(rest):
            g = "v" if "v" in rx.groupindex else 0
            s, e = m.span(g)
            if any(s < b and e > a for a, b in taken):
                continue
            val = m.group(g).rstrip(".,;:!?")
            if len(val) < 3 or val.count("/") == len(val):
                continue
            taken.append((s, e))
            found.append((s, val))
    out: list[str] = []
    for _, v in sorted(found):
        if "[redacted" in v and v.startswith("http") and "?" in v:
            v = v.split("?", 1)[0]          # a link whose query held a token: the link without it
        if "[redacted" in v or v in out:
            continue
        out.append(v)
    return out


# --------------------------------------------------------------------------------------------------------- the plan
@dataclass
class Plan:
    done: int = 0
    total: int = 0
    revision: Any = None
    open_items: list[str] = field(default_factory=list)
    carried: bool = False          # rebuilt from the post-compaction snapshot (open items only)


_SNAPSHOT_ITEM = re.compile(r"^\s*- \[(?P<m>.)\] (?:(?P<id>[\w.-]+)\. )?(?P<c>.*?)(?: \((?P<s>pending|in_progress|completed|cancelled)\))?\s*$")


def _todo_result(content: Any) -> Optional[dict[str, Any]]:
    if isinstance(content, str) and '"todos"' not in content[:200]:
        return None                       # most tool rows: no copy of a 60 KB page
    t = text_of(content).strip()
    if not t.startswith("{") or '"todos"' not in t:
        return None
    try:
        d = json.loads(t)
    except ValueError:
        return None
    if isinstance(d, dict) and isinstance(d.get("todos"), list):
        return d
    return None


def latest_plan(messages: list[Any]) -> Optional[Plan]:
    """The newest todo_list result (a tool row: the whole list), else the newest preserved-task-list snapshot (a
    compaction folds it into a user row; open items only); None without either."""
    for m in reversed(messages or []):
        if isinstance(m, dict) and m.get("role") == "tool":
            d = _todo_result(m.get("content"))
            if d is None:
                continue
            items = [i for i in d["todos"] if isinstance(i, dict)]
            live = [i for i in items if str(i.get("status") or "") != "cancelled"]
            plan = Plan(done=sum(1 for i in live if i.get("status") == "completed"), total=len(live),
                        revision=d.get("revision"))
            for status, mark in (("in_progress", "[>]"), ("pending", "[ ]")):
                for i in live:
                    if i.get("status") == status:
                        ident = str(i.get("id") or "").strip()
                        label = redact(str(i.get("content") or ""))
                        plan.open_items.append(f"{mark} " + (f"{ident}. " if ident else "") +
                                               _clip(label, PLAN_ITEM_MAX_CHARS))
            return plan
    for m in reversed(messages or []):
        if isinstance(m, dict) and m.get("role") == "user":
            t = text_of(m.get("content"))
            i = t.find(TODO_SNAPSHOT_HEADER)
            if i == -1:
                continue
            plan = Plan(carried=True)
            for line in t[i + len(TODO_SNAPSHOT_HEADER):].splitlines():
                sm = _SNAPSHOT_ITEM.match(line)
                if not sm:
                    if line.strip() and not line.startswith(" "):
                        break
                    continue
                if sm.group("s") in ("completed", "cancelled"):
                    continue
                mark = "[>]" if sm.group("s") == "in_progress" or sm.group("m") == ">" else "[ ]"
                ident = sm.group("id") or ""
                plan.open_items.append(f"{mark} " + (f"{ident}. " if ident else "") +
                                       _clip(redact(sm.group("c")), PLAN_ITEM_MAX_CHARS))
            plan.open_items.sort(key=lambda s: not s.startswith("[>]"))
            return plan if plan.open_items else None
    return None


# ------------------------------------------------------------------------------------------------- the task state
@dataclass
class Item:
    kind: str                      # "constraint" | "decision"
    text: str
    seq: int
    words: frozenset
    values: frozenset
    keys: list[tuple[frozenset, frozenset]]   # each change in the sentence: (what it is about, the kinds of value it
                                              # gives): "change the budget to $2000" -> ({budget}, {money})
    old: list[frozenset]
    kinds: frozenset = frozenset()  # value_kinds of the whole sentence
    dead: bool = False
    changed: bool = False


@dataclass
class TaskState:
    goal: str = ""
    first_request: str = ""
    user_turns: int = 0
    constraints: list[Item] = field(default_factory=list)
    decisions: list[Item] = field(default_factory=list)
    plan: Optional[Plan] = None
    ids: list[str] = field(default_factory=list)

    @property
    def has_plan(self) -> bool:
        return self.plan is not None


def _ack(text: str) -> bool:
    ws = [w for w in re.findall(r"[^\W\d_]+", text.lower())]
    return len(ws) <= 3 and all(w in _ACK for w in ws)


_MONEY = re.compile(r"(?i)[$€£]\s?\d|\d\s?(?:usd|eur|gbp|cad|dollars?|euros?|pounds?|bucks)\b")
_VALUE_END = re.compile(r"(?i),|;| and | but | instead of | rather than ")


def value_kinds(text: str, fragment: bool = False) -> frozenset[str]:
    """What kinds of value ``text`` holds: money ($2000), a number (4 days, 9am), a name (Baixa, PDF, Friday). A
    sentence's first word is capitalised anyway; a ``fragment`` (the words after "change X to") has no such word."""
    kinds = set()
    if _MONEY.search(text):
        kinds.add("money")
    elif re.search(r"\d", text):
        kinds.add("number")
    ws = text.split()
    if any(w[:1].isupper() and w not in ("I", "I'm", "I’m", "I'd", "I'll", "I've") for w in (ws if fragment else ws[1:])):
        kinds.add("name")
    return frozenset(kinds)


def _item(kind: str, text: str, seq: int) -> Item:
    keys = []
    for rx in _SUBJECT:
        for m in rx.finditer(text):
            k = content_words(m.group("s"))
            if k:
                val = _VALUE_END.split(text[m.end():], 1)[0]
                keys.append((k, value_kinds(val, fragment=True)))
    old = [v for v in (value_tokens(m.group("o")) for rx in _OLD_VALUE for m in rx.finditer(text)) if v]
    return Item(kind, text, seq, content_words(text), value_tokens(text), keys, old, value_kinds(text))


def _supersedes(new: Item, old: Item) -> bool:
    """``new`` (said later) makes ``old`` stale: it names the value ``old`` holds as replaced ("instead of X",
    "not X but Y", "from X to Y"; a bare number only together with a shared word), it gives the thing ``old`` is about
    a new value of the same kind ("change the budget to $2000" vs "budget at most $1500", not vs "flights before
    9am" for "switch the flight to TAP"), or it restates ``old`` with another value."""
    for v in new.old:
        if v <= old.values and (any(t[0].isalpha() for t in v) or new.words & old.words):
            return True
    if new.kind == "decision":
        keys = new.keys or ([(new.words, new.kinds)] if 1 <= len(new.words) <= 3 else [])
        if any(k <= old.words and (not kinds or not old.kinds or kinds & old.kinds) for k, kinds in keys):
            return True
    if new.words and old.words:
        inter = len(new.words & old.words)
        if inter and inter / len(new.words | old.words) >= 0.5:
            return True
    return False


def analyze(messages: list[Any]) -> TaskState:
    """The person's turns of ``messages`` read for the digest (see the module docstring). Constraints, decisions and
    identifiers come from the last WINDOW_TURNS real turns (older ones are in the summaries already)."""
    st = TaskState()
    raw = [t for t in (person_text(m) for m in messages or []) if t is not None]
    st.user_turns = len(raw)
    first = next((t for t in raw if not _ack(t)), "")
    last = next((t for t in reversed(raw) if not _ack(t)), "")
    st.first_request = _clip(redact(first[:4 * GOAL_MAX_CHARS]), GOAL_MAX_CHARS)
    st.goal = _clip(redact(last[:4 * GOAL_MAX_CHARS]), GOAL_MAX_CHARS)
    turns = [redact(t[:TURN_MAX_CHARS]) for t in raw[-WINDOW_TURNS:]]
    items: list[Item] = []
    live_text: set[str] = set()
    seq = 0
    for t in turns:
        for s in sentences(t):
            kind = "decision" if _DECISION.search(s) else "constraint" if _CONSTRAINT.search(s) else ""
            if not kind or _ack(s):
                continue
            norm = " ".join(s.lower().split())
            if norm in live_text:
                continue        # said again word for word: the first mention stands
            seq += 1
            new = _item(kind, s, seq)
            for old in items:
                if not old.dead and _supersedes(new, old):
                    old.dead = True
                    live_text.discard(" ".join(old.text.lower().split()))
                    new.changed = True
            items.append(new)
            live_text.add(norm)
    live = [i for i in reversed(items) if not i.dead]
    st.constraints = [i for i in live if i.kind == "constraint"]
    st.decisions = [i for i in live if i.kind == "decision"]
    stale = [v for i in items for v in i.old]
    for t in reversed(turns):
        if len(st.ids) >= IDS_MAX:
            break
        for v in identifiers(t):
            if v in st.ids or len(st.ids) >= IDS_MAX:
                continue
            if any(value_tokens(v) <= vt for vt in stale):
                continue        # the value a correction replaced
            st.ids.append(v[:ID_MAX_CHARS])
    st.plan = latest_plan(messages)
    return st


# ------------------------------------------------------------------------------------------------------ rendering
def _plan_line(plan: Plan) -> str:
    if plan.carried:
        head = "Plan (open items carried over)"
    else:
        head = f"Plan: {plan.done}/{plan.total} done" + (f" (rev {plan.revision})" if plan.revision not in (None, "") else "")
    if plan.open_items:
        return head + ". Open: " + "; ".join(plan.open_items[:PLAN_OPEN_MAX]) + \
            (f"; +{len(plan.open_items) - PLAN_OPEN_MAX} more" if len(plan.open_items) > PLAN_OPEN_MAX else "")
    return head + "."


def _render(st: TaskState, caps: dict[str, int]) -> str:
    out: list[str] = []
    if st.goal:
        out.append("Open goal: " + _clip(st.goal, caps["goal"]))
    if st.constraints[: caps["constraints"]]:
        out.append("Constraints:")
        out += ["- " + _clip(i.text, ITEM_MAX_CHARS) + (" (changed)" if i.changed else "")
                for i in st.constraints[: caps["constraints"]]]
    if st.decisions[: caps["decisions"]]:
        out.append("Decisions / latest values:")
        out += ["- " + _clip(i.text, ITEM_MAX_CHARS) + (" (changed)" if i.changed else "")
                for i in st.decisions[: caps["decisions"]]]
    if st.plan is not None:
        out.append(_clip(_plan_line(st.plan), caps["plan"]))
    if st.ids[: caps["ids"]]:
        out.append("Identifiers: " + ", ".join(st.ids[: caps["ids"]]))
    return "\n".join(out)


def render(st: TaskState, max_chars: int = DIGEST_MAX_CHARS) -> str:
    """The digest text of ``st``, <= ``max_chars``: lower-priority items go first when it does not fit (identifiers,
    then constraints, then decisions; the goal and the plan line shrink last)."""
    caps = {"goal": GOAL_MAX_CHARS, "constraints": 5, "decisions": 5, "plan": 420, "ids": IDS_MAX}
    text = _render(st, caps)
    order = ("ids", "constraints", "ids", "decisions", "constraints", "ids", "decisions")
    i = 0
    while len(text) > max_chars:
        if i < 40:
            k = order[i % len(order)]
            if caps[k] > 1:
                caps[k] -= 1
            elif caps["plan"] > 160:
                caps["plan"] -= 60
            elif caps["goal"] > 120:
                caps["goal"] -= 40
            i += 1
            text = _render(st, caps)
            continue
        cut = text[:max_chars]                       # last resort: whole lines only
        text = cut[: cut.rfind("\n")] if "\n" in cut else _clip(cut, max_chars)
    return text


def task_digest(messages: list[dict[str, Any]], session_id: str = "") -> str:
    """Deterministic (no model) <= 1,200-char task-state digest of a transcript (OpenAI-style message dicts): the
    open goal, constraints, latest decisions, the todo plan and identifiers, from the person's own words only. "" when
    there is nothing to say. Never raises. ``session_id`` is accepted for the vixi_context contract (unused)."""
    del session_id
    try:
        return render(analyze(list(messages or [])))
    except Exception:  # noqa: BLE001 - a digest is a hint for the summary; it must never fail a compaction
        return ""


def store_line(st: TaskState, max_chars: int = STORE_MAX_CHARS) -> str:
    """One line (<= ``max_chars``) of ``st`` for the memory tree (``projects/<chat>``): a fact is one line of at most
    store.FACT_MAX_CHARS. Goal, latest values, plan, constraints, ids, in that order of priority."""
    parts: list[str] = []
    budget = max_chars - len("Task state: ")

    def add(label: str, body: str, cap: int) -> None:
        nonlocal budget
        if not body or budget <= len(label) + 12:
            return
        piece = label + _clip(body, max(10, min(cap, budget - len(label) - 2)))
        parts.append(piece)
        budget -= len(piece) + 2

    add("goal: ", st.goal, 150)
    add("latest: ", "; ".join(i.text.rstrip(".") for i in st.decisions[:3]), 110)
    if st.plan is not None:
        nxt = "; ".join(st.plan.open_items[:2])
        body = ("open: " + nxt) if st.plan.carried else (f"{st.plan.done}/{st.plan.total} done" + (f", next: {nxt}" if nxt else ""))
        add("plan ", body, 110)
    add("constraints: ", "; ".join(i.text.rstrip(".") for i in st.constraints[:3]), 90)
    add("ids: ", ", ".join(st.ids[:3]), 80)
    line = "Task state: " + " ".join(p if p.endswith(("…", ".")) else p + "." for p in parts)
    # the tree refuses anything key-shaped (store.scan_secret): no "token=[redacted]" or "password is [redacted]"
    line = _REDACTED_BITS.sub("", line).replace(REDACTED, "")
    line = " ".join(line.replace("(source:", "[source:").split())
    return _clip(line, max_chars)


_REDACTED_BITS = re.compile(r"(?i)[?&][^\s=&?]+=\[redacted\]|\b(?:password|passwd|pwd|passcode|pin|secret|token|"
                            r"api[ _-]?key|private key|access key|client secret|key)s?\s*(?:is|was|=|:)?\s*\[redacted\]")
