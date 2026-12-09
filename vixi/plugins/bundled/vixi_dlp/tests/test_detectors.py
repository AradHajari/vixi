"""Detectors: real numbers are found, look-alikes are not."""

from __future__ import annotations

import pytest


def kinds(mods, text, which=None, terms=()):
    spans = mods.detectors.find_spans(text, which or mods.detectors.SPAN_KINDS, terms)
    return [(s.kind, text[s.start:s.end]) for s in spans]


@pytest.mark.parametrize("card", [
    "4242 4242 4242 4242", "4242424242424242", "5555-5555-5555-4444", "378282246310005", "6011111111111117",
    "3566002020360505", "2223003122003222",
])
def test_cards_found(mods, card):
    assert kinds(mods, f"pay with {card} please") == [("card", card)]


@pytest.mark.parametrize("text", [
    "4242424242424241",           # Luhn fails
    "1234567890123456",           # no brand, fails Luhn
    "order 9999999999999995",     # passes Luhn, no brand
    "4242 4242-4242 4242",        # mixed separators
    "1.4242424242424242",         # part of a decimal
])
def test_card_lookalikes_ignored(mods, text):
    assert kinds(mods, text, ["card"]) == []


def test_iban(mods):
    assert kinds(mods, "to GB82 WEST 1234 5698 7654 32 thanks") == [("iban", "GB82 WEST 1234 5698 7654 32")]
    assert kinds(mods, "DE89370400440532013000") == [("iban", "DE89370400440532013000")]
    assert kinds(mods, "GB82 WEST 1234 5698 7654 33", ["iban"]) == []  # checksum
    assert kinds(mods, "GB82WEST123456987654", ["iban"]) == []  # wrong length for GB


def test_ssn(mods):
    assert kinds(mods, "ssn 123-45-6789", ["ssn"]) == [("ssn", "123-45-6789")]
    assert kinds(mods, "My SSN: 123456789", ["ssn"]) == [("ssn", "123456789")]
    for bad in ("000-12-3456", "666-12-3456", "912-12-3456", "123-00-4567", "123-45-0000", "a 123456789 b"):
        assert kinds(mods, bad, ["ssn"]) == [], bad


def test_sin(mods):
    assert kinds(mods, "SIN 130 692 544", ["sin"]) == [("sin", "130 692 544")]
    assert kinds(mods, "social insurance number 130692544", ["sin"]) == [("sin", "130692544")]
    assert kinds(mods, "130 692 545", ["sin"]) == []  # Luhn
    assert kinds(mods, "130 692-544", ["sin"]) == []  # mixed separators


def test_email_and_phone(mods):
    assert kinds(mods, "write to Ana.B+x@mail.example.co.uk today") == [("email", "Ana.B+x@mail.example.co.uk")]
    for phone in ("+1 (415) 555-2671", "415-555-2671", "+447911123456", "415.555.2671"):
        assert kinds(mods, f"call {phone} now", ["phone"]) == [("phone", phone)], phone
    for text in ("on 2026-12-09", "ip 192.168.1.10", "v1.2.3456789", "id 1234567890", "12:30:45:678901"):
        assert kinds(mods, text, ["phone"]) == [], text


def test_terms_whole_words_case_insensitive(mods):
    found = kinds(mods, "Project falcon launch; falconry is fine", ["term"], terms=["project FALCON", "Acme"])
    assert found == [("term", "Project falcon")]


def test_overlap_goes_to_the_stronger_kind(mods):
    # A spaced card number is also phone-shaped; it is reported once, as a card.
    assert kinds(mods, "4242 4242 4242 4242") == [("card", "4242 4242 4242 4242")]


def test_luhn(mods):
    assert mods.detectors.luhn_ok("79927398713") and not mods.detectors.luhn_ok("79927398710")
