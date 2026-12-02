"""Parity + behaviour tests for the LiteLLM DLP guardrail (run: python -m pytest services/model-proxy)."""
import asyncio
import json
import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import tavix_dlp as d  # noqa: E402

VECTORS = json.loads((pathlib.Path(__file__).parents[2] / "packages/protocol/dlp.vectors.json").read_text())


@pytest.mark.parametrize("v", VECTORS, ids=[v["text"][:30] for v in VECTORS])
def test_parity_with_protocol_detectors(v):
    assert sorted({k for k, _, _ in d.scan(v["text"])}) == sorted(v["kinds"])


def test_email_scan_is_linear_on_a_huge_message():
    import time
    t0 = time.monotonic()
    d.EMAIL.findall("a" * 200_000 + " " + "a." * 100_000)
    assert time.monotonic() - t0 < 3
    assert [k for k, _, _ in d.scan("mail Jo.Smith+tag@mail.example.co.uk now")] == ["email"]


class Key:
    def __init__(self, md):
        self.metadata = md
        self.team_metadata = {}


def run(coro):
    return asyncio.run(coro)


def test_consumer_keys_pass_through():
    data = {"messages": [{"role": "user", "content": "my key AKIAIOSFODNN7EXAMPLE"}]}
    assert run(d.TavixDlp().async_pre_call_hook(Key({}), None, data, "completion")) is data
    assert "AKIA" in data["messages"][0]["content"]


def test_block_rejects_the_request():
    data = {"messages": [{"role": "user", "content": "deploy with AKIAIOSFODNN7EXAMPLE please"}]}
    with pytest.raises(Exception) as e:
        run(d.TavixDlp().async_pre_call_hook(Key({"tavix_dlp": {"enabled": True}}), None, data, "completion"))
    assert "data loss prevention" in str(e.value.detail if hasattr(e.value, "detail") else e.value)


@pytest.mark.parametrize("data", [
    {"model": "m", "input": "deploy with AKIAIOSFODNN7EXAMPLE please"},
    {"model": "m", "input": [{"role": "user", "content": [{"type": "input_text", "text": "key AKIAIOSFODNN7EXAMPLE"}]}]},
    {"model": "embed", "input": ["fine", "key AKIAIOSFODNN7EXAMPLE"]},
    {"model": "m", "prompt": "key AKIAIOSFODNN7EXAMPLE"},
])
def test_responses_embeddings_and_completions_are_checked_too(data):
    with pytest.raises(Exception) as e:
        run(d.TavixDlp().async_pre_call_hook(Key({"tavix_dlp": {"enabled": True}}), None, data, "completion"))
    assert "data loss prevention" in str(e.value.detail if hasattr(e.value, "detail") else e.value)


def test_tool_output_in_responses_input_is_redacted_not_blocked():
    cfg = {"tavix_dlp": {"enabled": True}}
    data = {"model": "m", "input": [{"type": "function_call_output", "call_id": "c1", "output": "found AKIAIOSFODNN7EXAMPLE"}]}
    out = run(d.TavixDlp().async_pre_call_hook(Key(cfg), None, data, "completion"))
    assert "AKIA" not in out["input"][0]["output"] and out["input"][0]["call_id"] == "c1"


def test_redact_and_approve_kinds_are_redacted_in_prompts():
    cfg = {"tavix_dlp": {"actions": {"secret": "redact"}}}
    data = {"messages": [{"role": "user", "content": [{"type": "text", "text": "SSN 123-45-6789 key AKIAIOSFODNN7EXAMPLE mail ann@acme.com"}]}]}
    out = run(d.TavixDlp().async_pre_call_hook(Key(cfg), None, data, "completion"))
    t = out["messages"][0]["content"][0]["text"]
    assert "[REDACTED:ssn]" in t and "[REDACTED:secret]" in t and "ann@acme.com" in t
    assert out["metadata"]["tavix_dlp_findings"] == ["email", "secret", "ssn"]


def test_disabled_or_model_proxy_off():
    assert d.actions_for({"enabled": False}) is None
    assert d.actions_for({"modelProxy": False}) is None
    assert d.actions_for({"actions": {"card": "allow"}})["card"] == "allow"


def test_outputs_are_redacted():
    class Msg:
        content = "card 4111 1111 1111 1111 and sk_live_51Habcdefghijklmnop1234"

    class Choice:
        message = Msg()

    class Resp:
        choices = [Choice()]

    r = run(d.TavixDlp().async_post_call_success_hook({}, Key({"tavix_dlp": {}}), Resp()))
    assert r.choices[0].message.content == "card [REDACTED:card] and [REDACTED:secret]"


# ---- tool calls, Anthropic /v1/messages shapes, streams (security audit 2026-11-11, Gateways #8)
DLP = Key({"tavix_dlp": {}})
AKIA = "AKIAIOSFODNN7EXAMPLE"
CARD = "4111 1111 1111 1111"


def test_openai_tool_calls_and_tool_results_are_redacted_not_blocked():
    data = {"messages": [
        {"role": "user", "content": "check my config"},
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": "c1", "type": "function", "function": {"name": "write", "arguments": json.dumps({"text": f"key {AKIA}"})}}]},
        {"role": "tool", "tool_call_id": "c1", "content": [{"type": "text", "text": f"aws_key={AKIA} done"}]},
    ]}
    out = run(d.TavixDlp().async_pre_call_hook(DLP, None, data, "completion"))
    args = json.loads(out["messages"][1]["tool_calls"][0]["function"]["arguments"])
    assert args == {"text": "key [REDACTED:secret]"}
    assert AKIA not in out["messages"][2]["content"][0]["text"]
    assert out["metadata"]["tavix_dlp_findings"] == ["secret"]


def test_anthropic_blocks_system_tool_use_and_tool_result():
    data = {"system": [{"type": "text", "text": f"memory: card {CARD}"}], "messages": [
        {"role": "user", "content": [{"type": "text", "text": "hi"}]},
        {"role": "assistant", "content": [
            {"type": "thinking", "thinking": f"untouched {AKIA}", "signature": "sig"},
            {"type": "tool_use", "id": "t1", "name": "bash", "input": {"cmd": f"export K={AKIA}", "n": 2}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": [{"type": "text", "text": f"K={AKIA}"}]},
                                     {"type": "tool_result", "tool_use_id": "t2", "content": f"card {CARD}"}]},
    ]}
    out = run(d.TavixDlp().async_pre_call_hook(DLP, None, data, "anthropic_messages"))
    assert out["system"][0]["text"] == "memory: card [REDACTED:card]"
    asst = out["messages"][1]["content"]
    assert asst[0]["thinking"] == f"untouched {AKIA}"
    assert asst[1]["input"] == {"cmd": "export K=[REDACTED:secret]", "n": 2}
    tr = out["messages"][2]["content"]
    assert AKIA not in tr[0]["content"][0]["text"] and tr[1]["content"] == "card [REDACTED:card]"


def test_anthropic_user_text_still_blocks():
    data = {"system": "be nice", "messages": [{"role": "user", "content": [{"type": "text", "text": f"use {AKIA}"}]}]}
    with pytest.raises(Exception, match="(?s).*") as e:
        run(d.TavixDlp().async_pre_call_hook(DLP, None, data, "anthropic_messages"))
    assert "data loss prevention" in str(getattr(e.value, "detail", e.value))


def test_consumer_keys_untouched_everywhere():
    data = {"system": f"x {AKIA}", "messages": [{"role": "tool", "content": AKIA}]}
    assert run(d.TavixDlp().async_pre_call_hook(Key({}), None, data, "anthropic_messages")) is data
    resp = {"content": [{"type": "text", "text": AKIA}]}
    assert run(d.TavixDlp().async_post_call_success_hook({}, Key({}), resp))["content"][0]["text"] == AKIA

    async def gen():
        yield b"data: x\n\n"
    async def collect():
        return [c async for c in d.TavixDlp().async_post_call_streaming_iterator_hook(Key({}), gen(), {})]
    assert run(collect()) == [b"data: x\n\n"]


def test_anthropic_nonstream_response_is_redacted():
    resp = {"type": "message", "content": [{"type": "text", "text": f"here {AKIA}"},
                                           {"type": "tool_use", "id": "t", "name": "x", "input": {"card": CARD}}]}
    out = run(d.TavixDlp().async_post_call_success_hook({}, DLP, resp))
    assert out["content"][0]["text"] == "here [REDACTED:secret]" and out["content"][1]["input"] == {"card": "[REDACTED:card]"}


def test_openai_nonstream_tool_call_arguments_are_redacted():
    from types import SimpleNamespace as N
    fn = N(name="f", arguments=json.dumps({"k": AKIA}))
    resp = N(choices=[N(message=N(content=None, tool_calls=[N(function=fn)]))])
    run(d.TavixDlp().async_post_call_success_hook({}, DLP, resp))
    assert json.loads(fn.arguments) == {"k": "[REDACTED:secret]"}


def _split(s, n):
    return [s[i:i + n] for i in range(0, len(s), n)]


def _anthropic_frames(text_parts, json_parts):
    evs = [{"type": "message_start", "message": {"id": "m", "content": []}},
           {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}]
    evs += [{"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": t}} for t in text_parts]
    evs += [{"type": "content_block_stop", "index": 0},
            {"type": "content_block_start", "index": 1, "content_block": {"type": "tool_use", "id": "t", "name": "x", "input": {}}}]
    evs += [{"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": p}} for p in json_parts]
    evs += [{"type": "content_block_stop", "index": 1}, {"type": "message_delta", "delta": {"stop_reason": "tool_use"}},
            {"type": "message_stop"}]
    return b"".join(d.sse(e) for e in evs)


def _parse_sse(raw):
    text, js, types = "", "", []
    for frame in raw.split(b"\n\n"):
        data = [ln[5:].strip() for ln in frame.split(b"\n") if ln.startswith(b"data:")]
        if not data:
            continue
        ev = json.loads(data[0])
        types.append(ev["type"])
        dl = ev.get("delta") or {}
        text += dl.get("text", "") if dl.get("type") == "text_delta" else ""
        js += dl.get("partial_json", "") if dl.get("type") == "input_json_delta" else ""
    return text, js, types


@pytest.mark.parametrize("piece", [1, 3, 7, 64, 10_000])
def test_anthropic_stream_secret_split_across_chunks_and_bytes(piece):
    filler = "lorem ipsum dolor sit amet " * 30
    text = f"{filler}key {AKIA} and card {CARD} end {filler}"
    args = json.dumps({"cmd": f"curl -H 'auth: {AKIA}' postgres://u:pass123456@db/x"})
    raw = _anthropic_frames(_split(text, piece), _split(args, 5))

    async def gen():
        for c in _split(raw, 33):  # SSE frames split mid-frame too
            yield c

    async def collect():
        return b"".join([c async for c in d.TavixDlp().async_post_call_streaming_iterator_hook(DLP, gen(), {})])

    out_text, out_js, types = _parse_sse(run(collect()))
    assert out_text == d.redact(text, {"secret", "card"}) and AKIA not in out_text and "4111" not in out_text
    assert AKIA not in out_js and "pass123456" not in out_js and json.loads(out_js)["cmd"].startswith("curl")
    assert types[0] == "message_start" and types[-1] == "message_stop"


def test_chat_stream_text_and_tool_args():
    from types import SimpleNamespace as N
    text = ("word " * 80) + f"secret {AKIA} tail"
    chunks = []
    for i, t in enumerate(_split(text, 4)):
        chunks.append(N(choices=[N(index=0, finish_reason=None, delta=N(content=t, tool_calls=None))]))
    for p in _split(json.dumps({"k": AKIA}), 3):
        chunks.append(N(choices=[N(index=0, finish_reason=None, delta=N(content=None, tool_calls=[N(index=0, function=N(arguments=p))]))]))
    chunks.append(N(choices=[N(index=0, finish_reason="tool_calls", delta=N(content=None, tool_calls=None))]))

    async def gen():
        for c in chunks:
            yield c

    async def collect():
        return [c async for c in d.TavixDlp().async_post_call_streaming_iterator_hook(DLP, gen(), {})]

    out = run(collect())
    got = "".join(c.choices[0].delta.content or "" for c in out)
    args = "".join(tc.function.arguments for c in out for tc in (c.choices[0].delta.tool_calls or []))
    assert got == d.redact(text, {"secret", "card"}) and json.loads(args) == {"k": "[REDACTED:secret]"}


def test_text_stream_emits_early_and_holds_only_the_tail():
    ts = d.TextStream()
    emitted = "".join(ts.feed(w + " ") for w in ["word"] * 200)
    assert len(emitted) >= 1000 - d.STREAM_TAIL - 5 and len(ts.buf) <= d.STREAM_TAIL + 5


@pytest.mark.parametrize("unit", ["a", "Zq9", "-----BEGIN PRIVATE KEY-----"])
def test_text_stream_is_linear_on_long_unbroken_output(unit):
    """Item 13: 64 KB with no whitespace in 1-char deltas must not rescan the whole held buffer on every delta."""
    import time
    text = (unit * (65536 // len(unit) + 1))[:65536]
    ts = d.TextStream()
    t0 = time.process_time()  # CPU time: wall time on a loaded build machine says nothing about the algorithm
    out = "".join(ts.feed(ch) for ch in text) + ts.flush()
    assert time.process_time() - t0 < 1.0
    assert len(ts.buf) == 0 and (out == text or "[REDACTED:" in out)


def test_text_stream_secret_in_unbroken_run_is_still_redacted():
    ts = d.TextStream()
    text = "x" * 600 + "=" + AKIA + "=" + "y" * 900
    out = "".join(ts.feed(ch) for ch in text) + ts.flush()
    assert AKIA not in out


@pytest.mark.parametrize("pad", range(0, 260, 13))
def test_text_stream_never_cuts_a_keyword_secret_from_its_keyword(pad):
    """A cut between "password:" and its value used to emit the keyword and leave a bare value the next scan missed."""
    for text in ["word " * pad + "my password: Xy7kq2LmZp9w " + "filler words go here " * 30,
                 '{"a":"' + "b" * (600 + pad) + '","password":"Xy7kq2LmZp9wQ","c":"' + "d" * 900 + '"}']:
        ts = d.TextStream()
        out = "".join(ts.feed(ch) for ch in text) + ts.flush()
        assert "Xy7kq2LmZp9w" not in out


def test_text_stream_does_not_cut_inside_a_url_in_an_unbroken_run():
    text = "x" * 650 + "https://ex.com/p/AbCdEf123456GhIjKl789012MnOpQr345678StUv" + "y" * 900
    ts = d.TextStream()
    assert "".join(ts.feed(ch) for ch in text) + ts.flush() == text


def test_post_call_fails_closed_on_redaction_error(monkeypatch):
    before = d.DLP_ERROR_COUNT
    monkeypatch.setattr(d, "redact_response", lambda _resp: (_ for _ in ()).throw(RuntimeError("boom")))
    resp = {"type": "message", "content": [{"type": "text", "text": f"secret {AKIA}"}]}
    with pytest.raises(Exception) as exc:
        run(d.TavixDlp().async_post_call_success_hook({}, DLP, resp))
    assert "DLP redaction error" in str(getattr(exc.value, "detail", exc.value))
    assert d.DLP_ERROR_COUNT == before + 1


def test_stream_fails_closed_and_does_not_leak_subsequent_chunks(monkeypatch):
    before = d.DLP_ERROR_COUNT
    calls = 0

    def flaky_redact(text: str) -> str:
        nonlocal calls
        calls += 1
        raise RuntimeError("scanner crash")

    monkeypatch.setattr(d, "redact_output", flaky_redact)

    async def gen():
        yield {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}
        yield {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": f"first {AKIA}"}}
        yield {"type": "content_block_stop", "index": 0}
        yield {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": f"second {CARD}"}}

    seen = []

    async def collect():
        async for ev in d.TavixDlp().async_post_call_streaming_iterator_hook(DLP, gen(), {}):
            seen.append(ev)

    with pytest.raises(d.DlpRedactionError):
        run(collect())
    joined = json.dumps(seen)
    assert AKIA not in joined and "4111" not in joined
    assert d.DLP_ERROR_COUNT == before + 1


def test_stream_malformed_chunk_fails_closed():
    async def gen():
        # Malformed event dict where content_block is a non-dict causing attribute error inside events()
        yield {"type": "content_block_start", "index": 0, "content_block": "not-a-dict"}
        yield {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": AKIA}}

    seen = []

    async def collect():
        async for ev in d.TavixDlp().async_post_call_streaming_iterator_hook(DLP, gen(), {}):
            seen.append(ev)

    with pytest.raises(d.DlpRedactionError):
        run(collect())
    assert AKIA not in json.dumps(seen)
