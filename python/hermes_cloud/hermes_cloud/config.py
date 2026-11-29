"""Runtime settings, all from the environment (never hard-coded hostnames; see docs/API.md)."""
from __future__ import annotations

import base64
import os
import re
from dataclasses import dataclass, field
from pathlib import Path


def _read_secret(name: str) -> str:
    """Value of ``name`` from the env, else from ``${name}_FILE`` (cont-init moves secrets there)."""
    val = os.environ.get(name, "").strip()
    if val:
        return val
    path = os.environ.get(f"{name}_FILE", "").strip()
    if path:
        try:
            return Path(path).read_text(encoding="utf-8").strip()
        except OSError:
            return ""
    return ""


def load_fd_secrets(env=None) -> int:
    """Secrets from the descriptor the s6 run script opened as root (``HERMES_CLOUD_SECRETS_FD``; ``NAME base64``
    lines) into ``env``; returns how many. Called after ``harden_process``: a value set after exec is not in
    /proc/<pid>/environ, and an exported one would be readable there by same-uid processes until the hardening."""
    env = os.environ if env is None else env
    try:
        fd = int(env.pop("HERMES_CLOUD_SECRETS_FD", ""))
    except ValueError:
        return 0
    try:
        if os.name == "nt":  # Windows: an inherited handle, not a descriptor (hermes_node runner.secret_pipe)
            import msvcrt  # noqa: PLC0415
            fd = msvcrt.open_osfhandle(fd, os.O_RDONLY)
        with os.fdopen(fd, "rb") as f:
            text = f.read(1 << 20).decode("ascii", "replace")
    except OSError:
        return 0
    n = 0
    for line in text.splitlines():
        name, _, b64 = line.partition(" ")
        if not re.fullmatch(r"[A-Z][A-Z0-9_]*", name):
            continue
        try:
            env[name] = base64.b64decode(b64, validate=True).decode("utf-8").rstrip("\n")  # like $(cat file)
        except ValueError:
            continue
        n += 1
    return n


def read_dotenv_value(path: Path, key: str) -> str:
    """Minimal .env reader for one key (Hermes' own .env, e.g. API_SERVER_KEY)."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return ""
    found = ""
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        if k.strip().removeprefix("export ").strip() != key:
            continue
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        found = v  # last assignment wins, like a shell
    return found


def http_to_ws(url: str) -> str:
    url = url.rstrip("/")
    if url.startswith("https://"):
        return "wss://" + url[len("https://"):]
    if url.startswith("http://"):
        return "ws://" + url[len("http://"):]
    return url


# Where the runtime lives. The image keeps the defaults; the desktop runtime pack (docs/perf/on-device-offload.md) runs
# the same payload from its own folder and sets these.
AGENT_ROOT = os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes")
CLOUD_ROOT = os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud")
RUN_DIR = os.environ.get("HERMES_CLOUD_RUN_DIR", "/run/hermes-cloud")
AGENT_PY = f"{AGENT_ROOT}/.venv/bin/python"


@dataclass
class Settings:
    edge_url: str = ""
    api_url: str = ""
    instance_token: str = ""
    instance_id: str = ""
    hermes_home: Path = field(default_factory=lambda: Path("/opt/data"))
    api_host: str = "127.0.0.1"
    api_port: int = 8642
    api_key: str = ""
    socket_path: Path = field(default_factory=lambda: Path(f"{RUN_DIR}/agent.sock"))
    report_interval: float = 60.0
    poll_interval: float = 5.0
    ping_interval: float = 15.0
    backup_on_stop: bool = True
    backup_hour_utc: int = 3
    backup_cmd: str = "hermes-backup"
    node_bin: str = "/usr/local/bin/node"
    whatsapp_bridge: str = f"{CLOUD_ROOT}/whatsapp-bridge/bridge.js"
    whatsapp_config_cmd: list[str] = field(default_factory=lambda: [AGENT_PY, f"{CLOUD_ROOT}/whatsapp_config.py"])
    gateway_restart_cmd: list[str] = field(default_factory=lambda: [f"{AGENT_ROOT}/.venv/bin/hermes", "gateway", "restart"])
    approval_config_cmd: list[str] = field(default_factory=lambda: [AGENT_PY, f"{CLOUD_ROOT}/approval_config.py"])
    model_config_cmd: list[str] = field(default_factory=lambda: [AGENT_PY, f"{CLOUD_ROOT}/model_config.py"])
    tz_config_cmd: list[str] = field(default_factory=lambda: [AGENT_PY, f"{CLOUD_ROOT}/tz_config.py"])
    compact_config_cmd: list[str] = field(default_factory=lambda: [AGENT_PY, f"{CLOUD_ROOT}/compact_config.py"])
    telegram_config_cmd: list[str] = field(default_factory=lambda: [AGENT_PY, f"{CLOUD_ROOT}/telegram_config.py"])
    vault_sync_cmd: list[str] = field(default_factory=lambda: [AGENT_PY, f"{CLOUD_ROOT}/vault_sync.py"])
    # Upstream APIs the sidecar cannot import (skill locks, prompt refresh): upstream_ops.py in Hermes' venv.
    upstream_ops_cmd: list[str] = field(default_factory=lambda: [AGENT_PY, f"{CLOUD_ROOT}/upstream_ops.py"])
    connections_interval: float = 60.0
    telegram_api_id: str = ""
    telegram_api_hash: str = ""
    # LiteLLM model proxy (the instance's own key): the edu Socratic guard's cheap model
    model_proxy_url: str = ""
    model_key: str = ""
    edu_guard_model: str = "gemini-3.8-flash"
    # Descriptor root opened on upstream's managed config (/etc/hermes/config.yaml) for the approval mode pin; None
    # outside the image.
    managed_fd: int | None = None

    @property
    def tunnel_url(self) -> str:
        return http_to_ws(self.edge_url) + "/v1/tunnel" if self.edge_url else ""

    @property
    def api_base(self) -> str:
        return f"http://{self.api_host}:{self.api_port}"

    def local_api_key(self) -> str:
        """The Hermes API server key: the root-only secret (010-vixi, ``load_fd_secrets``); Hermes' own .env only on
        an image that still keeps it there."""
        return self.api_key or read_dotenv_value(self.hermes_home / ".env", "API_SERVER_KEY")

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ
        home = Path(env.get("HERMES_HOME", "/opt/data"))
        return cls(
            edge_url=env.get("HERMES_EDGE_URL", "").strip(),
            api_url=env.get("HERMES_API_URL", "").strip().rstrip("/"),
            instance_token=_read_secret("HERMES_INSTANCE_TOKEN"),
            instance_id=env.get("HERMES_INSTANCE_ID", "").strip(),
            hermes_home=home,
            api_host=env.get("API_SERVER_HOST", "127.0.0.1") if env.get("API_SERVER_HOST", "127.0.0.1") not in ("0.0.0.0", "") else "127.0.0.1",
            api_port=int(env.get("API_SERVER_PORT", "8642")),
            api_key=_read_secret("HERMES_CLOUD_API_SERVER_KEY"),
            socket_path=Path(env.get("HERMES_CLOUD_SOCKET", f"{RUN_DIR}/agent.sock")),
            report_interval=float(env.get("HERMES_CLOUD_REPORT_INTERVAL", "60")),
            poll_interval=float(env.get("HERMES_CLOUD_POLL_INTERVAL", "5")),
            ping_interval=float(env.get("HERMES_CLOUD_PING_INTERVAL", "15")),
            backup_on_stop=env.get("HERMES_BACKUP_ON_STOP", "1").lower() not in ("0", "false", "no", ""),
            backup_hour_utc=int(env.get("HERMES_BACKUP_HOUR_UTC", "3")),
            backup_cmd=env.get("HERMES_BACKUP_CMD", "hermes-backup"),
            node_bin=env.get("HERMES_CLOUD_NODE", "/usr/local/bin/node"),
            whatsapp_bridge=env.get("HERMES_CLOUD_WHATSAPP_BRIDGE", f"{CLOUD_ROOT}/whatsapp-bridge/bridge.js"),
            connections_interval=float(env.get("HERMES_CLOUD_CONNECTIONS_INTERVAL", "60")),
            telegram_api_id=_read_secret("TELEGRAM_API_ID"),
            telegram_api_hash=_read_secret("TELEGRAM_API_HASH"),
            model_proxy_url=env.get("HERMES_MODEL_PROXY_URL", "").strip().rstrip("/"),
            model_key=_read_secret("HERMES_MODEL_KEY"),
            edu_guard_model=env.get("HERMES_EDU_GUARD_MODEL", "").strip() or "gemini-3.8-flash",
            managed_fd=int(env["HERMES_CLOUD_MANAGED_FD"]) if env.get("HERMES_CLOUD_MANAGED_FD", "").isdigit() else None,
        )
