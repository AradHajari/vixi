"""Which device sent each user turn (QA UX-CHAT-5): turn rows from the edge-stamped device, matched to history by time."""
import json
import sqlite3
from pathlib import Path

from hermes_cloud import sessions
from hermes_cloud.turn_origins import TurnOrigins, assign, origin_for_started

LAPTOP = "11111111-1111-4111-8111-111111111111"
PHONE = "22222222-2222-4222-8222-222222222222"


def _user(ts, text="hi"):
    return {"role": "user", "content": text, "timestamp": ts}


def _asst(ts):
    return {"role": "assistant", "content": "ok", "timestamp": ts}


def test_assign_alternating_devices():
    rows = [_user(100.5), _asst(101), _user(200.3), _asst(201), _user(300.1)]
    assign(rows, [(100.0, LAPTOP), (200.0, PHONE), (300.0, LAPTOP)])
    assert [r.get("vixi_origin") for r in rows] == [
        {"deviceId": LAPTOP}, None, {"deviceId": PHONE}, None, {"deviceId": LAPTOP}]


def test_assign_skips_a_superseded_unstored_turn_and_rows_without_a_turn():
    # 150: a send that never got stored (latest candidate wins); 400: a Telegram message, no turn.
    rows = [_user(100.5), _user(200.5), _user(400.0)]
    assign(rows, [(100.0, LAPTOP), (199.0, LAPTOP), (200.0, PHONE)])
    assert rows[0]["vixi_origin"] == {"deviceId": LAPTOP}
    assert rows[1]["vixi_origin"] == {"deviceId": PHONE}
    assert "vixi_origin" not in rows[2]


def test_assign_skew_and_timestamp_formats():
    # Turn row a little after the stored timestamp (clock skew) still matches; too late does not. Seconds, ISO and ms.
    base = 1_800_000_000.0
    rows = [_user(base), _user("2027-01-15T08:03:20+00:00"), _user(int((base + 300) * 1000))]
    iso = 1_800_000_200.0  # 2027-01-15T08:03:20Z
    assign(rows, [(base + 1.5, LAPTOP), (iso, PHONE), (base + 303.0, LAPTOP)])
    assert rows[0]["vixi_origin"] == {"deviceId": LAPTOP}
    assert rows[1]["vixi_origin"] == {"deviceId": PHONE}
    assert "vixi_origin" not in rows[2]


def test_assign_skew_turns_and_used_turns_are_not_reused():
    # 10.5 is inside 10's skew and is the latest candidate, so 10 takes it; 11 then may take only a turn newer than 10.
    rows = [_user(10.0), _user(11.0)]
    assign(rows, [(9.0, PHONE), (10.5, LAPTOP)])
    assert rows[0]["vixi_origin"] == {"deviceId": LAPTOP}
    assert "vixi_origin" not in rows[1]
    # An unused turn between the previous message and a used one is still free for the next message.
    rows = [_user(10.0), _user(10.8)]
    assign(rows, [(10.2, PHONE), (11.5, LAPTOP)])
    assert rows[0]["vixi_origin"] == {"deviceId": LAPTOP}
    assert rows[1]["vixi_origin"] == {"deviceId": PHONE}


def test_assign_is_linear_on_a_long_history():
    import time as _time
    n = 5000
    rows = [_user(i * 10.0 + 0.5) for i in range(n)]
    turns = [(i * 10.0, LAPTOP if i % 2 else PHONE) for i in range(n)]
    t0 = _time.perf_counter()
    assign(rows, turns)
    assert _time.perf_counter() - t0 < 0.5  # the old nested scan took seconds here
    assert all(r["vixi_origin"]["deviceId"] == (LAPTOP if i % 2 else PHONE) for i, r in enumerate(rows))


def test_assign_leaves_other_rows_alone():
    rows = [_asst(100.5), {"role": "tool", "content": "x", "timestamp": 100.6}, {"role": "user", "content": "no ts"}]
    assign(rows, [(100.0, LAPTOP)])
    assert all("vixi_origin" not in r for r in rows)


def test_origin_for_started():
    turns = [(100.0, LAPTOP), (200.0, PHONE)]
    assert origin_for_started(200.4, turns) == PHONE
    assert origin_for_started(150.0, turns) == LAPTOP
    assert origin_for_started(199.0, turns) == PHONE  # within the skew
    assert origin_for_started(500.0, turns) is None   # nothing in the last two minutes


def test_origin_for_started_skips_turns_an_earlier_run_used():
    turns = [(100.0, LAPTOP)]
    # The laptop's send started the run at 100.3; a scheduled message starts another run at 130 with no turn of its own.
    assert origin_for_started(100.3, turns, after=None) == LAPTOP
    assert origin_for_started(130.0, turns, after=100.3) is None
    # A new send after that run gets its own mark.
    assert origin_for_started(161.0, [*turns, (160.8, PHONE)], after=130.0) == PHONE


def _store(tmp_path: Path, clock):
    return TurnOrigins(tmp_path, now=lambda: clock[0])


def test_claim_for_request_records_releases_and_forgets(tmp_path):
    clock = [100.0]
    t = _store(tmp_path, clock)
    hdr = {"X-Hermes-Device": LAPTOP.upper()}
    c = t.claim_for_request("POST", "/api/sessions/s1/chat/stream", hdr)
    c.accept()
    clock[0] = 150.0
    refused = t.claim_for_request("POST", "/api/sessions/s1/chat", {"x-hermes-device": PHONE})
    refused.release()  # 409 run_active: nothing left behind
    refused.release()
    assert t.for_session("s1") == [(100.0, LAPTOP.lower())]
    # No / invalid device header, other paths: nothing recorded.
    assert t.claim_for_request("POST", "/api/sessions/s1/chat/stream", {}) is None
    assert t.claim_for_request("POST", "/api/sessions/s1/chat/stream", {"x-hermes-device": "not-a-uuid"}) is None
    assert t.claim_for_request("GET", "/api/sessions/s1/messages", {"x-hermes-device": LAPTOP}) is None
    # Deleting the chat forgets its turns, but only once the gateway agreed.
    d = t.claim_for_request("DELETE", "/api/sessions/s1", {})
    d.release()
    assert t.for_session("s1")
    t.claim_for_request("DELETE", "/api/sessions/s1", {}).accept()
    assert t.for_session("s1") == []


def test_same_tick_turns_both_survive(tmp_path):
    t = _store(tmp_path, [100.0])
    t.begin("s1", LAPTOP).accept()
    t.begin("s1", PHONE).accept()
    assert [d for _, d in t.for_session("s1")] == [LAPTOP, PHONE]


def test_messages_filter_round_trip_and_passthrough(tmp_path):
    clock = [100.0]
    t = _store(tmp_path, clock)
    t.begin("s1", PHONE).accept()
    f = t.messages_filter("GET", "/api/sessions/s1/messages?inline_images=false")
    out = json.loads(f(json.dumps({"data": [_user(100.2), _asst(101)], "total": 2}).encode()))
    assert out["data"][0]["vixi_origin"] == {"deviceId": PHONE} and out["total"] == 2
    assert json.loads(f(json.dumps([_user(100.2)]).encode()))[0]["vixi_origin"] == {"deviceId": PHONE}
    odd = json.dumps({"error": "x"}).encode()
    assert f(odd) == odd
    assert t.messages_filter("GET", "/api/sessions/s1") is None
    assert t.messages_filter("POST", "/api/sessions/s1/messages") is None
    # A chat with no turns passes the bytes through untouched (even if they are not JSON).
    assert t.messages_filter("GET", "/api/sessions/s2/messages")(b"not json") == b"not json"


def test_stream_adds_origin_device_to_run_started(tmp_path):
    import asyncio

    t = TurnOrigins(tmp_path, now=lambda: 1000.0)
    t.begin("s1", PHONE).accept()
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    db.execute("CREATE TABLE events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.execute("CREATE TABLE runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    with db:
        db.execute("INSERT INTO events VALUES ('s1', 1, 'run.started', ?, 1000.3)", (json.dumps({"seq": 1, "run_id": "r1"}),))
        db.execute("INSERT INTO events VALUES ('s1', 2, 'assistant.delta', ?, 1000.5)", (json.dumps({"seq": 2, "run_id": "r1"}),))
        # A second run with no send of its own (a scheduled message): it must not borrow the phone's turn.
        db.execute("INSERT INTO events VALUES ('s1', 3, 'run.started', ?, 1030.0)", (json.dumps({"seq": 3, "run_id": "r2"}),))
    db.close()

    async def go():
        gen = sessions.stream(tmp_path, "s1", 0, poll_s=0.01)
        buf = b""
        async for chunk in gen:
            buf += chunk
            if buf.count(b"event: ") >= 3:
                break
        await gen.aclose()
        return buf
    raw = asyncio.run(go()).decode()
    started, second = [b for b in raw.split("\n\n") if "event: run.started" in b]
    delta = next(b for b in raw.split("\n\n") if "event: assistant.delta" in b)
    assert json.loads(started.split("data: ", 1)[1])["origin_device"] == PHONE
    assert "origin_device" not in delta
    assert "origin_device" not in json.loads(second.split("data: ", 1)[1])
