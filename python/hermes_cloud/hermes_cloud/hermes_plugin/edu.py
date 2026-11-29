"""Vixi AI for Education tools (toolset ``hermes_cloud_edu``; docs/education/CONTRACT.md §5) and the system prompt
section ``hermes-cloud.zz-edu``.

Vixi (the model) writes the content itself: notes, cards, questions, plans, rubrics. These tools VALIDATE that
content against the shared protocol shapes (``packages/protocol/src/edu.ts``), VERIFY math with SymPy (numeric and
math quiz keys are recomputed by the files toolkit), PERSIST it in control (``edu_client``), and return the exact
Markdown to put in the reply, e.g. ``[Derivatives quiz](tavix-quiz:<id>)``, which the apps render as a live card.

Heavy work (SymPy, matplotlib, WeasyPrint, PyMuPDF/OCR, piper) runs in the ``hermes-files`` toolkit venv
(``hermes-files edu …`` / ``inspect``); this module is stdlib only because it is loaded inside the Hermes gateway.

Also here: the Socratic guard hook (``transform_llm_output`` → agent ``/edu/guard``; see ``hermes_cloud/edu.py``),
and school safety (``edu_safety``): the safety rules in the prompt section and a ``pre_tool_call`` hook that blocks
browser / web tools when the school turned browsing off for the account.
"""
from __future__ import annotations

import json
import math
import os
import re
import tempfile
import threading
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from . import client, edu_client, edu_safety, files, net_safe
from .edu_client import EduError

TOOLSET = "hermes_cloud_edu"
# Sorts after the connections section (prompt.SECTION_ID): upstream renders by id and drops what overflows 8000 chars.
SECTION_ID = "hermes-cloud.zz-edu"

from .edu_validate import (
    QUESTION_KINDS,
    CARD_KINDS,
    LEVELS,
    ACTIVITIES,
    UUID_RE,
    LINK_KINDS,
    CARD,
    Invalid,
    _ok,
    _err,
    _str,
    _num,
    _id,
    link,
    _card_md,
    _math_balanced,
    _ELEMENTS,
    _CHEM_SUB,
    _CHEM_GROUP,
    _CHEM_CHARGE,
    _CHEM_STATE,
    _CHEM_SEP,
    _CHEM_ARROWS,
    _MATH_SPAN,
    _chem_species,
    _chem_expr,
    _chem_upright,
    _QUESTION_PREFIX,
    _question_label,
    _source,
    _tmp_json,
    toolkit,
    share,
    _out_path,
    _cl,
    _guarded,
    _MD,
    SOURCE_SCHEMA,
    CHOICE_SCHEMA,
    QUESTION_SCHEMA,
    CARD_SCHEMA,
    PLAN_ITEM_SCHEMA,
    ASSIGNMENT_Q_SCHEMA,
    RUBRIC_SCHEMA,
    GRAPH_SPEC_SCHEMA,
    _choices,
    _choice_id,
    _alias,
    validate_question,
    validate_card,
    _iso,
    _iso_dt,
    _dt,
)


# ---------------------------------------------------------------------- study_set_create
STUDY_SET_SCHEMA = {
    "name": "study_set_create",
    "description": (
        "Create a Vixi AI study set (the hub for notes, flashcards, quizzes and plans) from the user's material: "
        "attached files (PDF, slides, docs, photos of notes/handwriting are OCR'd, audio/video are transcribed), web "
        "URLs, text you already have (a transcript, your research) or just a topic. The text is extracted page by page "
        "and indexed so study_search can cite it. Returns `markdown` (a tavix-set link) to put in your reply and the "
        "set id to pass to make_notes / make_flashcards / make_quiz / study_plan. To add material to an existing set, "
        "pass set_id."),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "maxLength": 200, "description": "e.g. 'AP Biology – Unit 3: Cells'."},
            "subject": {"type": "string", "maxLength": 80},
            "level": {"type": "string", "enum": list(LEVELS)},
            "description": {"type": "string", "maxLength": 1000},
            "file_ids": {"type": "array", "items": {"type": "string"}, "maxItems": 20,
                         "description": "Attachments: hermes-file:<id>, or a path from <attachments> / the workspace."},
            "urls": {"type": "array", "items": {"type": "string"}, "maxItems": 10, "description": "Web pages or PDFs to read."},
            "texts": {"type": "array", "maxItems": 10, "description": "Text you already have (e.g. a YouTube transcript you fetched).",
                      "items": {"type": "object", "properties": {"title": {"type": "string"}, "text": {"type": "string"},
                                                                 "ref": {"type": "string", "description": "URL it came from."}},
                                "required": ["title", "text"]}},
            "topic": {"type": "string", "maxLength": 300, "description": "For a set without material (you teach from knowledge)."},
            "set_id": {"type": "string", "description": "Add the sources to this existing set instead of creating one."},
            "class_id": {"type": "string", "description": "Teacher: attach the set to one of your classes."},
        },
        "required": ["title"],
    },
}
MAX_SOURCE_CHARS = 1_500_000
_PAGE_RE = re.compile(r"^--- (?:page|slide|sheet) (\d+)[^\n]*---\s*$", re.M | re.I)


def split_pages(text: str) -> list[dict[str, Any]]:
    """Toolkit ``inspect`` text (``--- page N ---`` markers) → ``[{page, text}]``; no markers → one page null."""
    marks = list(_PAGE_RE.finditer(text))
    if not marks:
        return [{"page": None, "text": text.strip()}] if text.strip() else []
    pages = []
    for i, m in enumerate(marks):
        body = text[m.end(): marks[i + 1].start() if i + 1 < len(marks) else len(text)].strip()
        if body:
            pages.append({"page": int(m.group(1)), "text": body})
    return pages


def _extract(path: Path) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    blocked = files._read_block(path)   # the same read denylist as file_inspect: a study source is no way around it
    if blocked:
        raise Invalid(f"could not read {path.name}: {blocked}")
    out_dir = Path(tempfile.mkdtemp(prefix="edu-", dir=files._tmp_root()))
    try:
        res = files.run_toolkit(["inspect", str(path), "--out-dir", str(out_dir), "--max-chars", str(MAX_SOURCE_CHARS),
                                 "--max-images", "0"], timeout=600)
    finally:
        import shutil

        shutil.rmtree(out_dir, ignore_errors=True)
    if res.get("ok") is False:
        raise Invalid(f"could not read {path.name}: {(res.get('error') or {}).get('message', 'failed')}")
    return split_pages(str(res.get("text") or "")), res


def _fetch_url(url: str) -> Path:
    try:
        res = net_safe.fetch_url_safe(
            url,
            headers={"User-Agent": "Mozilla/5.0 (Vixi AI study set; +https://github.com/AradHajari/vixi)"},
            timeout=30,
            max_bytes=50 * 1024 * 1024,
        )
    except net_safe.UnsafeUrlError as exc:
        raise Invalid(str(exc)) from exc
    if res.status >= 400:
        raise Invalid(f"could not fetch {url!r}: HTTP {res.status}")
    ext = {"application/pdf": ".pdf", "text/html": ".html", "text/plain": ".txt"}.get(res.content_type, ".html")
    d = Path(tempfile.mkdtemp(prefix="edu-url-", dir=files._tmp_root()))
    p = d / ("page" + ext)
    p.write_bytes(res.body)
    return p


# control (POST /internal/edu/sets/:id/sources): pages ≤ 2000, page ≥ 1 or null, text ≤ 200k chars, body ≤ 8 MiB
SRC_MAX_PAGES = 2000
SRC_MAX_PAGE_CHARS = 200_000
SRC_MAX_BODY = 7 * 1024 * 1024


def fit_pages(pages: list[dict[str, Any]], title: str, notes: list[str]) -> list[dict[str, Any]]:
    out, size = [], 0
    for p in pages:
        page = p.get("page") if isinstance(p.get("page"), int) and p["page"] >= 1 else None
        text = p["text"]
        for i in range(0, len(text), SRC_MAX_PAGE_CHARS):
            piece = text[i:i + SRC_MAX_PAGE_CHARS]
            size += len(piece.encode("utf-8")) + 32
            if len(out) >= SRC_MAX_PAGES or size > SRC_MAX_BODY:
                notes.append(f"{title}: only the first {len(out)} pages were indexed (size limit)")
                return out
            out.append({"page": page, "text": piece})
    return out


def _upload_sources(cl: Any, set_id: str, sources: list[dict[str, Any]], notes: list[str]) -> list[dict[str, Any]]:
    out = []
    for src in sources:
        body = {"kind": src["kind"], "title": src["title"][:300], "ref": str(src["ref"])[:2000],
                "pages": fit_pages(src["pages"], src["title"], notes)}
        res = cl.add_source(set_id, body)
        # chunks / embedded stay internal: they invited "3 indexed sources" for one 3-page PDF (QA UX-EDU-7)
        out.append({"title": src["title"], "kind": src["kind"], "pages": len(body["pages"]), "sourceId": res.get("sourceId")})
    return out


def _sources_summary(uploaded: list[dict[str, Any]]) -> str:
    """"1 source added: notes.pdf (3 pages)." The plain wording the reply describes the material from."""
    if not uploaded:
        return "No sources added yet."
    def one(u: dict[str, Any]) -> str:
        n = int(u.get("pages") or 0)
        return f"{u['title']} ({n} page{'s' if n != 1 else ''})" if n and u.get("kind") != "topic" else str(u["title"])
    n = len(uploaded)
    return f"{n} source{'s' if n != 1 else ''} added: {', '.join(one(u) for u in uploaded)}."


@_guarded
def handle_study_set(params: dict[str, Any], **kwargs: Any) -> str:
    title = _str(params.get("title"), "title", 200, required=True)
    sources: list[dict[str, Any]] = []
    notes: list[str] = []
    for f in params.get("file_ids") or []:
        try:
            p = files.resolve_path(f)
        except ValueError as e:
            raise Invalid(str(e)) from None
        if not p.exists():
            raise Invalid(f"no such file: {f}")
        pages, res = _extract(p)
        if not pages:
            notes.append(f"{p.name}: no text found (a blank or image-only file OCR could not read)")
        ref = f if isinstance(f, str) and f.startswith("hermes-file:") else str(p)
        kind = "capture" if res.get("kind") == "image" else "file"
        sources.append({"kind": kind, "title": p.name, "ref": ref, "pages": pages})
        notes += [f"{p.name}: {n}" for n in res.get("notes") or []][:3]
    for u in params.get("urls") or []:
        if not isinstance(u, str):
            continue
        if re.search(r"(youtube\.com/watch|youtu\.be/)", u):
            notes.append(f"{u}: YouTube is not fetched here; get the transcript with your browser/web tools and pass it in texts")
            continue
        try:
            p = _fetch_url(u)
        except Invalid:
            raise
        except Exception as e:  # noqa: BLE001 - network errors are reported, other sources still go in
            notes.append(f"{u}: could not fetch ({type(e).__name__})")
            continue
        try:
            pages, _ = _extract(p)
        finally:
            import shutil

            shutil.rmtree(p.parent, ignore_errors=True)
        sources.append({"kind": "url", "title": u[:200], "ref": u, "pages": pages})
    for i, t in enumerate(params.get("texts") or []):
        if not isinstance(t, dict):
            raise Invalid(f"texts[{i}] must be {{title, text}}")
        body = _str(t.get("text"), f"texts[{i}].text", MAX_SOURCE_CHARS, required=True)
        ref = t.get("ref") if isinstance(t.get("ref"), str) else ""
        kind = "youtube" if re.search(r"youtu", ref or "") else "url" if ref else "topic"
        sources.append({"kind": kind, "title": _str(t.get("title"), f"texts[{i}].title", 200, required=True),
                        "ref": ref or "text", "pages": split_pages(body)})
    topic = _str(params.get("topic"), "topic", 300)
    if topic and not sources:
        sources.append({"kind": "topic", "title": topic, "ref": topic, "pages": []})
    set_id = _id(params.get("set_id"))
    if set_id and not UUID_RE.match(set_id):
        raise Invalid("set_id must be a study set id (uuid); omit it to make a new set")
    cl = _cl()
    session = _session_key(kwargs)
    if set_id:
        if not sources:
            raise Invalid("nothing to add: pass file_ids, urls, texts or topic")
        uploaded = _upload_sources(cl, set_id, sources, notes)
        sid, md = set_id, link("set", set_id, title)
    else:
        body: dict[str, Any] = {"title": title}
        for k, lim in (("subject", 80), ("description", 1000)):
            v = _str(params.get(k), k, lim)
            if v:
                body[k] = v
        if params.get("level") is not None:
            if params["level"] not in LEVELS:
                raise Invalid(f"level must be one of {', '.join(LEVELS)}")
            body["level"] = params["level"]
        if _id(params.get("class_id")):
            body["classId"] = _id(params.get("class_id"))
        res = cl.save("sets", body)
        sid = str(res["id"])
        md = _card_md(res, "set", title)
        uploaded = _upload_sources(cl, sid, sources, notes) if sources else []
    _remember_set(session, sid, None if set_id else title)
    return _ok(id=sid, markdown=md, summary=_sources_summary(uploaded), sources=uploaded, notes=notes,
               next=CARD + (" Then in one sentence say what was added (describe the material only from `summary`). "
                            "The card has Turn into buttons for notes, flashcards, a quiz and a plan: don't end with a "
                            "question listing them. Notes, flashcards, quizzes and plans made later in this chat join "
                            "this set by default."))


# ---------------------------------------------------------------------- study_search
SEARCH_SCHEMA = {
    "name": "study_search",
    "description": (
        "Search the user's study material (the files, links and text in a study set, or a class's materials) and get "
        "grounded passages with source and page for citations. Use it when the user points at their material (a file, "
        "link, \"my notes\", a set they name) to answer from it or to write notes/cards/quizzes from it (search for each "
        "topic you cover). Not for a plain topic: write that from what you know and call make_* first."),
    "parameters": {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "What to look for (a question or key terms)."},
            "set_id": {"type": "string"}, "class_id": {"type": "string"},
            "k": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Passages to return (default 8)."},
        },
        "required": ["query"],
    },
}


@_guarded
def handle_search(params: dict[str, Any], **kwargs: Any) -> str:
    q = params.get("query").strip() if isinstance(params.get("query"), str) else ""
    if not q:
        raise Invalid("query is required")
    class_id = _id(params.get("class_id"))
    set_id = None if class_id and not params.get("set_id") else _chat_set(params, kwargs).id
    if not set_id and not class_id:
        raise Invalid("pass set_id or class_id (class_list / study_set_create give you ids)")
    k = params.get("k") if isinstance(params.get("k"), int) else 8
    rows = _cl().search(q, set_id=set_id, class_id=class_id, k=max(1, min(50, k)))
    out = []
    for i, r in enumerate(rows or [], 1):
        if not isinstance(r, dict):
            continue
        out.append({"ref": f"S{i}", "sourceId": r.get("sourceId"), "source": r.get("sourceTitle") or r.get("title"),
                    "page": r.get("page"), "score": r.get("score"), "text": str(r.get("text") or "")[:4000]})
    return _ok(results=out, cite=(
        "Cite what you use as (Source title, p. N) in prose, and pass {sourceId, page, quote} in make_* source/citations. "
        "If nothing relevant came back, say the material doesn't cover it instead of guessing."),
        **({} if out else {"next": "Nothing is stored for this: do not search again. If the user only named a topic, write "
                                  "it from what you know (say it is not from their material) and call make_* now."}))


# ---------------------------------------------------------------------- make_notes
NOTES_SCHEMA = {
    "name": "make_notes",
    "description": (
        "First call for study notes, revision notes or a summary as notes: no skill_find or search before it. "
        "Save study notes you wrote (from a study set via study_search, from the user's text, or a topic) as a Vixi AI "
        "notes object the user can open, edit and export. depth: summary (1 page), standard, comprehensive. Write "
        "headings, bullet points, worked examples and LaTeX math; cite sources. Returns `markdown` (tavix-notes link)."),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "maxLength": 200},
            "body_md": {"type": "string", "description": "The notes. " + _MD},
            "depth": {"type": "string", "enum": ["summary", "standard", "comprehensive"]},
            "level": {"type": "string", "enum": list(LEVELS)},
            "set_id": {"type": "string", "description": (
                "Defaults to this chat's study set (a new set is made when the chat has none); \"none\" makes a new set.")},
            "citations": {"type": "array", "items": SOURCE_SCHEMA, "maxItems": 100},
        },
        "required": ["title", "body_md", "depth"],
    },
}


def _ensure_set(set_id: str | None, title: str, extra: dict[str, Any] | None = None) -> str:
    if set_id:
        return set_id
    res = _cl().save("sets", {"title": title[:200], **(extra or {})})
    return str(res["id"])


# ---------------------------------------------------------------------- this chat's study set (fix spec edu-agent-cards F1)
# Everything made in one chat joins that chat's study set unless the model passes set_id "none". The set is remembered
# per session in-process (written by study_set_create and by any edu tool given an explicit set_id); after a gateway
# restart the last tavix-set link in the session's messages is used.
NO_SET = "none"
SET_ID_DESCRIPTION = 'Defaults to this chat\'s study set; pass "none" to keep it out of any set.'
_SESSION_SET: "OrderedDict[str, tuple[str, str | None]]" = OrderedDict()
_SESSION_SET_MAX = 512
_SET_LINK_RE = re.compile(r"\[([^\]\n]*)\]\(tavix-set:([0-9a-fA-F-]{36})\)")


@dataclass
class ChatSet:
    id: str | None
    title: str | None = None
    remembered: bool = False  # the default came from memory, not from the model
    session: str | None = None


def _session_key(kwargs: dict[str, Any]) -> str | None:
    sid = kwargs.get("session_id") or kwargs.get("task_id")
    return str(sid) if sid else None


def _remember_set(session: str | None, set_id: str, title: str | None = None) -> None:
    if not session:
        return
    prev = _SESSION_SET.pop(session, None)
    if title is None and prev and prev[0] == set_id:
        title = prev[1]
    _SESSION_SET[session] = (set_id, title)
    while len(_SESSION_SET) > _SESSION_SET_MAX:
        _SESSION_SET.popitem(last=False)


def _forget_set(session: str | None) -> None:
    if session:
        _SESSION_SET.pop(session, None)


def _chat_set(params: dict[str, Any], kwargs: dict[str, Any]) -> ChatSet:
    """The study set new objects join: an explicit set_id ("none" = no set), else this chat's remembered set, else
    the last tavix-set link in this session's messages (tool results included)."""
    session = _session_key(kwargs)
    raw = params.get("set_id")
    if isinstance(raw, str) and raw.strip():
        v = raw.strip()
        if v.lower() == NO_SET:
            return ChatSet(None, session=session)
        if not UUID_RE.match(v):
            raise Invalid('set_id must be a study set id (from study_set_create or the context) or "none"')
        _remember_set(session, v)
        return ChatSet(v, _SESSION_SET.get(session, (v, None))[1] if session else None, session=session)
    if not session:
        return ChatSet(None)
    hit = _SESSION_SET.get(session)
    if hit:
        _SESSION_SET.move_to_end(session)
        return ChatSet(hit[0], hit[1], remembered=True, session=session)
    for m in reversed(_session_messages(session, roles=("user", "assistant", "tool"))):
        found = _SET_LINK_RE.findall(m["content"])
        if found:
            title, sid = found[-1]
            _remember_set(session, sid, title.strip() or None)
            return ChatSet(sid, title.strip() or None, remembered=True, session=session)
    return ChatSet(None, session=session)


def _save_in_set(kind: str, body: dict[str, Any], cs: ChatSet) -> tuple[dict[str, Any], str | None]:
    """Saves with ``setId`` = the chat set. A remembered set that was deleted (control: not_found) is forgotten and
    the save is retried once without it. → (control result, set id used)."""
    if cs.id:
        body = {**body, "setId": cs.id}
    try:
        return _cl().save(kind, body), cs.id
    except EduError as e:
        if not (cs.remembered and cs.id and e.code == "not_found"):
            raise
    _forget_set(cs.session)
    cs.id, cs.title, cs.remembered = None, None, False
    body = {k: v for k, v in body.items() if k != "setId"}
    if kind == "notes":  # notes always live in a set
        body["setId"] = _ensure_set(None, str(body.get("title") or "Notes"))
        _remember_set(cs.session, body["setId"], body.get("title"))
        cs.id = body["setId"]
    return _cl().save(kind, body), cs.id


def _set_fields(set_id: str | None, cs: ChatSet) -> dict[str, Any]:
    """`setId` + `set` (title when known) for a result, so the reply can say "added to your Photosynthesis set"."""
    return {"setId": set_id, "set": cs.title if set_id and set_id == cs.id else None}


@_guarded
def handle_notes(params: dict[str, Any], **kwargs: Any) -> str:
    title = _str(params.get("title"), "title", 200, required=True)
    body = _str(params.get("body_md"), "body_md", 200_000, required=True)
    depth = params.get("depth") or "standard"
    if depth not in ("summary", "standard", "comprehensive"):
        raise Invalid("depth must be summary, standard or comprehensive")
    if params.get("level") is not None and params["level"] not in LEVELS:
        raise Invalid(f"level must be one of {', '.join(LEVELS)}")
    cites = [_source(c, f"citations[{i}]") for i, c in enumerate(params.get("citations") or [])]
    body, warns = _chem_upright(body, "body_md")
    warns = _math_balanced(body, "body_md") + warns
    cs = _chat_set(params, kwargs)
    if not cs.id:  # notes always live in a set: a chat without one gets a new set, remembered for what follows
        cs = ChatSet(_ensure_set(None, title), title, session=cs.session)
        _remember_set(cs.session, cs.id, title)
    res, sid = _save_in_set("notes", {"title": title, "depth": depth, "level": params.get("level"),
                                      "bodyMd": body, "citations": cites}, cs)
    return _ok(id=res["id"], **_set_fields(sid, cs), markdown=_card_md(res, "notes", title), warnings=warns,
               next=CARD + " Summarise the notes in one sentence; don't paste them again.")


# ---------------------------------------------------------------------- from_mistakes (make_flashcards / make_quiz)
def _mistakes_step(set_id: str | None, class_id: str | None, write_next: str) -> str:
    """Step one of from_mistakes: the user's recent wrong quiz answers and lapsed / "again" cards (control
    ``GET /internal/edu/mistakes``), trimmed for the model."""
    try:
        res = _cl().mistakes(set_id=set_id, class_id=class_id, limit=40)
    except EduError as e:
        if e.code != "not_found":
            raise
        return _ok(mistakes=[], cards=[], next=("Recent mistakes are not available here: ask the user which questions "
                                                "they missed (or quiz them first), then build from those."))
    mistakes = [{k: m.get(k) for k in ("questionId", "quizTitle", "kind", "prompt_md", "response", "expected", "topic",
                                       "explanation_md") if m.get(k) is not None}
                for m in res.get("mistakes") or [] if isinstance(m, dict)]
    cards = [{k: c.get(k) for k in ("deckTitle", "front_md", "back_md", "lapses", "lastRating") if c.get(k) is not None}
             for c in res.get("cards") or [] if isinstance(c, dict)]
    if not mistakes and not cards:
        return _ok(mistakes=[], cards=[], next="No recorded mistakes yet: suggest a quiz first.")
    topics = sorted({m["topic"] for m in mistakes if m.get("topic")})
    return _ok(mistakes=mistakes, cards=cards, topics=topics, next=write_next)


# ---------------------------------------------------------------------- make_flashcards
FLASHCARDS_SCHEMA = {
    "name": "make_flashcards",
    "description": (
        "First call for flashcards or a deck: no skill_find or search before it. "
        "Save a flashcard deck you wrote (spaced repetition, FSRS). Good cards: one fact each, short fronts, atomic "
        "backs, cloze for definitions/formulas, LaTeX for math, a source for material-based cards. To drill the "
        "user's weak spots, call once with from_mistakes=true and no cards: you get their recent wrong answers, then "
        "call again with cards that target them. Returns `markdown` (tavix-deck link)."),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "maxLength": 200},
            "cards": {"type": "array", "items": CARD_SCHEMA, "maxItems": 300},
            "set_id": {"type": "string", "description": SET_ID_DESCRIPTION}, "class_id": {"type": "string"},
            "description": {"type": "string", "maxLength": 1000},
            "from_mistakes": {"type": "boolean", "description": "With no cards: return recent mistakes to build cards from."},
        },
        "required": ["title"],
    },
}


@_guarded
def handle_flashcards(params: dict[str, Any], **kwargs: Any) -> str:
    title = _str(params.get("title"), "title", 200, required=True)
    raw = params.get("cards")
    class_id = _id(params.get("class_id"))
    cs = _chat_set(params, kwargs) if not class_id or params.get("set_id") else ChatSet(None)
    if params.get("from_mistakes") and not raw:
        return _mistakes_step(cs.id, class_id, (
            "Write cards that fix these misconceptions (one concept per card; for `cards`, a clearer or split version "
            "of the card they keep missing), then call make_flashcards again with cards."))
    if not isinstance(raw, list) or not raw:
        raise Invalid("cards is required (1-300 cards)")
    cards, seen, dupes, aliased = [], set(), 0, []
    for i, c in enumerate(raw):
        card = validate_card(c, i, aliased)
        key = re.sub(r"\s+", " ", card["front_md"].strip().lower())
        if key in seen:
            dupes += 1
            continue
        seen.add(key)
        cards.append(card)
    warns = aliased + [w for i, c in enumerate(cards) for w in _math_balanced(c["front_md"] + "\n" + c["back_md"], f"cards[{i}]")]
    for i, c in enumerate(cards):
        for k in ("front_md", "back_md"):
            c[k], cw = _chem_upright(c[k], f"cards[{i}].{k}")
            warns += cw
    if dupes:
        warns.append(f"dropped {dupes} duplicate card(s)")
    body: dict[str, Any] = {"title": title, "cards": cards}
    if class_id:
        body["classId"] = class_id
    d = _str(params.get("description"), "description", 1000)
    if d:
        body["description"] = d
    res, sid = _save_in_set("decks", body, cs)
    return _ok(id=res["id"], **_set_fields(sid, cs), markdown=_card_md(res, "deck", title), cards=len(cards),
               warnings=warns, next=CARD + " It has 'Study now'; don't list the cards again.")


# ---------------------------------------------------------------------- make_quiz
QUIZ_SCHEMA = {
    "name": "make_quiz",
    "description": (
        "First call for \"quiz me\", \"test me on X\", a practice test: no skill_find or search before it. "
        "Save a quiz (mode practice) or a timed practice test (mode test) you wrote. Mix kinds (mcq, multi, truefalse, "
        "fill, numeric, math, short, order), vary difficulty, give every question an explanation and a topic, cite "
        "the source for material-based questions. Every numeric/math key is recomputed with SymPy from check_expr; "
        "a wrong key comes back as an error listing the questions to fix, and nothing is saved until all keys check "
        "out. To drill the user's weak spots, call once with from_mistakes=true and no questions: you get their recent "
        "wrong answers, then call again with new questions on those skills. Returns `markdown` (tavix-quiz or "
        "tavix-test link) that plays inline in the chat."),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "maxLength": 200},
            "questions": {"type": "array", "items": QUESTION_SCHEMA, "minItems": 1, "maxItems": 100},
            "mode": {"type": "string", "enum": ["practice", "test"], "description": "test = timed, answers revealed at the end."},
            "timed_minutes": {"type": "integer", "minimum": 1, "maximum": 600},
            "exam_format": {"type": "string", "maxLength": 40, "description": "AP, SAT, MCAT, NCLEX, IB, A-level, GCSE…"},
            "difficulty": {"type": "integer", "enum": [1, 2, 3], "description": "Overall difficulty (questions may override)."},
            "shuffle": {"type": "boolean", "description": "Shuffle question order per attempt (default true for tests)."},
            "set_id": {"type": "string", "description": SET_ID_DESCRIPTION}, "class_id": {"type": "string"},
            "topic": {"type": "string", "maxLength": 200, "description": "When not from a set: what the quiz covers."},
            "from_mistakes": {"type": "boolean", "description": "With no questions: return the user's recent mistakes to build a review quiz from."},
        },
        "required": ["title"],
    },
}


def check_questions(raw: Any) -> tuple[list[dict[str, Any]], list[str], dict[str, int]]:
    """Validate + SymPy-verify. Raises Invalid (fixable) or returns (questions, warnings, verification counts)."""
    if not isinstance(raw, list) or not raw:
        raise Invalid("questions is required (1-100 questions)")
    if len(raw) > 100:
        raise Invalid("at most 100 questions")
    qs, warns, checks, ids = [], [], [], set()
    for i, q in enumerate(raw):
        out, chk, w = validate_question(q, i)
        if out["id"] in ids:
            out["id"] = f"q{i + 1}-{uuid.uuid4().hex[:4]}"
        ids.add(out["id"])
        qs.append(out)
        warns += w
        if out["kind"] in ("numeric", "math"):
            checks.append({"id": out["id"], "kind": out["kind"], "answer": out["answer"], "check_expr": chk,
                           "tolerance": out.get("tolerance")})
    counts = {"verified": 0, "checked": 0, "unverified": 0}
    if checks:
        res = toolkit("verify", {"items": checks}, timeout=180)
        if res.get("ok") is False:
            counts["unverified"] = len(checks)
            warns.append(f"math keys could not be verified right now ({(res.get('error') or {}).get('message', 'toolkit error')})")
        else:
            problems = [r for r in res.get("results") or [] if r.get("status") in ("mismatch", "invalid")]
            if problems:
                raise Invalid("answer key problems (fix these and call again; nothing was saved): " + "; ".join(
                    f"{p['id']}: {p.get('message') or p['status']}" for p in problems))
            for r in res.get("results") or []:
                counts["verified" if r.get("status") == "verified" else "checked"] += 1
    return qs, warns, counts


@_guarded
def handle_quiz(params: dict[str, Any], **kwargs: Any) -> str:
    title = _str(params.get("title"), "title", 200, required=True)
    mode = params.get("mode") or "practice"
    if mode not in ("practice", "test"):
        raise Invalid("mode must be practice or test")
    class_id = _id(params.get("class_id"))
    cs = _chat_set(params, kwargs) if not class_id or params.get("set_id") else ChatSet(None)
    if params.get("from_mistakes") and not params.get("questions"):
        return _mistakes_step(cs.id, class_id, (
            "Write NEW questions on the same skills (don't repeat the missed ones word for word; vary numbers and "
            "wording, target the misconception behind each wrong response, explain in explanation_md), then call "
            "make_quiz again with questions."))
    qs, warns, counts = check_questions(params.get("questions"))
    if params.get("difficulty") in (1, 2, 3):
        for q in qs:
            q.setdefault("difficulty", params["difficulty"])
    body: dict[str, Any] = {"title": title, "mode": mode, "questions": qs,
                            "shuffle": bool(params.get("shuffle", mode == "test"))}
    tm = params.get("timed_minutes")
    if tm is not None:
        if not isinstance(tm, int) or not 1 <= tm <= 600:
            raise Invalid("timed_minutes must be 1..600")
        body["timeLimitSec"] = tm * 60
    for src, dst, lim in (("exam_format", "examFormat", 40), ("topic", "topic", 200)):
        v = _str(params.get(src), src, lim)
        if v:
            body[dst] = v
    if class_id:
        body["classId"] = class_id
    res, sid = _save_in_set("quizzes", body, cs)
    kind = "test" if mode == "test" else "quiz"
    return _ok(id=res["id"], **_set_fields(sid, cs), markdown=_card_md(res, kind, title), questions=len(qs),
               points=sum(q["points"] for q in qs), verification=counts, warnings=warns,
               next=CARD + " It plays and grades inline; don't type the questions or reveal the answers in your text.")


# ---------------------------------------------------------------------- study_plan
PLAN_SCHEMA = {
    "name": "study_plan",
    "description": (
        "First call for a study or revision plan: no skill_find or search before it, and never hold the first reply for "
        "the date, topics or minutes (take them from the ask, assume the rest and say so). "
        "Save a day-by-day study plan you designed up to an exam: spaced sessions mixing notes, cards, quizzes, a "
        "practice test near the end, and lighter review the day before. Each item has a time (`at`) and minutes "
        "within minutes_per_day. calendar=true also returns the events to add with the user's connected Google or "
        "Microsoft calendar (connected_api), after they confirm. Returns `markdown` (tavix-plan link)."),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "maxLength": 200},
            "items": {"type": "array", "items": PLAN_ITEM_SCHEMA, "minItems": 1, "maxItems": 200},
            "exam_at": {"type": "string", "description": "ISO date-time of the exam."},
            "minutes_per_day": {"type": "integer", "minimum": 5, "maximum": 600},
            "set_id": {"type": "string", "description": SET_ID_DESCRIPTION},
            "calendar": {"type": "boolean"},
        },
        "required": ["title", "items"],
    },
}


@_guarded
def handle_plan(params: dict[str, Any], **kwargs: Any) -> str:
    title = _str(params.get("title"), "title", 200, required=True)
    raw = params.get("items")
    if not isinstance(raw, list) or not raw:
        raise Invalid("items is required")
    exam = _iso_dt(params["exam_at"], "exam_at") if params.get("exam_at") else None
    mpd = params.get("minutes_per_day")
    items, warns, per_day = [], [], {}
    for i, it in enumerate(raw):
        w = f"items[{i}]"
        if not isinstance(it, dict):
            raise Invalid(f"{w} must be an object")
        out: dict[str, Any] = {"id": _str(it.get("id"), f"{w}.id", 40) or f"p{i + 1}",
                               "title": _str(it.get("title"), f"{w}.title", 200, required=True)}
        if it.get("activity") not in ACTIVITIES:
            raise Invalid(f"{w}.activity must be one of {', '.join(ACTIVITIES)}")
        out["activity"] = it["activity"]
        m = it.get("minutes")
        if not isinstance(m, int) or isinstance(m, bool) or not 5 <= m <= 480:
            raise Invalid(f"{w}.minutes must be a whole number 5..480")
        out["minutes"] = m
        keys = it.get("topicKeys") or it.get("topic_keys") or []
        if not isinstance(keys, list) or not all(isinstance(k, str) for k in keys):
            raise Invalid(f"{w}.topicKeys must be a list of strings")
        out["topicKeys"] = keys
        if it.get("at"):
            out["at"] = _iso(it["at"], f"{w}.at")
            day = out["at"][:10]
            per_day[day] = per_day.get(day, 0) + m
            if exam and _dt(out["at"]) > _dt(exam):
                warns.append(f"{w} is after the exam")
        if it.get("ref"):
            out["ref"] = _str(it["ref"], f"{w}.ref", 200)
        items.append(out)
    if isinstance(mpd, int):
        over = [d for d, t in per_day.items() if t > mpd * 1.25]
        if over:
            warns.append(f"over minutes_per_day ({mpd}) on {', '.join(sorted(over)[:5])}")
    items.sort(key=lambda x: (x.get("at") is None, x.get("at") or ""))
    cs = _chat_set(params, kwargs)
    res, sid = _save_in_set("plans", {"title": title, "items": items, "examAt": exam}, cs)
    out: dict[str, Any] = {"id": res["id"], **_set_fields(sid, cs), "markdown": _card_md(res, "plan", title),
                           "items": len(items), "warnings": warns}
    if params.get("calendar"):
        evs = []
        for it in items:
            if not it.get("at"):
                continue
            start = _dt(it["at"]) if "T" in it["at"] else _dt(it["at"] + "T17:00:00")
            evs.append({"summary": f"Study: {it['title']}", "start": start.isoformat(),
                        "end": (start + timedelta(minutes=it["minutes"])).isoformat(),
                        "description": f"Vixi AI study plan '{title}' · {it['activity']}"})
        out["calendar_events"] = evs
        out["next"] = CARD + (" Ask the user to confirm, then create these events with connected_api (google: POST "
                              "/calendar/v3/calendars/primary/events; microsoft: POST /me/events). Never add them unasked.")
    else:
        out["next"] = CARD + " Offer to add the sessions to their calendar."
    return _ok(**out)


# ---------------------------------------------------------------------- graph
GRAPH_SCHEMA = {
    "name": "graph",
    "description": (
        "Validate an interactive graph (GraphSpec) and get the ```graph block to paste into your reply; the apps "
        "render it with pan/zoom, hover coordinates and sliders. Use it whenever a picture of a function, curve, "
        "region or vector helps (sliders for 'what does a do?'). LaTeX expressions are converted to ascii math. "
        "Errors name the item and the position in the expression to fix. Not for data charts (bars, lines, pies of "
        "values): write a ```chart block (see craft/formatting)."),
    "parameters": {"type": "object", "properties": {"spec": GRAPH_SPEC_SCHEMA}, "required": ["spec"]},
}


_KIND_ALIAS = {"function": "fn", "func": "fn", "curve": "fn", "line": "fn", "explicit": "fn", "equation": "fn", "plot": "fn",
               "parametric": "param", "polar_curve": "polar", "points": "point", "dot": "point", "arrow": "vector",
               "inequality": "ineq", "vertical": "vline"}
_KINDS = ("fn", "param", "polar", "point", "segment", "vector", "ineq", "vline")


def _norm_graph_spec(spec: Any, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """A GraphSpec from what models really send: a JSON string, the spec wrapped in {"spec": ...}, the items at the top
    level of the arguments, and items with ``type`` or a near-miss ``kind`` (function, curve) or none at all."""
    if isinstance(spec, str):
        try:
            spec = json.loads(spec)
        except ValueError as e:
            raise Invalid(f"spec is not valid JSON: {e}") from None
    if spec is None and params and ("items" in params or "expr" in params):
        spec = {k: v for k, v in params.items() if k != "spec"}
    if isinstance(spec, dict) and isinstance(spec.get("spec"), (dict, str)) and "items" not in spec:
        return _norm_graph_spec(spec["spec"])
    if not isinstance(spec, dict):
        raise Invalid("spec must be a GraphSpec object")
    spec = dict(spec)
    spec.setdefault("version", 1)
    if "items" not in spec and isinstance(spec.get("expr"), str):
        spec["items"] = [{k: spec.pop(k) for k in ("expr", "domain", "color", "label", "dashed") if k in spec}]
    items = spec.get("items")
    if isinstance(items, list):
        out = []
        for it in items:
            if isinstance(it, str):
                it = {"expr": it}
            if isinstance(it, dict):
                it = dict(it)
                k = str(it.get("kind") or it.pop("type", None) or "").lower().replace(" ", "_")
                k = _KIND_ALIAS.get(k, k)
                if k not in _KINDS:
                    k = ("fn" if "expr" in it else "polar" if "r" in it else "param" if "t" in it else
                         "segment" if "from" in it and "to" in it else "vline" if set(it) <= {"x", "color", "label"} and "x" in it else k)
                it["kind"] = k
                it.pop("type", None)
            out.append(it)
        spec["items"] = out
    return spec


@_guarded
def handle_graph(params: dict[str, Any], **kwargs: Any) -> str:
    spec = _norm_graph_spec(params.get("spec"), params)
    res = toolkit("graph-check", {"spec": spec}, timeout=60)
    if res.get("ok") is False:
        e = res.get("error") or {}
        if e.get("code") in ("unavailable", "busy"):
            # The check only validates; on a computer without the files service (a Mac node) the app still renders the
            # block itself and shows a friendly error for a bad spec, so pass the spec through instead of failing the turn.
            res = {"spec": spec, "warnings": ["not pre-checked (file service unreachable)"]}
        else:
            return _err("invalid" if e.get("code") == "bad_args" else str(e.get("code") or "failed"), str(e.get("message")))
    if not isinstance(res.get("spec"), dict):  # a files service that validates but sends no normalised spec (Mac nodes)
        res = {**res, "spec": spec}
    block = "```graph\n" + json.dumps(res["spec"], ensure_ascii=False, separators=(",", ":")) + "\n```"
    return _ok(markdown=block, warnings=res.get("warnings") or [],
               next="Paste the markdown block exactly as given (on its own lines) where the graph should appear. The card draws its legend itself (2+ curves) and its Download menu saves PNG or SVG: for export, legend or colour requests, paste this and tell the user so. Do not call plot or share a file.")


# ---------------------------------------------------------------------- plot
PLOT_SCHEMA = {
    "name": "plot",
    "description": (
        "Draw a GraphSpec as a static image file (PNG or SVG) for documents, worksheets or slides, or when the user "
        "asks for an image file. Never for export, save or download of a graph in the chat: its card has a download "
        "menu, so re-emit the `graph` block (interactive) for any change. Returns `markdown` "
        "(the image card) and the file path to embed in document_create."),
    "parameters": {
        "type": "object",
        "properties": {
            "spec": GRAPH_SPEC_SCHEMA,
            "format": {"type": "string", "enum": ["png", "svg"]},
            "width": {"type": "number", "minimum": 2, "maximum": 16, "description": "Inches (default 6.4)."},
            "height": {"type": "number", "minimum": 2, "maximum": 16, "description": "Inches (default 4.8)."},
            "title": {"type": "string", "description": "File name."},
        },
        "required": ["spec"],
    },
}


@_guarded
def handle_plot(params: dict[str, Any], **kwargs: Any) -> str:
    spec = _norm_graph_spec(params.get("spec"), params)
    fmt = params.get("format") or "png"
    if fmt not in ("png", "svg"):
        raise Invalid("format must be png or svg")
    name = params.get("title") or spec.get("title") or "graph"
    out = _out_path(str(name), fmt)
    res = toolkit("plot", {"spec": spec, "format": fmt, "width": params.get("width"), "height": params.get("height")}, out, 120)
    if res.get("ok") is False:
        return edu_client.dumps(res)
    sh = share(str(out), None, kwargs.get("session_id"))
    return _ok(path=str(out), markdown=sh.get("markdown"), warnings=res.get("warnings") or [],
               **({"share_error": sh.get("error")} if not sh.get("ok") else {}))


# ---------------------------------------------------------------------- solve_math
SOLVE_SCHEMA = {
    "name": "solve_math",
    "description": (
        "Exact math with SymPy and short steps: simplify, factor, expand, solve (equations, systems separated by ';'), "
        "diff, integrate (definite with lower/upper), limit, evaluate, check (are two answers equivalent?). Use it to "
        "verify any answer you are about to state or grade, and for check_expr values. Input: ascii math "
        "(x^2 - 5x + 6 = 0), LaTeX (\\int_0^1 x^2 dx), or SymPy syntax (Matrix([[1,2],[3,4]]).det()). Returns "
        "result (ascii), result_latex and steps. In Socratic mode use the steps to plan hints; don't paste them."),
    "parameters": {
        "type": "object",
        "properties": {
            "expr": {"type": "string", "description": "Expression or equation."},
            "task": {"type": "string", "enum": ["simplify", "factor", "expand", "solve", "diff", "integrate", "limit", "evaluate", "check"]},
            "var": {"type": "string", "description": "Variable (default: x, else the first symbol). solve on a system: 'x, y'."},
            "order": {"type": "integer", "minimum": 1, "maximum": 10, "description": "diff: derivative order."},
            "lower": {"type": ["string", "number"], "description": "integrate: lower bound."},
            "upper": {"type": ["string", "number"], "description": "integrate: upper bound."},
            "to": {"type": ["string", "number"], "description": "limit: the point (oo / -oo for infinity)."},
            "dir": {"type": "string", "enum": ["+", "-", "+-"], "description": "limit: one-sided."},
            "other": {"type": ["string", "number"], "description": "check: the expression to compare with."},
            "at": {"type": "object", "description": "evaluate: values to substitute, e.g. {\"x\": \"2\"}."},
            "complex": {"type": "boolean", "description": "solve: include complex roots."},
        },
        "required": ["expr", "task"],
    },
}


@_guarded
def handle_solve(params: dict[str, Any], **kwargs: Any) -> str:
    spec = {k: params[k] for k in ("expr", "task", "var", "order", "lower", "upper", "to", "dir", "other", "at", "complex")
            if params.get(k) is not None}
    if not isinstance(spec.get("expr"), str) or not spec["expr"].strip():
        raise Invalid("expr is required")
    for k in ("lower", "upper", "to"):
        if k in spec and not isinstance(spec[k], str):
            spec[k] = str(spec[k])
    res = toolkit("math", spec, timeout=120)
    return edu_client.dumps(res)


# ---------------------------------------------------------------------- export_pdf
EXPORT_SCHEMA = {
    "name": "export_pdf",
    "description": (
        "Make a printable PDF with typeset math: a quiz or test (answer_key: false, true = key on a separate page, "
        "\"only\" = just the key; name box on by default), a flashcard deck (layout cards = cut-out cards, fronts and "
        "mirrored backs for double-sided printing; list = two columns), notes, a worksheet, a lesson plan, this chat "
        "(kind chat) or any document. Pass id for a saved Vixi AI object, or markdown/questions/cards you wrote. Returns "
        "`markdown` (the PDF card) to put in your reply."),
    "parameters": {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": ["quiz", "test", "deck", "notes", "worksheet", "lesson", "chat", "document"]},
            "id": {"type": "string", "description": "A saved quiz/test/deck/notes/assignment id."},
            "title": {"type": "string", "maxLength": 200},
            "subtitle": {"type": "string", "maxLength": 200, "description": "e.g. class name and period."},
            "markdown": {"type": "string", "description": "Content for notes/worksheet/lesson/document. " + _MD + " ```graph blocks are drawn."},
            "questions": {"type": "array", "items": {"type": "object"},
                          "description": "Quiz/worksheet questions when there is no id (same shape as make_quiz questions)."},
            "cards": {"type": "array", "items": {"type": "object"},
                      "description": "Deck cards when there is no id (same shape as make_flashcards cards)."},
            "messages": {"type": "array", "description": "kind chat: [{role: user|assistant, content}] (default: this conversation).",
                         "items": {"type": "object", "properties": {"role": {"type": "string"}, "content": {"type": "string"}}}},
            "answer_key": {"description": "quiz/test/worksheet: JSON true (key on a separate last page), false, or the string \"only\" (just the key).", "anyOf": [{"type": "boolean"}, {"type": "string", "enum": ["only"]}]},
            "name_box": {"type": "boolean"},
            "layout": {"type": "string", "enum": ["cards", "list"]},
            "instructions_md": {"type": "string"},
        },
        "required": ["kind"],
    },
}


def _load_saved(cl: Any, kind: str, oid: str, spec: dict[str, Any]) -> None:
    if kind in ("quiz", "test", "worksheet"):
        want_key = spec.get("answer_key") in (True, "only")
        q = cl.get("quizzes", oid, key=want_key)
        if want_key and q.get("hasKey") is False:
            raise Invalid("only the quiz's owner or the class teacher can export its answer key; export it without answer_key")
        spec.setdefault("title", q.get("title"))
        spec["questions"] = q.get("questions") or []
        if q.get("timeLimitSec"):
            spec["meta"] = {"time_limit_min": round(q["timeLimitSec"] / 60)}
    elif kind == "deck":
        d = cl.get("decks", oid)
        spec.setdefault("title", d.get("title"))
        spec["cards"] = d.get("cards") or []
    elif kind in ("notes", "document", "lesson"):
        n = cl.get("notes", oid)
        spec.setdefault("title", n.get("title"))
        spec["markdown"] = n.get("bodyMd") or n.get("body_md") or ""
    else:
        raise Invalid(f"id is not used for kind {kind}; pass messages or markdown")


def _session_messages(session_id: Any, roles: tuple[str, ...] = ("user", "assistant")) -> list[dict[str, Any]]:
    """This conversation from Hermes' own session store (best effort; the gateway process has it). ``roles`` adds
    e.g. ``tool`` rows (the chat-set fallback reads tavix-set links from tool results)."""
    if not session_id:
        return []
    try:
        from hermes_state import SessionDB  # upstream, present inside the gateway

        rows = SessionDB().get_messages(str(session_id))
    except Exception:  # noqa: BLE001
        return []
    out = []
    for r in rows or []:
        role = r.get("role") if isinstance(r, dict) else None
        content = r.get("content") if isinstance(r, dict) else None
        if role in roles and isinstance(content, str) and content.strip():
            out.append({"role": role, "content": content})
    return out


@_guarded
def handle_export(params: dict[str, Any], **kwargs: Any) -> str:
    kind = params.get("kind")
    if kind not in EXPORT_SCHEMA["parameters"]["properties"]["kind"]["enum"]:
        raise Invalid("kind must be quiz, test, deck, notes, worksheet, lesson, chat or document")
    spec: dict[str, Any] = {"kind": kind}
    for k in ("title", "subtitle", "instructions_md", "layout"):
        if isinstance(params.get(k), str) and params[k].strip():
            spec[k] = params[k]
    ak = params.get("answer_key")
    if isinstance(ak, str):  # models send "true"/"false" as strings (L6 eval: the key was silently dropped)
        ak = {"true": True, "yes": True, "false": False, "no": False, "only": "only"}.get(ak.strip().lower(), ak)
    if ak in (True, False, "only"):
        spec["answer_key"] = ak
    elif ak is not None:
        raise Invalid('answer_key must be true, false or "only"')
    if isinstance(params.get("name_box"), bool):
        spec["name_box"] = params["name_box"]
    oid = _id(params.get("id"))
    cl = _cl()
    if oid:
        try:
            _load_saved(cl, kind, oid, spec)
        except EduError as e:
            if e.code != "not_found":
                raise
            raise Invalid(f"no {kind} with id {oid} that this user can open (for a worksheet, pass the quiz id or the "
                          "questions); otherwise pass its content (questions / cards / markdown)") from None
    else:
        if isinstance(params.get("markdown"), str):
            spec["markdown"] = params["markdown"]
        if params.get("questions"):
            if kind in ("quiz", "test"):
                spec["questions"] = check_questions(params["questions"])[0]
            else:
                spec["questions"] = [validate_question(q, i)[0] for i, q in enumerate(params["questions"])]
        if params.get("cards"):
            spec["cards"] = [validate_card(c, i) for i, c in enumerate(params["cards"])]
        if kind == "chat":
            msgs = params.get("messages") or _session_messages(kwargs.get("session_id"))
            if not msgs and not spec.get("markdown"):
                raise Invalid("pass messages [{role, content}] (this conversation could not be read)")
            spec["messages"] = msgs
    if "markdown" in spec:
        spec["markdown"] = files._resolve_md_images(spec["markdown"])
    title = spec.get("title") or kind.title()
    suffix = "-key" if spec.get("answer_key") == "only" else ""
    out = _out_path(f"{title}{suffix}", "pdf")
    res = toolkit("pdf", spec, out, timeout=300)
    if res.get("ok") is False:
        e = res.get("error") or {}
        return _err("invalid" if e.get("code") == "bad_args" else str(e.get("code") or "failed"), str(e.get("message")))
    sh = share(str(out), None, kwargs.get("session_id"))
    return _ok(path=str(out), pages=res.get("pages"), markdown=sh.get("markdown"),
               **({"share_error": sh.get("error")} if not sh.get("ok") else {}),
               next=CARD + " It is the PDF's download card.")


# Teacher, grading, LMS, worksheet, and audio handlers live in edu_teacher.py (re-exported here).
from .edu_teacher import (
    CLASS_LIST_SCHEMA,
    handle_class_list,
    INSIGHTS_SCHEMA,
    handle_insights,
    ASSIGNMENT_SCHEMA,
    _parse_questions,
    _parse_rubric,
    handle_assignment,
    GRADE_SCHEMA,
    LOW_CONFIDENCE,
    _drafts_dir,
    _upload_files,
    _apply_given_names,
    _page_span,
    proposal_rows,
    _names_table,
    proposal_table,
    summarize_grading,
    _wait_for_job,
    _is_batch,
    _saved_for_hand_grading,
    _start_and_report,
    _create_batch,
    handle_grade,
    LMS_SCHEMA,
    _provider,
    _lms_id,
    _set_questions,
    handle_lms,
    TEACHER_DOC_SCHEMA,
    _TEACHER_PDF_KIND,
    _TEACHER_TAG,
    handle_teacher_doc,
    _docx,
    AUDIO_SCHEMA,
    handle_audio,
)



# ---------------------------------------------------------------------- prompt section
ROLE_LINES = {
    "student": "This user is a student on Vixi AI for Education.",
    "teacher": "This user is a teacher on Vixi AI for Education.",
    "guardian": "This user is a parent or guardian on Vixi AI for Education.",
    "school": "This user runs a school on Vixi AI for Education.",
}
# Said up front so a Free teacher's "grade these" goes straight to a saved batch (fix spec edu-agent-cards E1).
AI_GRADING_OFF = ("AI grading is not on this user's plan. For student work, still call grade_submissions: it saves a "
                  "batch they can grade by hand, and its card has the upgrade button. Don't grade the work yourself, in "
                  "chat or in thinking, and never name menus or URLs.")


def _is_teacher(ctx: dict[str, Any]) -> bool:
    """Teacher signal: role teacher/school or a class this user teaches (shared by render_section and eager_names)."""
    prof = ctx.get("profile") if isinstance(ctx.get("profile"), dict) else {}
    return prof.get("role") in ("teacher", "school") or any(
        isinstance(c, dict) and c.get("role") == "teacher" for c in ctx.get("classes") or [])


def render_section(ctx: dict[str, Any] | None) -> str:
    """Only what the platform decides for THIS account: the school safety rules (deterministic, enforced), the user's
    education role, whether school classes and AI grading are on, the user's study sets and classes. "" for an account
    with none of these. How to teach, grade and make study material is in the education/* leaves of the capability tree."""
    if not ctx:
        return ""
    _remember_safety(ctx)
    lines: list[str] = []
    safety = edu_safety.safety_lines(edu_safety.safety_of(ctx))
    if safety:
        lines.append("School safety for this account (set by the school; leaf education/school-safety):")
        lines += ["- " + ln for ln in safety]
    role = (ctx.get("profile") or {}).get("role") if isinstance(ctx.get("profile"), dict) else None
    if role in ROLE_LINES:
        lines.append(ROLE_LINES[role])
    feats = ctx.get("features")
    if isinstance(feats, dict) and feats.get("aiGrading") is False and _is_teacher(ctx):
        lines.append(AI_GRADING_OFF)  # teachers only: every Free account has aiGrading false
    if not (isinstance(feats, dict) and feats.get("classes") is False):
        lines.append("School classes are on for this account: class_list, class_insights, assignment_create (always a draft); "
                     "leaf education/teacher/teacher-docs.")
    sets = [s for s in ctx.get("sets") or [] if isinstance(s, dict)][:8]
    if sets:
        lines.append("Study sets: " + "; ".join(f"{s.get('title')} ({s.get('id')})" for s in sets))
    classes = [c for c in ctx.get("classes") or [] if isinstance(c, dict)][:8]
    if classes:
        lines.append("Classes: " + "; ".join(f"{c.get('name')} ({c.get('role')}, {c.get('id')})" for c in classes))
    text = "\n".join(lines)
    return text[:3900]


def section(fetch: Callable[[], dict[str, Any] | None] | None = None) -> Callable[[Any], str]:
    def content(session_info: Any = None) -> str:
        del session_info
        try:
            ctx = (fetch or (lambda: _cl().context()))()
        except Exception:  # noqa: BLE001 - fail soft: static rules still render
            ctx = None
        return render_section(ctx if isinstance(ctx, dict) else None)
    return content


# ---------------------------------------------------------------------- school safety (browsing gate)
SAFETY_TTL = 60.0
_safety: tuple[float, dict[str, Any] | None] = (0.0, None)  # (monotonic, last known safety)
_features: tuple[float, dict[str, Any] | None] = (0.0, None)  # (monotonic, last known context `features`)
# Class tools: only when control has classes on (EDU_CLASSES_ENABLED; schools are sales-provisioned, contract §2.9).
CLASS_TOOLS = frozenset({"class_list", "class_insights", "assignment_create"})


def _remember_safety(ctx: dict[str, Any] | None) -> None:
    global _safety, _features
    if isinstance(ctx, dict):
        now = time.monotonic()
        _safety = (now, edu_safety.safety_of(ctx))
        f = ctx.get("features")
        _features = (now, f if isinstance(f, dict) else {})


def classes_enabled() -> bool:
    """Context ``features.classes`` (cached 60 s). Absent (older control) or never known → True; explicit false → off."""
    return _feature("classes")


def ai_grading_enabled() -> bool:
    """Context ``features.aiGrading``: the teacher's plan can start AI grading (Plus/Pro). Same caching as classes."""
    return _feature("aiGrading")




def _feature(name: str) -> bool:
    global _features
    at, f = _features
    if not at or time.monotonic() - at >= SAFETY_TTL:
        try:
            ctx = _cl().context()
            if isinstance(ctx, dict):
                _remember_safety(ctx)
        except Exception:  # noqa: BLE001 - keep the last known value; retry after the TTL, not on every tool list
            _features = (time.monotonic(), _features[1])
        at, f = _features
    return not (isinstance(f, dict) and f.get(name) is False)


def _require_classes() -> None:
    if not classes_enabled():
        raise EduError("classes_off", "Classes are part of Vixi AI for schools (set up by the Vixi AI team: contact sales). "
                                      "Grade work as a personal batch with grade_submissions instead.", 404)


def current_safety() -> dict[str, Any] | None:
    """This account's safety settings (cached 60 s). A failed read keeps the last known value; never known → None."""
    at, sf = _safety
    if at and time.monotonic() - at < SAFETY_TTL:
        return sf
    try:
        ctx = _cl().context()
    except Exception:  # noqa: BLE001 - keep the last known value (fail open only if never known)
        return sf
    _remember_safety(ctx if isinstance(ctx, dict) else {})
    return _safety[1]


def pre_tool_call(tool_name: str = "", args: Any = None, **_: Any) -> dict[str, Any] | None:
    """Blocks browser / web tools for a student account whose school turned browsing off (``safety.browsing``)."""
    try:
        if not edu_safety.blocks_browsing(str(tool_name or ""), args):
            return None
        sf = current_safety()
        if sf is None or sf.get("browsing") is not False:
            return None
        return {"action": "block", "message": f"{edu_safety.BROWSING_OFF} Don't try other ways to reach the web; "
                                             "answer from what you know or the student's study sets."}
    except Exception:  # noqa: BLE001 - never break the gateway
        sf = _safety[1]
        if sf and sf.get("under13"):
            return {"action": "block", "message": edu_safety.BROWSING_OFF}
        return None


# ---------------------------------------------------------------------- Socratic guard (transform_llm_output)
def guard_hook(response_text: Any = None, session_id: Any = None, turn_id: Any = None, **kwargs: Any) -> str | None:
    """Final-answer guard for sessions under a no-final-answers policy. The agent decides (it knows the session's
    edu context) and returns a hint-only rewrite when the reply gives the answer away; None leaves the reply as is."""
    if not isinstance(response_text, str) or not response_text.strip() or not session_id:
        return None
    try:
        status, res = client.call("POST", "/edu/guard", {"sessionId": str(session_id), "text": response_text,
                                                         "turnId": str(turn_id or "")}, timeout=45)
    except client.AgentUnavailable:
        return edu_safety.SAFE_FALLBACK if (_safety[1] or {}).get("under13") else None  # under 13 fails closed
    if status == 200 and isinstance(res, dict) and res.get("action") == "replace" and isinstance(res.get("text"), str):
        return res["text"]
    if status != 200 and (_safety[1] or {}).get("under13"):
        return edu_safety.SAFE_FALLBACK
    return None


# ---------------------------------------------------------------------- registration
TOOLS = (
    ("study_set_create", STUDY_SET_SCHEMA, handle_study_set),
    ("study_search", SEARCH_SCHEMA, handle_search),
    ("make_notes", NOTES_SCHEMA, handle_notes),
    ("make_flashcards", FLASHCARDS_SCHEMA, handle_flashcards),
    ("make_quiz", QUIZ_SCHEMA, handle_quiz),
    ("study_plan", PLAN_SCHEMA, handle_plan),
    ("graph", GRAPH_SCHEMA, handle_graph),
    ("plot", PLOT_SCHEMA, handle_plot),
    ("solve_math", SOLVE_SCHEMA, handle_solve),
    ("export_pdf", EXPORT_SCHEMA, handle_export),
    ("class_list", CLASS_LIST_SCHEMA, handle_class_list),
    ("class_insights", INSIGHTS_SCHEMA, handle_insights),
    ("assignment_create", ASSIGNMENT_SCHEMA, handle_assignment),
    ("grade_submissions", GRADE_SCHEMA, handle_grade),
    ("lms_grade", LMS_SCHEMA, handle_lms),
    ("teacher_doc", TEACHER_DOC_SCHEMA, handle_teacher_doc),
    ("audio_recap", AUDIO_SCHEMA, handle_audio),
)


# The edu tools an account uses every day go in every request instead of behind tool_search (fix spec edu-agent-cards
# C2): a direct call to a deferred tool failed ("does not exist") and cost a search/describe round trip per turn.
# make_quiz, make_flashcards, make_notes, study_plan and grade_submissions were eager for every account; since perf/cost
# 2026-11-15 they are named for everyone (eager.NAMED_TOOLS, ~15 KB less per request) and eager again once the account
# is a student / teacher, so the people who use them daily keep the schema in view.
STUDENT_EAGER = ("study_set_create", "study_search", "make_quiz", "make_flashcards", "make_notes", "study_plan")
TEACHER_EAGER = ("teacher_doc", "export_pdf", "grade_submissions")


def eager_names(ctx: dict[str, Any] | None) -> tuple[str, ...]:
    """The edu tools this account uses every day: in every request instead of behind tool_search (fix spec
    edu-agent-cards C2). Student-ish: role student/guardian, any study set, or a student class. Teacher: role
    teacher/school or a teacher class. Both → the union (teacher tools first). No edu signal → ()."""
    if not isinstance(ctx, dict):
        return ()
    prof = ctx.get("profile") if isinstance(ctx.get("profile"), dict) else {}
    class_roles = {c.get("role") for c in ctx.get("classes") or [] if isinstance(c, dict)}
    teacher = _is_teacher(ctx)
    student = prof.get("role") in ("student", "guardian") or bool(ctx.get("sets")) or "student" in class_roles
    names = (TEACHER_EAGER if teacher else ()) + (STUDENT_EAGER if student else ())
    return tuple(dict.fromkeys(names))


def _eager_file() -> Path:
    return Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes") / "edu" / "eager.json"


BOOT_CONTEXT_WAIT_S = 0.75


def _boot_context() -> dict[str, Any] | None:
    """The account's role / set / class signal at gateway start: read from control and kept in
    $HERMES_HOME/edu/eager.json, read back when control can't answer. Never raises.

    register() runs under upstream's 5 s plugin load deadline and control's client timeout is 5 s, so the read waits at
    most BOOT_CONTEXT_WAIT_S; a slower answer still lands in eager.json (daemon thread) for the next boot."""
    path = _eager_file()
    out: list[dict[str, Any]] = []

    def fetch() -> None:
        try:
            ctx = _cl().context()
            if not isinstance(ctx, dict):
                return
            prof = ctx.get("profile") if isinstance(ctx.get("profile"), dict) else {}
            slim = {"profile": {"role": prof.get("role")}, "sets": [{"id": "x"}] if ctx.get("sets") else [],
                    "classes": [{"role": c.get("role")} for c in ctx.get("classes") or [] if isinstance(c, dict)][:50]}
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(slim))
            except OSError:
                pass
            out.append(slim)
        except Exception:  # noqa: BLE001 - control slow / down: the last known signal (or nothing extra eager)
            pass

    t = threading.Thread(target=fetch, name="vixi-edu-boot-context", daemon=True)
    t.start()
    t.join(BOOT_CONTEXT_WAIT_S)
    if out:
        return out[0]
    try:
        v = json.loads(path.read_text())
        return v if isinstance(v, dict) else None
    except Exception:  # noqa: BLE001
        return None


def _make_eager(names: tuple[str, ...]) -> None:
    from . import eager
    eager.apply(names)


def register(ctx: Any) -> None:
    try:
        _make_eager(eager_names(_boot_context()))
    except Exception:  # noqa: BLE001 - never fail registration; the tools stay reachable through tool_search
        pass
    for name, schema, handler in TOOLS:
        if name in CLASS_TOOLS:
            # Hidden from the model while classes are off (control's context `features.classes`, cached 60 s); the
            # handlers refuse too, for gateways without check_fn.
            try:
                ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler, check_fn=classes_enabled)
                continue
            except TypeError:
                pass
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler)
    try:
        ctx.register_hook("transform_llm_output", guard_hook)
    except Exception:  # noqa: BLE001 - older gateways: the prompt rules still apply
        pass
    try:
        ctx.register_hook("pre_tool_call", pre_tool_call)
    except Exception:  # noqa: BLE001
        pass
    register_section = getattr(ctx, "register_system_prompt_section", None)
    if callable(register_section):
        try:
            register_section(SECTION_ID, section(), position="after_memory", max_chars=4000)
        except Exception:  # noqa: BLE001
            pass
