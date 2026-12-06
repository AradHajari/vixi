"""Credit to the project Vixi is based on: named as "Nous Research (Hermes Agent)" in upstream's credit lines and
kept verbatim in the About credit; everywhere else the product and Nous renames still apply (copy-rules.json
upstream-credit, upstream-credit-name, kept_literals)."""

from __future__ import annotations

import pytest

from vixi.backend.brand import rebrand_text

NAME = "Nous Research (Hermes Agent)"


@pytest.mark.parametrize(("text", "credited"), [
    ("Built and maintained by Nous Research.", f"Built and maintained by {NAME}."),
    ("Reviewed by Nous.", f"Reviewed by {NAME}."),
    ("Von Nous geprüft.", f"Von {NAME} geprüft."),
])
def test_credit_lines_name_the_upstream_maker(text, credited):
    assert rebrand_text(text) == credited


def test_about_credit_is_kept_verbatim():
    credit = "Vixi is based on Hermes Agent by Nous Research (MIT)."
    assert rebrand_text(credit) == credit


# Python keeps a bare "Nous Research" (the Hermes model maker) by design; the renderer renames it (visible-copy.test.mjs).
@pytest.mark.parametrize("text", ["Hermes Agent is ready.", "Install Hermes Agent by Nous Research."])
def test_the_names_stay_out_of_everyday_copy(text):
    out = rebrand_text(text)
    assert "Hermes Agent" not in out
    assert "⟦" not in out
