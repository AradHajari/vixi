"""Boot self-check for the model key (hermes_cloud/diag.py): names and lengths, never values."""
from pathlib import Path

from hermes_cloud.diag import model_key_report


def _proc(tmp: Path, pid: int, cmd: str, env: dict[str, str]) -> None:
    d = tmp / str(pid)
    d.mkdir(parents=True)
    (d / "cmdline").write_bytes(cmd.replace(" ", "\0").encode())
    (d / "environ").write_bytes(b"\0".join(f"{k}={v}".encode() for k, v in env.items()))


def test_reports_where_the_key_is_and_never_its_value(tmp_path):
    home, proc = tmp_path / "home", tmp_path / "proc"
    home.mkdir()
    (home / ".env").write_text("API_SERVER_KEY=abc\nHERMES_MODEL_KEY=\nOTHER=1\n")
    (home / "config.yaml").write_text("providers:\n  hermes-cloud:\n    key_env: HERMES_MODEL_KEY\n    api: https://m\nmodel:\n  provider: custom:hermes-cloud\n")
    _proc(proc, 7, "/opt/hermes/.venv/bin/python -m hermes gateway run", {"HERMES_MODEL_KEY": "sk-secretvalue123"})
    out = model_key_report(home, env={"HERMES_MODEL_KEY": "sk-secretvalue123"}, proc=proc)
    assert "agent env HERMES_MODEL_KEY: 17 chars" in out and "pid 7: 17 chars" in out
    assert "API_SERVER_KEY" in out and "HERMES_MODEL_KEY" in out and "key_env" in out and "custom:hermes-cloud" in out
    assert "sk-secretvalue123" not in out and "abc" not in out


def test_says_when_the_gateway_has_no_key(tmp_path):
    proc = tmp_path / "proc"
    _proc(proc, 9, "python -m hermes gateway run", {"PATH": "/bin"})
    out = model_key_report(tmp_path, env={}, proc=proc)
    assert "agent env HERMES_MODEL_KEY: 0 chars" in out and "pid 9: absent" in out and ".env: none" in out
