"""Security audit 2026-11-11: secrets reach the agent and the gateway on a descriptor (never .env or /proc environ), the
approval mode is pinned in upstream's managed layer, state files are signed, restic runs without a shell wrapper."""
import base64
import importlib.util
import json
import os
import stat
import sys
import types
from importlib.machinery import SourceFileLoader
from pathlib import Path

import pytest

from hermes_cloud import backup, permissions, signed_state
from hermes_cloud.answer_timer import TimerSettings
from hermes_cloud.config import Settings, load_fd_secrets
from hermes_cloud.permissions import PermissionSync, pin_managed

ROOTFS = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "rootfs"


def _load(path: Path, name: str):
    spec = importlib.util.spec_from_loader(name, SourceFileLoader(name, str(path)))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ---------------------------------------------------------------- secrets on a descriptor
def _pipe(data: bytes) -> int:
    r, w = os.pipe()
    os.write(w, data)
    os.close(w)
    return r


def test_fd_secrets_land_in_the_env_and_the_fd_is_closed():
    body = b"".join(n.encode() + b" " + base64.b64encode(v) + b"\n" for n, v in (
        (b"HERMES_INSTANCE_TOKEN".decode(), b"tok-123\n"), ("RESTIC_PASSWORD", b"multi\nline"), ("bad name", b"x"), ("EMPTY", b"")))
    fd = _pipe(body + b"GARBAGE not-base64!\n")
    env = {"HERMES_CLOUD_SECRETS_FD": str(fd), "KEEP": "1"}
    assert load_fd_secrets(env) == 3
    assert env == {"KEEP": "1", "HERMES_INSTANCE_TOKEN": "tok-123", "RESTIC_PASSWORD": "multi\nline", "EMPTY": ""}
    with pytest.raises(OSError):
        os.fstat(fd)
    assert load_fd_secrets({}) == 0 and load_fd_secrets({"HERMES_CLOUD_SECRETS_FD": "nope"}) == 0


def test_the_agent_run_script_feeds_the_same_format(tmp_path):
    """The shell side of the format (base64 lines from the secrets dir), run with the real script's loop."""
    import subprocess
    d = tmp_path / "secrets"
    d.mkdir()
    (d / "HERMES_INSTANCE_TOKEN").write_text("tok-abc")
    (d / "AWS_SECRET_ACCESS_KEY").write_text("s3/+key==\n")
    run = (ROOTFS / "etc/s6-overlay/s6-rc.d/hermes-cloud-agent/run").read_text()
    loop = run[run.index("$(for f in"):run.index("EOF_SECRETS\n    export")]
    b64 = "base64 -w0" if subprocess.run("echo x | base64 -w0", shell=True, capture_output=True).returncode == 0 else "base64"
    out = subprocess.run(["sh", "-c", f'S="{d}"; cat <<EOF_SECRETS\n{loop.replace("base64 -w0", b64)}EOF_SECRETS\n'],
                         capture_output=True, text=True, check=True).stdout
    env = {"HERMES_CLOUD_SECRETS_FD": str(_pipe(out.encode()))}
    assert load_fd_secrets(env) == 2
    assert env == {"HERMES_INSTANCE_TOKEN": "tok-abc", "AWS_SECRET_ACCESS_KEY": "s3/+key=="}


def test_the_api_key_no_longer_comes_from_a_file_the_terminal_can_plant(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_CLOUD_API_SERVER_KEY", "k" * 32)
    (tmp_path / ".env").write_text("API_SERVER_KEY=planted-by-the-terminal\n")
    assert Settings.from_env().local_api_key() == "k" * 32
    init = (ROOTFS / "etc/cont-init.d/010-vixi").read_text()
    assert "sed -i '/^API_SERVER_KEY=/d'" in init and 'rm -f "$CE/API_SERVER_KEY"' in init
    assert ">> \"$HERMES_HOME/.env\"" not in init                      # the key is never written to .env again
    assert 'chown root:hermes "$RUN"; chmod 1770 "$RUN"' in init       # the secrets dir cannot be swapped by hermes


# ---------------------------------------------------------------- the gateway launcher
@pytest.fixture
def launcher():
    return _load(ROOTFS / "opt/hermes-cloud/hermes", "vixi_gateway_launcher")


def test_launcher_reads_the_key_once_and_refuses_a_short_one(launcher):
    fd = _pipe(b"k" * 40 + b"\n")
    env = {"VIXI_GATEWAY_KEY_FD": str(fd)}
    assert launcher.read_key(env) == "k" * 40 and env == {}
    with pytest.raises(OSError):
        os.fstat(fd)
    assert launcher.read_key({"VIXI_GATEWAY_KEY_FD": str(_pipe(b"short"))}) == ""
    assert launcher.read_key({}) == ""


def test_launcher_pins_the_key_on_the_adapter_whatever_env_and_config_say(launcher, tmp_path, monkeypatch):
    """A key planted in .env / config.yaml reaches upstream through its own config loading; the adapter built after
    that still authenticates with the root-only key."""
    pkg = tmp_path / "gateway" / "platforms"
    pkg.mkdir(parents=True)
    (tmp_path / "gateway" / "__init__.py").write_text("")
    (pkg / "__init__.py").write_text("")
    (pkg / "api_server.py").write_text(
        "import os\n"
        "class APIServerAdapter:\n"
        "    def __init__(self, extra=None):\n"
        "        self._api_key = (extra or {}).get('key', os.environ.get('API_SERVER_KEY', ''))\n")
    monkeypatch.syspath_prepend(str(tmp_path))
    for m in [m for m in sys.modules if m == "gateway" or m.startswith("gateway.")]:
        monkeypatch.delitem(sys.modules, m)
    hook = launcher.PinOnImport("real-key-0123456789")
    sys.meta_path.insert(0, hook)
    try:
        monkeypatch.setenv("API_SERVER_KEY", "planted-in-dotenv-1234")
        from gateway.platforms import api_server  # noqa: PLC0415
        assert hook not in sys.meta_path
        assert api_server.APIServerAdapter()._api_key == "real-key-0123456789"
        assert api_server.APIServerAdapter({"key": "planted-in-config-yaml"})._api_key == "real-key-0123456789"
    finally:
        if hook in sys.meta_path:
            sys.meta_path.remove(hook)
        for m in [m for m in sys.modules if m == "gateway" or m.startswith("gateway.")]:
            sys.modules.pop(m, None)


def test_launcher_keeps_upstreams_process_name_and_the_run_script_uses_it(launcher):
    run = (ROOTFS / "etc/s6-overlay/s6-rc.d/gateway/run").read_text()
    assert "/opt/hermes/.venv/bin/python -P /opt/hermes-cloud/hermes gateway run --replace" in run
    assert "export PYTHONPATH=/opt/hermes" in run and "exec 3<\"$KEY\"" in run and "export API_SERVER_KEY" not in run
    assert launcher.pin(types.ModuleType("empty"), "k") is False


def test_launcher_main_runs_upstreams_entry_point_like_the_shim(launcher, tmp_path, monkeypatch):
    (tmp_path / "hermes_cli").mkdir()
    (tmp_path / "hermes_cli" / "__init__.py").write_text("")
    (tmp_path / "hermes_cli" / "main.py").write_text(
        "import os, sys\n"
        "def main():\n"
        "    print('ARGV', sys.argv, os.environ.get('API_SERVER_KEY'), 'VIXI_GATEWAY_KEY_FD' in os.environ)\n"
        "    return 7\n")
    import subprocess
    r, w = os.pipe()
    os.write(w, b"k" * 32)
    os.close(w)
    p = subprocess.run([sys.executable, "-P", str(ROOTFS / "opt/hermes-cloud/hermes"), "gateway", "run", "--replace"],
                       env={**os.environ, "PYTHONPATH": str(tmp_path), "VIXI_GATEWAY_KEY_FD": str(r)}, pass_fds=(r,),
                       capture_output=True, text=True)
    os.close(r)
    assert p.returncode == 7, p.stderr
    assert f"ARGV ['hermes', 'gateway', 'run', '--replace'] {'k' * 32} False" in p.stdout


# ---------------------------------------------------------------- approvals pinned in the managed layer
def test_boot_pin_and_mode_changes_through_the_root_opened_descriptor(tmp_path):
    ac = _load(ROOTFS / "opt/hermes-cloud/approval_config.py", "approval_config_under_test")
    assert permissions.UPSTREAM_MODES == ac.MODES and permissions.MANAGED_SIZE == ac.MANAGED_SIZE
    f = tmp_path / "config.yaml"
    f.write_bytes(b"")
    fd = os.open(f, os.O_RDWR)
    try:
        assert ac.pin_boot({"HERMES_CLOUD_MANAGED_FD": str(fd), "HERMES_APPROVAL_MODE": "manual"})
        doc = json.loads(f.read_text())
        assert doc == {"approvals": {"deny": ac.ALWAYS_DENY, "mode": "manual"}} and f.stat().st_size == ac.MANAGED_SIZE
        pin_managed(fd, "auto")
        doc = json.loads(f.read_text())
        assert doc["approvals"]["mode"] == "off" and doc["approvals"]["deny"] == ac.ALWAYS_DENY   # the floors stay
        assert f.stat().st_size == ac.MANAGED_SIZE
        f.write_bytes(b"not json")
        pin_managed(fd, "smart")
        assert json.loads(f.read_text()) == {"approvals": {"mode": "smart"}}
    finally:
        os.close(fd)
    assert ac.pin_boot({}) is False
    assert "deny" in json.loads(ac.managed_doc(None)) ["approvals"] and "mode" not in json.loads(ac.managed_doc(""))["approvals"]


async def test_sync_pins_the_seeded_mode_and_every_change(tmp_path):
    pinned, runs, mode = [], [], ["auto"]
    (tmp_path / "boot.json").write_text(json.dumps({"approvalMode": "auto"}))

    async def fetch():
        return 200, {"approvalMode": mode[0]}

    async def run(cmd, stdin, timeout):
        runs.append(cmd)
        return 0, "ok"
    p = PermissionSync(fetch=fetch, run=run, config_cmd=["cfg"], boot_applied=tmp_path / "boot.json", pin=pinned.append)
    assert await p.sync_once() == "auto" and pinned == ["auto"] and runs == []   # boot already applied it: pin only
    await p.sync_once()
    assert pinned == ["auto"]
    mode[0] = "manual"
    assert await p.sync_once() == "manual" and pinned == ["auto", "manual"] and len(runs) == 1


# ---------------------------------------------------------------- signed state files
def test_per_chat_modes_and_timer_settings_cannot_be_forged(tmp_path):
    key = "k" * 32

    async def nop(*a):
        return 200, {}
    f = tmp_path / "approval_overrides.json"
    p = PermissionSync(fetch=nop, run=nop, config_cmd=[], state_file=f, state_key=key)
    p.set_session("chat1", "manual")
    assert PermissionSync(fetch=nop, run=nop, config_cmd=[], state_file=f, state_key=key).overrides == {"chat1": "manual"}
    # the terminal rewrites the file: plain JSON, or the signed envelope with other data, or a MAC of another file
    signed = json.loads(f.read_text())
    for forged in (json.dumps({"chat1": "auto"}), json.dumps({**signed, "data": {"chat1": "auto"}}),
                   signed_state.dumps({"chat1": "auto"}, key, "answer_timer"), signed_state.dumps({"chat1": "auto"}, "other-key", "approval_overrides")):
        f.write_text(forged)
        assert PermissionSync(fetch=nop, run=nop, config_cmd=[], state_file=f, state_key=key).overrides == {}, forged

    t = tmp_path / "answer_timer.json"
    ts = TimerSettings(t, key=key)
    ts.update({"enabled": False})
    assert TimerSettings(t, key=key).effective(None)["enabled"] is False
    t.write_text(json.dumps({"enabled": True, "seconds": 5, "sessions": {"s": {"seconds": 5}}}))
    again = TimerSettings(t, key=key)
    assert again.data == {"enabled": True, "seconds": again.data["seconds"], "sessions": {}} and again.data["seconds"] != 5
    # without a key (tests, dev) files are plain JSON as before, and a signed file still reads
    plain = tmp_path / "plain.json"
    PermissionSync(fetch=nop, run=nop, config_cmd=[], state_file=plain).set_session("c", "auto")
    assert json.loads(plain.read_text()) == {"c": "auto"}
    assert PermissionSync(fetch=nop, run=nop, config_cmd=[], state_file=f.with_name("x.json")).overrides == {}
    assert signed_state.loads(signed_state.dumps({"a": 1}, key, "n"), "", "n") == {"a": 1}


# ---------------------------------------------------------------- backup without a shell wrapper
async def test_backup_runs_restic_directly_with_the_same_steps(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / ".hermes-cloud").mkdir(parents=True)
    logf = tmp_path / "calls.log"
    restic = tmp_path / "restic"
    restic.write_text(f'#!/bin/sh\nprintf "%s|%s|%s\\n" "$*" "$AWS_SECRET_ACCESS_KEY" "$RESTIC_CACHE_DIR" >> "{logf}"\n'
                      'case "$1" in backup) for a in "$@"; do p="$a"; [ "$prev" = --exclude-file ] && cat "$a" > "' + str(tmp_path / "excl") + '"; prev="$a"; done; echo \'{"message_type":"summary"}\';; esac\n'
                      '[ "$1" = cat ] && exit 1\nexit 0\n')
    restic.chmod(restic.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setattr(backup, "snapshot_dbs", lambda h, d: {"state.db": "ok", "x/broken.db": "error"})
    env = {"PATH": os.environ["PATH"], "RESTIC_REPOSITORY": "s3:https://r2.example/bucket/users/i1", "RESTIC_PASSWORD": "pw",
           "AWS_SECRET_ACCESS_KEY": "s3secret", "HERMES_INSTANCE_ID": "inst_1"}
    code, tail = await backup.run(home, "nightly", env, str(restic))
    calls = [line.split("|") for line in logf.read_text().splitlines()]
    assert code == 0 and "summary" in tail
    assert [c[0].split()[0] for c in calls] == ["cat", "init", "backup", "forget"]          # probe, init, snapshot, retention
    assert all(c[1] == "s3secret" and c[2] == "/tmp/restic-cache" for c in calls)            # creds straight to restic
    b = calls[2][0]
    assert f"backup {home} --host inst_1 --tag hermes-cloud --tag nightly --exclude-file" in b and "--one-file-system --no-scan --json" in b
    assert "--keep-last 10 --keep-daily 14 --keep-weekly 8 --keep-monthly 6" in calls[3][0]
    excl = (tmp_path / "excl").read_text().splitlines()
    assert f"{home}/state.db" in excl and f"{home}/state.db-wal" in excl and f"{home}/x/broken.db" not in excl
    assert f"{home}/.vixi-root" in excl and f"{home}/logs" in excl
    assert (home / ".hermes-cloud" / "restic-repo").read_text() == env["RESTIC_REPOSITORY"] and not (home / ".hermes-cloud" / "dbsnap").exists()
    logf.write_text("")
    code, _ = await backup.run(home, "flush", env, str(restic))
    assert [c.split()[0] for c in logf.read_text().splitlines()] == ["backup"] and code == 0  # repo known: no probe; no retention
    script = (ROOTFS / "usr/local/bin/hermes-backup").read_text()
    for e in backup.EXCLUDES:
        assert f"$HERMES_HOME/{e}\n" in script, e                                            # the two stay in step


def test_no_shell_step_exports_a_secret_any_more():
    run = (ROOTFS / "etc/s6-overlay/s6-rc.d/hermes-cloud-agent/run").read_text()
    assert 'export "$n=$v"' not in run and "HERMES_CLOUD_SECRETS_FD=3" in run and "HERMES_CLOUD_MANAGED_FD=4" in run


async def test_backup_env_uses_scoped_credentials_and_never_the_agent_secrets(tmp_path, monkeypatch):
    """Gateways #1: restic's (terminal-readable) environment holds only control-minted, prefix-scoped credentials."""
    from hermes_cloud.agent import Agent
    for k, v in {"HERMES_BACKUP": "1", "HERMES_INSTANCE_ID": "inst_1", "HERMES_INSTANCE_TOKEN": "itok",
                 "HERMES_CLOUD_API_SERVER_KEY": "apikey", "AWS_SECRET_ACCESS_KEY": "bucketwide",
                 "RESTIC_REPOSITORY": "s3:old", "TELEGRAM_API_HASH": "tg"}.items():
        monkeypatch.setenv(k, v)
    asked = []

    async def proxy(method, path, body=None, timeout=15.0):
        asked.append((method, path))
        return 200, {"repository": "s3:https://e/b/users/inst_1", "password": "pw", "accessKeyId": "tak",
                     "secretAccessKey": "tsk", "sessionToken": "tst", "expiresAt": "x"}

    fake = types.SimpleNamespace(control_proxy=proxy, s=types.SimpleNamespace(hermes_home=tmp_path))
    env = await Agent.backup_env(fake)
    assert asked == [("GET", "/internal/instance/backup-credentials")]
    assert env["RESTIC_REPOSITORY"] == "s3:https://e/b/users/inst_1" and env["AWS_SECRET_ACCESS_KEY"] == "tsk"
    assert env["AWS_SESSION_TOKEN"] == "tst" and env["RESTIC_PASSWORD"] == "pw" and env["HERMES_INSTANCE_ID"] == "inst_1"
    for secret in ("itok", "apikey", "bucketwide", "tg"):
        assert secret not in env.values()

    async def down(method, path, body=None, timeout=15.0):
        return 502, None
    assert await Agent.backup_env(types.SimpleNamespace(control_proxy=down, s=fake.s)) is None


def test_launcher_stashes_the_swarm_control_key_the_plugin_reads(launcher, monkeypatch):
    """The gateway's swarm control key is derived from the API key exactly as the sidecar derives it, and lives on an
    in-memory module (a planted .env line can override os.environ, not this)."""
    from hermes_cloud.hermes_plugin import swarm, swarm_store
    monkeypatch.setitem(sys.modules, "vixi_gateway_secret", None)   # restored (removed) after the test
    got = launcher.stash_control_key("k" * 40)
    assert launcher.CONTROL_KEY_INFO == swarm_store.CONTROL_KEY_INFO
    assert got == swarm_store.control_key_from("k" * 40) == swarm.gateway_control_key()
