"""session_search ergonomics (patch p42; copied to tools/vixi_session_args.py). Stdlib only.

Measured in memory mode (docs/benchmarks/locomo/LOG.md, R3-H2; LoCoMo conv-30, Haiku 5.5): one 25-question task made
78 tool calls, 25 of them session_search calls that returned nothing useful:
1. **Zero hits for a multi-word query.** FTS5 ANDs the terms. Upstream retries with any term (``_or_relaxed_query``),
   but only when the SQL match is empty, and the question's own chat (and other new chats) usually holds every word of
   the question, so the SQL match is not empty. The tool then drops the current chat's rows and answers
   ``count: 0``. 17 such calls in one task ("dance studio decided", "Gina DoorDash", ...), each followed by another guess.
   ``wrap_search``: a discovery answer with no result, for a query of two or more words without explicit OR/NOT, is
   retried once with any word (BM25 ranks chats with more of the words first) and says so in ``note``.
2. **A batched ``calls`` argument** (``{"calls": "[{\\"name\\": \\"session_search\\", \\"arguments\\": {...}}]"}``, the
   shape of upstream's tool_call bridge) was dropped by the argument mapping, so the call fell through to BROWSE and
   listed 10 recent chats, 9 times in a row. ``route``: ``calls`` (a JSON string or a list, nested ``calls`` flattened)
   runs each session_search call, at most ``MAX_BATCH``; ``query`` given as a list of strings runs one search per string.
3. **Malformed arguments became browse.** Only an empty argument set (or limit alone) lists recent chats now; unknown
   argument names without query/session_id, or an unparseable ``calls``, return an error that shows the right shape.

R4-H1 (docs/benchmarks/longmemeval-s/LOG.md; round 3 memory mode, Haiku 5.5): 44% of discovery calls still returned
nothing, because the index has no stemming ("dancing" never matches "dance") and a discovery answer held at most 3 chats.
The agent then took one empty answer as proof. ``wrap_search`` now walks a relaxed ladder and says which rung matched:
  all words (upstream, unchanged) -> stemmed prefixes, all of them (``danc* studio*``) -> any content word or prefix
  (OR, BM25 ranks chats with more of them first); a miss on every rung says "no lexical match; try synonyms", never
  "not found". A discovery answer holds up to ``DEFAULT_LIMIT`` chats (the caller's limit still wins), and every compact
  hit carries its matched turn with ``CONTEXT_TURNS`` turns on each side. ``date`` (or ``on``: a day 2023-05-20, or a
  month 2023-05) is a real filter on the chat's start date, mapped to upstream's after/before; a dated search with no
  hit falls back to all dates and says so.
"""
from __future__ import annotations

import inspect
import json
import os
import re
from typing import Any, Callable, Optional



def enabled() -> bool:
    """R3-H2/R4-H1 are behind VIXI_RECALL_R4H1 (default OFF): measured on the round-3 stack, not on today's. Off, every
    function here hands the call to upstream unchanged."""
    return os.environ.get("VIXI_RECALL_R4H1", "").strip().lower() in ("1", "true", "yes", "on")


MAX_BATCH = 5
MAX_RELAXED_TERMS = 8
DEFAULT_LIMIT = 8          # chats per discovery answer when the caller gives no limit (upstream: 3, max 10)
CONTEXT_TURNS = 2          # turns on each side of a compact hit's matched turn
CONTEXT_MAX_CHARS = 300    # per neighbouring turn
ANCHOR_MAX_CHARS = 1200    # the matched turn itself
MIN_PREFIX = 4             # shorter stems stay exact words (car* would match career, card, ...)
# plural / -ing / -ed / -ship / -tion endings, longest first; the stem then matches every form as a prefix
SUFFIXES = ("ations", "ation", "tions", "tion", "ships", "ship", "ings", "ing", "ies", "es", "ed", "ly", "s")
DATE_KEYS = ("date", "on", "day")
KNOWN = frozenset(("query", "limit", "sort", "detail", "after", "before", "exclude_session_ids", "session_id",
                   "around_message_id", "window", "role_filter", "profile"))
NO_MATCH_NOTE = ("No lexical match on any rung (all words, word stems, any word). This is not proof it was never said: "
                 "try synonyms or other distinctive words (a name, a place, an object, a number), and memory_tree "
                 "search, before answering that it is not there.")
# Words that say nothing about which chat to find: dropped from the any-word retry (BM25 would rank them low anyway,
# but "what did I say about it" would match every chat).
STOPWORDS = frozenset((
    "a an and are as at be been but by can could did do does for from had has have he her him his how i i'm if in is it "
    "its me my of on or our she so than that the their them then there they this to was we were what when where which "
    "who whom why will with would you your about after before into over just also any some all not no yes said say "
    "says tell told user chat chats talk talked mention mentioned").split())
SHAPE = ("session_search shapes: session_search(query=\"2-4 key words\") finds chats; session_search(session_id=..., "
         "around_message_id=...) scrolls in one; session_search(session_id=...) reads one; no arguments lists recent "
         "chats. Several searches: one call per query, or calls=[{\"name\": \"session_search\", \"arguments\": "
         "{\"query\": \"...\"}}, ...] (at most %d)." % MAX_BATCH)


def _error(message: str) -> str:
    return json.dumps({"success": False, "error": message}, ensure_ascii=False)


def _loads(text: str) -> Any:
    try:
        return json.loads(text)
    except ValueError:
        return None


def _flatten(raw: Any, depth: int = 0) -> Optional[list[dict[str, Any]]]:
    """``calls`` as a list of argument dicts, or None when it is not a recognisable list of session_search calls."""
    if isinstance(raw, str):
        raw = _loads(raw.strip())
    if isinstance(raw, dict):
        raw = [raw]
    if not isinstance(raw, list) or depth > 3:
        return None
    out: list[dict[str, Any]] = []
    for item in raw:
        if isinstance(item, str):                     # a bare query string
            out.append({"query": item})
            continue
        if not isinstance(item, dict):
            return None
        name = item.get("name") or item.get("tool") or item.get("tool_name")
        if name and str(name) != "session_search":
            return None
        args = item.get("arguments", item.get("args", item.get("input", item.get("parameters", None))))
        if args is None:
            args = {k: v for k, v in item.items() if k not in ("name", "tool", "tool_name")}
        if isinstance(args, str):
            args = _loads(args)
        if not isinstance(args, dict):
            return None
        if "calls" in args:                           # nested batches (seen 4x in one task): flatten them
            inner = _flatten(args["calls"], depth + 1)
            if inner is None:
                return None
            out.extend(inner)
            rest = {k: v for k, v in args.items() if k != "calls"}
            if rest.get("query") or rest.get("session_id"):
                out.append(rest)
            continue
        out.append(args)
    return out


def date_window(value: Any) -> Optional[tuple[str, str]]:
    """``date`` as upstream's (after, before) bounds on the chat's start: a day (2023-05-20, 2023/05/20) is that day,
    a month (2023-05) that month. None when it is not one of those shapes."""
    import datetime as _dt
    text = str(value or "").strip()
    m = re.match(r"^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?", text)
    if not m:
        return None
    try:
        y, mo = int(m.group(1)), int(m.group(2))
        if m.group(3):
            start = _dt.date(y, mo, int(m.group(3)))
            end = start + _dt.timedelta(days=1)
        else:
            start = _dt.date(y, mo, 1)
            end = _dt.date(y + (mo == 12), mo % 12 + 1, 1)
    except ValueError:
        return None
    return start.isoformat(), end.isoformat()


def _dated(args: dict[str, Any]) -> tuple[dict[str, Any], Optional[str], bool]:
    """(args without the date keys, the date given, whether it became a filter)."""
    key = next((k for k in DATE_KEYS if k in args and args.get(k) not in (None, "")), None)
    rest = {k: v for k, v in args.items() if k not in DATE_KEYS}
    if key is None:
        return rest, None, False
    win = date_window(args[key])
    if win is None or rest.get("after") or rest.get("before"):
        return rest, str(args[key]), False
    rest["after"], rest["before"] = win
    return rest, str(args[key]), True


def _run_dated(args: dict[str, Any], call: Callable[[dict[str, Any]], Any]) -> str:
    """One search whose ``date`` is a real filter on the chat's start; no hit that day -> all dates, said so."""
    rest, given, applied = _dated(args)
    out = call(rest)
    out = out if isinstance(out, str) else json.dumps(out, ensure_ascii=False)
    body = _loads(out)
    if not isinstance(body, dict):
        return out
    if not applied:
        if given is not None:
            body["note"] = (f"date {given!r} was not read as a day (YYYY-MM-DD) or month (YYYY-MM); searched all "
                            "dates. " + str(body.get("note") or "")).strip()
        return json.dumps(body, ensure_ascii=False)
    if body.get("mode") == "discover" and not body.get("results"):
        wide = {k: v for k, v in rest.items() if k not in ("after", "before")}
        out2 = call(wide)
        body2 = _loads(out2) if isinstance(out2, str) else out2
        if isinstance(body2, dict) and body2.get("results"):
            body2["date_filter"] = {"date": given, "matched": False}
            body2["note"] = (f"No chat started on {given} matches; these matches are from other dates (check each "
                             "result's `when`). " + str(body2.get("note") or "")).strip()
            return json.dumps(body2, ensure_ascii=False)
    body["date_filter"] = {"date": given, "after": rest["after"], "before": rest["before"], "matched": bool(body.get("results"))}
    return json.dumps(body, ensure_ascii=False)


def route(args: Any, call: Callable[[dict[str, Any]], Any]) -> Optional[str]:
    """None when ``args`` is an ordinary single call (the caller runs it); else the answer: a batch run through
    ``call`` (one session_search per entry) or an error that names the right shape. Always None when the flag is off."""
    if not enabled():
        return None
    if not isinstance(args, dict):
        return _error("session_search takes an object of arguments. " + SHAPE)
    query = args.get("query")
    if isinstance(query, list) and query and all(isinstance(q, str) for q in query):
        batch: Optional[list[dict[str, Any]]] = [{**{k: v for k, v in args.items() if k not in ("query", "calls")},
                                                  "query": q} for q in query]
    elif "calls" in args:
        batch = _flatten(args.get("calls"))
        if batch is None:
            return _error("calls could not be read (expected a JSON list of {\"name\": \"session_search\", "
                          "\"arguments\": {...}}). " + SHAPE)
        if isinstance(query, str) and query.strip() or args.get("session_id"):
            batch.insert(0, {k: v for k, v in args.items() if k != "calls"})
    else:
        if query is not None and not isinstance(query, str):
            return _error("query must be a string of 2-4 key words. " + SHAPE)
        unknown = sorted(k for k in args if k not in KNOWN and k not in DATE_KEYS)
        if unknown and not (isinstance(query, str) and query.strip()) and not args.get("session_id"):
            return _error("unknown argument(s) " + ", ".join(unknown)[:200] + "; nothing was searched. " + SHAPE)
        if any(k in args for k in DATE_KEYS) and isinstance(query, str) and query.strip() and not args.get("session_id"):
            return _run_dated(args, call)
        return None
    batch = [b for b in batch if isinstance(b, dict)]
    if not batch:
        return _error("calls is empty. " + SHAPE)
    dropped = max(0, len(batch) - MAX_BATCH)
    results = []
    for sub in batch[:MAX_BATCH]:
        dated = any(k in sub for k in DATE_KEYS)
        sub = {k: v for k, v in sub.items() if k in KNOWN or k in DATE_KEYS}
        if not (isinstance(sub.get("query"), str) and sub["query"].strip()) and not sub.get("session_id"):
            results.append({"arguments": sub, "result": {"success": False, "error": "each call needs query or session_id"}})
            continue
        out = _run_dated(sub, call) if dated and not sub.get("session_id") else call(sub)
        parsed = _loads(out) if isinstance(out, str) else out
        results.append({"arguments": sub, "result": parsed if parsed is not None else out})
    body: dict[str, Any] = {"success": True, "mode": "batch", "count": len(results), "results": results}
    if dropped:
        body["note"] = f"{dropped} more call(s) not run (at most {MAX_BATCH} per batch)"
    return json.dumps(body, ensure_ascii=False)


def relaxed_query(query: str) -> Optional[str]:
    """The query as an any-word FTS5 query (quoted phrases kept whole, stopwords dropped), or None when it has fewer than
    two usable units or uses explicit OR/NOT (the caller chose exact semantics)."""
    q = (query or "").strip()
    if not q or re.search(r"(?:^|\s)(?:OR|NOT)(?:\s|$)", q):
        return None
    units: list[str] = []
    for phrase in re.findall(r'"([^"]+)"', q):
        words = re.findall(r"\w+", phrase)
        if words:
            units.append('"' + " ".join(words) + '"')
    rest = re.sub(r'"[^"]*"', " ", q)
    for w in re.findall(r"\w+", rest):
        lw = w.lower()
        if lw in STOPWORDS or lw == "and" or (len(lw) < 2 and not lw.isdigit()):
            continue
        tok = '"' + w + '"'
        if tok.lower() not in (u.lower() for u in units):
            units.append(tok)
    units = units[:MAX_RELAXED_TERMS]
    return " OR ".join(units) if len(units) >= 2 else None


def stem(word: str) -> str:
    """A crude English stem for an FTS5 prefix (no stemming in the index): drop one plural / -ing / -ed / -ship /
    -tion ending, then a final e, keeping at least 3 letters (dancing, danced, dances, dance -> danc)."""
    w = word.lower()
    for suf in SUFFIXES:
        if w.endswith(suf) and len(w) - len(suf) >= 3:
            w = w[: -len(suf)] + ("y" if suf == "ies" else "")
            break
    if w.endswith("e") and len(w) > MIN_PREFIX:
        w = w[:-1]
    return w


def _content_units(query: str) -> Optional[list[tuple[str, str]]]:
    """[(exact unit, stemmed unit)] for the query's quoted phrases and content words (stopwords dropped); None when
    the query uses explicit OR/NOT or its own prefix (*), i.e. the caller chose exact FTS5 semantics."""
    q = (query or "").strip()
    if not q or "*" in q or re.search(r"(?:^|\s)(?:OR|NOT)(?:\s|$)", q):
        return None
    units: list[tuple[str, str]] = []
    for phrase in re.findall(r'"([^"]+)"', q):
        words = re.findall(r"\w+", phrase)
        if words:
            exact = '"' + " ".join(words) + '"'
            units.append((exact, exact))
    rest = re.sub(r'"[^"]*"', " ", q)
    seen: set[str] = {u[0].lower() for u in units}
    for w in re.findall(r"\w+", rest):
        lw = w.lower()
        if lw in STOPWORDS or (len(lw) < 2 and not lw.isdigit()) or ('"' + lw + '"') in seen:
            continue
        seen.add('"' + lw + '"')
        st = stem(w) if not lw.isdigit() else lw
        units.append(('"' + w + '"', (st + "*") if len(st) >= MIN_PREFIX and not lw.isdigit() else '"' + w + '"'))
    return units[:MAX_RELAXED_TERMS]


def ladder(query: str) -> list[tuple[str, str]]:
    """The relaxed rungs after the exact query: [(rung, FTS5 query)], each different from the ones before."""
    units = _content_units(query)
    if not units:
        return []
    rungs: list[tuple[str, str]] = []
    stemmed = " ".join(u[1] for u in units)
    if any(u[0] != u[1] for u in units):
        rungs.append(("stemmed", stemmed))
    if len(units) >= 2:
        terms = []
        for exact, st in units:   # the stem's prefix covers the word itself, except a -ies plural (cities -> city*)
            terms.append(st)
            if st.endswith("*") and not exact.strip('"').lower().startswith(st[:-1]):
                terms.append(exact)
        rungs.append(("any_word", " OR ".join(dict.fromkeys(terms))))
    return rungs


def _clip(text: Any, cap: int) -> Any:
    if isinstance(text, str) and len(text) > cap:
        return text[:cap] + "…"
    return text


def _with_context(fn: Callable[..., str], bound: inspect.BoundArguments, body: dict[str, Any]) -> None:
    """Each compact hit (only its matched turn) gets CONTEXT_TURNS turns on each side, via upstream's own scroll (same
    current-chat guards). Best effort: a failed scroll leaves the hit as it was."""
    base = {k: bound.arguments.get(k) for k in ("db", "current_session_id", "profile") if k in bound.arguments}
    for entry in body.get("results") or []:
        if not isinstance(entry, dict) or entry.get("detail") != "compact":
            continue
        sid, mid = entry.get("session_id"), entry.get("match_message_id")
        if not sid or mid is None:
            continue
        try:
            view = _loads(fn(session_id=sid, around_message_id=mid, window=CONTEXT_TURNS, **base))
        except Exception:  # noqa: BLE001
            continue
        msgs = view.get("messages") if isinstance(view, dict) else None
        if not msgs:
            continue
        shaped = []
        for m in msgs:
            if not isinstance(m, dict):
                continue
            m = dict(m)
            m["content"] = _clip(m.get("content"), ANCHOR_MAX_CHARS if m.get("id") == mid else CONTEXT_MAX_CHARS)
            shaped.append(m)
        entry["messages"] = shaped
        entry["detail"] = "compact+context"


def wrap_search(fn: Callable[..., str]) -> Callable[..., str]:
    """``session_search`` with the relaxed ladder, more chats per answer and context around each hit (see the module
    docstring, R4-H1)."""
    if getattr(fn, "_vixi_wrapped", False):
        return fn
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return fn

    def wrapped(*a: Any, **kw: Any) -> str:
        if not enabled():
            return fn(*a, **kw)
        try:
            bound = sig.bind(*a, **kw)
        except TypeError:
            return fn(*a, **kw)
        query = bound.arguments.get("query")
        if not isinstance(query, str) or not query.strip() or bound.arguments.get("session_id"):
            return fn(*a, **kw)
        if "limit" in sig.parameters and bound.arguments.get("limit") in (None, "", 0):
            bound.arguments["limit"] = DEFAULT_LIMIT
        out = fn(*bound.args, **bound.kwargs)
        body = _loads(out) if isinstance(out, str) else None
        if not isinstance(body, dict) or body.get("mode") != "discover":
            return out
        rung = "all_words"
        if not body.get("results"):
            rung = ""
            for name, q2 in ladder(query):
                bound.arguments["query"] = q2
                out2 = fn(*bound.args, **bound.kwargs)
                body2 = _loads(out2) if isinstance(out2, str) else None
                if isinstance(body2, dict) and body2.get("results"):
                    body2["query"], body2["relaxed_query"] = query, q2
                    body, rung = body2, name
                    break
            bound.arguments["query"] = query
        if not rung:
            body.pop("message", None)
            body["match"] = "none"
            body["note"] = NO_MATCH_NOTE
            return json.dumps(body, ensure_ascii=False)
        body["match"] = rung
        if rung == "stemmed":
            body["note"] = ("No chat has these exact words; matched by word stems (other forms of the same words). "
                            "Check that each match is about the right thing.")
        elif rung == "any_word":
            body["note"] = ("No chat has all of these words; showing the best partial matches (chats with more of the "
                            "words rank first). Check that each match is about the right thing; for a count or a list, "
                            "search again with other words and combine.")
        _with_context(fn, bound, body)
        return json.dumps(body, ensure_ascii=False)

    wrapped._vixi_wrapped = True  # type: ignore[attr-defined]
    wrapped.__wrapped__ = fn      # type: ignore[attr-defined]
    wrapped.__name__ = getattr(fn, "__name__", "session_search")
    wrapped.__doc__ = fn.__doc__
    return wrapped


def wrap_entry(registry: Any, name: str = "session_search") -> bool:
    """The registry's handler (direct calls through the tool_call bridge) gets ``route`` too."""
    try:
        entry = registry.get_entry(name)
        orig = entry.handler
    except Exception:  # noqa: BLE001 - an upstream without the entry: nothing to wrap
        return False
    if getattr(orig, "_vixi_wrapped", False):
        return True

    def handler(args: Any, **kw: Any) -> Any:
        routed = route(args, lambda a: orig(a, **kw))
        return routed if routed is not None else orig(args, **kw)

    handler._vixi_wrapped = True  # type: ignore[attr-defined]
    try:
        entry.handler = handler
    except Exception:  # noqa: BLE001 - a frozen entry: the inline executor path still routes
        return False
    return True
