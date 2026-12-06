"""Location reminders: the vixi://remind link the agent sends to the owner's phone."""

from __future__ import annotations

import json
import sys
import urllib.parse

import httpx
import pytest

API = "https://app.tavix.dev"
PUBLIC = "https://brave-otter.agents.tavix.dev"
TOKEN = "inst_tok_secret"


class Recorder:
    """An httpx MockTransport that records requests and answers with a fixed status."""

    def __init__(self, status: int = 200) -> None:
        self.requests: list[httpx.Request] = []
        self.status = status
        self.transport = httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return httpx.Response(self.status, json={"sent": 1})

    def payloads(self) -> list[dict]:
        return [json.loads(r.content) for r in self.requests]


@pytest.fixture
def rem(plugin):
    return sys.modules[f"{plugin.__name__}.reminders"]


@pytest.fixture
def tool(rem, push_mod):
    def make(recorder: Recorder):
        config = push_mod.PushConfig(api_url=API, token=TOKEN, public_url=PUBLIC)
        return rem.ReminderTool(push_mod.PushClient(config, transport=recorder.transport))
    return make


def query(link: str) -> dict[str, str]:
    parts = urllib.parse.urlsplit(link)
    assert parts.scheme == "vixi" and parts.netloc == "remind"
    return dict(urllib.parse.parse_qsl(parts.query, strict_parsing=True))


class TestLink:
    def test_place(self, rem):
        link, title, where = rem.reminder_link({"title": "Buy milk", "place": "Safeway, 1641 Davie St"})
        assert query(link) == {"title": "Buy milk", "place": "Safeway, 1641 Davie St", "radius": "200", "when": "arrive"}
        assert "+" not in link  # spaces as %20, which every URL parser reads the same way
        assert title == "Buy milk" and where == "when they arrive at Safeway, 1641 Davie St"

    def test_coordinates_leave_and_radius_clamped(self, rem):
        link, _, where = rem.reminder_link({"title": "Lock up", "body": "Back door", "latitude": 49.2827,
                                            "longitude": -123.1207, "radius_m": 10, "when": "leave"})
        assert query(link) == {"title": "Lock up", "body": "Back door", "lat": "49.282700", "lon": "-123.120700",
                               "radius": "100", "when": "leave"}
        assert where.startswith("when they leave 49.2827")
        assert query(rem.reminder_link({"title": "x", "place": "p", "radius_m": 99999})[0])["radius"] == "5000"

    @pytest.mark.parametrize("params, error", [
        ({"place": "Home"}, "title"),
        ({"title": "x"}, "place"),
        ({"title": "x", "latitude": 1}, "both"),
        ({"title": "x", "latitude": 91, "longitude": 0}, "latitude"),
        ({"title": "x", "latitude": "abc", "longitude": 0}, "latitude"),
        ({"title": "x", "latitude": float("nan"), "longitude": 0}, "latitude"),
        ({"title": "x", "place": "p", "when": "sometime"}, "when"),
        ({"title": "x", "place": "p", "radius_m": "big"}, "radius"),
    ])
    def test_rejects(self, rem, params, error):
        with pytest.raises(Exception, match=error):
            rem.reminder_link(params)

    def test_fits_the_push_url_limit(self, rem):
        link, _, _ = rem.reminder_link({"title": "日" * 200, "place": "東京" * 200, "body": "本" * 600})
        assert len(link) <= rem.LINK_MAX
        q = query(link)
        assert "body" not in q and q["title"] == "日" * 119 + "…" and q["place"].startswith("東京")
        # Latin text keeps everything.
        link, _, _ = rem.reminder_link({"title": "t" * 200, "place": "p" * 400, "body": "b" * 600})
        assert {k: len(v) for k, v in query(link).items() if k in ("title", "place", "body")} == {
            "title": 120, "place": 300, "body": 500}


class TestTool:
    def test_sends_a_push_with_the_link(self, tool):
        rec = Recorder(status=202)
        out = json.loads(tool(rec).handle({"title": "Buy milk", "place": "Safeway"}))
        assert out["success"] is True and "confirm" in out["note"]
        (sent,) = rec.payloads()
        assert sent["category"] == "location_reminder"
        assert sent["title"] == "Reminder: Buy milk"
        assert sent["body"] == "Tap to turn on this reminder for when they arrive at Safeway."
        assert query(sent["url"])["place"] == "Safeway"
        assert rec.requests[0].url == httpx.URL(f"{API}/api/internal/push")
        assert rec.requests[0].headers["authorization"] == f"Bearer {TOKEN}"

    def test_reports_bad_arguments_without_sending(self, tool):
        rec = Recorder()
        out = json.loads(tool(rec).handle({"title": "x"}))
        assert out["success"] is False and "place" in out["error"]
        assert rec.requests == []

    def test_reports_no_devices(self, tool):
        out = json.loads(tool(Recorder(status=404)).handle({"title": "x", "place": "p"}))
        assert out == {"success": False, "status": 404, "error": "the owner has no devices registered for notifications"}
