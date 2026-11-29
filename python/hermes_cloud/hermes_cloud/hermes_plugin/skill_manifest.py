"""Package manifests for skills, tools, custom MCP servers and connections (schema ``vixi-package/1``).

Design and review flow: docs/SKILLS-REGISTRY.md. One manifest (``vixi.json``) sits at the root of a package directory:

    {"schema": "vixi-package/1", "kind": "tool", "name": "invoice-totals", "version": "1.0.0",
     "publisher": "agent:local", "description": "...",
     "permissions": {"network": {"egress": ["api.example.com"]}, "filesystem": {"read": ["workspace"], "write": []},
                     "exec": false, "secrets": ["EXAMPLE_KEY"], "tools": []},
     "entrypoints": {"tool": {"file": "tool.py", "function": "run", "input_schema": {...}, "timeout_s": 30}},
     "files": {"tool.py": "sha256:<hex>"},
     "signature": {"alg": "ed25519", "key_id": "<16 hex>", "sig": "<base64>"}}

``validate(manifest, pkg_dir)`` returns every problem (``Issue``) instead of stopping at the first, so a reviewer or the
agent sees the whole list at once. ``files`` pins every file's sha256; ``package_digest`` hashes the canonical manifest
(signature left out), which is what a signature covers, so one signature pins the code too.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

try:
    from . import ed25519
except ImportError:  # top-level load (tests, eval harness)
    import ed25519  # type: ignore

SCHEMA = "vixi-package/1"
MANIFEST_NAME = "vixi.json"
KINDS = ("skill", "tool", "mcp", "connection")
FS_SCOPES = ("workspace", "downloads", "documents")     # never "home" or "/": a package names the narrow place it needs
ALLOWED_EXT = (".md", ".txt", ".json", ".py", ".js", ".mjs", ".ts", ".sh", ".yaml", ".yml", ".csv")
MAX_FILES = 64
MAX_FILE_BYTES = 256 * 1024
MAX_TOTAL_BYTES = 1024 * 1024
DESC_MAX = 160
TIMEOUT_MAX_S = 120
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$")
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$")
PUBLISHER_RE = re.compile(r"^(agent|user|org):[A-Za-z0-9._-]{1,64}$")
HOST_RE = re.compile(r"^(\*\.)?(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
SECRET_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_]{1,63}$")
FUNC_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
TOP_KEYS = {"schema", "kind", "name", "version", "publisher", "description", "license", "homepage", "permissions",
            "entrypoints", "files", "signature"}
PERM_KEYS = {"network", "filesystem", "exec", "secrets", "tools"}


@dataclass(frozen=True)
class Issue:
    field: str
    message: str

    def as_dict(self) -> dict[str, str]:
        return asdict(self)


class ManifestError(ValueError):
    def __init__(self, issues: list[Issue]) -> None:
        super().__init__("; ".join(f"{i.field}: {i.message}" for i in issues[:8]))
        self.issues = issues


# ----------------------------------------------------------------------------------------------- digests and signing
def canonical(manifest: dict[str, Any]) -> bytes:
    """The bytes a signature covers: the manifest without ``signature``, keys sorted, no whitespace, UTF-8."""
    body = {k: v for k, v in manifest.items() if k != "signature"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def package_digest(manifest: dict[str, Any]) -> str:
    return "sha256:" + hashlib.sha256(canonical(manifest)).hexdigest()


def file_digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def key_id(public: bytes) -> str:
    return hashlib.sha256(public).hexdigest()[:16]


def sign(manifest: dict[str, Any], secret: bytes) -> dict[str, Any]:
    """A copy of ``manifest`` with an Ed25519 ``signature`` over :func:`canonical`."""
    pub = ed25519.public_key(secret)
    out = dict(manifest)
    out["signature"] = {"alg": "ed25519", "key_id": key_id(pub),
                        "sig": base64.b64encode(ed25519.sign(secret, canonical(manifest))).decode()}
    return out


def verify_signature(manifest: dict[str, Any], trusted: dict[str, dict[str, str]]) -> tuple[bool, str]:
    """``trusted``: key_id -> {"public": base64, "publisher": "<publisher>"}. The key must be trusted AND belong to the
    manifest's publisher (a valid key of publisher A cannot sign a package claiming publisher B)."""
    sig = manifest.get("signature")
    if not isinstance(sig, dict) or sig.get("alg") != "ed25519":
        return False, "unsigned (signature.alg must be ed25519)"
    entry = trusted.get(str(sig.get("key_id", "")))
    if not entry:
        return False, f"unknown signing key {sig.get('key_id')!r}"
    if entry.get("publisher") != manifest.get("publisher"):
        return False, "the signing key belongs to another publisher"
    try:
        pub = base64.b64decode(entry["public"], validate=True)
        raw = base64.b64decode(str(sig.get("sig", "")), validate=True)
    except (ValueError, KeyError):
        return False, "malformed key or signature encoding"
    if key_id(pub) != sig.get("key_id"):
        return False, "key_id does not match the trusted public key"
    if not ed25519.verify(pub, canonical(manifest), raw):
        return False, "signature does not match the manifest"
    return True, "ok"


# ----------------------------------------------------------------------------------------------- versions
def parse_version(v: str) -> tuple:
    m = SEMVER_RE.match(v or "")
    if not m:
        raise ValueError(f"not a semantic version: {v!r}")
    pre = m.group(4)
    # a release sorts after its prereleases (1.0.0-rc.1 < 1.0.0)
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), 1 if pre is None else 0, pre or "")


def bump(v: str, part: str = "patch") -> str:
    major, minor, patch = parse_version(v)[:3]
    if part == "major":
        return f"{major + 1}.0.0"
    if part == "minor":
        return f"{major}.{minor + 1}.0"
    return f"{major}.{minor}.{patch + 1}"


def permissions_of(manifest: dict[str, Any]) -> dict[str, Any]:
    p = manifest.get("permissions") or {}
    net = (p.get("network") or {}).get("egress") or []
    fs = p.get("filesystem") or {}
    return {"egress": sorted(set(net)), "read": sorted(set(fs.get("read") or [])),
            "write": sorted(set(fs.get("write") or [])), "exec": bool(p.get("exec")),
            "secrets": sorted(set(p.get("secrets") or [])), "tools": sorted(set(p.get("tools") or []))}


def permission_diff(old: dict[str, Any] | None, new: dict[str, Any]) -> dict[str, Any]:
    """What a new version asks for beyond the old one. Any addition is an escalation: the user consents again before
    the new version replaces an installed one (docs/SKILLS-REGISTRY.md "Versioning")."""
    a = permissions_of(old or {})
    b = permissions_of(new)
    added = {k: sorted(set(b[k]) - set(a[k])) for k in ("egress", "read", "write", "secrets", "tools")}
    added = {k: v for k, v in added.items() if v}
    if b["exec"] and not a["exec"]:
        added["exec"] = True
    return {"added": added, "escalation": bool(added)}


def summarize_permissions(manifest: dict[str, Any]) -> list[str]:
    """Plain-language lines for the user (the leaf body and the review card)."""
    p = permissions_of(manifest)
    out = [f"Internet: {', '.join(p['egress'])}" if p["egress"] else "Internet: none"]
    if p["read"] or p["write"]:
        out.append(f"Files: read {', '.join(p['read']) or 'nothing'}; write {', '.join(p['write']) or 'nothing'}")
    if p["exec"]:
        out.append("Runs other programs")
    if p["secrets"]:
        out.append(f"Uses saved secrets: {', '.join(p['secrets'])}")
    if p["tools"]:
        out.append(f"Calls tools: {', '.join(p['tools'])}")
    return out


# ----------------------------------------------------------------------------------------------- validation
def host_matches(host: str, patterns: list[str]) -> bool:
    host = (host or "").lower().rstrip(".")
    for pat in patterns:
        pat = pat.lower()
        if pat.startswith("*."):
            if host.endswith(pat[1:]) and host != pat[2:]:
                return True
        elif host == pat:
            return True
    return False


def _host_of(url: str) -> str | None:
    m = re.match(r"^https://([^/:?#]+)(?::\d+)?(?:[/?#].*)?$", url or "")
    return m.group(1).lower() if m else None


def _safe_rel(rel: str) -> bool:
    parts = rel.split("/")
    return bool(rel) and not rel.startswith("/") and "\\" not in rel and all(p not in ("", ".", "..") for p in parts) \
        and not any(p.startswith(".") for p in parts)


def package_files(pkg_dir: Path) -> tuple[dict[str, bytes], list[Issue]]:
    """Every file under ``pkg_dir`` except the manifest, as rel path -> bytes. Symlinks and odd names are issues."""
    files: dict[str, bytes] = {}
    issues: list[Issue] = []
    total = 0
    for p in sorted(pkg_dir.rglob("*")):
        rel = p.relative_to(pkg_dir).as_posix()
        if "__pycache__" in rel.split("/"):
            continue
        if p.is_symlink():
            issues.append(Issue(f"files.{rel}", "symlinks are not allowed in a package"))
            continue
        if p.is_dir():
            continue
        if rel == MANIFEST_NAME:
            continue
        if not _safe_rel(rel):
            issues.append(Issue(f"files.{rel}", "hidden or unsafe path"))
            continue
        if not rel.endswith(ALLOWED_EXT):
            issues.append(Issue(f"files.{rel}", f"file type not allowed (allowed: {' '.join(ALLOWED_EXT)})"))
            continue
        data = p.read_bytes()
        if len(data) > MAX_FILE_BYTES:
            issues.append(Issue(f"files.{rel}", f"{len(data)} bytes (max {MAX_FILE_BYTES})"))
            continue
        total += len(data)
        files[rel] = data
    if len(files) > MAX_FILES:
        issues.append(Issue("files", f"{len(files)} files (max {MAX_FILES})"))
    if total > MAX_TOTAL_BYTES:
        issues.append(Issue("files", f"{total} bytes in all (max {MAX_TOTAL_BYTES})"))
    return files, issues


def _check_permissions(m: dict[str, Any], issues: list[Issue]) -> None:
    p = m.get("permissions")
    if not isinstance(p, dict):
        issues.append(Issue("permissions", "required object (use {} for none)"))
        return
    for k in set(p) - PERM_KEYS:
        issues.append(Issue(f"permissions.{k}", "unknown permission"))
    net = p.get("network", {})
    if not isinstance(net, dict) or set(net) - {"egress"}:
        issues.append(Issue("permissions.network", "an object {egress: [hosts]}"))
    else:
        eg = net.get("egress", [])
        if not isinstance(eg, list) or len(eg) > 16:
            issues.append(Issue("permissions.network.egress", "a list of up to 16 host names"))
        else:
            for h in eg:
                if not isinstance(h, str) or not HOST_RE.match(h):
                    issues.append(Issue("permissions.network.egress", f"{h!r} is not a host name (IPs, ports and paths are not allowed)"))
                elif h in ("*", "*.com") or h.count(".") < 1 or (h.startswith("*.") and h.count(".") < 2):
                    issues.append(Issue("permissions.network.egress", f"{h!r} is too broad"))
    fs = p.get("filesystem", {})
    if not isinstance(fs, dict) or set(fs) - {"read", "write"}:
        issues.append(Issue("permissions.filesystem", "an object {read: [scopes], write: [scopes]}"))
    else:
        for key in ("read", "write"):
            v = fs.get(key, [])
            if not isinstance(v, list) or any(s not in FS_SCOPES for s in v):
                issues.append(Issue(f"permissions.filesystem.{key}", f"scopes from {', '.join(FS_SCOPES)}"))
    if "exec" in p and not isinstance(p["exec"], bool):
        issues.append(Issue("permissions.exec", "true or false"))
    sec = p.get("secrets", [])
    if not isinstance(sec, list) or any(not isinstance(s, str) or not SECRET_NAME_RE.match(s) for s in sec):
        issues.append(Issue("permissions.secrets", "a list of secret NAMES like EXAMPLE_API_KEY (never values)"))
    tools = p.get("tools", [])
    if not isinstance(tools, list) or any(not isinstance(t, str) or not FUNC_RE.match(t) for t in tools):
        issues.append(Issue("permissions.tools", "a list of tool names"))


def _check_entrypoints(m: dict[str, Any], files: dict[str, bytes], issues: list[Issue]) -> None:
    kind = m.get("kind")
    ep = m.get("entrypoints")
    if not isinstance(ep, dict) or kind not in ep:
        issues.append(Issue("entrypoints", f"a {kind} package needs entrypoints.{kind}"))
        return
    for k in set(ep) - set(KINDS):
        issues.append(Issue(f"entrypoints.{k}", "unknown entrypoint"))
    egress = permissions_of(m)["egress"]
    if "skill" in ep:
        f = ep["skill"]
        if not isinstance(f, str) or f not in files or not f.endswith(".md"):
            issues.append(Issue("entrypoints.skill", "the path of a .md file in the package"))
    if "tool" in ep:
        t = ep["tool"]
        if not isinstance(t, dict):
            issues.append(Issue("entrypoints.tool", "an object {file, function, input_schema, timeout_s}"))
        else:
            if t.get("file") not in files or not str(t.get("file", "")).endswith(".py"):
                issues.append(Issue("entrypoints.tool.file", "a .py file in the package"))
            if not FUNC_RE.match(str(t.get("function", ""))):
                issues.append(Issue("entrypoints.tool.function", "a Python function name"))
            sch = t.get("input_schema", {"type": "object"})
            if not isinstance(sch, dict) or sch.get("type") != "object":
                issues.append(Issue("entrypoints.tool.input_schema", "a JSON schema with type object"))
            ts = t.get("timeout_s", 30)
            if not isinstance(ts, int) or not 1 <= ts <= TIMEOUT_MAX_S:
                issues.append(Issue("entrypoints.tool.timeout_s", f"an integer 1..{TIMEOUT_MAX_S}"))
    if "mcp" in ep:
        s = ep["mcp"]
        if not isinstance(s, dict) or s.get("transport") not in ("stdio", "http"):
            issues.append(Issue("entrypoints.mcp", "an object {transport: stdio|http, ...}"))
        elif s["transport"] == "stdio":
            cmd = s.get("command")
            if not isinstance(cmd, list) or not cmd or not all(isinstance(c, str) for c in cmd):
                issues.append(Issue("entrypoints.mcp.command", "a non-empty argv list"))
            elif not any(c in files for c in cmd[1:]):
                issues.append(Issue("entrypoints.mcp.command", "must run a file shipped in the package"))
            elif cmd[0] not in ("python3", "node"):
                issues.append(Issue("entrypoints.mcp.command", "runs with python3 or node only"))
        else:
            host = _host_of(str(s.get("url", "")))
            if not host:
                issues.append(Issue("entrypoints.mcp.url", "an https:// URL"))
            elif not host_matches(host, egress):
                issues.append(Issue("entrypoints.mcp.url", f"{host} must be declared in permissions.network.egress"))
    if "connection" in ep:
        c = ep["connection"]
        if not isinstance(c, dict) or c.get("auth") not in ("oauth2", "api_key", "none"):
            issues.append(Issue("entrypoints.connection.auth", "oauth2, api_key or none"))
        else:
            host = _host_of(str(c.get("base_url", "")))
            if not host:
                issues.append(Issue("entrypoints.connection.base_url", "an https:// URL"))
            elif not host_matches(host, egress):
                issues.append(Issue("entrypoints.connection.base_url", f"{host} must be declared in permissions.network.egress"))
            if c["auth"] == "api_key" and not permissions_of(m)["secrets"]:
                issues.append(Issue("entrypoints.connection", "api_key auth needs the key's NAME in permissions.secrets"))
            if c["auth"] == "oauth2":
                for k in ("authorize_url", "token_url"):
                    h = _host_of(str(c.get(k, "")))
                    if not h:
                        issues.append(Issue(f"entrypoints.connection.{k}", "an https:// URL"))
                    elif not host_matches(h, egress):
                        issues.append(Issue(f"entrypoints.connection.{k}", f"{h} must be declared in permissions.network.egress"))


def validate(m: Any, pkg_dir: Path | None = None, files: dict[str, bytes] | None = None) -> list[Issue]:
    """Every problem with manifest ``m`` (and, with ``pkg_dir`` or ``files``, with the files it pins)."""
    issues: list[Issue] = []
    if not isinstance(m, dict):
        return [Issue("manifest", "a JSON object")]
    if files is None and pkg_dir is not None:
        files, file_issues = package_files(pkg_dir)
        issues += file_issues
    files = files or {}
    for k in set(m) - TOP_KEYS:
        issues.append(Issue(k, "unknown field"))
    if m.get("schema") != SCHEMA:
        issues.append(Issue("schema", f"must be {SCHEMA!r}"))
    if m.get("kind") not in KINDS:
        issues.append(Issue("kind", f"one of {', '.join(KINDS)}"))
    if not isinstance(m.get("name"), str) or not NAME_RE.match(m["name"]):
        issues.append(Issue("name", "3-64 chars: lowercase letters, digits and '-'"))
    try:
        parse_version(str(m.get("version", "")))
    except ValueError:
        issues.append(Issue("version", "a semantic version like 1.2.0"))
    if not isinstance(m.get("publisher"), str) or not PUBLISHER_RE.match(m["publisher"]):
        issues.append(Issue("publisher", "agent:<id>, user:<id> or org:<id>"))
    d = m.get("description")
    if not isinstance(d, str) or not d.strip() or len(d) > DESC_MAX:
        issues.append(Issue("description", f"required, <= {DESC_MAX} chars"))
    _check_permissions(m, issues)
    if any(i.field.startswith("permissions") for i in issues):
        return issues
    if m.get("kind") in KINDS:
        _check_entrypoints(m, files, issues)
    pinned = m.get("files")
    if not isinstance(pinned, dict):
        issues.append(Issue("files", "an object {path: sha256:<hex>} pinning every file"))
    else:
        for rel, data in files.items():
            want = pinned.get(rel)
            if want is None:
                issues.append(Issue(f"files.{rel}", "present in the package but not pinned in the manifest"))
            elif want != file_digest(data):
                issues.append(Issue(f"files.{rel}", "content does not match its pinned sha256 (changed after signing?)"))
        for rel in pinned:
            if rel not in files:
                issues.append(Issue(f"files.{rel}", "pinned in the manifest but missing from the package"))
    # agent-made packages are the narrowest kind: no other programs, no secrets, nothing but the workspace
    if str(m.get("publisher", "")).startswith("agent:"):
        p = permissions_of(m)
        if p["exec"]:
            issues.append(Issue("permissions.exec", "a tool the agent makes cannot run other programs"))
        if p["secrets"]:
            issues.append(Issue("permissions.secrets", "a tool the agent makes cannot use saved secrets"))
        if m.get("kind") in ("mcp", "connection"):
            issues.append(Issue("kind", "the agent makes skills and tools; MCP servers and connections come from a person"))
    return issues


def pin_files(m: dict[str, Any], files: dict[str, bytes]) -> dict[str, Any]:
    out = dict(m)
    out["files"] = {rel: file_digest(data) for rel, data in sorted(files.items())}
    return out


def load(pkg_dir: Path) -> dict[str, Any]:
    p = pkg_dir / MANIFEST_NAME
    try:
        m = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ManifestError([Issue("manifest", f"{MANIFEST_NAME} unreadable: {exc}")]) from exc
    return m


def write(pkg_dir: Path, m: dict[str, Any]) -> None:
    (pkg_dir / MANIFEST_NAME).write_text(json.dumps(m, indent=1, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")


JSON_SCHEMA: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://vixi.example/schemas/vixi-package-1.json",
    "title": "Vixi package manifest (vixi-package/1)",
    "type": "object",
    "required": ["schema", "kind", "name", "version", "publisher", "description", "permissions", "entrypoints", "files"],
    "additionalProperties": False,
    "properties": {
        "schema": {"const": SCHEMA},
        "kind": {"enum": list(KINDS)},
        "name": {"type": "string", "pattern": NAME_RE.pattern},
        "version": {"type": "string", "pattern": SEMVER_RE.pattern},
        "publisher": {"type": "string", "pattern": PUBLISHER_RE.pattern},
        "description": {"type": "string", "maxLength": DESC_MAX, "minLength": 1},
        "license": {"type": "string"}, "homepage": {"type": "string"},
        "permissions": {"type": "object", "additionalProperties": False, "properties": {
            "network": {"type": "object", "additionalProperties": False, "properties": {
                "egress": {"type": "array", "maxItems": 16, "items": {"type": "string", "pattern": HOST_RE.pattern}}}},
            "filesystem": {"type": "object", "additionalProperties": False, "properties": {
                "read": {"type": "array", "items": {"enum": list(FS_SCOPES)}},
                "write": {"type": "array", "items": {"enum": list(FS_SCOPES)}}}},
            "exec": {"type": "boolean"},
            "secrets": {"type": "array", "items": {"type": "string", "pattern": SECRET_NAME_RE.pattern}},
            "tools": {"type": "array", "items": {"type": "string", "pattern": FUNC_RE.pattern}}}},
        "entrypoints": {"type": "object", "minProperties": 1, "additionalProperties": False, "properties": {
            "skill": {"type": "string"},
            "tool": {"type": "object", "required": ["file", "function"], "properties": {
                "file": {"type": "string"}, "function": {"type": "string"}, "input_schema": {"type": "object"},
                "timeout_s": {"type": "integer", "minimum": 1, "maximum": TIMEOUT_MAX_S}}},
            "mcp": {"type": "object", "required": ["transport"], "properties": {
                "transport": {"enum": ["stdio", "http"]}, "command": {"type": "array", "items": {"type": "string"}},
                "url": {"type": "string"}}},
            "connection": {"type": "object", "required": ["auth", "base_url"], "properties": {
                "auth": {"enum": ["oauth2", "api_key", "none"]}, "base_url": {"type": "string"},
                "authorize_url": {"type": "string"}, "token_url": {"type": "string"},
                "scopes": {"type": "array", "items": {"type": "string"}}}}}},
        "files": {"type": "object", "additionalProperties": {"type": "string", "pattern": "^sha256:[0-9a-f]{64}$"}},
        "signature": {"type": "object", "required": ["alg", "key_id", "sig"], "properties": {
            "alg": {"const": "ed25519"}, "key_id": {"type": "string"}, "sig": {"type": "string"}}},
    },
}
