"""cm.py + hermes_plugin/meter_hooks.py: exact provider usage per call, estimates flagged, compaction, rewind."""
from __future__ import annotations

import json
import sqlite3

from hermes_cloud import context_meter as cm
from hermes_cloud.hermes_plugin import meter_hooks


def usage(prompt, fresh, cache, out, reasoning=0):
    return {"prompt_tokens": prompt, "input_tokens": fresh, "cache_read_tokens": cache, "cache_write_tokens": 0,
            "output_tokens": out, "reasoning_tokens": reasoning}


def test_used_is_the_last_call_and_totals_are_sums(tmp_path):
    cm.on_call(tmp_path, "s", usage=usage(22_699, 22_699, 0, 223), model="gemini-4-neon-medium")
    cm.on_call(tmp_path, "s", usage=usage(24_053, 3_411, 20_642, 997), model="gemini-4-neon-medium")
    m = cm.meter(tmp_path, "s")
    assert (m["used_tokens"], m["source"]) == (24_053, "exact")           # not 22_699 + 24_053
    t = m["totals"]
    assert (t["input"], t["output"], t["cache_read"], t["fresh"], t["total"], t["calls"]) == (46_752, 1_220, 20_642, 26_110, 47_972, 2)
    # neon-medium: fresh * 3 + cached * 0.15 + out * 15 per 1M, summed per call
    c1 = (22_699 * 3 + 223 * 15) / 1e6
    c2 = (3_411 * 3 + 20_642 * 0.15 + 997 * 15) / 1e6
    assert abs(t["cost_usd"] - (c1 + c2)) < 1e-12 and t["cost_approx"] is False
    lc = m["last_call"]
    assert (lc["fresh_tokens"], lc["cache_read_tokens"], lc["output_tokens"], lc["total_tokens"]) == (3_411, 20_642, 997, 25_050)
    assert abs(lc["cost_usd"] - c2) < 1e-12 and m["model"] == "gemini-4-neon-medium"
    assert (m["window_tokens"], m["compact_at_tokens"]) == (1_048_576, 250_000)
    assert m["last_call"]["cache_read_tokens"] == 20_642 and m["percent_to_compaction"] == round(100 * 24_053 / 250_000, 1)


def test_a_call_without_usage_changes_nothing(tmp_path):
    assert cm.on_call(tmp_path, "s", usage=None) is False
    assert cm.meter(tmp_path, "s")["source"] == "none" and cm.meter(tmp_path, "s")["used_tokens"] is None


def test_estimate_before_the_call_exact_after(tmp_path):
    cm.on_call(tmp_path, "s", usage=usage(20_000, 20_000, 0, 10))
    cm.on_request(tmp_path, "s", approx=26_500, system_chars=40_000, message_chars=8_000, images=2)
    m = cm.meter(tmp_path, "s")
    assert (m["used_tokens"], m["source"]) == (26_500, "estimate")
    cm.on_call(tmp_path, "s", usage=usage(27_100, 2_000, 25_100, 40))
    m = cm.meter(tmp_path, "s")
    assert (m["used_tokens"], m["source"]) == (27_100, "exact")
    b = m["breakdown"]
    assert sum(b.values()) == 27_100 and b["images"] == 2 * cm.IMAGE_TOKENS and m["images"] == 2   # images keep their price


def test_learned_image_price_is_used(tmp_path):
    (tmp_path / "cache").mkdir()
    (tmp_path / "cache" / "image_token_costs.json").write_text(json.dumps({"gemini-4-neon-high@host": 1042}))
    assert cm.image_tokens(tmp_path, "gemini-4-neon-high") == 1042
    assert cm.image_tokens(tmp_path, "other") == cm.IMAGE_TOKENS


def test_compaction_drops_the_figure_at_once_then_exact(tmp_path):
    cm.on_call(tmp_path, "s", usage=usage(200_043, 1_000, 199_043, 300))
    cm.on_compaction(tmp_path, "s", before=200_043, after=69_652, kind="summarize", reason="threshold", now=100.0)
    m = cm.meter(tmp_path, "s", now=101.0)
    assert (m["used_tokens"], m["source"]) == (69_652, "estimate")
    assert m["compactions"]["count"] == 1 and m["compactions"]["last"]["before"] == 200_043 and m["compactions"]["last"]["after"] == 69_652
    cm.on_call(tmp_path, "s", usage=usage(71_900, 900, 71_000, 80))
    m = cm.meter(tmp_path, "s")
    assert (m["used_tokens"], m["source"]) == (71_900, "exact") and m["compactions"]["count"] == 1


def _db(home, rewinds=0, calls=2):
    db = sqlite3.connect(home / "state.db")
    db.executescript("""CREATE TABLE sessions (id TEXT PRIMARY KEY, model TEXT, input_tokens INT, output_tokens INT, cache_read_tokens INT,
        cache_write_tokens INT, reasoning_tokens INT, api_call_count INT, rewind_count INT, estimated_cost_usd REAL, actual_cost_usd REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, api_content TEXT, tool_calls TEXT, active INT);""")
    db.execute("INSERT INTO sessions VALUES ('s','gemini-4-neon-high',26110,1220,20642,0,0,?,?,0.0,NULL)", (calls, rewinds))
    db.execute("INSERT INTO messages VALUES (1,'s','user','x',NULL,NULL,1)")
    db.execute("INSERT INTO messages VALUES (2,'s','assistant',?,NULL,NULL,1)", ("y" * 3600,))
    db.execute("INSERT INTO messages VALUES (3,'s','user','gone',NULL,NULL,0)")
    db.commit()
    return db


def test_totals_come_from_the_session_row_and_cost_is_not_invented(tmp_path):
    _db(tmp_path)
    m = cm.meter(tmp_path, "s")
    assert m["totals"]["input"] == 26_110 + 20_642 and m["totals"]["output"] == 1_220 and m["totals"]["calls"] == 2
    assert m["totals"]["cost_usd"] is not None and m["totals"]["cost_approx"] is True   # calls this meter never saw: today's rate, flagged
    assert m["totals"]["cost_usd"] != 0.0                       # the instance's recorded 0.0 is not used
    assert m["source"] == "estimate" and m["used_tokens"] >= 1000 + cm.FIXED_TOKENS   # a chat this meter never saw: counted from rows


def test_rewind_makes_the_old_figure_stale(tmp_path):
    db = _db(tmp_path, rewinds=0)
    cm.on_call(tmp_path, "s", usage=usage(90_000, 1_000, 89_000, 50), rewinds=cm.rewind_count(tmp_path, "s"))
    assert cm.meter(tmp_path, "s")["used_tokens"] == 90_000
    db.execute("UPDATE sessions SET rewind_count=1"); db.commit()   # an edit / rewind
    m = cm.meter(tmp_path, "s")
    assert (m["source"], m["stale"]) == ("estimate", "rewind") and m["used_tokens"] < 30_000
    cm.on_call(tmp_path, "s", usage=usage(25_000, 25_000, 0, 5), rewinds=1)   # the next call is exact again
    m = cm.meter(tmp_path, "s")
    assert (m["used_tokens"], m["source"], m["stale"]) == (25_000, "exact", None)


def test_a_model_switch_moves_the_window(tmp_path):
    cm.on_call(tmp_path, "s", usage=usage(1_000, 1_000, 0, 1), model="gemini-4-neon-high")
    assert cm.meter(tmp_path, "s", "claude-x")["window_tokens"] == 200_000
    assert cm.meter(tmp_path, "s")["window_tokens"] == 1_048_576


def test_hooks_record_and_push(tmp_path, monkeypatch):
    sent = []
    monkeypatch.setattr(meter_hooks, "_sink", lambda sid, name, payload: sent.append((sid, name, payload)))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    meter_hooks.pre_api_request(session_id="s", approx_input_tokens=30_000, model="m", system_prompt="a" * 4000,
                                request_messages=[{"role": "user", "content": [{"type": "text", "text": "hi"}, {"type": "image_url", "image_url": {}}]}])
    meter_hooks.post_api_request(session_id="s", usage=usage(31_000, 1_000, 30_000, 20), model="gemini-4-neon-high", context_length=1_048_576)
    meter_hooks.post_compaction(session_id="s", kind="summarize", reason="threshold", before_tokens=200_000, after_tokens=60_000)
    meter_hooks.post_compaction(session_id="s", kind="prune_tool_results")
    assert [n for _, n, _ in sent] == ["context.usage", "context.usage"]
    assert sent[0][2]["used_tokens"] == 31_000 and sent[0][2]["source"] == "exact" and sent[0][2]["images"] == 1
    assert sent[1][2]["used_tokens"] == 60_000 and sent[1][2]["compactions"]["count"] == 1


def test_register():
    seen = []

    class Ctx:
        def register_hook(self, name, fn):
            seen.append(name)
    meter_hooks.register(Ctx())
    assert seen == ["pre_api_request", "post_api_request", "post_compaction"]


def test_cost_dates_unknown_models_and_long_prompts():
    assert cm.cost_usd("gemini-4-neon-high", prompt=1_000_000, output=0) == 3.0
    flash = dict(prompt=1_000_000, output=1_000_000, cache_read=500_000)
    assert abs(cm.cost_usd("gemini-3.8-flash", **flash, at=1_798_000_000) - (0.5 * 0.75 + 0.5 * 0.075 + 3.75)) < 1e-9   # 2026-12
    assert abs(cm.cost_usd("gemini-3.8-flash", **flash, at=1_800_000_000) - 2 * (0.5 * 0.75 + 0.5 * 0.075 + 3.75)) < 1e-9   # 2027-01-15: doubled
    assert cm.cost_usd("some-other-model", prompt=10, output=10) is None
    assert cm.cost_usd("gemini-3.1-pro-preview", prompt=300_000, output=0) == 300_000 * 4.0 / 1e6
    # an unpriced call makes the chat total unknown, never zero
    import tempfile, pathlib
    h = pathlib.Path(tempfile.mkdtemp())
    cm.on_call(h, "u", usage=usage(10, 10, 0, 1), model="mystery")
    m = cm.meter(h, "u")
    assert m["totals"]["cost_usd"] is None and m["last_call"]["cost_usd"] is None


def test_price_table_matches_control_model_costs_ts():
    """services/control/src/services/model-costs.ts is the source of truth: the python mirror must not drift."""
    import re
    from pathlib import Path
    src = (Path(__file__).resolve().parents[3] / "services/control/src/services/model-costs.ts").read_text()
    body = src[src.index("MODEL_PRICES_USD_PER_MTOK"):src.index("export interface TokenUsage")]
    rate = r"\{\s*input:\s*([\d.]+),\s*output:\s*([\d.]+),\s*cacheWrite:\s*([\d.]+)\s*(?:/\*.*?\*/)?\s*,\s*cacheRead:\s*([\d.]+)\s*\}"
    found = {}
    for m in re.finditer(r'"(gemini-[\w.-]+)":\s*\{\s*base:\s*' + rate + r"(.*?)(?=\n  \"gemini-|\n  //|\n\};)", body, re.S):
        name, base, rest = m.group(1), tuple(float(x) for x in m.groups()[1:5]), m.group(6)
        ch = [(d, tuple(float(x) for x in r)) for d, *r in re.findall(r'from:\s*"(\d{4}-\d\d-\d\d)T[^"]*",\s*rate:\s*' + rate, rest)]
        lg = re.search(r"longPrompt:\s*\{\s*over:\s*([\d_]+),\s*rate:\s*" + rate, rest)
        found[name] = {"base": base, **({"changes": ch} if ch else {}),
                       **({"long": (int(lg.group(1).replace("_", "")), tuple(float(x) for x in lg.groups()[1:5]))} if lg else {})}
    assert set(found) == set(cm.PRICES), (set(found) ^ set(cm.PRICES))
    for k, v in found.items():
        assert cm.PRICES[k] == {**v, **({"changes": [(d, r) for d, r in v["changes"]]} if "changes" in v else {})}, k


def test_no_meter_file_rebuilds_from_state_db(tmp_path):
    _db(tmp_path)
    assert not (tmp_path / "cache" / "meter").exists()
    m = cm.meter(tmp_path, "s")
    assert m["source"] == "estimate" and m["used_tokens"] > cm.FIXED_TOKENS     # re-counted from the active rows, not None / 0
    assert m["model"] == "gemini-4-neon-high" and m["last_call"] is None
    assert m["totals"]["calls"] == 2 and m["totals"]["fresh"] == 26_110 and m["totals"]["cost_usd"] is not None


def test_a_chat_unknown_everywhere_is_none_not_zero(tmp_path):
    m = cm.meter(tmp_path, "nope")
    assert m["used_tokens"] is None and m["source"] == "none" and m["totals"] is None and m["percent"] is None


def test_a_file_from_the_old_estimate_only_meter_is_ignored(tmp_path):
    f = tmp_path / "cache" / "meter" / "s.json"
    f.parent.mkdir(parents=True)
    f.write_text(json.dumps({"used_tokens": 53_509, "compactions": 17, "source": "estimate", "updated_at": 1.0}))   # bare-number compactions crashed the new reader
    _db(tmp_path)
    m = cm.meter(tmp_path, "s")
    assert m["compactions"]["count"] == 0 and m["used_tokens"] != 53_509 and m["source"] == "estimate"
    cm.on_call(tmp_path, "s", usage=usage(1_000, 1_000, 0, 5))                     # the next call replaces the legacy file
    assert cm.meter(tmp_path, "s")["used_tokens"] == 1_000


def test_helpers_are_summed_separately_including_nested(tmp_path):
    db = _db(tmp_path)
    assert cm.meter(tmp_path, "s")["helpers"] is None          # no parent column (older state.db): no helper row
    db.execute("ALTER TABLE sessions ADD COLUMN parent_session_id TEXT")
    db.execute("INSERT INTO sessions VALUES ('h1','gemini-4-neon-high',1000,100,4000,0,0,3,0,0.0,NULL,'s')")
    db.execute("INSERT INTO sessions VALUES ('h2','gemini-3.8-flash',2000,200,0,0,0,2,0,0.0,NULL,'s')")
    db.execute("INSERT INTO sessions VALUES ('h1a','gemini-3.8-flash',500,50,0,0,0,1,0,0.0,NULL,'h1')")   # a helper's helper
    db.execute("INSERT INTO sessions VALUES ('other','gemini-3.8-flash',9999,9,0,0,0,1,0,0.0,NULL,NULL)")
    db.commit()
    m = cm.meter(tmp_path, "s")
    h = m["helpers"]
    assert h["sessions"] == 3 and h["input"] == 1000 + 4000 + 2000 + 500 and h["cache_read"] == 4000 and h["output"] == 350
    assert h["fresh"] == 3500 and h["total"] == 7500 + 350
    want = sum(cm.cost_usd(mod, prompt=p, output=o, cache_read=c) for mod, p, o, c in
               (("gemini-4-neon-high", 5000, 100, 4000), ("gemini-3.8-flash", 2000, 200, 0), ("gemini-3.8-flash", 500, 50, 0)))
    assert abs(h["cost_usd"] - want) < 1e-6 and h["cost_approx"] is True
    assert m["totals"]["input"] == 26_110 + 20_642            # the chat's own totals are unchanged


def test_count_handles_anthropic_tool_use_tool_result_and_thinking():
    msgs = [
        {"role": "user", "content": [{"type": "text", "text": "a" * 400}]},
        {"role": "assistant", "content": [
            {"type": "thinking", "thinking": "t" * 600},
            {"type": "tool_use", "id": "u1", "name": "terminal", "input": {"command": "x" * 200}},
        ]},
        {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "u1", "content": [
                {"type": "text", "text": "r" * 4000},
                {"type": "image", "source": {}},
            ]},
        ]},
    ]
    sys_c, msg_c, imgs = meter_hooks._count(msgs)
    assert sys_c == 0 and imgs == 1 and msg_c > 5000
def test_breakdown_uses_measured_tools_chars_not_approx_residual(tmp_path, monkeypatch):
    sent = []
    monkeypatch.setattr(meter_hooks, "_sink", lambda sid, name, payload: sent.append((sid, name, payload)))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    # Upstream approx_input_tokens wildly overestimates (160k) while actual system+tools is ~18k and conversation is ~70k.
    tools = [{"name": f"tool_{i}", "description": "x" * 200} for i in range(120)]
    meter_hooks.pre_api_request(
        session_id="s-tools",
        approx_input_tokens=160_000,
        model="gemini-4-neon-high",
        system_prompt="s" * 20_000,
        request={"body": {"tools": tools}},
        request_messages=[{"role": "user", "content": "m" * 250_000}],
    )
    meter_hooks.post_api_request(
        session_id="s-tools",
        usage=usage(120_000, 5_000, 115_000, 400),
        model="gemini-4-neon-high",
        context_length=1_048_576,
    )
    bd = sent[-1][2]["breakdown"]
    assert sum(bd.values()) == 120_000
    assert bd["system_tools"] < 30_000 and bd["messages"] > 90_000
def test_session_compaction_override_and_config_default(tmp_path):
    (tmp_path / "config.yaml").write_text("compression:\n  threshold_tokens: 400000\n", encoding="utf-8")
    m = cm.meter(tmp_path, "s-ov", "gemini-4-neon-high")
    assert m["compact_at_tokens"] == 400_000
    assert m["compact_at_default"] == 400_000
    assert m["compact_at_override"] is None

    # Per-chat override replaces default for this chat only
    assert cm.set_session_compaction(tmp_path, "s-ov", 500_000) == 500_000
    m2 = cm.meter(tmp_path, "s-ov", "gemini-4-neon-high")
    assert m2["compact_at_tokens"] == 500_000
    assert m2["compact_at_default"] == 400_000
    assert m2["compact_at_override"] == 500_000
    # Other chat still sees default
    assert cm.meter(tmp_path, "s-other", "gemini-4-neon-high")["compact_at_tokens"] == 400_000
    # Smaller-window model clamps override to its window
    assert cm.meter(tmp_path, "s-ov", "claude-sonnet-4")["compact_at_tokens"] == 200_000

    # Clearing override reverts to default
    assert cm.set_session_compaction(tmp_path, "s-ov", None) is None
    m3 = cm.meter(tmp_path, "s-ov", "gemini-4-neon-high")
    assert m3["compact_at_tokens"] == 400_000 and m3["compact_at_override"] is None

    # Out-of-range rejected
    import pytest
    with pytest.raises(ValueError):
        cm.set_session_compaction(tmp_path, "s-ov", 50_000)


def test_recent_calls_ring_buffer_and_telemetry_flags(tmp_path):
    sid = "sess_tel"
    cm.on_request(tmp_path, sid, approx=1000, model="gemini-4-neon-high", prompt_id="aaaaaaaa", steer=False, now=100.0)
    assert cm.on_call(tmp_path, sid, usage={"input_tokens": 1000, "cache_read_tokens": 0, "cache_write_tokens": 0, "output_tokens": 50},
                      model="gemini-4-neon-high", now=101.0)
    cm.on_compaction(tmp_path, sid, before=250_000, after=50_000, now=120.0)
    cm.on_request(tmp_path, sid, approx=52_000, model="gemini-4-neon-high", prompt_id="bbbbbbbb", steer=True, now=125.0)
    assert cm.on_call(tmp_path, sid, usage={"input_tokens": 32_000, "cache_read_tokens": 20_000, "cache_write_tokens": 0, "output_tokens": 100},
                      model="gemini-4-neon-high", now=126.5)
    raw = cm._load(tmp_path, sid)
    calls = raw["recent_calls"]
    assert len(calls) == 2
    assert calls[0]["gap_s"] is None and calls[0]["prompt_changed"] is False and calls[0]["post_compact"] is False and calls[0]["steer"] is False
    assert calls[1]["gap_s"] == 25.5 and calls[1]["in"] == 52_000 and calls[1]["cr"] == 20_000 and calls[1]["unc"] == 32_000
    assert calls[1]["prompt_changed"] is True and calls[1]["post_compact"] is True and calls[1]["steer"] is True
    # Ring buffer stays capped at MAX_CALL_LOG
    for i in range(cm.MAX_CALL_LOG + 10):
        cm.on_call(tmp_path, sid, usage={"input_tokens": 100 + i, "cache_read_tokens": 50, "output_tokens": 5},
                   model="gemini-4-neon-high", now=200.0 + i)
    assert len(cm._load(tmp_path, sid)["recent_calls"]) == cm.MAX_CALL_LOG
