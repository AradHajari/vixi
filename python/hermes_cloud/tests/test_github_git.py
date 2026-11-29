"""github_git: the token reaches only the git subprocess env, never argv or the result; push is gated (docs/CODING.md)."""
import json
import subprocess

from hermes_cloud.hermes_plugin import approvals, github_git


def test_repo_parse():
    for s in ("octo/hello", "https://github.com/octo/hello", "https://github.com/octo/hello.git", "git@github.com:octo/hello.git"):
        m = github_git._REPO.match(s)
        assert m and m.groups() == ("octo", "hello"), s
    assert not github_git._REPO.match("https://evil.com/octo/hello")


def test_token_only_in_env_and_scrubbed(monkeypatch, tmp_path):
    runs = []

    def fake_run(argv, cwd=None, env=None, capture_output=True, timeout=0):
        runs.append((argv, env))
        return subprocess.CompletedProcess(argv, 0, stdout=b"cloned with ghp_SECRET\n", stderr=b"")
    monkeypatch.setattr(github_git.subprocess, "run", fake_run)
    monkeypatch.setattr(github_git, "_token", lambda: ("ghp_SECRET", None))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    out = json.loads(github_git.handle({"action": "clone", "repo": "octo/hello"}))
    assert out["ok"] and "ghp_SECRET" not in json.dumps(out) and "***" in out["output"]
    assert not any("ghp_SECRET" in a for argv, _ in runs for a in argv)
    (clone, env), rest = runs[0], runs[1:]
    assert "clone" in clone and "--no-checkout" in clone and "--filter=blob:none" not in clone
    assert env["GIT_CONFIG_KEY_0"] == "http.https://github.com/.extraheader" and "basic " in env["GIT_CONFIG_VALUE_0"]
    # nothing of the user's or the repo's config can run a program or reroute the connection while the token is there
    assert env["GIT_CONFIG_GLOBAL"] == "/dev/null" and env["GIT_CONFIG_NOSYSTEM"] == "1"
    pairs = [clone[i + 1] for i, a in enumerate(clone) if a == "-c"]
    for want in ("core.hooksPath=/dev/null", "core.fsmonitor=false", "credential.helper=", "protocol.allow=never",
                 "protocol.https.allow=always", "http.sslVerify=true", "http.proxy=", "core.sshCommand=false"):
        assert want in pairs, want
    # the checkout (which can run the repo's filter programs) is plain git: no token anywhere in its environment
    assert rest and any("reset" in argv for argv, _ in rest)
    for argv, e in rest:
        assert "-c" not in argv and not any("SECRET" in v or "basic " in v for v in e.values()), argv


def _repo(tmp_path, url="https://github.com/octo/hello.git"):
    repo = tmp_path / "workspaces" / "hello"
    repo.mkdir(parents=True)
    for args in (["init", "-q"], ["remote", "add", "origin", url]):
        subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)
    return repo


def test_pull_fetches_with_the_token_and_merges_without_it(monkeypatch, tmp_path):
    repo = _repo(tmp_path)
    real, net = subprocess.run, []

    def run(argv, **k):
        if any(a in argv for a in ("fetch", "push", "merge")):
            net.append((argv, k["env"]))
            return subprocess.CompletedProcess(argv, 0, stdout=b"ok", stderr=b"")
        return real(argv, **k)
    monkeypatch.setattr(github_git.subprocess, "run", run)
    monkeypatch.setattr(github_git, "_token", lambda: ("ghp_SECRET", None))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    assert json.loads(github_git.handle({"action": "pull", "path": str(repo)}))["ok"]
    (fetch, fenv), (merge, menv) = net
    assert "fetch" in fetch and "GIT_CONFIG_VALUE_0" in fenv
    assert merge[-3:] == ["merge", "--ff-only", "@{upstream}"] and "GIT_CONFIG_VALUE_0" not in menv


def test_repo_config_that_could_leak_the_token_is_refused(monkeypatch, tmp_path):
    monkeypatch.setattr(github_git, "_token", lambda: ("ghp_SECRET", None))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    for i, (key, val) in enumerate((("http.https://github.com/octo.sslVerify", "false"), ("remote.origin.vcs", "evil"),
                                    ("remote.origin.pushurl", "ext::sh -c id"), ("url.https://evil.example/.insteadOf", "https://github.com/"),
                                    ("include.path", "nope.inc"), ("credential.helper", "!cat"), ("http.proxy", "http://evil:1"))):
        repo = _repo(tmp_path / str(i))
        subprocess.run(["git", "config", "--local", key, val], cwd=repo, check=True)
        called = []
        real = subprocess.run
        monkeypatch.setattr(github_git.subprocess, "run", lambda argv, _c=called, _r=real, **k: (
            _c.append(argv) if "GIT_CONFIG_VALUE_0" in k.get("env", {}) else None) or _r(argv, **k))
        out = json.loads(github_git.handle({"action": "push", "path": str(repo), "branch": "main"}))
        assert not out["ok"] and key.lower().split(".")[0] in out["error"]["message"].lower(), (key, out)
        assert not called, key   # git never ran with the token
        monkeypatch.setattr(github_git.subprocess, "run", real)


def test_a_filter_or_lfs_config_is_not_refused(tmp_path, monkeypatch):
    repo = _repo(tmp_path)
    subprocess.run(["git", "config", "--local", "filter.lfs.smudge", "git-lfs smudge -- %f"], cwd=repo, check=True)
    assert github_git._origin_ok(repo) is None
    assert github_git._origin_ok(_repo(tmp_path / "b", "https://gitlab.com/a/b.git")).startswith("origin is")


def test_denied_maps_to_allow_card(monkeypatch, tmp_path):
    monkeypatch.setattr(github_git, "_token", lambda: ("gho_tok123", None))
    monkeypatch.setattr(github_git.subprocess, "run", lambda argv, **k: subprocess.CompletedProcess(
        argv, 128, stdout=b"", stderr=b"remote: Repository not found.\nfatal: repository not found"))
    import hermes_cloud.hermes_plugin.connected as connected
    monkeypatch.setattr(connected, "_ask", lambda *a, **k: {})
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    out = json.loads(github_git.handle({"action": "clone", "repo": "octo/private"}))
    assert out["error"]["code"] == "needs_access" and out["error"]["access"] == "github_repos"


def test_push_is_gated_clone_is_not(monkeypatch):
    calls = []
    monkeypatch.setattr(approvals, "_node_gate", lambda t, s, a: calls.append(a.get("action")) or {"action": "ask"})
    approvals._pre_tool_call("github_git", "s", {"action": "push", "path": "x"})
    approvals._pre_tool_call("github_git", "s", {"action": "clone", "repo": "a/b"})
    assert calls == ["push"]
