"""Push notifications to the owner's devices through the Vixi API.

The agent calls ``POST {VIXI_API_URL}/api/internal/push`` with its instance token; the accounts
service fans the message out to the owner's registered phones and browsers. Sending is
best-effort: nothing here raises into the agent loop, and hooks hand messages to a small
background sender so a slow API never holds up a turn.
"""

from __future__ import annotations

import logging
import os
import queue
import re
import threading
import urllib.parse
from dataclasses import dataclass
from typing import Any, Optional

import httpx

logger = logging.getLogger(__name__)

ENV_API_URL = "VIXI_API_URL"
ENV_INSTANCE_TOKEN = "VIXI_INSTANCE_TOKEN"
ENV_PUBLIC_URL = "VIXI_PUBLIC_URL"

PUSH_PATH = "/api/internal/push"
TITLE_MAX = 120
BODY_MAX = 500
CATEGORY_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,39}$")
REQUEST_TIMEOUT_SEC = 5.0
QUEUE_MAX = 64


class PushError(ValueError):
    """A notification that cannot be sent as given (bad title, URL or category)."""


def _truncate(text: str, limit: int) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _origin(url: str) -> tuple[str, str, int | None]:
    parts = urllib.parse.urlparse(url)
    scheme = parts.scheme.lower()
    return scheme, (parts.hostname or "").lower(), parts.port or {"https": 443, "http": 80}.get(scheme)


def _http_url(value: str, name: str) -> str:
    value = (value or "").strip().rstrip("/")
    parts = urllib.parse.urlparse(value)
    if parts.scheme not in ("https", "http") or not parts.hostname:
        raise PushError(f"{name} must be an http(s) URL, got {value!r}")
    return value


@dataclass(frozen=True)
class PushConfig:
    api_url: str
    token: str
    public_url: str = ""

    @classmethod
    def from_env(cls) -> Optional[PushConfig]:
        """The configuration from the environment, or None when push is not set up."""
        api_url = (os.environ.get(ENV_API_URL) or "").strip()
        token = (os.environ.get(ENV_INSTANCE_TOKEN) or "").strip()
        if not api_url or not token:
            return None
        try:
            public_url = (os.environ.get(ENV_PUBLIC_URL) or "").strip()
            return cls(
                api_url=_http_url(api_url, ENV_API_URL), token=token,
                public_url=_http_url(public_url, ENV_PUBLIC_URL) if public_url else "")
        except PushError as exc:
            logger.warning("vixi push disabled: %s", exc)
            return None

    @property
    def endpoint(self) -> str:
        return f"{self.api_url}{PUSH_PATH}"


@dataclass(frozen=True)
class PushResult:
    ok: bool
    status_code: int = 0
    error: str = ""

    def as_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"success": self.ok}
        if self.status_code:
            out["status"] = self.status_code
        if self.error:
            out["error"] = self.error
        return out


class PushClient:
    def __init__(self, config: PushConfig, *, transport: httpx.BaseTransport | None = None,
                 timeout: float = REQUEST_TIMEOUT_SEC) -> None:
        self.config = config
        self._transport = transport
        self._timeout = timeout

    def build_payload(self, title: str, body: str, url: str | None = None,
                      category: str | None = None) -> dict[str, str]:
        """Validate and normalise one notification. Links may only point at this instance, so a
        prompt-injected tool call cannot put a foreign link on the owner's lock screen."""
        title_t, body_t = _truncate(title, TITLE_MAX), _truncate(body, BODY_MAX)
        if not title_t:
            raise PushError("title is required")
        if not body_t:
            raise PushError("body is required")
        payload = {"title": title_t, "body": body_t}
        if url:
            url = _http_url(url, "url")
            if not self.config.public_url or _origin(url) != _origin(self.config.public_url):
                raise PushError("url must be a page of this Vixi (" + (self.config.public_url or "unset") + ")")
            payload["url"] = url
        if category:
            category = category.strip().lower()
            if not CATEGORY_RE.match(category):
                raise PushError("category must be 1-40 characters of a-z, 0-9, '_', '.' or '-'")
            payload["category"] = category
        return payload

    def send(self, payload: dict[str, str]) -> PushResult:
        """POST one built payload. Never raises."""
        headers = {"Authorization": f"Bearer {self.config.token}", "Accept": "application/json"}
        try:
            with httpx.Client(transport=self._transport, timeout=self._timeout, follow_redirects=False) as client:
                response = client.post(self.config.endpoint, json=payload, headers=headers)
        except httpx.HTTPError as exc:
            logger.warning("vixi push: request failed: %s", type(exc).__name__)
            return PushResult(False, error="Vixi AI could not be reached")
        if 200 <= response.status_code < 300:
            return PushResult(True, response.status_code)
        error = {
            401: "the instance token was rejected",
            403: "the instance token was rejected",
            404: "the owner has no devices registered for notifications",
            429: "too many notifications; try again later",
        }.get(response.status_code, "Vixi AI could not send the notification")
        logger.warning("vixi push: HTTP %s (%s)", response.status_code, error)
        return PushResult(False, response.status_code, error)


class BackgroundSender:
    """One daemon thread draining a bounded queue. A full queue drops the new message."""

    def __init__(self, client: PushClient, *, maxsize: int = QUEUE_MAX) -> None:
        self.client = client
        self._queue: queue.Queue[dict[str, str] | None] = queue.Queue(maxsize=maxsize)
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()

    def submit(self, payload: dict[str, str]) -> bool:
        self._ensure_thread()
        try:
            self._queue.put_nowait(payload)
            return True
        except queue.Full:
            logger.warning("vixi push: queue full, dropping a notification")
            return False

    def _ensure_thread(self) -> None:
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._run, name="vixi-push", daemon=True)
                self._thread.start()

    def _run(self) -> None:
        while True:
            payload = self._queue.get()
            try:
                if payload is None:
                    return
                self.client.send(payload)
            except Exception:  # pragma: no cover - send() already never raises
                logger.exception("vixi push: unexpected error")
            finally:
                self._queue.task_done()

    def flush(self, timeout: float = 5.0) -> bool:
        """Wait until queued messages are sent (tests, shutdown). True when drained in time."""
        done = threading.Event()

        def _join() -> None:
            self._queue.join()
            done.set()

        threading.Thread(target=_join, daemon=True).start()
        return done.wait(timeout)
