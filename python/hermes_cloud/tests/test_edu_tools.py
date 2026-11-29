"""Education tools (hermes_plugin/edu.py): validation, SymPy verification through the real files toolkit (when its
venv is installed: python/hermes_files/.venv or $HERMES_FILES_PYTHON), persistence through a fake control client,
the Markdown each tool hands back, and the prompt section snapshot."""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import edu, edu_client, edu_safety, files
from hermes_cloud.hermes_plugin.edu_client import EduError
import edu_fakes
from edu_fakes import ASSIGNMENT_ID, CLASS_ID, SET_ID, FakeEduClient, write_toolkit_wrapper

SNAP = Path(__file__).parent / "snapshots"


@pytest.fixture
def fake(monkeypatch, tmp_path):
    c = FakeEduClient()
    edu_client.set_client(c)
    monkeypatch.setattr(edu, "_features", (0.0, None))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    (tmp_path / "home" / "workspaces").mkdir(parents=True)
    monkeypatch.setenv("HERMES_EDU_POLL_S", "0")
    shared: list[dict] = []

    def fake_share(params, **kw):
        shared.append({"params": params, "kw": kw})
        name = Path(params["path"]).name
        return json.dumps({"ok": True, "id": "f_" + "a" * 20, "markdown": f"[{name}](hermes-file:f_{'a' * 20})"})
    monkeypatch.setattr(files, "handle_share", fake_share)
    c.shared = shared
    edu._SESSION_SET.clear()
    yield c
    edu._SESSION_SET.clear()
    edu_client.set_client(None)


@pytest.fixture
def toolkit(tmp_path, monkeypatch):
    exe = write_toolkit_wrapper(tmp_path)
    if exe is None:
        pytest.skip("hermes_files toolkit venv (sympy/matplotlib/weasyprint) not installed")
    monkeypatch.setenv("HERMES_FILES_BIN", str(exe))
    return exe


def call(handler, params, **kw):
    return json.loads(handler(params, **kw))


QUESTIONS = [
    {"kind": "mcq", "prompt_md": "$\\frac{d}{dx}x^3$?", "choices": [{"id": "a", "md": "$3x^2$"}, {"id": "b", "md": "$x^2$"}],
     "answer": "a", "explanation_md": "Power rule.", "topic": "power rule"},
    {"kind": "numeric", "prompt_md": "$\\int_0^3 x^2\\,dx$", "answer": 9, "check_expr": "integrate(x^2, (x, 0, 3))",
     "explanation_md": "$x^3/3$ from 0 to 3."},
    {"kind": "math", "prompt_md": "Differentiate $\\sin(x^2)$", "answer": "2x cos(x^2)", "check_expr": "\\frac{d}{dx}\\sin(x^2)",
     "explanation_md": "Chain rule."},
    {"kind": "truefalse", "prompt_md": "$e^0 = 1$", "answer": "true", "explanation_md": "Anything to the 0 is 1."},
    {"kind": "short", "prompt_md": "State the FTC.", "expected_md": "…", "points": 3},
    {"kind": "order", "prompt_md": "Order", "choices": ["1/2", "sqrt 2", "pi/2"], "answer": ["a", "b", "c"], "explanation_md": "."},
]


# ---------------------------------------------------------------------- make_quiz
def test_make_quiz_verifies_and_saves(fake, toolkit):
    r = call(edu.handle_quiz, {"title": "Derivatives quiz", "questions": QUESTIONS, "set_id": SET_ID, "timed_minutes": 20})
    assert r["ok"], r
    assert r["markdown"] == f"[Derivatives quiz](tavix-quiz:{r['id']})"
    assert r["verification"] == {"verified": 2, "checked": 0, "unverified": 0}
    kind, body = fake.calls[-1]
    assert kind == "save:quizzes" and body["setId"] == SET_ID and body["timeLimitSec"] == 1200 and body["mode"] == "practice"
    q = {x["id"]: x for x in body["questions"]}
    assert all("check_expr" not in x for x in body["questions"])  # not part of QuizQuestion
    assert q["q4"]["answer"] is True and q["q1"]["answer"] == "a" and q["q2"]["answer"] == 9
    assert q["q6"]["choices"][0] == {"id": "a", "md": "1/2"} and q["q6"]["answer"] == ["a", "b", "c"]
    assert r["points"] == 8


def test_make_quiz_rejects_wrong_key_and_saves_nothing(fake, toolkit):
    bad = [dict(QUESTIONS[1], answer=10), dict(QUESTIONS[2], answer="x cos(x^2)")]
    r = call(edu.handle_quiz, {"title": "T", "questions": bad})
    assert r["ok"] is False and r["error"]["code"] == "invalid"
    msg = r["error"]["message"]
    assert "q1: answer 10 but check_expr" in msg and "= 9" in msg and "q2: answer 'x cos(x^2)' is not equivalent" in msg
    assert not any(k == "save:quizzes" for k, _ in fake.calls)


def test_make_quiz_math_answer_must_be_app_readable(fake, toolkit):
    r = call(edu.handle_quiz, {"title": "T", "questions": [{"kind": "math", "prompt_md": "∫x", "answer": "\\int x\\,dx"}]})
    assert r["ok"] is False and "apps cannot read the answer" in r["error"]["message"]


def test_make_quiz_test_mode_link(fake, toolkit):
    r = call(edu.handle_quiz, {"title": "AP practice test", "mode": "test", "exam_format": "AP", "questions": QUESTIONS[:1]})
    assert r["ok"] and r["markdown"].startswith("[AP practice test](tavix-test:")
    body = fake.calls[-1][1]
    assert body["shuffle"] is True and body["examFormat"] == "AP"


@pytest.mark.parametrize("q, msg", [
    ({"kind": "mcq", "prompt_md": "x", "choices": [{"id": "a", "md": "1"}, {"id": "b", "md": "2"}], "answer": "z"}, "id of the correct choice"),
    ({"kind": "mcq", "prompt_md": "x", "choices": [{"id": "a", "md": "1"}], "answer": "a"}, "at least 2 choices"),
    ({"kind": "truefalse", "prompt_md": "x", "answer": "maybe"}, "true or false"),
    ({"kind": "short", "prompt_md": "x"}, "expected_md"),
    ({"kind": "order", "prompt_md": "x", "choices": ["a", "b"], "answer": ["a"]}, "every choice id exactly once"),
    ({"kind": "essay", "prompt_md": "x"}, "kind must be one of"),
    ({"kind": "fill", "prompt_md": ""}, "prompt_md is required"),
    ({"kind": "numeric", "prompt_md": "x", "answer": 1, "points": -1}, "points must be"),
])
def test_question_validation(fake, q, msg):
    r = call(edu.handle_quiz, {"title": "T", "questions": [q]})
    assert r["ok"] is False and msg in r["error"]["message"], r


def test_make_quiz_without_toolkit_saves_unverified(fake, monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_FILES_BIN", str(tmp_path / "missing"))
    r = call(edu.handle_quiz, {"title": "T", "questions": QUESTIONS[1:2]})
    assert r["ok"] and r["verification"]["unverified"] == 1
    assert any("could not be verified" in w for w in r["warnings"])


# ---------------------------------------------------------------------- flashcards / notes / plan
def test_make_flashcards(fake):
    cards = [{"front_md": "ATP?", "back_md": "Energy currency"}, {"front_md": "ATP?", "back_md": "dup"},
             {"kind": "cloze", "front_md": "Calvin cycle uses {{c1::RuBisCO}}"},
             {"kind": "basic", "front_md": "$E=mc^2$ means", "back_md": "mass–energy equivalence"}]
    r = call(edu.handle_flashcards, {"title": "Photosynthesis", "cards": cards, "set_id": SET_ID})
    assert r["ok"] and r["cards"] == 3 and r["markdown"].startswith("[Photosynthesis](tavix-deck:")
    assert any("duplicate" in w for w in r["warnings"])
    assert fake.calls[-1][1]["cards"][1] == {"kind": "cloze", "front_md": "Calvin cycle uses {{c1::RuBisCO}}", "back_md": ""}
    bad = call(edu.handle_flashcards, {"title": "x", "cards": [{"kind": "cloze", "front_md": "no cloze"}]})
    assert bad["ok"] is False and "{{c1::text}}" in bad["error"]["message"]


def test_make_flashcards_from_mistakes_two_phase(fake):
    r = call(edu.handle_flashcards, {"title": "Fix chain rule", "from_mistakes": True, "set_id": SET_ID})
    assert r["ok"] and r["mistakes"][0]["topic"] == "chain rule" and "call make_flashcards again" in r["next"]
    assert r["mistakes"][0] == {"questionId": "q3", "quizTitle": "Derivatives", "kind": "math", "prompt_md": "Differentiate $\\sin(x^2)$",
                                "response": "cos(x^2)", "expected": "2x cos(x^2)", "topic": "chain rule"}
    assert r["cards"][0]["front_md"] == "Chain rule?" and r["cards"][0]["lapses"] == 2 and r["topics"] == ["chain rule"]
    assert ("mistakes", {"setId": SET_ID, "classId": None, "limit": 40}) in fake.calls
    assert not any(k == "save:decks" for k, _ in fake.calls)
    fake.no_mistakes_route = True  # an older control without the route: fall back to asking the user
    r = call(edu.handle_flashcards, {"title": "x", "from_mistakes": True})
    assert r["ok"] and r["mistakes"] == [] and "ask the user" in r["next"]


def test_make_quiz_from_mistakes_two_phase(fake):
    r = call(edu.handle_quiz, {"title": "Review", "from_mistakes": True, "class_id": CLASS_ID})
    assert r["ok"] and r["mistakes"][0]["expected"] == "2x cos(x^2)" and "make_quiz again with questions" in r["next"]
    assert ("mistakes", {"setId": None, "classId": CLASS_ID, "limit": 40}) in fake.calls
    assert not any(k == "save:quizzes" for k, _ in fake.calls)
    r = call(edu.handle_quiz, {"title": "Review"})
    assert r["ok"] is False and "questions is required" in r["error"]["message"]


def test_export_pdf_by_id_loads_from_control(fake, monkeypatch):
    specs = []
    monkeypatch.setattr(edu, "toolkit", lambda op, spec, out=None, timeout=300: (specs.append(spec), out.write_bytes(b"%PDF-1"), {"ok": True, "pages": 1})[2])
    qid = fake.save("quizzes", {"title": "Unit quiz", "questions": [{"id": "q1", "kind": "truefalse", "prompt_md": "x", "answer": True}],
                                "timeLimitSec": 600, "hasKey": True})["id"]
    r = call(edu.handle_export, {"kind": "quiz", "id": qid, "answer_key": True})
    assert r["ok"] and specs[-1]["questions"][0]["answer"] is True and specs[-1]["meta"] == {"time_limit_min": 10}
    assert ("get:quizzes", {"id": qid, "key": True}) in fake.calls
    call(edu.handle_export, {"kind": "quiz", "id": qid})
    assert ("get:quizzes", {"id": qid, "key": False}) in fake.calls
    # models send the flag as a string (L6 real-model eval): "true" still prints the key, junk is an error
    fake.calls.clear()
    assert call(edu.handle_export, {"kind": "quiz", "id": qid, "answer_key": "true"})["ok"] and specs[-1]["answer_key"] is True
    assert ("get:quizzes", {"id": qid, "key": True}) in fake.calls
    assert "answer_key must be" in call(edu.handle_export, {"kind": "quiz", "id": qid, "answer_key": "maybe"})["error"]["message"]
    fake.objects[qid]["hasKey"] = False  # a student's copy: no key to print
    r = call(edu.handle_export, {"kind": "test", "id": qid, "answer_key": "only"})
    assert r["ok"] is False and "answer key" in r["error"]["message"]
    did = fake.save("decks", {"title": "Ions", "cards": [{"front_md": "Na+", "back_md": "sodium"}]})["id"]
    assert call(edu.handle_export, {"kind": "deck", "id": did})["ok"] and specs[-1]["cards"][0]["front_md"] == "Na+"
    nid = fake.save("notes", {"title": "Moles", "bodyMd": "$n=m/M$"})["id"]
    assert call(edu.handle_export, {"kind": "notes", "id": nid})["ok"] and specs[-1]["markdown"] == "$n=m/M$"
    r = call(edu.handle_export, {"kind": "notes", "id": "99999999-9999-4999-8999-999999999999"})
    assert r["ok"] is False and "no notes with id" in r["error"]["message"]


def test_make_notes_creates_set_when_missing(fake):
    r = call(edu.handle_notes, {"title": "Cell biology", "depth": "summary", "body_md": "# Cells\n$$x$$ and $y",
                                "citations": [{"sourceId": "src-1", "page": 3}]})
    assert r["ok"] and r["markdown"].startswith("[Cell biology](tavix-notes:")
    kinds = [k for k, _ in fake.calls]
    assert kinds == ["save:sets", "save:notes"]
    assert fake.calls[1][1]["setId"] == r["setId"] and fake.calls[1][1]["citations"] == [{"sourceId": "src-1", "page": 3}]
    assert any("odd number of $" in w for w in r["warnings"])


def test_study_plan_with_calendar(fake):
    items = [{"title": "Cards: derivatives", "activity": "cards", "minutes": 25, "at": "2026-10-18T17:00:00-04:00"},
             {"title": "Practice test", "activity": "test", "minutes": 60, "at": "2026-10-19T17:00:00-04:00"},
             {"title": "Notes", "activity": "notes", "minutes": 30, "at": "2026-10-18T09:00:00-04:00"}]
    r = call(edu.handle_plan, {"title": "Midterm plan", "items": items, "exam_at": "2026-10-20T09:00:00-04:00",
                               "minutes_per_day": 40, "calendar": True})
    assert r["ok"] and r["markdown"].startswith("[Midterm plan](tavix-plan:")
    saved = fake.calls[-1][1]["items"]
    assert [i["title"] for i in saved] == ["Notes", "Cards: derivatives", "Practice test"]  # sorted by time
    assert any("over minutes_per_day" in w for w in r["warnings"])
    assert r["calendar_events"][0]["end"] == "2026-10-18T09:30:00-04:00"
    bad = call(edu.handle_plan, {"title": "x", "items": [{"title": "a", "activity": "nap", "minutes": 10}]})
    assert bad["ok"] is False and "activity" in bad["error"]["message"]


# ---------------------------------------------------------------------- study sets + search
def test_study_set_create_extracts_pages(fake, monkeypatch, tmp_path):
    pdf = Path(os.environ["HERMES_HOME"]) / "workspaces" / "lecture.pdf"
    pdf.write_bytes(b"%PDF-1.4 fake")
    seen = []

    def fake_toolkit(args, timeout=300):
        seen.append(args)
        return {"ok": True, "kind": "pdf", "text": "--- page 1 ---\nIntro to limits\n--- page 2 ---\nSqueeze theorem\n"}
    monkeypatch.setattr(files, "run_toolkit", fake_toolkit)
    r = call(edu.handle_study_set, {"title": "Calc", "level": "college", "file_ids": ["lecture.pdf"],
                                    "texts": [{"title": "Lecture 2 transcript", "text": "Derivatives…", "ref": "https://youtu.be/x"}],
                                    "urls": ["https://www.youtube.com/watch?v=abc"]})
    assert r["ok"] and r["markdown"].startswith("[Calc](tavix-set:")
    assert seen[0][0] == "inspect" and "--max-images" in seen[0]
    srcs = [b for k, b in fake.calls if k == "source"]  # one POST /internal/edu/sets/:id/sources per source
    assert srcs[0]["pages"] == [{"page": 1, "text": "Intro to limits"}, {"page": 2, "text": "Squeeze theorem"}]
    assert srcs[1]["kind"] == "youtube" and srcs[1]["pages"] == [{"page": None, "text": "Derivatives…"}]
    assert srcs[0]["setId"] == r["id"] and r["sources"][0]["sourceId"] and r["sources"][0]["pages"] == 2
    assert "chunks" not in r["sources"][0] and "embedded" not in r["sources"][0]  # internal: invited "3 indexed sources"
    assert r["summary"] == "2 sources added: lecture.pdf (2 pages), Lecture 2 transcript (1 page)."
    assert any("YouTube is not fetched" in n for n in r["notes"])
    assert fake.calls[0][1]["level"] == "college"


def test_study_set_add_to_existing_and_errors(fake):
    r = call(edu.handle_study_set, {"title": "x", "set_id": SET_ID, "topic": "Photosynthesis"})
    assert r["ok"] and r["id"] == SET_ID and fake.calls[-1][0] == "source"
    r = call(edu.handle_study_set, {"title": "x", "file_ids": ["missing.pdf"]})
    assert r["ok"] is False and "no such file" in r["error"]["message"]


def test_sources_fit_control_limits():
    notes = []
    pages = [{"page": 0, "text": "x" * 450_000}] + [{"page": i, "text": "y"} for i in range(1, 2500)]
    out = edu.fit_pages(pages, "Big book", notes)
    assert [len(p["text"]) for p in out[:3]] == [200_000, 200_000, 50_000] and out[0]["page"] is None
    assert len(out) == 2000 and notes == ["Big book: only the first 2000 pages were indexed (size limit)"]


def test_split_pages():
    assert edu.split_pages("plain text") == [{"page": None, "text": "plain text"}]
    assert edu.split_pages("--- slide 3 ---\nA\n--- slide 4 ---\n\n") == [{"page": 3, "text": "A"}]


def test_study_search(fake):
    r = call(edu.handle_search, {"query": "chain rule", "set_id": SET_ID, "k": 1})
    assert r["ok"] and r["results"] == [{"ref": "S1", "sourceId": "src-1", "source": "Stewart Calculus.pdf", "page": 172,
                                         "score": 0.91, "text": "The derivative of x^n is n x^(n-1)."}]
    assert "(Source title, p. N)" in r["cite"]
    assert call(edu.handle_search, {"query": "x"})["error"]["code"] == "invalid"
    assert "query is required" in call(edu.handle_search, {"query": " ", "set_id": SET_ID})["error"]["message"]
    # the schema sends a plain topic straight to make_*; an empty search says not to search again (recheck 2026-11-02)
    assert "Not for a plain topic" in edu.SEARCH_SCHEMA["description"]
    fake.search = lambda *a, **k: []
    empty = call(edu.handle_search, {"query": "causes of the french revolution", "set_id": SET_ID})
    assert empty["ok"] and empty["results"] == [] and "do not search again" in empty["next"]


# ---------------------------------------------------------------------- graph / plot / solve_math / export / audio (real toolkit)
def test_graph_returns_fenced_block(fake, toolkit):
    spec = {"title": "a sin(bx)", "x": [-6, 6], "items": [{"kind": "fn", "expr": "y = \\frac{a}{2}\\sin(b x)"}],
            "sliders": [{"name": "a", "min": 0, "max": 4, "value": 2}, {"name": "b", "min": 1, "max": 3, "value": 1}]}
    r = call(edu.handle_graph, {"spec": spec})
    assert r["ok"], r
    assert r["markdown"].startswith("```graph\n{") and r["markdown"].endswith("\n```")
    body = json.loads(r["markdown"][len("```graph\n"):-4])
    assert body["items"][0]["expr"] == "((a)/(2)) sin (b x)" and body["version"] == 1
    bad = call(edu.handle_graph, {"spec": {"items": [{"kind": "fn", "expr": "2x + q"}]}})
    assert bad["ok"] is False and 'items[0].expr: Unknown variable "q"' in bad["error"]["message"]
    bad = call(edu.handle_graph, {"spec": {"items": [{"kind": "fn", "expr": "sin(x"}]}})
    assert "closing" in bad["error"]["message"]


def test_plot_shares_png(fake, toolkit):
    r = call(edu.handle_plot, {"spec": {"items": [{"kind": "fn", "expr": "x^2"}]}, "format": "png"}, session_id="s1")
    assert r["ok"], r
    assert Path(r["path"]).read_bytes()[:4] == b"\x89PNG"
    assert r["markdown"].endswith("(hermes-file:f_" + "a" * 20 + ")") and fake.shared[-1]["kw"]["session_id"] == "s1"


def test_solve_math(fake, toolkit):
    r = call(edu.handle_solve, {"expr": "x^2 - 5x + 6 = 0", "task": "solve"})
    assert r["ok"] and r["result"] == "x = 2, x = 3" and any("Discriminant" in s["title"] for s in r["steps"])
    r = call(edu.handle_solve, {"expr": "x^2", "task": "integrate", "lower": 0, "upper": 3})
    assert r["result"] == "9"
    r = call(edu.handle_solve, {"expr": "2(x+1)", "task": "check", "other": "2x+2"})
    assert r["equivalent"] is True


def test_export_pdf_quiz_by_id_and_chat(fake, toolkit):
    q = call(edu.handle_quiz, {"title": "Unit quiz", "questions": QUESTIONS})
    r = call(edu.handle_export, {"kind": "quiz", "id": q["id"], "answer_key": True, "subtitle": "Period 3"})
    assert r["ok"], r
    assert Path(r["path"]).read_bytes()[:5] == b"%PDF-" and r["pages"] >= 2 and r["markdown"]
    assert ("get:quizzes", {"id": q["id"], "key": True}) in fake.calls
    r = call(edu.handle_export, {"kind": "chat", "messages": [{"role": "user", "content": "What is $\\frac12$?"},
                                                              {"role": "assistant", "content": "One half."}]})
    assert r["ok"] and r["pages"] == 1
    r = call(edu.handle_export, {"kind": "chat"}, session_id="nope")
    assert r["ok"] is False and "pass messages" in r["error"]["message"]


def test_teacher_doc_pdf_and_none(fake, toolkit):
    r = call(edu.handle_teacher_doc, {"kind": "exit_ticket", "title": "Exit ticket", "markdown": "1. $\\frac{d}{dx}x^2$"})
    assert r["ok"] and r["path"].endswith(".pdf")
    r = call(edu.handle_teacher_doc, {"kind": "parent_email", "title": "Update", "markdown": "Dear family,", "format": "none"})
    assert r["ok"] and r["markdown"] == "Dear family,"


def test_audio_recap_validation(fake, monkeypatch):
    seen = {}

    def fake_toolkit(op, spec, out=None, timeout=300):
        seen.update(op=op, spec=spec, out=out)
        Path(out).write_bytes(b"ID3")
        return {"ok": True, "path": str(out), "durationS": 12.5}
    monkeypatch.setattr(edu, "toolkit", fake_toolkit)
    r = call(edu.handle_audio, {"title": "Cells recap", "style": "two_voice",
                                "script": [{"speaker": "A", "text": "Welcome!"}, {"speaker": "B", "text": "What is ATP?"}]})
    assert r["ok"] and seen["op"] == "audio" and str(seen["out"]).endswith(".mp3") and r["durationS"] == 12.5
    assert fake.shared[-1]["params"]["title"] == "Cells recap.mp3"
    r = call(edu.handle_audio, {"title": "x", "style": "two_voice", "script": [{"speaker": "A", "text": "hi"}]})
    assert r["ok"] is False and "both speakers" in r["error"]["message"]
    r = call(edu.handle_audio, {"title": "x", "text": "Para one.\n\nPara two."})
    assert r["ok"] and [s["speaker"] for s in seen["spec"]["segments"]] == ["A", "A"]


# ---------------------------------------------------------------------- teacher tools
def test_class_list_and_insights(fake):
    r = call(edu.handle_class_list, {"class_id": CLASS_ID})
    assert r["ok"] and r["classes"][0]["role"] == "student" and r["submissions"][0]["id"] == "sub-1"
    r = call(edu.handle_insights, {"class_id": CLASS_ID})
    assert r["ok"] and r["reteach"] == ["chain rule"]
    assert call(edu.handle_insights, {})["error"]["code"] == "invalid"


def test_assignment_create_written_with_rubric(fake):
    r = call(edu.handle_assignment, {
        "class_id": CLASS_ID, "title": "Quadratics HW", "kind": "written", "due_at": "2026-10-22T23:59:00Z",
        "questions": [{"prompt_md": "Solve $x^2-5x+6=0$", "points": 4, "expected_md": "x = 2, 3"},
                      {"prompt_md": "Graph it", "points": 2}],
        "rubric": [{"question_id": "q1", "label": "Sign error", "points": -1, "kind": "deduction"},
                   {"question_id": "q1", "label": "No check", "points": -0.5, "kind": "deduction"}]})
    assert r["ok"] and r["status"] == "draft" and r["markdown"].startswith("[Quadratics HW](tavix-assignment:")
    (k1, body), (k2, rub) = fake.calls[-2:]
    assert k1 == "save:assignments" and k2 == "save:rubric"
    assert "status" not in body and "rubric" not in body and body["points"] == 6 and body["dueAt"] == "2026-10-22T23:59:00+00:00"
    assert rub == {"assignmentId": r["id"], "items": [
        {"questionId": "q1", "label": "Sign error", "points": -1, "kind": "deduction", "description": ""},
        {"questionId": "q1", "label": "No check", "points": -0.5, "kind": "deduction", "description": ""}]}
    assert any("question 2: no rubric items" in w for w in r["warnings"])
    bad = call(edu.handle_assignment, {"class_id": CLASS_ID, "title": "x", "kind": "written",
                                       "questions": [{"prompt_md": "a", "points": 1}],
                                       "rubric": [{"question_id": "q1", "label": "x", "points": 1, "kind": "deduction"}]})
    assert bad["ok"] is False and "must be ≤ 0" in bad["error"]["message"]
    bad = call(edu.handle_assignment, {"class_id": CLASS_ID, "title": "x", "kind": "written",
                                       "questions": [{"prompt_md": "a", "points": 1}],
                                       "rubric": [{"question_id": "q9", "label": "x", "points": 1, "kind": "credit"}]})
    assert "is not one of the questions" in bad["error"]["message"]


def test_assignment_create_quiz_kind_verifies(fake, toolkit):
    r = call(edu.handle_assignment, {"class_id": CLASS_ID, "title": "Quiz 3", "kind": "quiz", "quiz_questions": QUESTIONS[:3]})
    assert r["ok"], r
    kinds = [k for k, _ in fake.calls]
    assert kinds[-2:] == ["save:quizzes", "save:assignments"]
    assert fake.calls[-1][1]["quizId"] and len(fake.calls[-1][1]["questions"]) == 3


def test_grade_submissions_imports_and_starts(fake):
    ws = Path(os.environ["HERMES_HOME"]) / "workspaces"
    for n in ("ada.pdf", "bob.jpg"):
        (ws / n).write_bytes(b"x")
    fake.job_status_after = 99  # still running after the (zero-length) wait
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "file_ids": ["ada.pdf", "bob.jpg"], "student_names": ["Ada L"]})
    assert r["ok"] and r["status"] == "running" and r["total"] == 2 and r["done"] == 1 and r["jobId"] in fake.jobs
    assert r["review"] == f"[HW 4](tavix-assignment:{ASSIGNMENT_ID})" and "still running" in r["next"]
    imp = next(b for k, b in fake.calls if k == "import")
    assert imp["files"][0] == {"blob": fake.blobs[0], "filename": "ada.pdf", "studentName": "Ada L"}
    assert imp["files"][1] == {"blob": fake.blobs[1], "filename": "bob.jpg"}
    grade = next(b for k, b in fake.calls if k == "grade")
    assert len(grade["submissionIds"]) == 2
    assert r["imported"] == {"submissions": 2, "students": ["Ada L", ""], "unmatched": 1}
    assert "approve and release" in r["next"] and "not linked to a student" in r["next"]
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "submission_ids": ["a", "b"], "wait": False})
    assert r["ok"] and "imported" not in r
    assert ("grade", {"assignmentId": ASSIGNMENT_ID, "submissionIds": ["a", "b"]}) in fake.calls


def test_grade_submissions_polls_and_summarizes(fake, monkeypatch):
    monkeypatch.setenv("HERMES_EDU_POLL_S", "5")
    monkeypatch.setenv("HERMES_EDU_POLL_INTERVAL_S", "0.01")
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "submission_ids": ["a", "b"]})
    assert r["ok"] and r["status"] == "done" and r["done"] == 2 and len(fake.job_polls) == 2
    assert r["summary"] == {"submissions": 2, "graded": 2, "averageScore": "7.5 / 10",
                            "mostAppliedRubricItems": ["Sign error (-1, Q q1): 2x"], "lowConfidence": 1, "needsHandGrading": 0}
    assert "Grading finished" in r["next"] and "1 grade(s) have low AI confidence" in r["next"]


def test_grade_submissions_poll_is_bounded(fake, monkeypatch):
    monkeypatch.setenv("HERMES_EDU_POLL_S", "0.2")
    monkeypatch.setenv("HERMES_EDU_POLL_INTERVAL_S", "0.05")
    fake.job_status_after = 10_000
    import time as _t
    t0 = _t.monotonic()
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID})
    assert _t.monotonic() - t0 < 2 and r["status"] == "running" and "summary" in r and r["summary"]["averageScore"] is None


def test_grade_submissions_whole_class_scan_proposal_then_confirm(fake):
    ws = Path(os.environ["HERMES_HOME"]) / "workspaces"
    (ws / "class.pdf").write_bytes(b"%PDF-")
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "file_ids": ["class.pdf"], "split": "pages_per_student"})
    assert r["ok"] is False and "pages_per_student" in r["error"]["message"]
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "file_ids": ["class.pdf"], "split": "pages_per_student", "pages_per_student": 1})
    assert r["ok"] and r["needsConfirmation"] and r["matched"] == 1 and r["unmatched"] == 1
    bulk = next(b for k, b in fake.calls if k == "bulk")
    assert bulk == {"assignmentId": ASSIGNMENT_ID, "files": [{"blob": fake.blobs[0], "filename": "class.pdf"}], "split": "pages_per_student", "pagesPerStudent": 1}
    assert "| 1 | 1 | Ada L | Ada Lovelace |" in r["table"] and "| 2 | 2 | B. ??? | **not matched** |" in r["table"]
    assert r["assignment"] == f"[HW 4](tavix-assignment:{ASSIGNMENT_ID})" and "draft_id" in r["next"]
    assert not any(k in ("grade", "bulk_confirm") for k, _ in fake.calls)
    did = r["draft_id"]
    bad = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "draft_id": did, "assign": {"2": "stu-zed"}})
    assert bad["ok"] is False and "not a student" in bad["error"]["message"]
    bad = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "draft_id": did, "assign": {"2": "stu-ada"}})
    assert bad["ok"] is False and "two rows" in bad["error"]["message"]
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "draft_id": did, "assign": {"2": "stu-bob"}})
    assert r["ok"] and r["imported"]["submissions"] == 2 and r["imported"]["students"] == ["Ada Lovelace", "Bob Builder"]
    conf = next(b for k, b in fake.calls if k == "bulk_confirm")
    assert [d["studentId"] for d in conf["draft"]] == ["stu-ada", "stu-bob"] and "url" not in conf["draft"][0]["pages"][0]
    grade = next(b for k, b in fake.calls if k == "grade")
    assert len(grade["submissionIds"]) == 2
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "draft_id": did})
    assert r["ok"] is False and "expired" in r["error"]["message"]


def test_grade_submissions_whole_class_scan_all_matched_autoconfirms(fake):
    ws = Path(os.environ["HERMES_HOME"]) / "workspaces"
    (ws / "class.pdf").write_bytes(b"%PDF-")
    fake.bulk_draft = [{"studentId": "stu-ada", "studentName": "Ada Lovelace", "matchedBy": "name_box", "readName": "Ada Lovelace",
                        "pages": [{"blob": "edu/p1.png", "w": 1, "h": 1, "questionIds": []}, {"blob": "edu/p2.png", "w": 1, "h": 1, "questionIds": []}]}]
    r = call(edu.handle_grade, {"assignment_id": ASSIGNMENT_ID, "file_ids": ["class.pdf"], "split": "pages_per_student", "pages_per_student": 2, "match_by": "name_box"})
    assert r["ok"] and "needsConfirmation" not in r and r["imported"]["submissions"] == 1 and r["status"] == "running"
    assert "| 1 | 1-2 | Ada Lovelace | Ada Lovelace |" in r["imported"]["matching"]
    assert next(b for k, b in fake.calls if k == "bulk")["matchBy"] == "name_box"


def test_control_errors_come_back_as_tool_errors(fake):
    fake.fail["save:decks"] = EduError("limit_reached", "Free plan: 50 generations a month", 402)
    r = call(edu.handle_flashcards, {"title": "x", "cards": [{"front_md": "a", "back_md": "b"}]})
    assert r == {"ok": False, "error": {"code": "limit_reached", "message": "Free plan: 50 generations a month"}}


# ---------------------------------------------------------------------- prompt section + schemas
def test_prompt_section_snapshot(fake):
    text = edu.section()(None)
    SNAP.mkdir(exist_ok=True)
    snap = SNAP / "edu_prompt.txt"
    if os.environ.get("UPDATE_SNAPSHOTS") or not snap.exists():
        snap.write_text(text, encoding="utf-8")
    assert text == snap.read_text(encoding="utf-8")
    assert len(text) <= 4000 and "Hermes" not in text
    assert f"Calculus I ({SET_ID})" in text
    # the how-to (modes, hint ladder, cards, LaTeX checks, grading) moved to the education/* leaves
    from hermes_cloud.hermes_plugin import skills
    t = skills.Tree(skills.shipped_root())
    leaves = " ".join(t.nodes[p].get("text") or t.nodes[p].get("body", "") for p in t.nodes if p.startswith("education"))
    for must in ("hint", "cram", "fabricate", "LaTeX", "check_expr", "tavix-quiz:"):
        assert must.lower() in leaves.lower(), must


def test_prompt_section_fails_soft(fake):
    fake.fail["context"] = EduError("agent_unavailable", "down")
    text = edu.section()(None)
    assert text == ""  # nothing account-specific to say; the leaves hold the rest


def test_schemas_are_well_formed():
    names = set()
    for name, schema, handler in edu.TOOLS:
        assert schema["name"] == name and schema["parameters"]["type"] == "object" and callable(handler)
        assert len(schema["description"]) > 80 and "Hermes" not in json.dumps(schema)
        for req in schema["parameters"].get("required", []):
            assert req in schema["parameters"]["properties"]
        names.add(name)
    assert len(names) == 17


def test_guard_hook_calls_agent(monkeypatch):
    seen = {}

    def fake_call(method, path, body=None, timeout=30.0):
        seen.update(method=method, path=path, body=body)
        return 200, {"action": "replace", "text": "Try the next step."}
    monkeypatch.setattr(edu.client, "call", fake_call)
    assert edu.guard_hook(response_text="x = 3", session_id="s1", turn_id="t1") == "Try the next step."
    assert seen == {"method": "POST", "path": "/edu/guard", "body": {"sessionId": "s1", "text": "x = 3", "turnId": "t1"}}
    monkeypatch.setattr(edu.client, "call", lambda *a, **k: (200, {"action": "pass"}))
    assert edu.guard_hook(response_text="hint", session_id="s1") is None

    def down(*a, **k):
        raise edu.client.AgentUnavailable("no socket")
    monkeypatch.setattr(edu.client, "call", down)
    assert edu.guard_hook(response_text="x", session_id="s1") is None
    assert edu.guard_hook(response_text="", session_id="s1") is None


def test_study_set_from_url(fake, monkeypatch):
    from hermes_cloud.hermes_plugin import net_safe

    def fake_fetch(url, **kw):
        if not url.startswith(("http://", "https://")):
            raise net_safe.UnsafeUrlError(f"{url!r} is not an http(s) URL")
        return net_safe.FetchResult(
            status=200,
            url=url,
            content_type="text/html",
            headers={"Content-Type": "text/html"},
            body=b"<h1>Mitosis</h1><p>Prophase</p>",
        )
    monkeypatch.setattr(net_safe, "fetch_url_safe", fake_fetch)
    seen = []

    def fake_toolkit(args, timeout=300):
        seen.append(Path(args[1]))
        assert seen[-1].read_bytes().startswith(b"<h1>")
        return {"ok": True, "kind": "html", "text": "Mitosis\nProphase"}
    monkeypatch.setattr(files, "run_toolkit", fake_toolkit)
    r = call(edu.handle_study_set, {"title": "Bio", "urls": ["https://example.org/mitosis", "ftp://x"]})
    assert r["ok"] is False and "not an http(s) URL" in r["error"]["message"]
    r = call(edu.handle_study_set, {"title": "Bio", "urls": ["https://example.org/mitosis"]})
    assert r["ok"] and fake.calls[-1][0] == "source" and fake.calls[-1][1]["kind"] == "url"
    assert not seen[-1].exists()  # the download is cleaned up


# ---------------------------------------------------------------------- school safety (plugin side)
@pytest.fixture
def safety(fake, monkeypatch):
    monkeypatch.setattr(edu, "_safety", (0.0, None))
    ctx = json.loads(json.dumps(edu_fakes.CONTEXT))
    monkeypatch.setattr(fake, "context", lambda: ctx)
    return ctx


def test_browsing_gate_absent_safety_allows_everything(safety):
    assert edu.pre_tool_call(tool_name="web_search", args={"query": "x"}) is None
    assert edu.pre_tool_call(tool_name="browser_exec", args={"code": 'new_tab("https://example.com")'}) is None


def test_under13_blocks_browsing_tools(safety, monkeypatch):
    safety["safety"] = {"schoolId": "s", "under13": True, "contentFilter": True, "browsing": False}
    for tool, args in (("web_search", {"query": "x"}), ("web_extract", {"urls": ["https://a.b"]}),
                       ("browser_exec", {"code": 'new_tab("https://a.b")'}), ("browser_cdp", {"method": "Page.navigate"}), ("x_search", {}),
                       ("study_set_create", {"title": "t", "urls": ["https://a.b"]}),
                       ("vision_analyze", {"image_url": "https://a.b/c.png", "question": "?"}),
                       ("user_browser_navigate", {"url": "https://a.b"}), ("user_browser_open", {})):
        r = edu.pre_tool_call(tool_name=tool, args=args)
        assert r and r["action"] == "block" and "Web browsing is turned off for this student account by the school." in r["message"], tool
    for tool, args in (("make_quiz", {}), ("study_set_create", {"title": "t", "texts": []}),
                       ("vision_analyze", {"image_url": "/workspace/a.png"}), ("read_file", {"path": "a"})):
        assert edu.pre_tool_call(tool_name=tool, args=args) is None, tool
    # the control read is cached; a later failure keeps the last known (closed) value
    edu._safety = (0.0, edu._safety[1])
    def down():
        raise EduError("agent_unavailable", "down")
    monkeypatch.setattr(edu_client.get(), "context", down)
    assert edu.pre_tool_call(tool_name="web_search", args={})["action"] == "block"


def test_prompt_section_states_the_safety_rules(safety):
    assert "School safety" not in edu.section()(None)
    safety["safety"] = {"schoolId": "s", "under13": True, "contentFilter": True, "browsing": False}
    text = edu.section()(None)
    assert "school-safe and age-appropriate" in text and "under 13" in text and "browsing: OFF" in text
    assert len(text) <= 4600 and "Hermes" not in text


def test_guard_hook_under13_fails_closed(safety, monkeypatch):
    def down(*a, **k):
        raise edu.client.AgentUnavailable("no socket")
    monkeypatch.setattr(edu.client, "call", down)
    edu.section()(None)  # learns the (unrestricted) safety
    assert edu.guard_hook(response_text="hello", session_id="s1") is None
    safety["safety"] = {"schoolId": "s", "under13": True, "contentFilter": True, "browsing": False}
    edu.section()(None)
    assert edu.guard_hook(response_text="hello", session_id="s1") == edu_safety.SAFE_FALLBACK
    monkeypatch.setattr(edu.client, "call", lambda *a, **k: (500, {}))
    assert edu.guard_hook(response_text="hello", session_id="s1") == edu_safety.SAFE_FALLBACK


# ---------------------------------------------------------------------- personal grading batches + LMS (§2.9)
BATCH_QS = [{"prompt_md": "Solve $x^2-5x+6=0$", "points": 4, "expected_md": "x = 2, 3"}]
BATCH_RUBRIC = [{"question_id": "q1", "label": "Sign error", "points": -1, "kind": "deduction"}]


def test_grade_personal_batch_end_to_end(fake):
    ws = Path(os.environ["HERMES_HOME"]) / "workspaces"
    (ws / "stack.pdf").write_bytes(b"%PDF-")
    r = call(edu.handle_grade, {"title": "Quadratics quiz", "questions": BATCH_QS, "rubric": BATCH_RUBRIC,
                                "file_ids": ["stack.pdf"], "split": "pages_per_student", "pages_per_student": 1})
    assert r["ok"], r
    calls = [c for c in fake.calls if c[0] != "context"]  # context: the aiGrading plan check (cached 60 s)
    kinds = [k for k, _ in calls]
    assert kinds[:5] == ["save:assignments", "save:rubric", "blob", "bulk", "bulk_confirm"] and "grade" in kinds
    created = calls[0][1]
    assert "classId" not in created and created["kind"] == "written" and created["points"] == 4
    aid = r["created"]["batch"].split("tavix-batch:")[1].rstrip(")")
    assert aid in fake.personal and calls[1][1]["assignmentId"] == aid
    bulk = next(b for k, b in fake.calls if k == "bulk")
    assert bulk["matchBy"] == "name_box" and bulk["assignmentId"] == aid
    conf = next(b for k, b in fake.calls if k == "bulk_confirm")
    assert [d["studentName"] for d in conf["draft"]] == ["Ada L", ""] and all(d["studentId"] is None for d in conf["draft"])
    assert "needsConfirmation" not in r and r["review"] == f"[Batch](tavix-batch:{aid})"
    assert r["imported"]["unnamed"] == 1 and "| 1 | 1 | Ada L |" in r["imported"]["matching"]
    assert "personal batch" in r["next"] and "fills the names" in r["next"] and "release" not in r["next"]


def test_grade_personal_batch_per_file_by_default_and_errors(fake):
    ws = Path(os.environ["HERMES_HOME"]) / "workspaces"
    (ws / "ada.jpg").write_bytes(b"x")
    r = call(edu.handle_grade, {"title": "HW", "questions": BATCH_QS, "file_ids": ["ada.jpg"]})
    assert r["ok"] and next(b for k, b in fake.calls if k == "bulk")["split"] == "per_file"
    assert call(edu.handle_grade, {"title": "HW", "questions": BATCH_QS})["error"]["message"].startswith("attach")
    r = call(edu.handle_grade, {"title": "HW", "file_ids": ["ada.jpg"]})
    assert r["ok"] is False and "questions are required" in r["error"]["message"]
    r = call(edu.handle_grade, {"draft_id": "a" * 32})
    assert r["ok"] is False and "assignment_id is required" in r["error"]["message"]


def test_lms_grade_import_then_passback(fake):
    r = call(edu.handle_lms, {"action": "list_courses", "provider": "classroom"})
    assert r["ok"] and r["courses"][0]["id"] == "c-101"
    r = call(edu.handle_lms, {"action": "list_work", "provider": "classroom", "course_id": "c-101"})
    assert r["work"][0]["submissionCount"] == 2
    r = call(edu.handle_lms, {"action": "import", "provider": "classroom", "course_id": "c-101", "work_id": "cw-7"})
    assert r["ok"] and r["needsQuestions"] and r["batch"].startswith("[Quadratics HW](tavix-batch:")
    aid = r["id"]
    assert not any(k == "grade" for k, _ in fake.calls)
    r = call(edu.handle_lms, {"action": "grade", "assignment_id": aid, "questions": BATCH_QS, "rubric": BATCH_RUBRIC})
    assert r["ok"] and r["review"] == f"[Batch](tavix-batch:{aid})" and "lms_grade passback" in r["next"]
    upd = next(b for k, b in fake.calls if k == "save:assignments")
    assert upd == {"id": aid, "questions": [{"id": "q1", "label": "1", "prompt_md": "Solve $x^2-5x+6=0$", "points": 4,
                                            "expected_md": "x = 2, 3"}], "points": 4}
    bad = call(edu.handle_lms, {"action": "passback", "assignment_id": aid})
    assert bad["ok"] is False and "teacher_reviewed" in bad["error"]["message"] and not fake.passbacks
    r = call(edu.handle_lms, {"action": "passback", "assignment_id": aid, "teacher_reviewed": True})
    assert r["ok"] and r["sent"] == 1 and fake.passbacks == [{"assignmentId": aid, "submissionIds": None}]
    assert "1 not sent" in r["next"]
    # import with questions grades at once
    r = call(edu.handle_lms, {"action": "import", "provider": "canvas", "course_id": "c-101", "work_id": "cw-7",
                              "questions": BATCH_QS})
    assert r["ok"] and "jobId" in r and r["imported"]["lms"]["origin"] == "lms"
    assert call(edu.handle_lms, {"action": "list_work", "provider": "moodle", "course_id": "x"})["error"]["code"] == "invalid"
    assert call(edu.handle_lms, {"action": "list_work", "provider": "canvas", "course_id": "../x"})["error"]["code"] == "invalid"


def test_lms_errors_pass_through(fake):
    fake.fail["lms_courses"] = EduError("lms_not_connected", "Connect Google Classroom in Connections", 409)
    r = call(edu.handle_lms, {"action": "list_courses", "provider": "classroom"})
    assert r == {"ok": False, "error": {"code": "lms_not_connected", "message": "Connect Google Classroom in Connections"}}


class _Reg:
    def __init__(self, check_fn_ok: bool = True) -> None:
        self.tools: dict[str, dict] = {}
        self.ok = check_fn_ok

    def register_tool(self, name, toolset, schema, handler, **kw):
        if "check_fn" in kw and not self.ok:
            raise TypeError("unexpected keyword argument 'check_fn'")
        self.tools[name] = kw

    def register_hook(self, *a, **k):
        pass


def test_class_tools_hidden_when_classes_off(fake):
    reg = _Reg()
    edu.register(reg)
    assert set(reg.tools) >= {"grade_submissions", "lms_grade", "teacher_doc", "make_quiz", "export_pdf"}
    checks = {n: kw["check_fn"] for n, kw in reg.tools.items() if "check_fn" in kw}
    assert set(checks) == {"class_list", "class_insights", "assignment_create"}
    assert all(f() for f in checks.values())  # an older control (no features) keeps them
    fake.features = {"classes": False}
    edu._features = (0.0, None)
    assert not any(f() for f in checks.values())
    r = call(edu.handle_class_list, {})
    assert r["ok"] is False and r["error"]["code"] == "classes_off" and "contact sales" in r["error"]["message"]
    assert call(edu.handle_assignment, {"class_id": CLASS_ID, "title": "x", "kind": "written"})["error"]["code"] == "classes_off"
    text = edu.section()(None)
    assert "School classes" not in text and len(text) <= 4000
    fake.features = {"classes": True}
    assert "School classes are on for this account" in edu.section()(None)
    reg = _Reg(check_fn_ok=False)  # gateways without check_fn still register everything
    edu.register(reg)
    assert "class_list" in reg.tools




def test_grading_plan_gate_upgrade_card(fake):
    """Free plan (context features.aiGrading false): the batch is built and imported for grading by hand, AI grading
    is not started, and the result is ok with the batch card (its upgrade strip): never a dead end or a menu path."""
    ws = Path(os.environ["HERMES_HOME"]) / "workspaces"
    (ws / "ada.jpg").write_bytes(b"x")
    (ws / "ben.jpg").write_bytes(b"x")
    fake.features = {"classes": False, "aiGrading": False}
    edu._features = (0.0, None)
    r = call(edu.handle_grade, {"title": "HW", "questions": BATCH_QS, "file_ids": ["ada.jpg", "ben.jpg"]})
    kinds = [k for k, _ in fake.calls]
    assert r["ok"] is True and r["status"] == "saved" and r["aiGrading"] is False and r["upgrade"] == {"feature": "aiGrading"}
    assert "tavix-batch:" in r["review"] and "save:assignments" in kinds and "grade" not in kinds
    assert r["imported"]["submissions"] == 2 and "own line" in r["next"]
    # Free: names come from the file names (the name-box read is an AI call the plan can't make).
    assert [b["matchBy"] for k, b in fake.calls if k == "bulk"] == ["filename"]
    assert r["imported"]["unnamed"] == 1 and "fills the names in the card" in r["next"]
    flat = json.dumps(r)
    assert "/app/billing" not in flat and "Settings" not in flat and "Plan & billing" not in flat
    # Stale cache (plan changed): control's 403 on grade → the same saved shape.
    fake.features = {"classes": False, "aiGrading": True}
    edu._features = (0.0, None)
    fake.fail["grade"] = EduError("upgrade_required", "Grading student work with Vixi is on Plus and Pro.", 403)
    r = call(edu.handle_grade, {"title": "HW", "questions": BATCH_QS, "file_ids": ["ada.jpg"]})
    assert r["ok"] is True and r["status"] == "saved" and r["aiGrading"] is False and "tavix-batch:" in r["review"]
    assert "/app/billing" not in json.dumps(r) and "Settings" not in json.dumps(r)
    # The prompt section says it up front.
    fake.features = {"classes": False, "aiGrading": False}
    assert "AI grading is not on this user's plan" in edu.section()(None)


def test_free_grading_asked_for_the_name_box_uses_file_names_and_given_names(fake):
    """Recheck 2026-11-02 (rc-platform UX-EDU-6): the teacher said "the name is on each page", the model asked for match_by
    name_box and gave student_names; on Free that left both rows unnamed ("fill in the names in the card"). The name box is
    an AI read the plan can't make: file names, and the names the caller gave win."""
    ws = Path(os.environ["HERMES_HOME"]) / "workspaces"
    (ws / "ada.jpg").write_bytes(b"x")
    (ws / "ben.jpg").write_bytes(b"x")
    fake.features = {"classes": False, "aiGrading": False}
    edu._features = (0.0, None)
    r = call(edu.handle_grade, {"title": "HW", "questions": BATCH_QS, "file_ids": ["ada.jpg", "ben.jpg"], "match_by": "name_box",
                                "student_names": ["Ada Lovelace", "Ben Kim"]})
    assert r["ok"] is True and r["aiGrading"] is False and "grade" not in [k for k, _ in fake.calls]
    assert [b["matchBy"] for k, b in fake.calls if k == "bulk"] == ["filename"]
    conf = next(b for k, b in fake.calls if k == "bulk_confirm")
    assert [d["studentName"] for d in conf["draft"]] == ["Ada Lovelace", "Ben Kim"]
    assert "unnamed" not in r["imported"] or r["imported"]["unnamed"] == 0
    assert "no scores" in r["next"] and "roughly like this" in r["next"]
    # Paid: the name box stays what the model asked for.
    fake.features = {"classes": False, "aiGrading": True}
    edu._features = (0.0, None)
    fake.calls.clear()
    call(edu.handle_grade, {"title": "HW", "questions": BATCH_QS, "file_ids": ["ada.jpg", "ben.jpg"], "match_by": "name_box"})
    assert [b["matchBy"] for k, b in fake.calls if k == "bulk"] == ["name_box"]


def test_grading_off_line_is_for_teachers_only():
    """Every Free account has aiGrading false: only a teacher signal (role teacher/school or a teacher class) adds the
    grading line, so a plain account or a student keeps a lean (or empty) section."""
    free = {"classes": False, "aiGrading": False}
    assert edu.render_section({"sets": [], "classes": [], "profile": {"role": None}, "features": free}) == ""
    student = edu.render_section({"sets": [], "classes": [{"id": "c", "name": "Bio", "role": "student"}],
                                  "profile": {"role": "student"}, "features": free})
    assert "AI grading" not in student and "grade_submissions" not in student
    for ctx in ({"profile": {"role": "teacher"}}, {"profile": {"role": None}, "classes": [{"id": "c", "name": "P", "role": "teacher"}]}):
        assert "AI grading is not on this user's plan" in edu.render_section({"sets": [], "classes": [], **ctx, "features": free})


# ---------------------------------------------------------------------- fix spec edu-agent-cards
def test_card_next_says_own_line(fake, monkeypatch):
    """Every result that hands back card markdown tells the model to put it on its own line (A4)."""
    monkeypatch.setattr(edu, "toolkit", lambda *a, **k: {"ok": True, "results": []})
    results = [
        call(edu.handle_study_set, {"title": "Bio", "topic": "Photosynthesis"}),
        call(edu.handle_notes, {"title": "Bio notes", "body_md": "# Light", "depth": "summary"}),
        call(edu.handle_flashcards, {"title": "Bio deck", "cards": [{"front_md": "ATP?", "back_md": "Energy"}]}),
        call(edu.handle_quiz, {"title": "Bio quiz", "questions": [
            {"kind": "truefalse", "prompt_md": "Plants make sugar.", "answer": True, "explanation_md": "Yes."}]}),
        call(edu.handle_plan, {"title": "Plan", "items": [{"title": "Read", "activity": "notes", "minutes": 30}]}),
    ]
    for r in results:
        assert r["ok"] and r["markdown"] and "own line" in r["next"], r
    assert "Which" not in results[0]["next"] and "Turn into" in results[0]["next"]


def test_question_and_card_aliases():
    q, _, warns = edu.validate_question({"kind": "mcq", "question": "Which gas?", "choices": ["CO2", "O2"],
                                         "answer": "CO2", "explanation": "Plants take in CO2."}, 7)
    assert q["prompt_md"] == "Which gas?" and q["answer"] == "a" and q["explanation_md"] == "Plants take in CO2."
    assert q["choices"] == [{"id": "a", "md": "CO2"}, {"id": "b", "md": "O2"}]
    assert "questions[7]: used question for prompt_md" in warns
    with pytest.raises(edu.Invalid, match=r"questions\[7\]\.prompt_md is required"):
        edu.validate_question({"kind": "truefalse", "answer": True}, 7)
    w: list[str] = []
    c = edu.validate_card({"front": "ATP?", "back": "Energy currency"}, 5, w)
    assert c["front_md"] == "ATP?" and c["back_md"] == "Energy currency" and w == [
        "cards[5]: used front for front_md", "cards[5]: used back for back_md"]
    assert edu.validate_card({"term": "ATP", "definition": "Energy"}, 0)["back_md"] == "Energy"
    with pytest.raises(edu.Invalid, match=r"cards\[5\]\.front_md is required"):
        edu.validate_card({"back": "x"}, 5)
    assert "required" not in edu.QUESTION_SCHEMA and edu.CARD_SCHEMA["required"] == []


def test_eager_names_by_profile(fake, monkeypatch):
    import ast

    assert edu.eager_names(None) == ()
    assert edu.eager_names({"profile": {"role": None}, "sets": [], "classes": []}) == ()
    assert edu.eager_names({"profile": {"role": "student"}}) == edu.STUDENT_EAGER
    assert edu.eager_names({"profile": {"role": "guardian"}}) == edu.STUDENT_EAGER
    assert edu.eager_names({"profile": {"role": None}, "sets": [{"id": "x"}]}) == edu.STUDENT_EAGER
    assert edu.eager_names({"profile": {"role": "teacher"}}) == edu.TEACHER_EAGER
    assert edu.eager_names({"classes": [{"role": "teacher"}]}) == edu.TEACHER_EAGER
    both = edu.eager_names({"profile": {"role": "teacher"}, "sets": [{"id": "x"}]})
    assert set(both) == set(edu.TEACHER_EAGER) | set(edu.STUDENT_EAGER) and len(both) == len(set(both))
    # register: the context decides; a failing context reads the last known eager.json; registration never fails.
    made: list[str] = []
    # Patch the one seam edu uses (eager.apply or files.keep_eager, whichever is merged), so either merge order passes.
    monkeypatch.setattr(edu, "_make_eager", made.extend)
    fake.profile = {"role": "student", "level": None}
    edu.register(_Reg())
    assert set(edu.STUDENT_EAGER) | set(edu.TEACHER_EAGER) == set(made)  # CONTEXT also has a teacher class: the union
    saved = Path(os.environ["HERMES_HOME"]) / "edu" / "eager.json"
    assert json.loads(saved.read_text())["profile"]["role"] == "student"
    made.clear()
    fake.fail["context"] = EduError("agent_unavailable", "down")
    edu.register(_Reg())
    assert set(edu.STUDENT_EAGER) <= set(made)
    saved.unlink()
    made.clear()
    edu.register(_Reg())
    assert made == []
    # A name in tools.tool_search.defer stays deferred even when core: none of ours may be there.
    src = (Path(__file__).resolve().parents[3] / "images/hermes-user/rootfs/opt/hermes-cloud/config_init.py").read_text()
    deferred = next(ast.literal_eval(n.value) for n in ast.parse(src).body
                    if isinstance(n, ast.Assign) and any(getattr(t, "id", None) == "DEFERRED_TOOLS" for t in n.targets))
    assert not (set(edu.STUDENT_EAGER) | set(edu.TEACHER_EAGER)) & set(deferred)


def test_chat_set_defaults(fake, monkeypatch):
    monkeypatch.setattr(edu, "toolkit", lambda *a, **k: {"ok": True, "results": []})
    tf = [{"kind": "truefalse", "prompt_md": "Plants make sugar.", "answer": True, "explanation_md": "Yes."}]
    item = [{"title": "Read", "activity": "notes", "minutes": 30}]
    sid = call(edu.handle_study_set, {"title": "Photosynthesis", "topic": "Photosynthesis"}, session_id="S")["id"]
    plan = call(edu.handle_plan, {"title": "Plan", "items": item}, session_id="S")
    quiz = call(edu.handle_quiz, {"title": "Q", "questions": tf}, session_id="S")
    sets_before = sum(1 for k, _ in fake.calls if k == "save:sets")
    notes = call(edu.handle_notes, {"title": "N", "body_md": "x", "depth": "summary"}, session_id="S")
    assert plan["setId"] == quiz["setId"] == notes["setId"] == sid and plan["set"] == "Photosynthesis"
    assert sum(1 for k, _ in fake.calls if k == "save:sets") == sets_before  # notes made no new set
    assert fake.objects[plan["id"]]["setId"] == sid
    # "none" keeps a quiz out of any set; another chat has no default; a bad id is a fixable error
    assert call(edu.handle_quiz, {"title": "Q", "questions": tf, "set_id": "none"}, session_id="S")["setId"] is None
    assert call(edu.handle_quiz, {"title": "Q", "questions": tf}, session_id="T")["setId"] is None
    assert call(edu.handle_quiz, {"title": "Q", "questions": tf, "set_id": "nope"}, session_id="S")["error"]["code"] == "invalid"
    # memory miss (gateway restart): the last tavix-set link in the session's messages, tool rows included
    edu._SESSION_SET.clear()
    other = "99999999-9999-4999-8999-999999999999"
    seen_roles = []

    def msgs(session, roles=("user", "assistant")):
        seen_roles.append(roles)
        return [{"role": "tool", "content": json.dumps({"markdown": f"[Old](tavix-set:{SET_ID})"})},
                {"role": "assistant", "content": f"Done.\n\n[Cells](tavix-set:{other})"}]
    monkeypatch.setattr(edu, "_session_messages", msgs)
    r = call(edu.handle_plan, {"title": "P", "items": item}, session_id="R")
    assert r["setId"] == other and r["set"] == "Cells" and "tool" in seen_roles[0]
    # a remembered set that was deleted (control not_found): forgotten and retried once without it
    orig = fake.save

    def save(kind, body):
        if kind == "plans" and body.get("setId"):
            raise EduError("not_found", "Study set not found", 404)
        return orig(kind, body)
    monkeypatch.setattr(fake, "save", save)
    r = call(edu.handle_plan, {"title": "P", "items": item}, session_id="R")
    assert r["ok"] and r["setId"] is None and "R" not in edu._SESSION_SET


def test_prompt_section_names_role_and_grading_gate(fake):
    fake.profile = {"role": "teacher", "level": None}
    fake.features = {"classes": False, "aiGrading": False}
    text = edu.section()(None)
    assert "This user is a teacher on Vixi AI for Education." in text
    assert "still call grade_submissions" in text and "/app/billing" not in text and len(text) <= 3900
    fake.features = {"classes": False, "aiGrading": True}
    assert "AI grading is not on" not in edu.section()(None)

# ---------------------------------------------------------------------- chemistry upright, bare question labels
def test_chem_upright_rewrites_chemistry_written_as_math():
    md, warns = edu._chem_upright("Photosynthesis: $6CO_2 + 6H_2O \\rightarrow C_6H_{12}O_6 + 6O_2$.", "q.prompt_md")
    assert md == "Photosynthesis: $\\ce{6CO2 + 6H2O -> C6H12O6 + 6O2}$."
    assert len(warns) == 1 and warns[0].startswith("q.prompt_md: wrote 6CO_2") and "use \\ce{} for chemistry" in warns[0]
    assert edu._chem_upright("$6CO_2 + 6H_2O$")[0] == "$\\ce{6CO2 + 6H2O}$"
    assert edu._chem_upright("$$SO_4^{2-} + Ca(OH)_2$$")[0] == "$$\\ce{SO4^{2-} + Ca(OH)2}$$"
    assert edu._chem_upright("$H^+ + OH^- \\rightleftharpoons H_2O$")[0] == "$\\ce{H^{+} + OH^{-} <=> H2O}$"
    assert edu._chem_upright("$NaCl\\text{(aq)}$")[0] == "$\\ce{NaCl(aq)}$"
    assert edu._chem_upright("$Na^+ + Cl^- \\to NaCl$")[0] == "$\\ce{Na^{+} + Cl^{-} -> NaCl}$"
    assert edu._chem_upright("$CH_4$")[0] == "$\\ce{CH4}$"
    assert edu._chem_upright("$Fe + S \\to FeS$")[0] == "$\\ce{Fe + S -> FeS}$"
    assert edu._chem_upright("$2H_2 + O_2 = 2H_2O$")[0] == "$\\ce{2H2 + O2 = 2H2O}$"


@pytest.mark.parametrize("src", [
    "$P_1V_1 = P_2V_2$", "$H_0$", "$x_2 + y_2$", "$BC$", "$AB_2$", "$T_2 - T_1$", "$C_1$", "$K_a$", "$N_A$", "$S_n$",
    "$P = IV$", "$Na^+$", "$O_2$", "$E = mc^2$", "$\\ce{H2O}$", "`$CO_2 + H_2O$`", "costs \\$5 and $CO$",
    "$S_2 = S_3$", "$V_2 = 2V_3$", "$H_2 = H_3$", "$P_2 = P_3$", "$F_2 = 2F_3$",
    "$V \\to W$", "$U \\to V$", "$H \\to K$", "$S_2 \\to S_3$", "$P_2 \\to P_3$", "$2BC$", "$2PV$", "$3BC + 2CB$",
    "$BC \\to CB$", "$P_2V_2$", "$P_2V_2 = P_3V_3$", "$2V \\to 3W$",
])
def test_chem_upright_leaves_math_alone(src):
    assert edu._chem_upright(src) == (src, [])


def test_make_quiz_chem_display_fields_only(fake, monkeypatch):
    q, _chk, warns = edu.validate_question({
        "kind": "mcq", "prompt_md": "Balance $CH_4 + 2O_2 \\rightarrow CO_2 + 2H_2O$", "explanation_md": "Water is $H_2O$.",
        "choices": [{"id": "a", "md": "$CO_2$"}, {"id": "b", "md": "$x_2$"}], "answer": "a"}, 0)
    assert q["prompt_md"] == "Balance $\\ce{CH4 + 2O2 -> CO2 + 2H2O}$" and q["explanation_md"] == "Water is $\\ce{H2O}$."
    assert q["choices"][0]["md"] == "$\\ce{CO2}$" and q["choices"][1]["md"] == "$x_2$" and q["answer"] == "a"
    assert sum("use \\ce{} for chemistry" in w for w in warns) == 3
    f, _c, _w = edu.validate_question({"kind": "fill", "prompt_md": "Formula of water?", "answer": "$H_2O$", "explanation_md": "."}, 0)
    assert f["answer"] == "$H_2O$"


@pytest.mark.parametrize("raw,want", [("Q1", "1"), ("q 2", "2"), ("Question 2a", "2a"), ("Qu.3", "3"), ("#4", "4"),
                                      ("1", "1"), ("Quiz", "Quiz"), ("Q", "Q"), ("A1", "A1")])
def test_question_label(raw, want):
    assert edu._question_label(raw) == want and edu._question_label(edu._question_label(raw)) == want


def test_batch_question_label_stored_bare(fake):
    r = call(edu.handle_assignment, {"class_id": CLASS_ID, "title": "Linear equations", "kind": "written",
                                     "questions": [{"label": "Q1", "prompt_md": "Solve $2x=4$", "points": 4},
                                                   {"label": "Question 2a", "prompt_md": "Graph it", "points": 2},
                                                   {"prompt_md": "Check", "points": 1}]})
    assert r["ok"], r
    body = next(b for k, b in fake.calls if k == "save:assignments")
    assert [q["label"] for q in body["questions"]] == ["1", "2a", "3"]
    assert any(w.startswith("question 1:") for w in r["warnings"])


def test_study_source_honours_the_read_denylist(tmp_path, monkeypatch):
    """edu's source reader stages a path on the files service: it asks the same read guard first (no toolkit call)."""
    import sys
    import types
    fs = types.ModuleType("agent.file_safety")
    fs.get_read_block_error = lambda p: "Access denied: credential store" if p.endswith("auth.json") else None
    monkeypatch.setitem(sys.modules, "agent.file_safety", fs)
    monkeypatch.setattr(files, "run_toolkit", lambda *a, **k: pytest.fail("a denied source must not reach the service"))
    p = tmp_path / "auth.json"
    p.write_text("{}")
    with pytest.raises(edu.Invalid, match="credential store"):
        edu._extract(p)


def test_graph_passes_the_spec_through_when_the_file_service_is_unreachable(monkeypatch):
    # a Mac node has no files service: the check only validates, so the block still comes back instead of a failed turn
    monkeypatch.setattr(edu, "toolkit", lambda *a, **k: {"ok": False, "error": {"code": "unavailable", "message": "not reachable"}})
    spec = {"items": [{"kind": "fn", "expr": "sin(x)"}, {"kind": "fn", "expr": "cos(x)"}], "x": [0, 6.28]}
    r = call(edu.handle_graph, {"spec": json.dumps(spec)})
    assert r["ok"] and r["markdown"].startswith("```graph\n{") and r["warnings"]
    monkeypatch.setattr(edu, "toolkit", lambda *a, **k: {"ok": False, "error": {"code": "bad_args", "message": "nope"}})
    assert call(edu.handle_graph, {"spec": spec})["ok"] is False


def test_graph_without_a_normalised_spec_in_the_reply_still_returns_the_block(monkeypatch):
    # live Mac failure 2026-11-23: the check answered ok with no "spec" key and the handler died with KeyError: 'spec'
    monkeypatch.setattr(edu, "toolkit", lambda *a, **k: {"ok": True})
    r = call(edu.handle_graph, {"spec": {"items": [{"kind": "fn", "expr": "sin(x)"}]}})
    assert r["ok"] and r["markdown"].startswith("```graph\n{")
