"""graph/plot accept the specs models really send (owner chats 2026-11-23: the bridge rejected kind 'function' and a missing kind, two wasted calls per plot)."""
import json

import pytest

from hermes_cloud.hermes_plugin import edu


def _items(spec):
    return [i["kind"] for i in edu._norm_graph_spec(spec)["items"]]


def test_type_and_near_miss_kinds_become_fn():
    assert _items({"items": [{"type": "function", "expr": "sin(x)"}, {"kind": "function", "expr": "cos(x)"}, {"expr": "x^2"}]}) == ["fn"] * 3


def test_json_string_and_wrapped_spec():
    s = json.dumps({"items": [{"expr": "x"}]})
    assert _items(s) == ["fn"]
    assert _items({"spec": {"items": [{"expr": "x"}]}}) == ["fn"]


def test_inferred_kinds():
    assert _items({"items": [{"r": "1+cos(theta)"}, {"x": "cos(t)", "y": "sin(t)", "t": [0, 6.3]}, {"from": [0, 0], "to": [1, 1]}, {"x": 2}]}) == ["polar", "param", "segment", "vline"]


def test_schema_does_not_reject_missing_kind():
    item = edu.GRAPH_SPEC_SCHEMA["properties"]["items"]["items"]
    assert "required" not in item and "enum" not in item["properties"]["kind"]


def test_handle_graph_end_to_end_without_kind():
    out = json.loads(edu.handle_graph({"spec": json.dumps({"items": [{"type": "function", "expr": "sin(x)", "color": "blue"}]})}))
    assert out["ok"] and '"kind":"fn"' in out["markdown"]


def test_bad_spec_is_a_clear_error():
    with pytest.raises(edu.Invalid):
        edu._norm_graph_spec("not json")


def test_make_quiz_aliases_and_missing_kind():
    q, _, _ = edu.validate_question({"question": "Where?", "options": ["A", "B", "C"], "answer": 1}, 0)
    assert q["kind"] == "mcq" and q["answer"] == "b" and [c["md"] for c in q["choices"]] == ["A", "B", "C"]
    q, _, _ = edu.validate_question({"prompt_md": "x", "choices": [{"id": "a", "text_md": "one"}, {"text_md": "two"}], "answer": "b"}, 1)
    assert q["choices"][1] == {"id": "b", "md": "two"}
    q, _, _ = edu.validate_question({"prompt_md": "Sky is blue", "answer": True}, 2)
    assert q["kind"] == "truefalse"


def test_quiz_schema_has_no_hard_requirements_and_solve_math_takes_numbers():
    assert "required" not in edu.QUESTION_SCHEMA and "required" not in edu.CHOICE_SCHEMA
    assert edu.SOLVE_SCHEMA["parameters"]["properties"]["to"]["type"] == ["string", "number"]
