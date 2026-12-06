"""Vixi study tools: classes and assignments from Canvas / Google Classroom, study plans, quizzes,
FSRS flashcards and printable study sheets.

Tools (toolset ``vixi_study``): ``study_classes``, ``study_plan``, ``study_cards``, ``study_quiz``,
``study_sheet``. Data lives in ``plugin-data/vixi-study/`` (``study.db``, ``sheets/``). Nothing here writes
to a school system: the LMS access is read-only.
"""

from __future__ import annotations

import json
import logging
import re
import time
from datetime import date, datetime, timedelta, timezone, UTC
from pathlib import Path
from typing import Any, Callable, Optional

from . import lms, planner, quiz, sheets
from .store import StudyStore

logger = logging.getLogger(__name__)
PLUGIN_ID = "vixi-study"
TOOLSET = "vixi_study"
GOOGLE_OAUTH_ID = "google-classroom"

set_token_provider = lms.set_token_provider  # for Vixi's connectors


def _data_dir() -> Path:
    from plugins.plugin_storage import plugin_data_dir

    return plugin_data_dir(PLUGIN_ID)


_stores: dict[str, StudyStore] = {}


def _store() -> StudyStore:
    from plugins.plugin_storage import plugin_db

    key = str(_data_dir())
    if key not in _stores:
        _stores[key] = StudyStore(lambda: plugin_db(PLUGIN_ID, "study.db"))
    return _stores[key]


def _secret(name: str) -> str:
    from agent.secret_scope import get_secret_str

    return get_secret_str(name, "").strip()


def _google_via_hermes() -> lms.Getter:
    """Google Classroom through upstream's plugin OAuth: Hermes attaches and refreshes the token."""
    from hermes_cli.plugin_provider_requests import ProviderNotSignedIn, credentialed_provider_request
    from urllib.parse import urlencode

    def get(url: str, params: dict) -> tuple[Any, dict]:
        full = url + ("?" + urlencode(params, doseq=True) if params else "")
        try:
            resp = credentialed_provider_request(GOOGLE_OAUTH_ID, "GET", full, timeout=lms.TIMEOUT)
        except ProviderNotSignedIn:
            raise lms.LmsError("Google Classroom is not connected: run `hermes auth add vixi-study:google-classroom` "
                               "in a terminal (needs VIXI_STUDY_GOOGLE_CLIENT_ID)") from None
        except Exception as exc:
            raise lms.LmsError(f"Google sign-in failed ({type(exc).__name__})") from None
        if resp.status in (401, 403):
            raise lms.LmsError(f"Google Classroom refused the request ({resp.status}); sign in again")
        if resp.status >= 300:
            raise lms.LmsError(f"Google Classroom answered {resp.status}")
        return resp.json(), dict(resp.headers)
    return get


class Plugin:
    def __init__(self, ctx: Any, *, store: Callable[[], StudyStore] = _store,
                 sources: Optional[Callable[[str], list]] = None, out_dir: Optional[Callable[[], Path]] = None,
                 today: Callable[[], date] = lambda: datetime.now().date()):
        self._ctx = ctx
        self._store = store
        self._sources = sources or self._default_sources
        self._out_dir = out_dir or (lambda: _data_dir() / "sheets")
        self._today = today

    # ---- plumbing -------------------------------------------------------------------------

    def _default_sources(self, which: str) -> list:
        provider = lms.token_provider()
        found = []
        if which in ("all", "canvas"):
            token = (provider.token("canvas") if provider else None) or _secret("CANVAS_ACCESS_TOKEN")
            url = self._ctx.get_config("canvas_url", "") or _secret("CANVAS_URL")
            if token and url:
                found.append(lms.Canvas(lms.canvas_base(url), lms._http_get(token)))
            elif which == "canvas":
                raise lms.LmsError("Canvas is not connected: set the Canvas address and CANVAS_ACCESS_TOKEN "
                                   "(Canvas → Account → Settings → New access token)")
        if which in ("all", "google_classroom"):
            token = provider.token("google_classroom") if provider else None
            if token:
                found.append(lms.Classroom(lms._http_get(token)))
            elif self._ctx.get_config("google_classroom", False) is True or which == "google_classroom":
                found.append(lms.Classroom(_google_via_hermes()))
        return found

    def _run(self, fn, params: Any) -> str:
        try:
            return json.dumps(fn(params if isinstance(params, dict) else {}), default=str, ensure_ascii=False)
        except (lms.LmsError, planner.PlanError, quiz.QuizError, ValueError, KeyError) as exc:
            return json.dumps({"success": False, "error": str(exc).strip("'")})
        except Exception:
            logger.exception("vixi-study tool failed")
            return json.dumps({"success": False, "error": "The study tool failed."})

    def assignments(self, which: str, days_ahead: int, include_done: bool) -> dict[str, Any]:
        today = self._today()
        now = datetime(today.year, today.month, today.day, tzinfo=UTC)
        horizon = now + timedelta(days=days_ahead)
        courses, items, errors = [], [], []
        for source in self._sources(which):
            try:
                for course in source.courses():
                    courses.append(course.__dict__)
                    for a in source.assignments(course):
                        due = datetime.fromisoformat(a.due) if a.due else None
                        if due and due > horizon:
                            continue
                        if not include_done and a.status in ("submitted", "graded"):
                            continue
                        if due and due < now - timedelta(days=14) and a.status != "missing":
                            continue
                        items.append(a.as_dict())
            except lms.LmsError as exc:
                errors.append(f"{source.source}: {exc}")
        items.sort(key=lambda a: a["due"] or "9999")
        return {"courses": courses, "assignments": items, "errors": errors}

    # ---- tools ----------------------------------------------------------------------------

    def classes(self, params: Any, **_: Any) -> str:
        def run(p: dict) -> dict:
            which = str(p.get("source") or "all")
            if which not in ("all", "canvas", "google_classroom"):
                raise ValueError("source must be all, canvas or google_classroom")
            result = self.assignments(which, max(1, min(int(p.get("days_ahead") or 14), 120)),
                                      bool(p.get("include_done")))
            if not result["courses"] and not result["errors"]:
                result["note"] = ("No school system is connected. Canvas: set canvas_url and CANVAS_ACCESS_TOKEN in "
                                  "the vixi-study settings. Google Classroom: turn on google_classroom and run "
                                  "`hermes auth add vixi-study:google-classroom`.")
            return dict(result, success=not result["errors"] or bool(result["courses"]))
        return self._run(run, params)

    def plan(self, params: Any, **_: Any) -> str:
        def run(p: dict) -> dict:
            tasks = planner.tasks_from(p.get("items") or [])
            notes = []
            if p.get("include_assignments"):
                found = self.assignments("all", int(p.get("days_ahead") or 30), False)
                notes += found["errors"]
                for a in found["assignments"]:
                    minutes = 60 if (a.get("points") or 0) >= 20 else 30
                    tasks.append(planner.Task(f"{a['course']}: {a['title']}", minutes,
                                              planner.parse_date(a["due"]) if a["due"] else None, a["course"], a["source"]))
            if not tasks:
                raise planner.PlanError("give items to plan, or include_assignments with a connected school system")
            reviews = 0
            if p.get("include_reviews", True):
                due = len(self._store().cards(due_only=True, limit=500))
                reviews = 10 if due else 0
            rest = tuple(int(d) for d in (p.get("rest_days") or []) if str(d).isdigit() and 0 <= int(d) <= 6)
            start = planner.parse_date(p.get("start_date")) or self._today()
            result = planner.build(tasks, start=start, minutes_per_day=int(p.get("minutes_per_day") or 60),
                                   end=planner.parse_date(p.get("end_date")), rest_days=rest, review_minutes=reviews)
            title = str(p.get("title") or "Study plan")[:120]
            if p.get("calendar_file"):
                path = self._write(f"{title}.ics", planner.to_ics(result, title=title))
                result["calendar_file"] = str(path)
            return dict(result, success=True, title=title, notes=notes)
        return self._run(run, params)

    def cards(self, params: Any, **_: Any) -> str:
        def run(p: dict) -> dict:
            store, action = self._store(), str(p.get("action") or "")
            deck = str(p.get("deck") or "").strip()[:80] or None
            if action == "add":
                raw = p.get("cards")
                if not isinstance(raw, list) or not 1 <= len(raw) <= 200:
                    raise ValueError("cards must be a list of 1 to 200 {front, back}")
                clean = []
                for c in raw:
                    front, back = str((c or {}).get("front") or "").strip(), str((c or {}).get("back") or "").strip()
                    if not front or not back:
                        raise ValueError("every card needs a front and a back")
                    clean.append({"front": front[:1000], "back": back[:2000], "tags": (c.get("tags") or [])[:10],
                                  "deck": str(c.get("deck") or "").strip()[:80] or None})
                ids, skipped = store.add_cards(clean, deck or "General")
                return {"success": True, "added": len(ids), "skipped_duplicates": skipped, "ids": ids}
            if action == "due":
                due = store.cards(deck, due_only=True, limit=int(p.get("limit") or 20))
                return {"success": True, "due": [{"id": c["id"], "deck": c["deck"], "front": c["front"],
                                                  "back": c["back"], "state": c["state"]} for c in due],
                        "how": ("Show one front at a time, let the user answer, reveal the back, then call "
                                "action=review with rating 1 again, 2 hard, 3 good, 4 easy.")}
            if action == "review":
                card = store.review(str(p.get("card_id") or ""), int(p.get("rating") or 0))
                when = datetime.fromtimestamp(card["due"], UTC).isoformat(timespec="minutes")
                return {"success": True, "card_id": card["id"], "state": card["state"], "next_due": when}
            if action == "list":
                rows = store.cards(deck, limit=int(p.get("limit") or 50))
                return {"success": True, "cards": [{k: c[k] for k in ("id", "deck", "front", "back", "state")}
                                                   | {"due": datetime.fromtimestamp(c["due"], UTC).date()}
                                                   for c in rows]}
            if action == "delete":
                return {"success": store.delete_card(str(p.get("card_id") or ""))}
            if action == "stats":
                return {"success": True, **store.stats(), "weak_topics": store.weak_topics()}
            if action == "import_memento":
                return self._import_memento(store)
            raise ValueError("action must be add, due, review, list, delete, stats or import_memento")
        return self._run(run, params)

    def _import_memento(self, store: StudyStore) -> dict:
        from hermes_constants import get_hermes_home

        path = get_hermes_home() / "skills" / "productivity" / "memento-flashcards" / "data" / "cards.json"
        if not path.exists():
            return {"success": False, "error": "No Memento flashcards found to import."}
        data = json.loads(path.read_text(encoding="utf-8"))
        cards = [{"front": str(c.get("question") or "")[:1000], "back": str(c.get("answer") or "")[:2000],
                  "deck": str(c.get("collection") or "General")[:80]}
                 for c in data.get("cards", []) if c.get("question") and c.get("answer")]
        ids, skipped = store.add_cards(cards, "General") if cards else ([], 0)
        return {"success": True, "imported": len(ids), "skipped_duplicates": skipped, "from": str(path)}

    def quiz(self, params: Any, **_: Any) -> str:
        def run(p: dict) -> dict:
            store, action = self._store(), str(p.get("action") or "")
            if action == "create":
                questions = quiz.validate(p.get("questions"))
                title = str(p.get("title") or "Quiz").strip()[:120]
                qid = store.save_quiz(title, questions)
                return {"success": True, "quiz_id": qid, "questions": len(questions),
                        "how": "Ask the questions one at a time (don't reveal answers), then call action=grade."}
            if action == "grade":
                saved = store.quiz(str(p.get("quiz_id") or ""))
                if saved is None:
                    raise ValueError("no such quiz")
                answers = {str(k): v for k, v in (p.get("answers") or {}).items()}
                judged = {str(k): bool(v) for k, v in (p.get("judgements") or {}).items()}
                result = quiz.grade(saved["questions"], answers, judged)
                if not result["pending_judgement"]:
                    result["attempt_id"] = store.save_attempt(saved["id"], result["score"], result["max"], result)
                if p.get("add_missed_to_deck"):
                    missed = [q for q, r in zip(saved["questions"], result["questions"]) if r["correct"] is False]
                    cards = [{"front": q["prompt"], "back": quiz._expected_text(q)
                              + (f"\n{q['explanation']}" if q.get("explanation") else "")} for q in missed]
                    if cards:
                        result["cards_added"] = len(store.add_cards(cards, str(p["add_missed_to_deck"])[:80])[0])
                return dict(result, success=True)
            if action == "weak_topics":
                return {"success": True, "weak_topics": store.weak_topics(10)}
            raise ValueError("action must be create, grade or weak_topics")
        return self._run(run, params)

    def sheet(self, params: Any, **_: Any) -> str:
        def run(p: dict) -> dict:
            kind = str(p.get("kind") or "")
            title = str(p.get("title") or "").strip()[:120]
            if kind == "deck":
                deck = str(p.get("deck") or "").strip()
                cards = self._store().cards(deck or None, limit=500)
                if not cards:
                    raise ValueError("that deck has no cards")
                doc = sheets.deck_sheet(title or deck or "Flashcards", cards, fold=bool(p.get("fold")))
            elif kind == "quiz":
                saved = self._store().quiz(str(p.get("quiz_id") or ""))
                if saved is None:
                    raise ValueError("no such quiz")
                doc = sheets.quiz_sheet(title or saved["title"], saved["questions"],
                                        answer_key=p.get("answer_key", True) is not False)
            elif kind == "notes":
                notes = str(p.get("notes") or "")
                if not notes.strip():
                    raise ValueError("notes (Markdown) are required")
                doc = sheets.notes_sheet(title or "Study notes", notes[:200_000])
            else:
                raise ValueError("kind must be deck, quiz or notes")
            path = self._write(f"{title or kind}.html", doc)
            return {"success": True, "path": str(path), "bytes": len(doc.encode()),
                    "how": "Open the file in a browser and print it (or save as PDF)."}
        return self._run(run, params)

    def _write(self, name: str, text: str) -> Path:
        folder = self._out_dir()
        folder.mkdir(parents=True, exist_ok=True)
        stem, _, ext = name.rpartition(".")
        slug = re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-")[:60] or "study"
        path = folder / f"{slug}-{time.strftime('%Y%m%d-%H%M%S')}.{ext}"
        path.write_text(text, encoding="utf-8")
        return path


DAYS = {"type": "integer", "description": "Look this many days ahead (default 14)."}

SCHEMAS: dict[str, dict[str, Any]] = {
    "study_classes": {
        "name": "study_classes",
        "description": ("The user's classes and upcoming assignments from Canvas and/or Google Classroom (read-only): "
                        "due dates, points, and whether each is to do, submitted, graded, late or missing."),
        "parameters": {"type": "object", "properties": {
            "source": {"type": "string", "enum": ["all", "canvas", "google_classroom"]}, "days_ahead": DAYS,
            "include_done": {"type": "boolean", "description": "Also list submitted and graded work."}},
            "additionalProperties": False},
    },
    "study_plan": {
        "name": "study_plan",
        "description": ("Build a day-by-day study plan that fits a daily time budget, earliest deadline first, and "
                        "reports anything that cannot be finished in time. Items are tasks you choose (topics to "
                        "study, practice tests) and, with include_assignments, the user's school assignments. "
                        "Optionally writes an .ics calendar file."),
        "parameters": {"type": "object", "properties": {
            "title": {"type": "string"},
            "items": {"type": "array", "items": {"type": "object", "properties": {
                "title": {"type": "string"}, "minutes": {"type": "integer"},
                "due": {"type": "string", "description": "YYYY-MM-DD deadline or exam date"},
                "topic": {"type": "string"}}, "required": ["title"]}},
            "minutes_per_day": {"type": "integer", "description": "Default 60."},
            "start_date": {"type": "string"}, "end_date": {"type": "string"},
            "rest_days": {"type": "array", "items": {"type": "integer"}, "description": "Weekdays off, Mon=0 … Sun=6."},
            "include_assignments": {"type": "boolean"}, "days_ahead": DAYS,
            "include_reviews": {"type": "boolean", "description": "Reserve 10 min a day for due flashcards (default true)."},
            "calendar_file": {"type": "boolean"}}, "additionalProperties": False},
    },
    "study_cards": {
        "name": "study_cards",
        "description": ("Spaced-repetition flashcards (FSRS). add: cards [{front, back, deck?, tags?}]; due: cards to "
                        "review now; review: card_id + rating (1 again, 2 hard, 3 good, 4 easy) after the user "
                        "answered; list; delete; stats (decks, due counts, recall, weak quiz topics); import_memento "
                        "(copy cards from the Memento flashcards skill)."),
        "parameters": {"type": "object", "properties": {
            "action": {"type": "string", "enum": ["add", "due", "review", "list", "delete", "stats", "import_memento"]},
            "deck": {"type": "string"}, "cards": {"type": "array", "items": {"type": "object"}},
            "card_id": {"type": "string"}, "rating": {"type": "integer", "enum": [1, 2, 3, 4]},
            "limit": {"type": "integer"}}, "required": ["action"], "additionalProperties": False},
    },
    "study_quiz": {
        "name": "study_quiz",
        "description": (
            "Quizzes graded exactly. create: title + questions [{kind: mcq|multi|truefalse|numeric|fill|short, prompt, "
            "choices?, answer (choice index / list of indexes / true|false / number / accepted texts / expected text), "
            "tolerance?, unit?, explanation?, topic?, rubric?}]. grade: quiz_id + answers {question number: the "
            "user's answer}; short answers come back needing your judgement: grade again with judgements "
            "{number: true|false}. add_missed_to_deck turns wrong answers into flashcards. weak_topics: topics "
            "missed most."),
        "parameters": {"type": "object", "properties": {
            "action": {"type": "string", "enum": ["create", "grade", "weak_topics"]},
            "title": {"type": "string"}, "questions": {"type": "array", "items": {"type": "object"}},
            "quiz_id": {"type": "string"}, "answers": {"type": "object"}, "judgements": {"type": "object"},
            "add_missed_to_deck": {"type": "string"}}, "required": ["action"], "additionalProperties": False},
    },
    "study_sheet": {
        "name": "study_sheet",
        "description": ("Make a printable study sheet (one HTML file, prints cleanly or saves as PDF): kind=deck (a "
                        "flashcard deck; fold=true hides answers behind a fold line), kind=quiz (questions with an "
                        "answer key on its own page unless answer_key=false), kind=notes (Markdown notes). Returns "
                        "the file path."),
        "parameters": {"type": "object", "properties": {
            "kind": {"type": "string", "enum": ["deck", "quiz", "notes"]}, "title": {"type": "string"},
            "deck": {"type": "string"}, "quiz_id": {"type": "string"}, "notes": {"type": "string"},
            "answer_key": {"type": "boolean"}, "fold": {"type": "boolean"}},
            "required": ["kind"], "additionalProperties": False},
    },
}


def register(ctx: Any) -> None:
    plugin = Plugin(ctx)
    for name, handler in (("study_classes", plugin.classes), ("study_plan", plugin.plan),
                          ("study_cards", plugin.cards), ("study_quiz", plugin.quiz), ("study_sheet", plugin.sheet)):
        ctx.register_tool(name=name, toolset=TOOLSET, schema=SCHEMAS[name], handler=handler)
