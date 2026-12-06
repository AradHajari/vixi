"""The terminal UI and the Python backend agree on the text one side writes and the other matches.

- ``tui_gateway`` answers a method it does not serve with ``unknown_method_message``; the TUI reads that
  answer with ``UNAVAILABLE_METHOD_RE`` (ui-tui/src/app/userMessages.ts) so it is not shown as version skew.
  Vixi's backend says "Vixi backend" and an upstream backend "Hermes backend": the TUI reads both.
- The TUI's translated taglines come from the backend's locale catalogs; the brand layer drops them so the
  TUI shows its own branded English (vixi/brand/copy-rules.json ``catalog_dropped_keys``).
"""

from __future__ import annotations

import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def _tui_unavailable_pattern() -> re.Pattern[str]:
    source = (REPO / "ui-tui" / "src" / "app" / "userMessages.ts").read_text(encoding="utf-8")
    literal = re.search(r"^const UNAVAILABLE_METHOD_RE = /(.+)/$", source, re.MULTILINE)
    assert literal, "UNAVAILABLE_METHOD_RE moved in ui-tui/src/app/userMessages.ts"
    # The pattern uses only syntax JavaScript and Python share (\S, groups, anchors).
    return re.compile(literal.group(1))


def test_the_tui_reads_this_backends_unavailable_method_answer():
    from tui_gateway.contracts.registry import unknown_method_message

    message = unknown_method_message("groups.no_such_verb")
    assert message == "unknown method: groups.no_such_verb — not available on this Vixi backend"
    match = _tui_unavailable_pattern().fullmatch(message)
    assert match and match.group(1) == "groups.no_such_verb"


def test_the_tui_still_reads_an_upstream_backends_answer():
    upstream = "unknown method: groups.no_such_verb — not available on this Hermes backend"
    assert _tui_unavailable_pattern().fullmatch(upstream)


def test_translated_tui_taglines_are_dropped_so_the_branded_english_shows():
    from agent import i18n

    rules = json.loads((REPO / "vixi" / "brand" / "copy-rules.json").read_text(encoding="utf-8"))
    dropped = rules["catalog_dropped_keys"]["values"]
    assert dropped == ["chatBits.branding.tagFull", "chatBits.branding.tagMid"]
    raw = (REPO / "locales" / "fr.tui.yaml").read_text(encoding="utf-8")
    assert "chatBits.branding.tagFull" in raw  # upstream still ships the translation
    for lang in i18n.SUPPORTED_LANGUAGES:
        catalog = i18n.surface_catalog(lang, "tui")
        assert not set(dropped) & set(catalog), lang
