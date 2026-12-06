"""Apply the Vixi Cloud settings to an agent's $HERMES_HOME at every container start.

Run by /etc/cont-init.d/03-vixi-cloud as the hermes user, after upstream has seeded the home.
Everything here is idempotent and derived from the container env the provisioner sets, so a
recreated container (new plan, rotated key, new image) converges without touching the owner's
own settings: only the keys below are managed, everything else in config.yaml is kept.

Managed:
- webapp: served by the gateway on 0.0.0.0, at the instance's public URL, behind the edge proxy.
- plugins.enabled: includes vixi-cloud (the owner-only `vixi` sign-in provider and push).
- model / providers.vixi: the Vixi model proxy (LiteLLM) with this owner's virtual key, read from
  the environment at request time (key_env), so the key is never written to disk.
- computer_use.backend: vixi-computer (the owner's shared computer, else upstream's cua for this
  container's own screen), unless the owner picked another provider than upstream's default.
- SOUL.md: Vixi's identity, unless the owner has edited it.
- skills.external_dirs: the owner's organization's team skills (VIXI_ORG_POLICY skillsDir), a
  read-only mount; removed again when they leave. The policy itself is pinned by policy.py.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

sys.path.insert(0, "/opt/hermes")
import hermes_yaml as yaml  # upstream's YAML: the same dialect the agent reads

PLUGIN = "vixi-cloud"
PROVIDER = "vixi"
COMPUTER_BACKEND = "vixi-computer"
# An organization's team skills volume (read-only); see src/provisioner/team-skills.ts.
TEAM_MOUNT = "/opt/vixi/team"
SOUL_SRC = Path("/opt/vixi/SOUL.md")
UPSTREAM_SOUL = Path("/opt/hermes/docker/SOUL.md")


def env(name: str, default: str | None = None) -> str:
    value = (os.environ.get(name) or "").strip()
    if value:
        return value
    if default is None:
        sys.exit(f"[vixi-cloud] {name} is not set; refusing to start a misconfigured agent")
    return default


def write_atomic(path: Path, text: str, mode: int = 0o600) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def section(cfg: dict[str, Any], key: str) -> dict[str, Any]:
    value = cfg.get(key)
    if not isinstance(value, dict):
        value = {}
        cfg[key] = value
    return value


def apply(cfg: dict[str, Any]) -> dict[str, Any]:
    public_url = env("VIXI_PUBLIC_URL")
    port = int(env("VIXI_WEBAPP_PORT", "9120"))
    models = [m for m in env("VIXI_MODELS").split(",") if m]
    default_model = env("VIXI_DEFAULT_MODEL")

    webapp = section(cfg, "webapp")
    webapp.update({"enabled": True, "host": "0.0.0.0", "port": port, "public_url": public_url})

    dashboard = section(cfg, "dashboard")
    dashboard["trusted_proxies"] = [env("VIXI_TRUSTED_PROXY_CIDR")]

    plugins = section(cfg, "plugins")
    enabled = plugins.get("enabled")
    enabled = [p for p in enabled if isinstance(p, str)] if isinstance(enabled, list) else []
    if PLUGIN not in enabled:
        enabled.append(PLUGIN)
    plugins["enabled"] = enabled

    providers = section(cfg, "providers")
    providers[PROVIDER] = {
        "name": "Vixi",
        "base_url": env("VIXI_MODEL_BASE_URL"),
        "key_env": "VIXI_MODEL_API_KEY",
        "transport": "chat_completions",
        "default_model": default_model,
        "models": models,
        "discover_models": False,
    }

    model = section(cfg, "model")
    model["provider"] = PROVIDER
    # Keep the owner's pick while their plan allows it; otherwise use the plan default.
    current = model.get("default") or model.get("model")
    if current not in models:
        model["default"] = default_model
    model.pop("model", None)
    for stale in ("base_url", "api_key"):
        model.pop(stale, None)

    # Upstream's default (unset or "cua") becomes vixi-computer, which falls back to cua itself.
    computer = section(cfg, "computer_use")
    if str(computer.get("backend") or "cua").strip() in ("", "cua"):
        computer["backend"] = COMPUTER_BACKEND
    apply_team_skills(cfg)
    return cfg


def apply_team_skills(cfg: dict[str, Any]) -> None:
    """List the organization's team skills (a read-only mount) in skills.external_dirs, or drop it."""
    raw = (os.environ.get("VIXI_ORG_POLICY") or "").strip()
    policy = json.loads(raw) if raw else {}
    team_dir = policy.get("skillsDir") if isinstance(policy, dict) else None
    skills = cfg.get("skills") if isinstance(cfg.get("skills"), dict) else None
    current = skills.get("external_dirs") if skills else None
    dirs = [d for d in current if isinstance(d, str)] if isinstance(current, list) else []
    kept = [d for d in dirs if not d.startswith(TEAM_MOUNT)]
    wanted = kept + ([team_dir] if isinstance(team_dir, str) and team_dir else [])
    if wanted == dirs:
        return
    section(cfg, "skills")["external_dirs"] = wanted


def sha(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except FileNotFoundError:
        return None


def install_soul(home: Path) -> None:
    """Write Vixi's SOUL.md when it is missing, upstream's default, or a version we wrote."""
    target = home / "SOUL.md"
    stamp = home / ".vixi-soul.sha256"
    current = sha(target)
    ours = stamp.read_text(encoding="utf-8").strip() if stamp.exists() else None
    if current is None or current == sha(UPSTREAM_SOUL) or current == ours:
        text = SOUL_SRC.read_text(encoding="utf-8")
        write_atomic(target, text, 0o644)
        write_atomic(stamp, hashlib.sha256(text.encode()).hexdigest() + "\n", 0o644)


def main() -> None:
    home = Path(env("HERMES_HOME", "/opt/data"))
    path = home / "config.yaml"
    cfg: Any = yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else {}
    if not isinstance(cfg, dict):
        cfg = {}
    write_atomic(path, yaml.safe_dump(apply(cfg), sort_keys=False, width=2**31 - 1))
    install_soul(home)
    print(f"[vixi-cloud] configured {path} for {env('VIXI_PUBLIC_URL')}")


if __name__ == "__main__":
    main()
