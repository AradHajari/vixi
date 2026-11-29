"""files_client against a fake service, and the document spec's image inlining (the service cannot see the volume)."""
import io
import json
import tarfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import files as pf
from hermes_cloud.hermes_plugin import files_client

PNG = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082")


class Svc(BaseHTTPRequestHandler):
    mode = "ok"
    seen: list = []

    def log_message(self, *a):  # noqa: D102
        pass

    def do_POST(self):  # noqa: N802
        n = int(self.headers["Content-Length"])
        with tarfile.open(fileobj=io.BytesIO(self.rfile.read(n)), mode="r:") as t:
            argv = json.load(t.extractfile("argv.json"))
            Svc.seen.append((argv, sorted(m.name for m in t if m.isfile())))
        out = next(a for a in argv if a.startswith("out/"))
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:") as t:
            for name, data in (("result.json", json.dumps({"ok": Svc.mode == "ok", "path": out}).encode()), (out, b"NEW")):
                ti = tarfile.TarInfo(name); ti.size = len(data); t.addfile(ti, io.BytesIO(data))
        self.send_response(200); self.send_header("Content-Length", str(len(buf.getvalue()))); self.end_headers()
        self.wfile.write(buf.getvalue())


@pytest.fixture
def svc(monkeypatch):
    Svc.mode, Svc.seen = "ok", []
    srv = HTTPServer(("127.0.0.1", 0), Svc)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setenv("HERMES_FILES_URL", f"http://127.0.0.1:{srv.server_port}")
    monkeypatch.undo  # noqa: B018
    yield srv
    srv.shutdown()


def real_run(monkeypatch):
    import importlib
    return importlib.reload(files_client).run


def test_output_written_only_on_success(tmp_path, svc, monkeypatch):
    # conftest replaces run() with a local fake; load the real module function
    run = real_run(monkeypatch)
    out = tmp_path / "a.pdf"
    out.write_bytes(b"OLD")
    res = run(["create-document", "--out", str(out)])
    assert res["ok"] and out.read_bytes() == b"NEW"
    Svc.mode = "fail"
    out.write_bytes(b"OLD")
    res = run(["create-document", "--out", str(out)])
    assert out.read_bytes() == b"OLD"  # a failed command never clobbers the existing file


def test_progress_reports_the_steps_to_the_running_call(tmp_path, svc, monkeypatch):
    """The tool row shows "Working on 10 KB" then "Receiving the result" (upstream v0.23 tool.progress)."""
    run = real_run(monkeypatch)
    src = tmp_path / "in.txt"; src.write_text("x" * 2048)
    seen = []
    run(["convert", str(src), "--to", "pdf", "--out", str(tmp_path / "o.pdf")], progress=lambda *a: seen.append(a))
    assert [a[:2] for a in seen] == [(1, 3), (2, 3)] and seen[1][2] == "Receiving the result"
    assert seen[0][2].startswith("Working on ") and seen[0][2].endswith(" KB")   # the tar sent, headers included
    # default: the running call's reporter; none outside the gateway, and a failing sink never fails the call
    assert files_client._running_call_progress() is None
    res = run(["create-document", "--out", str(tmp_path / "a.pdf")], progress=lambda *a: 1 / 0)
    assert res["ok"]


def test_symlinks_and_hardlinks_are_shipped_as_files(tmp_path, svc, monkeypatch):
    run = real_run(monkeypatch)
    d = tmp_path / "dir"; d.mkdir()
    (d / "a.txt").write_text("a"); (d / "b.txt").hardlink_to(d / "a.txt"); (d / "c.txt").symlink_to(d / "a.txt")
    run(["archive", "create", str(d), "--out", str(tmp_path / "x.zip")])
    names = Svc.seen[-1][1]
    assert sum(n.endswith(".txt") for n in names) == 3


def test_unreachable_service_is_model_visible(monkeypatch):
    monkeypatch.setenv("HERMES_FILES_URL", "http://127.0.0.1:9")
    res = real_run(monkeypatch)(["info", "/nope"])
    assert res["error"]["code"] == "unavailable" and "not reachable" in res["error"]["message"]


def test_document_images_are_inlined(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / "workspaces").mkdir()
    (tmp_path / "workspaces" / "c.png").write_bytes(PNG)
    md = "Hi ![chart](/%s/workspaces/c.png) and ![rel](c.png) ![web](https://x/y.png)" % str(tmp_path).lstrip("/")
    out = pf._inline_md_images(md)
    assert out.count("data:image/png;base64,") == 2 and "https://x/y.png" in out
