"""Read classes and assignments from Canvas and Google Classroom, as a student.

Credentials come through a **token provider**, so the plugin does not care who runs the sign-in:

* ``TokenProvider.token(service)`` returns a bearer token for ``"canvas"`` or ``"google_classroom"``,
  or ``None``. Vixi's connectors (hosted OAuth apps) plug in here with :func:`set_token_provider`.
* Without one, Canvas uses a personal access token (``CANVAS_ACCESS_TOKEN`` and the school's Canvas
  address), and Google Classroom uses the plugin's own Google sign-in through upstream's plugin OAuth
  (``hermes auth add vixi-study:google-classroom``), which Hermes refreshes and never shows the plugin.

Everything here is read-only: courses, coursework and the student's own submission state.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from datetime import datetime, timezone, UTC
from typing import Any, Callable, Optional, Protocol

TIMEOUT = 20
MAX_PAGES = 10
CLASSROOM_API = "https://classroom.googleapis.com/v1"


class LmsError(Exception):
    """Safe to show; never contains a token."""


class TokenProvider(Protocol):
    def token(self, service: str) -> Optional[str]:
        """A bearer token for *service* (``canvas`` | ``google_classroom``), or ``None``."""


_provider: Optional[TokenProvider] = None


def set_token_provider(provider: Optional[TokenProvider]) -> None:
    """Install the connectors' token provider (``None`` removes it)."""
    global _provider
    _provider = provider


def token_provider() -> Optional[TokenProvider]:
    return _provider


@dataclass
class Course:
    source: str
    id: str
    name: str
    code: str = ""
    url: str = ""


@dataclass
class Assignment:
    source: str
    course_id: str
    course: str
    id: str
    title: str
    due: Optional[str]          # ISO 8601 UTC, None when there is no due date
    points: Optional[float]
    status: str                 # missing | submitted | graded | todo | late
    url: str = ""
    description: str = ""

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


Getter = Callable[[str, dict], tuple[Any, dict]]   # (url, params) -> (json, headers)


def _http_get(token: str) -> Getter:
    def get(url: str, params: dict) -> tuple[Any, dict]:
        full = url + (("&" if "?" in url else "?") + urllib.parse.urlencode(params, doseq=True) if params else "")
        req = urllib.request.Request(full, headers={"Authorization": f"Bearer {token}", "Accept": "application/json",
                                                    "User-Agent": "Vixi"})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                return json.loads(resp.read() or b"null"), dict(resp.headers)
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                raise LmsError(f"the school system refused the sign-in ({exc.code}); sign in again") from None
            raise LmsError(f"the school system answered {exc.code}") from None
        except (urllib.error.URLError, OSError, ValueError):
            raise LmsError("could not reach the school system") from None
    return get


def _plain(html: str, limit: int = 400) -> str:
    text = re.sub(r"<[^>]+>", " ", html or "")
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit] + ("…" if len(text) > limit else "")


# ---- Canvas -----------------------------------------------------------------------------------

def canvas_base(value: str) -> str:
    host = re.sub(r"^https?://", "", str(value or "").strip().lower()).split("/")[0]
    if host and "." not in host:
        host += ".instructure.com"
    if not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", host or ""):
        raise LmsError("canvas_url must be your school's Canvas address, e.g. school.instructure.com")
    return f"https://{host}"


class Canvas:
    source = "canvas"

    def __init__(self, base_url: str, get: Getter):
        self.base = base_url.rstrip("/")
        self._get = get

    def _pages(self, path: str, params: dict) -> list[dict]:
        url, out = f"{self.base}/api/v1{path}", []
        params = dict(params, per_page=100)
        for _ in range(MAX_PAGES):
            data, headers = self._get(url, params)
            out.extend(data if isinstance(data, list) else [])
            nxt = _next_link(headers.get("Link") or headers.get("link") or "")
            if not nxt or urllib.parse.urlsplit(nxt).netloc != urllib.parse.urlsplit(self.base).netloc:
                break
            url, params = nxt, {}
        return out

    def courses(self) -> list[Course]:
        rows = self._pages("/courses", {"enrollment_state": "active", "enrollment_type": "student"})
        return [Course("canvas", str(c["id"]), str(c.get("name") or ""), str(c.get("course_code") or ""),
                       f"{self.base}/courses/{c['id']}") for c in rows if isinstance(c, dict) and "id" in c]

    def assignments(self, course: Course) -> list[Assignment]:
        rows = self._pages(f"/courses/{course.id}/assignments", {"include[]": "submission", "order_by": "due_at"})
        out = []
        for a in rows:
            sub = a.get("submission") or {}
            if sub.get("missing"):
                status = "missing"
            elif sub.get("workflow_state") == "graded":
                status = "graded"
            elif sub.get("submitted_at"):
                status = "late" if sub.get("late") else "submitted"
            else:
                status = "todo"
            out.append(Assignment("canvas", course.id, course.name, str(a.get("id")), str(a.get("name") or ""),
                                  _iso(a.get("due_at")), a.get("points_possible"), status,
                                  str(a.get("html_url") or ""), _plain(a.get("description") or "")))
        return out


def _next_link(header: str) -> Optional[str]:
    for part in header.split(","):
        m = re.match(r'\s*<([^>]+)>\s*;\s*rel="?next"?', part)
        if m:
            return m.group(1)
    return None


# ---- Google Classroom ---------------------------------------------------------------------------

class Classroom:
    source = "google_classroom"

    def __init__(self, get: Getter, base_url: str = CLASSROOM_API):
        self._get, self.base = get, base_url.rstrip("/")

    def _pages(self, path: str, key: str, params: dict) -> list[dict]:
        out, token = [], None
        for _ in range(MAX_PAGES):
            data, _ = self._get(self.base + path, dict(params, pageSize=100, **({"pageToken": token} if token else {})))
            data = data if isinstance(data, dict) else {}
            out.extend(data.get(key) or [])
            token = data.get("nextPageToken")
            if not token:
                break
        return out

    def courses(self) -> list[Course]:
        rows = self._pages("/courses", "courses", {"studentId": "me", "courseStates": "ACTIVE"})
        return [Course("google_classroom", str(c["id"]), str(c.get("name") or ""), str(c.get("section") or ""),
                       str(c.get("alternateLink") or "")) for c in rows if "id" in c]

    def assignments(self, course: Course) -> list[Assignment]:
        work = self._pages(f"/courses/{course.id}/courseWork", "courseWork", {"orderBy": "dueDate asc"})
        subs = self._pages(f"/courses/{course.id}/courseWork/-/studentSubmissions", "studentSubmissions",
                           {"userId": "me"})
        by_work = {s.get("courseWorkId"): s for s in subs}
        out = []
        for w in work:
            sub = by_work.get(w.get("id")) or {}
            state = sub.get("state") or ""
            if sub.get("assignedGrade") is not None or state == "RETURNED":
                status = "graded"
            elif state == "TURNED_IN":
                status = "late" if sub.get("late") else "submitted"
            elif sub.get("late"):
                status = "missing"
            else:
                status = "todo"
            out.append(Assignment("google_classroom", course.id, course.name, str(w.get("id")),
                                  str(w.get("title") or ""), _classroom_due(w), w.get("maxPoints"), status,
                                  str(w.get("alternateLink") or ""), _plain(w.get("description") or "")))
        return out


def _classroom_due(work: dict) -> Optional[str]:
    date = work.get("dueDate") or {}
    if not date.get("year"):
        return None
    t = work.get("dueTime") or {}
    return datetime(int(date["year"]), int(date["month"]), int(date["day"]), int(t.get("hours") or 23),
                    int(t.get("minutes") or 59), tzinfo=UTC).isoformat().replace("+00:00", "Z")


def _iso(value: Any) -> Optional[str]:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")
