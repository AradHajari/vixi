"""files_client ↔ hermes_files.server round trip with a fake ``python -m hermes_files`` (no toolkit deps needed):
inputs arrive, ``--out`` / ``--out-dir`` outputs come back to the caller's paths, result paths are mapped, timeouts
and bad tar members are rejected, a full service answers 429. The argv allow-list: a request can only name its own
``in/`` and ``out/`` files (no absolute path, ``..``, symlink or unknown flag), and the job runs jailed to a private scratch."""
from __future__ import annotations

import io
import json
import os
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parents[0] / "hermes_cloud"))
from hermes_cloud.hermes_plugin import files_client  # noqa: E402
from hermes_files import server  # noqa: E402

FAKE_CLI = r'''
import json, os, sys, time
a = sys.argv[1:]
if "--timeout" in a:
    i = a.index("--timeout"); a = a[:i] + a[i + 2:]
cmd = a[0]
print("some warning on stdout")
if cmd == "transcribe":  # stands in for a job that hangs
    time.sleep(30); print(json.dumps({"ok": True}))
elif cmd == "render3d":  # stands in for a job that dies without JSON
    sys.stderr.write("boom\n"); sys.exit(1)
elif cmd == "speak":  # stands in for a job with a big output
    open(a[a.index("--out") + 1], "wb").write(b"x" * 5000); print(json.dumps({"ok": True}))
elif cmd == "info":
    print(json.dumps({"ok": True, "argv": a, "cwd": os.getcwd(), "mode": oct(os.stat(os.getcwd()).st_mode & 0o777),
                      "jailed": os.path.samefile(os.environ["HERMES_FILES_JAIL"], os.getcwd()),
                      "tmp": os.environ["TMPDIR"] == os.environ["HERMES_FILES_TMP"] == os.path.join(os.environ["HERMES_FILES_JAIL"], "tmp")
                             and os.path.isdir(os.environ["TMPDIR"]),
                      "stdin": sys.stdin.read()}))
elif cmd == "convert":
    src = a[1]; out = a[a.index("--out") + 1]
    open(out, "wb").write(open(src, "rb").read().upper())
    print(json.dumps({"ok": True, "path": out, "source": src, "size": os.path.getsize(src), "cwd": os.getcwd(), "argv": a}))
elif cmd == "inspect":
    out = a[a.index("--out-dir") + 1]
    os.makedirs(os.path.join(out, "pages"), exist_ok=True)
    open(os.path.join(out, "p1.png"), "wb").write(b"PNG1")
    open(os.path.join(out, "pages", "p2.png"), "wb").write(b"PNG2")
    print(json.dumps({"ok": True, "text": "hello", "images": [{"path": os.path.join(out, "p1.png")}, {"path": os.path.join(out, "pages", "p2.png")}]}))
elif cmd == "thumb":
    open(a[2], "wb").write(b"RIFFwebp"); print(json.dumps({"ok": True, "path": a[2]}))
else:
    print(json.dumps({"ok": True, "argv": a}))
'''


@pytest.fixture
def service(tmp_path, monkeypatch):
    cli = tmp_path / "fake_cli.py"
    cli.write_text(FAKE_CLI)
    monkeypatch.setattr(server, "COMMAND", [sys.executable, "-I", str(cli)])
    srv = server.make_server("127.0.0.1:0")
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()
    srv.server_close()


def test_healthz(service):
    with urllib.request.urlopen(service + "/healthz", timeout=5) as r:
        assert json.load(r) == {"ok": True, "version": server.__version__}


def test_round_trip_out_file(service, tmp_path):
    src = tmp_path / "in" / "report.pdf"
    src.parent.mkdir()
    src.write_bytes(b"abc")
    out = tmp_path / "deep" / "dir" / "report.docx"  # parent does not exist yet
    res = files_client.run(["convert", str(src), "--to", "docx", "--out", str(out)], timeout=20, url=service)
    assert res["ok"] is True, res
    assert out.read_bytes() == b"ABC"
    assert res["size"] == 3 and res["path"] == str(out) and res["source"] == str(src)
    assert res["argv"][1] == str(src) and res["argv"][-1] == str(out) and res["argv"][2:4] == ["--to", "docx"]
    assert res["cwd"] not in str(tmp_path)  # ran in the service's own scratch dir
    for _ in range(50):  # cleaned up right after the reply is sent
        if not Path(res["cwd"]).exists():
            break
        time.sleep(0.05)
    assert not Path(res["cwd"]).exists()


def test_round_trip_out_dir_and_positional_out(service, tmp_path):
    src = tmp_path / "x.pdf"
    src.write_bytes(b"%PDF")
    out_dir = tmp_path / "pages-out"
    res = files_client.run(["inspect", str(src), "--out-dir", str(out_dir), "--max-images", "2"], url=service)
    assert res["ok"] and res["text"] == "hello"
    assert [i["path"] for i in res["images"]] == [str(out_dir / "p1.png"), str(out_dir / "pages" / "p2.png")]
    assert (out_dir / "p1.png").read_bytes() == b"PNG1" and (out_dir / "pages" / "p2.png").read_bytes() == b"PNG2"
    thumb = tmp_path / "t" / "thumb.tmp.webp"
    res = files_client.run(["thumb", str(src), str(thumb), "--size", "512"], url=service)
    assert res["ok"] and res["path"] == str(thumb) and thumb.read_bytes() == b"RIFFwebp"


@pytest.fixture
def src(tmp_path):
    p = tmp_path / "src" / "a.bin"
    p.parent.mkdir()
    p.write_bytes(b"abc")
    return str(p)


def test_timeout_kills_and_reports(service, src):
    t = time.monotonic()
    res = files_client.run(["transcribe", src], timeout=1, url=service)
    assert res == {"ok": False, "error": {"code": "timeout", "message": "Timed out after 1 s."}}
    assert time.monotonic() - t < 10


def test_no_json_is_failed(service, src, tmp_path):
    res = files_client.run(["render3d", src, str(tmp_path / "o.png")], url=service)
    assert res["ok"] is False and res["error"]["code"] == "failed" and "boom" in res["error"]["message"]


def _post(url: str, members: list[tuple[str, bytes]], **extra) -> int:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:") as tar:
        for name, data in members:
            ti = tarfile.TarInfo(name)
            ti.size = len(data)
            tar.addfile(ti, io.BytesIO(data))
        for name, (kind, target) in extra.items():
            ti = tarfile.TarInfo(name)
            ti.type, ti.linkname = kind, target
            tar.addfile(ti)
    req = urllib.request.Request(url + "/v1/run", data=buf.getvalue(), method="POST")
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status
    except urllib.error.HTTPError as e:
        assert json.loads(e.read())["error"]["code"] == "bad_request"
        return e.code


def test_bad_tar_members_are_400(service):
    argv = ("argv.json", json.dumps(["info", "in/1/x"]).encode())
    assert _post(service, [argv, ("in/../../etc/passwd", b"x")]) == 400
    assert _post(service, [argv, ("/etc/passwd", b"x")]) == 400
    assert _post(service, [argv, ("out/1/x", b"x")]) == 400  # only argv.json and in/* may be sent
    assert _post(service, [argv], **{"in/1/x": (tarfile.SYMTYPE, "/etc/passwd")}) == 400
    assert _post(service, [("argv.json", json.dumps(["info", "out/../../x"]).encode())]) == 400
    assert _post(service, [("argv.json", b"not json")]) == 400
    assert _post(service, [argv, ("in/1/x", b"x")]) == 200


def test_busy_is_429(service, monkeypatch, src):
    monkeypatch.setattr(server, "SLOTS", threading.BoundedSemaphore(1))
    server.SLOTS.acquire()
    try:
        res = files_client.run(["info", src], url=service)
    finally:
        server.SLOTS.release()
    assert res["ok"] is False and res["error"]["code"] == "busy"


def test_unreachable_is_unavailable():
    res = files_client.run(["info"], url="http://127.0.0.1:1")
    assert res["ok"] is False and res["error"]["code"] == "unavailable"


def test_env_url_wins(service, monkeypatch, src):
    monkeypatch.setenv("HERMES_FILES_URL", service)
    assert files_client.run(["info", src], url="http://127.0.0.1:1")["ok"] is True


# ---------------------------------------------------------------- one service, many tenants: a job sees only itself

def _argv_status(service, argv) -> int:
    return _post(service, [("argv.json", json.dumps(argv).encode()), ("in/1/x", b"x"), ("in/2/spec.json", b"{}")])


@pytest.mark.parametrize("argv", [
    ["archive", "create", "--out", "out/x.zip", "/tmp"],  # the audit finding: every other job's files
    ["archive", "create", "--out", "out/1/x.zip", "/tmp"],
    ["archive", "create", "--out", "out/1/x.zip", "."],
    ["archive", "create", "--out", "out/1/x.zip", "tmp"],
    ["archive", "create", "--out", "/tmp/hf-other/out/x.zip", "in/1/x"],  # write into another job
    ["archive", "create", "--out", "out/../x.zip", "in/1/x"],
    ["archive", "create", "--out", "in/1/x.zip", "in/1/x"],  # an output must be out/
    ["archive", "create", "--out", "out/1/x.zip", "in/1/x", "out/1/y"],  # an input must be in/
    ["archive", "create", "--out", "out/1/x.zip", "in/1/x", "in/1/../../y"],
    ["archive", "create", "--out", "out/1/x.zip", "in/1/x", "in//x"],
    ["archive", "create", "--out", "out/1/x.zip", "in/1/x", "in/"],
    ["archive", "extract", "in/1/x", "--out", "/tmp/"],
    ["archive", "extract", "in/1/x", "--out", "out/1/", "--max-bytes", "/etc"],
    ["archive"],
    ["info", "/etc/passwd"],
    ["info", "../../etc/passwd"],
    ["info", "x"],
    ["info", "in/1/x", "--bogus"],
    ["inspect", "in/1/x", "--out-dir", "/tmp"],
    ["inspect", "in/1/x", "--out-dir=/tmp"],
    ["inspect", "in/1/x", "--pages", "/etc/passwd"],
    ["convert", "in/1/x", "--to", "../../x", "--out", "out/1/y"],
    ["convert", "in/1/x", "--to", "pdf", "--out=out/1/y"],
    ["thumb", "in/1/x", "/tmp/t.webp"],
    ["create-document", "--format", "pdf", "--spec", "/etc/passwd", "--out", "out/1/a.pdf"],
    ["create-document", "--format", "pdf", "--spec", "-", "--out", "out/1/a.pdf"],
    ["edu", "pdf", "--spec", "in/2/spec.json", "--out", "/tmp/x.pdf"],
    ["speak", "--text-file", "/etc/passwd", "--out", "out/1/a.mp3"],
    ["exec", "in/1/x"],
    ["-h"],
    [],
    "info",
])
def test_argv_outside_the_job_is_400(service, argv):
    assert _argv_status(service, argv) == 400


def test_allowed_argv_still_runs(service):
    assert _argv_status(service, ["--timeout", "30", "info", "in/1/x"]) == 200
    assert _argv_status(service, ["inspect", "in/1/x", "--pages", "1-5,8", "--max-chars", "2000", "--no-ocr"]) == 200
    assert _argv_status(service, ["archive", "create", "--out", "out/4/a.tar.gz", "in/1/x", "in/2/"]) == 200


def test_symlink_out_of_the_scratch_is_refused(tmp_path):
    (tmp_path / "in").mkdir()
    (tmp_path / "out").mkdir()
    outside = tmp_path.parent / (tmp_path.name + "-other")
    outside.mkdir()
    (tmp_path / "in" / "esc").symlink_to(outside)
    (tmp_path / "out" / "esc").symlink_to(outside)
    for token, kind in (("in/esc/a", "in"), ("out/esc/a", "out"), ("out/esc/", "out")):
        with pytest.raises(server.BadRequest):
            server._scratch_path(token, kind, str(tmp_path))  # noqa: SLF001
    assert server._scratch_path("in/1/a b.pdf", "in", str(tmp_path)) == str(tmp_path / "in" / "1" / "a b.pdf")  # noqa: SLF001
    assert server._scratch_path("out/3/", "out", str(tmp_path)) == str(tmp_path / "out" / "3")  # noqa: SLF001


def test_link_and_sparse_members_are_400(service):
    argv = ("argv.json", json.dumps(["info", "in/1/x"]).encode())
    assert _post(service, [argv, ("in/0/y", b"y")], **{"in/1/x": (tarfile.LNKTYPE, "in/0/y")}) == 400
    assert _post(service, [argv], **{"in/1/x": (tarfile.GNUTYPE_SPARSE, "")}) == 400
    assert _post(service, [argv], **{"in/1/x": (tarfile.FIFOTYPE, "")}) == 400


def test_job_is_jailed_to_a_private_scratch(service, src):
    res = files_client.run(["info", src], url=service)
    cwd = res["cwd"]
    assert res["mode"] == "0o700" and "hf-" in os.path.basename(cwd)
    assert res["jailed"] is True and res["tmp"] is True  # HERMES_FILES_JAIL = the scratch, TMPDIR inside it
    assert res["stdin"] == ""  # the job never reads the service's stdin
    other = files_client.run(["info", src], url=service)["cwd"]
    assert other != cwd and not Path(cwd).exists()


def test_timeout_is_capped(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "MAX_TIMEOUT", 50.0)
    plan = lambda argv: server._plan(argv, str(tmp_path))[1]  # noqa: E731, SLF001
    assert plan(["--timeout", "20", "info", "in/1/x"]) == 20
    for t in ("999999", "0", "-5", "nan", "inf"):
        assert plan(["--timeout", t, "info", "in/1/x"]) == 50


def test_reply_over_the_cap_is_too_large(service, tmp_path, monkeypatch):
    txt = tmp_path / "t.txt"
    txt.write_text("hello")
    out = tmp_path / "o" / "a.mp3"
    assert files_client.run(["speak", "--text-file", str(txt), "--out", str(out)], url=service)["ok"] is True
    assert out.stat().st_size == 5000
    out.unlink()
    monkeypatch.setattr(server, "MAX_OUT", 4999)
    res = files_client.run(["speak", "--text-file", str(txt), "--out", str(out)], url=service)
    assert res["ok"] is False and res["error"]["code"] == "too_large" and not out.exists()


def test_job_using_too_much_disk_is_killed(service, src, monkeypatch):
    monkeypatch.setattr(server, "MAX_SCRATCH", 1)
    t = time.monotonic()
    res = files_client.run(["transcribe", src], timeout=60, url=service)  # the fake sleeps 30 s
    assert res["ok"] is False and res["error"]["code"] == "too_large" and time.monotonic() - t < 20


# --- auth (2026-11 security pass): per-instance tokens minted by control, per-tenant slots ---------------------------
ROOT_A, ROOT_B = "staging-root-0123456789abcdef", "prod-root-0123456789abcdef"


@pytest.fixture
def authed(monkeypatch):
    def set_mode(mode: str):
        monkeypatch.setitem(server.AUTH, "mode", mode)
        monkeypatch.setitem(server.AUTH, "roots", [ROOT_A.encode(), ROOT_B.encode()])
    return set_mode


def test_token_matches_control():
    # Same vector as services/control filesToken (node: createHmac("sha256", root).update("files:" + id).digest("hex")).
    assert server.token_for("k" * 16, "inst-1") == "v1.inst-1.842e2e6005de1814775c1f0b7ca153fa7743c4e1be2e53026567923f7cef4722"


def test_required_refuses_missing_and_forged_tokens(service, authed, src, monkeypatch):
    authed("required")
    monkeypatch.delenv("HERMES_FILES_TOKEN", raising=False)
    res = files_client.run(["info", src], url=service)
    assert res["ok"] is False and res["error"]["code"] == "unauthorized", res
    for bad in ("v1.inst-1." + "0" * 64, server.token_for("some-other-root-xx", "inst-1"), "v1.../etc.x", "garbage"):
        monkeypatch.setenv("HERMES_FILES_TOKEN", bad)
        res = files_client.run(["info", src], url=service)
        assert res["ok"] is False and res["error"]["code"] == "unauthorized", (bad, res)
    # A valid token of one tenant cannot be re-labelled as another tenant.
    good = server.token_for(ROOT_A, "inst-1")
    monkeypatch.setenv("HERMES_FILES_TOKEN", good.replace("inst-1", "inst-2"))
    assert files_client.run(["info", src], url=service)["error"]["code"] == "unauthorized"
    for root in (ROOT_A, ROOT_B):  # both environments' roots are accepted
        monkeypatch.setenv("HERMES_FILES_TOKEN", server.token_for(root, "inst-1"))
        assert files_client.run(["info", src], url=service)["ok"] is True


def test_optional_serves_missing_but_refuses_invalid(service, authed, src, monkeypatch):
    authed("optional")
    monkeypatch.delenv("HERMES_FILES_TOKEN", raising=False)
    assert files_client.run(["info", src], url=service)["ok"] is True
    monkeypatch.setenv("HERMES_FILES_TOKEN", "v1.inst-1." + "0" * 64)
    assert files_client.run(["info", src], url=service)["error"]["code"] == "unauthorized"


def test_one_tenant_cannot_hold_every_slot(service, authed, src, monkeypatch):
    authed("required")
    monkeypatch.setattr(server, "TENANT_SLOTS", 1)
    monkeypatch.setattr(server, "TENANT_WAIT", 0.3)
    monkeypatch.setitem(server._busy, "inst-1", 1)  # inst-1 already runs a job
    monkeypatch.setenv("HERMES_FILES_TOKEN", server.token_for(ROOT_A, "inst-1"))
    res = files_client.run(["info", src], url=service)
    assert res["ok"] is False and res["error"]["code"] == "busy"
    monkeypatch.setenv("HERMES_FILES_TOKEN", server.token_for(ROOT_A, "inst-2"))
    assert files_client.run(["info", src], url=service)["ok"] is True
    for _ in range(100):  # inst-2's slot is given back right after the reply
        if server._busy == {"inst-1": 1}:
            break
        time.sleep(0.02)
    assert server._busy == {"inst-1": 1}


def test_load_auth_reads_root_file_and_hides_env(tmp_path, monkeypatch):
    f = tmp_path / "roots"
    f.write_text("# staging\n" + ROOT_A + "\n\n" + ROOT_B + "\n")
    monkeypatch.setenv("HERMES_FILES_ROOTS_FILE", str(f))
    monkeypatch.setenv("HERMES_FILES_ROOTS", "env-root-0123456789")
    monkeypatch.delenv("HERMES_FILES_AUTH", raising=False)
    monkeypatch.setattr(server, "AUTH", {"mode": "off", "roots": []})
    server.load_auth()
    assert server.AUTH["mode"] == "required" and len(server.AUTH["roots"]) == 3
    assert "HERMES_FILES_ROOTS" not in os.environ
    monkeypatch.setenv("HERMES_FILES_AUTH", "required")
    monkeypatch.setenv("HERMES_FILES_ROOTS_FILE", str(tmp_path / "missing"))
    with pytest.raises(SystemExit):
        server.load_auth()


def test_tenant_over_its_share_waits_for_its_own_job(service, authed, src, monkeypatch):
    authed("required")
    monkeypatch.setattr(server, "TENANT_SLOTS", 1)
    monkeypatch.setitem(server._busy, "inst-1", 1)
    threading.Timer(0.5, server._give_tenant, args=("inst-1",)).start()  # its running job finishes
    monkeypatch.setenv("HERMES_FILES_TOKEN", server.token_for(ROOT_A, "inst-1"))
    assert files_client.run(["info", src], url=service)["ok"] is True


def test_non_ascii_token_is_refused_not_crashed(authed):
    authed("required")
    for tok in ("v1.inst-1." + "é" * 64, "v1.inst-1." + "A" * 64):
        assert server.authenticate("Bearer " + tok) == (None, "malformed files token")


def test_job_scratch_stays_root_owned(tmp_path, monkeypatch):
    for d in ("in/1", "out/2", "tmp", "home"):
        (tmp_path / d).mkdir(parents=True)
    (tmp_path / "in/1/x").write_bytes(b"x")
    (tmp_path / "argv.json").write_text("[]")
    chowned: dict[str, tuple[int, int]] = {}
    monkeypatch.setattr(server.os, "chown", lambda p, u, g: chowned.__setitem__(str(p), (u, g)))
    monkeypatch.setattr(server.os, "lchown", lambda p, u, g: chowned.__setitem__(str(p), (u, g)))
    server._chown_tree(str(tmp_path), 20001)  # noqa: SLF001
    # The job cannot rename its scratch (or out/) away: the top stays root's, only the job's group may enter.
    assert chowned[str(tmp_path)] == (0, 20001) and (tmp_path.stat().st_mode & 0o777) == 0o710
    assert str(tmp_path / "argv.json") not in chowned
    for d in ("in", "out", "tmp", "home"):
        assert chowned[str(tmp_path / d)] == (20001, 20001) and ((tmp_path / d).stat().st_mode & 0o777) == 0o700
    assert chowned[str(tmp_path / "in/1/x")] == (20001, 20001)


def test_sweep_removes_only_the_jobs_leftovers(tmp_path):
    (tmp_path / "left").mkdir()
    (tmp_path / "left" / "f").write_bytes(b"x")
    (tmp_path / "file").write_bytes(b"x")
    (tmp_path / "link").symlink_to("/etc")
    server._sweep(os.getuid() + 1, (str(tmp_path),))  # noqa: SLF001
    assert len(list(tmp_path.iterdir())) == 3
    server._sweep(os.getuid(), (str(tmp_path),))  # noqa: SLF001
    assert list(tmp_path.iterdir()) == []


def test_slow_upload_is_cut_off(service, monkeypatch):
    monkeypatch.setattr(server, "UPLOAD_TIMEOUT", 0.0)
    assert _post(service, [("argv.json", json.dumps(["info", "in/1/x"]).encode()), ("in/1/x", b"x")]) == 400
