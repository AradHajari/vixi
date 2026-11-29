"""Tests for PY-14: hermes_plugin cold-boot lazy imports and PEP 562 compatibility."""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path


def test_hermes_plugin_cold_import_loads_zero_submodules():
    repo_root = Path(__file__).resolve().parents[3]
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join([
        str(repo_root / "python/hermes_cloud"),
        str(repo_root / "images/hermes-user/rootfs/opt/hermes-cloud/plugins"),
        str(repo_root / "images/hermes-user/rootfs/opt/hermes-cloud"),
    ])
    code = (
        "import sys, hermes_cloud.hermes_plugin as hp; "
        "loaded = [k for k in sys.modules if k.startswith('hermes_cloud.hermes_plugin.')]; "
        "assert not loaded, f'eager submodules loaded: {loaded}'; "
        "assert callable(hp.register); "
        "assert hp.client.socket_path(); "
        "assert 'hermes_cloud.hermes_plugin.client' in sys.modules; "
        "print('OK')"
    )
    proc = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, check=False)
    assert proc.returncode == 0, f"stdout={proc.stdout}\nstderr={proc.stderr}"
    assert "OK" in proc.stdout
