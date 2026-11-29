"""runner_state: the state tarball that moves an instance between the cloud and a computer."""
from __future__ import annotations

import io
import sqlite3
import tarfile
from pathlib import Path

import pytest

from hermes_cloud import runner_state

# The "running gateway" connections _home opens. Held until the test ends, then closed: left to the garbage collector,
# one closed at a random point mid-test, and SQLite's last-close checkpoint (WAL folded into state.db, WAL deleted)
# changed the fingerprint under the test.
_gateway_dbs: list[sqlite3.Connection] = []


@pytest.fixture(autouse=True)
def _close_gateway_dbs(monkeypatch):
    monkeypatch.delenv("HERMES_CKPT_FORMAT", raising=False)
    yield
    while _gateway_dbs:
        _gateway_dbs.pop().close()


def _home(tmp: Path) -> Path:
    h = tmp / "home"
    (h / "memories").mkdir(parents=True)
    (h / "memories" / "facts.md").write_text("likes tea")
    (h / "workspaces" / "repo").mkdir(parents=True)
    (h / "workspaces" / "repo" / "big.bin").write_bytes(b"x" * 10)
    (h / ".hermes-cloud" / "dbsnap").mkdir(parents=True)
    (h / ".hermes-cloud" / "nodes.json").write_text("{}")
    (h / "config.yaml").write_text("model: x")
    (h / ".env").write_text("SECRET=1")
    (h / "gateway.lock").write_text("1")
    db = sqlite3.connect(h / "state.db")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("CREATE TABLE m (t TEXT)")
    db.execute("INSERT INTO m VALUES ('hello')")
    db.commit()   # left open: the row lives in the WAL, as with a running gateway
    _gateway_dbs.append(db)
    (h / "SOUL.md").symlink_to(h / "memories" / "facts.md")
    return h


def test_pack_moves_state_not_machine_files(tmp_path):
    h = _home(tmp_path)
    rels = {str(p) for p in runner_state.moved_entries(h)}
    assert {"memories/facts.md", "state.db", ".hermes-cloud/nodes.json"} <= rels
    assert not rels & {"config.yaml", ".env", "gateway.lock", "SOUL.md", "workspaces/repo/big.bin", "state.db-wal"}


def test_roundtrip_replaces_state_and_keeps_machine_files(tmp_path):
    src = _home(tmp_path)
    data = runner_state.pack(src, gen=3)
    dst = tmp_path / "other"
    (dst / "memories").mkdir(parents=True)
    (dst / "memories" / "stale.md").write_text("old")
    (dst / "config.yaml").write_text("mine")
    (dst / "state.db-wal").write_text("junk")
    res = runner_state.unpack(data, dst)
    assert res["gen"] == 3
    assert (dst / "memories" / "facts.md").read_text() == "likes tea"
    assert not (dst / "memories" / "stale.md").exists()           # the set is replaced as a whole
    assert (dst / ".pre-import" / "memories" / "stale.md").exists()
    assert (dst / "config.yaml").read_text() == "mine"              # per machine
    assert not (dst / "state.db-wal").exists()
    assert sqlite3.connect(dst / "state.db").execute("SELECT t FROM m").fetchall() == [("hello",)]  # WAL content included


def test_fingerprint_changes_with_state(tmp_path):
    h = _home(tmp_path)
    a = runner_state.fingerprint(h)
    (h / "workspaces" / "repo" / "new.txt").write_text("not state")
    assert runner_state.fingerprint(h) == a
    (h / "memories" / "more.md").write_text("state")
    assert runner_state.fingerprint(h) != a


def test_fingerprint_ignores_timer_files_and_the_swarm_heartbeat(tmp_path):
    """An idle computer re-uploaded its checkpoint every ~12-30 s: the cron ticker / gateway heartbeat files and the
    gateway's heartbeat row in swarm.db changed the mtime fingerprint. Those no longer count; real swarm state does."""
    import os
    import time
    from hermes_cloud.hermes_plugin import swarm_store
    h = _home(tmp_path)
    (h / "cron").mkdir()
    (h / "state").mkdir()
    store = swarm_store.Store(h / "swarm.db")
    store.heartbeat([])
    a = runner_state.fingerprint(h)
    later = time.time() + 5
    for rel in ("cron/ticker_heartbeat", "cron/ticker_last_success", "state/gateway.heartbeat"):
        (h / rel).write_text(str(later))
        os.utime(h / rel, (later, later))
    store.heartbeat(["sa_1"])
    os.utime(h / "swarm.db", (later, later))
    assert runner_state.fingerprint(h) == a
    assert "cron/ticker_heartbeat" in {p.as_posix() for p in runner_state.moved_entries(h)}   # still moves
    rid = store.ensure_run("chat")["id"]
    b = runner_state.fingerprint(h)
    assert b != a
    with store.tx() as c:   # columns written without updated_at (a rewind mark) still count
        c.execute("UPDATE runs SET rewound='x' WHERE id=?", (rid,))
    assert runner_state.fingerprint(h) != b


def test_import_rebases_the_gateway_profile_path(tmp_path):
    import json as _json
    import sqlite3 as _sq
    from hermes_cloud import runner_state as rs
    cloud = tmp_path / "cloud"
    cloud.mkdir()
    db = _sq.connect(str(cloud / "state.db"))
    db.execute("CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT)")
    db.execute("CREATE TABLE gateway_routing (scope TEXT, session_key TEXT, entry_json TEXT, updated_at REAL, PRIMARY KEY (scope, session_key))")
    receipt = {"profile_id": str(cloud), "entry": {"x": f"{cloud}/sessions/a"}}
    db.execute("INSERT INTO state_meta VALUES ('gateway.api.binding.v1.s1', ?)", (_json.dumps(receipt),))
    db.execute("INSERT INTO state_meta VALUES ('other', ?)", (_json.dumps({"p": str(cloud)}),))
    db.execute("INSERT INTO gateway_routing VALUES (?, 'k', '{}', 0)", (f"{cloud}/sessions",))
    db.commit()
    db.close()
    data = rs.pack(cloud, gen=1)
    dev = tmp_path / "device"
    out = rs.unpack(data, dev)
    assert out["rebased"] == 3
    db = _sq.connect(str(dev / "state.db"))
    r = _json.loads(db.execute("SELECT value FROM state_meta WHERE key='gateway.api.binding.v1.s1'").fetchone()[0])
    assert r["profile_id"] == str(dev.resolve()) and r["entry"]["x"] == f"{dev.resolve()}/sessions/a"
    assert _json.loads(db.execute("SELECT value FROM state_meta WHERE key='other'").fetchone()[0])["p"] == str(cloud)
    assert db.execute("SELECT scope FROM gateway_routing").fetchone()[0] == f"{dev.resolve()}/sessions"
    # the tarball itself is canonical (/opt/data), and the way back lands on the importer's home
    import io as _io, tarfile as _tf, tempfile as _tmp
    with _tmp.TemporaryDirectory() as t:
        _tf.open(fileobj=_io.BytesIO(rs.pack(dev, gen=2)), mode="r:gz").extract("state.db", t, filter="data")
        c = _sq.connect(f"{t}/state.db")
        assert _json.loads(c.execute("SELECT value FROM state_meta WHERE key='gateway.api.binding.v1.s1'").fetchone()[0])["profile_id"] == "/opt/data"
        c.close()
    back = rs.unpack(rs.pack(dev, gen=2), cloud)
    assert back["rebased"] == 3
    db2 = _sq.connect(str(cloud / "state.db"))
    assert _json.loads(db2.execute("SELECT value FROM state_meta WHERE key='gateway.api.binding.v1.s1'").fetchone()[0])["profile_id"] == str(cloud.resolve())


def test_rebase_to_a_windows_home_keeps_json_valid(tmp_path):
    """A Windows home has backslashes: state_meta (JSON) gets them escaped, message text gets forward slashes, and the
    way back finds the escaped form the Windows gateway wrote (a raw replace broke every device turn in the VM)."""
    import json as _json
    import sqlite3 as _sq
    from hermes_cloud import runner_state as rs
    win = r"C:\Users\me.PC\AppData\Roaming\Vixi\node\runtime-home"
    db = tmp_path / "state.db"
    c = _sq.connect(str(db))
    c.execute("CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT)")
    c.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, content TEXT, tool_calls TEXT)")
    c.execute("INSERT INTO state_meta VALUES ('gateway.api.binding.v1.s1', ?)", (_json.dumps({"profile_id": "/opt/data", "x": "/opt/data/sessions/a"}),))
    c.execute("INSERT INTO messages VALUES (1, 'wrote /opt/data/files/a.txt', ?)", (_json.dumps([{"path": "/opt/data/files/a.txt"}]),))
    c.commit()
    c.close()
    assert rs._rebase_db(db, ["/opt/data"], win) >= 3
    c = _sq.connect(str(db))
    r = _json.loads(c.execute("SELECT value FROM state_meta").fetchone()[0])
    assert r["profile_id"] == win and r["x"] == win + "/sessions/a"
    content, calls = c.execute("SELECT content, tool_calls FROM messages").fetchone()
    assert content == "wrote " + win.replace("\\", "/") + "/files/a.txt"
    assert _json.loads(calls)[0]["path"] == win.replace("\\", "/") + "/files/a.txt"
    # the Windows gateway's own receipt (escaped backslashes) goes back to /opt/data
    c.execute("UPDATE state_meta SET value = ?", (_json.dumps({"profile_id": win}),))
    c.commit()
    c.close()
    rs._rebase_db(db, [win], "/opt/data")
    c = _sq.connect(str(db))
    assert _json.loads(c.execute("SELECT value FROM state_meta").fetchone()[0])["profile_id"] == "/opt/data"
    assert "/opt/data/files/a.txt" in c.execute("SELECT content FROM messages").fetchone()[0]
    c.close()


def test_format2_sends_only_changed_chunks_and_round_trips(tmp_path, monkeypatch):
    import os as _os
    import sqlite3 as _sq
    from hermes_cloud import runner_state as rs
    monkeypatch.setattr(rs, "CHUNK", 4096)
    monkeypatch.setattr(rs, "LAYER_MAX", 40_000)   # several layers per upload
    a = tmp_path / "a"
    (a / "sessions").mkdir(parents=True)
    for i in range(20):
        (a / "sessions" / f"s{i}.json").write_bytes(_os.urandom(3000))
    db = _sq.connect(str(a / "state.db"))
    db.execute("CREATE TABLE t (x BLOB)")
    for _ in range(50):
        db.execute("INSERT INTO t VALUES (?)", (_os.urandom(2000),))
    db.commit()
    db.close()
    (a / "tools").mkdir()
    (a / "tools" / "bin").write_bytes(b"linux-binary")   # stays with the machine

    def upload(home, gen):
        manifest, new = rs.plan_upload(home, gen)
        store, placed, sizes = {}, {}, {}
        for i, part in enumerate(rs.split_layers(new)):
            data = rs.layer_bytes(part)
            lid = f"L{gen}-{len(new)}-{i}"
            store[lid] = data
            placed.update({c: lid for c in part})
            sizes[lid] = len(data)
        final = rs.finalize(home, manifest, placed, sizes)
        rs.save_cache(home, final)
        return final, new, store

    m1, new1, layers = upload(a, 1)
    assert len(new1) > 20 and "tools/bin" not in m1["files"]
    m2, new2, _ = upload(a, 1)
    assert new2 == {}                       # nothing changed: nothing sent
    (a / "sessions" / "s3.json").write_bytes(_os.urandom(3000))
    db = _sq.connect(str(a / "state.db"))
    db.execute("INSERT INTO t VALUES (?)", (_os.urandom(2000),))
    db.commit()
    db.close()
    m3, new3, more = upload(a, 2)
    assert 1 <= len(new3) <= 6, len(new3)   # the session file + a few db pages, not the whole state
    layers.update(more)
    b = tmp_path / "b"
    res = rs.unpack2(m3, {k: v for k, v in layers.items() if k in set(m3["chunks"].values())}, b)
    assert res["gen"] == 2
    assert (b / "sessions" / "s3.json").read_bytes() == (a / "sessions" / "s3.json").read_bytes()
    assert _sq.connect(str(b / "state.db")).execute("SELECT count(*) FROM t").fetchone()[0] == 51
    # the importer's next upload sends nothing new
    m4, new4, _ = upload(b, 2)
    assert new4 == {}


def test_format1_import_drops_the_chunk_cache(tmp_path):
    from hermes_cloud import runner_state as rs
    a = tmp_path / "a"
    (a / "sessions").mkdir(parents=True)
    (a / "sessions" / "x.json").write_text("{}")
    rs.save_cache(a, {"v": 2, "files": {}, "chunks": {"0" * 64: "L"}, "layers": {"L": 1}})
    rs.unpack(rs.pack(a, 3), a)
    assert rs.load_cache(a) == {}


def test_message_paths_under_the_home_follow_the_state(tmp_path):
    import sqlite3 as _sq
    from hermes_cloud import runner_state as rs
    dev = tmp_path / "device-home"
    dev.mkdir()
    db = _sq.connect(str(dev / "state.db"))
    db.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, content TEXT, api_content TEXT, tool_calls TEXT)")
    live = f"{dev.resolve()}/cache/delegation/live/deleg_1/transcript.jsonl"
    db.execute("INSERT INTO messages (session_id, content, tool_calls) VALUES ('s', ?, ?)", (f"Full live transcript: {live}", f'["{live}"]'))
    db.execute("INSERT INTO messages (session_id, content) VALUES ('s', ?)", (f"{dev.resolve()}-other/x stays",))
    db.commit()
    db.close()
    data = rs.pack(dev, 1)
    cloud = tmp_path / "c"
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        t.extract("state.db", cloud, filter="data")
    rows = _sq.connect(str(cloud / "state.db")).execute("SELECT content, tool_calls FROM messages ORDER BY id").fetchall()
    assert rows[0][0] == "Full live transcript: /opt/data/cache/delegation/live/deleg_1/transcript.jsonl"
    assert rows[0][1] == '["/opt/data/cache/delegation/live/deleg_1/transcript.jsonl"]'
    assert rows[1][0].endswith("-other/x stays") and "/opt/data" not in rows[1][0]
    # and back onto another computer's home on import
    other = tmp_path / "other-home"
    rs.unpack(data, other)
    got = _sq.connect(str(other / "state.db")).execute("SELECT content FROM messages WHERE id = 1").fetchone()[0]
    assert got == f"Full live transcript: {other.resolve()}/cache/delegation/live/deleg_1/transcript.jsonl"
    # the live database on the device is untouched
    assert _sq.connect(str(dev / "state.db")).execute("SELECT content FROM messages WHERE id = 1").fetchone()[0].endswith(live)


@pytest.mark.parametrize("fmt", ["1", "2"])
def test_failed_checkpoint_uploads_back_off_and_a_permanent_refusal_waits_for_a_change(tmp_path, monkeypatch, fmt):
    """Round 2b deep-audit-2: a failed upload was re-packed and re-sent every 2 s with no cap (76 MB in 2 min on a 413)."""
    import asyncio
    import time as _time

    if fmt == "2":
        monkeypatch.setenv("HERMES_CKPT_FORMAT", "2")
    home = _home(tmp_path)
    monkeypatch.setattr(runner_state.random, "uniform", lambda a, b: 1.0)
    answers: list = []

    class _Http:
        puts = 0

        async def put(self, *_a, **_k):
            self.puts += 1
            a = answers.pop(0)
            if isinstance(a, Exception):
                raise a
            return type("R", (), {"status_code": a, "text": "", "json": lambda self: {"id": f"L{self.status_code}"}})()

    http = _Http()
    ck = runner_state.Checkpointer(home, "http://control", "tok", device=True, gen=1, http=http)
    fp = runner_state.fingerprint(home)

    answers += [OSError("refused"), OSError("refused")]
    assert not asyncio.run(ck.upload("change"))
    t = _time.monotonic()
    assert not ck.may_retry(fp, t) and ck.may_retry(fp, t + 10.5)          # first retry after ~10 s ...
    assert not asyncio.run(ck.upload("change"))
    assert not ck.may_retry(fp, t + 10.5) and ck.may_retry(fp, t + 20.5)   # ... then ~20 s (doubling, capped)

    answers.append(413)                                                    # permanent: not before the state changes
    ck.retry_at = 0.0
    assert not asyncio.run(ck.upload("change"))
    assert runner_state.fingerprint(home) == fp                            # failed uploads leave the state as it was
    assert not ck.may_retry(fp, t + 10_000)
    assert ck.may_retry("another-fingerprint", t + 10_000)

    answers += [200] if fmt == "1" else [200, 200]                         # v2: one layer, then the manifest
    ck.retry_at = 0.0
    assert asyncio.run(ck.upload("force"))
    assert (ck.failures, ck.retry_at, ck.refused_fp) == (0, 0.0, None) and http.puts == (4 if fmt == "1" else 5)


def test_a_cloud_checkpoint_refused_409_backs_off_too(tmp_path, monkeypatch):
    """Review: a cloud copy refused 409 (a computer runs the agent) was re-packed and re-sent on every poll."""
    import asyncio
    import time as _time

    home = _home(tmp_path)
    monkeypatch.setattr(runner_state.random, "uniform", lambda a, b: 1.0)

    class _Http:
        async def put(self, *_a, **_k):
            return type("R", (), {"status_code": 409, "text": "runner_superseded"})()

    ck = runner_state.Checkpointer(home, "http://control", "tok", device=False, gen=None, http=_Http())
    fp = runner_state.fingerprint(home)
    assert not asyncio.run(ck.upload("change"))
    t = _time.monotonic()
    assert not ck.superseded and not ck.may_retry(fp, t) and ck.may_retry(fp, t + 10.5)   # retried later, same state


class _Resp:
    def __init__(self, code: int, body: dict | None = None) -> None:
        self.status_code, self._body, self.text = code, body or {}, ""

    def json(self) -> dict:
        return self._body


class _Http:
    def __init__(self) -> None:
        self.puts: list[str] = []

    async def put(self, url, **_kw):
        self.puts.append(url.rsplit("/", 1)[-1].split("?")[0])
        return _Resp(200, {"id": f"L{len(self.puts)}"})


def test_first_stored_checkpoint_drops_pre_import_and_an_unchanged_manifest_is_not_resent(tmp_path, monkeypatch):
    """Items 20/71: .pre-import goes once the imported state is stored. Item 62: no manifest PUT for 0 new chunks."""
    import asyncio
    import os as _os
    from hermes_cloud import runner_state as rs
    monkeypatch.setenv("HERMES_CKPT_FORMAT", "2")
    h = tmp_path / "h"
    (h / "memories").mkdir(parents=True)
    (h / "memories" / "a.md").write_bytes(_os.urandom(4000))   # incompressible: no compaction rebuild
    (h / ".pre-import" / "state.db").parent.mkdir(parents=True)
    (h / ".pre-import" / "state.db").write_text("old account")
    http = _Http()
    cp = rs.Checkpointer(h, "https://api", "tok", device=True, gen=1, http=http)
    assert asyncio.run(cp.upload("change"))
    assert not (h / ".pre-import").exists()
    assert http.puts == ["layer", "manifest"]
    # the fingerprint changes (mtime) but the content and manifest do not: no PUT at all
    st = (h / "memories" / "a.md").stat()
    _os.utime(h / "memories" / "a.md", ns=(st.st_atime_ns, st.st_mtime_ns))
    cp.uploaded_fp = "stale"
    assert asyncio.run(cp.upload("change"))
    assert http.puts == ["layer", "manifest"]
    (h / "memories" / "a.md").write_bytes(_os.urandom(4000))
    assert asyncio.run(cp.upload("change"))
    assert http.puts == ["layer", "manifest", "layer", "manifest"]


def test_import_of_another_instances_checkpoint_keeps_no_backup(tmp_path, monkeypatch):
    from hermes_cloud import runner_state as rs
    a = tmp_path / "a"
    (a / "memories").mkdir(parents=True)
    (a / "memories" / "new.md").write_text("new account")
    monkeypatch.setenv("HERMES_INSTANCE_ID", "inst-new")
    manifest, new = rs.plan_upload(a)
    final = rs.finalize(a, manifest, {c: "L" for c in new}, {"L": 1})
    layer = {"L": rs.layer_bytes(new)}
    b = tmp_path / "b"
    (b / "memories").mkdir(parents=True)
    (b / "memories" / "old.md").write_text("old account")
    rs.save_cache(b, {"v": 2, "files": {}, "chunks": {}, "layers": {}, "instance": "inst-old"})
    rs.unpack2(final, layer, b)
    assert (b / "memories" / "new.md").read_text() == "new account"
    assert not (b / ".pre-import").exists()
    # same instance: the backup is kept until the first checkpoint
    (b / "memories" / "extra.md").write_text("local")
    rs.unpack2(final, layer, b)
    assert (b / ".pre-import" / "memories" / "extra.md").exists()
