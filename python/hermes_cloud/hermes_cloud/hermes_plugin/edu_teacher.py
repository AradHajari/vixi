"""Teacher, grading, LMS, worksheet, and audio tool handlers extracted from hermes_plugin/edu.py (PY-20)."""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from . import edu_client, files
from .edu_client import EduError
from .edu_validate import (
    ASSIGNMENT_Q_SCHEMA,
    CARD,
    Invalid,
    QUESTION_KINDS,
    RUBRIC_SCHEMA,
    _MD,
    _card_md,
    _chem_upright,
    _err,
    _guarded,
    _id,
    _iso_dt,
    _math_balanced,
    _num,
    _ok,
    _out_path,
    _question_label,
    _str,
    link,
    validate_question,
)


def _edu():
    from . import edu
    return edu


def _cl():
    return _edu()._cl()


def _require_classes():
    return _edu()._require_classes()


def _class_id(v: Any):
    return _edu()._class_id(v)


def _chat_set(*a, **kw):
    return _edu()._chat_set(*a, **kw)


def _load_saved(*a, **kw):
    return _edu()._load_saved(*a, **kw)


def toolkit(*a, **kw):
    return _edu().toolkit(*a, **kw)


def share(*a, **kw):
    return _edu().share(*a, **kw)


def _out_dir(*a, **kw):
    return _edu()._out_dir(*a, **kw)


def _extract(*a, **kw):
    return _edu()._extract(*a, **kw)


def ai_grading_enabled(*a, **kw):
    return _edu().ai_grading_enabled(*a, **kw)


def check_questions(*a, **kw):
    return _edu().check_questions(*a, **kw)


# ---------------------------------------------------------------------- teacher: class_list / class_insights
CLASS_LIST_SCHEMA = {
    "name": "class_list",
    "description": ("The user's classes (role teacher/student/ta, policy, counts) and their active assignments, plus "
                    "their study sets. Use it for ids and before any teacher action."),
    "parameters": {"type": "object", "properties": {"class_id": {"type": "string", "description": "Also list this class's submissions to grade."}}},
}


@_guarded
def handle_class_list(params: dict[str, Any], **kwargs: Any) -> str:
    _require_classes()
    cl = _cl()
    ctx = cl.context()
    out: dict[str, Any] = {"classes": ctx.get("classes") or [], "activeAssignments": ctx.get("activeAssignments") or [],
                           "sets": (ctx.get("sets") or [])[:30]}
    cid = _id(params.get("class_id"))
    if cid:
        out["submissions"] = cl.submissions(cid)
    return _ok(**out)


INSIGHTS_SCHEMA = {
    "name": "class_insights",
    "description": ("Teacher: how a class is doing, from real graded work: per-question and per-rubric-item results, "
                    "common misconceptions, topics to reteach, students at risk, Vixi AI usage. Report only what this "
                    "returns; never estimate or invent scores."),
    "parameters": {"type": "object", "properties": {"class_id": {"type": "string"}}, "required": ["class_id"]},
}


@_guarded
def handle_insights(params: dict[str, Any], **kwargs: Any) -> str:
    _require_classes()
    cid = _id(params.get("class_id"))
    if not cid:
        raise Invalid("class_id is required (class_list gives it)")
    return _ok(**_cl().insights(cid))


# ---------------------------------------------------------------------- teacher: assignment_create
ASSIGNMENT_SCHEMA = {
    "name": "assignment_create",
    "description": (
        "Teacher: create a DRAFT assignment in one of their classes (they review and publish it in Vixi AI). kind quiz "
        "(auto-graded; pass quiz_questions, verified like make_quiz), written (worksheet/problem set graded from "
        "uploads or photos with the rubric) or essay. Give each question points and expected_md, and a rubric "
        "(deduction or credit items) for written work. from_file_id with no questions returns the file's text so you "
        "can build the questions from an existing worksheet. Returns `markdown` (tavix-assignment link)."),
    "parameters": {
        "type": "object",
        "properties": {
            "class_id": {"type": "string"},
            "title": {"type": "string", "maxLength": 200},
            "kind": {"type": "string", "enum": ["quiz", "written", "essay"]},
            "instructions_md": {"type": "string", "maxLength": 8000},
            "questions": {"type": "array", "items": ASSIGNMENT_Q_SCHEMA, "maxItems": 100},
            "quiz_questions": {"type": "array", "items": {"type": "object"}, "maxItems": 100,
                               "description": "kind quiz: auto-graded questions, same shape as make_quiz questions."},
            "rubric": {"type": "array", "items": RUBRIC_SCHEMA, "maxItems": 400},
            "due_at": {"type": "string", "description": "ISO date-time."},
            "from_file_id": {"type": "string", "description": "An existing worksheet/test to read (hermes-file:<id> or path)."},
        },
        "required": ["class_id", "title", "kind"],
    },
}


def _parse_questions(qraw: Any) -> list[dict[str, Any]]:
    """AssignmentQuestion[] (ids q1…, labels 1…) from the tool args."""
    if not isinstance(qraw, list):
        raise Invalid("questions must be a list")
    questions: list[dict[str, Any]] = []
    for i, q in enumerate(qraw):
        w = f"questions[{i}]"
        if not isinstance(q, dict):
            raise Invalid(f"{w} must be an object")
        pts = q.get("points")
        if not _num(pts) or pts < 0:
            raise Invalid(f"{w}.points must be a number ≥ 0")
        out = {"id": _str(q.get("id"), f"{w}.id", 40) or f"q{i + 1}", "label": _question_label(_str(q.get("label"), f"{w}.label", 40)) or str(i + 1),
               "prompt_md": _str(q.get("prompt_md"), f"{w}.prompt_md", 8000, required=True), "points": pts}
        for k, lim in (("expected_md", 8000), ("topic", 120)):
            v = _str(q.get(k), f"{w}.{k}", lim)
            if v:
                out[k] = v
        questions.append(out)
    return questions


def _parse_rubric(raw: Any, questions: list[dict[str, Any]], kind: str, warns: list[str]) -> list[dict[str, Any]]:
    """RubricItem[] checked against the questions (deduction ≤ 0, credit ≥ 0); adds warnings to `warns`."""
    qids = {q["id"] for q in questions}
    rubric = []
    for i, r in enumerate(raw or []):
        w = f"rubric[{i}]"
        if not isinstance(r, dict):
            raise Invalid(f"{w} must be an object")
        qid = r.get("question_id") or r.get("questionId")
        if qid not in qids:
            raise Invalid(f"{w}.question_id {qid!r} is not one of the questions ({', '.join(sorted(qids))})")
        rk = r.get("kind")
        pts = r.get("points")
        if rk not in ("deduction", "credit") or not _num(pts):
            raise Invalid(f"{w} needs kind deduction|credit and numeric points")
        if rk == "deduction" and pts > 0:
            raise Invalid(f"{w}: deduction items take points off, so points must be ≤ 0 (e.g. -1)")
        if rk == "credit" and pts < 0:
            raise Invalid(f"{w}: credit items add points, so points must be ≥ 0")
        rubric.append({"questionId": qid, "label": _str(r.get("label"), f"{w}.label", 200, required=True), "points": pts,
                       "kind": rk, "description": _str(r.get("description"), f"{w}.description", 2000) or ""})
    for q in questions:
        items = [r for r in rubric if r["questionId"] == q["id"]]
        credit = sum(r["points"] for r in items if r["kind"] == "credit")
        if items and all(r["kind"] == "credit" for r in items) and credit < q["points"]:
            warns.append(f"question {q['label']}: credit items add up to {credit:g} of {q['points']:g} points")
        if any(r["kind"] == "deduction" for r in items) and any(r["kind"] == "credit" for r in items):
            warns.append(f"question {q['label']}: mixes deduction and credit items (it is scored deduction-style)")
        if kind == "written" and not items:
            warns.append(f"question {q['label']}: no rubric items; grading will rely on expected_md only")
    return rubric


@_guarded
def handle_assignment(params: dict[str, Any], **kwargs: Any) -> str:
    _require_classes()
    cid = _id(params.get("class_id"))
    if not cid:
        raise Invalid("class_id is required (class_list gives it)")
    title = _str(params.get("title"), "title", 200, required=True)
    kind = params.get("kind")
    if kind not in ("quiz", "written", "essay"):
        raise Invalid("kind must be quiz, written or essay")
    qraw = params.get("questions") or []
    if params.get("from_file_id") and not qraw and not params.get("quiz_questions"):
        try:
            p = files.resolve_path(params["from_file_id"])
        except ValueError as e:
            raise Invalid(str(e)) from None
        pages, _ = _extract(p)
        return _ok(file=p.name, pages=pages[:40], next=(
            "Build questions (label, prompt_md, points, expected_md) and a rubric from this, then call "
            "assignment_create again with them."))
    questions = _parse_questions(qraw)
    warns: list[str] = []
    quiz_id = None
    cl = _cl()
    if kind == "quiz":
        if not params.get("quiz_questions"):
            raise Invalid("kind quiz needs quiz_questions (QuizQuestion objects; auto-graded)")
        qq, w2, counts = check_questions(params["quiz_questions"])
        warns += w2
        qres = cl.save("quizzes", {"title": title, "mode": "test", "questions": qq, "classId": cid, "shuffle": False})
        quiz_id = str(qres["id"])
        questions = questions or [{"id": q["id"], "label": str(i + 1), "prompt_md": q["prompt_md"], "points": q["points"],
                                   **({"topic": q["topic"]} if q.get("topic") else {})} for i, q in enumerate(qq)]
    elif not questions:
        raise Invalid("questions are required for written/essay assignments")
    rubric = _parse_rubric(params.get("rubric"), questions, kind, warns)
    body: dict[str, Any] = {"classId": cid, "title": title, "kind": kind,
                            "instructionsMd": _str(params.get("instructions_md"), "instructions_md", 8000) or "",
                            "questions": questions, "points": sum(q["points"] for q in questions)}
    if params.get("due_at"):
        body["dueAt"] = _iso_dt(params["due_at"], "due_at")
    if quiz_id:
        body["quizId"] = quiz_id
    res = cl.save("assignments", body)  # created as a draft; the agent never publishes
    if rubric:
        cl.save("rubric", {"assignmentId": str(res["id"]), "items": rubric})
    return _ok(id=res["id"], status=res.get("status") or "draft", markdown=_card_md(res, "assignment", title), questions=len(questions),
               points=body["points"], rubricItems=len(rubric), warnings=warns,
               next=CARD + " It is a draft: the teacher reviews and publishes it in Vixi AI.")


# ---------------------------------------------------------------------- teacher: grade_submissions
GRADE_SCHEMA = {
    "name": "grade_submissions",
    "description": (
        "First call for student work to grade (worksheets, tests, essays: photos or scans), on every plan: no skill_find "
        "or search before it. Teacher: grade a stack of student work with a rubric. PERSONAL BATCH (no class needed): the teacher attaches "
        "the work (files, phone-camera photos, or ONE combined scan) and gives or agrees a rubric: call with no "
        "assignment_id, plus title, kind, questions (label, prompt_md, points, expected_md) and rubric; Vixi AI creates "
        "a personal grading batch, reads each student's name from the name box (or file name), grades, and you paste "
        "the returned tavix-batch card (scores table, review, CSV / feedback PDF export). For one combined scan pass "
        "split='pages_per_student' + pages_per_student. CLASS ASSIGNMENT (school accounts): pass assignment_id with "
        "file_ids (one per student; name the files or give student_names) or a combined scan with split, and/or "
        "submission_ids; when some names can't be matched to the roster it returns a proposal table and a draft_id "
        "instead of grading: show the table, ask the teacher, then call again with draft_id and assign. Grading then "
        "starts and this waits up to ~90 s, returning the summary or the progress so far. AI grades are suggestions "
        "the teacher reviews and approves; nothing reaches students before that. Report only what this returns; "
        "never invent or estimate a grade."),
    "parameters": {
        "type": "object",
        "properties": {
            "assignment_id": {"type": "string", "description": "A class assignment or an existing batch; omit to start a personal batch."},
            "title": {"type": "string", "maxLength": 200, "description": "New personal batch: e.g. 'Quadratics quiz, P3'."},
            "kind": {"type": "string", "enum": ["written", "quiz", "essay"], "description": "New personal batch (default written)."},
            "instructions_md": {"type": "string", "maxLength": 8000},
            "questions": {"type": "array", "items": ASSIGNMENT_Q_SCHEMA, "maxItems": 100,
                          "description": "New personal batch: the questions on the work (ids q1, q2… by default)."},
            "rubric": {"type": "array", "items": RUBRIC_SCHEMA, "maxItems": 400, "description": "New personal batch: rubric items."},
            "file_ids": {"type": "array", "items": {"type": "string"}, "maxItems": 200,
                         "description": "The work: files, phone-capture photos or one combined scan (hermes-file ids or paths)."},
            "student_names": {"type": "array", "items": {"type": "string"}, "description": "Same order as file_ids, when known."},
            "submission_ids": {"type": "array", "items": {"type": "string"}},
            "split": {"type": "string", "enum": ["per_file", "pages_per_student"],
                      "description": "Check the roster match before importing: per_file (one file per student) or "
                                     "pages_per_student (one combined scan of the whole class)."},
            "pages_per_student": {"type": "integer", "minimum": 1, "maximum": 50},
            "match_by": {"type": "string", "enum": ["name_box", "filename"],
                         "description": "How to find each student's name (default: file names when every file has one, else the name box)."},
            "draft_id": {"type": "string", "description": "A proposal returned earlier: confirm it (with assign / skip) and grade."},
            "assign": {"type": "object", "additionalProperties": {"type": ["string", "null"]},
                       "description": "With draft_id: {\"<row #>\": student id from the roster, or null to import it under the name read}."},
            "skip": {"type": "array", "items": {"type": "integer"}, "description": "With draft_id: row numbers to leave out (blank pages, spares)."},
            "wait": {"type": "boolean", "description": "Wait for grading to finish (default true, up to ~90 s)."},
        },
        "required": [],
    },
}
LOW_CONFIDENCE = 0.6


def _drafts_dir() -> Path:
    d = Path(os.environ.get("HERMES_HOME") or tempfile.gettempdir()) / "edu" / "grading-drafts"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _upload_files(cl: Any, fids: list[Any], names: list[Any]) -> list[dict[str, Any]]:
    entries = []
    for i, f in enumerate(fids):
        try:
            p = files.resolve_path(f)
        except ValueError as e:
            raise Invalid(str(e)) from None
        if not p.exists():
            raise Invalid(f"no such file: {f}")
        up = cl.upload_blob(str(p))
        entry = {"blob": up["key"], "filename": p.name}
        if i < len(names) and isinstance(names[i], str) and names[i].strip():
            entry["studentName"] = names[i].strip()
        entries.append(entry)
    return entries


def _apply_given_names(draft: list[dict[str, Any]], names: Any) -> None:
    """One file per student: names the caller gave (``student_names``, same order as ``file_ids``, "when known") are the
    names of the rows, over what the file name or the name box gave. Only when there is one row per file."""
    given = [n.strip() if isinstance(n, str) else "" for n in names or []]
    if not any(given) or len(given) > len(draft):
        return
    for d, name in zip(draft, given):
        if name:
            d["studentName"] = name
            if "readName" in d:
                d["readName"] = name


def _page_span(start: int, n: int) -> str:
    return str(start) if n == 1 else f"{start}-{start + n - 1}"


def proposal_rows(draft: list[dict[str, Any]], roster: list[dict[str, Any]]) -> list[dict[str, Any]]:
    names = {r.get("id"): r.get("name") for r in roster}
    rows, page = [], 1
    for i, d in enumerate(draft):
        n = len(d.get("pages") or [])
        rows.append({"row": i + 1, "pages": _page_span(page, n), "nameRead": d.get("readName") if "readName" in d else d.get("studentName"),
                     "student": names.get(d.get("studentId")) if d.get("studentId") else None,
                     "studentId": d.get("studentId"), "matchedBy": d.get("matchedBy")})
        page += n
    return rows


def _names_table(rows: list[dict[str, Any]]) -> str:
    out = ["| # | pages | student (name read) |", "|---|---|---|"]
    for r in rows:
        out.append(f"| {r['row']} | {r['pages']} | {(r['nameRead'] or '(no name read)').replace('|', '/')} |")
    return "\n".join(out)


def proposal_table(rows: list[dict[str, Any]]) -> str:
    out = ["| # | pages | name read | matched student |", "|---|---|---|---|"]
    for r in rows:
        read = (r["nameRead"] or "(blank)").replace("|", "/")
        who = (r["student"] or "**not matched**").replace("|", "/")
        out.append(f"| {r['row']} | {r['pages']} | {read} | {who} |")
    return "\n".join(out)


def summarize_grading(res: dict[str, Any]) -> dict[str, Any]:
    """Progress + summary (avg score, most applied rubric items, low-confidence count) from grading-jobs/:id."""
    job = res.get("job") or {}
    s = res.get("summary") or {}
    out: dict[str, Any] = {"status": job.get("status"), "total": job.get("total"), "done": job.get("done"),
                           "failed": job.get("failed")}
    if s:
        avg, mx = s.get("avgScore"), s.get("maxPoints")
        out["summary"] = {
            "submissions": s.get("submissions"), "graded": s.get("graded"),
            "averageScore": None if avg is None else f"{avg:g} / {mx:g}" if isinstance(mx, (int, float)) else avg,
            "mostAppliedRubricItems": [f"{it.get('label')} ({it.get('points'):+g}, Q {it.get('questionId')}): {it.get('count')}x"
                                       for it in s.get("topItems") or [] if isinstance(it, dict)],
            "lowConfidence": s.get("lowConfidence", 0), "needsHandGrading": s.get("pending", 0),
        }
    return out


def _wait_for_job(cl: Any, job_id: str, wait: bool) -> dict[str, Any] | None:
    budget = float(os.environ.get("HERMES_EDU_POLL_S", "90")) if wait else 0.0
    interval = max(0.05, float(os.environ.get("HERMES_EDU_POLL_INTERVAL_S", "3")))
    deadline = time.monotonic() + max(0.0, min(budget, 90.0))
    last = None
    while True:
        try:
            last = cl.job(job_id)
        except EduError as e:
            if e.code == "not_found":
                return last
            raise
        if (last.get("job") or {}).get("status") in ("done", "failed", "cancelled") or time.monotonic() >= deadline:
            return last
        time.sleep(min(interval, max(0.0, deadline - time.monotonic())))


def _is_batch(res: dict[str, Any] | None) -> bool:
    md = (res or {}).get("cardMarkdown")
    return isinstance(md, str) and "tavix-batch:" in md


def _saved_for_hand_grading(aid: str, extra: dict[str, Any], personal: bool) -> str:
    """AI grading is not on the plan (Free): the batch is saved for grading by hand, and its card carries the one-tap
    upgrade (fix spec edu-agent-cards E2). A normal, ok-shaped result: never a dead end, never a menu path."""
    review = (extra.get("created") or {}).get("batch") or link("batch" if personal else "assignment", aid, "Review grades")
    nxt = CARD.replace("`markdown`", "`review`") + (
        " In one or two sentences: the work is saved in the card for grading by hand, and AI grading (Plus and Pro) is "
        "one tap away on the same card. Don't grade the work yourself: no scores, no mistakes spotted, no \"roughly like "
        "this\", nothing the teacher has to check. No menus or URLs.")
    unnamed = (extra.get("imported") or {}).get("unnamed")
    if unnamed:
        nxt += f" {unnamed} piece(s) of work had no readable name: the teacher fills the names in the card."
    return _ok(status="saved", aiGrading=False, review=review, upgrade={"feature": "aiGrading"}, **extra, next=nxt)


def _start_and_report(cl: Any, aid: str, sub_ids: list[str] | None, wait: bool, extra: dict[str, Any], personal: bool = False) -> str:
    if not ai_grading_enabled():
        return _saved_for_hand_grading(aid, extra, personal)
    try:
        started = cl.grade(aid, sub_ids or None)
    except EduError as e:
        if e.code == "upgrade_required":  # the plan changed within the 60 s feature cache: same saved result
            return _saved_for_hand_grading(aid, extra, personal or _is_batch({"cardMarkdown": (extra.get("created") or {}).get("batch")}))
        raise
    job_id = started.get("jobId") or (started.get("job") or {}).get("id")
    personal = personal or _is_batch(started)
    review = started.get("cardMarkdown") or link("batch" if personal else "assignment", aid, "Review grades")
    res = _wait_for_job(cl, str(job_id), wait) if job_id else None
    out: dict[str, Any] = {"jobId": job_id, **summarize_grading(res or started), "review": review, **extra}
    finished = out.get("status") in ("done", "failed")
    low = ((out.get("summary") or {}).get("lowConfidence") or 0)
    if out.get("status") == "failed":
        nxt = ("Grading failed for every question: tell the teacher and put the review link on its own line (they can "
               "grade by hand or retry).")
    elif finished:
        nxt = ("Grading finished. Summarise the results from `summary` only (average, the most applied rubric items"
               + (f", and that {low} grade(s) have low AI confidence and should be checked first" if low else "")
               + "), then put the review link on its own line (it becomes the live card): the teacher approves and "
               "releases the grades in Vixi AI.")
    else:
        nxt = (f"Grading is still running ({out.get('done') or 0} of {out.get('total') or 0} done). Say it has started, "
               "put the review link on its own line (it becomes the live card), and tell the teacher Vixi AI notifies "
               "them when it finishes; they then "
               "approve and release the grades there. Quote numbers only from this result.")
    if personal:
        nxt = (nxt.replace("approve and release the grades", "review and approve the grades")
               .replace("approves and releases the grades in Vixi AI", "reviews and approves the grades in the card")
               + " This is a personal batch (no class, no student accounts): after review the teacher exports the CSV "
               "or feedback PDFs from the card" + (", or passes the grades back to the LMS (lms_grade passback)" if
               extra.get("lms") else "") + ".")
        unnamed = (extra.get("imported") or {}).get("unnamed")
        if unnamed:
            nxt += f" {unnamed} piece(s) of work had no readable name: the teacher fills the names in the card."
    elif (extra.get("imported") or {}).get("unmatched"):
        nxt += " Some work is not linked to a student yet: the teacher picks the student in Vixi AI."
    out["next"] = nxt
    return _ok(**out)


def _create_batch(cl: Any, params: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """A personal grading batch (POST /internal/edu/assignments without classId) + its rubric → (id, info)."""
    title = _str(params.get("title"), "title", 200, required=True)
    kind = params.get("kind") or "written"
    if kind not in ("quiz", "written", "essay"):
        raise Invalid("kind must be written, quiz or essay")
    questions = _parse_questions(params.get("questions") or [])
    if not questions:
        raise Invalid("questions are required to grade (label, prompt_md, points, expected_md): write them from the "
                      "teacher's answer key or the work itself, and confirm them with the teacher when unsure")
    warns: list[str] = []
    rubric = _parse_rubric(params.get("rubric"), questions, "written" if kind == "quiz" else kind, warns)
    body = {"title": title, "kind": kind, "instructionsMd": _str(params.get("instructions_md"), "instructions_md", 8000) or "",
            "questions": questions, "points": sum(q["points"] for q in questions)}
    res = cl.save("assignments", body)
    aid = str(res["id"])
    if rubric:
        cl.save("rubric", {"assignmentId": aid, "items": rubric})
    return aid, {"batch": _card_md(res, "batch", title), "questions": len(questions), "points": body["points"],
                 "rubricItems": len(rubric), "warnings": warns}


@_guarded
def handle_grade(params: dict[str, Any], **kwargs: Any) -> str:
    aid = _id(params.get("assignment_id"))
    cl = _cl()
    wait = params.get("wait") is not False
    sub_ids = [s for s in params.get("submission_ids") or [] if isinstance(s, str)]
    created: dict[str, Any] = {}
    if not aid:  # Free and paid build the same batch; only the AI step is skipped on Free (_start_and_report)
        if params.get("draft_id") or sub_ids:
            raise Invalid("assignment_id is required with draft_id / submission_ids")
        if not params.get("file_ids"):
            raise Invalid("attach the students' work (file_ids) to start a personal grading batch, or pass assignment_id")
        aid, created = _create_batch(cl, params)

    # 1) confirm a proposal the teacher has checked
    draft_id = params.get("draft_id")
    if draft_id:
        if not isinstance(draft_id, str) or not re.fullmatch(r"[0-9a-f]{32}", draft_id):
            raise Invalid("draft_id is not one this tool returned")
        path = _drafts_dir() / f"{draft_id}.json"
        if not path.exists():
            raise Invalid("that proposal expired: run grade_submissions with the files again")
        saved = json.loads(path.read_text())
        if saved.get("assignmentId") != aid:
            raise Invalid("draft_id belongs to another assignment")
        draft = saved["draft"]
        roster = {r["id"]: r.get("name") for r in saved.get("roster") or []}
        assign = params.get("assign") or {}
        if not isinstance(assign, dict):
            raise Invalid("assign must be an object {row number: student id or null}")
        for k, v in assign.items():
            if not str(k).isdigit() or not 1 <= int(k) <= len(draft):
                raise Invalid(f"assign: no row {k} (rows 1-{len(draft)})")
            if v is not None and v not in roster:
                raise Invalid(f"assign: {v} is not a student of this class (use the roster ids)")
            d = draft[int(k) - 1]
            d["studentId"] = v
            if v:
                d["studentName"] = roster[v]
        skip = {int(x) for x in params.get("skip") or [] if isinstance(x, int) or str(x).isdigit()}
        keep = [d for i, d in enumerate(draft) if i + 1 not in skip]
        taken = [d["studentId"] for d in keep if d.get("studentId")]
        if len(taken) != len(set(taken)):
            raise Invalid("a student is assigned to two rows")
        if not keep:
            raise Invalid("every row was skipped")
        body = [{"studentId": d.get("studentId"), "studentName": d.get("studentName") or "",
                 "pages": [{k: p[k] for k in ("blob", "w", "h", "questionIds") if k in p} for p in d["pages"]]} for d in keep]
        res = cl.bulk_confirm(aid, body)
        path.unlink(missing_ok=True)
        subs = [x for x in res.get("submissions") or [] if isinstance(x, dict)]
        return _start_and_report(cl, aid, sub_ids + [str(x["id"]) for x in subs if x.get("id")], wait, {"imported": {
            "submissions": len(subs), "students": [x.get("studentName") for x in subs][:200], "unmatched": res.get("unmatched", 0)}})

    fids = params.get("file_ids") or []
    split = params.get("split")
    if split is not None and split not in ("per_file", "pages_per_student"):
        raise Invalid("split must be per_file or pages_per_student")
    imported: dict[str, Any] | None = None
    if fids and created and not split:
        split = "per_file"  # personal batch: one file per student unless it is one combined scan
    if fids and split:
        # 2) whole-class scan(s): split + roster match proposal; confirm at once only when every row matched
        pps = params.get("pages_per_student")
        if split == "pages_per_student" and (not isinstance(pps, int) or not 1 <= pps <= 50):
            raise Invalid("pages_per_student (1-50) is required with split pages_per_student")
        body: dict[str, Any] = {"assignmentId": aid, "files": [{k: v for k, v in e.items() if k != "studentName"}
                                                               for e in _upload_files(cl, fids, [])], "split": split}
        if split == "pages_per_student":
            body["pagesPerStudent"] = pps
        match_by = params.get("match_by") if params.get("match_by") in ("name_box", "filename") else None
        if not ai_grading_enabled() and (match_by == "name_box" or (match_by is None and created)):
            # Free: the name-box read is an AI call the plan can't make (it would 403 and leave every row unnamed), so the
            # student names come from the file names (and student_names) even when the model asked for the name box:
            # "the name is on each page" in the teacher's words made it ask (recheck 2026-11-02, rc-platform UX-EDU-6).
            match_by = "filename"
        elif match_by is None and created:
            match_by = "name_box"
        if match_by:
            body["matchBy"] = match_by
        prop = cl.bulk(body)
        draft = [d for d in prop.get("draft") or [] if isinstance(d, dict)]
        if split == "per_file":
            _apply_given_names(draft, params.get("student_names"))
        rows = proposal_rows(draft, prop.get("roster") or [])
        if not draft:
            raise Invalid("no pages found in those files")
        personal = bool(created) or bool(prop.get("personal"))
        if not prop.get("allMatched") and not personal:
            did = uuid.uuid4().hex
            (_drafts_dir() / f"{did}.json").write_text(json.dumps({"assignmentId": aid, "draft": draft,
                                                                  "roster": prop.get("roster") or []}))
            review = prop.get("cardMarkdown") or link("assignment", aid, "Open the assignment")
            return _ok(needsConfirmation=True, draft_id=did, matched=prop.get("matched"), unmatched=prop.get("unmatched"),
                       table=proposal_table(rows), rows=rows, roster=prop.get("roster") or [], assignment=review,
                       next=("Nothing is graded yet. Show the teacher this table and ask who the unmatched rows are "
                             "(and whether any row is a blank or spare page). Then call grade_submissions again with "
                             "this assignment_id, draft_id and assign {row: student id from roster} (null keeps the "
                             "name as read, for the teacher to link in Vixi AI) and skip [rows]. The teacher can also "
                             "open the assignment link and upload the scan there to match students on screen."))
        res = cl.bulk_confirm(aid, [{"studentId": d.get("studentId"), "studentName": d.get("studentName") or "",
                                     "pages": [{k: p[k] for k in ("blob", "w", "h", "questionIds") if k in p} for p in d["pages"]]}
                                    for d in draft])
        subs = [x for x in res.get("submissions") or [] if isinstance(x, dict)]
        sub_ids += [str(x["id"]) for x in subs if x.get("id")]
        imported = {"submissions": len(subs), "students": [x.get("studentName") for x in subs][:200], "unmatched": 0,
                    "matching": proposal_table(rows) if not personal else _names_table(rows)}
        if personal:
            imported["unnamed"] = sum(1 for d in draft if not (d.get("studentName") or "").strip())
    elif fids:
        # 3) one file per student, imported at once (unmatched files keep the name for the teacher to link)
        imp = cl.import_submissions({"assignmentId": aid, "files": _upload_files(cl, fids, params.get("student_names") or [])})
        subs = [x for x in imp.get("submissions") or [] if isinstance(x, dict)]
        sub_ids += [str(x["id"]) for x in subs if x.get("id")]
        unmatched = imp.get("unmatched")
        imported = {"submissions": len(subs), "students": [x.get("studentName") for x in subs][:200],
                    "unmatched": unmatched if isinstance(unmatched, int) else len(unmatched or [])}
    extra: dict[str, Any] = {"imported": imported} if imported is not None else {}
    if created:
        extra["created"] = created
    return _start_and_report(cl, aid, sub_ids, wait, extra, personal=bool(created))


# ---------------------------------------------------------------------- teacher: lms_grade (own Classroom / Canvas)
LMS_SCHEMA = {
    "name": "lms_grade",
    "description": (
        "Teacher: grade work handed in on their OWN Google Classroom or Canvas course (their own sign-in from "
        "Connections; no class setup in Vixi AI). Steps: list_courses → list_work (course_id) → import (course_id, "
        "work_id): pulls the turned-in submissions into a personal grading batch with the students' LMS names. The "
        "LMS has no answer key: pass questions (label, prompt_md, points, expected_md) and a rubric with import, or "
        "call action grade (assignment_id, questions, rubric) after agreeing them with the teacher; grading then "
        "starts. Paste the returned tavix-batch card. passback (assignment_id, submission_ids?) sends approved totals "
        "(+ feedback where the LMS takes comments) back to the LMS: ONLY after the teacher says they have reviewed "
        "and approved the grades in the card (set teacher_reviewed true); never pass back unreviewed AI grades. "
        "Unreviewed work is refused by Vixi AI (error not_reviewed). Errors lms_not_connected / lms_missing_scopes: "
        "show the teacher a Connect button: connectors(action='connect', id='google_classroom' or 'canvas')."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["list_courses", "list_work", "import", "grade", "passback"]},
            "provider": {"type": "string", "enum": ["classroom", "canvas"]},
            "course_id": {"type": "string", "maxLength": 200},
            "work_id": {"type": "string", "maxLength": 200, "description": "import: the coursework / assignment id from list_work."},
            "assignment_id": {"type": "string", "description": "grade / passback: the batch id import returned."},
            "questions": {"type": "array", "items": ASSIGNMENT_Q_SCHEMA, "maxItems": 100},
            "rubric": {"type": "array", "items": RUBRIC_SCHEMA, "maxItems": 400},
            "submission_ids": {"type": "array", "items": {"type": "string"}, "maxItems": 1000,
                               "description": "passback: only these (default: every reviewed submission)."},
            "teacher_reviewed": {"type": "boolean", "description": "passback: the teacher confirmed they reviewed and approved the grades."},
            "wait": {"type": "boolean", "description": "Wait for grading to finish (default true, up to ~90 s)."},
        },
        "required": ["action"],
    },
}


def _provider(params: dict[str, Any]) -> str:
    p = params.get("provider")
    if p not in ("classroom", "canvas"):
        raise Invalid("provider must be classroom (Google Classroom) or canvas")
    return p


def _lms_id(v: Any, where: str) -> str:
    s = _str(v, where, 200, required=True) or ""
    if not re.fullmatch(r"[A-Za-z0-9_.:~-]{1,200}", s):
        raise Invalid(f"{where} is not an LMS id (use the id from list_courses / list_work)")
    return s


def _set_questions(cl: Any, aid: str, params: dict[str, Any], kind: str = "written") -> dict[str, Any] | None:
    """Questions + rubric on an existing batch (POST /internal/edu/assignments {id, questions}, /rubric)."""
    if not params.get("questions"):
        if params.get("rubric"):
            raise Invalid("pass the questions together with the rubric (rubric items point at question ids)")
        return None
    questions = _parse_questions(params["questions"])
    warns: list[str] = []
    rubric = _parse_rubric(params.get("rubric"), questions, kind, warns)
    cl.save("assignments", {"id": aid, "questions": questions, "points": sum(q["points"] for q in questions)})
    if rubric:
        cl.save("rubric", {"assignmentId": aid, "items": rubric})
    return {"questions": len(questions), "points": sum(q["points"] for q in questions), "rubricItems": len(rubric), "warnings": warns}


@_guarded
def handle_lms(params: dict[str, Any], **kwargs: Any) -> str:
    action = params.get("action")
    cl = _cl()
    wait = params.get("wait") is not False
    if action == "list_courses":
        courses = cl.lms_courses(_provider(params))
        return _ok(courses=courses, next="Ask the teacher which course (or pick the one they named), then list_work.")
    if action == "list_work":
        work = cl.lms_work(_provider(params), _lms_id(params.get("course_id"), "course_id"))
        return _ok(work=work, next="Ask which assignment to grade (submissionCount = work handed in), then import it.")
    if action == "import":
        res = cl.lms_import(_provider(params), _lms_id(params.get("course_id"), "course_id"), _lms_id(params.get("work_id"), "work_id"))
        aid = str(res["id"])
        card = _card_md(res, "batch", str(res.get("title") or "Grading batch"))
        counts = res.get("counts") or {}
        imported = {"submissions": counts.get("submissions", 0), "lms": res.get("lms")}
        setq = _set_questions(cl, aid, params, res.get("kind") or "written")
        if not counts.get("submissions"):
            return _ok(id=aid, batch=card, imported=imported, next=(
                "Nothing was handed in on that assignment yet. Tell the teacher; put the `batch` card on its own line."))
        if setq is None and not res.get("questions"):
            return _ok(id=aid, batch=card, imported=imported, needsQuestions=True, next=(
                "Imported. The LMS has no answer key: write the questions (label, prompt_md, points, expected_md) and "
                "a rubric (from the teacher's key, or draft one from the assignment text and confirm it with the "
                "teacher), then call lms_grade action grade with this assignment_id, questions and rubric."))
        return _start_and_report(cl, aid, None, wait, {"imported": imported, "lms": True, **({"set": setq} if setq else {})}, personal=True)
    if action == "grade":
        aid = _id(params.get("assignment_id"))
        if not aid:
            raise Invalid("assignment_id is required (the batch import returned)")
        setq = _set_questions(cl, aid, params)
        return _start_and_report(cl, aid, None, wait, {"lms": True, **({"set": setq} if setq else {})}, personal=True)
    if action == "passback":
        aid = _id(params.get("assignment_id"))
        if not aid:
            raise Invalid("assignment_id is required")
        if params.get("teacher_reviewed") is not True:
            raise Invalid("only pass grades back after the teacher has reviewed and approved them in the batch card; "
                          "ask them, then call again with teacher_reviewed true")
        ids = [x for x in params.get("submission_ids") or [] if isinstance(x, str)]
        res = cl.passback(aid, ids or None)
        failed = [f for f in res.get("failed") or [] if isinstance(f, dict)]
        not_reviewed = sum(1 for f in failed if f.get("error") == "not_reviewed")
        nxt = f"Sent {res.get('sent', 0)} grade(s) to the LMS."
        if not_reviewed:
            nxt += f" {not_reviewed} not sent because the teacher hasn't approved them yet (review them in the card first)."
        if len(failed) > not_reviewed:
            nxt += f" {len(failed) - not_reviewed} failed: report the errors as given."
        return _ok(sent=res.get("sent", 0), failed=failed, next=nxt + " Quote only these numbers.")
    raise Invalid("action must be list_courses, list_work, import, grade or passback")


# ---------------------------------------------------------------------- teacher_doc
TEACHER_DOC_SCHEMA = {
    "name": "teacher_doc",
    "description": (
        "Teacher: package a teaching document you wrote (lesson_plan, worksheet, rubric, exit_ticket, differentiate "
        "= leveled versions of a text or task, parent_email, report_comments) as a polished PDF or Word file, or just "
        "validate it (format none). Write the full content in markdown (standards, objectives, timings, LaTeX math, "
        "tables). Returns `markdown` for the file card."),
    "parameters": {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": ["lesson_plan", "worksheet", "rubric", "exit_ticket", "differentiate", "parent_email", "report_comments"]},
            "title": {"type": "string", "maxLength": 200},
            "subtitle": {"type": "string", "maxLength": 200, "description": "Class, grade, period, date."},
            "markdown": {"type": "string", "description": "The document. " + _MD},
            "format": {"type": "string", "enum": ["pdf", "docx", "none"], "description": "Default pdf."},
            "name_box": {"type": "boolean", "description": "Student name box (worksheets/exit tickets: default on)."},
        },
        "required": ["kind", "title", "markdown"],
    },
}
_TEACHER_PDF_KIND = {"lesson_plan": "lesson", "worksheet": "worksheet", "exit_ticket": "worksheet"}
_TEACHER_TAG = {"rubric": "Rubric", "differentiate": "Differentiated", "parent_email": "Parent email",
                "report_comments": "Report comments"}


@_guarded
def handle_teacher_doc(params: dict[str, Any], **kwargs: Any) -> str:
    kind = params.get("kind")
    if kind not in TEACHER_DOC_SCHEMA["parameters"]["properties"]["kind"]["enum"]:
        raise Invalid("unknown kind")
    title = _str(params.get("title"), "title", 200, required=True)
    body = _str(params.get("markdown"), "markdown", 300_000, required=True)
    body, warns = _chem_upright(body, "markdown")
    warns = _math_balanced(body, "markdown") + warns
    fmt = params.get("format") or "pdf"
    if fmt == "none":
        return _ok(markdown=body, warnings=warns)
    if fmt == "docx":
        spec = {"format": "docx", "markdown": f"# {title}\n\n" + (f"*{params['subtitle']}*\n\n" if params.get("subtitle") else "") + body,
                "title": title}
        return _docx(title, spec, kwargs, warns)
    pk = _TEACHER_PDF_KIND.get(kind, "document")
    spec = {"kind": pk, "title": title, "markdown": files._resolve_md_images(body),
            "name_box": params.get("name_box", kind in ("worksheet", "exit_ticket"))}
    if params.get("subtitle"):
        spec["subtitle"] = params["subtitle"]
    if pk == "document":
        spec["tag"] = _TEACHER_TAG.get(kind, "Document")
    out = _out_path(title, "pdf")
    res = toolkit("pdf", spec, out, timeout=300)
    if res.get("ok") is False:
        return edu_client.dumps(res)
    sh = share(str(out), None, kwargs.get("session_id"))
    return _ok(path=str(out), markdown=sh.get("markdown"), warnings=warns,
               **({"share_error": sh.get("error")} if not sh.get("ok") else {}))


def _docx(title: str, spec: dict[str, Any], kwargs: dict[str, Any], warns: list[str]) -> str:
    out = _out_path(title, "docx")
    res = json.loads(files.handle_document({**spec, "output_path": str(out)}))
    if res.get("ok") is False:
        return edu_client.dumps(res)
    sh = share(str(out), None, kwargs.get("session_id"))
    return _ok(path=str(out), markdown=sh.get("markdown"), warnings=warns)


# ---------------------------------------------------------------------- audio_recap
AUDIO_SCHEMA = {
    "name": "audio_recap",
    "description": (
        "Turn a study topic into a short podcast-style audio recap to listen to on the go. Write the script yourself: "
        "style two_voice = a friendly host (A) and a curious student (B) trading short lines that explain, ask, recap "
        "and end with 3 quick self-test questions; narrator = one voice. Spoken text only: no markdown, say formulas in "
        "words ('x squared'). 3-8 minutes is ~450-1200 words. Returns `markdown` (the audio card)."),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "maxLength": 200},
            "style": {"type": "string", "enum": ["two_voice", "narrator"]},
            "script": {"type": "array", "maxItems": 200, "description": "Lines in order.",
                       "items": {"type": "object", "properties": {"speaker": {"type": "string", "enum": ["A", "B"]},
                                                                  "text": {"type": "string"}}, "required": ["speaker", "text"]}},
            "text": {"type": "string", "description": "narrator: the whole script as plain text (instead of script)."},
            "format": {"type": "string", "enum": ["mp3", "m4a", "ogg", "wav"]},
            "set_id": {"type": "string"},
        },
        "required": ["title"],
    },
}


@_guarded
def handle_audio(params: dict[str, Any], **kwargs: Any) -> str:
    title = _str(params.get("title"), "title", 200, required=True)
    style = params.get("style") or ("two_voice" if params.get("script") else "narrator")
    segs = params.get("script")
    if not segs:
        text = _str(params.get("text"), "text", 40_000, required=True)
        segs = [{"speaker": "A", "text": p.strip()} for p in re.split(r"\n\s*\n", text) if p.strip()]
    if not isinstance(segs, list) or not segs:
        raise Invalid("script (or text) is required")
    for i, s in enumerate(segs):
        if not isinstance(s, dict) or not isinstance(s.get("text"), str) or not s["text"].strip():
            raise Invalid(f"script[{i}] needs speaker and text")
        if style == "narrator":
            s["speaker"] = "A"
    if style == "two_voice" and len({str(s.get("speaker") or "A").upper() for s in segs}) < 2:
        raise Invalid("two_voice needs lines from both speakers A and B (or use style narrator)")
    fmt = params.get("format") or "mp3"
    if fmt not in ("mp3", "m4a", "ogg", "wav"):
        raise Invalid("format must be mp3, m4a, ogg or wav")
    out = _out_path(title, fmt)
    res = toolkit("audio", {"segments": segs}, out, timeout=900)
    if res.get("ok") is False:
        return edu_client.dumps(res)
    sh = share(str(out), f"{title}.{fmt}", kwargs.get("session_id"))
    return _ok(path=str(out), durationS=res.get("durationS"), markdown=sh.get("markdown"),
               **({"share_error": sh.get("error")} if not sh.get("ok") else {}))
