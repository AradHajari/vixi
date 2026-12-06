"""Vixi's release source: GitHub releases of AradHajari/vixi, no Nous channel feed (vixi/CONTRACT.md "Releases")."""

from __future__ import annotations

import pytest

from hermes_cli import source_releases, update_cmd_git


def test_official_repository_is_vixis():
    assert source_releases.OFFICIAL_REPOSITORY == "AradHajari/vixi"
    assert update_cmd_git.OFFICIAL_REPO_URL == "https://github.com/AradHajari/vixi.git"
    assert "git@github.com:AradHajari/vixi.git" in update_cmd_git.OFFICIAL_REPO_URLS
    assert not any("NousResearch" in url for url in update_cmd_git.OFFICIAL_REPO_URLS)


def test_no_channel_feed_is_read(monkeypatch):
    def no_network(*_a, **_k):
        raise AssertionError("no release feed may be fetched")

    monkeypatch.setattr(source_releases, "_read", no_network)
    assert source_releases._release_pointer("stable") == (None, None)
    assert source_releases._release_pointer("canary") == (None, None)
    with pytest.raises(ValueError, match="No release feed"):
        source_releases._resolve_channel("pm-preview", "AradHajari/vixi")


def test_a_preview_channel_fails_gracefully_without_a_feed():
    with pytest.raises(ValueError, match="No release feed"):
        source_releases.resolve_source_target("pm-preview", repository="AradHajari/vixi")


def test_stable_resolves_from_vixis_github_releases(monkeypatch):
    seen: list[str] = []
    sha = "a" * 40

    def fake_json(url):
        seen.append(url)
        if url.endswith("/releases/latest"):
            return {"draft": False, "prerelease": False, "tag_name": "v1.2.3"}
        if "/commits/" in url:
            return {"sha": sha}
        raise AssertionError(url)

    monkeypatch.setattr(source_releases, "_json", fake_json)
    assert source_releases.resolve_source_release("stable", repository=None, pointer=True) == ("v1.2.3", sha)
    assert all(url.startswith("https://api.github.com/repos/AradHajari/vixi/") for url in seen), seen


def test_a_failed_lookup_returns_nothing_instead_of_raising(monkeypatch):
    def offline(_url):
        raise OSError("offline")

    monkeypatch.setattr(source_releases, "_json", offline)
    assert source_releases.resolve_source_release("stable") == (None, None)
