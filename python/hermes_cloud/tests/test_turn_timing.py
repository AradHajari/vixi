from __future__ import annotations

import logging

from hermes_cloud import turn_timing

SSE = (b'event: run.started\ndata: {"ts": 12.5, "run_id": "r"}\n\n'
       b'event: assistant.delta\ndata: {"t": "a"}\n\n'
       b'event: assistant.delta\ndata: {"t": "b"}\n\n'
       b'event: run.completed\ndata: {}\n\n')


async def gen(chunks):
    for c in chunks:
        yield c


async def drain(it):
    return [c async for c in it]


def edge_lines(caplog):
    return [r.getMessage() for r in caplog.records if r.getMessage().startswith("vixi-turn-edge")]


async def test_passthrough_split_and_counts(caplog):
    caplog.set_level(logging.INFO, logger=turn_timing.LOG.name)
    turn_timing._first_stream = True
    chunks = [SSE[i:i + 7] for i in range(0, len(SSE), 7)]
    out = await drain(turn_timing.timed(gen(chunks), "sid", 0.0))
    assert b"".join(out) == SSE
    (ln,) = edge_lines(caplog)
    assert "session=sid cold=1" in ln and "deltas=2" in ln and "run_started_ts=12.500" in ln
    assert f"bytes={len(SSE)}" in ln and "first_delta_ms=" in ln and "first_delta_ms=-1" not in ln


async def test_cold_only_first(caplog):
    caplog.set_level(logging.INFO, logger=turn_timing.LOG.name)
    turn_timing._first_stream = True
    await drain(turn_timing.timed(gen([SSE]), "a", 0.0))
    await drain(turn_timing.timed(gen([SSE]), "b", 0.0))
    a, b = edge_lines(caplog)
    assert "cold=1" in a and "cold=0" in b


async def test_early_close_logs_once(caplog):
    caplog.set_level(logging.INFO, logger=turn_timing.LOG.name)
    it = turn_timing.timed(gen([SSE, SSE]), "e", 0.0)
    await it.__anext__()
    await it.aclose()
    assert len(edge_lines(caplog)) == 1


async def test_bookkeeping_error_does_not_break(caplog, monkeypatch):
    caplog.set_level(logging.INFO, logger=turn_timing.LOG.name)
    monkeypatch.setattr(turn_timing.json, "loads", lambda *_: (_ for _ in ()).throw(ValueError("x")))
    out = await drain(turn_timing.timed(gen([SSE]), "x", 0.0))
    assert out == [SSE]


def test_session_of():
    assert turn_timing.session_of("/api/sessions/abc/chat/stream?x=1") == "abc"
    assert turn_timing.session_of("/v1/runs") == "-"
