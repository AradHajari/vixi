"""Public share links: a chat snapshot or a file, uploaded to the Vixi accounts service.

The link (``https://app.tavix.dev/s/<token>``) is a read-only page the accounts service renders
(vixi/CONTRACT.md "Share links"). This module builds what is uploaded and calls the Vixi API:

- **Who uploads.** A cloud agent calls with its instance token (``VIXI_API_URL`` +
  ``VIXI_INSTANCE_TOKEN``); a local agent signed in to a Vixi account calls with that account's
  access token (the ``vixi`` provider's grant, ``account.py``). Neither token reaches the renderer.
- **What a chat snapshot holds.** The visible conversation only: user and assistant text, and the
  names of the tools a reply used. Tool arguments and tool output, reasoning, system rows and
  attachments are never included. Every text passes through ``redact_for_egress`` (credential
  shapes, the profile's vault values and secret-source values, URL credentials) before it leaves.
- **Files.** The renderer reads the file through the gateway's own guarded file routes and hands the
  bytes over as a data URL; text files are redacted the same way, other bytes go as they are.
"""

from __future__ import annotations

import base64
import binascii
import os
import re
import time
from importlib import import_module
from typing import Any, Iterable, Mapping, Optional
from urllib.parse import quote, urlencode

account = import_module(f"{__package__}.account")

ENV_API_URL = "VIXI_API_URL"
ENV_INSTANCE_TOKEN = "VIXI_INSTANCE_TOKEN"

EXPIRY_DAYS = (1, 7, 30)
FILE_MAX_BYTES = 25 * 1024 * 1024
MESSAGE_MAX_CHARS = 100_000
SNAPSHOT_MAX_CHARS = 4_000_000
MESSAGES_MAX = 5000
_UPLOAD_TIMEOUT_S = 90.0

_DATA_URL_RE = re.compile(r"^data:([a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*)?((?:;[^;,]*)*?);base64,(.*)$",
                          re.IGNORECASE | re.DOTALL)
_TEXT_MIMES = frozenset({"application/json", "application/xml", "application/x-yaml", "application/yaml",
                         "application/toml", "application/javascript", "application/x-sh"})
_SHARE_KEYS = ("id", "kind", "url", "title", "mime", "size", "sessionId", "source", "state", "createdAt",
               "expiresAt", "revokedAt", "opens", "lastOpenedAt")


# ── Redaction ─────────────────────────────────────────────────────────────────────────────────────────


def redact(text: str) -> str:
    """The egress scrub for anything a share carries (fails closed to a marker, never to raw text)."""
    from agent.redact import redact_for_egress

    return redact_for_egress(text, urls=True)


# ── Chat snapshots ────────────────────────────────────────────────────────────────────────────────────


def _iso(epoch: Any) -> Optional[str]:
    if isinstance(epoch, bool) or not isinstance(epoch, (int, float)) or epoch <= 0:
        return None
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(epoch)))


def _text_of(content: Any) -> str:
    """The text a message shows: a string, or the text parts of a multimodal list."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [str(p.get("text") or "") for p in content
                 if isinstance(p, dict) and p.get("type") in ("text", "input_text", "output_text")]
        return "\n\n".join(p for p in parts if p)
    return ""


def _tool_names(tool_calls: Any) -> list[str]:
    names: list[str] = []
    for call in tool_calls if isinstance(tool_calls, list) else []:
        fn = call.get("function") if isinstance(call, dict) else None
        name = str((fn or {}).get("name") or (call or {}).get("name") or "").strip() if isinstance(call, dict) else ""
        if name and name not in names:
            names.append(name[:80])
    return names


def _messages(rows: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """User and assistant text in order; a reply's tool names gathered onto its next text."""
    out: list[dict[str, Any]] = []
    pending_tools: list[str] = []
    budget = SNAPSHOT_MAX_CHARS
    for row in rows:
        role = row.get("role")
        if role not in ("user", "assistant") or row.get("_compressed_summary"):
            continue
        if role == "assistant":
            pending_tools += [t for t in _tool_names(row.get("tool_calls")) if t not in pending_tools]
        text = redact(_text_of(row.get("content")).strip()[:MESSAGE_MAX_CHARS])
        if not text:
            continue
        budget -= len(text)
        if budget < 0 or len(out) >= MESSAGES_MAX:
            break
        message: dict[str, Any] = {"role": role, "text": text, "at": _iso(row.get("timestamp"))}
        if role == "assistant" and pending_tools:
            message["tools"] = pending_tools[:50]
            pending_tools = []
        elif role == "user":
            pending_tools = []
        out.append(message)
    return out


def snapshot_from_rows(session: Mapping[str, Any], rows: Iterable[Mapping[str, Any]],
                       title: Optional[str] = None) -> dict[str, Any]:
    """The v1 chat snapshot (vixi/CONTRACT.md) from a session row and its transcript rows."""
    messages = _messages(rows)
    if not messages:
        raise account.VixiAccountError("This chat has no messages to share yet.", code="empty_chat")
    chosen = (title or str(session.get("title") or "") or messages[0]["text"].splitlines()[0]).strip()
    model = str(session.get("model") or "").strip() or None
    return {
        "v": 1,
        "title": redact(chosen)[:200] or "Shared chat",
        "model": model[:120] if model else None,
        "startedAt": _iso(session.get("started_at")),
        "messages": messages,
    }


def read_chat(profile: Optional[str], session_id: str) -> tuple[str, dict[str, Any], list[dict[str, Any]]]:
    """The session (resolved id, row) and its visible transcript, lineage included, from the profile's store."""
    from hermes_cli.web_server_sessions import _open_session_db_for_profile
    from persistence.conversation.messages import TranscriptRead, TranscriptView

    store = _open_session_db_for_profile(profile, read_only=True)
    try:
        sid = store.sessions.resolve_id(session_id)
        record = store.sessions.get(sid) if sid else None
        if not sid or record is None:
            raise account.VixiAccountError("That chat was not found.", code="not_found", status=404)
        rows = store.messages.read_transcript(sid, TranscriptRead(view=TranscriptView.DISPLAY, include_lineage=True))
        return sid, record.as_session_row(), [row.as_wire_row() for row in rows]
    finally:
        store.close()


# ── Files ─────────────────────────────────────────────────────────────────────────────────────────────


def _is_text(mime: str) -> bool:
    return mime.startswith("text/") or mime in _TEXT_MIMES or mime.endswith("+json") or mime.endswith("+xml")


def file_payload(name: str, data_url: str) -> dict[str, str]:
    """``{name, mime, data}`` for the upload from a ``data:`` URL; text is redacted, bytes are not."""
    match = _DATA_URL_RE.match(data_url.strip())
    if not match:
        raise account.VixiAccountError("The file could not be read.", code="invalid_file")
    mime = (match.group(1) or "application/octet-stream").lower()
    try:
        raw = base64.b64decode(match.group(3), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise account.VixiAccountError("The file could not be read.", code="invalid_file") from exc
    if len(raw) > FILE_MAX_BYTES:
        raise account.VixiAccountError("Files up to 25 MB can be shared.", code="too_large")
    if _is_text(mime):
        try:
            raw = redact(raw.decode("utf-8")).encode("utf-8")
        except UnicodeDecodeError:
            pass  # not really text: shared as the bytes it is
    clean_name = os.path.basename(name.replace("\\", "/")).strip()[:255] or "file"
    return {"name": clean_name, "mime": mime, "data": base64.b64encode(raw).decode("ascii")}


# ── Vixi API ──────────────────────────────────────────────────────────────────────────────────────────


def _instance() -> tuple[str, str]:
    """``(api_url, instance_token)`` on a cloud agent, else empty strings."""
    api_url = (os.environ.get(ENV_API_URL) or "").strip().rstrip("/")
    instance_token = (os.environ.get(ENV_INSTANCE_TOKEN) or "").strip()
    return (api_url, instance_token) if api_url and instance_token else ("", "")


def manage_url() -> str:
    """The account page listing every link (``/links`` on the accounts service)."""
    return f"{_instance()[0] or account.services.account_url()}/links"


def _call(method: str, path: str, json_body: Any = None) -> Any:
    """One Vixi API call as this agent: its instance token in the cloud, else the signed-in account."""
    api_url, instance_token = _instance()
    if instance_token:
        resp = account._request(method, f"{api_url}{path}", token=instance_token, json_body=json_body,
                                timeout=_UPLOAD_TIMEOUT_S)
    else:
        resp = account._authorized(method, path, "Sharing", json_body=json_body, timeout=_UPLOAD_TIMEOUT_S)
    if resp.status >= 400:
        raise account._api_error(resp, "Sharing")
    return resp.body


def _share(body: Any) -> dict[str, Any]:
    body = body if isinstance(body, dict) else {}
    return {key: body.get(key) for key in _SHARE_KEYS}


def _expiry(days: Optional[int]) -> Optional[int]:
    if days is not None and days not in EXPIRY_DAYS:
        raise account.VixiAccountError("Links expire after 1, 7 or 30 days, or never.", code="invalid_expiry")
    return days


def share_chat(profile: Optional[str], session_id: str, *, title: Optional[str] = None,
               expires_in_days: Optional[int] = None) -> dict[str, Any]:
    """Snapshot the chat as it is now and upload it; the new link."""
    expiry = _expiry(expires_in_days)
    sid, session, rows = read_chat(profile, session_id)
    chat = snapshot_from_rows(session, rows, title)
    return _share(_call("POST", "/api/shares", {"kind": "chat", "sessionId": sid, "expiresInDays": expiry,
                                                "chat": chat}))


def share_file(name: str, data_url: str, *, session_id: Optional[str] = None, title: Optional[str] = None,
               expires_in_days: Optional[int] = None) -> dict[str, Any]:
    """Upload one file; the new link."""
    expiry = _expiry(expires_in_days)
    payload = file_payload(name, data_url)
    body: dict[str, Any] = {"kind": "file", "expiresInDays": expiry, "sessionId": session_id or None, "file": payload}
    if title:
        body["title"] = redact(title.strip())[:200]
    return _share(_call("POST", "/api/shares", body))


def list_shares(session_id: Optional[str] = None) -> dict[str, Any]:
    """``{shares, manage_url}``: the account's links, newest first (one chat's with ``session_id``)."""
    query = f"?{urlencode({'sessionId': session_id})}" if session_id else ""
    body = _call("GET", f"/api/shares{query}")
    shares = body.get("shares") if isinstance(body, dict) else None
    return {"shares": [_share(s) for s in shares or [] if isinstance(s, dict)], "manage_url": manage_url()}


def revoke_share(share_id: str) -> dict[str, Any]:
    """Stop sharing (idempotent); ``{"revoked": id}``."""
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", share_id or ""):
        raise account.VixiAccountError("No such link.", code="not_found", status=404)
    _call("DELETE", f"/api/shares/{quote(share_id)}")
    return {"revoked": share_id}
