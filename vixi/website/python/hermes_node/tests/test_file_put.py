"""file.put: chunked, resumable, atomic binary upload confined to the workspaces."""

import base64
import hashlib
import json
import os
import time

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.files import PUT_CHUNK_MAX, file_put
from hermes_node.tools.paths import Workspaces

CHUNK = 512 * 1024
UID = "up_test_0001"


@pytest.fixture
def ws(workspace, tmp_path):
    (tmp_path / "outside").mkdir()
    (workspace / "evil").symlink_to(tmp_path / "outside")
    return Workspaces([str(workspace)], protected=[str(tmp_path / "home")])


def put(ws, data, path, *, name="photo.jpg", uid=UID, overwrite=None, chunk=CHUNK, start=0, sha=None, **extra):
    total = len(data)
    sha = sha or hashlib.sha256(data).hexdigest()
    off, out = start, None
    while True:
        piece = data[off:off + chunk]
        a = {"path": path, "name": name, "upload_id": uid, "offset": off, "total": total,
             "content": base64.b64encode(piece).decode(), **extra}
        if off + len(piece) == total:
            a["sha256"] = sha
        if overwrite:
            a["overwrite"] = overwrite
        out, _ = file_put(ws, a, None)
        off += len(piece)
        if out["done"]:
            return out


def parts(folder):
    return [p for p in os.listdir(folder) if p.endswith(".vixi-part")]


def test_multi_chunk_round_trip_into_folder(ws, workspace):
    data = os.urandom(1_300_000)
    out = put(ws, data, str(workspace / "out") + "/")
    final = workspace / "out" / "photo.jpg"
    assert out["path"] == str(final.resolve()) and out["bytes"] == len(data) and out["renamed"] is False
    assert final.read_bytes() == data
    assert out["sha256"] == hashlib.sha256(data).hexdigest()
    assert parts(workspace / "out") == []


def test_single_chunk_and_empty_file(ws, workspace):
    put(ws, b"abc", "a.bin")
    assert (workspace / "a.bin").read_bytes() == b"abc"
    put(ws, b"", "empty.bin", uid="up_test_0002")
    assert (workspace / "empty.bin").read_bytes() == b""


def test_existing_folder_keeps_name_and_file_path_renames(ws, workspace):
    (workspace / "d").mkdir()
    put(ws, b"1", "d")
    put(ws, b"2", "d/other.jpg", uid="up_test_0003")
    assert (workspace / "d" / "photo.jpg").read_bytes() == b"1"
    assert (workspace / "d" / "other.jpg").read_bytes() == b"2"


def test_rename_replace_fail(ws, workspace):
    put(ws, b"one", "x.bin")
    out = put(ws, b"two", "x.bin", uid="up_test_0004")
    assert out["renamed"] is True and out["path"].endswith("x 2.bin")
    assert (workspace / "x.bin").read_bytes() == b"one" and (workspace / "x 2.bin").read_bytes() == b"two"
    put(ws, b"three", "x.bin", uid="up_test_0005", overwrite="replace")
    assert (workspace / "x.bin").read_bytes() == b"three"
    with pytest.raises(ToolError) as e:
        put(ws, b"four", "x.bin", uid="up_test_0006", overwrite="fail")
    assert e.value.code == "exists"
    assert (workspace / "x.bin").read_bytes() == b"three" and parts(workspace) == []


def test_bad_base64_and_bad_sha_leave_nothing(ws, workspace):
    with pytest.raises(ToolError) as e:
        file_put(ws, {"path": "b.bin", "upload_id": UID, "offset": 0, "total": 3, "content": "!!notb64"}, None)
    assert e.value.code == "invalid_args"
    with pytest.raises(ToolError) as e:
        put(ws, b"hello", "b.bin", sha="0" * 64)
    assert e.value.code == "checksum_mismatch"
    assert not (workspace / "b.bin").exists() and parts(workspace) == []


def test_bad_sha_does_not_touch_existing_file(ws, workspace):
    (workspace / "keep.bin").write_bytes(b"precious")
    with pytest.raises(ToolError):
        put(ws, b"hello", "keep.bin", overwrite="replace", sha="f" * 64)
    assert (workspace / "keep.bin").read_bytes() == b"precious" and parts(workspace) == []


def test_offset_mismatch_reports_received_and_resumes(ws, workspace):
    data = os.urandom(CHUNK * 2 + 10)
    total, sha = len(data), hashlib.sha256(data).hexdigest()
    base = {"path": "r.bin", "upload_id": UID, "total": total}
    file_put(ws, {**base, "offset": 0, "content": base64.b64encode(data[:CHUNK]).decode()}, None)
    with pytest.raises(ToolError) as e:  # a chunk was lost: the node says where it is
        file_put(ws, {**base, "offset": CHUNK * 2, "content": base64.b64encode(data[CHUNK * 2:]).decode(), "sha256": sha}, None)
    assert e.value.code == "offset_mismatch" and json.loads(e.value.message) == {"received": CHUNK}
    put(ws, data, "r.bin", start=CHUNK)
    assert (workspace / "r.bin").read_bytes() == data


def test_restart_at_zero_truncates_stale_part(ws, workspace):
    file_put(ws, {"path": "s.bin", "upload_id": UID, "offset": 0, "total": 10, "content": base64.b64encode(b"12345").decode()}, None)
    put(ws, b"abcdefghij", "s.bin", chunk=5)
    assert (workspace / "s.bin").read_bytes() == b"abcdefghij"


def test_abort_removes_part(ws, workspace):
    file_put(ws, {"path": "z.bin", "upload_id": UID, "offset": 0, "total": 10, "content": base64.b64encode(b"12345").decode()}, None)
    assert len(parts(workspace)) == 1
    out, _ = file_put(ws, {"path": "z.bin", "upload_id": UID, "abort": True}, None)
    assert out == {"aborted": True} and parts(workspace) == []


@pytest.mark.parametrize("dest", ["../evil.bin", "/tmp/evil-vixi-put.bin", "evil/new.bin", "evil/"])
def test_escapes_refused(ws, workspace, tmp_path, dest):
    with pytest.raises(ToolError) as e:
        put(ws, b"x", dest)
    assert e.value.code == "path_outside_workspace"
    assert list((tmp_path / "outside").iterdir()) == []


def test_symlink_at_destination_not_followed(ws, workspace, tmp_path):
    target = tmp_path / "outside" / "t.bin"
    target.write_bytes(b"orig")
    (workspace / "link.bin").symlink_to(target)
    with pytest.raises(ToolError) as e:
        put(ws, b"x", "link.bin", overwrite="replace")
    assert e.value.code == "path_outside_workspace"
    assert target.read_bytes() == b"orig"


def test_protected_home_refused(workspace, tmp_path):
    home = tmp_path / "nodehome"
    home.mkdir()
    w = Workspaces([str(workspace), str(home)], protected=[str(home)])
    with pytest.raises(ToolError) as e:
        put(w, b"x", str(home / "a.bin"))
    assert e.value.code == "path_outside_workspace"


def test_limits(ws):
    with pytest.raises(ToolError) as e:
        file_put(ws, {"path": "a", "upload_id": UID, "offset": 0, "total": 2, "content": base64.b64encode(b"abc").decode()}, None)
    assert e.value.code == "invalid_args"
    big = base64.b64encode(b"\0" * (PUT_CHUNK_MAX + 1)).decode()
    with pytest.raises(ToolError) as e:
        file_put(ws, {"path": "a", "upload_id": UID, "offset": 0, "total": PUT_CHUNK_MAX + 1, "content": big}, None)
    assert e.value.code == "too_large"
    with pytest.raises(ToolError) as e:
        file_put(ws, {"path": "a", "upload_id": UID, "offset": 0, "total": 201 * 1024 * 1024, "content": ""}, None)
    assert e.value.code == "too_large"
    with pytest.raises(ToolError) as e:
        file_put(ws, {"path": "a", "upload_id": "../x", "offset": 0, "total": 0, "content": ""}, None)
    assert e.value.code == "invalid_args"


def test_stale_parts_cleaned_but_fresh_and_others_kept(ws, workspace):
    old, fresh, other = workspace / ".old.up.vixi-part", workspace / ".new.up.vixi-part", workspace / ".keep.txt"
    for p in (old, fresh, other):
        p.write_bytes(b"x")
    t = time.time() - 25 * 3600
    os.utime(old, (t, t))
    os.utime(other, (t, t))
    put(ws, b"x", "c.bin")
    assert not old.exists() and fresh.exists() and other.exists()


def test_unsafe_name_is_sanitised(ws, workspace):
    (workspace / "d").mkdir()
    put(ws, b"x", "d", name="../../etc/pass:wd")
    assert [p for p in os.listdir(workspace / "d")] == ["pass_wd"]
