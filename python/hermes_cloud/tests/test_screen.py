"""computer_use results: window pictures reach the model as images (hermes_plugin/screen.py)."""
import base64
import json

from hermes_cloud.hermes_plugin import screen

PNG = base64.b64encode(b"\x89PNG" + b"p" * 400).decode()
JPG = base64.b64encode(b"\xff\xd8" + b"j" * 400).decode()


def _res(**node):
    return {"ok": True, "tool": "computer.click", "node": "Alex's Mac", "result": {"result": {"effect": "ok"}, **node}}


def test_pictures_become_a_multimodal_result(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    out = screen.computer_result(_res(images=[{"mime": "image/png", "data": PNG}, {"mime": "image/jpeg", "data": JPG}],
                                      after={"elements": [{"element_token": "t1", "label": "5"}], "total_elements": 1}))
    assert out["_multimodal"] is True
    kinds = [p["type"] for p in out["content"]]
    assert kinds == ["text", "text", "image_url", "image_url"]
    assert out["content"][2]["image_url"]["url"].startswith("data:image/png;base64,")
    text = out["content"][0]["text"]
    assert "t1" in text and PNG not in text and "images" not in text      # elements as text, pixels as images
    assert "attached image is the window" in out["content"][1]["text"]
    assert "saved to" in out["text_summary"] and list((tmp_path / "cache" / "screenshots").glob("computer-*"))


def test_the_text_and_summary_are_single_line_json_with_the_stored_screenshot(tmp_path, monkeypatch):
    """The chat parses these (a reload only has text_summary): each is one JSON line, and the instance's stored copy of
    the picture (result.screenshot_file) passes through to both."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    fid = "hermes-file:f_" + "a" * 20
    out = screen.computer_result(_res(images=[{"mime": "image/png", "data": PNG}], screenshot_file=fid,
                                      after={"text": "line one\nline two"}))
    for text in (out["content"][0]["text"], out["text_summary"]):
        assert "\n" not in text
        body = json.loads(text)
        assert body["ok"] is True and body["result"]["screenshot_file"] == fid and "images" not in body["result"]
    assert "saved to" in json.loads(out["text_summary"])["note"]
    assert "note" not in json.loads(out["content"][0]["text"])


def test_no_pictures_is_plain_json_and_bad_pictures_are_dropped(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    out = screen.computer_result(_res())
    assert isinstance(out, str) and json.loads(out)["ok"] is True
    bad = screen.computer_result(_res(images=[{"mime": "image/gif", "data": PNG}, {"mime": "image/png", "data": "not base64!"},
                                              {"mime": "image/png", "data": "A" * (screen.MAX_IMAGE_B64 + 1)}]))
    assert isinstance(bad, str)
    failed = screen.computer_result({"ok": False, "error": {"code": "no_computer_use", "message": "x"}})
    assert json.loads(failed)["error"]["code"] == "no_computer_use"


def test_handler_wraps_computer_use_only(monkeypatch):
    from hermes_cloud import hermes_plugin
    from hermes_cloud.hermes_plugin import client
    monkeypatch.setattr(client, "node_action", lambda action, body: _res(images=[{"mime": "image/png", "data": PNG}]))
    out = hermes_plugin._node_handler("computer_use")({"action": "get_window_state", "args": {"pid": 1}})
    assert isinstance(out, dict) and out["_multimodal"] is True
    plain = hermes_plugin._node_handler("node_run")({"command": "ls"})
    assert isinstance(plain, str)


def test_handler_sends_the_chat_with_a_computer_step(monkeypatch):
    from hermes_cloud import hermes_plugin
    from hermes_cloud.hermes_plugin import client
    seen = []
    monkeypatch.setattr(client, "node_action", lambda action, body: seen.append(body) or _res())
    hermes_plugin._node_handler("computer_use")({"action": "click", "args": {"pid": 1}}, session_id="s_chat")
    assert seen[0]["session_id"] == "s_chat"
