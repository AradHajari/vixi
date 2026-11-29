"""Branch `through` (Fork chat from here, under an answer) in the gateway patch p12, with a fake adapter and database (no
upstream needed): middle answer, last answer, the before-the-message branch older clients use, and a failed cut."""
from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

pytest.importorskip("aiohttp")
from aiohttp import web  # noqa: E402

PATCH = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches" / "vixi_session_edit.py"
spec = importlib.util.spec_from_file_location("vixi_session_edit_through", PATCH)
edit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(edit)

# three user turns, answers between them (user turn ordinals 0, 1, 2)
TURNS = 3


class _Db:
    def __init__(self, fail=False):
        self.rewound, self.deleted, self.reopened, self.fail = [], [], [], fail

    def get_session(self, sid):
        return {"id": sid, "ended_at": None}

    def reopen_session(self, sid):
        self.reopened.append(sid)

    def rewind_user_turn(self, sid, ordinal):
        if self.fail:
            raise RuntimeError("boom")
        self.rewound.append((sid, ordinal))

    def delete_session(self, sid):
        self.deleted.append(sid)


def _adapter(db, ordinal):
    async def fork(_req):
        return web.json_response({"session": {"id": "child"}}, status=201)

    async def db_async():
        return db

    async def existing(_sid):
        return {}, None

    async def body(req):
        return await req.json(), None
    ad = SimpleNamespace(_check_auth=lambda _r: None, _get_existing_session_or_404=existing, _read_json_body=body,
                         _ensure_session_db_async=db_async, _handle_fork_session=fork,
                         _session_response=lambda s: s)
    edit._text = lambda c: c   # upstream's flatten_message_text is not importable here
    edit._turn_ordinal = lambda _db, _sid, _mid: (ordinal, {"content": "q", "timestamp": 1.5}, TURNS)
    return ad


class _Req:
    def __init__(self, payload):
        self.match_info, self._p = {"session_id": "s1"}, payload

    async def json(self):
        return self._p


def _branch(ordinal, payload, fail=False):
    db = _Db(fail)
    res = asyncio.run(edit.handle_branch(_adapter(db, ordinal), _Req(payload)))
    return db, res.status, json.loads(res.body)


def test_through_a_middle_answer_cuts_at_the_next_turn():
    db, status, body = _branch(1, {"message_id": 5, "through": True})
    assert status == 201 and db.rewound == [("child", 2)] and body["text"] == ""


def test_through_the_last_answer_keeps_the_whole_copy():
    db, status, body = _branch(TURNS - 1, {"message_id": 9, "through": True})
    assert status == 201 and db.rewound == [] and body["text"] == "" and body["session"]["id"] == "child"


def test_without_through_it_is_the_before_the_message_branch():
    db, status, body = _branch(1, {"message_id": 5})
    assert status == 201 and db.rewound == [("child", 1)] and body["text"] == "q"
    db, status, _ = _branch(0, {"message_id": 5, "through": "yes"})
    assert status == 201 and db.rewound == [("child", 0)]


def test_a_failed_cut_leaves_no_copy_behind():
    db, status, body = _branch(0, {"message_id": 5, "through": True}, fail=True)
    assert status == 409 and body["error"]["code"] == "not_rewindable" and db.deleted == ["child"]
