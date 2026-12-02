"""Vixi AI for Work DLP guardrail for LiteLLM (E2.7; ENTERPRISE §6.8).

A line-for-line port of packages/protocol/src/dlp.ts (detectors only); packages/protocol/dlp.vectors.json is the
parity suite both run (test_tavix_dlp.py here, dlp.test.ts in control). Loaded by LiteLLM v1.104 as a custom
guardrail (config.yaml ``guardrails: - guardrail: tavix_dlp.TavixDlp``).

It acts only on keys/teams whose metadata carries ``tavix_dlp`` (control sets it on org members' and teammates'
keys from ``orgs.settings.dlp``): ``{"enabled": true, "actions": {"secret": "block"|"redact"|..., ...}}``.
- pre_call: findings whose action is ``block`` reject the request (HTTP 400, "Blocked by data loss prevention");
  ``redact`` / ``approve`` findings are replaced with ``[REDACTED:<kind>]`` in the prompt (a model call can't wait
  for an approval, so approve degrades to redact here).
  Covered shapes: OpenAI chat (string / text-part content, assistant ``tool_calls`` arguments, ``tool`` results) and
  Anthropic ``/v1/messages`` (the route user instances use: ``system``, text blocks, ``tool_use`` input,
  ``tool_result`` content). Only text the user typed can block; tool results, tool arguments, assistant turns and the
  system prompt are redacted instead (a file a tool read must not brick the conversation for good). Thinking blocks
  are never touched (their signature covers the text).
- post_call: secrets and card numbers in the model's output are redacted: text and tool-call arguments, in plain
  responses (OpenAI ``ModelResponse`` and Anthropic message dicts) and in streams (OpenAI chunks and Anthropic SSE
  frames). Streamed text is held back by a small tail window (``STREAM_TAIL`` chars, cut at whitespace) so a secret
  split across chunks is still caught; streamed tool arguments are held until the call is complete and redacted as
  JSON.
Plain consumer keys (no ``tavix_dlp`` metadata) pass through untouched. Never logs matched text.
"""
from __future__ import annotations

import math
import os
import re
import json
import sys
from typing import Any, AsyncIterator

DEFAULT_ACTIONS = {"secret": "block", "card": "block", "iban": "approve", "ssn": "approve", "sin": "approve",
                   "email": "allow", "phone": "allow", "health": "approve"}
RANK = {"allow": 0, "redact": 1, "approve": 2, "block": 3}

IBAN_LENGTHS = {
    "AD": 24, "AE": 23, "AT": 20, "AZ": 28, "BA": 20, "BE": 16, "BG": 22, "BH": 22, "BR": 29, "CH": 21, "CR": 22, "CY": 28,
    "CZ": 24, "DE": 22, "DK": 18, "DO": 28, "EE": 20, "EG": 29, "ES": 24, "FI": 18, "FO": 18, "FR": 27, "GB": 22, "GE": 22,
    "GI": 23, "GL": 18, "GR": 27, "GT": 28, "HR": 21, "HU": 28, "IE": 22, "IL": 23, "IS": 26, "IT": 27, "JO": 30, "KW": 30,
    "KZ": 20, "LB": 28, "LI": 21, "LT": 20, "LU": 20, "LV": 21, "MC": 27, "MD": 24, "ME": 22, "MK": 19, "MR": 27, "MT": 31,
    "MU": 30, "NL": 18, "NO": 15, "PK": 24, "PL": 28, "PS": 29, "PT": 25, "QA": 29, "RO": 24, "RS": 22, "SA": 24, "SE": 24,
    "SI": 19, "SK": 24, "SM": 27, "TN": 24, "TR": 26, "UA": 29, "VG": 24, "XK": 20,
}

SECRET_PATTERNS = [re.compile(p) for p in [
    r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)",
    r"\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b",
    r"\bgh[pousr]_[A-Za-z0-9]{36,255}\b",
    r"\bgithub_pat_[A-Za-z0-9_]{60,255}\b",
    r"\bglpat-[A-Za-z0-9_-]{20,}\b",
    r"\bxox[abposr]-[A-Za-z0-9-]{10,}\b",
    r"\bhttps://hooks\.slack\.com/services/[A-Za-z0-9/]{20,}",
    r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b",
    r"\bwhsec_[A-Za-z0-9]{20,}\b",
    r"\bsk-ant-[A-Za-z0-9_-]{20,}\b",
    r"\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b",
    r"\bAIza[0-9A-Za-z_-]{35}\b",
    r"\bya29\.[0-9A-Za-z_-]{20,}",
    r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b",
    r"\bnpm_[A-Za-z0-9]{36}\b",
    r"\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b",
    r"\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp)://[^\s:/@]+:[^\s@/]{6,}@[^\s]+",
]]
KEYWORD_SECRET = re.compile(r"\b(?:api[_-]?key|apikey|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|client[_-]?secret|"
                            r"password|passwd|private[_-]?key|token)\b[\"']?\s*[:=]\s*[\"']?([A-Za-z0-9/+_=.-]{12,200})", re.I)
OPAQUE_TOKEN = re.compile(r"\b[A-Za-z0-9_\-+/]{32,200}={0,2}")
URL_SPAN = re.compile(r"\bhttps?://[^\s\"'<>]+", re.I)
CARD = re.compile(r"(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])")
IBAN = re.compile(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b")
SSN = re.compile(r"\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b")
SIN = re.compile(r"\b\d{3}[ -]\d{3}[ -]\d{3}\b")
EMAIL = re.compile(r"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}\b")  # bounded: no quadratic scan on long runs
PHONE = re.compile(r"(?<![\w+-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?|\d{2,4}[ .-])\d{3,4}[ .-]\d{3,4}(?![\w]|[ .-]\d)")
HEALTH_TERMS = re.compile(r"\b(?:diagnos(?:is|ed|es)|prescri(?:ption|bed)|chemotherapy|oncolog\w*|cancer|tumou?r|HIV|AIDS|"
                          r"hepatitis|diabetes|insulin|depression|anxiety disorder|bipolar|schizophreni\w*|pregnan(?:t|cy)|"
                          r"medical record|patient id|MRN|ICD-10|HIPAA|PHI|blood test|mental health|psychiatr\w*|therapy session|"
                          r"medication|disabilit(?:y|ies))\b", re.I)
ICD10 = re.compile(r"\b[A-TV-Z]\d{2}\.\d{1,4}\b")


def entropy(s: str) -> float:
    if not s:
        return 0.0
    counts: dict[str, int] = {}
    for ch in s:
        counts[ch] = counts.get(ch, 0) + 1
    return -sum((n / len(s)) * math.log2(n / len(s)) for n in counts.values())


def luhn(digits: str) -> bool:
    if not digits.isdigit():
        return False
    total, dbl = 0, False
    for ch in reversed(digits):
        d = int(ch)
        if dbl:
            d *= 2
            if d > 9:
                d -= 9
        total += d
        dbl = not dbl
    return total % 10 == 0


def iban_valid(raw: str) -> bool:
    s = re.sub(r"\s+", "", raw).upper()
    if not re.fullmatch(r"[A-Z]{2}\d{2}[A-Z0-9]{11,30}", s) or IBAN_LENGTHS.get(s[:2]) != len(s):
        return False
    moved = s[4:] + s[:4]
    rem = 0
    for ch in moved:
        for d in (str(ord(ch) - 55) if ch.isalpha() else ch):
            rem = (rem * 10 + int(d)) % 97
    return rem == 1


def _card_prefix(d: str) -> bool:
    return bool(re.match(r"4|5[1-5]|2(?:2[2-9]|[3-6]\d|7[01]|720)|3[47]|6(?:011|5|4[4-9])|3(?:0[0-5]|[68])|35(?:2[89]|[3-8])", d))


def _opaque(tok: str) -> bool:
    if len(tok) < 32 or re.fullmatch(r"[0-9a-fA-F]+", tok) or re.match(r"[0-9a-f]{8}-[0-9a-f]{4}-", tok, re.I):
        return False
    if sum(bool(re.search(p, tok)) for p in (r"[a-z]", r"[A-Z]", r"\d")) < 3:
        return False
    return entropy(tok) >= 4.2


def scan(text: str) -> list[tuple[str, int, int]]:
    """(kind, start, end) findings, overlaps removed (earlier / longer wins)."""
    if not isinstance(text, str) or not text:
        return []
    out: list[tuple[str, int, int]] = []
    for rx in SECRET_PATTERNS:
        out += [("secret", m.start(), m.end()) for m in rx.finditer(text)]
    for m in KEYWORD_SECRET.finditer(text):
        v = m.group(1)
        if entropy(v) >= 3.5 and re.search(r"\d", v) and re.search(r"[A-Za-z]", v):
            out.append(("secret", m.end() - len(v), m.end()))
    # Long random-looking runs inside a URL are paths and ids, not secrets (known formats and key=value still count).
    urls = [(m.start(), m.end()) for m in URL_SPAN.finditer(text)]
    out += [("secret", m.start(), m.end()) for m in OPAQUE_TOKEN.finditer(text)
            if not any(a <= m.start() and m.end() <= b for a, b in urls) and _opaque(m.group(0))]
    for m in CARD.finditer(text):
        d = re.sub(r"[ -]", "", m.group(0))
        if 13 <= len(d) <= 19 and _card_prefix(d) and luhn(d):
            out.append(("card", m.start(), m.end()))
    for m in IBAN.finditer(text):
        length = IBAN_LENGTHS.get(m.group(0)[:2])
        if not length:
            continue
        n = i = 0
        g = m.group(0)
        while i < len(g) and n < length:
            if g[i] != " ":
                n += 1
            i += 1
        if n == length and iban_valid(g[:i]):
            out.append(("iban", m.start(), m.start() + i))
    out += [("ssn", m.start(), m.end()) for m in SSN.finditer(text)]
    for m in SIN.finditer(text):
        d = re.sub(r"[ -]", "", m.group(0))
        if d[0] in "1234567" + "9" and luhn(d):
            out.append(("sin", m.start(), m.end()))
    out += [("email", m.start(), m.end()) for m in EMAIL.finditer(text)]
    for m in PHONE.finditer(text):
        if 10 <= len(re.sub(r"\D", "", m.group(0))) <= 15:
            out.append(("phone", m.start(), m.end()))
    health = list(HEALTH_TERMS.finditer(text))
    icd = list(ICD10.finditer(text))
    distinct = {m.group(0).lower() for m in health}
    if icd or len(distinct) >= 2 or any(re.fullmatch(r"mrn|medical record|patient id", m.group(0), re.I) for m in health):
        out += [("health", m.start(), m.end()) for m in health + icd]
    out.sort(key=lambda f: (f[1], -(f[2] - f[1])))
    kept: list[tuple[str, int, int]] = []
    end = -1
    for f in out:
        if f[1] < end:
            continue
        kept.append(f)
        end = f[2]
    return kept


def redact(text: str, kinds: set[str]) -> str:
    out, at = [], 0
    for kind, s, e in scan(text):
        if kind in kinds:
            out.append(text[at:s] + f"[REDACTED:{kind}]")
            at = e
    return "".join(out) + text[at:]


def actions_for(cfg: dict[str, Any] | None) -> dict[str, str] | None:
    """Effective per-kind actions, or None when DLP is off for this key."""
    if not isinstance(cfg, dict) or cfg.get("enabled") is False or cfg.get("modelProxy") is False:
        return None
    acts = dict(DEFAULT_ACTIONS)
    for k, v in (cfg.get("actions") or {}).items():
        if k in acts and v in RANK:
            acts[k] = v
    return acts


class DlpBlocked(Exception):
    pass


class DlpRedactionError(Exception):
    """Raised when output/stream DLP redaction fails and policy fails closed."""


# Counter for telemetry/tests when output or stream DLP redaction fails.
DLP_ERROR_COUNT = 0


OUTPUT_KINDS = frozenset({"secret", "card"})
STREAM_TAIL = 256      # chars of streamed text held back: longer than any single-token secret the detectors know
STREAM_MAX_HOLD = 16384  # an unterminated match (a PEM block with no END yet) is flushed, redacted, past this
NO_BLOCK_TYPES = ("thinking", "redacted_thinking")


def walk_strings(obj: Any, fn) -> Any:
    """``obj`` with every string value (not keys) passed through ``fn``; JSON-like values only."""
    if isinstance(obj, str):
        return fn(obj)
    if isinstance(obj, dict):
        return {k: walk_strings(v, fn) for k, v in obj.items()}
    if isinstance(obj, list):
        return [walk_strings(v, fn) for v in obj]
    return obj


def fix_json_text(raw: str, fn) -> str:
    """Tool arguments are a JSON string: redact inside the parsed values so the JSON stays valid."""
    if not raw:
        return raw
    try:
        obj = json.loads(raw)
    except ValueError:
        return fn(raw)
    fixed = walk_strings(obj, fn)
    return raw if fixed == obj else json.dumps(fixed, ensure_ascii=False)


def redact_output(text: str) -> str:
    return redact(text, set(OUTPUT_KINDS)) if isinstance(text, str) and text else text


def apply_to_messages(messages: list[dict[str, Any]], acts: dict[str, str], system: Any = None):
    """Redacts per the actions; raises DlpBlocked when a `block` kind is in text the user typed.

    Returns (messages, kinds found), or (messages, system, kinds found) when ``system`` is given.
    """
    found: list[str] = []
    redact_kinds = {k for k, a in acts.items() if a in ("redact", "approve")}
    soft_kinds = redact_kinds | {k for k, a in acts.items() if a == "block"}

    def fixer(may_block: bool):
        def fix(text: str) -> str:
            fs = scan(text)
            if not fs:
                return text
            for kind, _s, _e in fs:
                found.append(kind)
                if may_block and acts.get(kind) == "block":
                    raise DlpBlocked(kind)
            kinds = redact_kinds if may_block else soft_kinds
            return redact(text, kinds) if any(k in kinds for k, _, _ in fs) else text
        return fix

    hard, soft = fixer(True), fixer(False)

    def fix_parts(parts: list[Any], fix) -> list[Any]:
        out = []
        for p in parts:
            if not isinstance(p, dict) or p.get("type") in NO_BLOCK_TYPES:
                out.append(p)
                continue
            t = p.get("type")
            if t in ("tool_use", "server_tool_use") and "input" in p:
                p = {**p, "input": walk_strings(p["input"], soft)}
            elif t == "tool_result":
                c = p.get("content")
                if isinstance(c, str):
                    p = {**p, "content": soft(c)}
                elif isinstance(c, list):
                    p = {**p, "content": fix_parts(c, soft)}
            elif isinstance(p.get("text"), str):
                p = {**p, "text": fix(p["text"])}
            out.append(p)
        return out

    out = []
    for m in messages:
        if not isinstance(m, dict):
            out.append(m)
            continue
        m = dict(m)
        fix = hard if m.get("role") == "user" else soft
        c = m.get("content")
        if isinstance(c, str):
            m["content"] = fix(c)
        elif isinstance(c, list):
            m["content"] = fix_parts(c, fix)
        if isinstance(m.get("tool_calls"), list):
            calls = []
            for tc in m["tool_calls"]:
                fnc = tc.get("function") if isinstance(tc, dict) else None
                if isinstance(fnc, dict) and isinstance(fnc.get("arguments"), str):
                    tc = {**tc, "function": {**fnc, "arguments": fix_json_text(fnc["arguments"], soft)}}
                calls.append(tc)
            m["tool_calls"] = calls
        fc = m.get("function_call")
        if isinstance(fc, dict) and isinstance(fc.get("arguments"), str):
            m["function_call"] = {**fc, "arguments": fix_json_text(fc["arguments"], soft)}
        out.append(m)
    if system is None:
        return out, found
    if isinstance(system, str):
        system = soft(system)
    elif isinstance(system, list):
        system = fix_parts(system, soft)
    return out, system, found


def apply_to_input(value: Any, acts: dict[str, str], role: str = "user") -> tuple[Any, list[str]]:
    """``input`` / ``prompt`` of the Responses, embeddings and completions APIs. Strings and role items are what the
    caller sent (they may block); other items (tool outputs) are redacted only, like tool results in messages."""
    found: list[str] = []

    def as_msg(text: str, role: str) -> str:
        msgs, f = apply_to_messages([{"role": role, "content": text}], acts)
        found.extend(f)
        return msgs[0]["content"]

    def item(v: Any) -> Any:
        if isinstance(v, str):
            return as_msg(v, role)
        if isinstance(v, dict) and "role" in v:
            msgs, f = apply_to_messages([v], acts)
            found.extend(f)
            return msgs[0]
        return walk_strings(v, lambda t: as_msg(t, "tool"))

    out = [item(v) for v in value] if isinstance(value, list) else item(value)
    return out, found


def _dlp_config(user_api_key_dict: Any) -> dict[str, Any] | None:
    for attr in ("metadata", "team_metadata"):
        md = getattr(user_api_key_dict, attr, None) or {}
        if isinstance(md, dict) and isinstance(md.get("tavix_dlp"), dict):
            return md["tavix_dlp"]
    # TAVIX_DLP_ALL=1 applies the default actions to every key (single-tenant / self-hosted proxies).
    return {} if os.environ.get("TAVIX_DLP_ALL") == "1" else None


# ---------------------------------------------------------------------------------------------- output redaction


def redact_response(response: Any) -> Any:
    """Non-streamed output: OpenAI ``ModelResponse`` (text + tool_calls) or an Anthropic message (dict)."""
    if isinstance(response, dict):
        content = response.get("content")
        if isinstance(content, list):
            response["content"] = [_redact_block(b) for b in content]
        return response
    for choice in getattr(response, "choices", None) or []:
        msg = getattr(choice, "message", None)
        if msg is None:
            continue
        if isinstance(getattr(msg, "content", None), str):
            msg.content = redact_output(msg.content)
        for tc in getattr(msg, "tool_calls", None) or []:
            fn = getattr(tc, "function", None)
            if fn is not None and isinstance(getattr(fn, "arguments", None), str):
                fn.arguments = fix_json_text(fn.arguments, redact_output)
    return response


def _redact_block(b: Any) -> Any:
    if not isinstance(b, dict):
        return b
    t = b.get("type")
    if t == "text" and isinstance(b.get("text"), str):
        return {**b, "text": redact_output(b["text"])}
    if t in ("tool_use", "server_tool_use") and "input" in b:
        return {**b, "input": walk_strings(b["input"], redact_output)}
    return b


class TextStream:
    """Redacts a text stream with a tail window, so a secret split across deltas is still caught."""

    def __init__(self) -> None:
        self.buf = ""
        self.retry_at = 0  # buffer length before which a held (unfinished) match is not rescanned

    def feed(self, s: str) -> str:
        self.buf += s
        n = len(self.buf)
        if n <= STREAM_TAIL:
            return ""
        if n > STREAM_MAX_HOLD:
            return self.flush()
        # Every scan reads the whole buffer: never rescan on each delta while nothing can be emitted, or a long held
        # buffer costs O(n^2) (item 13: 11 s CPU for 16 KB in 1-char deltas).
        if n < self.retry_at:
            return ""
        cut = n - STREAM_TAIL
        ws = max(self.buf.rfind(" ", 0, cut), self.buf.rfind("\n", 0, cut), self.buf.rfind("\t", 0, cut))
        if ws >= 0:
            cut = ws + 1
        elif n <= 2 * STREAM_TAIL:
            return ""  # no whitespace yet: hold a little longer for a word boundary
        # else: a long run with no whitespace (base64, minified code) is cut at the tail; a match spanning it holds below
        findings = [f for f in scan(self.buf) if f[0] in OUTPUT_KINDS]
        # Never cut inside the context a finding depends on: a keyword secret is only found with its keyword
        # ("password: X" cut after the space leaves a bare X the next scan no longer sees), and a URL's random-looking
        # path is only exempt from the opaque-token detector while its scheme is in the same scan.
        spans = [(s0, e0) for _k, s0, e0 in findings]
        spans += [(m.start(), m.end()) for m in KEYWORD_SECRET.finditer(self.buf)]
        spans += [(m.start(), m.end()) for m in URL_SPAN.finditer(self.buf)]
        for s0, e0 in sorted(spans, reverse=True):
            if s0 < cut < e0 or (s0 < cut and e0 >= n):
                cut = s0
        if cut <= 0:
            # An unfinished match (a PEM block with no END yet) holds the head: look again once the buffer has grown by a
            # quarter, so a hold up to STREAM_MAX_HOLD costs a few scans, not one per delta.
            self.retry_at = n + max(STREAM_TAIL, n // 4)
            return ""
        self.retry_at = 0
        out, at = [], 0
        for kind, s0, e0 in findings:
            if e0 <= cut:
                out.append(self.buf[at:s0] + f"[REDACTED:{kind}]")
                at = e0
        out.append(self.buf[at:cut])
        self.buf = self.buf[cut:]
        return "".join(out)

    def flush(self) -> str:
        out, self.buf, self.retry_at = redact_output(self.buf), "", 0
        return out


class AnthropicStream:
    """Anthropic ``/v1/messages`` SSE: frames arrive as bytes (provider passthrough) or event dicts."""

    def __init__(self) -> None:
        self.pending = b""
        self.text: dict[int, TextStream] = {}
        self.json: dict[int, str] = {}

    def events(self, ev: dict) -> list[dict]:
        t = ev.get("type")
        idx = ev.get("index")
        if t == "content_block_start":
            cb = ev.get("content_block") or {}
            if cb.get("type") == "text":
                self.text[idx] = TextStream()
                if cb.get("text"):
                    ev = {**ev, "content_block": {**cb, "text": self.text[idx].feed(cb["text"])}}
            elif cb.get("type") in ("tool_use", "server_tool_use"):
                self.json[idx] = ""
                if cb.get("input"):
                    ev = {**ev, "content_block": {**cb, "input": walk_strings(cb["input"], redact_output)}}
            return [ev]
        if t == "content_block_delta":
            d = ev.get("delta") or {}
            if d.get("type") == "text_delta" and idx in self.text:
                out = self.text[idx].feed(d.get("text") or "")
                return [{**ev, "delta": {**d, "text": out}}] if out else []
            if d.get("type") == "input_json_delta" and idx in self.json:
                self.json[idx] += d.get("partial_json") or ""
                return []
            return [ev]
        if t == "content_block_stop":
            return self._close(idx) + [ev]
        return [ev]

    def _close(self, idx: Any) -> list[dict]:
        out = []
        if idx in self.text:
            tail = self.text.pop(idx).flush()
            if tail:
                out.append({"type": "content_block_delta", "index": idx, "delta": {"type": "text_delta", "text": tail}})
        if idx in self.json:
            raw = self.json.pop(idx)
            if raw:
                out.append({"type": "content_block_delta", "index": idx,
                            "delta": {"type": "input_json_delta", "partial_json": fix_json_text(raw, redact_output)}})
        return out

    def close_all(self) -> list[dict]:
        out = []
        for idx in sorted({*self.text, *self.json}, key=lambda i: (not isinstance(i, int), i if isinstance(i, int) else 0)):
            out += self._close(idx)
        return out

    def feed_bytes(self, chunk: bytes) -> bytes:
        self.pending += chunk.replace(b"\r\n", b"\n")
        out = []
        while b"\n\n" in self.pending:
            frame, self.pending = self.pending.split(b"\n\n", 1)
            out.append(self._frame(frame))
        return b"".join(out)

    def _frame(self, frame: bytes) -> bytes:
        data = [ln[5:].strip() for ln in frame.split(b"\n") if ln.startswith(b"data:")]
        try:
            ev = json.loads(b"\n".join(data)) if data else None
        except ValueError:
            ev = None
        if not isinstance(ev, dict):
            return frame + b"\n\n"
        return b"".join(sse(e) for e in self.events(ev))

    def finish_bytes(self) -> bytes:
        rest, self.pending = self.pending, b""
        return b"".join(sse(e) for e in self.close_all()) + rest


def sse(ev: dict) -> bytes:
    return f"event: {ev.get('type')}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n".encode()


class ChatStream:
    """OpenAI chat-completions chunks (``ModelResponseStream``): text deltas and tool-call argument fragments."""

    def __init__(self) -> None:
        self.text: dict[int, TextStream] = {}
        self.args: dict[tuple[int, int], str] = {}
        self.last: Any = None

    def chunk(self, chunk: Any) -> Any:
        self.last = chunk
        for choice in getattr(chunk, "choices", None) or []:
            ci = getattr(choice, "index", 0) or 0
            delta = getattr(choice, "delta", None)
            if delta is None:
                continue
            if isinstance(getattr(delta, "content", None), str) and delta.content:
                delta.content = self.text.setdefault(ci, TextStream()).feed(delta.content)
            for tc in getattr(delta, "tool_calls", None) or []:
                fn = getattr(tc, "function", None)
                if fn is not None and isinstance(getattr(fn, "arguments", None), str):
                    key = (ci, getattr(tc, "index", 0) or 0)
                    self.args[key] = self.args.get(key, "") + fn.arguments
                    fn.arguments = ""
            if getattr(choice, "finish_reason", None):
                self._flush(ci, delta)
        return chunk

    def _flush(self, ci: int, delta: Any) -> None:
        ts = self.text.pop(ci, None)
        tail = ts.flush() if ts else ""
        if tail:
            delta.content = (delta.content or "") + tail
        keys = sorted(k for k in self.args if k[0] == ci)
        if keys:
            calls = list(getattr(delta, "tool_calls", None) or [])
            for k in keys:
                calls.append(_delta_tool_call(k[1], fix_json_text(self.args.pop(k), redact_output)))
            delta.tool_calls = calls

    def leftover(self) -> Any:
        """A final chunk carrying anything still held when the stream ended without a finish_reason."""
        if not (self.text or self.args) or self.last is None or not getattr(self.last, "choices", None):
            return None
        try:
            extra = self.last.model_copy(deep=True)
        except Exception:  # noqa: BLE001
            return None
        choices = []
        for ci in sorted({*self.text, *(k[0] for k in self.args)}):
            proto = extra.choices[0].model_copy(deep=True)
            proto.index = ci
            proto.finish_reason = None
            proto.delta.content = None
            proto.delta.tool_calls = None
            self._flush(ci, proto.delta)
            choices.append(proto)
        extra.choices = choices
        return extra


def _delta_tool_call(index: int, arguments: str) -> Any:
    try:
        from litellm.types.utils import ChatCompletionDeltaToolCall, Function
        return ChatCompletionDeltaToolCall(index=index, type="function", function=Function(arguments=arguments, name=None))
    except Exception:  # noqa: BLE001 - outside the proxy image (tests)
        from types import SimpleNamespace
        return SimpleNamespace(index=index, type="function", id=None, function=SimpleNamespace(arguments=arguments, name=None))


def _log_dlp_error(stage: str, exc: Exception, org_id: Any = None) -> None:
    global DLP_ERROR_COUNT
    DLP_ERROR_COUNT += 1
    payload: dict[str, Any] = {"event": "tavix_dlp_error", "stage": stage, "exc_type": type(exc).__name__}
    if org_id is not None:
        payload["org_id"] = str(org_id)
    print(json.dumps(payload), file=sys.stderr)


def _org_id_of(user_api_key_dict: Any) -> Any:
    for attr in ("metadata", "team_metadata"):
        md = getattr(user_api_key_dict, attr, None) or {}
        if isinstance(md, dict):
            org_id = md.get("org_id") or md.get("orgId") or md.get("tavix_org_id")
            if org_id is not None:
                return org_id
    return getattr(user_api_key_dict, "team_id", None)


async def redact_stream(
    response: AsyncIterator[Any],
    *,
    fail_open: bool = False,
    org_id: Any = None,
) -> AsyncIterator[Any]:
    anth: AnthropicStream | None = None
    chat: ChatStream | None = None
    broken = False
    async for item in response:
        if broken:
            yield item
            continue
        try:
            if isinstance(item, (bytes, bytearray, str)):
                anth = anth or AnthropicStream()
                raw = item.encode() if isinstance(item, str) else bytes(item)
                out = anth.feed_bytes(raw)
                if out:
                    yield out.decode() if isinstance(item, str) else out
                continue
            if isinstance(item, dict) and "type" in item:
                anth = anth or AnthropicStream()
                for ev in anth.events(item):
                    yield ev
                continue
            if getattr(item, "choices", None) is not None:
                chat = chat or ChatStream()
                item = chat.chunk(item)
        except Exception as exc:  # noqa: BLE001 - log type only, never payload
            _log_dlp_error("stream", exc, org_id=org_id)
            if fail_open:
                broken = True
                yield item
                continue
            raise DlpRedactionError(f"DLP stream redaction failed ({type(exc).__name__})") from exc
        yield item
    if broken:
        return
    try:
        if anth is not None:
            tail = anth.finish_bytes()
            if tail:
                yield tail
        if chat is not None:
            extra = chat.leftover()
            if extra is not None:
                yield extra
    except Exception as exc:  # noqa: BLE001 - log type only, never payload
        _log_dlp_error("stream_flush", exc, org_id=org_id)
        if not fail_open:
            raise DlpRedactionError(f"DLP stream flush failed ({type(exc).__name__})") from exc


try:  # LiteLLM is only present inside the model proxy image.
    from fastapi import HTTPException
    from litellm.integrations.custom_guardrail import CustomGuardrail
except Exception:  # noqa: BLE001
    CustomGuardrail = object  # type: ignore[misc,assignment]
    HTTPException = None  # type: ignore[assignment]


class TavixDlp(CustomGuardrail):  # type: ignore[misc,valid-type]
    def __init__(self, **kwargs: Any) -> None:
        if CustomGuardrail is not object:
            super().__init__(**kwargs)

    async def async_pre_call_hook(self, user_api_key_dict: Any, cache: Any, data: dict, call_type: str):  # noqa: D401
        acts = actions_for(_dlp_config(user_api_key_dict))
        if not acts:
            return data
        try:
            found: list[str] = []
            if isinstance(data.get("messages"), list):
                if data.get("system") is not None:
                    data["messages"], data["system"], found = apply_to_messages(data["messages"], acts, data["system"])
                else:
                    data["messages"], found = apply_to_messages(data["messages"], acts)
            # Instructions are a system prompt: redacted, never blocked (as `system` above).
            for key, role in (("input", "user"), ("prompt", "user"), ("instructions", "system")):
                if data.get(key) is not None:
                    data[key], more = apply_to_input(data[key], acts, role)
                    found += more
        except DlpBlocked as exc:
            msg = f"Blocked by data loss prevention: the request contains {exc.args[0]} data your organization doesn't allow to be sent to the model."
            if HTTPException is not None:
                raise HTTPException(status_code=400, detail={"error": msg}) from exc
            raise ValueError(msg) from exc
        if found:
            data.setdefault("metadata", {})["tavix_dlp_findings"] = sorted(set(found))
        return data

    async def async_post_call_success_hook(self, data: dict, user_api_key_dict: Any, response: Any):
        cfg = _dlp_config(user_api_key_dict)
        if not actions_for(cfg):
            return response
        fail_open = isinstance(cfg, dict) and cfg.get("failOpen") is True
        try:
            return redact_response(response)
        except Exception as exc:  # noqa: BLE001 - log type only, never payload
            _log_dlp_error("post_call", exc, org_id=_org_id_of(user_api_key_dict))
            if fail_open:
                return response
            if HTTPException is not None:
                raise HTTPException(status_code=500, detail={"error": "DLP redaction error"}) from exc
            raise DlpRedactionError("DLP redaction error") from exc

    async def async_post_call_streaming_iterator_hook(self, user_api_key_dict: Any, response: Any, request_data: dict):
        cfg = _dlp_config(user_api_key_dict)
        if not actions_for(cfg):
            async for item in response:
                yield item
            return
        fail_open = isinstance(cfg, dict) and cfg.get("failOpen") is True
        async for item in redact_stream(response, fail_open=fail_open, org_id=_org_id_of(user_api_key_dict)):
            yield item
