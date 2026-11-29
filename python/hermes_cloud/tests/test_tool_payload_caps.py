"""TC-5: smaller default payloads for Vixi read tools.

The defaults the schemas state are what the server really sends (the browser extension's and Safari's own defaults are
larger), explicit values are kept up to the max, connected_api spills big bodies to a file behind a compact valid-JSON
projection, and an embedded user_browser_screenshot fits the vision embed budget (1568 px, 256 KB)."""
from __future__ import annotations

import base64
import io
import json
from pathlib import Path

import pytest

from hermes_cloud import browser as browser_route
from hermes_cloud.hermes_plugin import browser as pb, client, connected, files as pf


# ---------------------------------------------------------------------------------------------- user_browser_* reads
@pytest.fixture
def sent(monkeypatch):
    calls: list[tuple[str, dict]] = []

    def fake(tool, body, timeout=None):
        calls.append((tool, dict(body)))
        return {"ok": True, "result": {"text": "x"}}
    monkeypatch.setattr(client, "browser_action", fake)
    monkeypatch.setattr(pb.own_origin, "refusal", lambda *a, **k: None)
    monkeypatch.setattr(pb.own_origin, "result_refusal", lambda *a, **k: None)
    return calls


@pytest.mark.parametrize("name,tool,default", [("user_browser_text", "text", 16_000),
                                               ("user_browser_snapshot", "snapshot", 12_000)])
def test_browser_read_default_is_sent_when_the_model_omits_it(sent, name, tool, default):
    pb.handler(name)({"tab": "12"}, session_id="s1")
    assert sent[-1] == (tool, {"tab": "12", "max_chars": default, "session_id": "s1"})
    # the agent route keeps it, so the extension / Safari node get exactly this number
    assert browser_route.validate(tool, sent[-1][1])["max_chars"] == default
    # and the schema tells the model the same number, within the schema max
    prop = pb.SCHEMAS[name]["parameters"]["properties"]["max_chars"]
    assert f"default {default})" in prop["description"] and default <= prop["maximum"] == pb.READ_MAX_CHARS
    assert pb.READ_DEFAULT_CHARS[tool] == default


@pytest.mark.parametrize("given,expect", [(50_000, 50_000), (2_000, 2_000), (500_000, 100_000), ("30000", 30_000),
                                          (None, 16_000), ("", 16_000)])
def test_browser_read_explicit_value_kept_and_capped(sent, given, expect):
    pb.handler("user_browser_text")({"max_chars": given, "offset": 600})
    assert sent[-1][1]["max_chars"] == expect and sent[-1][1]["offset"] == 600


def test_browser_read_cap_only_touches_snapshot_and_text(sent):
    pb.handler("user_browser_dom")({"selector": "#a"})
    pb.handler("user_browser_tabs")({})
    assert all("max_chars" not in body for _, body in sent)
    # a value the agent must refuse stays as given (the agent answers invalid; nothing is guessed)
    pb.handler("user_browser_snapshot")({"max_chars": "lots"})
    assert sent[-1][1]["max_chars"] == "lots"


def test_browser_defaults_stay_within_the_extension_defaults():
    """The server default must never ask the extension for more than its own default did (index.ts:213/222)."""
    assert pb.READ_DEFAULT_CHARS["snapshot"] <= 20_000 and pb.READ_DEFAULT_CHARS["text"] <= 40_000


# ---------------------------------------------------------------------------------------------- file_inspect
@pytest.fixture
def inspect_args(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / "workspaces").mkdir(parents=True)
    (home / "workspaces" / "a.txt").write_text("hello")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(pf.tempfile, "gettempdir", lambda: str(tmp_path))
    seen: list[list[str]] = []

    def fake_run(args, timeout=None):
        seen.append(list(args))
        return {"ok": True, "kind": "text", "text": "hello"}
    monkeypatch.setattr(pf, "run_toolkit", fake_run)
    return seen


def _max_chars(args: list[str]) -> int:
    return int(args[args.index("--max-chars") + 1])


def test_file_inspect_default_is_what_runs(inspect_args):
    assert pf.handle_inspect({"path": "a.txt"}).endswith("hello")
    assert _max_chars(inspect_args[-1]) == 24_000 == pf.INSPECT_DEFAULT_CHARS
    assert pf.INSPECT_SCHEMA["parameters"]["properties"]["max_chars"]["description"] == "Default 24000."


@pytest.mark.parametrize("given,expect", [(60_000, 60_000), (5_000, 5_000), (999_999, 100_000), (10, 1_000), ("x", 24_000)])
def test_file_inspect_explicit_value_kept_and_clamped(inspect_args, given, expect):
    pf.handle_inspect({"path": "a.txt", "max_chars": given})
    assert _max_chars(inspect_args[-1]) == expect


# ---------------------------------------------------------------------------------------------- connected_api spill
class FakeResp(io.BytesIO):
    def __init__(self, status: int, body: bytes, headers: dict[str, str] | None = None):
        super().__init__(body)
        self.status = status
        self.headers = headers or {}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture
def github(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(client, "vault_get", lambda ref: {"access_token": "gho_secret", "token_type": "bearer"})
    replies: list[tuple[int, bytes]] = []
    seen: list = []

    class Opener:                                      # what connected._urlopen (request()'s default opener) calls
        @staticmethod
        def open(req, timeout=30):
            seen.append(req)
            status, raw = replies.pop(0)
            return FakeResp(status, raw)
    monkeypatch.setattr(connected, "_OPENER", Opener)
    return replies, seen, tmp_path


def _big_json() -> dict:
    repos = [{"id": i, "name": f"repo-{i}", "full_name": f"alex/repo-{i}", "private": i % 3 == 0,
              "description": ("A long description of the repository. " * 8).strip(),
              "owner": {"login": "alex", "id": 7, "avatar_url": "https://avatars.example/u/7?v=4", "type": "User"},
              "topics": [f"t{j}" for j in range(12)], "stargazers_count": i * 3, "echo": "gho_secret" if i == 5 else ""}
             for i in range(600)]
    return {"total_count": 600, "incomplete_results": False, "items": repos, "next": "cursor-abc"}


def _call(**kw) -> dict:
    return json.loads(connected.handle({"connection": "github", "path": "/search/repositories", **kw}))


def test_connected_big_json_spills_and_returns_a_valid_compact_projection(github):
    replies, seen, home = github
    big = _big_json()
    raw = json.dumps(big).encode()
    assert 250_000 < len(raw) < 2_000_000            # ~300 KB: far over the old 60 KB cut
    replies.append((200, raw))
    out = _call()
    assert out["ok"] is True and out["status"] == 200 and "truncated" not in out
    body = out["body"]
    shown = json.dumps(body)
    assert len(shown) <= connected.INLINE_BODY
    assert json.loads(shown) == body and isinstance(body, dict)
    assert set(big) <= set(body)                       # every top-level key
    assert body["total_count"] == 600 and body["next"] == "cursor-abc"
    assert isinstance(body["items"], list) and body["items"][0]["name"] == "repo-0"
    assert body["items"][-1].startswith("... ") and "(600 in all)" in body["items"][-1]
    # the pointer names the file and how to read it; the file holds the whole body (credential scrubbed)
    path = Path(out["full_body"].split(" is at ", 1)[1].split(":", 1)[0])
    assert path.parent == home / "cache" / "spillover" and path.suffix == ".json" and path.name.startswith("connected-github-")
    assert "read_file" in out["full_body"] and "search_files" in out["full_body"]
    spilled = json.loads(path.read_text(encoding="utf-8"))
    big["items"][5]["echo"] = "[token]"
    assert spilled == big
    text = path.read_text(encoding="utf-8")
    assert "gho_secret" not in text and "gho_secret" not in json.dumps(out)
    assert "Authorization" not in text and "Bearer" not in text
    assert seen[0].headers.get("Authorization") == "Bearer gho_secret"   # it was sent to GitHub, never written
    assert path.stat().st_mode & 0o077 == 0


def test_connected_internal_callers_keep_the_full_body(github):
    replies, _seen, home = github
    big = _big_json()
    replies.append((200, json.dumps(big).encode()))
    out = connected.request("github", "/search/repositories")
    assert len(out["body"]["items"]) == 600 and "full_body" not in out
    assert not (home / "cache" / "spillover").exists()


def test_connected_small_body_is_untouched(github):
    replies, _seen, home = github
    replies.append((200, json.dumps({"login": "alex"}).encode()))
    assert _call() == {"ok": True, "status": 200, "body": {"login": "alex"}}
    assert not (home / "cache" / "spillover").exists()


def test_connected_non_json_spills_with_a_head(github):
    replies, _seen, home = github
    page = "<html>" + "".join(f"<p>row {i} gho_secret</p>" for i in range(4000)) + "</html>"
    replies.append((404, page.encode()))
    out = _call()
    assert out["status"] == 404 and isinstance(out["body"], str)
    assert out["body"].startswith("<html><p>row 0 [token]</p>") and "... (+" in out["body"]
    assert len(json.dumps(out["body"])) <= connected.INLINE_BODY
    path = Path(out["full_body"].split(" is at ", 1)[1].split(":", 1)[0])
    assert path.suffix == ".txt" and path.read_text(encoding="utf-8") == page.replace("gho_secret", "[token]")


def test_connected_non_ascii_text_head_still_fits(github):
    replies, _seen, _home = github
    replies.append((200, ("日本語のテキスト" * 3000).encode()))
    out = _call()
    assert len(json.dumps(out["body"])) <= connected.INLINE_BODY and "full_body" in out


def test_connected_reads_up_to_two_megabytes():
    assert connected.MAX_BODY == 2_000_000


@pytest.mark.parametrize("value", [
    {f"key-{i}": {"v": i, "s": "x" * 50} for i in range(5000)},                  # thousands of top-level keys
    [[[[["deep"] * 50] * 50] * 50]],                                               # deep, wide nesting
    [{"text": "y" * 100_000}],                                                     # one huge string
    "z" * 50_000,                                                                  # a bare string
    list(range(100_000)),                                                          # a long flat list
])
def test_projection_is_bounded_valid_json(value):
    out = connected.project(value)
    s = json.dumps(out)
    assert len(s) <= connected.INLINE_BODY and json.loads(s) == out


def test_projection_keeps_small_values_whole():
    v = {"a": [1, 2, 3], "b": {"c": "d"}}
    assert connected.project(v) == v


def test_spill_keeps_only_the_newest_files(github, monkeypatch):
    _replies, _seen, home = github
    monkeypatch.setattr(connected, "SPILL_KEEP", 3)
    for i in range(6):
        connected.spill_large_body("github", {"ok": True, "body": "q" * 20_000 + str(i)})
    assert len(list((home / "cache" / "spillover").glob("connected-*"))) == 3


def test_spill_failure_still_returns_a_bounded_preview(monkeypatch, tmp_path):
    blocker = tmp_path / "file"
    blocker.write_text("not a dir")
    monkeypatch.setenv("HERMES_HOME", str(blocker))
    out = connected.spill_large_body("github", {"ok": True, "body": {"items": list(range(50_000))}})
    assert len(json.dumps(out["body"])) <= connected.INLINE_BODY and "could not be saved" in out["full_body"]


# ---------------------------------------------------------------------------------------------- screenshot embed bound
def _jpeg_header(w: int, h: int, pad: int = 0) -> bytes:
    app0 = b"\xff\xe0" + (16).to_bytes(2, "big") + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    sof = b"\xff\xc0" + (17).to_bytes(2, "big") + b"\x08" + h.to_bytes(2, "big") + w.to_bytes(2, "big") + b"\x03" + b"\x00" * 9
    return b"\xff\xd8" + app0 + sof + b"\x00" * pad


class _FakeImg:
    def __init__(self, w: int, h: int, mode: str = "RGB"):
        self.size, self.mode = (w, h), mode

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def load(self):
        return None

    def convert(self, mode):
        return _FakeImg(*self.size, mode)

    def copy(self):
        return _FakeImg(*self.size, self.mode)

    def resize(self, wh, _filter):
        return _FakeImg(*wh, self.mode)

    def save(self, buf, format, quality, optimize):  # noqa: A002 - Pillow's signature
        assert format == "JPEG"
        # bytes grow with pixels and quality, like a real encoder: a 1568 px frame at q80 is ~330 KB
        buf.write(_jpeg_header(*self.size, pad=self.size[0] * self.size[1] * quality // 400))


class _FakePIL:
    class Resampling:
        LANCZOS = 1

    @staticmethod
    def open(fp):
        from hermes_cloud.hermes_plugin.browser import _image_dims
        return _FakeImg(*_image_dims(fp.read()))


def test_image_dims_reads_png_and_jpeg_headers():
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
    assert pb._image_dims(png) == (1, 1)
    assert pb._image_dims(_jpeg_header(2880, 1800)) == (2880, 1800)
    assert pb._image_dims(b"nope") is None


def test_fit_image_bounds_long_edge_and_bytes(monkeypatch):
    monkeypatch.setattr(pb, "_pil", lambda: _FakePIL)
    raw = _jpeg_header(3000, 2000, pad=900_000)
    out, mime, scaled = pb.fit_image(raw, "image/jpeg")
    w, h = pb._image_dims(out)
    assert mime == "image/jpeg" and max(w, h) <= 1568
    assert len(f"data:{mime};base64,") + len(base64.b64encode(out)) <= 256 * 1024
    assert scaled == {"orig_width": 3000, "orig_height": 2000, "new_width": w, "new_height": h}
    # a tall full-page shot: the long edge is the height
    out, _, scaled = pb.fit_image(_jpeg_header(1280, 6000, pad=10), "image/jpeg")
    assert max(pb._image_dims(out)) <= 1568 and scaled["new_height"] <= 1568


def test_fit_image_leaves_a_small_image_alone_and_is_fail_soft(monkeypatch):
    small = _jpeg_header(1280, 800, pad=100_000)
    monkeypatch.setattr(pb, "_pil", lambda: pytest.fail("no resize needed"))
    assert pb.fit_image(small, "image/jpeg") == (small, "image/jpeg", None)
    big = _jpeg_header(3000, 2000, pad=900_000)
    monkeypatch.setattr(pb, "_pil", lambda: None)                 # no Pillow: the image goes as the browser sent it
    assert pb.fit_image(big, "image/jpeg") == (big, "image/jpeg", None)

    class Broken:
        @staticmethod
        def open(fp):
            raise OSError("cannot identify image")
    monkeypatch.setattr(pb, "_pil", lambda: Broken)
    assert pb.fit_image(big, "image/jpeg") == (big, "image/jpeg", None)


def test_screenshot_result_embeds_the_fitted_image_and_saves_the_original(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(pb, "_pil", lambda: _FakePIL)
    raw = _jpeg_header(2560, 1600, pad=800_000)
    res = {"ok": True, "node": "Alex's Chrome",
           "result": {"mime": "image/jpeg", "data": base64.b64encode(raw).decode(), "width": 2560, "height": 1600}}
    out = pb.screenshot_result(res, "12")
    url = out["content"][1]["image_url"]["url"]
    assert url.startswith("data:image/jpeg;base64,") and len(url) <= 256 * 1024
    emb = base64.b64decode(url.split(",", 1)[1])
    assert max(pb._image_dims(emb)) <= 1568 and out["meta"]["embed_bytes"] == len(emb)
    assert "downscaled from 2560×1600" in out["content"][0]["text"] and "multiply x/y" in out["content"][0]["text"]
    assert Path(out["meta"]["path"]).read_bytes() == raw and out["meta"]["size_bytes"] == len(raw)


def test_fit_image_with_real_pillow():
    Image = pytest.importorskip("PIL.Image")
    import random
    rnd = random.Random(5)
    img = Image.new("RGB", (2400, 1500))
    img.putdata([(rnd.randrange(256), rnd.randrange(256), rnd.randrange(256)) for _ in range(2400 * 1500)])
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90)
    out, mime, scaled = pb.fit_image(buf.getvalue(), "image/jpeg")
    assert mime == "image/jpeg" and max(pb._image_dims(out)) <= 1568 and scaled["orig_width"] == 2400
    assert len(f"data:{mime};base64,") + len(base64.b64encode(out)) <= 256 * 1024
