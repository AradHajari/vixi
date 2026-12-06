"""The installers fetch uv and Git from their official releases; Nous's asset host is only a verified fallback.

Decision (P0j): upstream already downloads from astral-sh/uv and git-for-windows on GitHub first and checks every
byte against the sha256 pinned in pm/lock.json. ``hermes-assets.nousresearch.com`` is tried only when that
download fails for a network reason (tests/scripts/test_bootstrap_mirror.py drives the order), it serves the
same pinned bytes by digest, and the request carries no user data. It stays so an install still works where
GitHub is blocked or down. These checks keep that true for every pin the installers carry
(the site serves the same scripts, vixi/site/scripts/sync-installers.mjs).
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OFFICIAL = re.compile(r"^https://github\.com/(astral-sh/uv|git-for-windows/git)/releases/download/")
MIRROR = "https://hermes-assets.nousresearch.com/upstream/sha256/"


def _sh_pins() -> list[tuple[str, str, str]]:
    text = (ROOT / "scripts/install.sh").read_text(encoding="utf-8")
    return re.findall(r'UV_PIN_URL="([^"]+)"\s+UV_PIN_MIRROR="([^"]+)"\s+UV_PIN_SHA256="([^"]+)"', text)


def _ps1_pins() -> list[tuple[str, str, str]]:
    text = (ROOT / "scripts/install.ps1").read_text(encoding="utf-8")
    return re.findall(r'Url\s*=\s*"([^"]+)"\s+MirrorUrl\s*=\s*"([^"]+)"\s+Sha256\s*=\s*"([^"]+)"', text)


def test_every_pin_is_an_official_release_with_a_digest_addressed_fallback():
    pins = _sh_pins() + _ps1_pins()
    assert len(pins) >= 6 + 4  # uv on six POSIX targets; uv and PortableGit on two Windows targets
    for url, mirror, digest in pins:
        assert OFFICIAL.match(url), url
        assert re.fullmatch(r"[0-9a-f]{64}", digest), url
        assert mirror == MIRROR + digest, url  # the fallback can only serve the pinned bytes


def test_the_official_release_is_tried_first():
    sh = (ROOT / "scripts/install.sh").read_text(encoding="utf-8")
    assert sh.index('curl -LsSf "$UV_PIN_URL"') < sh.index('curl -LsSf "$UV_PIN_MIRROR"')
    ps1 = (ROOT / "scripts/install.ps1").read_text(encoding="utf-8")
    assert "$urls = @($Url)" in ps1 and "$urls += $MirrorUrl" in ps1
