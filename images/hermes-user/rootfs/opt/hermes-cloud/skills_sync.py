"""Install the shipped capability tree into $HERMES_HOME/skills (every boot, from cont-init 010-vixi).

The live tree is ``$HERMES_HOME/skills`` (docs/skills-tree-spec.md). The agent edits it (skill_edit, upstream
skill_manage), so a boot must not undo that. Per file, by content hash (state in ``.hermes-cloud/skills-shipped.json``):
- the instance copy equals what the previous image shipped (pristine) -> replaced by the new image's version;
- the agent changed it -> kept (the agent's version wins over an image upgrade);
- the agent deleted it -> stays deleted;
- shipped by an earlier image but no longer shipped -> removed if pristine, kept if the agent changed it.
Entries listed by the previous sync format (``skills-managed.json``: whole category entries, always replaced) are
treated as pristine once, so the old flat ``connectors/``, ``core/`` and ``_router`` leaves go away.

Fast-path on subsequent wakes: if a precomputed ``skills-manifest.json`` (sibling of ``source``, written at Docker
build time and by ``ship_overlay.py``) matches ``tree_sha256`` recorded in ``skills-shipped.json``, ``bundled_pruned``
is true, ``.no-bundled-skills`` exists, and no legacy state remains, return immediately without walking or hashing.

Upstream's bundled skills (/opt/hermes/skills, ~100 general ones) are not Vixi's: the ``.no-bundled-skills`` marker
stops upstream from re-seeding them, and copies identical to the bundled original are removed (a bundled skill the
agent changed is kept and simply shows up as a branch of the tree). Stdlib only; runs as the hermes user.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

SOURCE = Path(os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud")) / "skills"
BUNDLED = Path(os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes")) / "skills"
MANIFEST = "skills-manifest.json"
STATE = "skills-shipped.json"
LEGACY_STATE = "skills-managed.json"
NO_BUNDLED = ".no-bundled-skills"
SKIP = {"__pycache__", ".DS_Store", "INDEX.md", "index.json"}


def _sha(p: Path) -> str | None:
    try:
        return hashlib.sha256(p.read_bytes()).hexdigest()
    except OSError:
        return None


def _files(root: Path) -> dict[str, Path]:
    out: dict[str, Path] = {}
    if not root.is_dir():
        return out
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root)
        if p.is_file() and not any(part in SKIP or part.startswith(".") for part in rel.parts):
            out[rel.as_posix()] = p
    return out


def compute_manifest(source: Path) -> dict[str, object]:
    """Compute ``{tree_sha256, files: {rel: sha256}}`` for a shipped skills directory."""
    files = {rel: (_sha(src) or "") for rel, src in _files(source).items()}
    h = hashlib.sha256()
    for rel in sorted(files):
        h.update(f"{rel}\0{files[rel]}\n".encode("utf-8"))
    return {"tree_sha256": h.hexdigest(), "files": files}


def write_manifest(source: Path, dest: Path | None = None) -> Path:
    """Write ``skills-manifest.json`` next to ``source`` (or at ``dest``) and return its path."""
    target = dest if dest is not None else source.parent / MANIFEST
    data = compute_manifest(source)
    target.write_text(json.dumps(data, indent=0, sort_keys=True) + "\n", encoding="utf-8")
    return target


def _load_manifest(source: Path) -> tuple[str | None, dict[str, str] | None]:
    mp = source.parent / MANIFEST
    try:
        data = json.loads(mp.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, None
    if not isinstance(data, dict):
        return None, None
    tree_sha = data.get("tree_sha256")
    files = data.get("files")
    if isinstance(tree_sha, str) and tree_sha and isinstance(files, dict):
        return tree_sha, files
    return None, None


def _tree_stat_sig(source: Path) -> str | None:
    """Cheap mtime+size signature when no precomputed skills-manifest.json exists next to ``source``."""
    try:
        st = source.stat()
    except OSError:
        return None
    parts = [f".:{st.st_mtime_ns}"]
    for dp, dn, fn in os.walk(source):
        dn[:] = sorted(d for d in dn if d not in SKIP and not d.startswith("."))
        rel_dir = os.path.relpath(dp, source)
        for f in sorted(fn):
            if f in SKIP or f.startswith("."):
                continue
            p = os.path.join(dp, f)
            try:
                fst = os.stat(p)
            except OSError:
                continue
            rel = f if rel_dir == "." else f"{rel_dir}/{f}"
            parts.append(f"{rel}:{fst.st_size}:{fst.st_mtime_ns}")
    return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()


def _write(dest: Path, src: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.hc-new")
    shutil.copy2(src, tmp)
    os.replace(tmp, dest)


def _prune_empty(skills: Path) -> None:
    """Remove directories left empty, or holding only a DESCRIPTION.md (a branch whose leaves are all gone)."""
    for d in sorted((p for p in skills.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
        try:
            names = [n for n in os.listdir(d) if not n.startswith(".")]
            if names in ([], ["DESCRIPTION.md"]):
                shutil.rmtree(d)
        except OSError:
            pass


def prune_bundled(skills: Path, bundled: Path = BUNDLED) -> list[str]:
    """Remove instance copies identical to upstream's bundled originals; set the opt-out marker."""
    try:
        (skills / NO_BUNDLED).write_text("Vixi ships its own capability tree (skills_sync.py)\n", encoding="utf-8")
    except OSError:
        pass
    removed = []
    if not bundled.is_dir():
        return removed
    for skill_md in sorted(bundled.rglob("SKILL.md")):
        rel = skill_md.parent.relative_to(bundled)
        target = skills / rel
        if not (target / "SKILL.md").is_file():
            continue
        orig, mine = _files(skill_md.parent), _files(target)
        if set(orig) == set(mine) and all(_sha(orig[k]) == _sha(mine[k]) for k in orig):
            shutil.rmtree(target, ignore_errors=True)
            removed.append(rel.as_posix())
    for desc in sorted(bundled.rglob("DESCRIPTION.md")):
        t = skills / desc.relative_to(bundled)
        if t.is_file() and _sha(t) == _sha(desc) and not any(x.is_dir() for x in t.parent.iterdir()):
            t.unlink()
    return removed


def sync(source: Path, home: Path, bundled: Path = BUNDLED) -> dict[str, list[str]]:
    skills = home / "skills"
    state_dir = home / ".hermes-cloud"
    out: dict[str, list[str]] = {"installed": [], "updated": [], "kept_edit": [], "kept_deleted": [], "removed": []}
    try:
        prev_doc = json.loads((state_dir / STATE).read_text(encoding="utf-8"))
        if not isinstance(prev_doc, dict):
            prev_doc = {}
    except (OSError, ValueError):
        prev_doc = {}
    prev: dict[str, str] = prev_doc.get("files", {}) if isinstance(prev_doc.get("files"), dict) else {}
    manifest_sha, manifest_files = _load_manifest(source)
    has_legacy = (state_dir / LEGACY_STATE).exists()

    # Fast path: unchanged shipped skill tree and bundled skills already pruned.
    if (
        not has_legacy
        and prev_doc.get("bundled_pruned") is True
        and (skills / NO_BUNDLED).is_file()
    ):
        if manifest_sha is not None and prev_doc.get("tree_sha256") == manifest_sha:
            return out
        if manifest_sha is None:
            sig = _tree_stat_sig(source)
            if sig is not None and prev_doc.get("stat_sig") == sig:
                return out

    skills.mkdir(parents=True, exist_ok=True)
    try:
        legacy = set(json.loads((state_dir / LEGACY_STATE).read_text(encoding="utf-8")).get("managed", []))
    except (OSError, ValueError, AttributeError):
        legacy = set()

    if manifest_sha is not None and manifest_files is not None:
        shipped_hashes = manifest_files
        shipped_paths = {rel: source / rel for rel in manifest_files}
        tree_sha: str | None = manifest_sha
        stat_sig: str | None = None
    else:
        shipped_paths = _files(source)
        shipped_hashes = {rel: (_sha(src) or "") for rel, src in shipped_paths.items()}
        h = hashlib.sha256()
        for rel in sorted(shipped_hashes):
            h.update(f"{rel}\0{shipped_hashes[rel]}\n".encode("utf-8"))
        tree_sha = h.hexdigest()
        stat_sig = _tree_stat_sig(source)

    state: dict[str, str] = {}
    for rel, src in shipped_paths.items():
        new = shipped_hashes[rel]
        state[rel] = new
        dest = skills / rel
        was = prev.get(rel)
        if was is None and any(rel == e or rel.startswith(e + "/") for e in legacy):
            was = _sha(dest)  # shipped by the old flat sync (always replaced): pristine by definition
        if dest.is_file():
            cur = _sha(dest)
            if cur == new:
                continue
            if was is not None and cur == was:
                _write(dest, src)
                out["updated"].append(rel)
            else:
                out["kept_edit"].append(rel)
        elif was is not None:
            out["kept_deleted"].append(rel)
        else:
            _write(dest, src)
            out["installed"].append(rel)
    for rel, was in prev.items():
        if rel in shipped_paths:
            continue
        dest = skills / rel
        if dest.is_file() and _sha(dest) == was:
            dest.unlink()
            out["removed"].append(rel)
    for entry in sorted(legacy):
        target = skills / entry
        if entry.split("/", 1)[0] in {r.split("/", 1)[0] for r in shipped_paths} and any(r == entry or r.startswith(entry + "/") for r in shipped_paths):
            continue
        if target.exists() and skills in target.resolve().parents:
            shutil.rmtree(target) if target.is_dir() else target.unlink()
            out["removed"].append(entry)
    out["removed"] += [f"bundled:{r}" for r in prune_bundled(skills, bundled)]
    _prune_empty(skills)
    state_dir.mkdir(parents=True, exist_ok=True)
    doc: dict[str, object] = {"files": state, "tree_sha256": tree_sha, "bundled_pruned": True}
    if stat_sig is not None:
        doc["stat_sig"] = stat_sig
    tmp = state_dir / (STATE + ".tmp")
    tmp.write_text(json.dumps(doc, indent=0, sort_keys=True) + "\n", encoding="utf-8")
    tmp.replace(state_dir / STATE)
    if legacy:
        (state_dir / LEGACY_STATE).unlink(missing_ok=True)
    return out


def main(argv: list[str]) -> int:
    if len(argv) > 1 and argv[1] == "--write-manifest":
        source = Path(argv[2]) if len(argv) > 2 else SOURCE
        dest = Path(argv[3]) if len(argv) > 3 else None
        out_path = write_manifest(source, dest)
        print(f"[hermes-cloud] wrote {out_path}")
        return 0
    home = Path(os.environ.get("HERMES_HOME", "/opt/data"))
    source = Path(argv[1]) if len(argv) > 1 else SOURCE
    res = sync(source, home)
    print("[hermes-cloud] skills synced: " + ", ".join(f"{len(v)} {k}" for k, v in res.items()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
