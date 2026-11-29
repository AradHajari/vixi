"""History reads carry tool-output previews; the whole output is one read away (tool_preview.py)."""
from __future__ import annotations

import json
import sqlite3

from hermes_cloud import tool_preview as tp


def _rows(*rows):
    return json.dumps({"object": "list", "data": list(rows)}).encode()


def test_plain_text_is_cut_on_a_line_boundary_with_size_and_flag():
    text = "".join(f"line {i:05d} " + "x" * 40 + "\n" for i in range(2000))
    out = json.loads(tp.messages_filter("GET", "/api/sessions/s1/messages?include_compacted=true")(
        _rows({"id": 7, "role": "tool", "tool_call_id": "c1", "content": text})))
    row = out["data"][0]
    assert row["vixi_output"] == {"bytes": len(text.encode()), "truncated": True}
    assert len(row["content"].encode()) <= tp.PREVIEW_BYTES
    assert row["content"].endswith("\n") and text.startswith(row["content"])


def test_json_result_stays_valid_json_with_every_key():
    full = json.dumps({"exit_code": 2, "error": "boom", "screenshot_file": "f_abc", "output": "a\n" * 20000})
    content, size = tp.preview_content(full)
    small = json.loads(content)
    assert size == len(full.encode())
    assert small["exit_code"] == 2 and small["error"] == "boom" and small["screenshot_file"] == "f_abc"
    assert len(content.encode()) <= tp.PREVIEW_BYTES * 2 and small["output"].startswith("a\n")


def test_small_rows_other_roles_and_images_pass_untouched():
    big = "y" * 50_000
    img = [{"type": "image_url", "image_url": {"url": "data:image/png;base64," + "A" * 90_000}}, {"type": "text", "text": "ok"}]
    rows = [{"id": 1, "role": "assistant", "content": big}, {"id": 2, "role": "tool", "content": "short"},
            {"id": 3, "role": "tool", "content": img}]
    raw = _rows(*rows)
    assert tp.messages_filter("GET", "/api/sessions/s1/messages")(raw) == raw or \
        json.loads(tp.messages_filter("GET", "/api/sessions/s1/messages")(raw))["data"] == rows


def test_multimodal_text_parts_are_cut_and_images_kept():
    parts = [{"type": "text", "text": "z\n" * 10_000}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA"}}]
    content, _ = tp.preview_content(parts)
    assert content[1] == parts[1] and len(content[0]["text"]) <= tp.PREVIEW_BYTES


def test_filter_scope():
    assert tp.messages_filter("POST", "/api/sessions/s1/messages") is None
    assert tp.messages_filter("GET", "/api/sessions/s1") is None
    assert tp.messages_filter("GET", "/api/sessions/s1/messages?full_output=1") is None


def test_chain_applies_in_order():
    f = tp.chain(lambda m, p: (lambda b: b + b"1"), lambda m, p: None, lambda m, p: (lambda b: b + b"2"))
    assert f("GET", "/x")(b"") == b"12"
    assert tp.chain(lambda m, p: None)("GET", "/x") is None


def test_full_output_reads_one_tool_row_of_that_session(tmp_path):
    db = tmp_path / "state.db"
    conn = sqlite3.connect(db)
    conn.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT)")
    conn.execute("INSERT INTO messages VALUES (1, 's1', 'tool', ?, 'c1')", ("out\n" * 5000,))
    conn.execute("INSERT INTO messages VALUES (2, 's1', 'user', 'hi', NULL)")
    conn.execute("INSERT INTO messages VALUES (3, 's1', 'tool', ?, 'c3')", (tp.CONTENT_JSON_PREFIX + json.dumps([{"type": "text", "text": "t"}]),))
    conn.commit()
    conn.close()
    got = tp.full_output(db, "s1", "1")
    assert got["content"] == "out\n" * 5000 and got["tool_call_id"] == "c1" and got["bytes"] == 20000
    assert tp.full_output(db, "s2", "1") is None      # another chat's row
    assert tp.full_output(db, "s1", "2") is None      # not a tool row
    assert tp.full_output(db, "s1", "x") is None
    assert tp.full_output(db, "s1", "3")["content"] == [{"type": "text", "text": "t"}]
    assert tp.full_output(tmp_path / "none.db", "s1", "1") is None
