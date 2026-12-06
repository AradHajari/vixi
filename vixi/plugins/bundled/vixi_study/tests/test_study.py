"""vixi-study: FSRS, quizzes, plans, sheets, and Canvas / Google Classroom against a fake school."""

from __future__ import annotations

import json
from datetime import date

import pytest

DAY = 86400


# ---- FSRS -------------------------------------------------------------------------------------

class TestFsrs:
    def test_new_card_steps(self, mods):
        f = mods.fsrs
        card = f.CardState()
        again = f.review(card, 1, 1000.0, "c")
        assert again.state == f.LEARNING and again.due == 1060.0
        good = f.review(card, 3, 1000.0, "c")
        assert good.state == f.LEARNING and good.due == 1600.0
        easy = f.review(card, 4, 1000.0, "c")
        assert easy.state == f.REVIEW and 14 <= (easy.due - 1000) / DAY <= 17   # S0(easy) ≈ 15.7 days

    def test_intervals_grow_with_success_and_shrink_on_lapse(self, mods):
        f = mods.fsrs
        now, card = 0.0, f.review(f.CardState(), 3, 0.0, "x")
        now = card.due
        card = f.review(card, 3, now, "x")                 # graduates
        intervals = []
        for _ in range(4):
            now = card.due
            card = f.review(card, 3, now, "x")
            intervals.append(round((card.due - now) / DAY))
        assert intervals == sorted(intervals) and intervals[-1] > intervals[0] * 3
        lapsed = f.review(card, 1, card.due, "x")
        assert lapsed.state == f.RELEARNING and lapsed.lapses == 1 and lapsed.stability < card.stability
        assert 1 <= lapsed.difficulty <= 10

    def test_interval_math(self, mods):
        f = mods.fsrs
        assert f.next_interval_days(10.0) == 10           # at 90% retention the interval equals stability
        assert abs(f.retrievability(10.0, 10.0) - 0.9) < 1e-9
        with pytest.raises(ValueError):
            f.review(f.CardState(), 5, 0.0)

    def test_store_review_cycle(self, store, clock):
        ids, skipped = store.add_cards([{"front": "H2O?", "back": "Water"}, {"front": "H2O?", "back": "dup"},
                                        {"front": "NaCl?", "back": "Salt"}], "Chem")
        assert len(ids) == 2 and skipped == 1
        assert len(store.cards("Chem", due_only=True)) == 2
        store.review(ids[0], 4)
        assert [c["id"] for c in store.cards("Chem", due_only=True)] == [ids[1]]
        clock.now += 30 * DAY
        assert len(store.cards("Chem", due_only=True)) == 2
        stats = store.stats()
        assert stats["decks"][0]["cards"] == 2 and stats["reviews_last_7_days"] == 0


# ---- quizzes ----------------------------------------------------------------------------------

QUESTIONS = [
    {"kind": "mcq", "prompt": "Powerhouse of the cell?", "choices": ["Nucleus", "Mitochondria"], "answer": 1,
     "topic": "cells", "explanation": "Mitochondria make ATP."},
    {"kind": "multi", "prompt": "Noble gases?", "choices": ["He", "O", "Ne"], "answer": [0, 2], "topic": "chem"},
    {"kind": "truefalse", "prompt": "DNA is a protein.", "answer": False, "topic": "cells"},
    {"kind": "numeric", "prompt": "g on Earth", "answer": 9.81, "tolerance": 0.05, "unit": "m/s²", "topic": "physics"},
    {"kind": "fill", "prompt": "Capital of France", "answer": ["Paris"]},
    {"kind": "short", "prompt": "Why is the sky blue?", "answer": "Rayleigh scattering", "rubric": "mentions scattering"},
]


class TestQuiz:
    def test_grading(self, mods):
        qs = mods.quiz.validate(QUESTIONS)
        answers = {"1": "B", "2": "A, C", "3": "false", "4": "9.8 m/s²", "5": " paris. ", "6": "light scatters"}
        result = mods.quiz.grade(qs, answers, {})
        assert result["score"] == 5 and result["max"] == 5 and result["pending_judgement"] == 1
        assert result["questions"][5]["needs_judgement"] and result["questions"][5]["expected"] == "Rayleigh scattering"
        judged = mods.quiz.grade(qs, dict(answers, **{"1": "Nucleus"}), {"6": True})
        assert judged["score"] == 5 and judged["max"] == 6
        miss = judged["questions"][0]
        assert miss["correct"] is False and miss["expected"] == "B. Mitochondria" and "ATP" in miss["explanation"]
        assert judged["by_topic"]["cells"] == "1/2"

    def test_invalid_questions(self, mods):
        for bad in ([], [{"kind": "mcq", "prompt": "x", "choices": ["a"], "answer": 0}],
                    [{"kind": "mcq", "prompt": "x", "choices": ["a", "b"], "answer": 2}],
                    [{"kind": "truefalse", "prompt": "x", "answer": "yes"}], [{"kind": "essay", "prompt": "x"}]):
            with pytest.raises(mods.quiz.QuizError):
                mods.quiz.validate(bad)

    def test_tool_flow_with_missed_cards_and_weak_topics(self, plugin, store, tmp_path):
        tools = plugin.Plugin(object(), store=lambda: store, out_dir=lambda: tmp_path / "sheets")
        created = json.loads(tools.quiz({"action": "create", "title": "Bio", "questions": QUESTIONS[:3]}))
        graded = json.loads(tools.quiz({"action": "grade", "quiz_id": created["quiz_id"],
                                        "answers": {"1": "A", "2": [0, 2], "3": True},
                                        "add_missed_to_deck": "Bio mistakes"}))
        assert graded["score"] == 1 and graded["cards_added"] == 2 and graded["attempt_id"]
        assert json.loads(tools.quiz({"action": "weak_topics"}))["weak_topics"][0] == {
            "topic": "cells", "missed": 2, "asked": 2}
        assert {c["deck"] for c in store.cards()} == {"Bio mistakes"}


# ---- plans ------------------------------------------------------------------------------------

class TestPlan:
    def test_earliest_deadline_first_within_budget(self, mods):
        p = mods.planner
        tasks = p.tasks_from([{"title": "Essay", "minutes": 90, "due": "2026-06-04"},
                              {"title": "Exam prep", "minutes": 120, "due": "2026-06-08"}])
        plan = p.build(tasks, start=date(2026, 6, 1), minutes_per_day=60)
        days = {d["date"]: d["sessions"] for d in plan["days"]}
        assert [s["title"] for s in days["2026-06-01"]] == ["Essay"]
        assert days["2026-06-02"][0] == {"title": "Essay", "minutes": 30, "kind": "work", "part": True,
                                         "due": "2026-06-04"}
        assert days["2026-06-02"][1]["title"] == "Exam prep"
        assert all(d["minutes"] <= 60 for d in plan["days"]) and plan["unfinished"] == []
        assert max(days) <= "2026-06-07"   # nothing scheduled on the exam day itself

    def test_reports_what_does_not_fit(self, mods):
        p = mods.planner
        plan = p.build(p.tasks_from([{"title": "Huge", "minutes": 300, "due": "2026-06-03"}]),
                       start=date(2026, 6, 1), minutes_per_day=60, rest_days=(1,))   # Tuesday off
        assert plan["unfinished"] == [{"title": "Huge", "minutes_short": 240, "due": "2026-06-03"}]

    def test_ics(self, mods):
        p = mods.planner
        plan = p.build(p.tasks_from([{"title": "Read ch. 1, 2", "minutes": 30}]), start=date(2026, 6, 1),
                       minutes_per_day=30)
        ics = p.to_ics(plan, title="Bio; week 1")
        assert ics.startswith("BEGIN:VCALENDAR\r\n") and "SUMMARY:Bio\\; week 1" in ics
        assert "DTSTART:20260601T170000" in ics and "Read ch. 1\\, 2" in ics


# ---- sheets -----------------------------------------------------------------------------------

class TestSheets:
    def test_quiz_sheet_and_escaping(self, mods):
        qs = mods.quiz.validate([{"kind": "mcq", "prompt": "<script>x</script> **bold**", "choices": ["a", "b"],
                                  "answer": 0, "explanation": "because"}])
        doc = mods.sheets.quiz_sheet("T", qs)
        assert "<script>" not in doc and "&lt;script&gt;" in doc and "<strong>bold</strong>" in doc
        assert 'class="key"' in doc and "<strong>A</strong> — because" in doc
        assert 'class="key"' not in mods.sheets.quiz_sheet("T", qs, answer_key=False)

    def test_notes_markdown(self, mods):
        out = mods.sheets.markdown_html("# Cells\n\n- one\n- *two*\n\n1. first\n\n```\na < b\n```\ntext `code`")
        assert out == ("<h2>Cells</h2><ul><li>one</li><li><em>two</em></li></ul><ol><li>first</li></ol>"
                       "<pre><code>a &lt; b</code></pre><p>text <code>code</code></p>")

    def test_tool_writes_files(self, plugin, store, tmp_path):
        tools = plugin.Plugin(object(), store=lambda: store, out_dir=lambda: tmp_path / "sheets")
        tools.cards({"action": "add", "deck": "Bio", "cards": [{"front": "ATP?", "back": "Energy"}]})
        out = json.loads(tools.sheet({"kind": "deck", "deck": "Bio", "fold": True}))
        text = open(out["path"], encoding="utf-8").read()
        assert out["path"].endswith(".html") and "ATP?" in text and 'class="fold"' in text
        assert not json.loads(tools.sheet({"kind": "deck", "deck": "Empty"}))["success"]


# ---- LMS ----------------------------------------------------------------------------------------

class TestLms:
    def test_canvas(self, mods, school):
        canvas = mods.lms.Canvas(school.url, mods.lms._http_get("good"))
        courses = canvas.courses()
        assert [c.name for c in courses] == ["Biology", "Chemistry"]    # followed the Link header
        bio = canvas.assignments(courses[0])
        assert [(a.title, a.status) for a in bio] == [("Cell essay", "todo"), ("Lab 1", "submitted"),
                                                       ("Quiz 2", "missing")]
        assert bio[0].due == "2026-06-05T23:59:00Z" and bio[0].description == "Write 1000 words"
        first = school.requests[0]
        assert first["query"]["enrollment_type"] == ["student"] and first["auth"] == "Bearer good"

    def test_classroom(self, mods, school):
        classroom = mods.lms.Classroom(mods.lms._http_get("good"), base_url=school.url + "/v1")
        course = classroom.courses()[0]
        work = classroom.assignments(course)
        assert [(a.title, a.status, a.due) for a in work] == [
            ("Essay on Rome", "todo", "2026-06-01T15:59:00Z"), ("Map quiz", "submitted", "2026-06-02T23:59:00Z")]

    def test_refused_token(self, mods, school):
        with pytest.raises(mods.lms.LmsError, match="refused the sign-in"):
            mods.lms.Canvas(school.url, mods.lms._http_get("bad")).courses()

    def test_canvas_address(self, mods):
        assert mods.lms.canvas_base("myschool") == "https://myschool.instructure.com"
        assert mods.lms.canvas_base("https://canvas.uni.edu/courses") == "https://canvas.uni.edu"
        with pytest.raises(mods.lms.LmsError):
            mods.lms.canvas_base("not a url")

    def test_classes_and_plan_tools(self, plugin, mods, school, store, tmp_path):
        sources = lambda which: [mods.lms.Canvas(school.url, mods.lms._http_get("good")),
                                 mods.lms.Classroom(mods.lms._http_get("good"), base_url=school.url + "/v1")]
        tools = plugin.Plugin(object(), store=lambda: store, sources=sources, out_dir=lambda: tmp_path,
                              today=lambda: date(2026, 5, 28))
        out = json.loads(tools.classes({"days_ahead": 120}))
        titles = [a["title"] for a in out["assignments"]]
        assert "Lab 1" not in titles and "Map quiz" not in titles   # done work is hidden by default
        assert {"Cell essay", "Quiz 2", "Essay on Rome", "Reading"} <= set(titles)
        plan = json.loads(tools.plan({"include_assignments": True, "days_ahead": 60, "minutes_per_day": 90,
                                      "start_date": "2026-05-28", "calendar_file": True,
                                      "items": [{"title": "Revise cells", "minutes": 45, "due": "2026-06-05"}]}))
        assert plan["success"] and plan["calendar_file"].endswith(".ics")
        scheduled = {s["title"] for d in plan["days"] for s in d["sessions"]}
        assert "Biology: Cell essay" in scheduled and "Revise cells" in scheduled

    def test_token_provider_seam(self, plugin, mods):
        class Provider:
            def token(self, service):
                return "good" if service == "canvas" else None

        plugin.set_token_provider(Provider())
        try:
            tools = plugin.Plugin(type("Ctx", (), {"get_config": lambda self, k, d=None:
                                                   "school.instructure.com" if k == "canvas_url" else d})())
            sources = tools._default_sources("all")
            assert [s.source for s in sources] == ["canvas"]
        finally:
            plugin.set_token_provider(None)


class TestRegistration:
    def test_manifest_matches(self, plugin):
        import hermes_yaml
        from pathlib import Path

        class Ctx:
            tools = {}

            def register_tool(self, name, **kw):
                self.tools[name] = kw

        ctx = Ctx()
        plugin.register(ctx)
        manifest = hermes_yaml.safe_load((Path(plugin.__file__).parent / "plugin.yaml").read_text())
        assert sorted(manifest["provides_tools"]) == sorted(ctx.tools)
        assert manifest["oauth"][0]["hosts"] == ["classroom.googleapis.com"]
