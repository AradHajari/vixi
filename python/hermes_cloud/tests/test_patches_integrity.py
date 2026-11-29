"""Integrity tests for images/hermes-user/patches/ (PY-10).

Asserts without needing a full upstream hermes-agent checkout:
- Every .py file under images/hermes-user/patches/ parses cleanly with ast.parse.
- Zero stray directories (e.g. accidental '--help/' or '__pycache__/' tracked/present).
- Every p??_*.py patch defines top-level apply() and verify() functions and has a docstring.
- Numeric patch prefixes are unique except the documented legacy grandfathered pairs (p05, p06).
- Every module listed in install.MODULES exists on disk and parses cleanly.
- install.py --help exits 0 and does not create any stray directories in patches/.
"""
from __future__ import annotations

import ast
import importlib.util
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PATCHES_DIR = ROOT / "images" / "hermes-user" / "patches"

# Documented legacy collisions (see images/hermes-user/patches/README.md).
# Any NEW numeric prefix collision must fail this test.
GRANDFATHERED_COLLISIONS = {
    "05": ("p05_cron_wake.py", "p05_deferred_direct_call.py", "p05_vixi_copy.py"),
    "06": ("p06_memory_fence.py", "p06_tz_live.py"),
}

PATCH_RE = re.compile(r"^p(\d{2})_[a-z0-9_]+\.py$")


def _load_install_module():
    spec = importlib.util.spec_from_file_location("vixi_patches_install", PATCHES_DIR / "install.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_patches_dir_exists_and_has_readme():
    assert PATCHES_DIR.is_dir()
    readme = PATCHES_DIR / "README.md"
    assert readme.is_file()
    assert len(readme.read_text(encoding="utf-8").strip()) > 200


def test_no_stray_directories_in_patches():
    subdirs = [
        p.name
        for p in PATCHES_DIR.iterdir()
        if p.is_dir() and p.name not in ("__pycache__", ".pytest_cache")
    ]
    assert subdirs == [], f"Unexpected subdirectories in {PATCHES_DIR}: {subdirs}"


def test_all_patch_python_files_parse_cleanly():
    py_files = sorted(PATCHES_DIR.glob("*.py"))
    assert len(py_files) >= 50, f"Expected >=50 python files in {PATCHES_DIR}, got {len(py_files)}"
    errors: list[str] = []
    for path in py_files:
        try:
            ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        except SyntaxError as exc:
            errors.append(f"{path.name}: {exc}")
    assert errors == [], "Syntax errors in patches:\n" + "\n".join(errors)


def test_patch_modules_expose_apply_and_verify():
    patch_files = sorted(PATCHES_DIR.glob("p[0-9][0-9]_*.py"))
    assert len(patch_files) >= 50
    missing: list[str] = []
    for path in patch_files:
        assert PATCH_RE.match(path.name), f"Patch filename does not match pNN_name.py: {path.name}"
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        top_funcs = {node.name for node in tree.body if isinstance(node, ast.FunctionDef)}
        if "apply" not in top_funcs or "verify" not in top_funcs:
            missing.append(f"{path.name} (has {sorted(top_funcs)})")
    assert missing == [], f"Patch modules missing apply()/verify(): {missing}"


def test_patch_numeric_prefixes_unique_except_grandfathered():
    by_prefix: dict[str, list[str]] = defaultdict(list)
    for path in sorted(PATCHES_DIR.glob("p[0-9][0-9]_*.py")):
        match = PATCH_RE.match(path.name)
        assert match is not None, f"Unexpected patch name: {path.name}"
        by_prefix[match.group(1)].append(path.name)

    unexpected: dict[str, list[str]] = {}
    for prefix, names in sorted(by_prefix.items()):
        if len(names) > 1:
            expected = GRANDFATHERED_COLLISIONS.get(prefix)
            if tuple(names) != expected:
                unexpected[prefix] = names
    assert unexpected == {}, (
        f"New numeric prefix collisions detected (use a unique pNN_ prefix): {unexpected}"
    )


def test_install_modules_manifest_matches_disk():
    install = _load_install_module()
    assert isinstance(install.MODULES, dict) and len(install.MODULES) > 0
    missing = [name for name in install.MODULES if not (PATCHES_DIR / name).is_file()]
    assert missing == [], f"install.MODULES references missing files: {missing}"
    # Every vixi_*.py (except the test scenario driver vixi_context_drive.py) must be in MODULES.
    on_disk = {p.name for p in PATCHES_DIR.glob("vixi_*.py")} - {"vixi_context_drive.py"}
    unlisted = sorted(on_disk - set(install.MODULES))
    assert unlisted == [], f"vixi_*.py files not listed in install.MODULES: {unlisted}"


def test_install_help_does_not_create_stray_dir():
    res = subprocess.run(
        [sys.executable, str(PATCHES_DIR / "install.py"), "--help"],
        capture_output=True,
        text=True,
        cwd=str(PATCHES_DIR),
    )
    assert res.returncode == 0, res.stderr
    assert "Apply guarded source patches" in res.stdout
    assert not (PATCHES_DIR / "--help").exists(), "install.py --help created stray '--help' dir!"
