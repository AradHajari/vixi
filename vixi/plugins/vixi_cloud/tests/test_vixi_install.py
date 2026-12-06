"""The plugin loads through upstream's real discovery when installed as the agent image installs it:
copied to ``$HERMES_HOME/plugins/vixi-cloud/`` and listed in ``plugins.enabled``.

Runs in a subprocess so the process-global plugin, tool and dashboard-auth registries of this
test process stay untouched.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PLUGIN_DIR.parent.parent.parent

PROBE = """
import json
from hermes_cli.plugins import discover_plugins
discover_plugins()
from hermes_cli.dashboard_auth import list_providers
from tools.registry import registry
print(json.dumps({
    "providers": [[p.name, type(p).__name__, bool(p.single_account)] for p in list_providers()],
    "tool": registry.get_entry("vixi_notify") is not None,
}))
"""


def _install(home: Path, *, enabled: bool) -> None:
    target = home / "plugins" / "vixi-cloud"
    shutil.copytree(PLUGIN_DIR, target, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    (home / "config.yaml").write_text(
        "plugins:\n  enabled:\n    - vixi-cloud\n" if enabled else "plugins:\n  enabled: []\n", encoding="utf-8")


def _probe(home: Path, **env: str) -> dict:
    run_env = {k: v for k, v in os.environ.items() if not k.startswith("VIXI_")}
    run_env.update({"HERMES_HOME": str(home), "PYTHONPATH": str(REPO_ROOT)}, **env)
    out = subprocess.run([sys.executable, "-c", PROBE], cwd=REPO_ROOT, env=run_env, capture_output=True,
                         text=True, timeout=180, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


FULL_ENV = {
    "VIXI_OIDC_ISSUER": "https://app.tavix.dev", "VIXI_OIDC_CLIENT_ID": "vixi-agent",
    "VIXI_OWNER_SUB": "usr_owner", "VIXI_API_URL": "https://app.tavix.dev", "VIXI_INSTANCE_TOKEN": "tok",
}


def test_enabled_user_plugin_registers_provider_and_tool(tmp_path):
    _install(tmp_path, enabled=True)
    result = _probe(tmp_path, **FULL_ENV)
    assert ["vixi", "VixiOwnerOIDCProvider", True] in result["providers"]
    assert result["tool"] is True


def test_not_enabled_loads_nothing(tmp_path):
    _install(tmp_path, enabled=False)
    result = _probe(tmp_path, **FULL_ENV)
    assert not any(name == "vixi" for name, *_ in result["providers"])
    assert result["tool"] is False
