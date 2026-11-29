"""A registry of published packages (skills, tools, custom MCP servers, connections): structure, not a public service.

Layout under ``root`` (a directory; the future hosted registry keeps the same records in Postgres + object storage):

    keys.json                              trusted publisher keys: key_id -> {public, publisher, added_at}
    index.json                             name -> {latest, versions: {ver: state}}
    packages/<name>/<version>/pkg/vixi.json the signed manifest, exactly as submitted
    packages/<name>/<version>/pkg/<files>  the pinned files
    packages/<name>/<version>/record.json  state, digest, scan report, review, permission diff, history
    audit.jsonl                            every state change (append only)

States: ``submitted`` -> ``rejected`` | ``in_review`` (needs a person) -> ``approved`` -> ``revoked``; ``yanked`` hides an
approved version from new installs without breaking existing ones (a revoke stops existing installs too). Versions are
immutable: re-submitting a version with different content is refused; a new version must sort above the latest.
Nothing here is published anywhere: there is no network code in this module (docs/SKILLS-REGISTRY.md).
"""
from __future__ import annotations

import base64
import json
import os
import shutil
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable

try:
    from . import ed25519
    from . import skill_manifest as mf
    from . import skill_review as rv
except ImportError:
    import ed25519  # type: ignore
    import skill_manifest as mf  # type: ignore
    import skill_review as rv  # type: ignore

STATES = ("submitted", "in_review", "approved", "rejected", "revoked", "yanked")
INSTALLABLE = ("approved",)


class RegistryError(ValueError):
    def __init__(self, code: str, message: str, detail: Any = None) -> None:
        super().__init__(message)
        self.code, self.detail = code, detail

    def as_dict(self) -> dict[str, Any]:
        return {"ok": False, "error": {"code": self.code, "message": str(self), **({"detail": self.detail} if self.detail else {})}}


def _write_json(p: Path, data: Any) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=p.parent, prefix=f".{p.name}.")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, sort_keys=True, ensure_ascii=False)
    os.replace(tmp, p)


def _read_json(p: Path, default: Any) -> Any:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


class Registry:
    def __init__(self, root: Path, reviewer: Callable | None = None, require_signature: bool = True) -> None:
        self.root = Path(root)
        self.reviewer = reviewer
        self.require_signature = require_signature
        self._lock = threading.RLock()

    # ------------------------------------------------------------------ keys
    def trusted_keys(self) -> dict[str, dict[str, str]]:
        return _read_json(self.root / "keys.json", {})

    def add_key(self, public: bytes, publisher: str) -> str:
        if not mf.PUBLISHER_RE.match(publisher):
            raise RegistryError("bad_publisher", "publisher: agent:<id>, user:<id> or org:<id>")
        if len(public) != 32:
            raise RegistryError("bad_key", "an Ed25519 public key is 32 bytes")
        kid = mf.key_id(public)
        with self._lock:
            keys = self.trusted_keys()
            keys[kid] = {"public": base64.b64encode(public).decode(), "publisher": publisher, "added_at": time.time()}
            _write_json(self.root / "keys.json", keys)
        self._audit("key_added", key_id=kid, publisher=publisher)
        return kid

    def revoke_key(self, kid: str) -> None:
        with self._lock:
            keys = self.trusted_keys()
            if keys.pop(kid, None) is None:
                raise RegistryError("not_found", f"no key {kid}")
            _write_json(self.root / "keys.json", keys)
        self._audit("key_revoked", key_id=kid)

    # ------------------------------------------------------------------ index / records
    def index(self) -> dict[str, Any]:
        return _read_json(self.root / "index.json", {})

    def _dir(self, name: str, version: str) -> Path:
        return self.root / "packages" / name / version

    def _pkg(self, name: str, version: str) -> Path:
        return self._dir(name, version) / "pkg"

    def record(self, name: str, version: str | None = None) -> dict[str, Any]:
        idx = self.index().get(name)
        if not idx:
            raise RegistryError("not_found", f"no package {name!r}")
        version = version or idx.get("latest")
        rec = _read_json(self._dir(name, str(version)) / "record.json", None)
        if rec is None:
            raise RegistryError("not_found", f"no version {version} of {name}")
        return rec

    def _save_record(self, rec: dict[str, Any]) -> None:
        _write_json(self._dir(rec["name"], rec["version"]) / "record.json", rec)
        idx = self.index()
        entry = idx.setdefault(rec["name"], {"versions": {}, "kind": rec["kind"], "publisher": rec["publisher"]})
        entry["versions"][rec["version"]] = rec["state"]
        approved = [v for v, s in entry["versions"].items() if s == "approved"]
        entry["latest"] = max(approved, key=mf.parse_version) if approved else max(entry["versions"], key=mf.parse_version)
        _write_json(self.root / "index.json", idx)

    def _audit(self, event: str, **fields: Any) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        with open(self.root / "audit.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps({"at": time.time(), "event": event, **fields}, ensure_ascii=False) + "\n")

    def _transition(self, rec: dict[str, Any], state: str, by: str, note: str = "") -> None:
        rec.setdefault("history", []).append({"at": time.time(), "from": rec.get("state"), "to": state, "by": by, "note": note})
        rec["state"] = state
        self._save_record(rec)
        self._audit("state", name=rec["name"], version=rec["version"], to=state, by=by, note=note)

    def list(self, include_hidden: bool = False) -> list[dict[str, Any]]:
        out = []
        for name, e in sorted(self.index().items()):
            vers = {v: s for v, s in e["versions"].items() if include_hidden or s == "approved"}
            if vers:
                out.append({"name": name, "kind": e["kind"], "publisher": e["publisher"], "latest": e.get("latest"),
                            "versions": vers})
        return out

    # ------------------------------------------------------------------ submit (publish flow)
    def submit(self, pkg_dir: Path, by: str = "") -> dict[str, Any]:
        """Validate, verify the signature, check versioning, scan and review one package directory; store it with its
        record whatever the outcome (a rejected version is kept so its number cannot be reused with other content)."""
        pkg_dir = Path(pkg_dir)
        m = mf.load(pkg_dir)
        files, file_issues = mf.package_files(pkg_dir)
        issues = file_issues + mf.validate(m, files=files)
        if issues:
            raise RegistryError("invalid", "the manifest or its files are invalid", [i.as_dict() for i in issues])
        if self.require_signature or m.get("signature"):
            ok, why = mf.verify_signature(m, self.trusted_keys())
            if not ok:
                raise RegistryError("signature", why)
        name, version = m["name"], m["version"]
        digest = mf.package_digest(m)
        with self._lock:
            idx = self.index().get(name)
            prev_manifest = None
            if idx:
                if idx["publisher"] != m["publisher"]:
                    raise RegistryError("name_taken", f"{name} belongs to {idx['publisher']}")
                if idx["kind"] != m["kind"]:
                    raise RegistryError("kind_changed", f"{name} is a {idx['kind']} package")
                if version in idx["versions"]:
                    old = self.record(name, version)
                    if old["digest"] != digest:
                        raise RegistryError("immutable", f"{name} {version} exists with other content; publish a new version")
                    return {"ok": True, "unchanged": True, "record": old}
                latest = max(idx["versions"], key=mf.parse_version)
                if mf.parse_version(version) <= mf.parse_version(latest):
                    raise RegistryError("version_order", f"{version} must be above {latest}")
                approved = [v for v, s in idx["versions"].items() if s == "approved"]
                if approved:
                    prev_manifest = mf.load(self._pkg(name, max(approved, key=mf.parse_version)))
            dest = self._dir(name, version)
            if dest.exists():
                shutil.rmtree(dest)
            pkg = dest / "pkg"
            pkg.mkdir(parents=True)
            for rel, data in files.items():
                (pkg / rel).parent.mkdir(parents=True, exist_ok=True)
                (pkg / rel).write_bytes(data)
            mf.write(pkg, m)
            rec = {"name": name, "version": version, "kind": m["kind"], "publisher": m["publisher"], "digest": digest,
                   "state": "submitted", "submitted_at": time.time(), "submitted_by": by or m["publisher"],
                   "permissions": mf.permissions_of(m), "permission_diff": mf.permission_diff(prev_manifest, m),
                   "history": []}
            self._save_record(rec)
            self._audit("submitted", name=name, version=version, digest=digest)
            result = rv.review(m, files, self.reviewer)
            rec["review"] = result.as_dict()
            state = {"approved": "approved", "rejected": "rejected", "needs_user": "in_review"}[result.verdict]
            # a community package with warnings goes to a person even when the model approves (defence in depth)
            if state == "approved" and not m["publisher"].startswith("agent:") and result.scan.get("verdict") == "warn":
                state = "in_review"
            self._transition(rec, state, by="review", note="; ".join(result.reasons[:3]))
            return {"ok": state != "rejected", "record": rec}

    def decide(self, name: str, version: str, approve: bool, by: str, note: str = "") -> dict[str, Any]:
        """A human reviewer's decision on an ``in_review`` version."""
        with self._lock:
            rec = self.record(name, version)
            if rec["state"] != "in_review":
                raise RegistryError("bad_state", f"{name} {version} is {rec['state']}, not in_review")
            self._transition(rec, "approved" if approve else "rejected", by=by, note=note)
            return rec

    def revoke(self, name: str, version: str | None = None, by: str = "", reason: str = "") -> list[str]:
        """Revoke one version, or every version when ``version`` is None. Installed copies stop running."""
        with self._lock:
            idx = self.index().get(name)
            if not idx:
                raise RegistryError("not_found", f"no package {name!r}")
            vers = [version] if version else list(idx["versions"])
            done = []
            for v in vers:
                rec = self.record(name, v)
                if rec["state"] != "revoked":
                    self._transition(rec, "revoked", by=by, note=reason)
                    done.append(v)
            return done

    def yank(self, name: str, version: str, by: str = "", reason: str = "") -> None:
        with self._lock:
            rec = self.record(name, version)
            if rec["state"] != "approved":
                raise RegistryError("bad_state", "only an approved version can be yanked")
            self._transition(rec, "yanked", by=by, note=reason)

    # ------------------------------------------------------------------ install (consumer side)
    def install(self, name: str, dest_root: Path, version: str | None = None, consent: dict[str, Any] | None = None,
                installed: dict[str, Any] | None = None) -> dict[str, Any]:
        """Copy an approved version to ``dest_root/<name>``. ``consent`` is what the user granted (same shape as
        ``permissions_of``); every permission the package asks for must be in it. Upgrading over ``installed`` (the
        installed manifest) needs consent only for what the new version adds, and the user sees that diff."""
        with self._lock:
            rec = self.record(name, version)
            if rec["state"] not in INSTALLABLE:
                raise RegistryError("not_installable", f"{name} {rec['version']} is {rec['state']}")
            src = self._pkg(name, rec["version"])
            m = mf.load(src)
            files, file_issues = mf.package_files(src)
            if file_issues or mf.validate(m, files=files) or mf.package_digest(m) != rec["digest"]:
                raise RegistryError("tampered", "the stored package no longer matches its reviewed digest")
            if self.require_signature or m.get("signature"):
                ok, why = mf.verify_signature(m, self.trusted_keys())
                if not ok:
                    raise RegistryError("signature", why)
            need = mf.permission_diff(installed, m)["added"] if installed else {
                k: v for k, v in mf.permissions_of(m).items() if v}
            granted = consent or {}
            missing = {}
            for k, v in need.items():
                if k == "exec":
                    if not granted.get("exec"):
                        missing["exec"] = True
                else:
                    lack = sorted(set(v) - set(granted.get(k) or []))
                    if lack:
                        missing[k] = lack
            if missing:
                raise RegistryError("consent", "the user has not granted every permission this version asks for", missing)
            dest = Path(dest_root) / name
            tmp = Path(tempfile.mkdtemp(dir=Path(dest_root), prefix=f".{name}."))
            shutil.copytree(src, tmp, dirs_exist_ok=True)
            if dest.exists():
                shutil.rmtree(dest)
            os.replace(tmp, dest)
            self._audit("installed", name=name, version=rec["version"], dest=str(dest))
            return {"ok": True, "name": name, "version": rec["version"], "path": str(dest), "permissions": mf.permissions_of(m)}

    def check_installed(self, pkg_dir: Path) -> tuple[bool, str]:
        """Run-time check for an installed copy: still approved here, and its files still match the manifest."""
        try:
            m = mf.load(Path(pkg_dir))
            rec = self.record(m["name"], m["version"])
        except (mf.ManifestError, RegistryError) as exc:
            return False, str(exc)
        if rec["state"] not in ("approved", "yanked"):
            return False, f"{m['name']} {m['version']} was {rec['state']}"
        if mf.validate(m, pkg_dir=Path(pkg_dir)) or mf.package_digest(m) != rec["digest"]:
            return False, "files changed after review"
        return True, "ok"


def new_keypair() -> tuple[bytes, bytes]:
    secret = os.urandom(32)
    return secret, ed25519.public_key(secret)
