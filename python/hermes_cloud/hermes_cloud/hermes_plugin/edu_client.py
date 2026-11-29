"""Control client for the education tools (contract §2.4 / §2.7: control's routes/edu-internal.ts), stdlib only.

The plugin never talks to control directly: every call goes over the hermes-cloud-agent socket to ``/edu/<path>``,
and the agent (which holds the instance token) proxies an allow-listed set of routes to control's
``/internal/edu/<path>``. ``EduClient`` is the only thing ``edu.py`` uses, so tests swap in a fake
(``tests/edu_fakes.py``) with the same methods.

Every method returns the decoded JSON body or raises ``EduError(code, message, status)``.
"""
from __future__ import annotations

import json
from typing import Any
from urllib.parse import quote, urlencode

from . import client

KINDS = ("sets", "notes", "decks", "quizzes", "plans", "assignments")
READ_KINDS = ("sets", "notes", "decks", "quizzes", "plans")


class EduError(RuntimeError):
    def __init__(self, code: str, message: str, status: int = 0) -> None:
        super().__init__(message)
        self.code = code
        self.status = status

    def to_dict(self) -> dict[str, Any]:
        return {"ok": False, "error": {"code": self.code, "message": str(self)}}


class EduClient:
    def __init__(self, timeout: float = 60.0) -> None:
        self.timeout = timeout

    # ------------------------------------------------------------------ transport
    def _call(self, method: str, path: str, body: Any = None, timeout: float | None = None) -> Any:
        try:
            status, payload = client.call(method, "/edu/" + path.lstrip("/"), body, timeout=timeout or self.timeout)
        except client.AgentUnavailable as exc:
            raise EduError("agent_unavailable", str(exc)) from exc
        if 200 <= status < 300:
            return payload if payload is not None else {}
        err = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(err, dict):
            raise EduError(str(err.get("code") or f"http_{status}"), str(err.get("message") or ""), status)
        raise EduError(f"http_{status}", f"control answered {status}", status)

    # ------------------------------------------------------------------ reads
    def context(self) -> dict[str, Any]:
        """``{sets[], classes[] (role, policy), activeAssignments[], policy}``"""
        return self._call("GET", "context", timeout=5)

    def get(self, kind: str, oid: str, key: bool = True) -> dict[str, Any]:
        """``GET /internal/edu/<kind>/:id`` (quizzes include the key for the owner / class staff unless key=False)."""
        if kind not in READ_KINDS:
            raise EduError("invalid", f"unknown kind {kind}")
        return self._call("GET", f"{kind}/{quote(oid, safe='')}" + ("?key=1" if key else "?key=0"))

    def search(self, query: str, *, set_id: str | None = None, class_id: str | None = None, k: int = 8) -> list[dict[str, Any]]:
        """``POST /internal/edu/search`` → ``[{text, sourceId, page, score}]`` (vector, then full-text, then substring)."""
        body: dict[str, Any] = {"query": query, "k": max(1, min(50, k))}
        if set_id:
            body["setId"] = set_id
        if class_id:
            body["classId"] = class_id
        res = self._call("POST", "search", body)
        return res.get("results", []) if isinstance(res, dict) else (res or [])

    def mistakes(self, *, set_id: str | None = None, class_id: str | None = None, limit: int = 30) -> dict[str, Any]:
        """``GET /internal/edu/mistakes`` → ``{mistakes:[{questionId, quizId, quizTitle, kind, prompt_md, expected,
        response, topic, explanation_md?, at}], cards:[{cardId, deckId, deckTitle, front_md, back_md, lapses,
        lastRating, lastReview}]}`` (the user's recent wrong answers they may see, and lapsed / "again" cards)."""
        q = {k: v for k, v in (("setId", set_id), ("classId", class_id), ("limit", max(1, min(100, limit)))) if v}
        res = self._call("GET", "mistakes?" + urlencode(q))
        if isinstance(res, list):  # tolerate a bare list
            return {"mistakes": res, "cards": []}
        return {"mistakes": res.get("mistakes") or [], "cards": res.get("cards") or []}

    def submissions(self, class_id: str, status: str | None = None) -> Any:
        return self._call("GET", f"classes/{quote(class_id, safe='')}/submissions" + (f"?{urlencode({'status': status})}" if status else ""))

    def insights(self, class_id: str) -> dict[str, Any]:
        return self._call("GET", f"insights/{quote(class_id, safe='')}")

    # ------------------------------------------------------------------ writes (create, or update when body has id)
    def save(self, kind: str, body: dict[str, Any]) -> dict[str, Any]:
        """POST /internal/edu/<kind> → ``{id, url, cardMarkdown}``."""
        if kind not in KINDS and kind != "rubric":
            raise EduError("invalid", f"unknown kind {kind}")
        return self._call("POST", kind, body, timeout=120)

    def add_source(self, set_id: str, source: dict[str, Any]) -> dict[str, Any]:
        """``POST /internal/edu/sets/:id/sources {kind, title, ref, pages:[{page|null, text}]}`` (one source per call)
        → ``{sourceId, chunks, embedded}``."""
        return self._call("POST", f"sets/{quote(set_id, safe='')}/sources", source, timeout=300)

    def upload_blob(self, path: str) -> dict[str, Any]:
        """Stream a local file to control's blob store (``POST /internal/blobs``) → ``{key}``."""
        return self._call("POST", "blobs", {"path": path}, timeout=600)

    def import_submissions(self, body: dict[str, Any]) -> dict[str, Any]:
        """``{assignmentId, files:[{blob, studentName?, filename?}]}`` → ``{submissions:[{id, studentId, studentName,
        pages}], unmatched: n, …card}``."""
        return self._call("POST", "submissions/import", body, timeout=300)

    def bulk(self, body: dict[str, Any]) -> dict[str, Any]:
        """``POST /internal/edu/submissions/bulk {assignmentId, files:[{blob, filename?}], split, pagesPerStudent?,
        matchBy?}`` → ``{draft:[{studentId, studentName, pages, matchedBy, readName?}], matched, unmatched,
        allMatched, roster:[{id, name}], assignment, cardMarkdown}`` (a proposal; nothing is saved)."""
        return self._call("POST", "submissions/bulk", body, timeout=600)

    def bulk_confirm(self, assignment_id: str, draft: list[dict[str, Any]]) -> dict[str, Any]:
        """``POST /internal/edu/submissions/bulk/confirm`` → ``{submissions:[{id, studentId, studentName, pages}],
        unmatched, assignment, cardMarkdown}``."""
        return self._call("POST", "submissions/bulk/confirm", {"assignmentId": assignment_id, "draft": draft}, timeout=120)

    def job(self, job_id: str) -> dict[str, Any]:
        """``GET /internal/edu/grading-jobs/:id`` → ``{jobId, job, assignment, cardMarkdown, summary}``."""
        return self._call("GET", f"grading-jobs/{quote(job_id, safe='')}", timeout=15)

    def grade(self, assignment_id: str, submission_ids: list[str] | None = None) -> dict[str, Any]:
        """202 ``{jobId, job:{status, total, done, failed, …}, assignment:{id, title, url}, cardMarkdown}``."""
        body: dict[str, Any] = {"assignmentId": assignment_id}
        if submission_ids:
            body["submissionIds"] = submission_ids
        return self._call("POST", "grade", body)

    # ------------------------------------------------------------------ personal grading batches + LMS (§2.9)
    def summary(self, assignment_id: str) -> dict[str, Any]:
        """``GET /internal/edu/assignments/:id/summary`` → ``BatchSummary {assignment, rows:[{submissionId,
        studentName, total, max, status, flagged}], stats:{graded, total, mean, median}, lms?}`` + ``{url, cardMarkdown}``."""
        return self._call("GET", f"assignments/{quote(assignment_id, safe='')}/summary", timeout=30)

    def lms_courses(self, provider: str) -> list[dict[str, Any]]:
        """``GET /internal/edu/lms/:provider/courses`` → ``[{id, name, section?, students?, url?}]``."""
        return self._call("GET", f"lms/{quote(provider, safe='')}/courses", timeout=60)

    def lms_work(self, provider: str, course_id: str) -> list[dict[str, Any]]:
        """``GET /internal/edu/lms/:provider/courses/:courseId/work`` → ``[{id, title, dueAt, maxPoints,
        submissionCount, passback?, url?}]``."""
        return self._call("GET", f"lms/{quote(provider, safe='')}/courses/{quote(course_id, safe='')}/work", timeout=120)

    def lms_import(self, provider: str, course_id: str, work_id: str) -> dict[str, Any]:
        """``POST /internal/edu/lms/:provider/import {courseId, workId}`` → ``PersonalBatch`` + ``{url, cardMarkdown}``
        (the handed-in submissions are pulled in with the students' LMS names)."""
        return self._call("POST", f"lms/{quote(provider, safe='')}/import", {"courseId": course_id, "workId": work_id}, timeout=600)

    def passback(self, assignment_id: str, submission_ids: list[str] | None = None) -> dict[str, Any]:
        """``POST /internal/edu/assignments/:id/passback {submissionIds?}`` → ``{sent, failed:[{submissionId, error}]}``
        (reviewed submissions only)."""
        body: dict[str, Any] = {"submissionIds": submission_ids} if submission_ids else {}
        return self._call("POST", f"assignments/{quote(assignment_id, safe='')}/passback", body, timeout=180)

    def event(self, kind: str, payload: dict[str, Any], **ids: Any) -> None:
        try:
            self._call("POST", "events", {"kind": kind, "payload": payload, **{k: v for k, v in ids.items() if v}}, timeout=5)
        except EduError:
            pass


_client: EduClient | Any = None


def get() -> EduClient | Any:
    global _client
    if _client is None:
        _client = EduClient()
    return _client


def set_client(c: Any) -> None:
    """Tests: install a fake (``None`` restores the real socket client)."""
    global _client
    _client = c


def dumps(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, default=str)
