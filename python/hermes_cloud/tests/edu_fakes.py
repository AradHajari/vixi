"""Fakes for the education tools: an in-memory control (same methods as ``hermes_plugin.edu_client.EduClient``),
a fake control HTTP surface for ``/internal/edu/*`` (for the agent socket tests), and a fake model proxy."""
from __future__ import annotations

import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any

from hermes_cloud.hermes_plugin.edu_client import EduError

from fakes import HTTPServer, Req, send_json

SET_ID = "11111111-1111-4111-8111-111111111111"
CLASS_ID = "22222222-2222-4222-8222-222222222222"
ASSIGNMENT_ID = "33333333-3333-4333-8333-333333333333"
NOANS_ASSIGNMENT_ID = "44444444-4444-4444-8444-444444444444"

CONTEXT = {
    "sets": [{"id": SET_ID, "title": "Calculus I", "subject": "Math"}],
    "classes": [
        {"id": CLASS_ID, "name": "Algebra 1 · P3", "role": "student",
         "policy": {"tutorMode": "student_choice", "allowFinalAnswers": True, "transcriptsVisible": False,
                    "aiGradingRequiresApproval": True}},
        {"id": "55555555-5555-4555-8555-555555555555", "name": "Physics", "role": "teacher",
         "policy": {"tutorMode": "socratic", "allowFinalAnswers": False}},
    ],
    "activeAssignments": [
        {"id": ASSIGNMENT_ID, "classId": CLASS_ID, "className": "Algebra 1 · P3", "title": "HW 4", "kind": "written",
         "dueAt": "2026-10-20T23:59:00Z", "status": "missing",
         "policy": {"tutorMode": "student_choice", "allowFinalAnswers": True, "transcriptsVisible": False,
                    "aiGradingRequiresApproval": True}},
        {"id": NOANS_ASSIGNMENT_ID, "classId": CLASS_ID, "className": "Algebra 1 · P3", "title": "Quadratics quiz prep",
         "kind": "quiz", "dueAt": None, "status": "missing",
         "policy": {"tutorMode": "student_choice", "allowFinalAnswers": False, "transcriptsVisible": False,
                    "aiGradingRequiresApproval": True}},
    ],
    # control: the learner profile's role / level (fix spec edu-agent-cards C1)
    "profile": {"role": None, "level": None},
    # control: the strictest active-assignment policy, with its source (contract §2.7)
    "policy": {"tutorMode": "student_choice", "allowFinalAnswers": True, "transcriptsVisible": False,
               "aiGradingRequiresApproval": True, "source": None},
}


class FakeEduClient:
    """In-memory control: records every call, returns contract-shaped responses."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.objects: dict[str, dict[str, Any]] = {}
        self.sources: dict[str, list[dict[str, Any]]] = {}
        self.jobs: dict[str, dict[str, Any]] = {}
        self.blobs: list[str] = []
        self.fail: dict[str, EduError] = {}
        self.no_mistakes_route = False
        self.get_routes: set[str] = {"quizzes", "decks", "notes", "plans", "sets"}
        self.job_polls: list[str] = []
        self.job_status_after = 2  # polls until a job reports done
        self.bulk_draft: list[dict[str, Any]] | None = None
        self.personal: set[str] = set()  # personal grading batches (assignments without a class, contract §2.9)
        self.features: dict[str, Any] | None = None  # context `features` (None = absent, an older control)
        self.passbacks: list[dict[str, Any]] = []
        self.profile: dict[str, Any] | None = None  # context `profile` override

    def _maybe_fail(self, name: str) -> None:
        if name in self.fail:
            raise self.fail[name]

    def context(self) -> dict[str, Any]:
        self.calls.append(("context", None))
        self._maybe_fail("context")
        ctx = json.loads(json.dumps(CONTEXT))
        if self.features is not None:
            ctx["features"] = dict(self.features)
        if self.profile is not None:
            ctx["profile"] = dict(self.profile)
        return ctx

    def save(self, kind: str, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("save:" + kind, body))
        self._maybe_fail("save:" + kind)
        oid = body.get("id") or str(uuid.uuid4())
        self.objects[oid] = {**self.objects.get(oid, {}), "kind": kind, **body, "id": oid}
        link_kind = {"sets": "set", "notes": "notes", "decks": "deck", "plans": "plan", "assignments": "assignment",
                     "quizzes": "test" if body.get("mode") == "test" else "quiz"}.get(kind, kind)
        title = self.objects[oid].get("title") or kind
        if kind == "assignments" and (oid in self.personal or (not body.get("id") and not body.get("classId"))):
            self.personal.add(oid)  # no classId: a personal grading batch, published at once
            return {"id": oid, "url": f"https://app.tavix.test/app/learn/batches/{oid}", "status": "published",
                    "personal": True, "cardMarkdown": f"[{title}](tavix-batch:{oid})"}
        return {"id": oid, "url": f"https://app.tavix.test/app/learn/{kind}/{oid}",
                "cardMarkdown": f"[{title}](tavix-{link_kind}:{oid})"}

    def add_source(self, set_id: str, source: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("source", {"setId": set_id, **source}))
        assert set(source) == {"kind", "title", "ref", "pages"} and len(source["pages"]) <= 2000
        assert all((p["page"] is None or p["page"] >= 1) and len(p["text"]) <= 200_000 for p in source["pages"])
        self.sources.setdefault(set_id, []).append(source)
        return {"sourceId": str(uuid.uuid4()), "chunks": max(1, sum(len(p["text"]) for p in source["pages"]) // 1200),
                "embedded": 0}

    def get(self, kind: str, oid: str, key: bool = True) -> dict[str, Any]:
        self.calls.append(("get:" + kind, {"id": oid, "key": key}))
        if kind not in self.get_routes:
            raise EduError("not_found", f"Route GET:/internal/edu/{kind}/{oid} not found", 404)
        obj = self.objects.get(oid)
        if not obj:
            raise EduError("not_found", f"{kind} {oid} not found", 404)
        return obj

    def search(self, query: str, *, set_id=None, class_id=None, k: int = 6) -> list[dict[str, Any]]:
        self.calls.append(("search", {"query": query, "setId": set_id, "classId": class_id, "k": k}))
        return [{"text": "The derivative of x^n is n x^(n-1).", "sourceId": "src-1", "sourceTitle": "Stewart Calculus.pdf",
                 "page": 172, "score": 0.91},
                {"text": "Chain rule: (f∘g)' = (f'∘g)·g'.", "sourceId": "src-1", "sourceTitle": "Stewart Calculus.pdf",
                 "page": 197, "score": 0.84}][:k]

    def mistakes(self, *, set_id=None, class_id=None, limit: int = 30) -> dict[str, Any]:
        """Real shape (GET /internal/edu/mistakes): {mistakes, cards}."""
        self.calls.append(("mistakes", {"setId": set_id, "classId": class_id, "limit": limit}))
        if self.no_mistakes_route:
            raise EduError("not_found", "Route GET:/internal/edu/mistakes not found", 404)
        return {"mistakes": [{"questionId": "q3", "quizId": "qz-1", "quizTitle": "Derivatives", "kind": "math",
                              "prompt_md": "Differentiate $\\sin(x^2)$", "expected": "2x cos(x^2)", "response": "cos(x^2)",
                              "topic": "chain rule", "at": "2026-10-16T10:00:00Z"}],
                "cards": [{"cardId": "c1", "deckId": "d1", "deckTitle": "Rules", "front_md": "Chain rule?",
                           "back_md": "$f'(g(x))g'(x)$", "lapses": 2, "lastRating": 1, "lastReview": "2026-10-16T09:00:00Z"}]}

    def submissions(self, class_id: str, status=None) -> Any:
        self.calls.append(("submissions", class_id))
        return [{"id": "sub-1", "assignmentId": ASSIGNMENT_ID, "studentName": "Ada", "status": "submitted"}]

    def insights(self, class_id: str) -> dict[str, Any]:
        self.calls.append(("insights", class_id))
        return {"byQuestion": [{"questionId": "q1", "mean": 0.62}], "byRubricItem": [], "misconceptions": ["sign errors"],
                "reteach": ["chain rule"], "atRisk": [], "usage": {"tutorTurns": 12}}

    def upload_blob(self, path: str) -> dict[str, Any]:
        self.calls.append(("blob", path))
        key = f"edu/{uuid.uuid4()}{Path(path).suffix}"
        self.blobs.append(key)
        return {"key": key}

    def import_submissions(self, body: dict[str, Any]) -> dict[str, Any]:
        """Real shape (routes/edu-internal.ts): files [{blob|fileId, studentName?, filename?}]."""
        self.calls.append(("import", body))
        assert set(body) == {"assignmentId", "files"}
        assert all(set(f) <= {"blob", "fileId", "studentName", "filename"} for f in body["files"])
        subs = [{"id": str(uuid.uuid4()), "studentId": str(uuid.uuid4()) if f.get("studentName") else None,
                 "studentName": f.get("studentName") or "", "pages": 1} for f in body["files"]]
        a = body["assignmentId"]
        return {"assignment": {"id": a}, "id": a, "url": f"https://app/x/{a}", "cardMarkdown": f"[HW 4](tavix-assignment:{a})",
                "submissions": subs, "unmatched": sum(1 for s in subs if not s["studentId"])}

    def _card(self, a: str) -> str:
        return f"[Batch](tavix-batch:{a})" if a in self.personal else f"[HW 4](tavix-assignment:{a})"

    def _job_view(self, job: dict[str, Any], summary: bool) -> dict[str, Any]:
        a = job["assignmentId"]
        out = {"jobId": job["id"], "job": dict(job), "assignment": {"id": a, "title": "HW 4", "url": f"https://app/x/{a}"},
               "cardMarkdown": self._card(a)}
        if summary:
            done = job["status"] == "done"
            out["summary"] = {"submissions": job["total"], "graded": job["total"] if done else 0, "maxPoints": 10,
                              "avgScore": 7.5 if done else None, "lowConfidence": 1 if done else 0, "pending": 0,
                              "topItems": [{"itemId": "r1", "questionId": "q1", "label": "Sign error", "points": -1,
                                            "kind": "deduction", "count": 2}] if done else []}
        return out

    def grade(self, assignment_id: str, submission_ids=None) -> dict[str, Any]:
        """202 {jobId, job, assignment, cardMarkdown} (routes/edu-internal.ts)."""
        self.calls.append(("grade", {"assignmentId": assignment_id, "submissionIds": submission_ids}))
        self._maybe_fail("grade")
        job = {"id": str(uuid.uuid4()), "assignmentId": assignment_id, "status": "queued", "total": len(submission_ids or [1, 2, 3]),
               "done": 0, "failed": 0, "error": None}
        self.jobs[job["id"]] = job
        return self._job_view(job, False)

    def job(self, job_id: str) -> dict[str, Any]:
        self.calls.append(("job", job_id))
        self.job_polls.append(job_id)
        job = self.jobs.get(job_id)
        if not job:
            raise EduError("not_found", "Job not found", 404)
        if self.job_polls.count(job_id) >= self.job_status_after:
            job.update(status="done", done=job["total"])
        else:
            job.update(status="running", done=job["total"] // 2)
        return self._job_view(job, True)

    def bulk(self, body: dict[str, Any]) -> dict[str, Any]:
        """Real shape: a split + roster-match proposal; the fake matches 'ada' and leaves the rest unmatched."""
        self.calls.append(("bulk", body))
        assert set(body) <= {"assignmentId", "files", "split", "pagesPerStudent", "matchBy"}
        a = body["assignmentId"]
        if a in self.personal:  # no roster: names as read from the name box
            draft = self.bulk_draft or [
                {"studentId": None, "studentName": "Ada L", "matchedBy": None, "readName": "Ada L",
                 "pages": [{"blob": "edu/p1.png", "w": 1200, "h": 1600, "questionIds": ["q1"], "url": "https://sig/1"}]},
                {"studentId": None, "studentName": "", "matchedBy": None, "readName": None,
                 "pages": [{"blob": "edu/p2.png", "w": 1200, "h": 1600, "questionIds": ["q1"], "url": "https://sig/2"}]},
            ]
            return {"draft": draft, "matched": 0, "unmatched": len(draft), "allMatched": False, "personal": True, "roster": [],
                    "assignment": {"id": a, "title": "Batch", "url": f"https://app/learn/batches/{a}"}, "cardMarkdown": self._card(a)}
        roster = [{"id": "stu-ada", "name": "Ada Lovelace"}, {"id": "stu-bob", "name": "Bob Builder"}]
        draft = self.bulk_draft or [
            {"studentId": "stu-ada", "studentName": "Ada Lovelace", "matchedBy": "name_box", "readName": "Ada L",
             "pages": [{"blob": "edu/p1.png", "w": 1200, "h": 1600, "questionIds": ["q1"], "url": "https://sig/1"}]},
            {"studentId": None, "studentName": "B. ???", "matchedBy": None, "readName": "B. ???",
             "pages": [{"blob": "edu/p2.png", "w": 1200, "h": 1600, "questionIds": ["q1"], "url": "https://sig/2"}]},
        ]
        matched = sum(1 for d in draft if d["studentId"])
        a = body["assignmentId"]
        return {"draft": draft, "matched": matched, "unmatched": len(draft) - matched, "allMatched": matched == len(draft),
                "roster": roster, "assignment": {"id": a, "title": "HW 4", "url": f"https://app/x/{a}"},
                "cardMarkdown": f"[HW 4](tavix-assignment:{a})"}

    def bulk_confirm(self, assignment_id: str, draft: list[dict[str, Any]]) -> dict[str, Any]:
        self.calls.append(("bulk_confirm", {"assignmentId": assignment_id, "draft": draft}))
        assert all(set(d) == {"studentId", "studentName", "pages"} for d in draft)
        assert all(set(p) <= {"blob", "w", "h", "questionIds"} for d in draft for p in d["pages"])
        subs = [{"id": str(uuid.uuid4()), "studentId": d["studentId"], "studentName": d["studentName"], "pages": len(d["pages"])}
                for d in draft]
        return {"submissions": subs, "unmatched": sum(1 for d in draft if not d["studentId"]),
                "assignment": {"id": assignment_id}, "cardMarkdown": self._card(assignment_id)}

    # personal batches + LMS through the teacher's own login (contract §2.9)
    def summary(self, assignment_id: str) -> dict[str, Any]:
        self.calls.append(("summary", assignment_id))
        return {"assignment": {"id": assignment_id, "classId": None}, "rows": [], "stats": {"graded": 0, "total": 0, "mean": None, "median": None},
                "cardMarkdown": self._card(assignment_id)}

    def lms_courses(self, provider: str) -> list[dict[str, Any]]:
        self.calls.append(("lms_courses", provider))
        self._maybe_fail("lms_courses")
        return [{"id": "c-101", "name": "Algebra 1", "section": "P3", "students": 24}]

    def lms_work(self, provider: str, course_id: str) -> list[dict[str, Any]]:
        self.calls.append(("lms_work", {"provider": provider, "courseId": course_id}))
        return [{"id": "cw-7", "title": "Quadratics HW", "dueAt": None, "maxPoints": 10, "submissionCount": 2}]

    def lms_import(self, provider: str, course_id: str, work_id: str) -> dict[str, Any]:
        self.calls.append(("lms_import", {"provider": provider, "courseId": course_id, "workId": work_id}))
        oid = str(uuid.uuid4())
        self.personal.add(oid)
        self.objects[oid] = {"kind": "assignments", "id": oid, "title": "Quadratics HW"}
        return {"id": oid, "classId": None, "title": "Quadratics HW", "kind": "written", "status": "published", "questions": [],
                "counts": {"submissions": 2, "graded": 0, "approved": 0},
                "lms": {"provider": provider, "id": work_id, "courseId": course_id, "courseWorkId": work_id, "passback": True,
                        "origin": "lms", "url": "https://classroom/x"},
                "url": f"https://app/learn/batches/{oid}", "cardMarkdown": f"[Quadratics HW](tavix-batch:{oid})"}

    def passback(self, assignment_id: str, submission_ids=None) -> dict[str, Any]:
        self.calls.append(("passback", {"assignmentId": assignment_id, "submissionIds": submission_ids}))
        self.passbacks.append({"assignmentId": assignment_id, "submissionIds": submission_ids})
        return {"sent": 1, "failed": [{"submissionId": "s2", "error": "not_reviewed"}]}

    def event(self, kind: str, payload: dict[str, Any], **ids: Any) -> None:
        self.calls.append(("event", {"kind": kind, "payload": payload, **ids}))


# --------------------------------------------------------------------------- control HTTP surface (agent tests)
def install_fake_edu_control(srv: HTTPServer, token: str) -> None:
    srv.edu_calls = []  # type: ignore[attr-defined]
    srv.edu_context_calls = 0  # type: ignore[attr-defined]

    def authed(req: Req) -> bool:
        return req.headers.get("authorization") == f"Instance {token}"

    async def handler(req: Req, w):
        if not authed(req):
            await send_json(w, 401, {"error": {"code": "unauthorized", "message": "bad token"}})
            return
        path = req.path
        srv.edu_calls.append((req.method, path, req.json() if req.body and not path.startswith("/internal/blobs") else req.body))
        if path == "/internal/edu/context":
            srv.edu_context_calls += 1
            await send_json(w, 200, CONTEXT)
        elif path == "/internal/blobs":
            await send_json(w, 201, {"key": "edu/blob-1.pdf", "bytes": len(req.body)})
        elif req.method == "POST" and path in ("/internal/edu/quizzes", "/internal/edu/sets", "/internal/edu/decks"):
            oid = str(uuid.uuid4())
            await send_json(w, 201, {"id": oid, "url": f"https://app/x/{oid}", "cardMarkdown": f"[x](tavix-quiz:{oid})"})
        elif path == "/internal/edu/events":
            w.write(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
            await w.drain()
        elif path.startswith("/internal/edu/quizzes/"):
            await send_json(w, 200, {"id": path.rsplit("/", 1)[1].split("?")[0], "questions": []})
        else:
            await send_json(w, 404, {"error": {"code": "not_found", "message": path}})

    srv.route("GET", "/internal/edu/", handler)
    srv.route("POST", "/internal/edu/", handler)
    srv.route("POST", "/internal/blobs", handler)


def make_fake_model() -> HTTPServer:
    """LiteLLM /v1/messages: the detector says final_answer when the reply contains 'x = 3'; the re-ask returns hints."""
    srv = HTTPServer()
    srv.model_requests = []  # type: ignore[attr-defined]

    async def messages(req: Req, w):
        body = req.json()
        srv.model_requests.append({"headers": req.headers, "body": body})
        user = body["messages"][0]["content"]
        if '"final_answer"' in body["system"]:
            verdict = "x = 3" in user.split("Tutor reply:", 1)[1]
            text = json.dumps({"final_answer": verdict})
        else:
            text = srv.reask_text  # type: ignore[attr-defined]
        await send_json(w, 200, {"content": [{"type": "text", "text": text}], "role": "assistant"})

    srv.reask_text = "Good start! What do you get if you move 6 to the other side? Try that step and tell me."  # type: ignore[attr-defined]
    srv.route("POST", "/v1/messages", messages)
    return srv


# --------------------------------------------------------------------------- real files toolkit (when installed)
def toolkit_python() -> str | None:
    """A python with the hermes_files deps (sympy, matplotlib, weasyprint): $HERMES_FILES_PYTHON or the sibling venv."""
    cand = os.environ.get("HERMES_FILES_PYTHON") or str(Path(__file__).resolve().parents[2] / "hermes_files" / ".venv" / "bin" / "python")
    if not Path(cand).exists():
        return None
    import subprocess

    ok = subprocess.run([cand, "-c", "import sympy, matplotlib, weasyprint, ziamath"], capture_output=True).returncode == 0
    return cand if ok else None


def write_toolkit_wrapper(tmp: Path) -> Path | None:
    py = toolkit_python()
    if not py:
        return None
    root = Path(__file__).resolve().parents[2] / "hermes_files"
    exe = tmp / "hermes-files"
    exe.write_text(f"#!/bin/sh\nPYTHONPATH={root} exec {py} -m hermes_files \"$@\"\n")
    exe.chmod(0o755)
    return exe


__all__ = ["FakeEduClient", "install_fake_edu_control", "make_fake_model", "write_toolkit_wrapper", "toolkit_python",
           "CONTEXT", "SET_ID", "CLASS_ID", "ASSIGNMENT_ID", "NOANS_ASSIGNMENT_ID", "sys"]
