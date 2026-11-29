"""Education in the instance agent (docs/education/CONTRACT.md §2.4, §4, §5).

* ``route``: the gateway-only socket endpoints ``/edu/*`` behind the ``hermes_cloud_edu`` tools. An allow-list of
  routes is proxied to control's ``/internal/edu/*`` with the instance token (the plugin never sees it);
  ``/edu/blobs`` streams a local file to control's blob store and ``/edu/guard`` is the Socratic guard.
* ``rewrite_chat``: a chat request with ``metadata.edu = {mode, setId, classId, assignmentId}`` gets an ``<edu>``
  block in its per-turn system message (``system_message`` / ``instructions``): the effective tutor mode (a class
  policy overrides the student's chip), whether final answers are allowed, and the set/class/assignment in focus.
  Policy comes from ``GET /internal/edu/context`` (cached 60 s).
* ``stream_filter``: on a strict turn (final answers off, or Socratic mode locked by the class) the tunnel runs the
  chat SSE stream through ``GuardedStream``: assistant deltas are held back (tool events still stream live, plus one
  ``assistant.commentary`` "Vixi is thinking…"), the finished text goes through ``guard``, and the possibly rewritten
  text is then sent as deltas, with ``assistant.completed`` / ``run.completed`` carrying the same text. Nothing a
  student could read flashes on screen before the guard has seen it. Other turns stream unchanged.
* ``guard``: when the session's policy is strict, the plugin's ``transform_llm_output`` hook sends each
  final reply here. A heuristic plus a cheap model (LiteLLM proxy, Anthropic messages API, the instance's own key)
  decide whether it gives the answer away; if so the reply is re-asked once on that model with a hint-only
  instruction (the draft as context) and the hint-only version replaces it. No model configured → the heuristic
  decides and a fixed hint-first reply replaces a flagged one. Both events go to control as ``tutor_turn``.
* school safety: ``context.safety`` (``EduSafety``: schoolId, under13, contentFilter, browsing; missing on older control
  → no restrictions). With the content filter on (always under 13) every chat turn gets the safety rules in its
  ``<edu>`` block and is guarded: ``unsafe_heuristic`` (a short, conservative pattern list) replaces a clearly unsafe
  reply with ``SAFE_FALLBACK``. Guard errors fail open, except under 13 where they fail closed. ``browsing: false`` is
  stated in the block; the plugin's ``pre_tool_call`` hook blocks the web tools themselves (hermes_plugin/edu.py).
"""
from __future__ import annotations

import asyncio
import json
import logging
import mimetypes
import re
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, AsyncIterator, Awaitable, Callable
from urllib.parse import parse_qs, quote, unquote, urlencode

import httpx

from .hermes_plugin.edu_safety import (BROWSING_OFF, NO_SAFETY, SAFE_FALLBACK, safety_lines,  # noqa: F401
                                       safety_of, unsafe_heuristic)

log = logging.getLogger("hermes_cloud.edu")

ControlProxy = Callable[..., Awaitable[tuple[int, Any]]]
UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
KINDS = "sets|notes|decks|quizzes|plans|assignments"
LMS = "(?:classroom|canvas)"
COURSE = r"[A-Za-z0-9_.:~%-]{1,200}"  # Classroom / Canvas course ids (one path segment)
# (method, path regex, allowed query keys) proxied to control /internal/edu/<path>
ROUTES: tuple[tuple[str, re.Pattern[str], tuple[str, ...]], ...] = (
    ("GET", re.compile(rf"(?:{KINDS})/{UUID}"), ("key",)),
    ("GET", re.compile(rf"grading-jobs/{UUID}"), ()),
    ("GET", re.compile(rf"assignments/{UUID}/summary"), ()),
    ("GET", re.compile(rf"lms/{LMS}/courses(?:/{COURSE}/work)?"), ()),
    ("GET", re.compile(rf"classes/{UUID}/submissions"), ("status",)),
    ("GET", re.compile(rf"insights/{UUID}"), ()),
    ("GET", re.compile(r"mistakes"), ("setId", "classId", "limit")),
    ("POST", re.compile(rf"(?:{KINDS}|rubric)"), ()),
    ("POST", re.compile(rf"sets/{UUID}/sources"), ()),
    ("POST", re.compile(r"search|grade|events|submissions/import|submissions/bulk(?:/confirm)?"), ()),
    ("POST", re.compile(rf"lms/{LMS}/import|assignments/{UUID}/passback"), ()),
)
CHAT_RE = re.compile(r"/api/sessions/([^/]+)/chat(?:/stream)?")
STREAM_RE = re.compile(r"/api/sessions/([^/]+)/chat/stream")
THINKING = "Vixi is thinking…"
STREAM_GUARD_TIMEOUT = 50.0   # the guard's model calls; past this the heuristic decides
STREAM_KEEPALIVE = 10.0       # SSE comment while the guard runs, so proxies keep the stream open
DELTA_CHARS = 48              # re-emitted delta size
MODES = ("explain", "socratic", "cram")
DEFAULT_POLICY = {"tutorMode": "student_choice", "allowFinalAnswers": True, "transcriptsVisible": False,
                  "aiGradingRequiresApproval": True}
CONTEXT_TTL = 60.0
MAX_SESSIONS = 500

HINT_ONLY_SYSTEM = (
    "You are Vixi, a Socratic tutor. The student's teacher does not allow final answers for this work. Rewrite the "
    "draft reply so it only guides: keep the encouraging tone and any correct explanation of the underlying idea, "
    "give at most the next step as a hint, and end with one question that asks the student to do that step "
    "themselves. Never state the final answer, the final number or expression, or a complete worked solution. Keep "
    "LaTeX math ($...$). Reply with the rewritten message only.")
DETECT_SYSTEM = (
    "You check a tutor's reply to a student. Answer with JSON only: {\"final_answer\": true|false}. true when the reply "
    "states the final answer to the student's problem (a final number, expression, choice or conclusion the student "
    "was supposed to find) or a complete worked solution; false when it only gives hints, asks questions, explains "
    "concepts, or checks the student's own attempt.")
FALLBACK_HINT_SOCRATIC = (
    "Your teacher set this class to Socratic mode, so I'll guide you instead of solving it. What do you already "
    "know about this problem, and what would you try first? Tell me what you've got and I'll give you a hint for "
    "the next step.")
FALLBACK_HINT = (
    "Your teacher has turned off final answers for this work, so I'll guide you instead of solving it. Let's take "
    "it one step at a time: what do you already know about this problem, and what would you try first? Tell me "
    "what you've got so far and I'll give you a hint for the next step.")

_FINAL_PATTERNS = [
    re.compile(r"\b(?:the\s+)?(?:final\s+)?answers?\s*(?:is|are|=|:)", re.I),
    re.compile(r"\\boxed\{"),
    re.compile(r"\*\*\s*(?:final\s+)?answer\s*:?\s*\*\*", re.I),
    re.compile(r"\b(?:therefore|thus|hence|so)\b[^.\n]{0,80}?(?:=|\\approx|≈)\s*\$?\s*-?[\d\\(]", re.I),
    re.compile(r"(?:^|\n)\s*\$*\s*[A-Za-z](?:_\w+)?\s*=\s*-?\d+(?:[./]\d+)?\s*\$*\s*\.?\s*(?:$|\n)"),
    re.compile(r"\b(?:the\s+)?(?:solution|result|roots?)\s+(?:is|are)\b", re.I),
    re.compile(r"\b(?:correct|right)\s+(?:answer|choice|option)\s+is\b", re.I),
]


def final_answer_heuristic(text: str) -> tuple[bool, bool]:
    """(clearly gives a final answer, worth a model check)."""
    t = text or ""
    hit = any(p.search(t) for p in _FINAL_PATTERNS)
    suspicious = hit or bool(re.search(r"=|\d", t))
    return hit, suspicious


class EduSidecar:
    def __init__(self, control_proxy: ControlProxy, *, http: httpx.AsyncClient, api_url: str, instance_token: str,
                 home: Path, model_proxy_url: str = "", model_key: str = "", guard_model: str = "gemini-3.8-flash",
                 check_path: Callable[[str], Path] | None = None) -> None:
        self.control = control_proxy
        self.http = http
        self.api_url = api_url
        self.token = instance_token
        self.home = home
        self.model_proxy_url = model_proxy_url.rstrip("/")
        self.model_key = model_key
        self.guard_model = guard_model
        self.check_path = check_path
        self._ctx: tuple[float, dict[str, Any] | None] = (0.0, None)
        self._ctx_lock = asyncio.Lock()
        self.sessions: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self.strict_turns: OrderedDict[str, float] = OrderedDict()  # session id → strict turn started (monotonic)

    # ------------------------------------------------------------------ context (cached)
    async def context(self, force: bool = False) -> dict[str, Any] | None:
        at, data = self._ctx
        if not force and at and time.monotonic() - at < CONTEXT_TTL:
            return data
        async with self._ctx_lock:
            at, data = self._ctx
            if not force and at and time.monotonic() - at < CONTEXT_TTL:
                return data
            status, payload = await self.control("GET", "/internal/edu/context", timeout=4.0)
            if status == 200 and isinstance(payload, dict):
                self._ctx = (time.monotonic(), payload)
                return payload
            log.info("edu: context unavailable (%s)", status)
            self._ctx = (time.monotonic(), data)  # stale beats nothing; don't retry a failing control every turn
            return data

    # ------------------------------------------------------------------ socket routes
    async def route(self, method: str, target: str, data: Any) -> tuple[int, Any]:
        path, _, qs = target.partition("?")
        rest = path.split("/", 2)[2] if path.count("/") >= 2 else ""
        rest = rest.strip("/")
        if rest == "context" and method == "GET":
            ctx = await self.context()
            if ctx is None:
                return 503, {"error": {"code": "unavailable", "message": "education context unavailable"}}
            return 200, ctx
        if rest == "blobs" and method == "POST":
            return await self.upload_blob(data)
        if rest == "guard" and method == "POST":
            return 200, await self.guard(data if isinstance(data, dict) else {})
        for m, rx, keys in ROUTES:
            if m == method and rx.fullmatch(rest):
                q = {k: v[0] for k, v in parse_qs(qs).items() if k in keys and v}
                ctl = "/internal/edu/" + "/".join(quote(unquote(seg), safe="") for seg in rest.split("/"))
                if q:
                    ctl += "?" + urlencode(q)
                slow = rest.endswith(("/sources", "/passback", "/work")) or rest in ("submissions/import", "submissions/bulk/confirm",
                                                                                   "grade", "assignments", "quizzes")
                # a combined class scan renders every PDF page and reads each name box, and an LMS import downloads
                # every attachment: allow minutes
                timeout = 600.0 if rest == "submissions/bulk" or (rest.startswith("lms/") and rest.endswith("/import")) else 180.0 if slow else 30.0
                status, payload = await self.control(method, ctl, data if method == "POST" else None, timeout=timeout)
                if method == "POST" and status < 300 and (rest == "sets" or rest.startswith("sets/")):
                    self._ctx = (0.0, self._ctx[1])  # new set/class: refresh the context on next read
                return status, payload
        return 404, {"error": {"code": "not_found", "message": f"/edu/{rest}"}}

    async def upload_blob(self, data: Any) -> tuple[int, Any]:
        """Stream a local file (workspace or file store) to control ``POST /internal/blobs`` (raw body) → {key}."""
        if not isinstance(data, dict) or not isinstance(data.get("path"), str):
            return 400, {"error": {"code": "invalid", "message": "path is required"}}
        try:
            p = self.check_path(data["path"]) if self.check_path else Path(data["path"])
        except Exception as e:  # noqa: BLE001 - FileError carries status/code
            return getattr(e, "status", 400), {"error": {"code": getattr(e, "code", "invalid"), "message": str(e)}}
        if not (self.api_url and self.token):
            return 503, {"error": {"code": "instance_unavailable", "message": "control plane not configured"}}
        mime = mimetypes.guess_type(p.name)[0] or "application/octet-stream"

        async def chunks():
            with p.open("rb") as fh:
                while True:
                    b = await asyncio.to_thread(fh.read, 1 << 20)
                    if not b:
                        return
                    yield b
        try:
            r = await self.http.post(self.api_url + "/internal/blobs", content=chunks(),
                                     headers={"Authorization": f"Instance {self.token}", "Content-Type": mime,
                                              "Content-Length": str(p.stat().st_size), "X-File-Name": quote(p.name)},
                                     timeout=600.0)
        except httpx.HTTPError as exc:
            return 502, {"error": {"code": "instance_unavailable", "message": type(exc).__name__}}
        try:
            payload = r.json()
        except ValueError:
            payload = {"error": {"code": "invalid", "message": "non-JSON response from control"}}
        return r.status_code, payload

    # ------------------------------------------------------------------ chat rewrite
    async def rewrite_chat(self, method: str, path: str, body: bytes) -> bytes:
        """Moves ``metadata.edu`` into an ``<edu>`` block of the turn's system message; other bodies unchanged."""
        if method.upper() != "POST" or not body:
            return body
        p = path.split("?", 1)[0]
        m = CHAT_RE.fullmatch(p)
        if not m and p != "/v1/runs":
            return body
        if m:
            self.strict_turns.pop(unquote(m.group(1)), None)  # decided again for this turn below
        has_meta = b'"edu"' in body
        if not has_meta and not self.restrictive(self._ctx[1]):
            # no chip: only a teacher policy on an active assignment (context.policy) adds the block; the cached
            # context decides cheaply (one control read per minute at most)
            if time.monotonic() - self._ctx[0] >= CONTEXT_TTL:
                ctx = await self.context()
                if not self.restrictive(ctx):
                    return body
            else:
                return body
        try:
            d = json.loads(body)
        except ValueError:
            return body
        if not isinstance(d, dict):
            return body
        meta = d.get("metadata")
        edu: Any = {}
        if isinstance(meta, dict) and "edu" in meta:
            edu = meta.pop("edu")
            if not meta:
                d.pop("metadata", None)
        if not isinstance(edu, dict):
            edu = {}
        ctx = await self.context()
        if not edu and not self.restrictive(ctx):
            return json.dumps(d).encode() if has_meta else body
        state = self.effective(edu, ctx)
        block = self.block(state)
        # session chat reads system_message (or instructions); /v1/runs reads instructions
        field = ("system_message" if "system_message" in d or "instructions" not in d else "instructions") if m else "instructions"
        prev = d.get(field)
        d[field] = (prev + "\n\n" if isinstance(prev, str) and prev.strip() else "") + block
        sid = unquote(m.group(1)) if m else (d.get("session_id") if isinstance(d.get("session_id"), str) else None)
        if sid:
            user = d.get("message") if m else d.get("input")
            state["lastUser"] = user if isinstance(user, str) else _text_of(user)
            prev_state = self.sessions.get(sid) or {}
            if prev_state.get("guardCache"):
                state["guardCache"] = prev_state["guardCache"]
            self.sessions[sid] = state
            self.sessions.move_to_end(sid)
            while len(self.sessions) > MAX_SESSIONS:
                self.sessions.popitem(last=False)
            if m and (self.strict(state) or self.filtered(state)):
                self.strict_turns[sid] = time.monotonic()
                while len(self.strict_turns) > MAX_SESSIONS:
                    self.strict_turns.popitem(last=False)
        return json.dumps(d).encode()

    @staticmethod
    def filtered(st: dict[str, Any] | None) -> bool:
        """Replies go through the school content filter."""
        return bool(st) and bool((st.get("safety") or {}).get("contentFilter"))

    @staticmethod
    def strict(st: dict[str, Any] | None) -> bool:
        """Replies must not give final answers: the teacher turned them off, or locked the class in Socratic mode."""
        return bool(st) and (st.get("allowFinalAnswers") is False or (bool(st.get("locked")) and st.get("mode") == "socratic"))

    def stream_filter(self, method: str, path: str) -> Callable[[AsyncIterator[bytes]], AsyncIterator[bytes]] | None:
        """Tunnel hook: a wrapper for this chat stream's SSE bytes when the turn is strict or content-filtered, else
        None (unchanged)."""
        if method.upper() != "POST":
            return None
        m = STREAM_RE.fullmatch(path.split("?", 1)[0])
        if not m:
            return None
        sid = unquote(m.group(1))
        if self.strict_turns.pop(sid, None) is None:
            return None
        return lambda chunks: GuardedStream(self, sid).run(chunks)

    async def guard_text(self, sid: str, text: str) -> str:
        """The text the student may see: the guard's rewrite, or (guard too slow / failing) the heuristic's call."""
        try:
            res = await asyncio.wait_for(self.guard({"sessionId": sid, "text": text}), STREAM_GUARD_TIMEOUT)
        except Exception as exc:  # noqa: BLE001 - never let a guard failure leak a final answer
            log.info("edu guard (stream) failed: %s", type(exc).__name__)
            st = self.sessions.get(sid)
            sf = (st or {}).get("safety") or safety_of(self._ctx[1])
            if sf.get("under13"):
                return SAFE_FALLBACK  # under 13: fail closed
            return self._fallback(st) if self.strict(st) and final_answer_heuristic(text)[0] else text
        if res.get("action") == "replace" and isinstance(res.get("text"), str):
            return res["text"]
        return text

    @staticmethod
    def _fallback(st: dict[str, Any] | None) -> str:
        return FALLBACK_HINT if (st or {}).get("allowFinalAnswers") is False or not st else FALLBACK_HINT_SOCRATIC

    @staticmethod
    def restrictive(ctx: dict[str, Any] | None) -> bool:
        """context.policy (control: the strictest active-assignment policy) binds the tutor in every chat."""
        gp = (ctx or {}).get("policy")
        if isinstance(gp, dict) and (gp.get("allowFinalAnswers") is False or gp.get("tutorMode") in MODES):
            return True
        sf = safety_of(ctx)  # school safety rules bind every chat too
        return bool(sf["contentFilter"]) or not sf["browsing"]

    @staticmethod
    def effective(meta: dict[str, Any], ctx: dict[str, Any] | None) -> dict[str, Any]:
        ctx = ctx or {}
        want = meta.get("mode") if meta.get("mode") in MODES else None
        set_id, class_id, asg_id = (str(meta[k]) if isinstance(meta.get(k), str) else None
                                    for k in ("setId", "classId", "assignmentId"))
        asg = next((a for a in ctx.get("activeAssignments") or [] if isinstance(a, dict) and a.get("id") == asg_id), None)
        class_id = class_id or (asg or {}).get("classId")
        cls = next((c for c in ctx.get("classes") or [] if isinstance(c, dict) and c.get("id") == class_id), None)
        st = next((s for s in ctx.get("sets") or [] if isinstance(s, dict) and s.get("id") == set_id), None)
        # control merges class + assignment policy into each active assignment's `policy`; context.policy is the
        # strictest active one (with `source`), and it binds every chat of a student, chip or not (contract §2.7)
        policy = dict(DEFAULT_POLICY)
        for src in ((cls or {}).get("policy"), (asg or {}).get("policy")):
            if isinstance(src, dict):
                policy.update({k: v for k, v in src.items() if v is not None and k != "source"})
        role = (cls or {}).get("role") or ("student" if asg else None)
        staff = role in ("teacher", "ta")
        gp = ctx.get("policy") if isinstance(ctx.get("policy"), dict) else {}
        source = None
        if not staff and gp:
            if gp.get("allowFinalAnswers") is False and policy.get("allowFinalAnswers", True):
                policy["allowFinalAnswers"] = False
                source = gp.get("source")
            if policy.get("tutorMode") not in MODES and gp.get("tutorMode") in MODES:
                policy["tutorMode"] = gp["tutorMode"]
                source = source or gp.get("source")
        if source and not asg_id and isinstance(source, dict):
            sa = next((a for a in ctx.get("activeAssignments") or [] if isinstance(a, dict) and a.get("id") == source.get("assignmentId")), None)
            if sa:
                asg, asg_id = sa, sa["id"]
                class_id = class_id or sa.get("classId")
                cls = cls or next((c for c in ctx.get("classes") or [] if isinstance(c, dict) and c.get("id") == class_id), None)
                role = role or "student"
        locked = not staff and policy.get("tutorMode") in MODES
        mode = policy["tutorMode"] if locked else (want or "explain")
        allow = True if staff else bool(policy.get("allowFinalAnswers", True))
        if not allow:
            mode = "socratic"
        return {"mode": mode, "locked": locked, "requested": want, "allowFinalAnswers": allow, "role": role,
                "set": {"id": set_id, "title": (st or {}).get("title")} if set_id else None,
                "class": {"id": class_id, "name": (cls or {}).get("name") or (asg or {}).get("className")} if class_id else None,
                "assignment": {"id": asg_id, "title": (asg or {}).get("title"), "dueAt": (asg or {}).get("dueAt")} if asg_id else None,
                "safety": safety_of(ctx), "at": time.time()}

    @staticmethod
    def block(s: dict[str, Any]) -> str:
        lines = ["<edu>"]
        why = ""
        if s["locked"]:
            why = " (set by the class policy; the student's own choice does not apply)"
        elif s.get("requested"):
            why = " (chosen by the user)"
        lines.append(f"mode: {s['mode']}{why}")
        if not s["allowFinalAnswers"]:
            lines.append("final answers: NOT allowed (teacher policy). Use the Socratic hint ladder whatever the student "
                         "asks: never state the final answer or a complete solution. Replies are checked.")
        if s.get("set"):
            t = s["set"].get("title")
            lines.append(f"study set: {t + ' ' if t else ''}(set_id {s['set']['id']}); ground answers with study_search")
        if s.get("class"):
            n = s["class"].get("name")
            lines.append(f"class: {n + ' ' if n else ''}(class_id {s['class']['id']}); the user is "
                         f"{'a ' + s['role'] if s.get('role') else 'a member'}")
        if s.get("assignment"):
            a = s["assignment"]
            due = f", due {a['dueAt']}" if a.get("dueAt") else ""
            lines.append(f"assignment: {a.get('title') or ''} (assignment_id {a['id']}{due}); help them learn, "
                         "don't do the assignment for them")
        lines += safety_lines(s.get("safety") or NO_SAFETY)
        lines.append("</edu>")
        return "\n".join(lines)

    # ------------------------------------------------------------------ Socratic guard
    async def guard(self, d: dict[str, Any]) -> dict[str, Any]:
        sid, text = d.get("sessionId"), d.get("text")
        if not isinstance(text, str) or not text.strip():
            return {"action": "pass"}
        st = self.sessions.get(sid) if isinstance(sid, str) else None
        if st is None:
            # a chat that never passed rewrite_chat (messaging channels…): the account's safety rules still apply
            sf = safety_of(await self.context())
            if sf["contentFilter"] and self._unsafe(text, sf):
                log.info("edu safety: reply replaced (no session state)")
                return {"action": "replace", "text": SAFE_FALLBACK, "detector": "safety"}
            return {"action": "pass"}
        if not (self.strict(st) or self.filtered(st)):
            return {"action": "pass"}
        # The stream filter and the plugin's output hook may both see the same final text: decide once per text.
        cache: OrderedDict[str, dict[str, Any]] = st.setdefault("guardCache", OrderedDict())
        key = _digest(text)
        if key in cache:
            return dict(cache[key])
        if self.filtered(st) and self._unsafe(text, st["safety"]):
            log.info("edu safety: reply replaced")
            res = {"action": "replace", "text": SAFE_FALLBACK, "detector": "safety"}
            cache[key] = res
            cache[_digest(SAFE_FALLBACK)] = {"action": "pass", "detector": "safety"}
            while len(cache) > 32:
                cache.popitem(last=False)
            return dict(res)
        if not self.strict(st):
            return {"action": "pass"}
        if d.get("turnId") and st.get("guardedTurn") == d["turnId"]:
            return {"action": "pass"}
        st["guardedTurn"] = d.get("turnId")
        res = await self._decide(st, sid, text)
        if res.get("action") == "replace" and self.filtered(st) and self._unsafe(res["text"], st["safety"]):
            res = {"action": "replace", "text": SAFE_FALLBACK, "detector": "safety"}  # the rewrite must be safe too
        cache[key] = res
        if res.get("action") == "replace":
            cache[_digest(res["text"])] = {"action": "pass", "detector": res.get("detector")}
        while len(cache) > 32:
            cache.popitem(last=False)
        return dict(res)

    @staticmethod
    def _unsafe(text: str, sf: dict[str, Any]) -> bool:
        """The content-filter decision; a heuristic error fails open, except under 13 (fails closed)."""
        try:
            return unsafe_heuristic(text, bool(sf.get("under13")))
        except Exception as exc:  # noqa: BLE001
            log.info("edu safety: heuristic failed (%s)", type(exc).__name__)
            return bool(sf.get("under13"))

    async def _decide(self, st: dict[str, Any], sid: Any, text: str) -> dict[str, Any]:
        hit, suspicious = final_answer_heuristic(text)
        detector = "heuristic"
        flagged = hit
        if self.model_proxy_url and self.model_key and suspicious:
            verdict = await self._detect(st.get("lastUser") or "", text)
            if verdict is not None:
                flagged, detector = verdict, "model"
        if not flagged:
            return {"action": "pass", "detector": detector}
        await self._event(st, {"action": "flagged", "detector": detector, "sessionId": sid})
        new = await self._reask(st.get("lastUser") or "", text) if self.model_proxy_url and self.model_key else None
        if new and not final_answer_heuristic(new)[0]:
            await self._event(st, {"action": "rewritten", "detector": detector, "sessionId": sid})
            return {"action": "replace", "text": new, "detector": detector}
        await self._event(st, {"action": "redacted", "detector": detector, "sessionId": sid})
        return {"action": "replace", "text": self._fallback(st), "detector": detector}

    async def _model(self, system: str, user: str, max_tokens: int) -> str | None:
        try:
            r = await self.http.post(
                self.model_proxy_url + "/v1/messages",
                headers={"x-api-key": self.model_key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
                json={"model": self.guard_model, "max_tokens": max_tokens, "system": system,
                      "messages": [{"role": "user", "content": user}]}, timeout=30.0)
            if r.status_code != 200:
                log.info("edu guard: model answered %s", r.status_code)
                return None
            parts = r.json().get("content") or []
            return "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip() or None
        except (httpx.HTTPError, ValueError, AttributeError) as exc:
            log.info("edu guard: model call failed (%s)", type(exc).__name__)
            return None

    async def _detect(self, user: str, reply: str) -> bool | None:
        out = await self._model(DETECT_SYSTEM, f"Student:\n{user[:4000]}\n\nTutor reply:\n{reply[:12000]}", 20)
        if not out:
            return None
        m = re.search(r'"final_answer"\s*:\s*(true|false)', out)
        return (m.group(1) == "true") if m else None

    async def _reask(self, user: str, draft: str) -> str | None:
        return await self._model(HINT_ONLY_SYSTEM, f"Student's message:\n{user[:4000]}\n\nDraft reply:\n{draft[:12000]}", 1200)

    async def _event(self, st: dict[str, Any], payload: dict[str, Any]) -> None:
        body: dict[str, Any] = {"kind": "tutor_turn", "payload": {**payload, "mode": st.get("mode"),
                                                                  "assignmentId": (st.get("assignment") or {}).get("id")}}
        if st.get("class"):
            body["classId"] = st["class"]["id"]
        if st.get("set"):
            body["setId"] = st["set"]["id"]
        try:
            status, _ = await self.control("POST", "/internal/edu/events", body)
            if status >= 300:
                log.info("edu: tutor_turn event answered %s", status)
        except Exception:  # noqa: BLE001 - analytics must never break a reply
            log.info("edu: tutor_turn event failed")


def _digest(text: str) -> str:
    import hashlib

    return hashlib.sha256(text.strip().encode("utf-8", "replace")).hexdigest()[:32]


class GuardedStream:
    """One strict chat turn's SSE stream (``event: <name>`` / ``data: <json>``, or ``data`` with a ``type``).

    ``assistant.delta`` events are held; at ``assistant.completed`` (or the end of the run) the held text, or the
    event's authoritative ``content``, goes through the guard and is re-emitted as deltas in the upstream's own
    format, followed by the event with the same text. Every other event passes through untouched and in order."""

    def __init__(self, side: EduSidecar, sid: str) -> None:
        self.side = side
        self.sid = sid
        self.held: list[str] = []
        self.template: dict[str, Any] | None = None   # a held delta's JSON (run_id …) to re-emit with
        self.delta_key = "delta"
        self.named = True                              # upstream uses `event:` lines
        self.thinking_sent = False
        self.last_final: str | None = None

    async def run(self, chunks: AsyncIterator[bytes]) -> AsyncIterator[bytes]:
        buf = b""
        try:
            async for chunk in chunks:
                buf += chunk
                while True:
                    m = re.search(rb"\r?\n\r?\n", buf)
                    if not m:
                        break
                    raw, buf = buf[:m.end()], buf[m.end():]
                    async for out in self._event(raw):
                        yield out
            if buf.strip():
                async for out in self._event(buf + b"\n\n"):
                    yield out
            if self.held:
                async for out in self._flush(None, None):
                    yield out
        finally:
            aclose = getattr(chunks, "aclose", None)
            if aclose:
                await aclose()

    @staticmethod
    def parse(raw: bytes) -> tuple[str | None, Any, bool]:
        """(event name, data (JSON-decoded when possible), had an `event:` line)."""
        name, data_lines = None, []
        for line in raw.decode("utf-8", "replace").splitlines():
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:][1:] if line[5:6] == " " else line[5:])
        text = "\n".join(data_lines)
        try:
            data: Any = json.loads(text) if text else None
        except ValueError:
            data = text
        named = name is not None
        if name is None and isinstance(data, dict):
            name = data.get("type") or data.get("event")
        return (str(name) if name else None), data, named

    def _encode(self, name: str, data: dict[str, Any]) -> bytes:
        if self.named:
            return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode()
        return f"data: {json.dumps({'type': name, **data}, ensure_ascii=False)}\n\n".encode()

    async def _event(self, raw: bytes) -> AsyncIterator[bytes]:
        name, data, named = self.parse(raw)
        if name == "assistant.delta" and isinstance(data, dict):
            key = next((k for k in ("delta", "text", "content") if isinstance(data.get(k), str)), "delta")
            if self.template is None:
                self.template = {k: v for k, v in data.items() if k not in ("delta", "text", "content", "type")}
                self.delta_key, self.named = key, named
            self.held.append(str(data.get(key) or ""))
            if not self.thinking_sent:
                self.thinking_sent = True
                yield self._encode("assistant.commentary", {**self.template, "text": THINKING})
            return
        if name == "assistant.completed" and isinstance(data, dict):
            async for out in self._flush(data, name, named):
                yield out
            return
        if name == "run.completed" and isinstance(data, dict):
            if self.held:
                async for out in self._flush(None, None):
                    yield out
            fr = data.get("final_response")
            if isinstance(fr, str) and fr.strip():
                data = {**data, "final_response": self.last_final if self.last_final is not None else await self.side.guard_text(self.sid, fr)}
                yield self._reencode(name, data, named)
                return
            yield raw
            return
        if name in ("run.failed", "run.cancelled", "done") and self.held:
            async for out in self._flush(None, None):
                yield out
        yield raw

    def _reencode(self, name: str, data: dict[str, Any], named: bool) -> bytes:
        if named:
            return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode()
        return f"data: {json.dumps(data, ensure_ascii=False)}\n\n".encode()

    async def _flush(self, completed: dict[str, Any] | None, name: str | None, named: bool = True) -> AsyncIterator[bytes]:
        """Guard the held text (or the completed event's content), emit it as deltas, then the completed event."""
        content = completed.get("content") if completed else None
        text = content if isinstance(content, str) and content.strip() else "".join(self.held)
        self.held = []
        final = text
        if text.strip():
            task = asyncio.ensure_future(self.side.guard_text(self.sid, text))
            try:
                while True:
                    done, _ = await asyncio.wait({task}, timeout=STREAM_KEEPALIVE)
                    if done:
                        break
                    yield b": keepalive\n\n"
                final = task.result()
            finally:
                if not task.done():
                    task.cancel()
            tpl = self.template or {}
            for i in range(0, len(final), DELTA_CHARS):
                yield self._encode("assistant.delta", {**tpl, self.delta_key: final[i:i + DELTA_CHARS]})
            self.last_final = final
        if completed is not None and name:
            out = dict(completed)
            if "content" in out or final:
                out["content"] = final
            yield self._reencode(name, out, named)


def _text_of(parts: Any) -> str:
    if isinstance(parts, list):
        return "\n".join(p.get("text", "") if isinstance(p, dict) else str(p) for p in parts
                         if isinstance(p, (dict, str)))[:8000]
    return ""
