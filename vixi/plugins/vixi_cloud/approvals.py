"""Phone approvals: answer the agent's approval prompts and questions from the owner's phone.

When the agent blocks on a human (upstream's ``on_human_input_request``) for a dangerous-command
approval or a single ``clarify`` question, and nobody is watching the session, this module finds the
waiting prompt, asks the Vixi API to notify the owner's phones (``POST /api/internal/approvals``),
and long-polls for the answer (``GET /api/internal/approvals/decisions``) while anything is out. An
answer is applied to the same prompt through upstream's own entry points (the gateway approval queue
that ``/approve`` and the desktop's ``approval.respond`` use; the clarify request a renderer would
answer), so the approval mode, timeouts, scopes and the denial breaker stay upstream's. A phone
approval is upstream's ``once``. How the prompt ended is reported back (``settle``), so the phones
withdraw a request answered on the computer. CONTRACT.md "Phone approvals" is the wire contract.

Two identities ask: a cloud agent with its instance token, and a desktop-local agent signed in to the
same account through the ``vixi`` model provider (the user's bearer plus a stable agent id kept in the
profile's home). Nothing here raises into the agent loop.
"""

from __future__ import annotations

import logging
import platform
import queue
import re
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Optional

import httpx

logger = logging.getLogger(__name__)

CREATE_PATH = "/api/internal/approvals"
DECISIONS_PATH = "/api/internal/approvals/decisions"
SETTLE_PATH = "/api/internal/approvals/{id}/settle"
POLL_WAIT_SEC = 25
REQUEST_TIMEOUT_SEC = 10.0
FIND_TIMEOUT_SEC = 3.0
FIND_STEP_SEC = 0.05
BODY_MAX = 4000
TTL_MAX_SEC = 3600
TTL_MIN_SEC = 30

TITLES = {"approval": "Vixi needs your approval", "question": "Vixi has a question"}

# How a human-input wait ended (``on_human_input_resolved`` outcome) → what the phones are told.
_TIMEOUT_OUTCOMES = frozenset({"timeout", "timed_out", "expired"})
_CANCEL_OUTCOMES = frozenset({"cancelled", "interrupted", "notify_failed", "undelivered", "error"})


class ApprovalsUnavailable(Exception):
    """The Vixi API has no phone approvals (an older accounts service) or refused this agent."""


def _redacted(text: str) -> str:
    """The same force-redaction ``human_input_request`` applies to the hook's ``prompt``."""
    from agent.redact import redact_approval_display
    return redact_approval_display(text, force=True)


# ── who is asking ─────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class AgentAuth:
    """A snapshot of how this agent calls the Vixi API, taken in the turn's own profile scope."""

    api_url: str
    headers: tuple[tuple[str, str], ...]
    key: str

    def header_dict(self) -> dict[str, str]:
        return {"Accept": "application/json", **dict(self.headers)}


def cloud_auth(api_url: str, token: str) -> Callable[[], Optional[AgentAuth]]:
    auth = AgentAuth(api_url, (("Authorization", f"Bearer {token}"),), "cloud")
    return lambda: auth


def _vixi_account() -> Any:
    """The ``vixi`` model provider's account module (sign-in grant), or None when it is not installed."""
    from providers import get_provider_profile

    profile = get_provider_profile("vixi")
    module = sys.modules.get(type(profile).__module__) if profile is not None else None
    return getattr(module, "account", None)


_AGENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def desktop_agent_id(home: Path) -> str:
    """This profile's stable agent id (``<home>/vixi/agent-id``), created on first use."""
    path = home / "vixi" / "agent-id"
    try:
        value = path.read_text(encoding="utf-8").strip()
        if _AGENT_ID_RE.match(value):
            return value
    except OSError:
        pass
    value = f"desk-{uuid.uuid4().hex}"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value + "\n", encoding="utf-8")
    return value


def desktop_auth() -> Optional[AgentAuth]:
    """The signed-in Vixi account of this profile, as a desktop agent; None when signed out."""
    from hermes_constants import get_hermes_home

    account = _vixi_account()
    if account is None or account.load_state() is None:
        return None
    try:
        token = account.access_token()
        api_url = account.services.account_url()
    except (account.VixiAccountError, OSError) as exc:  # signed out, unreachable: no phone approvals this time
        logger.info("vixi approvals: desktop sign-in unusable (%s)", getattr(exc, "code", type(exc).__name__))
        return None
    agent_id = desktop_agent_id(get_hermes_home())
    name = (platform.node() or "").split(".")[0].strip()[:60] or "Your computer"
    headers = (("Authorization", f"Bearer {token}"), ("X-Vixi-Agent-Id", agent_id), ("X-Vixi-Agent-Name", name))
    return AgentAuth(api_url, headers, f"desktop:{agent_id}")


# ── the Vixi API ──────────────────────────────────────────────────────────────────────────────────


class ApprovalsClient:
    def __init__(self, *, transport: httpx.BaseTransport | None = None, timeout: float = REQUEST_TIMEOUT_SEC) -> None:
        self._transport = transport
        self._timeout = timeout

    def _call(self, auth: AgentAuth, method: str, path: str, *, json: Any = None, timeout: float | None = None,
              params: dict[str, Any] | None = None) -> httpx.Response:
        with httpx.Client(transport=self._transport, timeout=timeout or self._timeout, follow_redirects=False) as c:
            return c.request(method, f"{auth.api_url}{path}", json=json, params=params, headers=auth.header_dict())

    def create(self, auth: AgentAuth, body: dict[str, Any]) -> dict[str, Any]:
        response = self._call(auth, "POST", CREATE_PATH, json=body)
        if response.status_code in (401, 403, 404, 405):
            raise ApprovalsUnavailable(f"HTTP {response.status_code}")
        response.raise_for_status()
        return response.json()

    def decisions(self, auth: AgentAuth, wait: int = POLL_WAIT_SEC) -> list[dict[str, Any]]:
        response = self._call(auth, "GET", DECISIONS_PATH, params={"wait": wait}, timeout=wait + self._timeout)
        if response.status_code in (401, 403, 404):
            raise ApprovalsUnavailable(f"HTTP {response.status_code}")
        response.raise_for_status()
        out = response.json().get("decisions")
        return out if isinstance(out, list) else []

    def settle(self, auth: AgentAuth, approval_id: str, outcome: str) -> None:
        response = self._call(auth, "POST", SETTLE_PATH.format(id=approval_id), json={"outcome": outcome})
        if response.status_code >= 400 and response.status_code != 404:
            logger.info("vixi approvals: settle answered HTTP %s", response.status_code)


# ── the waiting prompt ────────────────────────────────────────────────────────────────────────────


@dataclass
class LocalApproval:
    """A dangerous-command approval waiting in upstream's gateway approval queue."""

    session_key: str
    request_id: str
    command: str
    description: str
    risk: str

    kind = "approval"

    def apply(self, choice: str, text: Optional[str]) -> bool:
        from approval import gate
        if choice not in ("once", "deny"):
            return False
        return gate.resolve_gateway_approval(self.session_key, choice, request_id=self.request_id) > 0


def find_approval(session_key: str, prompt: str, taken: set[str]) -> Optional[LocalApproval]:
    """The newest queued approval of *session_key* that the hook's *prompt* describes."""
    from approval import gate
    if not session_key:
        return None
    for data in reversed(gate.list_gateway_approvals(session_key)):
        request_id = str(data.get("request_id") or "")
        if not request_id or request_id in taken:
            continue
        command = str(data.get("command") or "")
        if prompt and _redacted(command) != prompt:
            continue
        return LocalApproval(
            session_key=session_key, request_id=request_id, command=_redacted(command),
            description=_redacted(str(data.get("description") or "")),
            # Smart mode's own reviewer judged it dangerous and the owner is overriding, or a plugin's
            # consent (``ctx.request_consent(high_risk=True)``: a payment, a store change): only in the app.
            risk="high" if data.get("smart_denied") or data.get("high_risk") else "normal")
    return None


@dataclass
class LocalQuestion:
    """One ``clarify`` question waiting for an answer on one of upstream's surfaces."""

    store: str
    request_id: str
    question: str
    choices: list[str] = field(default_factory=list)
    qids: tuple[str, ...] = ()

    kind = "question"

    def apply(self, choice: str, text: Optional[str]) -> bool:
        answer = (text or "").strip() if choice == "reply" else None
        if choice == "reply" and not answer:
            return False
        try:
            return _QUESTION_APPLIERS[self.store](self, answer)
        except Exception:
            logger.debug("vixi approvals: applying a reply failed", exc_info=True)
            return False


def _apply_gateway_clarify(q: LocalQuestion, answer: Optional[str]) -> bool:
    from approval import clarify_gateway
    return clarify_gateway.resolve_gateway_clarify(q.request_id, answer if answer is not None else clarify_gateway.SKIPPED)


def _lock_all(lock: Callable[[str, str, Optional[str]], Any], q: LocalQuestion, answer: Optional[str]) -> bool:
    result = None
    for index, qid in enumerate(q.qids):
        result = lock(q.request_id, qid, answer if index == 0 else None)
        if result is None:
            return False
    return result == []


def _apply_tui_server(q: LocalQuestion, answer: Optional[str]) -> bool:
    from tui_gateway import server_requests
    return _lock_all(server_requests.lock_answer, q, answer)


def _apply_session_server(q: LocalQuestion, answer: Optional[str]) -> bool:
    from gateway import session_server_requests

    def lock(rid: str, qid: str, value: Optional[str]) -> Any:
        return session_server_requests.lock_answer(rid, qid, value, session_ok=lambda _sid, _events: True)

    return _lock_all(lock, q, answer)


_QUESTION_APPLIERS: dict[str, Callable[[LocalQuestion, Optional[str]], bool]] = {
    "gateway_clarify": _apply_gateway_clarify,
    "tui_server": _apply_tui_server,
    "session_server": _apply_session_server,
}


def _open_server_requests() -> list[tuple[str, str, dict, tuple]]:
    """``(store, request id, params, qids)`` of every open batch ``clarify`` server request.

    The desktop's backend (``tui_gateway``) and the gateway's attached viewers (the web app) each keep
    a process-wide table of open server→client requests; ``open_batch_clarifies`` lists the batch
    clarify cards, answered through the same ``lock_answer`` their ``clarify.lock`` verb uses."""
    found: list[tuple[str, str, dict, tuple]] = []
    for store, module_name in (("tui_server", "tui_gateway.server_requests"),
                               ("session_server", "gateway.session_server_requests")):
        module = sys.modules.get(module_name)
        if module is None:
            continue
        found.extend((store, rid, params, qids) for rid, params, qids in module.open_batch_clarifies())
    return found


def find_question(prompt: str, taken: set[str]) -> Optional[LocalQuestion]:
    """The single open clarify question whose text the hook's *prompt* carries."""
    for store, rid, params, qids in _open_server_requests():
        questions = params.get("questions") or []
        if rid in taken or len(questions) != 1 or len(qids) != 1:
            continue
        q = questions[0] if isinstance(questions[0], dict) else {}
        text = str(q.get("question") or "")
        if _redacted(text) != prompt or q.get("multi_select"):
            continue
        choices = [str(c) for c in q.get("choices") or [] if isinstance(c, str)]
        return LocalQuestion(store, rid, text, choices, qids)
    from approval import clarify_gateway
    for entry in clarify_gateway.list_pending():
        if entry.clarify_id in taken or entry.multi_select:
            continue
        if _redacted(entry.question) == prompt:
            return LocalQuestion("gateway_clarify", entry.clarify_id, entry.question, list(entry.choices or []))
    return None


def _wait_timeout(kind: str) -> Optional[int]:
    """How long upstream waits for this prompt (``approvals.timeout`` / ``clarify_timeout``), so the
    phones stop offering it when the agent stops waiting. Unlimited waits show for the longest TTL."""
    try:
        if kind == "approval":
            from approval.context import _get_approval_timeout
            seconds = _get_approval_timeout()
        else:
            from approval.clarify_gateway import get_clarify_timeout
            seconds = get_clarify_timeout()
    except Exception:
        logger.debug("vixi approvals: timeout lookup failed", exc_info=True)
        return None
    return TTL_MAX_SEC if not seconds or seconds <= 0 else int(seconds)


# ── the relay ─────────────────────────────────────────────────────────────────────────────────────


@dataclass
class _Out:
    """One request the phones have, until its prompt ends here."""

    hook_id: str
    auth: AgentAuth
    local: Any
    approval_id: str = ""
    applied: bool = False


class PhoneApprovals:
    """Hook handlers plus the background relay. ``fallback(kind, session_id)`` runs when a request
    cannot be offered with buttons (no queued prompt found, several questions at once, an older
    accounts service), so the owner still hears "Vixi needs you"."""

    def __init__(self, auth_provider: Callable[[], Optional[AgentAuth]], *, client: ApprovalsClient | None = None,
                 fallback: Callable[[str, str], None] = lambda kind, session_id: None,
                 public_url: str = "", ttl_seconds: int = 600, find_timeout: float = FIND_TIMEOUT_SEC) -> None:
        self._auth_provider = auth_provider
        self.client = client or ApprovalsClient()
        self._fallback = fallback
        self._public_url = public_url
        self._ttl = max(TTL_MIN_SEC, min(TTL_MAX_SEC, int(ttl_seconds)))
        self._find_timeout = find_timeout
        self._lock = threading.Lock()
        self._out: dict[str, _Out] = {}          # hook request id → request
        self._by_approval: dict[str, _Out] = {}  # Vixi API id → request
        self._ended: dict[str, str] = {}         # hook ids whose prompt ended before the API answered
        self._taken: set[str] = set()            # local prompt ids already offered
        self._jobs: queue.Queue[Callable[[], None]] = queue.Queue(maxsize=64)
        self._worker: threading.Thread | None = None
        self._pollers: dict[str, threading.Thread] = {}

    # ---- hooks (agent thread) ---------------------------------------------------------------------

    def on_request(self, kind: str, request_id: str, session_key: str, session_id: str, prompt: str) -> bool:
        """Offer this prompt to the phones. False when phone approvals do not apply here (the caller
        then notifies the old way); True once it is taken care of, buttons or not."""
        if kind not in ("approval", "clarify") or not request_id:
            return False
        auth = self._auth_provider()
        if auth is None:
            return False
        find = (lambda: find_approval(session_key, prompt, self._taken)) if kind == "approval" else \
            (lambda: find_question(prompt, self._taken))
        ttl = _wait_timeout(kind)
        return self._submit(lambda: self._offer(request_id, kind, session_id, auth, find, ttl))

    def on_resolved(self, request_id: str, outcome: str) -> None:
        with self._lock:
            out = self._out.pop(request_id, None)
            if out is None:
                self._ended[request_id] = outcome
                if len(self._ended) > 256:
                    self._ended.pop(next(iter(self._ended)))
                return
            self._by_approval.pop(out.approval_id, None)
            self._taken.discard(out.local.request_id)
        self._submit(lambda: self._settle(out, self._outcome(out, outcome)))

    # ---- worker ---------------------------------------------------------------------------------

    def _submit(self, job: Callable[[], None]) -> bool:
        with self._lock:
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._work, name="vixi-approvals", daemon=True)
                self._worker.start()
        try:
            self._jobs.put_nowait(job)
            return True
        except queue.Full:
            logger.warning("vixi approvals: queue full, dropping a request")
            return False

    def _work(self) -> None:
        while True:
            job = self._jobs.get()
            try:
                job()
            except Exception:
                logger.exception("vixi approvals: unexpected error")
            finally:
                self._jobs.task_done()

    def flush(self, timeout: float = 5.0) -> bool:
        done = threading.Event()
        threading.Thread(target=lambda: (self._jobs.join(), done.set()), daemon=True).start()
        return done.wait(timeout)

    def _find(self, find: Callable[[], Any]) -> Any:
        """Prompts register around the hook: an approval before it, a clarify card right after."""
        deadline = time.monotonic() + self._find_timeout
        while True:
            local = find()
            if local is not None or time.monotonic() >= deadline:
                return local
            time.sleep(FIND_STEP_SEC)

    def _offer(self, hook_id: str, kind: str, session_id: str, auth: AgentAuth, find: Callable[[], Any],
               ttl: Optional[int]) -> None:
        local = self._find(find)
        with self._lock:
            ended = hook_id in self._ended
            if local is not None and not ended:
                self._taken.add(local.request_id)
        if ended:
            return
        if local is None:
            self._fallback(kind, session_id)
            return
        out = _Out(hook_id, auth, local)
        try:
            created = self.client.create(auth, self._body(hook_id, local, ttl or self._ttl))
        except ApprovalsUnavailable as exc:
            logger.info("vixi approvals: not available (%s); sending a plain notification", exc)
            self._fallback(kind, session_id)
            return
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning("vixi approvals: request failed: %s", type(exc).__name__)
            self._fallback(kind, session_id)
            return
        out.approval_id = str(created.get("id") or "")
        with self._lock:
            ended_outcome = self._ended.pop(hook_id, None)
            if ended_outcome is None:
                self._out[hook_id] = out
                self._by_approval[out.approval_id] = out
        if ended_outcome is not None:  # answered here while the phones were being notified
            self._settle(out, self._outcome(out, ended_outcome))
            return
        self._ensure_poller(auth)

    def _body(self, hook_id: str, local: Any, ttl: int) -> dict[str, Any]:
        text = local.command if local.kind == "approval" else local.question
        body: dict[str, Any] = {
            "requestId": hook_id, "kind": local.kind, "title": TITLES[local.kind],
            "body": text[:BODY_MAX] or "(empty)", "complete": len(text) <= BODY_MAX,
            "ttlSeconds": max(TTL_MIN_SEC, min(TTL_MAX_SEC, ttl)),
            "risk": getattr(local, "risk", "normal"),
        }
        if local.kind == "approval" and local.description:
            body["detail"] = local.description[:500]
        if local.kind == "question" and local.choices:
            body["choices"] = [_redacted(c)[:200] for c in local.choices[:10]]
        if self._public_url:
            body["url"] = self._public_url
        return body

    # ---- decisions ----------------------------------------------------------------------------------

    def _ensure_poller(self, auth: AgentAuth) -> None:
        with self._lock:
            thread = self._pollers.get(auth.key)
            if thread is not None and thread.is_alive():
                return
            thread = threading.Thread(target=self._poll, args=(auth,), name="vixi-approvals-poll", daemon=True)
            self._pollers[auth.key] = thread
        thread.start()

    def _waiting(self, key: str) -> Optional[AgentAuth]:
        """The newest credentials of a request still out for this agent, or None when none is."""
        with self._lock:
            current = [o.auth for o in self._out.values() if o.auth.key == key]
            if not current:
                self._pollers.pop(key, None)
            return current[-1] if current else None

    def _poll(self, auth: AgentAuth) -> None:
        failures = 0
        while (current := self._waiting(auth.key)) is not None:
            try:
                decisions = self.client.decisions(current)
                failures = 0
            except ApprovalsUnavailable as exc:
                logger.info("vixi approvals: decisions refused (%s); the phones can no longer answer", exc)
                self._drop_all(auth.key)
                return
            except (httpx.HTTPError, ValueError):
                failures += 1
                time.sleep(min(30.0, 2.0 ** failures))
                continue
            for decision in decisions:
                self._apply(decision)

    def _drop_all(self, key: str) -> None:
        with self._lock:
            for hook_id in [h for h, o in self._out.items() if o.auth.key == key]:
                out = self._out.pop(hook_id)
                self._by_approval.pop(out.approval_id, None)
            self._pollers.pop(key, None)

    def _apply(self, decision: dict[str, Any]) -> None:
        with self._lock:
            out = self._by_approval.get(str(decision.get("id") or ""))
        if out is None:
            return
        choice, text = str(decision.get("choice") or ""), decision.get("text")
        out.applied = out.local.apply(choice, text if isinstance(text, str) else None)
        if not out.applied:
            logger.info("vixi approvals: the prompt had already ended; the phone's answer was not used")
            with self._lock:
                self._out.pop(out.hook_id, None)
                self._by_approval.pop(out.approval_id, None)
            self._settle(out, "stale")

    @staticmethod
    def _outcome(out: _Out, outcome: str) -> str:
        if out.applied:
            return "applied"
        if outcome in _TIMEOUT_OUTCOMES:
            return "timeout"
        if outcome in _CANCEL_OUTCOMES:
            return "cancelled"
        return "resolved_elsewhere"

    def _settle(self, out: _Out, outcome: str) -> None:
        if not out.approval_id:
            return
        try:
            self.client.settle(out.auth, out.approval_id, outcome)
        except httpx.HTTPError as exc:
            logger.info("vixi approvals: settle failed: %s", type(exc).__name__)
