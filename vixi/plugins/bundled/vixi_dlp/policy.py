"""The DLP policy: which kinds are checked, what happens to each, and the scan that applies it.

Actions, strictest last:

* ``allow``: nothing happens.
* ``approve``: the model may see it; a tool call that would carry it anywhere needs the user's approval.
* ``redact``: the model sees ``[REDACTED:<kind>]`` instead.
* ``block``: as ``redact``, and a typed message or a tool call carrying it is stopped.
"""

from __future__ import annotations

import hashlib
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping

from .detectors import SPAN_KINDS, find_spans

ACTIONS: tuple[str, ...] = ("allow", "approve", "redact", "block")
#: The actions whose matches the model never sees.
HIDDEN: frozenset[str] = frozenset({"redact", "block"})
KINDS: tuple[str, ...] = ("secret",) + SPAN_KINDS

#: Defaults when the plugin is turned on (the legacy Vixi Teams defaults): credentials, cards and the
#: listed words are stopped; bank and national id numbers need approval to leave in a tool call;
#: email addresses and phone numbers pass.
DEFAULT_ACTIONS: dict[str, str] = {
    "secret": "block", "term": "block", "card": "block", "iban": "approve", "ssn": "approve",
    "sin": "approve", "email": "allow", "phone": "allow",
}

LABELS: dict[str, str] = {
    "secret": "a credential (API key, token, password or private key)", "term": "a restricted word",
    "card": "a payment card number", "iban": "a bank account number (IBAN)",
    "ssn": "a US Social Security number", "sin": "a Canadian Social Insurance number",
    "email": "an email address", "phone": "a phone number",
}

PLACEHOLDER = "[REDACTED:{kind}]"


def placeholder(kind: str) -> str:
    return PLACEHOLDER.format(kind=kind)


def fingerprint(kind: str, value: str) -> str:
    """A short one-way id of a matched value (audit and de-duplication only; never the value)."""
    return hashlib.sha256(f"{kind}:{value}".encode()).hexdigest()[:16]


@dataclass(frozen=True)
class Policy:
    actions: Mapping[str, str]
    terms: tuple[str, ...] = ()

    @classmethod
    def from_settings(cls, get: Callable[[str, Any], Any]) -> Policy:
        """Build from plugin settings (``get`` is ``ctx.get_config``). Unknown kinds and actions
        are ignored; a kind with no valid setting keeps its default."""
        actions = dict(DEFAULT_ACTIONS)
        raw = get("actions", None)
        if isinstance(raw, Mapping):
            for kind, action in raw.items():
                kind, action = str(kind).strip().lower(), str(action).strip().lower()
                if kind in actions and action in ACTIONS:
                    actions[kind] = action
        terms_raw = get("terms", None)
        if isinstance(terms_raw, str):
            terms_raw = terms_raw.split(",")
        terms = tuple(sorted({str(t).strip() for t in (terms_raw or []) if str(t).strip()}, key=str.lower))
        return cls(actions=actions, terms=terms)

    def checked(self) -> list[str]:
        return [k for k in KINDS if self.actions.get(k, "allow") != "allow" and (k != "term" or self.terms)]


@dataclass
class Scan:
    text: str
    hits: Counter = field(default_factory=Counter)  # kind -> count
    fingerprints: set = field(default_factory=set)  # (kind, fingerprint)

    def strictest(self, policy: Policy) -> str:
        order = {a: i for i, a in enumerate(ACTIONS)}
        return max((policy.actions[k] for k in self.hits), key=order.__getitem__, default="allow")

    def kinds_with(self, policy: Policy, action: str) -> list[str]:
        return [k for k in KINDS if k in self.hits and policy.actions[k] == action]


def _secret_redactor(text: str) -> str:
    from agent.redact import redact_sensitive_text

    # force: the user's ``security.redact_secrets`` switch governs logs, not what this policy sends out.
    return redact_sensitive_text(text, force=True, file_read=True, secret_file=True, redact_url_credentials=True)


def scan(text: str, policy: Policy, *, secret_redactor: Callable[[str], str] = _secret_redactor) -> Scan:
    """Find every checked kind in ``text``; the returned text has each match whose action is
    :data:`HIDDEN` replaced by its placeholder (``approve`` matches stay)."""
    result = Scan(text)
    if not text:
        return result
    kinds = [k for k in policy.checked() if k != "secret"]
    pieces: list[str] = []
    pos = 0
    for span in find_spans(text, kinds, policy.terms):
        fp = fingerprint(span.kind, span.value)
        result.hits[span.kind] += 1
        result.fingerprints.add((span.kind, fp))
        if policy.actions[span.kind] not in HIDDEN:
            continue
        pieces.append(text[pos:span.start])
        pieces.append(placeholder(span.kind))
        pos = span.end
    pieces.append(text[pos:])
    out = "".join(pieces)
    if "secret" in policy.checked():
        redacted = secret_redactor(out)
        if redacted != out:
            result.hits["secret"] += 1
            result.fingerprints.add(("secret", fingerprint("secret", text)))
            if policy.actions["secret"] in HIDDEN:
                out = redacted
    result.text = out
    return result


def describe(kinds: Iterable[str]) -> str:
    labels = [LABELS[k] for k in kinds]
    if len(labels) <= 1:
        return "".join(labels)
    return ", ".join(labels[:-1]) + " and " + labels[-1]
