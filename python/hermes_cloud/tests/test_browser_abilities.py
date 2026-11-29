"""Browser-agent abilities of docs/BROWSER-PARITY.md on the cloud side: route validation of the new arguments, the new tools'
schemas and size budget, user_browser_batch (every step gated like a lone call), upload_image (a screenshot as a file),
the browsers list in tabs, and the GIF export of user_browser_record."""
from __future__ import annotations

import base64
import io
import json
import time
from pathlib import Path

import pytest

from hermes_cloud import browser as route
from hermes_cloud.hermes_plugin import approvals, browser as pb, browser_batch, client, ub_risk


# ---------------------------------------------------------------------------------------------- route validation
@pytest.mark.parametrize("tool,args,expect", [
    ("click", {"ref": "e1", "clicks": 3, "modifiers": ["Shift", "cmd"]}, {"ref": "e1", "clicks": 3, "modifiers": ["shift", "cmd"]}),
    ("click", {"x": 5, "y": 6, "modifiers": "cmd+shift"}, {"x": 5, "y": 6, "modifiers": ["cmd", "shift"]}),
    ("click", {"ref": "e1", "clicks": 99}, {"ref": "e1", "clicks": 3}),
    ("press", {"key": "Meta+a Backspace", "repeat": 3}, {"key": "Meta+a Backspace", "repeat": 3}),
    ("press", {"key": "ArrowDown", "repeat": 500}, {"key": "ArrowDown", "repeat": 100}),
    ("press", {"key": " "}, {"key": " "}),
    ("scroll", {"x": 10, "y": 20, "direction": "down", "amount": 5}, {"direction": "down", "amount": 5, "x": 10, "y": 20}),
    ("scroll", {"ref": "e2", "x": 10, "y": 20}, {"ref": "e2"}),
    ("screenshot", {"scale": 0.5}, {"scale": 0.5}),
    ("screenshot", {"scale": 99}, {"scale": 4}),
    ("screenshot", {"region": [10, 20, 110, 70]}, {"clip": {"x": 10.0, "y": 20.0, "width": 100.0, "height": 50.0}}),
    ("snapshot", {"filter": "interactive", "depth": 3}, {"filter": "interactive", "depth": 3, "max_chars": None} if False else {"filter": "interactive", "depth": 3}),
    ("text", {"main": True}, {"main": True}),
    ("find", {"query": "search box"}, {"query": "search box"}),
    ("find", {"text": "x", "query": "y", "limit": 3}, {"text": "x", "query": "y", "limit": 3}),
    ("console", {"pattern": "fail(ed)?"}, {"pattern": "fail(ed)?"}),
    ("network", {"url_pattern": r"/api/\d+"}, {"url_pattern": r"/api/\d+"}),
    ("upload", {"x": 5, "y": 6, "files": [{"name": "a.txt", "text": "hi"}]},
     {"x": 5.0, "y": 6.0, "files": [{"name": "a.txt", "mime": "text/plain", "data_b64": "aGk="}]}),
    ("window", {"action": "resize", "tab": 4, "width": 900, "height": 700}, {"action": "resize", "tab": "4", "width": 900, "height": 700}),
    ("form_input", {"ref": "e3", "value": "x"}, {"ref": "e3", "value": "x"}),
    ("form_input", {"selector": "#c", "value": True}, {"selector": "#c", "value": True}),
    ("form_input", {"ref": "e3", "value": ["a", 2]}, {"ref": "e3", "value": ["a", "2"]}),
    ("form_input", {"ref": "e3", "value": 42}, {"ref": "e3", "value": 42}),
    ("record", {"action": "start", "max_frames": 99, "width": 100}, {"action": "start", "max_frames": 60, "width": 320}),
    ("record", {}, {"action": "status"}),
    ("record", {"action": "frame", "index": 2}, {"action": "frame", "index": 2}),
    # tab groups: one interface on the extension, Vixi's Chrome window and Safari
    ("open", {"url": "https://a.com", "group": "Research"}, {"url": "https://a.com", "group": "Research"}),
    ("tab_action", {"tab": 3, "action": "group", "name": "Shop", "tabs": ["4", 5]}, {"tab": "3", "action": "group", "title": "Shop", "tabs": ["4", "5"]}),
    ("tab_action", {"tab": "vc2", "action": "ungroup", "tabs": ["vc3"]}, {"tab": "vc2", "action": "ungroup", "tabs": ["vc3"]}),
])
def test_validate_maps_new_args(tool, args, expect):
    assert route.validate(tool, args) == expect


@pytest.mark.parametrize("tool,args", [
    ("click", {"ref": "e1", "modifiers": ["hyper"]}), ("click", {"ref": "e1", "modifiers": [1]}), ("click", {"ref": "e1", "clicks": "x"}),
    ("press", {"key": "Enter Hyper+q"}), ("press", {"key": "a " * 30}), ("scroll", {"x": 1}),
    ("screenshot", {"region": [1, 2, 3]}), ("screenshot", {"region": [10, 10, 5, 50]}), ("screenshot", {"scale": "big"}),
    ("snapshot", {"filter": "everything"}), ("find", {"query": ""}), ("console", {"pattern": "("}), ("network", {"url_pattern": "[a-"}),
    ("window", {"action": "resize", "width": 800}),
    ("form_input", {"ref": "e1"}), ("form_input", {"value": "x"}), ("form_input", {"ref": "e1", "value": {"a": 1}}),
    ("form_input", {"ref": "e1", "value": [{"a": 1}]}), ("form_input", {"ref": "e1", "value": "x" * 20_001}),
    ("record", {"action": "export"}),   # export is assembled by the plugin from `frame` calls, never sent to the browser
    ("record", {"action": "explode"}),
])
def test_validate_rejects_new_args(tool, args):
    with pytest.raises(route.Invalid):
        route.validate(tool, args)


def test_new_tools_are_registered_and_timed():
    assert {"form_input", "record"} <= set(route.TOOLS) and {"form_input", "record"} <= route.NEEDS_TAB
    assert route.timeout_for("record") == 45


# ---------------------------------------------------------------------------------------------- schemas, simplicity, safety
def test_new_tool_classes_and_schemas():
    assert "user_browser_form_input" in pb.ACTING and "user_browser_form_input" in pb.NEEDS_APPROVAL
    assert {"user_browser_record", "user_browser_batch"} <= pb.READ_ONLY
    assert "user_browser_form_input" in approvals.RISKY_TOOLS and "user_browser_batch" not in approvals.RISKY_TOOLS
    assert ub_risk.manual_needs("user_browser_form_input", {"ref": "e1", "value": "x"}) is True
    assert "Set" in approvals.describe("user_browser_form_input", {"ref": "e1", "value": "x"})
    for name in ("user_browser_form_input", "user_browser_batch", "user_browser_record"):
        s = pb.SCHEMAS[name]
        assert s["name"] == name and s["parameters"]["type"] == "object" and s["description"]
    assert pb.SCHEMAS["user_browser_batch"]["parameters"]["required"] == ["steps"]
    # find takes a description OR words now
    assert "required" not in pb.SCHEMAS["user_browser_find"]["parameters"]


def test_schema_size_budget():
    """The user_browser_* schemas are in every request that has the browser toolset (tool_search loads them on demand, but the
    loaded ones count). Before the parity lane: 30 tools, 43.3 KB. With every ability: 33 tools, about 50.0 KB (+15%: three new tools
    ~4 KB, ~2.6 KB of optional parameters on the existing ones). A new ability should extend an existing tool with a short optional
    parameter instead of adding a tool: raise this only with a reason."""
    total = sum(len(json.dumps(s, ensure_ascii=False)) for s in pb.SCHEMAS.values())
    assert total <= 51_000, total
    assert len(pb.SCHEMAS) == 33
    for name, s in pb.SCHEMAS.items():
        assert len(s["description"]) <= 1_600, (name, len(s["description"]))


# ---------------------------------------------------------------------------------------------- the plugin handler
@pytest.fixture
def sent(monkeypatch):
    calls: list[tuple[str, dict]] = []

    def fake(tool, body, timeout=None):
        calls.append((tool, dict(body)))
        return {"ok": True, "result": {"tab": body.get("tab", "1"), "echo": tool}}
    monkeypatch.setattr(client, "browser_action", fake)
    monkeypatch.setattr(pb.own_origin, "refusal", lambda *a, **k: None)
    monkeypatch.setattr(pb.own_origin, "result_refusal", lambda *a, **k: None)
    monkeypatch.setattr(pb.purchase_guard, "tool_layer_check", lambda *a, **k: None)
    monkeypatch.setattr(pb.purchase_guard, "note_result", lambda *a, **k: None)
    monkeypatch.setattr(pb.ub_risk, "note_result", lambda *a, **k: None)
    return calls


def test_upload_image_expands_a_screenshot_file_to_the_newest_cache_file(sent, tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    d = tmp_path / "cache" / "screenshots"
    d.mkdir(parents=True)
    old, new = d / "user-browser-1.jpg", d / "user-browser-2.jpg"
    old.write_bytes(b"old")
    new.write_bytes(b"new")
    import os
    os.utime(old, (1, 1))
    pb.handler("user_browser_upload")({"x": 4, "y": 5, "files": [{"screenshot": True, "name": "shot.jpg"}]}, session_id="s1")
    body = sent[-1][1]
    assert body["files"] == [{"name": "shot.jpg", "path": str(new)}] and body["x"] == 4
    # the route accepts it: the cache is an allowed upload root, and a drop target by coordinates is enough
    out = route.validate("upload", body)
    assert out["files"][0]["name"] == "shot.jpg" and out["x"] == 4.0
    # none taken yet: say what to do
    for p in d.iterdir():
        p.unlink()
    res = json.loads(pb.handler("user_browser_upload")({"selector": "#f", "files": [{"screenshot": True}]}))
    assert res["ok"] is False and "user_browser_screenshot" in res["error"]["message"]


def test_tabs_lists_the_connected_browsers_when_there_are_several(sent, monkeypatch):
    monkeypatch.setattr(client, "browsers_list", lambda *a, **k: [
        {"name": "Alex's Chrome", "os": "chrome", "online": True}, {"name": "Mac Safari", "platform": "macos", "online": False}])
    res = json.loads(pb.handler("user_browser_tabs")({}))
    assert res["result"]["browsers"] == [{"name": "Alex's Chrome", "os": "chrome", "online": True},
                                         {"name": "Mac Safari", "os": "macos", "online": False}]
    monkeypatch.setattr(client, "browsers_list", lambda *a, **k: [{"name": "Only", "os": "chrome", "online": True}])
    assert "browsers" not in json.loads(pb.handler("user_browser_tabs")({}))["result"]
    monkeypatch.setattr(client, "browsers_list", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("down")))
    assert json.loads(pb.handler("user_browser_tabs")({}))["ok"] is True      # the extra list never fails the tab list


# ---------------------------------------------------------------------------------------------- batch
@pytest.fixture
def gate(monkeypatch):
    """What the pre-tool hook answers for each tool name (None = allowed)."""
    verdicts: dict[str, object] = {}
    seen: list[tuple[str, dict]] = []

    def hook(tool_name="", session_id=None, args=None, task_id="", **_):
        seen.append((tool_name, dict(args or {})))
        return verdicts.get(tool_name)
    monkeypatch.setattr(approvals, "_pre_tool_call", hook)
    return verdicts, seen


def _batch(steps, **extra):
    return json.loads(pb.handler("user_browser_batch")({"steps": steps, **extra}, session_id="s1", task_id="t1"))


def test_batch_runs_steps_in_order_with_defaults_and_gates_each_one(sent, gate):
    verdicts, seen = gate
    res = _batch([{"tool": "click", "ref": "e1"}, {"tool": "user_browser_type", "ref": "e2", "text": "hi"}, {"tool": "snapshot"}], tab="7", browser="chrome")
    assert res["ok"] is True and res["done"] == 3 and res["of"] == 3
    assert [t for t, _ in sent] == ["click", "type", "snapshot"]
    assert all(b["tab"] == "7" and b["browser"] == "chrome" and b["session_id"] == "s1" for _, b in sent)
    assert [t for t, _ in seen] == ["user_browser_click", "user_browser_type", "user_browser_snapshot"]     # each step asked the hook
    assert [r["tool"] for r in res["steps"]] == ["click", "type", "snapshot"] and res["steps"][0]["result"]["echo"] == "click"


def test_a_step_that_needs_approval_ends_the_batch_before_it_runs(sent, gate):
    verdicts, _ = gate
    verdicts["user_browser_click"] = {"action": "approve", "message": "Click “Buy now”. This chat is set to Ask every time."}
    res = _batch([{"tool": "scroll", "direction": "down"}, {"tool": "click", "ref": "e9"}, {"tool": "snapshot"}])
    assert res["ok"] is False and res["done"] == 1 and [t for t, _ in sent] == ["scroll"]       # the click never reached the browser
    assert res["stopped"]["why"] == "needs_approval" and res["stopped"]["at"] == 1 and "Buy now" in res["stopped"]["message"]
    assert "user_browser_click" in res["stopped"]["message"]
    assert res["remaining"] == [{"tool": "click", "ref": "e9"}, {"tool": "snapshot"}]


def test_a_refused_step_is_never_run_and_the_purchase_guard_message_is_kept(sent, gate):
    verdicts, _ = gate
    verdicts["user_browser_click"] = {"action": "block", "message": "payment_approval_required: call request_payment first."}
    res = _batch([{"tool": "click", "ref": "e1"}])
    assert sent == [] and "request_payment" in res["stopped"]["message"]


def test_the_hook_failing_fails_closed_for_acting_steps_only(sent, monkeypatch):
    def boom(**_):
        raise RuntimeError("no state")
    monkeypatch.setattr(approvals, "_pre_tool_call", boom)
    res = _batch([{"tool": "snapshot"}, {"tool": "click", "ref": "e1"}])
    assert [t for t, _ in sent] == ["snapshot"] and res["stopped"]["at"] == 1 and "could not run" in res["stopped"]["message"]


def test_batch_stops_at_the_first_error_unless_told_not_to(monkeypatch, gate):
    def fake(tool, body, timeout=None):
        return {"ok": False, "error": {"code": "no_element", "message": "gone"}} if tool == "click" else {"ok": True, "result": {}}
    monkeypatch.setattr(client, "browser_action", fake)
    for name in ("refusal", "result_refusal"):
        monkeypatch.setattr(pb.own_origin, name, lambda *a, **k: None)
    monkeypatch.setattr(pb.purchase_guard, "tool_layer_check", lambda *a, **k: None)
    res = _batch([{"tool": "click", "ref": "e1"}, {"tool": "scroll"}])
    assert res["ok"] is False and res["done"] == 1 and res["stopped"]["why"] == "error"
    assert res["steps"][0]["ok"] is False and res["steps"][0]["error"]["code"] == "no_element"
    assert "take a new user_browser_snapshot" in res["steps"][0]["hint"]               # the single call's hint rides along
    res = _batch([{"tool": "click", "ref": "e1"}, {"tool": "scroll"}], stop_on_error=False)
    assert res["done"] == 2 and res["ok"] is False and "stopped" not in res


def test_batch_validation(sent, gate):
    for steps in ([], "x", [{"tool": "nope"}], [{"ref": "e1"}], ["click"], [{"tool": "batch", "steps": []}],
                  [{"tool": "record", "action": "export"}], [{"tool": "click"}] * 16):
        res = _batch(steps)
        assert res["ok"] is False and res["error"]["code"] == "invalid", steps
    assert sent == []


def test_batch_time_budget(sent, gate, monkeypatch):
    t = [0.0]

    def clock():
        t[0] += 100.0
        return t[0]
    res = json.loads(browser_batch.run({"steps": [{"tool": "scroll"}, {"tool": "scroll"}, {"tool": "scroll"}]}, {"session_id": "s"},
                                       schemas=pb.SCHEMAS, acting=pb.ACTING, call=pb.handler, clock=clock))
    assert res["stopped"]["why"] == "time_budget" and res["done"] < 3


def test_batch_results_are_small_and_a_last_snapshot_is_kept(monkeypatch, gate):
    def fake(tool, body, timeout=None):
        return {"ok": True, "result": {"snapshot": "x" * 9000, "text": "y" * 9000}}
    monkeypatch.setattr(client, "browser_action", fake)
    monkeypatch.setattr(pb.own_origin, "refusal", lambda *a, **k: None)
    monkeypatch.setattr(pb.own_origin, "result_refusal", lambda *a, **k: None)
    res = _batch([{"tool": "text"}, {"tool": "snapshot"}])
    first, last = res["steps"][0]["result"]["text"], res["steps"][1]["result"]["snapshot"]
    assert len(first) < 900 and "(+" in first          # an earlier read is cut
    assert len(last) == 9000                            # the last step keeps its read
    assert len(json.dumps(res)) < browser_batch.RESULT_CHARS + 100


def test_a_screenshot_as_the_last_step_is_shown_and_earlier_ones_are_not(monkeypatch, gate):
    jpeg = base64.b64decode("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwS"
                            "ExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=")

    def fake(tool, body, timeout=None):
        return {"ok": True, "result": {"mime": "image/jpeg", "data": base64.b64encode(jpeg).decode(), "width": 1, "height": 1}} if tool == "screenshot" else {"ok": True, "result": {}}
    monkeypatch.setattr(client, "browser_action", fake)
    monkeypatch.setattr(pb.own_origin, "refusal", lambda *a, **k: None)
    monkeypatch.setattr(pb.own_origin, "result_refusal", lambda *a, **k: None)
    monkeypatch.setattr(pb, "_save", lambda raw, ext: None)
    out = pb.handler("user_browser_batch")({"steps": [{"tool": "screenshot"}, {"tool": "scroll"}, {"tool": "screenshot"}]}, session_id="s1")
    assert isinstance(out, dict) and out["_multimodal"] is True
    assert out["content"][0]["type"] == "text" and '"done": 3' in out["content"][0]["text"] and out["content"][-1]["type"] == "image_url"
    assert "LAST step" in out["content"][0]["text"]       # the first screenshot said it was not shown
    only_mid = json.loads(pb.handler("user_browser_batch")({"steps": [{"tool": "screenshot"}, {"tool": "scroll"}]}, session_id="s1"))
    assert only_mid["steps"][0]["result"]["image"].startswith("screenshot taken")


# ---------------------------------------------------------------------------------------------- record export
def _png_frame(color, w=64, h=40):
    PIL = pytest.importorskip("PIL.Image")
    im = PIL.new("RGB", (w, h), color)
    buf = io.BytesIO()
    im.save(buf, format="JPEG")
    return base64.b64encode(buf.getvalue()).decode()


class FakeRecorder:
    def __init__(self, frames):
        self.frames, self.calls = frames, []

    def __call__(self, tool, body, timeout=None):
        self.calls.append((tool, dict(body)))
        a = body["action"]
        if a == "stop":
            return {"ok": True, "result": {"recording": False, "frames": len(self.frames)}}
        if a == "frame":
            return {"ok": True, "result": self.frames[body["index"]]}
        return {"ok": True, "result": {"cleared": True}}


def test_export_without_pillow_saves_numbered_jpegs(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(browser_batch, "_pil", lambda: None)
    raw = base64.b64encode(b"\xff\xd8fakejpeg").decode()
    rec = FakeRecorder([{"data": raw, "width": 10, "height": 10, "vw": 100, "vh": 100, "tool": "start"},
                        {"data": raw, "width": 10, "height": 10, "vw": 100, "vh": 100, "tool": "click", "click": {"x": 5, "y": 5}}])
    res = browser_batch.export({"tab": "3", "browser": "chrome", "session_id": "s"}, rec, clock=lambda: 1.0)
    assert res["ok"] is True and res["result"]["frames"] == 2 and "Pillow" in res["result"]["note"]
    files = res["result"]["files"]
    assert [Path(f).name for f in files] == ["frame-00.jpg", "frame-01.jpg"] and Path(files[0]).read_bytes().startswith(b"\xff\xd8")
    assert [c[1]["action"] for c in rec.calls] == ["stop", "frame", "frame", "clear"]
    assert all(c[1]["tab"] == "3" and c[1]["browser"] == "chrome" for c in rec.calls)


def test_export_makes_an_animated_gif_with_click_markers(tmp_path, monkeypatch):
    pytest.importorskip("PIL")
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    from PIL import Image
    frames = [{"data": _png_frame(c), "width": 64, "height": 40, "vw": 640, "vh": 400, "tool": t, **({"click": {"x": 320, "y": 200}} if t == "click" else {})}
              for c, t in (((250, 250, 250), "start"), ((240, 240, 255), "click"), ((255, 240, 240), "scroll"))]
    res = browser_batch.export({"tab": "3"}, FakeRecorder(frames), clock=lambda: 2.0)
    r = res["result"]
    assert res["ok"] is True and r["frames"] == 3 and r["path"].endswith("rec-2000.gif") and r["width"] == 64 and r["seconds"] == 3.8
    with Image.open(r["path"]) as gif:
        assert gif.format == "GIF" and getattr(gif, "n_frames", 1) == 3
        gif.seek(1)
        px = gif.convert("RGB").getpixel((32, 20))          # the click point (x 320 of 640, y 200 of 400 -> 32, 20) has the red dot
        assert px[0] > 200 and px[1] < 120, px
    with Image.open(r["path"]) as first:                    # frame 0 (a "start" step) carries no marker
        assert first.convert("RGB").getpixel((32, 20))[1] > 200


def test_export_errors_are_precise(monkeypatch):
    def none(tool, body, timeout=None):
        return {"ok": True, "result": {"recording": False, "frames": 0}}
    res = browser_batch.export({"tab": "1"}, none)
    assert res["ok"] is False and "action=start" in res["error"]["message"]

    def down(tool, body, timeout=None):
        return {"ok": False, "error": {"code": "browser_offline", "message": "offline"}}
    assert browser_batch.export({"tab": "1"}, down)["error"]["code"] == "browser_offline"


def test_record_export_goes_through_the_handler_without_reaching_the_route(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(browser_batch, "_pil", lambda: None)
    raw = base64.b64encode(b"\xff\xd8x").decode()
    rec = FakeRecorder([{"data": raw, "width": 1, "height": 1, "vw": 1, "vh": 1, "tool": "start"}])
    monkeypatch.setattr(client, "browser_action", rec)
    monkeypatch.setattr(pb.own_origin, "refusal", lambda *a, **k: None)
    out = json.loads(pb.handler("user_browser_record")({"action": "export", "tab": "5"}, session_id="s9"))
    assert out["ok"] is True and out["result"]["frames"] == 1
    assert all(c[1]["action"] in ("stop", "frame", "clear") for c in rec.calls)    # never an `export` to the browser
    # the other actions are plain browser calls
    rec.calls.clear()
    pb.handler("user_browser_record")({"action": "start", "tab": "5"}, session_id="s9")
    assert rec.calls[0][0] == "record" and rec.calls[0][1]["action"] == "start"
