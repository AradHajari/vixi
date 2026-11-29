"""Coding support (docs/CODING.md): the file change history hooks, ``code_outline``, ``file_changes`` and the verify nudge.

- pre_llm_call: a new turn of a chat (changes.Tracker.begin) and the one-shot note of what the user undid in the app.
- pre_tool_call: the "before" snapshot ahead of the turn's first file-changing call.
- post_llm_call: the turn ended, store its record.
- post_tool_call + pre_verify: after code edits with no run / check since the last edit, one nudge per turn.
  Edits made through the shell count too (default on; off with VIXI_SHELL_EDIT_NUDGE=0 / hermes_cloud.shell_edit_nudge: false).
Stdlib only.
"""
from __future__ import annotations

import ast
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from . import changes, shell_edits as _shell

log = logging.getLogger("hermes_cloud.coding")

CODE_EXT = frozenset({
    ".py", ".pyi", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".go", ".rs", ".java", ".kt", ".kts", ".scala", ".rb",
    ".php", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".swift", ".m", ".dart", ".ex", ".exs", ".lua", ".sh", ".bash",
    ".sql", ".vue", ".svelte", ".css", ".scss", ".html", ".r", ".jl",
})
EDIT_TOOLS = frozenset({"write_file", "patch"})
CHECK_TOOLS = frozenset({"terminal", "execute_code", "browser_exec", "process_manage", "delegate_task", "node_run"})
_root_cache: dict[str, str] = {}


def _root(session_id: Any) -> tuple[str, bool]:
    """(root chat id, is this the root itself). Helpers' changes belong to the root chat's turn."""
    sid = str(session_id or "").strip()
    if not sid:
        return "", False
    if sid not in _root_cache:
        try:
            from . import time_common as tc
            _root_cache[sid] = tc.attribution(sid).get("vixi_session") or sid
        except Exception:  # noqa: BLE001
            _root_cache[sid] = sid
        if len(_root_cache) > 2000:
            _root_cache.clear()
    r = _root_cache.get(sid, sid)
    return r, r == sid


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(str(p.get("text") or "") for p in content if isinstance(p, dict) and p.get("type") in (None, "text"))
    return str(content or "")


# ------------------------------------------------------------------------------------------------------ hooks
_turn_state: dict[str, dict[str, float]] = {}
_shell_paths: dict[str, list[str]] = {}   # per chat: source files this turn edited through the shell (flag-gated)
_turn_checks: dict[str, list[tuple[str, int, bool]]] = {}   # per chat: checks run since the last code edit (cmd, exit, red)
_turn_task: dict[str, str] = {}                              # per chat: this turn's user request (for the review message)
_mu = threading.Lock()


def pre_llm_call(session_id: Any = None, turn_id: Any = None, user_message: Any = None, **_: Any):
    sid, is_root = _root(session_id)
    if not sid or not is_root:
        return None
    with _mu:
        _turn_state[sid] = {"edit": 0.0, "check": 0.0, "nudged": 0.0}
        _shell_paths.pop(sid, None)
        _turn_checks[sid] = []
        _turn_task[sid] = _text(user_message)
    try:
        changes.TRACKER.begin(sid, str(turn_id or ""), _text(user_message))
    except Exception:  # noqa: BLE001
        log.warning("changes: begin failed", exc_info=True)
    try:
        note = changes.take_notice(sid)
    except Exception:  # noqa: BLE001
        note = None
    return {"context": note} if note else None


def pre_tool_call(tool_name: str = "", session_id: Any = None, args: Any = None, **_: Any):
    if tool_name in changes.MUTATING:
        sid, _is_root = _root(session_id)
        if sid:
            changes.TRACKER.before_tool(sid, tool_name, args if isinstance(args, dict) else {})
    return None


def post_tool_call(tool_name: str = "", session_id: Any = None, args: Any = None, result: Any = None, **_: Any) -> None:
    sid, _is_root = _root(session_id)
    if not sid:
        return
    shell = None
    if tool_name == "terminal" and shell_edit_enabled():
        try:
            shell = shell_edits(str((args or {}).get("command") or "") if isinstance(args, dict) else "")
        except Exception:  # noqa: BLE001 - a parse problem must never break a tool call
            log.debug("coding: shell edit parse failed", exc_info=True)
    with _mu:
        st = _turn_state.setdefault(sid, {"edit": 0.0, "check": 0.0, "nudged": 0.0})
        if tool_name in EDIT_TOOLS and _touches_code(args):
            st["edit"] = time.time()
            _turn_checks[sid] = []
        elif shell and shell.paths:
            st["edit"] = time.time()   # the same call may also run something after its edit (shell.ran_after)
            if shell.ran_after:
                st["check"] = time.time() + 1e-6
            seen = _shell_paths.setdefault(sid, [])
            seen.extend(p for p in shell.paths if p not in seen)
            if shell.ran_after:
                pass
            else:
                _turn_checks[sid] = []
        elif tool_name in CHECK_TOOLS:
            st["check"] = time.time()
            if tool_name == "terminal":
                cmd, code, red = _check_facts(args, result)
                if cmd:
                    _turn_checks.setdefault(sid, []).append((cmd, code, red))


def post_llm_call(session_id: Any = None, **_: Any) -> None:
    sid, is_root = _root(session_id)
    if sid and is_root:
        changes.TRACKER.finish(sid)


def shell_edit_enabled() -> bool:
    """Count terminal edits (sed -i, heredocs, tee, git apply, python writes ...) as edits for the verify nudge.
    Default ON (2026-11-21); off with VIXI_SHELL_EDIT_NUDGE=0 or config hermes_cloud.shell_edit_nudge: false. It only fires when a
    terminal command edited a source file and nothing ran after it, once per turn (docs/benchmarks/swebench-verified/LOG.md)."""
    v = os.environ.get("VIXI_SHELL_EDIT_NUDGE")
    if v is not None:
        return v.strip().lower() in ("1", "true", "yes", "on")
    try:
        from hermes_cli.config import load_config_readonly
        c = (load_config_readonly() or {}).get("hermes_cloud")
        return bool(c.get("shell_edit_nudge", True)) if isinstance(c, dict) else True
    except Exception:  # noqa: BLE001
        return True


def _is_code(path: str) -> bool:
    return Path(str(path)).suffix.lower() in CODE_EXT


def shell_edits(command: str) -> _shell.ShellEdits:
    """Source files a terminal command edits (see shell_edits.py)."""
    return _shell.parse(command, _is_code)


def _touches_code(args: Any) -> bool:
    if not isinstance(args, dict):
        return False
    return any(Path(p).suffix.lower() in CODE_EXT for p in changes._paths_of(args))


VERIFY_NUDGE = ("You edited code ({files}) and have not run anything since the last edit. Before you finish: run the one "
                "targeted check that proves it works (the test, a build/type check, running the script, or loading the page "
                "and looking), then answer with the result. If it truly cannot be checked here, say so in one line and why.")


def _record_shell_nudge(sid: str, paths: list[str]) -> None:
    """A durable trace that the nudge fired for shell-only edits (the nudge row itself is stripped from stored chats)."""
    log.info("coding: verify nudge for shell-only edits in %s: %s", sid, paths)
    try:
        d = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes") / "vixi"
        d.mkdir(parents=True, exist_ok=True)
        with open(d / "shell-edit-nudges.jsonl", "a") as f:
            f.write(json.dumps({"ts": time.time(), "session": sid, "paths": paths[:8]}) + "\n")
    except OSError:
        pass
# --- review gate (VIXI_CODE_REVIEW=1 or config hermes_cloud.code_review: true; default off) -------------------------
# One structured review turn after code edits, from this trusted place (a user-role turn the runtime appends, never text
# inside a tool result): the request again, the edit/check facts the plugin saw (what ran after the last edit and whether
# it was red), and a checklist: read the whole diff, one run per behaviour the request names, sibling code paths with the
# same pattern, a failing check is fixed or shown to fail without the change. It replaces the plain verify nudge.
REVIEW_NUDGE = """[Self-review before you finish] You edited code ({files}). Check the change against the request with tools, not by reasoning.

Request (excerpt):
{task}

{checks}
Do this now, then answer:
1. Run `git diff` and read your whole change as a reviewer would.
2. List every distinct behaviour the request names (each input type, direction, code path, exception type, caller). For each one, run something that shows it works now. For a bug, the reproduction must fail on the original code (`git stash`, run it, `git stash pop`) and pass now.
3. Search the repository (grep) for other places with the same pattern as the lines you changed; fix them if the request covers them.
4. A failing or erroring check must be fixed, or shown with `git stash` to fail without your change. Do not call a failure expected without that evidence.
5. Then give your final answer in a few lines, including what you ran."""
_RED = re.compile(r"(\b\d+ (?:failed|errors?)\b|^FAILED\b|^FAIL:|^ERROR:|Traceback \(most recent call last\)|AssertionError)", re.M)
_TASK_CAP = 3000


def review_enabled() -> bool:
    v = os.environ.get("VIXI_CODE_REVIEW")
    if v is not None:
        return v.strip().lower() in ("1", "true", "yes", "on")
    try:
        from hermes_cli.config import load_config_readonly
        c = (load_config_readonly() or {}).get("hermes_cloud")
        return bool(isinstance(c, dict) and c.get("code_review"))
    except Exception:  # noqa: BLE001
        return False


def _check_facts(args: Any, result: Any) -> tuple[str, int, bool]:
    """(command, exit code, looks red) of a terminal result; the exit code of a piped check can hide a failure, so the output
    is read for the usual failure markers too."""
    cmd = str((args or {}).get("command") or "").strip().replace("\n", " ") if isinstance(args, dict) else ""
    code, out = 0, ""
    try:
        d = json.loads(result) if isinstance(result, str) else (result if isinstance(result, dict) else {})
        code = int(d.get("exit_code") or 0)
        out = str(d.get("output") or "")
    except (TypeError, ValueError):
        pass
    return cmd[:160], code, bool(code or _RED.search(out[-3000:]))


def _checks_text(checks: list[tuple[str, int, bool]]) -> str:
    if not checks:
        return "You have not run anything since your last edit."
    lines = [f"- `{c}` -> exit {x}" + (" (output shows failures)" if red else "") for c, x, red in checks[-4:]]
    red = any(r for _c, _x, r in checks[-4:])
    return "Commands you ran since your last edit:\n" + "\n".join(lines) + (
        "\nAt least one of them looks red." if red else "")


def pre_verify(session_id: Any = None, changed_paths: Any = None, attempt: int = 0, **_: Any):
    """One nudge per turn when code was edited after the last run/check (with the review gate on: one review turn after
    any code edit)."""
    sid, _is_root = _root(session_id)
    paths = [str(p) for p in (changed_paths or []) if Path(str(p)).suffix.lower() in CODE_EXT]
    if not sid or attempt:
        return None
    if shell_edit_enabled():   # source files edited through the shell (core only reports write_file / patch edits)
        paths += [p for p in _shell_paths.get(sid, []) if p not in paths]
    if not paths:
        return None
    review = review_enabled()
    with _mu:
        st = _turn_state.get(sid) or {}
        if st.get("nudged") or (not review and st.get("edit", 0.0) <= st.get("check", 0.0)):
            return None
        st["nudged"] = time.time()
        checks = list(_turn_checks.get(sid) or [])
        task = _turn_task.get(sid, "")
    shown = ", ".join(os.path.basename(p) for p in paths[:4]) + (f" +{len(paths) - 4}" if len(paths) > 4 else "")
    if shell_edit_enabled() and not changed_paths:
        _record_shell_nudge(sid, paths)
    if review:
        task = task if len(task) <= _TASK_CAP else task[:_TASK_CAP] + " [...]"
        return {"action": "continue", "message": REVIEW_NUDGE.format(files=shown, task=task.strip(), checks=_checks_text(checks))}
    return {"action": "continue", "message": VERIFY_NUDGE.format(files=shown)}


# ------------------------------------------------------------------------------------------------------ code_outline
CODE_OUTLINE_SCHEMA = {
    "name": "code_outline",
    "description": (
        "Map of a code file: its classes, functions, methods and other top-level definitions with line ranges (and the "
        "file's line count), without reading the whole file. Use it before reading or editing a big file, then read_file "
        "with offset/limit on just the part you need. With `symbol`, returns that definition's range (Class.method works)."),
    "parameters": {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "File path (relative to the workspace folder, or absolute)."},
            "symbol": {"type": "string", "description": "Optional: one definition to locate, e.g. 'parse_args' or 'Cart.total'."},
        },
        "required": ["path"],
    },
}

_REGEX_DEFS = [
    # (extensions, kind, pattern) - first group is the name
    ((".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte"), "function",
     r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)"),
    ((".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte"), "class",
     r"^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)"),
    ((".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte"), "const",
     r"^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function|[A-Za-z_$][\w$]*\s*=>|React\.|memo|forwardRef|styled)"),
    ((".ts", ".tsx"), "type", r"^\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)"),
    ((".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"), "method",
     r"^\s{2,}(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?::\s*[^={]+)?\{\s*$"),
    ((".go",), "func", r"^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)"),
    ((".go",), "type", r"^type\s+([A-Za-z_]\w*)"),
    ((".rs",), "fn", r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)"),
    ((".rs",), "type", r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|impl(?:<[^>]*>)?|mod)\s+([A-Za-z_]\w*)"),
    ((".java", ".kt", ".kts", ".scala", ".cs", ".swift", ".dart"), "class",
     r"^\s*(?:(?:public|private|protected|internal|abstract|final|sealed|data|open|static|partial)\s+)*(?:class|interface|enum|struct|object|record|protocol|extension)\s+([A-Za-z_]\w*)"),
    ((".java", ".cs", ".dart"), "method",
     r"^\s+(?:(?:public|private|protected|internal|static|final|abstract|override|async|virtual|synchronized)\s+)+[\w<>\[\],.? ]+\s+([A-Za-z_]\w*)\s*\("),
    ((".kt", ".kts", ".swift", ".scala"), "func", r"^\s*(?:[a-z]+\s+)*(?:fun|func|def)\s+(?:<[^>]*>\s*)?([A-Za-z_]\w*)"),
    ((".rb",), "def", r"^\s*(?:def|class|module)\s+([A-Za-z_][\w.?!]*)"),
    ((".php",), "function", r"^\s*(?:(?:public|private|protected|static|abstract|final)\s+)*(?:function|class|interface|trait)\s+([A-Za-z_]\w*)"),
    ((".c", ".h", ".cc", ".cpp", ".hpp"), "function",
     r"^(?!\s*(?:if|for|while|switch|return|else)\b)[A-Za-z_][\w\s\*&:<>,]*?\b([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{?\s*$"),
    ((".sh", ".bash"), "function", r"^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{"),
    ((".lua",), "function", r"^\s*(?:local\s+)?function\s+([A-Za-z_][\w.:]*)"),
    ((".ex", ".exs"), "def", r"^\s*(?:defmodule|def|defp|defmacro)\s+([A-Za-z_][\w.?!]*)"),
    ((".css", ".scss"), "rule", r"^([^\s{][^{]*)\{\s*$"),
    ((".sql",), "object", r"^\s*create\s+(?:or\s+replace\s+)?(?:table|view|function|procedure|index|trigger)\s+(?:if\s+not\s+exists\s+)?([\w.\"]+)"),
    ((".md", ".mdx", ".rst"), "heading", r"^(#{1,4}\s+.+)$"),
]


def _resolve(path: str) -> Path:
    p = Path(path).expanduser()
    return p if p.is_absolute() else changes.root() / p


def _python_outline(src: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    tree = ast.parse(src)

    def visit(nodes: list[ast.stmt], prefix: str, depth: int) -> None:
        for n in nodes:
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                start = min([n.lineno] + [d.lineno for d in n.decorator_list])
                kind = "class" if isinstance(n, ast.ClassDef) else ("method" if prefix else "function")
                out.append({"name": prefix + n.name, "kind": kind, "line": start, "end": n.end_lineno or n.lineno, "depth": depth})
                if isinstance(n, ast.ClassDef):
                    visit(n.body, prefix + n.name + ".", depth + 1)
            elif isinstance(n, (ast.Assign, ast.AnnAssign)) and depth == 0:
                targets = n.targets if isinstance(n, ast.Assign) else [n.target]
                for t in targets:
                    if isinstance(t, ast.Name) and (t.id.isupper() or (n.end_lineno or n.lineno) - n.lineno >= 3):
                        out.append({"name": t.id, "kind": "const", "line": n.lineno, "end": n.end_lineno or n.lineno, "depth": 0})
    visit(tree.body, "", 0)
    return out


def _ctags_outline(path: Path) -> list[dict[str, Any]] | None:
    exe = shutil.which("ctags")
    if not exe:
        return None
    try:
        p = subprocess.run([exe, "--output-format=json", "--fields=+neKS", "--extras=-F", "-f", "-", str(path)],
                           capture_output=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if p.returncode != 0 or not p.stdout.startswith(b"{"):
        return None
    out = []
    for line in p.stdout.decode("utf-8", "replace").splitlines():
        try:
            t = json.loads(line)
        except ValueError:
            continue
        if t.get("_type") != "tag" or t.get("kind") in ("variable", "local", "parameter", "import", "namespace", "unknown"):
            continue
        scope = t.get("scope")
        name = f"{scope}.{t['name']}" if scope and t.get("scopeKind") in ("class", "struct", "interface", "module", "impl") else t["name"]
        out.append({"name": name, "kind": t.get("kind", ""), "line": t.get("line", 0), "end": t.get("end") or t.get("line", 0),
                    "depth": 1 if scope else 0})
    return out


def _brace_end(lines: list[str], start: int) -> int:
    """End line of a brace block opening at or after ``start`` (1-based), else the start line."""
    depth, opened = 0, False
    for i in range(start - 1, min(len(lines), start - 1 + 5000)):
        s = re.sub(r"(\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|`[^`]*`|//.*$)", "", lines[i])
        for ch in s:
            if ch == "{":
                depth += 1
                opened = True
            elif ch == "}":
                depth -= 1
        if opened and depth <= 0:
            return i + 1
        if not opened and i - (start - 1) > 3:
            return start
    return start


def _regex_outline(path: Path, lines: list[str]) -> list[dict[str, Any]]:
    ext = path.suffix.lower()
    out = []
    pats = [(k, re.compile(p, re.I if ext == ".sql" else 0)) for exts, k, p in _REGEX_DEFS if ext in exts]
    for i, line in enumerate(lines, 1):
        if len(line) > 400:
            continue
        for kind, rx in pats:
            m = rx.match(line)
            if m:
                name = m.group(1).strip()
                if kind == "method" and name in ("if", "for", "while", "switch", "catch", "return", "function"):
                    break
                end = i if kind == "heading" else _brace_end(lines, i)
                out.append({"name": name[:120], "kind": kind, "line": i, "end": end,
                            "depth": 1 if line[:1] in (" ", "\t") else 0})
                break
    return out


def code_outline(params: dict[str, Any], **_: Any) -> str:
    raw = str(params.get("path") or "").strip()
    if not raw:
        return json.dumps({"error": "path is required"})
    path = _resolve(raw)
    try:
        if not path.is_file():
            return json.dumps({"error": f"not a file: {raw}"})
        if path.stat().st_size > 20 * 1024 * 1024:
            return json.dumps({"error": "file over 20 MB: use search_files / read_file ranges or a script"})
        src = path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return json.dumps({"error": str(exc)[:200]})
    lines = src.splitlines()
    syms: list[dict[str, Any]] | None = None
    how = "regex"
    if path.suffix in (".py", ".pyi"):
        try:
            syms, how = _python_outline(src), "python-ast"
        except SyntaxError as exc:
            syms, how = None, f"regex (python syntax error at line {exc.lineno})"
    if syms is None:
        c = _ctags_outline(path)
        if c:
            syms, how = c, "ctags"
    if syms is None:
        syms = _regex_outline(path, lines)
    syms.sort(key=lambda s: (s["line"], -s["end"]))
    want = str(params.get("symbol") or "").strip()
    res: dict[str, Any] = {"path": raw, "lines": len(lines), "bytes": len(src.encode()), "via": how}
    if want:
        hits = [s for s in syms if s["name"] == want] or [s for s in syms if s["name"].split(".")[-1] == want.split(".")[-1]]
        res["matches"] = [{"name": s["name"], "kind": s["kind"], "line": s["line"], "end": s["end"]} for s in hits[:10]]
        if not hits:
            res["hint"] = "not found in the outline: try search_files for the name"
        return json.dumps(res)
    cap = 400
    res["symbols"] = [f"{s['line']}-{s['end']} {'  ' * min(s.get('depth', 0), 3)}{s['kind']} {s['name']}" for s in syms[:cap]]
    if len(syms) > cap:
        res["truncated"] = f"{len(syms) - cap} more; ask with symbol= or search_files"
    if not syms:
        res["hint"] = "no definitions recognised: use search_files, or read_file with offset/limit"
    return json.dumps(res)


# ------------------------------------------------------------------------------------------------------ file_changes
FILE_CHANGES_SCHEMA = {
    "name": "file_changes",
    "description": (
        "This chat's file change history: the last 5 of your messages that changed files (each with its files, +/- lines). "
        "Undo one when the user asks to revert / undo / go back (restores the files as they were before that message; "
        "cascade=true also undoes later messages that touched the same files), redo to re-apply. Older history: git."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["list", "undo", "redo", "diff"]},
            "id": {"type": "string", "description": "Change id from list (undo/redo/diff). Omit for the most recent applicable one."},
            "path": {"type": "string", "description": "diff: the file path from list."},
            "cascade": {"type": "boolean", "description": "undo: also undo later changes to the same files."},
            "force": {"type": "boolean", "description": "Overwrite files changed since (only when the user said so)."},
        },
        "required": ["action"],
    },
}


def file_changes(params: dict[str, Any], **kw: Any) -> str:
    sid, _is_root = _root(kw.get("session_id"))
    if not sid:
        return json.dumps({"error": "no chat"})
    action = str(params.get("action") or "list")
    recs = changes.list_changes(sid)
    if action == "list":
        return json.dumps({"changes": [{**r, "files": r["files"][:40]} for r in recs], "kept": changes.KEEP})
    cid = str(params.get("id") or "")
    if not cid:
        want = "applied" if action in ("undo", "diff") else "undone"
        cand = [r for r in recs if r["state"] == want]
        if not cand:
            return json.dumps({"error": f"nothing to {action}"})
        cid = cand[-1]["id"]
    if action == "diff":
        st, body = changes.diff(sid, cid, str(params.get("path") or ""))
        return json.dumps(body)
    if action not in ("undo", "redo"):
        return json.dumps({"error": "action must be list, undo, redo or diff"})
    st, body = changes.undo_redo(sid, cid, action == "undo", bool(params.get("cascade")), bool(params.get("force")))
    if st == 200:
        # the app's own Undo leaves a notice for the next turn; this one is the agent's own act
        changes.take_notice(sid)
    return json.dumps(body)


def register(ctx) -> None:
    for hook, fn in (("pre_tool_call", pre_tool_call), ("post_tool_call", post_tool_call),
                     ("post_llm_call", post_llm_call), ("pre_verify", pre_verify)):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001 - older gateways
            log.info("coding: hook %s not registered", hook)
    ctx.register_tool(name="code_outline", toolset="hermes_cloud", schema=CODE_OUTLINE_SCHEMA,
                      handler=lambda params, **kw: code_outline(params if isinstance(params, dict) else {}, **kw))
    ctx.register_tool(name="file_changes", toolset="hermes_cloud", schema=FILE_CHANGES_SCHEMA,
                      handler=lambda params, **kw: file_changes(params if isinstance(params, dict) else {}, **kw))
