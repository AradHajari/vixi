"""The gateway does NOT load the plugin from the wheel: it loads a standalone copy (/opt/hermes-cloud/plugin, linked as
$HERMES_HOME/plugins/hermes-cloud) as a top-level plugin package, in a venv that has no ``hermes_cloud`` package.
2026-11-23: ``from .. import factory_policy`` worked in every test (the package layout) and broke prod (the standalone
layout): "Failed to load plugin", ~158 tools missing for hours. This test lays the directory out exactly the way the
Dockerfile and scripts/ship_overlay.py do (the file lists are PARSED from them, so drift fails here), loads it the way
upstream's plugin loader does in a subprocess where ``hermes_cloud`` cannot be imported, calls register() with a fake ctx
and checks the tool set."""
from __future__ import annotations

import glob
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
PKG = REPO / "python/hermes_cloud/hermes_cloud"
DOCKERFILE = REPO / "images/hermes-user/Dockerfile"
OVERLAY = REPO / "scripts/ship_overlay.py"

# a floor, not an exact count: new tools raise it; losing a module's tools (a failed import) drops far below it
sys.path.insert(0, str(REPO / "scripts"))
import ship_verify  # noqa: E402  (the ship gate judges the probe result with the same floor and names)
MIN_TOOLS, MUST_HAVE = ship_verify.PLUGIN_FLOOR, ship_verify.PLUGIN_MUST


def dockerfile_plugin_files() -> set[str]:
    """Files the Dockerfile `cp ... /opt/hermes-cloud/plugin/` puts in the plugin dir (names after the copy)."""
    text = DOCKERFILE.read_text().replace("\\\n", " ")
    m = re.search(r"mkdir -p /opt/hermes-cloud/plugin;\s*cp\s+(.+?)\s+/opt/hermes-cloud/plugin/", text)
    assert m, "Dockerfile no longer has the `cp ... /opt/hermes-cloud/plugin/` step this test reads"
    names: set[str] = set()
    for tok in m.group(1).split():
        assert tok.startswith("/src/hermes_cloud/hermes_cloud/"), tok
        rel = tok[len("/src/hermes_cloud/hermes_cloud/"):]
        hits = glob.glob(str(PKG / rel))
        assert hits, f"Dockerfile copies {tok}, which does not exist"
        names |= {Path(h).name for h in hits}
    return names


def overlay_plugin_files() -> set[str]:
    """Files scripts/ship_overlay.py puts in the plugin dir: every hermes_plugin/*.py + plugin.yaml, plus explicit extras."""
    src = OVERLAY.read_text()
    assert 'f.endswith(".py") or f == "plugin.yaml"' in src, "ship_overlay's plugin loop changed: update this test"
    names = {f for f in (p.name for p in (PKG / "hermes_plugin").iterdir()) if f.endswith(".py") or f == "plugin.yaml"}
    for m in re.finditer(r'add_file\(f"\{PLUGIN_DIR\}/([\w.]+)",\s*f"\{SRC\}/python/hermes_cloud/hermes_cloud/([\w./]+)"', src):
        assert (PKG / m.group(2)).is_file(), m.group(2)
        names.add(m.group(1))
    return names


def source_of(name: str) -> Path:
    own = PKG / "hermes_plugin" / name
    return own if own.exists() else PKG / name


def test_dockerfile_and_overlay_lay_out_the_same_plugin_dir():
    assert dockerfile_plugin_files() == overlay_plugin_files(), "Dockerfile and ship_overlay.py disagree on the plugin files"


def test_every_package_sibling_the_plugin_imports_is_shipped():
    """`from .. import X` / `from ..X import` in a plugin module needs the wheel package: only fine inside try/except or
    a function whose callers cope. Top-level ones must resolve in the standalone dir (the load test proves it)."""
    shipped = dockerfile_plugin_files()
    for f in (PKG / "hermes_plugin").glob("*.py"):
        for i, line in enumerate(f.read_text().splitlines(), 1):
            m = re.match(r"^(from \.\. import|from \.\.)\s*(\w+)", line)  # column 0 = import-time
            if m:
                assert m.group(2) + ".py" in shipped, f"{f.name}:{i} imports ..{m.group(2)} at import time, not shipped"


LOADER = (REPO / "scripts/plugin_load_probe.py").read_text()


@pytest.fixture(scope="module")
def standalone(tmp_path_factory):
    d = tmp_path_factory.mktemp("opt") / "hermes-cloud" / "plugin"
    d.mkdir(parents=True)
    for name in sorted(dockerfile_plugin_files()):
        shutil.copy(source_of(name), d / name)
    home = tmp_path_factory.mktemp("home")
    root = d.parent   # the sidecar wheel as the image has it: /opt/hermes-cloud/venv/lib/python3.x/site-packages/hermes_cloud
    shutil.copytree(PKG, root / "venv/lib/python3.14/site-packages/hermes_cloud", ignore=shutil.ignore_patterns("__pycache__", "hermes_plugin"))
    env = {"HERMES_CLOUD_ROOT": str(root), "PATH": "/usr/bin:/bin", "HOME": str(home), "HERMES_HOME": str(home), "PYTHONDONTWRITEBYTECODE": "1"}
    r = subprocess.run([sys.executable, "-c", LOADER, str(d)], env=env, capture_output=True, text=True, timeout=120, cwd=str(home))
    out = [ln for ln in r.stdout.splitlines() if ln.startswith("RESULT ")]
    assert out, f"the standalone plugin did not load/register (this is the 2026-11-23 outage):\n{r.stderr[-3000:]}\n{r.stdout[-1000:]}"
    return json.loads(out[-1][7:])


def test_ship_gate_judges_the_probe_result(standalone):
    assert ship_verify.judge_plugin(standalone) == []
    assert ship_verify.judge_plugin({**standalone, "tools": standalone["tools"][:20]})   # a plugin that lost modules fails the gate
    assert ship_verify.judge_plugin({**standalone, "warnings": "Failed to load plugin hermes-cloud"})


def test_standalone_plugin_registers_the_tool_set(standalone):
    tools = set(standalone["tools"])
    missing = [t for t in MUST_HAVE if t not in tools]
    assert not missing, f"tools missing in the standalone layout: {missing}"
    assert len(tools) >= MIN_TOOLS, f"only {len(tools)} tools registered (floor {MIN_TOOLS})"
    assert standalone["hooks"] > 0


def test_standalone_load_hits_no_failure_path(standalone):
    """(upstream-only modules such as `agent` are absent here on purpose and not a failure.)"""
    bad = [ln for ln in standalone["warnings"].splitlines() if re.search(r"Failed to load plugin|cannot import name|No module named .hermes_cloud|attempted relative import|beyond top-level", ln)]
    assert not bad, bad


def test_standalone_plugin_reaches_the_sidecar_modules(standalone):
    """activity / context_meter are not importable as `..` in the standalone dir; sidecar_mods loads them by path."""
    assert standalone["side"] == {"activity": True, "context_meter": True, "processes": True, "turns": True}, standalone["side"]


def test_vixi_memory_plugin_loads_as_a_top_level_plugin(tmp_path):
    """The image's second plugin (rootfs/opt/hermes-cloud/plugins/vixi-memory, linked as $HERMES_HOME/plugins/vixi-memory)."""
    d = REPO / "images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory"
    code = ("import importlib.util, sys, types\n"
            "sys.modules['hermes_plugins'] = types.ModuleType('hermes_plugins'); sys.modules['hermes_plugins'].__path__ = []\n"
            "d = sys.argv[1]\n"
            "s = importlib.util.spec_from_file_location('hermes_plugins.vixi_memory', d + '/__init__.py', submodule_search_locations=[d])\n"
            "m = importlib.util.module_from_spec(s); sys.modules[s.name] = m; s.loader.exec_module(m)\n"
            "class C:\n"
            "    n = 0\n"
            "    def __getattr__(self, k):\n"
            "        if k.startswith('_'): raise AttributeError(k)\n"
            "        def f(*a, **kw): C.n += 1\n"
            "        return f\n"
            "m.register(C()); print('REGISTERED', C.n)\n")
    r = subprocess.run([sys.executable, "-c", code, str(d)], env={"PATH": "/usr/bin", "HOME": str(tmp_path), "HERMES_HOME": str(tmp_path)},
                       capture_output=True, text=True, timeout=60, cwd=str(tmp_path))
    if "REGISTERED" not in r.stdout and "No module named 'agent'" in r.stderr and "relative import" not in r.stderr:
        pytest.skip("vixi-memory needs upstream's `agent` package (only in the image); its layout is covered by the sibling imports")
    assert "REGISTERED" in r.stdout, r.stderr[-1500:]


def test_runtime_pack_builds_ship_factory_policy_beside_the_plugin():
    # 2026-11-23: the Mac pack copied only hermes_plugin/*.py, the plugin failed to load on every Mac gateway (no code_delegate)
    for sh in ("build.sh", "build-windows.sh"):
        assert "factory_policy.py" in (REPO / "scripts/runtime-pack" / sh).read_text(), sh
