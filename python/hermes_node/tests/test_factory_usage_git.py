import json
import subprocess
import time
from pathlib import Path

import pytest

from hermes_node import git_ops, usage_meter as um


def test_claude_logs_dedupe_and_windows(tmp_path):
    now = time.time()
    d = tmp_path / "proj"; d.mkdir()
    ts = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 60))
    line = lambda out: json.dumps({"type": "assistant", "timestamp": ts, "cwd": "/w/a", "sessionId": "s1", "requestId": "r1",
                                   "message": {"id": "m1", "model": "x", "usage": {"input_tokens": 5, "output_tokens": out, "cache_read_input_tokens": 7, "cache_creation_input_tokens": 3}}})
    (d / "s.jsonl").write_text(line(1) + "\n" + line(9) + "\n")   # streamed duplicate: the last one wins
    e = um._claude_entries(tmp_path, now - 3600)
    assert len(e) == 1 and list(e.values())[0]["u"]["output_tokens"] == 9


def test_counted_and_byok(tmp_path, monkeypatch):
    monkeypatch.setenv("VIXI_USAGE_LEDGER", str(tmp_path / "l.jsonl"))
    um.record("opencode", {"input_tokens": 10, "output_tokens": 2, "cost_usd": None}, "/p", key_label="k1")
    b = um.byok()
    assert b[0]["agent"] == "byok:k1" and b[0]["tokens"]["day"]["input"] == 10 and b[0]["tokens"]["day"]["costUsd"] is None


def _repo(tmp_path):
    r = tmp_path / "r"; r.mkdir()
    for a in (["init", "-b", "main"], ["config", "user.email", "a@b.c"], ["config", "user.name", "t"]):
        subprocess.run(["git", "-C", str(r), *a], check=True, capture_output=True)
    return str(r)


def test_git_branch_commit_status_and_no_creds_in_remote(tmp_path):
    r = _repo(tmp_path)
    (Path(r) / "a.txt").write_text("x")
    assert git_ops.commit(r, "first")["branch"] == "main"
    assert git_ops.branch(r, "feat/x")["branch"] == "feat/x"
    (Path(r) / "b.txt").write_text("y")
    assert git_ops.status(r)["dirty"] == 1
    with pytest.raises(git_ops.GitError):
        git_ops.commit(r, "")
    with pytest.raises(git_ops.GitError):
        git_ops.branch(r, "--bad")
    assert git_ops._strip("https://tok@github.com/o/r.git") == "https://github.com/o/r.git"
    with pytest.raises(git_ops.GitError):
        git_ops.push(r, "t")   # no remote: refuses, never forces


def test_cache_only_claude_read_never_probes_and_warm_async_fills_the_cache(monkeypatch):
    import time
    from hermes_node import usage_meter as U
    monkeypatch.setattr(U, "_which", lambda n: "/bin/claude")
    calls = []
    monkeypatch.setattr(U, "_claude_limits", lambda exe, now: calls.append(1) or [{"id": "7d", "usedFraction": 0.85}])
    U._PROBE_CACHE.pop("claude", None)
    U._WARMING["on"] = False
    U.warm_async()
    for _ in range(50):
        if calls:
            break
        time.sleep(0.05)
    assert calls == [1]
    # a cache-only read with a STALE cache must not call the probe itself
    monkeypatch.setattr(U, "_run", lambda *a, **k: "{}")
    U._PROBE_CACHE["claude"] = (time.time() - 99999, [{"id": "7d", "usedFraction": 0.85}])
    n = len(calls)
    m = U.claude_code(probe=False)
    assert len(calls) == n and m["windows"][0]["usedFraction"] == 0.85
