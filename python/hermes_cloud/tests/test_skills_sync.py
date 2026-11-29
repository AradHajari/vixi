"""Managed skills sync (images/hermes-user/rootfs/opt/hermes-cloud/skills_sync.py) and the Shopify Dev MCP wiring."""
from __future__ import annotations

import importlib.util
import json
import re
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
HELPERS = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud"


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, HELPERS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


skills_sync = _load("skills_sync")


def tree(root: Path) -> dict[str, str]:
    return {str(p.relative_to(root)): p.read_text() for p in sorted(root.rglob("*")) if p.is_file()}


def write(p: Path, text: str) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)


def test_ships_upgrades_and_keeps_the_agents_edits(tmp_path):
    src, home = tmp_path / "src", tmp_path / "home"
    write(src / "payments/DESCRIPTION.md", "v1 branch")
    write(src / "payments/pay/SKILL.md", "v1 pay")
    write(src / "payments/flights/SKILL.md", "v1 flights")
    write(src / "files/read/SKILL.md", "v1 read")
    r = skills_sync.sync(src, home, bundled=tmp_path / "none")
    assert len(r["installed"]) == 4 and tree(home / "skills")["payments/pay/SKILL.md"] == "v1 pay"
    # the agent edits one leaf, deletes another and makes its own
    write(home / "skills/payments/pay/SKILL.md", "my pay")
    (home / "skills/payments/flights/SKILL.md").unlink()
    write(home / "skills/personal/trips/SKILL.md", "mine")
    # a new image changes all three shipped leaves and stops shipping files/read
    write(src / "payments/pay/SKILL.md", "v2 pay")
    write(src / "payments/flights/SKILL.md", "v2 flights")
    write(src / "payments/DESCRIPTION.md", "v2 branch")
    (src / "files/read/SKILL.md").unlink()
    r = skills_sync.sync(src, home, bundled=tmp_path / "none")
    t = tree(home / "skills")
    assert t["payments/pay/SKILL.md"] == "my pay" and r["kept_edit"] == ["payments/pay/SKILL.md"]
    assert "payments/flights/SKILL.md" not in t and r["kept_deleted"] == ["payments/flights/SKILL.md"]
    assert t["payments/DESCRIPTION.md"] == "v2 branch" and t["personal/trips/SKILL.md"] == "mine"
    assert "files/read/SKILL.md" not in t and "files/read/SKILL.md" in r["removed"]


def test_removes_legacy_entries_and_pristine_bundled_skills(tmp_path):
    src, home, bundled = tmp_path / "src", tmp_path / "home", tmp_path / "bundled"
    write(src / "craft/fix-loop/SKILL.md", "new")
    write(src / "shopify/orders/SKILL.md", "new orders")
    write(home / "skills/shopify/orders/SKILL.md", "old orders")      # same path, shipped by the old sync
    write(home / "skills/core/fix-loop/SKILL.md", "old")             # shipped by the old flat sync
    write(home / "skills/connectors/google/SKILL.md", "old")
    write(home / ".hermes-cloud/skills-managed.json", json.dumps({"managed": ["core/fix-loop", "connectors/google", "shopify/orders"]}))
    write(bundled / "apple/notes/SKILL.md", "upstream")
    write(bundled / "devops/docker/SKILL.md", "upstream")
    write(home / "skills/apple/notes/SKILL.md", "upstream")          # pristine copy: removed
    write(home / "skills/devops/docker/SKILL.md", "changed by agent")  # modified: kept
    r = skills_sync.sync(src, home, bundled=bundled)
    t = tree(home / "skills")
    assert "core/fix-loop/SKILL.md" not in t and "connectors/google/SKILL.md" not in t
    assert t["shopify/orders/SKILL.md"] == "new orders" and not r["kept_edit"]
    assert "apple/notes/SKILL.md" not in t and t["devops/docker/SKILL.md"] == "changed by agent"
    assert (home / "skills/.no-bundled-skills").is_file() and "bundled:apple/notes" in r["removed"]
    assert not (home / ".hermes-cloud/skills-managed.json").exists()
    again = skills_sync.sync(src, home, bundled=bundled)
    assert not again["installed"] and not again["updated"] and not again["removed"]


def test_manifest_fast_path_and_upgrade(tmp_path):
    """AGT-01: precomputed skills-manifest.json enables zero-walk fast-path on unchanged wakes,
    and still applies updates when the manifest tree_sha256 changes."""
    root = tmp_path / "managed"
    src = root / "skills"
    home = tmp_path / "home"
    write(src / "a/b/SKILL.md", "v1")
    skills_sync.write_manifest(src)
    r1 = skills_sync.sync(src, home, bundled=tmp_path / "none")
    assert r1["installed"] == ["a/b/SKILL.md"]
    state = json.loads((home / ".hermes-cloud/skills-shipped.json").read_text())
    assert state["bundled_pruned"] is True and len(state["tree_sha256"]) == 64

    # Second wake must hit the fast path without hashing or walking the skills tree.
    orig_sha = skills_sync._sha
    def _boom(_p):
        raise AssertionError("_sha should not be called on unchanged manifest fast-path")
    skills_sync._sha = _boom
    try:
        t0 = time.perf_counter()
        r2 = skills_sync.sync(src, home, bundled=tmp_path / "none")
        dt_ms = (time.perf_counter() - t0) * 1000.0
    finally:
        skills_sync._sha = orig_sha
    assert not any(r2.values()) and dt_ms < 5.0, f"fast-path took {dt_ms:.2f} ms"

    # Manifest upgrade: change skill + regenerate manifest -> updated on next boot.
    write(src / "a/b/SKILL.md", "v2")
    skills_sync.write_manifest(src)
    r3 = skills_sync.sync(src, home, bundled=tmp_path / "none")
    assert r3["updated"] == ["a/b/SKILL.md"]
    assert (home / "skills/a/b/SKILL.md").read_text() == "v2"


def test_image_ships_wiring():
    docker = (ROOT / "images/hermes-user/Dockerfile").read_text()
    assert "@shopify/dev-mcp@${SHOPIFY_DEV_MCP_VERSION}" in docker and "SHOPIFY_DEV_MCP_VERSION=1.11.0" in docker
    assert "/opt/hermes-cloud/shopify-dev-mcp" in docker and (ROOT / "images/hermes-user/rootfs/usr/local/bin/shopify-dev-mcp").exists()
    # 1.12.0+ dropped introspect_graphql_schema (verified up to 1.16.0, evidence/S1/devmcp): do not bump blindly.
    assert not re.search(r"SHOPIFY_DEV_MCP_VERSION=1\.(1[2-9]|[2-9]\d)", docker)
    init = (ROOT / "images/hermes-user/rootfs/etc/cont-init.d/010-vixi").read_text()
    assert "$MANAGED/boot_init.py" in init
    boot = (ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/boot_init.py").read_text()
    assert boot.index("config_init.main()") < boot.index("skills_sync.main(")
    cfg = (HELPERS / "config_init.py").read_text()
    assert '"command": "shopify-dev-mcp"' in cfg and '"LIQUID_VALIDATION_MODE": "partial"' in cfg
    assert '"OPT_OUT_INSTRUMENTATION": "true"' in cfg
    for tool in ("introspect_graphql_schema", "search_docs_chunks", "validate_graphql_codeblocks"):
        assert f'"{tool}"' in cfg
