"""repo_map, file_digest, head+tail cap, pins, project memory, paste attachments, meter, model catalog."""
import json
import random

import pytest

from hermes_cloud import context_meter
from hermes_cloud.hermes_plugin import code_context as cc


@pytest.fixture
def proj(tmp_path, monkeypatch):
    monkeypatch.setenv("VIXI_CHANGES_ROOT", str(tmp_path / "p"))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    root = tmp_path / "p"
    (root / "src").mkdir(parents=True)
    (root / "src" / "pricing.py").write_text("def apply_discount(p, pct):\n    return p - p * pct // 10\n\nclass Cart:\n    def total(self):\n        return apply_discount(1, 2)\n")
    (root / "src" / "checkout.py").write_text("from pricing import apply_discount\n\ndef pay():\n    return apply_discount(5, 1)\n")
    (root / "tests").mkdir()
    (root / "tests" / "test_x.py").write_text("def test_a():\n    pass\n")
    return root


def test_repo_map_ranks_used_names_and_focus(proj):
    out = cc.repo_map({"focus": "checkout"})
    assert out.index("src/checkout.py") < out.index("tests/test_x.py")
    assert "apply_discount:1" in out and "Cart.total" in out
    assert cc.repo_map({"tokens": 300}).splitlines()[0].startswith("p: 3 files")


def test_file_digest_log_finds_rare_error(tmp_path, proj):
    rnd = random.Random(1)
    lines = [f"2026-11-22T10:00:{i % 60:02d}Z INFO svc=api request ok id={rnd.randint(1, 9999)}" for i in range(20000)]
    lines[12000] = "2026-11-22T10:00:00Z ERROR svc=billing checkout failed"
    f = tmp_path / "app.log"
    f.write_text("\n".join(lines))
    out = cc.file_digest({"path": str(f)})
    assert len(out) <= cc.DIGEST_MAX
    assert "12001 (1x)" in out and "20,000 lines" in out
    hit = cc.file_digest({"path": str(f), "pattern": "checkout failed", "context": 1})
    assert "12001:" in hit and "1 matching lines" in hit
    assert cc.file_digest({"path": str(f), "lines": "12001-12002"}).startswith("12001:")
    assert "chunk 2/" in cc.file_digest({"path": str(f), "chunk": 2})
    assert "error" in json.loads(cc.file_digest({"path": str(tmp_path / "nope")}))


def test_file_digest_csv(tmp_path, proj):
    f = tmp_path / "d.csv"
    f.write_text("id,name,amount\n" + "\n".join(f"{i},n{i},{i * 1.5}" for i in range(500)))
    out = cc.file_digest({"path": str(f)})
    assert "CSV: 500 data rows, 3 columns" in out and "amount (number" in out and "name (text" in out


def test_head_tail_cap_keeps_the_end(proj):
    big = "A" * 30000 + "THE-ERROR-AT-THE-END"
    out = cc.transform_tool_result("terminal", big, "s1")
    assert out and len(out) < 12000 and out.endswith("THE-ERROR-AT-THE-END") and "file_digest" in out
    j = cc.transform_tool_result("terminal", json.dumps({"output": big, "exit": 1}), "s1")
    assert json.loads(j)["exit"] == 1 and "cut from the middle" in json.loads(j)["output"]
    assert cc.transform_tool_result("read_file", big, "s1") is None
    assert cc.transform_tool_result("web_extract", big, "s1") is None   # a page the person asked about arrives whole
    assert cc.transform_tool_result("terminal", "small", "s1") is None


def test_pins_and_memory_block_survive_compaction(proj):
    (proj / "AGENTS.md").write_text("Run tests with make test.")
    assert cc.pin_fact({"text": "never touch db schema"}, session_id="c1")
    assert cc.pins("c1") == ["never touch db schema"]
    block = cc.memory_block("c1")
    assert block.startswith(cc.MARKER) and "never touch db schema" in block and "make test" in block
    hist = [{"role": "user", "content": "hi", "api_content": "hi\n\n" + block}]
    assert cc.pre_llm_call(session_id="c1", conversation_history=hist) is None          # already in context
    assert cc.pre_llm_call(session_id="c1", conversation_history=[{"role": "user", "content": "summary"}])["context"] == block
    cc.pin_fact({"text": "never touch db schema", "remove": True}, session_id="c1")
    assert cc.pins("c1") == []


def test_paste_becomes_attachment(proj):
    small, p = cc.paste_to_attachment("x" * 100)
    assert p is None and small == "x" * 100
    big = "\n".join(f"line {i}" for i in range(20000))
    stub, path = cc.paste_to_attachment(big, "trace")
    assert path and len(stub) < 1500 and "line 19999" in stub and "file_digest" in stub
    assert open(path).read() == big


def test_meter_and_catalog(tmp_path):
    h = tmp_path
    context_meter.on_call(h, "c1", usage={"prompt_tokens": 5000, "input_tokens": 1000, "cache_read_tokens": 4000, "output_tokens": 50})
    assert context_meter.meter(h, "c1")["cache_warm"] is True
    assert context_meter.meter(h, "none")["source"] == "none"
    cat = context_meter.catalog({"smart": "m1", "fast": "m2"}, home_dir=tmp_path, env={"OPENAI_API_KEY": "secret"})
    ids = [o["id"] for o in cat["options"]]
    assert "vixi:smart" in ids and "byok-openai:*" in ids and "secret" not in json.dumps(cat)
    assert all(o["model"] is None for o in cat["options"] if o["agent"] == "vixi")


def test_file_digest_generated_points_at_generator(tmp_path, proj):
    (tmp_path / "p" / "gen").mkdir()
    (tmp_path / "p" / "gen" / "make.py").write_text("open('rates_generated.py', 'w')\n")
    f = tmp_path / "p" / "rates_generated.py"
    f.write_text("RATES = {\n" + "".join(f"    {i}: {{'rate': {i}}},\n" for i in range(300)) + "}\n")
    out = cc.file_digest({"path": str(f)})
    assert "GENERATED" in out and "gen/make.py" in out and len(out) < 700


# ---- perf lane: compact map, aged-out maps, generated-file next step, per-model meter limits
def test_repo_map_default_is_compact_and_old_maps_age_out(proj):
    for i in range(300):
        (proj / "src" / f"m{i}.py").write_text("\n".join(f"def fn_{i}_{j}(x):\n    return x" for j in range(12)))
    out = cc.repo_map({})
    assert len(out) <= cc.DEFAULT_MAP_TOKENS * 4 + 200 and "src/" in out
    assert "only when you do not know where to look" in cc.REPO_MAP_SCHEMA["description"].lower()
    msgs = [{"role": "assistant", "tool_calls": [{"id": "a", "function": {"name": "repo_map"}}]},
            {"role": "tool", "tool_call_id": "a", "content": out}]
    assert cc.age_out_maps(msgs) == 0                       # not yet read by a later turn
    msgs.append({"role": "assistant", "content": "ok"})
    assert cc.age_out_maps(msgs) == 1 and msgs[1]["content"] == cc.MAP_STUB and cc.age_out_maps(msgs) == 0


def test_generated_file_names_the_exact_next_step(tmp_path, proj):
    (proj / "gen").mkdir()
    (proj / "gen" / "make_rates.py").write_text('"""Generates rates_generated.py."""\nopen("rates_generated.py", "w").write("")\n')
    (proj / "rates_generated.py").write_text("# generated, do not edit\n" + "\n".join(f"R{i} = {i}  # {'x' * 50}" for i in range(300)))
    for params in ({"path": "rates_generated.py"}, {"path": "rates_generated.py", "lines": "1-5"}, {"path": "rates_generated.py", "pattern": "R7"}):
        out = cc.file_digest(params)
        assert "cd gen && python make_rates.py" in out and "mv gen/rates_generated.py rates_generated.py" in out, params
        assert "Do not stop" in out or "do not stop" in out


def test_meter_limits_per_model(tmp_path):
    assert context_meter.limits("gemini-4-carbon") == (1_048_576, 250_000)
    assert context_meter.limits("gemini-3.8-flash") == (1_048_576, 250_000)
    assert context_meter.limits("other") == (200_000, 150_000)


def test_broad_search_result_is_cut_with_a_narrow_hint(proj):
    big = "\n".join(f"src/m{i}.py:{i}:def fn_{i}(x):" for i in range(400))
    out = cc.transform_tool_result("search_files", big, "s")
    assert out and len(out) < 4000 and "narrower pattern" in out and out.startswith("src/m0.py")
    assert cc.transform_tool_result("search_files", "src/a.py:1:def a()", "s") is None


def test_catalog_marks_the_account_default_tier(tmp_path):
    cat = context_meter.catalog({"smart": "m1", "fast": "m2"}, home_dir=tmp_path, env={})
    d = {o["id"]: o["default"] for o in cat["options"]}
    assert d["vixi:fast"] and not d["vixi:smart"]
    cat = context_meter.catalog({"smart": "m1", "fast": "m2"}, home_dir=tmp_path, env={}, default_tier="smart")
    assert {o["id"]: o["default"] for o in cat["options"]}["vixi:smart"]
