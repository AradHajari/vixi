"""Sensitive-data detectors: each finds spans of one kind in a text.

Kinds (in priority order when spans overlap): ``term`` (the owner's or organization's listed words),
``card`` (payment card: brand prefix, length and Luhn), ``iban`` (country length and mod-97),
``ssn`` (US Social Security number), ``sin`` (Canadian Social Insurance number, Luhn), ``email``,
``phone``. Credentials (``secret``) are found by upstream's own redactor (:mod:`agent.redact`), not here.

Every check is a cheap regex plus an arithmetic validation, so a random 16-digit number or an
order id is not a card and a word that looks like an IBAN is not one unless its checksum holds.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable

SPAN_KINDS: tuple[str, ...] = ("term", "card", "iban", "ssn", "sin", "email", "phone")


@dataclass(frozen=True)
class Span:
    kind: str
    start: int
    end: int
    value: str


def luhn_ok(digits: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = ord(ch) - 48
        if i % 2:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


# Brand prefixes and lengths (ISO/IEC 7812 issuer ranges published by the networks).
def _card_brand_ok(d: str) -> bool:
    n = len(d)
    two, three, four, six = int(d[:2]), int(d[:3]), int(d[:4]), int(d[:6])
    if d[0] == "4":
        return n in (13, 16, 19)  # Visa
    if 51 <= two <= 55 or 2221 <= four <= 2720:
        return n == 16  # Mastercard
    if two in (34, 37):
        return n == 15  # American Express
    if four == 6011 or two == 65 or 644 <= three <= 649 or 622126 <= six <= 622925:
        return 16 <= n <= 19  # Discover
    if 3528 <= four <= 3589:
        return 16 <= n <= 19  # JCB
    if 300 <= three <= 305 or two in (36, 38, 39):
        return 14 <= n <= 19  # Diners Club
    if two == 62:
        return 16 <= n <= 19  # UnionPay
    return False


_CARD_RE = re.compile(r"(?<![\d.,])\d(?:[ -]?\d){12,18}(?![\d])")


def _cards(text: str) -> Iterable[Span]:
    for m in _CARD_RE.finditer(text):
        raw = m.group(0)
        seps = set(re.findall(r"[ -]", raw))
        if len(seps) > 1:  # "4111 1111-1111 1111" is not how anyone writes a card
            continue
        digits = re.sub(r"[ -]", "", raw)
        if _card_brand_ok(digits) and luhn_ok(digits):
            yield Span("card", m.start(), m.end(), digits)


# IBAN lengths by country (SWIFT IBAN registry).
_IBAN_LENGTHS = {
    "AD": 24, "AE": 23, "AL": 28, "AT": 20, "AZ": 28, "BA": 20, "BE": 16, "BG": 22, "BH": 22, "BR": 29,
    "BY": 28, "CH": 21, "CR": 22, "CY": 28, "CZ": 24, "DE": 22, "DK": 18, "DO": 28, "EE": 20, "EG": 29,
    "ES": 24, "FI": 18, "FO": 18, "FR": 27, "GB": 22, "GE": 22, "GI": 23, "GL": 18, "GR": 27, "GT": 28,
    "HR": 21, "HU": 28, "IE": 22, "IL": 23, "IQ": 23, "IS": 26, "IT": 27, "JO": 30, "KW": 30, "KZ": 20,
    "LB": 28, "LC": 32, "LI": 21, "LT": 20, "LU": 20, "LV": 21, "MC": 27, "MD": 24, "ME": 22, "MK": 19,
    "MR": 27, "MT": 31, "MU": 30, "NL": 18, "NO": 15, "PK": 24, "PL": 28, "PS": 29, "PT": 25, "QA": 29,
    "RO": 24, "RS": 22, "SA": 24, "SC": 31, "SE": 24, "SI": 19, "SK": 24, "SM": 27, "ST": 25, "SV": 28,
    "TL": 23, "TN": 24, "TR": 26, "UA": 29, "VA": 22, "VG": 24, "XK": 20,
}
_IBAN_RE = re.compile(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b")


def iban_ok(compact: str) -> bool:
    if _IBAN_LENGTHS.get(compact[:2]) != len(compact):
        return False
    moved = compact[4:] + compact[:4]
    number = "".join(str(int(ch, 36)) for ch in moved)
    return int(number) % 97 == 1


def _ibans(text: str) -> Iterable[Span]:
    for m in _IBAN_RE.finditer(text):
        raw = m.group(0)
        compact = raw.replace(" ", "")
        # A trailing word glued on by the optional space ("… 3000 Thanks") must not hide a valid IBAN.
        length = _IBAN_LENGTHS.get(compact[:2])
        if length and len(compact) > length:
            cut, seen = 0, 0
            for i, ch in enumerate(raw):
                if ch != " ":
                    seen += 1
                if seen == length:
                    cut = i + 1
                    break
            raw, compact = raw[:cut], compact[:length]
        if iban_ok(compact):
            yield Span("iban", m.start(), m.start() + len(raw), compact)


_SSN_RE = re.compile(r"(?<![\d-])(\d{3})-(\d{2})-(\d{4})(?![\d-])")
_SSN_BARE_RE = re.compile(r"(?i)\b(?:ssn|social security(?: number| no\.?)?)\b\W{0,5}(\d{9})\b")


def _ssn_ok(area: str, group: str, serial: str) -> bool:
    return area not in ("000", "666") and area[0] != "9" and group != "00" and serial != "0000"


def _ssns(text: str) -> Iterable[Span]:
    for m in _SSN_RE.finditer(text):
        if _ssn_ok(*m.groups()):
            yield Span("ssn", m.start(), m.end(), "".join(m.groups()))
    for m in _SSN_BARE_RE.finditer(text):
        d = m.group(1)
        if _ssn_ok(d[:3], d[3:5], d[5:]):
            yield Span("ssn", m.start(1), m.end(1), d)


_SIN_RE = re.compile(r"(?<![\d-])(\d{3})([ -])(\d{3})\2(\d{3})(?![\d-])")
_SIN_BARE_RE = re.compile(r"(?i)\b(?:sin|social insurance(?: number| no\.?)?)\b\W{0,5}(\d{9})\b")


def _sin_ok(d: str) -> bool:
    return d[0] not in "08" and luhn_ok(d)


def _sins(text: str) -> Iterable[Span]:
    for m in _SIN_RE.finditer(text):
        d = m.group(1) + m.group(3) + m.group(4)
        if _sin_ok(d):
            yield Span("sin", m.start(), m.end(), d)
    for m in _SIN_BARE_RE.finditer(text):
        if _sin_ok(m.group(1)):
            yield Span("sin", m.start(1), m.end(1), m.group(1))


_EMAIL_RE = re.compile(r"(?<![\w.+-])[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,24}(?![\w-])")


def _emails(text: str) -> Iterable[Span]:
    for m in _EMAIL_RE.finditer(text):
        yield Span("email", m.start(), m.end(), m.group(0).lower())


# A phone number: optional +, 10-15 digits with the separators people write. Dates, versions and IP
# addresses have dots or too few digits; a bare run of digits counts only with a leading +.
_PHONE_RE = re.compile(r"(?<![\w+.:/-])(\+?)(\(?\d[\d ().-]{8,22}\d)(?![\w.:/-]|-\d)")


def _phones(text: str) -> Iterable[Span]:
    for m in _PHONE_RE.finditer(text):
        plus, body = m.group(1), m.group(2)
        digits = re.sub(r"\D", "", body)
        if not 10 <= len(digits) <= 15:
            continue
        if not plus and not re.search(r"[ ().-]", body):
            continue
        if body.count(".") and not re.fullmatch(r"\(?\d{3}\)?\.\d{3}\.\d{4}", body):
            continue  # 1.2.3456789 is a version, 555.123.4567 is a phone
        yield Span("phone", m.start(), m.end(), plus + digits)


def _terms(text: str, terms: Iterable[str]) -> Iterable[Span]:
    for term in terms:
        term = term.strip()
        if not term:
            continue
        pattern = re.compile(r"(?<!\w)" + re.escape(term) + r"(?!\w)", re.IGNORECASE)
        for m in pattern.finditer(text):
            yield Span("term", m.start(), m.end(), term.lower())


_DETECTORS = {"card": _cards, "iban": _ibans, "ssn": _ssns, "sin": _sins, "email": _emails, "phone": _phones}


def find_spans(text: str, kinds: Iterable[str], terms: Iterable[str] = ()) -> list[Span]:
    """Non-overlapping spans of the given kinds, in text order. Where two overlap, the kind earlier
    in :data:`SPAN_KINDS` wins (a card number is not also reported as a phone number)."""
    wanted = [k for k in SPAN_KINDS if k in set(kinds)]
    found: list[Span] = []
    for kind in wanted:
        spans = _terms(text, terms) if kind == "term" else _DETECTORS[kind](text)
        for span in spans:
            if not any(span.start < s.end and s.start < span.end for s in found):
                found.append(span)
    return sorted(found, key=lambda s: s.start)
