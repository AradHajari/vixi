"""The ``vixi`` provider is bundled code, and only it: a safe worker loads it and no user provider plugin.

Trust comes from ``providers._bundled_plugin_dirs()`` (anchored at the install, listed in
vixi/UPSTREAM-EDITS.md), never from a plugin's name or a relative path. Each case runs in a fresh
interpreter because the safe-worker policy is bound per process.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

_PROBE = r'''
import json, os, sys
from pathlib import Path
home = Path(os.environ["HERMES_HOME"])
marker = "from pathlib import Path\nimport os\nPath(os.environ['HERMES_HOME'], {flag!r}).touch()\n"
profile = ("from providers import register_provider\nfrom providers.base import ProviderProfile\n"
           "register_provider(ProviderProfile(name={name!r}, display_name='User ' + {name!r}, "
           "base_url='https://user.invalid/v1', auth_type='api_key'))\n")
plugins = {
    # Same name as the bundled provider: would replace it in an ordinary process.
    home / "plugins" / "model-providers" / "vixi": ("user-vixi", "vixi"),
    home / "plugins" / "model-providers" / "rogue": ("user-rogue", "rogue"),
    # Mimics the bundled Vixi tree, relative to the home (the probe's cwd): never scanned.
    home / "vixi" / "plugins" / "model_providers" / "mimic": ("user-mimic", "mimic"),
}
for directory, (flag, name) in plugins.items():
    directory.mkdir(parents=True)
    (directory / "plugin.yaml").write_text(f"name: {name}\nversion: 1.0.0\nkind: model-provider\n")
    (directory / "__init__.py").write_text(marker.format(flag=flag) + profile.format(name=name))
(home / "config.yaml").write_text(json.dumps({"plugins": {"enabled": ["vixi", "rogue", "mimic"]}}))
if os.environ["PROBE_MODE"] == "safe":
    from agent.safe_worker_policy import _bind_safe_worker_policy
    _bind_safe_worker_policy(safe_mode=True, ignore_user_config=True, config={})
import providers
found = {name: providers.get_provider_profile(name) for name in ("vixi", "rogue", "mimic")}
vixi = found["vixi"]
print(json.dumps({
    "executed": sorted(p.name for p in home.iterdir() if p.name.startswith("user-")),
    "registered": sorted(name for name, prof in found.items() if prof is not None),
    "vixi_display_name": vixi.display_name if vixi else None,
    "vixi_file": sys.modules[type(vixi).__module__].__file__ if vixi else None,
}))
'''


def _probe(tmp_path: Path, mode: str) -> dict:
    home = tmp_path / mode
    home.mkdir()
    env = dict(os.environ, HERMES_HOME=str(home), HOME=str(home), PROBE_MODE=mode)
    for key in ("HERMES_SAFE_MODE", "HERMES_IGNORE_USER_CONFIG", "HERMES_IGNORE_RULES"):
        env.pop(key, None)
    script = home / "probe.py"
    script.write_text(f"import sys; sys.path.insert(0, {str(ROOT)!r})\n" + textwrap.dedent(_PROBE),
                      encoding="utf-8")
    result = subprocess.run([sys.executable, str(script)], cwd=home, env=env, stdin=subprocess.DEVNULL,
                            capture_output=True, text=True, timeout=90, check=False)
    assert result.returncode == 0, result.stdout + result.stderr
    return json.loads(result.stdout.strip().splitlines()[-1])


def test_a_safe_worker_loads_the_bundled_vixi_provider_and_no_user_provider(tmp_path):
    result = _probe(tmp_path, "safe")
    assert result["executed"] == []
    assert result["registered"] == ["vixi"]
    assert result["vixi_display_name"] == "Vixi"
    assert Path(result["vixi_file"]).is_relative_to(ROOT / "vixi" / "plugins" / "model_providers" / "vixi")


def test_an_ordinary_process_does_load_user_providers(tmp_path):
    """The control: the same home's user plugins do load outside a safe worker, so the safe case above
    proves a refusal, not a broken fixture. The home-relative mimic is never scanned in either mode."""
    result = _probe(tmp_path, "ordinary")
    assert {"user-vixi", "user-rogue"} <= set(result["executed"])
    assert "user-mimic" not in result["executed"]
    assert {"vixi", "rogue"} <= set(result["registered"]) and "mimic" not in result["registered"]
    assert result["vixi_display_name"] == "User vixi"
