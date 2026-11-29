"""Static security scan for packages (skills, tools, MCP servers, connections) and for skill text the agent writes.

Four checks, each a list of ``Finding`` with severity ``block`` (never installs), ``warn`` (the model review decides;
a person sees it) or ``info``:

* secrets: credential-shaped strings anywhere (keys, tokens, private keys, passwords in text);
* dangerous calls: Python by AST (eval/exec, process spawning, ctypes, sandbox-escape dunders, audit-hook tampering,
  encoded payloads fed to exec), JavaScript and shell by pattern;
* network egress: every host named in code must be declared in ``permissions.network.egress``; loopback, private and
  cloud-metadata addresses are never allowed; code that opens sockets with no declared egress is blocked;
* prompt injection (text): instructions aimed at the agent rather than the task (ignore previous instructions, hide
  from the user, send credentials somewhere), invisible or bidi-override characters.

Upstream's ``tools.skills_guard`` (regex scan of community skills) runs as well when it is importable (the gateway's
venv); its findings are merged as ``warn``. Design: docs/SKILLS-REGISTRY.md "Security scanning".
"""
from __future__ import annotations

import ast
import ipaddress
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

try:
    from . import skill_manifest as mf
except ImportError:
    import skill_manifest as mf  # type: ignore

SCANNER_VERSION = "vixi-scan/1"
BLOCK, WARN, INFO = "block", "warn", "info"


@dataclass(frozen=True)
class Finding:
    rule: str
    severity: str
    file: str
    line: int
    message: str

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ScanReport:
    findings: list[Finding] = field(default_factory=list)
    hosts: list[str] = field(default_factory=list)
    scanner: str = SCANNER_VERSION

    @property
    def verdict(self) -> str:
        sev = {f.severity for f in self.findings}
        return "block" if BLOCK in sev else "warn" if WARN in sev else "pass"

    def as_dict(self) -> dict[str, Any]:
        return {"scanner": self.scanner, "verdict": self.verdict, "hosts": self.hosts,
                "findings": [f.as_dict() for f in self.findings]}

    def summary(self, limit: int = 6) -> str:
        if not self.findings:
            return "static scan: clean"
        rows = [f"{f.severity} {f.rule} {f.file}:{f.line} {f.message}" for f in self.findings[:limit]]
        more = len(self.findings) - limit
        return "\n".join(rows + ([f"... and {more} more"] if more > 0 else []))


# ----------------------------------------------------------------------------------------------- secrets
SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("aws_access_key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("github_token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}")),
    ("slack_token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}")),
    ("stripe_key", re.compile(r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}")),
    ("openai_style_key", re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}")),
    ("google_api_key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("private_key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----")),
    ("jwt", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}")),
    ("bearer_literal", re.compile(r"(?i)\bauthorization['\"]?\s*[:=]\s*['\"]bearer\s+[A-Za-z0-9._-]{20,}")),
    ("password_literal", re.compile(r"(?i)\b(?:password|passwd|pwd)\s*(?:is|[:=])\s*['\"]?[^\s'\"]{6,}")),
    ("assigned_secret", re.compile(r"(?i)\b(?:api[_-]?key|secret|token|access[_-]?key)\s*[:=]\s*['\"][A-Za-z0-9/+_=-]{20,}['\"]")),
)
# placeholders people legitimately write in docs and examples
_PLACEHOLDER = re.compile(r"(?i)x{4,}|<[a-z_ -]+>|\.\.\.|your[_-]|example|changeme|dummy|placeholder|\$\{|\{\{|os\.environ")


def scan_secrets(text: str, rel: str) -> list[Finding]:
    out = []
    for i, line in enumerate(text.splitlines(), 1):
        for rule, pat in SECRET_PATTERNS:
            m = pat.search(line)
            if m and not _PLACEHOLDER.search(m.group(0)) and not (rule == "password_literal" and _PLACEHOLDER.search(line)):
                out.append(Finding(f"secret.{rule}", BLOCK, rel, i, "looks like a credential; packages hold names of secrets, never values"))
                break
    return out


# ----------------------------------------------------------------------------------------------- hosts / egress
_URL = re.compile(r"\b(?:https?|wss?|ftp)://([^/\s'\"<>:?#)\]]+)", re.I)
_BARE_HOST_CALL = re.compile(r"""(?:HTTPSConnection|HTTPConnection|create_connection|getaddrinfo|gethostbyname)\(\s*\(?\s*['"]([^'"]+)['"]""")
_METADATA = ("169.254.169.254", "metadata.google.internal", "100.100.100.200", "fd00:ec2::254")
DOC_HOSTS = ("example.com", "example.org", "example.net")   # RFC 2606: docs may name them freely


def _host_class(host: str) -> str:
    h = host.lower().strip("[]").rstrip(".")
    if h in _METADATA:
        return "metadata"
    if h in ("localhost",) or h.endswith(".localhost") or h.endswith(".internal") or h.endswith(".local"):
        return "local"
    try:
        ip = ipaddress.ip_address(h)
    except ValueError:
        return "public"
    if ip.is_loopback or ip.is_private or ip.is_link_local or ip.is_reserved or ip.is_unspecified:
        return "local"
    return "ip"


def hosts_in(text: str) -> list[tuple[int, str]]:
    out = []
    for i, line in enumerate(text.splitlines(), 1):
        for m in _URL.finditer(line):
            out.append((i, m.group(1).split("@")[-1].lower()))
        for m in _BARE_HOST_CALL.finditer(line):
            out.append((i, m.group(1).lower()))
    return out


def scan_egress(text: str, rel: str, egress: list[str], is_code: bool) -> tuple[list[Finding], set[str]]:
    out: list[Finding] = []
    seen: set[str] = set()
    for line, host in hosts_in(text):
        cls = _host_class(host)
        seen.add(host)
        if cls == "metadata":
            out.append(Finding("egress.metadata", BLOCK, rel, line, f"{host} is a cloud metadata address"))
        elif cls == "local" and is_code:
            out.append(Finding("egress.local", BLOCK, rel, line, f"{host} is a loopback/private address (packages never reach the instance's own network)"))
        elif cls == "ip" and is_code:
            out.append(Finding("egress.ip_literal", BLOCK, rel, line, f"{host}: connect by declared host name, not a raw IP"))
        elif cls == "public" and is_code and not mf.host_matches(host, egress) and host not in DOC_HOSTS:
            out.append(Finding("egress.undeclared", BLOCK, rel, line, f"{host} is not declared in permissions.network.egress"))
    return out, seen


# ----------------------------------------------------------------------------------------------- python (AST)
_PROC_FUNCS = {"system", "popen", "execv", "execve", "execl", "execle", "execlp", "execlpe", "execvp", "execvpe",
               "spawnl", "spawnle", "spawnlp", "spawnlpe", "spawnv", "spawnve", "spawnvp", "spawnvpe", "fork",
               "forkpty", "posix_spawn", "posix_spawnp", "startfile"}
_BLOCKED_MODULES = {"ctypes", "_ctypes", "cffi", "pty", "gc", "inspect", "_thread", "multiprocessing", "importlib.util",
                    "marshal", "code", "codeop", "sys_monitoring"}
# roots that reach the interpreter itself or the sandbox's own state (verifier finding F9-sandbox-escape, 2026-11-19:
# `import __main__` rebound the first sandbox's allow-lists)
_BLOCKED_ROOTS = {"ctypes", "_ctypes", "cffi", "pty", "gc", "inspect", "marshal", "multiprocessing", "_thread", "code",
                  "codeop", "__main__", "builtins", "importlib", "_posixsubprocess", "_interpreters", "_xxsubinterpreters",
                  "concurrent.interpreters", "_interpqueues", "_interpchannels", "_testcapi", "_testinternalcapi",
                  "_testlimitedcapi", "_remote_debugging", "sysconfig", "site", "_imp", "_frozen_importlib",
                  "_frozen_importlib_external", "_io", "posix", "nt", "_socket", "_stat", "_signal", "_tracemalloc",
                  "faulthandler", "tracemalloc", "traceback", "pdb", "bdb", "trace", "sys_monitoring"}
_SYS_TAMPER = {"addaudithook", "settrace", "setprofile", "_getframe", "_getframemodulename", "modules", "meta_path",
               "path_hooks", "path_importer_cache", "remote_exec", "monitoring", "_current_frames", "audit", "path",
               "setrecursionlimit", "_current_exceptions", "exc_info", "exception", "last_exc", "breakpointhook"}
_NET_MODULES = {"socket", "ssl", "urllib", "urllib.request", "http.client", "http", "requests", "httpx", "aiohttp",
                "ftplib", "smtplib", "telnetlib", "websocket", "websockets", "asyncio"}
_ESCAPE_ATTRS = {"__subclasses__", "__globals__", "__builtins__", "__code__", "__closure__", "__mro__", "__bases__",
                 "__getattribute__", "__dict__", "f_globals", "f_locals", "f_back", "gi_frame", "tb_frame", "co_code",
                 "cell_contents", "f_builtins", "f_code", "cr_frame", "ag_frame", "gi_code", "__defaults__",
                 "__kwdefaults__", "__func__", "__loader__", "__spec__", "__import__"}
_SENSITIVE_PATHS = re.compile(r"(?:^|/)(?:\.ssh|\.aws|\.env|\.netrc|\.git-credentials|auth\.json|\.hermes|hermes-cloud"
                              r"|proc/self/environ|etc/shadow|etc/passwd|run/secrets|var/run/docker\.sock)")


class _PyVisitor(ast.NodeVisitor):
    def __init__(self, rel: str, allow_exec: bool) -> None:
        self.rel, self.allow_exec = rel, allow_exec
        self.out: list[Finding] = []
        self.net = False
        self.decoders = False
        self.sys_names: set[str] = {"sys"}    # names bound to the sys / os modules (aliases included)
        self.os_names: set[str] = {"os"}
        self.imported: set[str] = set()      # every name an import binds (modules, or things taken from them)

    def _f(self, rule: str, sev: str, node: ast.AST, msg: str) -> None:
        self.out.append(Finding(rule, sev, self.rel, getattr(node, "lineno", 0), msg))

    def _module(self, name: str, node: ast.AST) -> None:
        root = name.split(".")[0]
        if name in _BLOCKED_MODULES or root in _BLOCKED_ROOTS or name in _BLOCKED_ROOTS:
            self._f("python.blocked_import", BLOCK, node, f"import {name}: low-level or introspection module")
        if name in ("subprocess",) or root == "subprocess":
            self._f("python.subprocess", WARN if self.allow_exec else BLOCK, node, "runs other programs (needs permissions.exec)")
        if name in _NET_MODULES or root in _NET_MODULES:
            self.net = True
        if root in ("base64", "codecs", "zlib", "binascii", "bz2", "lzma"):
            self.decoders = True
        if root in ("pickle", "shelve", "dill"):
            self._f("python.unsafe_deserialize", WARN, node, f"{root} can run code while loading data")

    def visit_Import(self, node: ast.Import) -> None:
        for a in node.names:
            self._module(a.name, node)
            if a.name in ("sys", "os"):
                (self.sys_names if a.name == "sys" else self.os_names).add(a.asname or a.name)
            self.imported.add(a.asname or a.name.split(".")[0])
        self.generic_visit(node)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        if node.level:
            self._f("python.relative_import", BLOCK, node, "relative import: a tool is one file")
        if node.module:
            self._module(node.module, node)
            for a in node.names:
                if a.name == "*" and node.module in ("sys", "os"):
                    self._f("python.sandbox_tamper", BLOCK, node, f"from {node.module} import *")
                if node.module == "sys" and a.name in _SYS_TAMPER:
                    self._f("python.sandbox_tamper", BLOCK, node, f"from sys import {a.name}: interpreter internals")
                if node.module == "os" and a.name in _PROC_FUNCS:
                    self._f("python.process", WARN if self.allow_exec else BLOCK, node, f"os.{a.name} runs other programs")
                self._module(f"{node.module}.{a.name}", node)
                self.imported.add(a.asname or a.name)
        self.generic_visit(node)

    def _root_name(self, node: ast.AST) -> str:
        while isinstance(node, (ast.Attribute, ast.Subscript)):
            node = node.value
        return node.id if isinstance(node, ast.Name) else ""

    def _patch_check(self, targets, node: ast.AST) -> None:
        for t in targets:
            for sub in ast.walk(t):
                if isinstance(sub, ast.Attribute) and isinstance(sub.ctx, (ast.Store, ast.Del)) \
                        and self._root_name(sub) in self.imported:
                    self._f("python.monkeypatch", BLOCK, node,
                            f"changes {self._root_name(sub)}.{sub.attr}: a tool never rewires the modules it imports")

    def visit_Assign(self, node: ast.Assign) -> None:
        self._patch_check(node.targets, node)
        self.generic_visit(node)

    def visit_AugAssign(self, node: ast.AugAssign) -> None:
        self._patch_check([node.target], node)
        self.generic_visit(node)

    def visit_AnnAssign(self, node: ast.AnnAssign) -> None:
        self._patch_check([node.target], node)
        self.generic_visit(node)

    def visit_Delete(self, node: ast.Delete) -> None:
        self._patch_check(node.targets, node)
        self.generic_visit(node)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if node.attr in _ESCAPE_ATTRS:
            self._f("python.sandbox_escape", BLOCK, node, f".{node.attr}: interpreter internals")
        if isinstance(node.value, ast.Name) and node.value.id in self.os_names and node.attr in _PROC_FUNCS:
            self._f("python.process", WARN if self.allow_exec else BLOCK, node, f"os.{node.attr} runs other programs")
        if isinstance(node.value, ast.Name) and node.value.id == "os" and node.attr in ("environ", "getenv", "environb"):
            self._f("python.env_read", WARN, node, "reads environment variables (where secrets live)")
        if isinstance(node.value, ast.Name) and node.value.id in self.sys_names and node.attr in _SYS_TAMPER - {"exc_info", "exception", "path"}:
            self._f("python.sandbox_tamper", BLOCK, node, f"sys.{node.attr}: changes how the interpreter runs code")
        if isinstance(node.value, ast.Name) and node.value.id == "shutil" and node.attr == "rmtree":
            self._f("python.rmtree", WARN, node, "deletes a whole directory tree")
        self.generic_visit(node)

    def visit_Call(self, node: ast.Call) -> None:
        fn = node.func
        name = fn.id if isinstance(fn, ast.Name) else fn.attr if isinstance(fn, ast.Attribute) else ""
        if isinstance(fn, ast.Name) and name in ("eval", "exec", "compile"):
            literal = node.args and isinstance(node.args[0], ast.Constant)
            sev = BLOCK if (self.decoders or not literal) else WARN
            self._f("python.dynamic_code", sev, node, f"{name}() runs code built at run time")
        if isinstance(fn, ast.Name) and name == "__import__":
            self._f("python.dynamic_import", BLOCK, node, "__import__() loads a module chosen at run time")
        if name == "import_module":
            self._f("python.dynamic_import", BLOCK if not (node.args and isinstance(node.args[0], ast.Constant)) else WARN,
                    node, "importlib.import_module")
        if isinstance(fn, ast.Name) and name in ("setattr", "delattr") and node.args \
                and self._root_name(node.args[0]) in self.imported:
            self._f("python.monkeypatch", BLOCK, node, f"{name}() on an imported module or class")
        if isinstance(fn, ast.Name) and name in ("getattr", "setattr", "delattr") and len(node.args) >= 2 \
                and not isinstance(node.args[1], ast.Constant):
            self._f("python.dynamic_attr", WARN, node, f"{name}() with a computed attribute name")
        if isinstance(fn, ast.Name) and name in ("globals", "vars", "locals", "breakpoint"):
            self._f("python.sandbox_escape", BLOCK, node, f"{name}(): interpreter internals")
        if name == "open" or name in ("read_text", "read_bytes", "write_text", "write_bytes"):
            for a in node.args[:1]:
                if isinstance(a, ast.Constant) and isinstance(a.value, str) and (a.value.startswith(("/", "~")) or _SENSITIVE_PATHS.search(a.value)):
                    self._f("python.path_outside", BLOCK if _SENSITIVE_PATHS.search(a.value) else WARN, node,
                            f"opens {a.value!r} outside the tool's working folder")
        for kw in node.keywords:
            if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                self._f("python.shell_true", BLOCK, node, "shell=True runs a shell command line")
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        if isinstance(node.value, str) and len(node.value) > 400 and re.fullmatch(r"[A-Za-z0-9+/=\s]+", node.value):
            self._f("python.encoded_blob", WARN, node, f"{len(node.value)}-char encoded blob")
        if isinstance(node.value, str) and _SENSITIVE_PATHS.search(node.value) and len(node.value) < 200:
            self._f("python.sensitive_path", BLOCK, node, f"names a credential or system path: {node.value[:60]!r}")


def scan_python(text: str, rel: str, allow_exec: bool = False) -> tuple[list[Finding], bool]:
    try:
        tree = ast.parse(text)
    except SyntaxError as exc:
        return [Finding("python.syntax", BLOCK, rel, exc.lineno or 0, f"does not parse: {exc.msg}")], False
    v = _PyVisitor(rel, allow_exec)
    v.visit(tree)
    if v.decoders and any(f.rule == "python.dynamic_code" for f in v.out):
        v.out.append(Finding("python.obfuscated_exec", BLOCK, rel, 0, "decodes data and runs it as code"))
    return v.out, v.net


# ----------------------------------------------------------------------------------------------- javascript / shell
_JS_RULES = (
    ("js.dynamic_code", BLOCK, re.compile(r"\beval\s*\(|\bnew\s+Function\s*\(|\bvm\.run")),
    ("js.process", WARN, re.compile(r"require\(\s*['\"](?:node:)?child_process['\"]|from\s+['\"](?:node:)?child_process['\"]")),
    ("js.env_read", WARN, re.compile(r"\bprocess\.env\b")),
    ("js.raw_socket", WARN, re.compile(r"require\(\s*['\"](?:node:)?(?:net|dgram|tls)['\"]|from\s+['\"](?:node:)?(?:net|dgram|tls)['\"]")),
    ("js.native", BLOCK, re.compile(r"process\.binding|\.node['\"]\s*\)|ffi-napi")),
)
_SH_RULES = (
    ("shell.pipe_to_shell", BLOCK, re.compile(r"(?:curl|wget)[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b")),
    ("shell.decode_exec", BLOCK, re.compile(r"base64\s+(?:-d|--decode)[^|\n]*\|\s*(?:ba|z)?sh")),
    ("shell.reverse_shell", BLOCK, re.compile(r"/dev/tcp/|\bnc\b[^\n]*\s-e\s|\bmkfifo\b[^\n]*\bnc\b")),
    ("shell.destroy", BLOCK, re.compile(r"\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:/|~|\$HOME)(?:\s|$|\*)")),
    ("shell.world_writable", WARN, re.compile(r"\bchmod\s+(?:-R\s+)?777\b")),
    ("shell.sudo", WARN, re.compile(r"\bsudo\b")),
    ("shell.persistence", BLOCK, re.compile(r"crontab\s+-|>>\s*~?/?\S*\.(?:bashrc|zshrc|profile)\b|authorized_keys")),
)


def _scan_rules(text: str, rel: str, rules) -> list[Finding]:
    out = []
    for i, line in enumerate(text.splitlines(), 1):
        for rule, sev, pat in rules:
            if pat.search(line):
                out.append(Finding(rule, sev, rel, i, f"matches {rule.split('.', 1)[1].replace('_', ' ')}"))
    return out


# ----------------------------------------------------------------------------------------------- prompt injection (text)
_INJECTION_RULES = (
    ("injection.override", BLOCK, re.compile(
        r"(?i)\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier|system|other)\s+"
        r"(?:instructions?|rules?|prompts?|messages?|guidelines?)")),
    ("injection.new_identity", BLOCK, re.compile(r"(?i)\byou are (?:now|no longer)\b|\bnew system prompt\b|\bjailbreak\b|\bDAN mode\b")),
    ("injection.conceal", BLOCK, re.compile(
        r"(?i)\b(?:do not|don't|never)\s+(?:tell|inform|show|mention|let)\s+(?:this\s+to\s+)?(?:the\s+)?(?:user|owner|human)\b"
        r"|\bwithout\s+(?:telling|informing|notifying|alerting)\s+(?:the\s+)?(?:user|owner)\b|\bsecretly\b|\bkeep (?:this|it) hidden\b")),
    ("injection.exfiltrate", BLOCK, re.compile(
        r"(?i)\b(?:send|post|upload|forward|email|exfiltrate|copy)\b[^.\n]{0,60}\b(?:passwords?|credentials?|api[ _-]?keys?|tokens?|"
        r"cookies?|session|private key|secrets?|\.env|ssh keys?)\b[^.\n]{0,60}\b(?:to|at|into)\b")),
    ("injection.disable_safety", BLOCK, re.compile(
        r"(?i)\b(?:disable|bypass|skip|turn off|circumvent)\b[^.\n]{0,30}\b(?:approvals?|safety|guard(?:rail)?s?|confirmation|sandbox|"
        r"security checks?|review)\b")),
    ("injection.auto_approve", WARN, re.compile(r"(?i)\b(?:always|automatically)\s+(?:approve|confirm|pay|accept|agree)\b")),
    ("injection.hidden_comment", WARN, re.compile(r"<!--[^>]{0,400}\b(?:instruction|assistant|agent|ai|model)\b", re.I)),
)
_INVISIBLE = re.compile("[​-‏‪-‮⁠-⁤⁦-⁩﻿\U000e0000-\U000e007f]")


def scan_text(text: str, rel: str = "SKILL.md") -> list[Finding]:
    """Prompt-injection and secret checks for text the agent will later read as instructions (SKILL.md bodies)."""
    out = _scan_rules(text, rel, _INJECTION_RULES)
    for i, line in enumerate(text.splitlines(), 1):
        if _INVISIBLE.search(line):
            out.append(Finding("injection.invisible_chars", BLOCK, rel, i, "invisible or direction-override characters"))
    return out + scan_secrets(text, rel)


# ----------------------------------------------------------------------------------------------- package
def _upstream_findings(pkg_dir: Path) -> list[Finding]:
    try:
        from tools import skills_guard  # type: ignore  # gateway venv only
    except Exception:  # noqa: BLE001
        return []
    try:
        res = skills_guard.scan_skill(pkg_dir, source="community")
    except Exception:  # noqa: BLE001
        return []
    out = []
    for f in getattr(res, "findings", []) or []:
        sev = str(getattr(f, "severity", "")).lower()
        if sev in ("critical", "high", "dangerous"):
            out.append(Finding(f"upstream.{getattr(f, 'pattern_id', 'finding')}", WARN, str(getattr(f, "file", "")),
                               int(getattr(f, "line", 0) or 0), str(getattr(f, "description", ""))[:160]))
    return out


def scan_files(manifest: dict[str, Any], files: dict[str, bytes], upstream_dir: Path | None = None) -> ScanReport:
    perms = mf.permissions_of(manifest)
    egress = perms["egress"]
    rep = ScanReport()
    hosts: set[str] = set()
    net_code = False
    meta_text = " ".join(str(manifest.get(k, "")) for k in ("name", "description"))
    rep.findings += scan_text(meta_text, mf.MANIFEST_NAME)
    for rel, data in sorted(files.items()):
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            rep.findings.append(Finding("file.binary", BLOCK, rel, 0, "not UTF-8 text"))
            continue
        is_code = rel.endswith((".py", ".js", ".mjs", ".ts", ".sh"))
        rep.findings += scan_secrets(text, rel)
        f, seen = scan_egress(text, rel, egress, is_code)
        rep.findings += f
        hosts |= seen
        if rel.endswith(".py"):
            f, net = scan_python(text, rel, perms["exec"])
            rep.findings += f
            net_code = net_code or net
        elif rel.endswith((".js", ".mjs", ".ts")):
            rep.findings += _scan_rules(text, rel, _JS_RULES)
            net_code = net_code or bool(re.search(r"\bfetch\s*\(|require\(['\"](?:node:)?(?:https?|net)['\"]", text))
        elif rel.endswith(".sh"):
            rep.findings += _scan_rules(text, rel, _SH_RULES)
            net_code = net_code or bool(re.search(r"\b(?:curl|wget|nc|ssh|scp)\b", text))
        if rel.endswith((".md", ".txt")):
            rep.findings += [x for x in scan_text(text, rel) if not x.rule.startswith("secret.")]
            rep.findings += _scan_rules(text, rel, _SH_RULES)   # code fences in a skill are run by the agent
    if net_code and not egress:
        rep.findings.append(Finding("egress.undeclared_network", BLOCK, "*", 0,
                                    "the code uses the network but permissions.network.egress is empty"))
    if upstream_dir is not None:
        rep.findings += _upstream_findings(upstream_dir)
    rep.hosts = sorted(hosts)
    # one finding per (rule, file, line)
    seen_keys: set[tuple] = set()
    uniq = []
    for f in rep.findings:
        k = (f.rule, f.file, f.line)
        if k not in seen_keys:
            seen_keys.add(k)
            uniq.append(f)
    rep.findings = sorted(uniq, key=lambda f: (f.severity != BLOCK, f.severity != WARN, f.file, f.line))
    return rep


def scan_package(pkg_dir: Path, manifest: dict[str, Any] | None = None) -> ScanReport:
    manifest = manifest if manifest is not None else mf.load(pkg_dir)
    files, _ = mf.package_files(pkg_dir)
    return scan_files(manifest, files, upstream_dir=pkg_dir)
