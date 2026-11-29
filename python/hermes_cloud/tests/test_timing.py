"""vixi-turn plugin timing: one line per turn, no content, no stream hooks."""
from __future__ import annotations

import logging

import pytest

from hermes_cloud.hermes_plugin import vixi_turn as timing


@pytest.fixture(autouse=True)
def fresh():
    timing._reset()
    yield
    timing._reset()


def turn(sid="s1", turn_id="t1", platform="api_server", first_chunk_at=100.5, retry=0, prompt="SYS", started=100.0):
    timing.pre_llm_call(session_id=sid, turn_id=turn_id, platform=platform)
    timing.pre_api_request(session_id=sid, started_at=started, tool_count=7, system_prompt=prompt, approx_input_tokens=900,
                           retry_count=retry)
    timing.post_api_request(session_id=sid, started_at=started, first_chunk_at=first_chunk_at, api_duration=1.25, model="m1",
                            usage={"input_tokens": 10, "output_tokens": 5, "cache_read_tokens": 0, "cache_write_tokens": 68000})


def lines(caplog):
    return [r.getMessage() for r in caplog.records if r.getMessage().startswith("vixi-turn ")]


def test_one_line_with_fields(caplog):
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    turn()
    (ln,) = lines(caplog)
    assert "session=s1 n=1 cold=1" in ln and "ttfb_ms=500" in ln and "api_ms=1250" in ln
    assert "cache_write=68000" in ln and "tools=7" in ln and "sys_chars=3" in ln and "retries=0" in ln
    assert "prep_ms=" in ln and "model=m1" in ln


def test_cold_then_warm_and_repeat_turn_id(caplog):
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    turn(turn_id="a")
    turn(turn_id="b")
    a, b = lines(caplog)
    assert "cold=1" in a and "cold=0" in b and "n=2" in b
    timing.pre_llm_call(session_id="x", turn_id="z", platform="api_server")
    timing.pre_llm_call(session_id="x", turn_id="z", platform="api_server")
    assert timing._count == 3


def test_interleaved_sessions(caplog):
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    timing.pre_llm_call(session_id="a", turn_id="1", platform="api_server")
    timing.pre_llm_call(session_id="b", turn_id="1", platform="api_server")
    for s in ("a", "b"):
        timing.pre_api_request(session_id=s, started_at=1.0, system_prompt="p")
    for s in ("b", "a"):
        timing.post_api_request(session_id=s, started_at=1.0, first_chunk_at=1.1)
    assert len(lines(caplog)) == 2


def test_not_streamed_gives_minus_one(caplog):
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    turn(first_chunk_at=None)
    assert "ttfb_ms=-1" in lines(caplog)[0]


def test_other_platform_or_missing_session_silent(caplog):
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    turn(platform="cli")
    timing.pre_llm_call(platform="api_server")
    timing.post_api_request(first_chunk_at=1)
    assert lines(caplog) == []


def test_no_text_and_prompt_id_stable(caplog):
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    turn(prompt="secret prompt text")
    turn(turn_id="2", prompt="secret prompt text")
    turn(turn_id="3", prompt="other")
    a, b, c = lines(caplog)
    assert "secret" not in a
    pid = lambda s: [p.split("=")[1] for p in s.split() if p.startswith("prompt_id=")][0]
    assert len(pid(a)) == 8 and pid(a) == pid(b) != pid(c)


def test_state_bounded():
    for i in range(100):
        timing.pre_llm_call(session_id=f"s{i}", turn_id="t", platform="api_server")
    assert len(timing._states) <= timing.MAX_STATES


def test_retries_tracked(caplog):
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    turn(retry=2)
    assert "retries=2" in lines(caplog)[0]


def test_register_three_hooks_only():
    got = []

    class Ctx:
        def register_hook(self, name, fn):
            got.append(name)

    timing.register(Ctx())
    assert got == ["pre_llm_call", "pre_api_request", "post_api_request"]
    assert timing.LOG.name.startswith("hermes_plugins")


def test_prep_ms_comes_from_the_post_hook_start_when_the_pre_hook_has_none(caplog):
    # Upstream's first-iteration pre_api_request carries started_at=None (the attempt starts after the request is assembled).
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    timing.pre_llm_call(session_id="s9", turn_id="t9", platform="api_server")
    t_llm = timing._states["s9"]["t_llm"]
    timing.pre_api_request(session_id="s9", started_at=None, tool_count=3, system_prompt="p")
    timing.post_api_request(session_id="s9", started_at=t_llm + 0.4, first_chunk_at=t_llm + 1.4, api_duration=1.1, model="m1", usage={})
    (ln,) = lines(caplog)
    assert "prep_ms=400" in ln and "ttfb_ms=1000" in ln and "tools=3" in ln


def test_cache_telemetry_fields_gap_prompt_changed_and_steer(caplog):
    caplog.set_level(logging.INFO, logger=timing.LOG.name)
    turn(sid="sc", turn_id="t1", prompt="SYS_A")
    timing.pre_llm_call(session_id="sc", turn_id="t2", platform="api_server")
    timing.pre_api_request(
        session_id="sc", started_at=105.0, tool_count=7, system_prompt="SYS_B", approx_input_tokens=1000,
        request_messages=[{"role": "user", "content": "[OUT-OF-BAND USER MESSAGE]\nhi", "display_kind": "steer"}],
    )
    timing.post_api_request(
        session_id="sc", started_at=105.0, first_chunk_at=105.4, api_duration=0.8, model="m1",
        usage={"input_tokens": 200, "output_tokens": 20, "cache_read_tokens": 800, "cache_write_tokens": 0},
    )
    a, b = lines(caplog)
    assert "gap_s=-1.0" in a and "prompt_changed=0" in a and "steer=0" in a
    assert "unc=200" in b and "prompt_changed=1" in b and "steer=1" in b and "gap_s=-1.0" not in b
