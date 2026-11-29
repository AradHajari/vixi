"""Big repos and big inputs for the coding agent. Stdlib only.

Four small pieces that keep a coding turn lean without a new agent loop:

- ``repo_map``: a token-budgeted map of the workspace (files ranked by how many OTHER files use the names they define,
  each with its top definitions). One call replaces a dozen ``ls`` / ``read_file`` calls on an unknown repo. Cached per
  file-mtime signature under ``$HERMES_HOME/cache/repomap``.
- ``file_digest``: the way to look at anything big (a 5 MB log, a generated file, a CSV, a pasted stack trace saved as an
  attachment): stats + head + tail + repeated-line templates + error lines with line numbers; ``pattern=`` for matches
  with context, ``chunk=`` / ``lines=`` for a range. Every answer is at most ``DIGEST_MAX`` chars, so the file never
  lands in the chat whole.
- ``transform_tool_result``: a tool result over ``CAP`` chars keeps its head and tail (the error is usually at the end)
  and the full text goes to ``$HERMES_HOME/cache/spillover``; the marker names ``file_digest`` (show more).
- pinned facts and the project memory file: ``pin_fact`` stores constraints and decisions that must survive a
  compaction; ``memory_block`` is what ``pre_llm_call`` injects when the model's context does not hold it (every new
  chat, and again after a compaction): the project's AGENTS.md / CLAUDE.md / .vixi/memory.md plus the pins.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Any

from . import changes, coding, context_state

log = logging.getLogger("hermes_cloud.code_context")

DIGEST_MAX = 7000          # chars of one file_digest / repo_map answer
CAP = 20_000               # chars: a tool result over this is shortened (head + tail)
HEAD, TAIL = 6000, 4000
CHUNK_LINES_BYTES = 9000   # one `chunk` of file_digest
MAP_MAX_FILES = 4000
MAP_READ_MAX = 300_000     # bytes read per file for the map
MAP_TIME_S = 8.0
DEFAULT_MAP_TOKENS = 500
MAP_SYMS = 5               # symbols per file in the default (compact) map
MAP_STUB = "[repo_map result aged out: it was used already; call repo_map again if you need it]"
PINS_MAX, PIN_CHARS = 12, 300
MEMORY_FILES = ("AGENTS.md", "CLAUDE.md", ".vixi/memory.md", ".hermes.md")
MEMORY_CHARS = 5000
MARKER = "[Project memory]"
SKIP_TOOLS = frozenset({"read_file", "file_digest", "repo_map", "code_outline", "file_changes", "file_inspect",
                        "todo_list", "pin_fact", "skill_find", "skill_edit"})
# Only command and search output is cut (audit 2026-11-23). A web page, a document, a browser snapshot or a file the person asked to
# summarize reaches the model whole: cutting the middle of an article is a quality loss for the chats that are not coding.
CAP_TOOLS = frozenset({"terminal", "execute_code", "search_files", "node_run", "process"})
SKIP_DIRS = {".git", "node_modules", "dist", "build", "target", "__pycache__", ".venv", "venv", ".next", ".tox", ".cache",
             "vendor", ".mypy_cache", ".pytest_cache", "coverage", ".idea", ".gradle"}
SKIP_NAMES = re.compile(r"(\.min\.(js|css)|\.lock|-lock\.json|\.map|\.snap|\.svg|\.png|\.jpe?g|\.gif|\.ico|\.pdf|\.zip|\.gz|\.parquet|\.woff2?)$", re.I)
_ID = re.compile(r"[A-Za-z_][A-Za-z0-9_]{3,}")
_STOP = frozenset("self this true false none null return class from import with else elif while pass lambda async await "
                  "const function export default public private static void string int bool list dict type new init main".split())


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data")


def _cache(name: str) -> Path:
    d = _home() / "cache" / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def _root_dir(path: str | None) -> Path:
    p = Path(path).expanduser() if path else changes.root()
    return p if p.is_absolute() else changes.root() / p


# ------------------------------------------------------------------------------------------------------ repo_map
REPO_MAP_SCHEMA = {
    "name": "repo_map",
    "description": ("Compact ranked map (paths + top symbols, ~500 tokens) of a big repo. Only when you do not know where to "
                    "look; for a named symbol, error text or file use search_files or read_file instead. `focus`: task words."),
    "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "focus": {"type": "string"},
                                                    "tokens": {"type": "integer"}}},
}


def _list_files(root: Path) -> list[str]:
    rg = shutil.which("rg")
    out: list[str] = []
    if rg:
        try:
            p = subprocess.run([rg, "--files", "--hidden", "-g", "!.git", "-g", "!node_modules"], cwd=root, capture_output=True,
                               timeout=20)
            out = p.stdout.decode("utf-8", "replace").splitlines()
        except (OSError, subprocess.TimeoutExpired):
            out = []
    if not out:
        for dp, dns, fns in os.walk(root):
            dns[:] = [d for d in dns if d not in SKIP_DIRS and not d.startswith(".")]
            for fn in fns:
                out.append(os.path.relpath(os.path.join(dp, fn), root))
            if len(out) > 50_000:
                break
    keep = []
    for f in out:
        if SKIP_NAMES.search(f) or any(part in SKIP_DIRS for part in f.split("/")[:-1]):
            continue
        keep.append(f)
    return sorted(keep)


def _defs_of(path: Path, src: str) -> list[dict[str, Any]]:
    lines = src.splitlines()
    syms = None
    if path.suffix in (".py", ".pyi"):
        try:
            syms = coding._python_outline(src)
        except (SyntaxError, ValueError):
            syms = None
    if syms is None:
        syms = coding._regex_outline(path, lines)
    return [s for s in syms if s.get("kind") != "heading"]


def build_index(root: Path, deadline: float) -> dict[str, Any]:
    """{files: {rel: {defs: [[name, kind, line]], ids: {identifier: count}, lines}}} for the code files under root."""
    files = _list_files(root)
    idx: dict[str, Any] = {"files": {}, "total_files": len(files), "partial": False}
    for rel in files[:MAP_MAX_FILES]:
        if time.time() > deadline:
            idx["partial"] = True
            break
        p = root / rel
        if p.suffix.lower() not in coding.CODE_EXT:
            continue
        try:
            if p.stat().st_size > 2_000_000:
                continue
            src = p.read_bytes()[:MAP_READ_MAX].decode("utf-8", "replace")
        except OSError:
            continue
        defs = [[s["name"], s["kind"], s["line"]] for s in _defs_of(p, src)][:80]
        ids = Counter(w for w in _ID.findall(src) if w.lower() not in _STOP)
        idx["files"][rel] = {"defs": defs, "ids": dict(ids.most_common(400)), "lines": src.count("\n") + 1}
    return idx


def _signature(root: Path) -> str:
    h = hashlib.sha1(str(root).encode())
    try:
        p = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, timeout=5)
        st = subprocess.run(["git", "-C", str(root), "status", "--porcelain"], capture_output=True, timeout=10)
        if p.returncode == 0:
            h.update(p.stdout + st.stdout)
            return h.hexdigest()[:20]
    except (OSError, subprocess.TimeoutExpired):
        pass
    return h.hexdigest()[:20] + str(int(time.time() // 120))   # no git: a 2 minute cache


_TESTY = re.compile(r"(^|/)(tests?|spec|__tests__)/|test_|_test\.|\.spec\.")


def rank(idx: dict[str, Any], focus: str = "") -> list[tuple[float, str]]:
    """Files by how many OTHER files mention the names they define (the Aider idea, without a graph library)."""
    files = idx["files"]
    users: Counter = Counter()
    for rel, f in files.items():
        for name in f["ids"]:
            users[name] += 1
    words = [w.lower() for w in re.findall(r"[A-Za-z_]{3,}", focus)]
    scored = []
    for rel, f in files.items():
        s = 0.0
        for name, kind, _ in f["defs"]:
            short = name.split(".")[-1]
            others = max(0, users.get(short, 1) - 1)
            if users.get(short, 1) > max(8, len(files) // 20):   # a generic name (op_0, get, run): says nothing
                continue
            s += min(others, 40) * (1.0 if "." not in name else 0.4)
        s = s ** 0.5 if s > 0 else 0.0
        low = rel.lower()
        for w in words:
            if w in low:
                s += 30
            for name, _, _ in f["defs"]:
                if w in name.lower():
                    s += 15
                    break
        if _TESTY.search(low):
            s *= 0.5
        scored.append((s, rel))
    scored.sort(key=lambda t: (-t[0], bool(_TESTY.search(t[1].lower())), -files[t[1]]["lines"], t[1]))
    return scored


def render_map(idx: dict[str, Any], root: Path, focus: str, budget_chars: int, max_syms: int = 14) -> str:
    files = idx["files"]
    top: Counter = Counter(rel.split("/")[0] if "/" in rel else "." for rel in files)
    head = [f"{root.name}: {idx['total_files']} files, {sum(f['lines'] for f in files.values())} code lines"
            + (" (map partial: time limit)" if idx.get("partial") else ""),
            "dirs: " + ", ".join(f"{d}({n})" for d, n in top.most_common(8))]
    out = list(head)
    used = sum(len(x) + 1 for x in out)
    shown = 0
    for score, rel in rank(idx, focus):
        f = files[rel]
        syms = []
        for name, kind, line in f["defs"]:
            if kind in ("const",) and "." in name:
                continue
            syms.append(f"{name}:{line}")
        block = f"{rel} ({f['lines']}L)" + (": " + " ".join(syms[:max_syms]) + (" ..." if len(syms) > max_syms else "") if syms else "")
        if used + len(block) + 1 > budget_chars:
            break
        out.append(block)
        used += len(block) + 1
        shown += 1
    rest = len(files) - shown
    if rest > 0:
        out.append(f"... {rest} more code files (repo_map with focus=, or search_files)")
    return "\n".join(out)


def repo_map(params: dict[str, Any], **_: Any) -> str:
    root = _root_dir(str(params.get("path") or "").strip() or None)
    if not root.is_dir():
        return json.dumps({"error": f"not a folder: {root}"})
    try:
        # Default 500 tokens: an unfocused map of a big repo is mostly noise, and the whole answer is re-sent on every later
        # turn (measured: 1500 made a simple bug-fix cost 3x more input than not calling it; 800 still cost carbon +8k median
        # on a task plain search solves). Ask for `tokens` to widen. Old maps are aged out of the history (age_out_maps).
        tokens = max(300, min(int(params.get("tokens") or DEFAULT_MAP_TOKENS), 4000))
    except (TypeError, ValueError):
        tokens = DEFAULT_MAP_TOKENS
    sig = _signature(root)
    cache = _cache("repomap") / f"{sig}.json"
    idx = None
    try:
        idx = json.loads(cache.read_text())
    except (OSError, ValueError):
        pass
    if idx is None:
        idx = build_index(root, time.time() + MAP_TIME_S)
        try:
            cache.write_text(json.dumps(idx))
            for old in sorted(cache.parent.glob("*.json"), key=lambda p: p.stat().st_mtime)[:-8]:
                old.unlink(missing_ok=True)
        except OSError:
            pass
    return render_map(idx, root, str(params.get("focus") or ""), tokens * 4, MAP_SYMS if tokens <= DEFAULT_MAP_TOKENS else 14)


def age_out_maps(messages: list[dict[str, Any]]) -> int:
    """Replace every repo_map result that is followed by a later assistant turn with MAP_STUB (in place; returns how many).
    The map is only useful for the one turn that reads it; re-sending it on every later call was the carbon bigrepo cost."""
    names: dict[str, str] = {}
    last_assistant = max((i for i, m in enumerate(messages) if m.get("role") == "assistant"), default=-1)
    n = 0
    for i, m in enumerate(messages):
        if m.get("role") == "assistant":
            for tc in m.get("tool_calls") or []:
                names[tc.get("id", "")] = (tc.get("function") or {}).get("name", "")
        elif m.get("role") == "tool" and i < last_assistant and names.get(m.get("tool_call_id", "")) == "repo_map" \
                and m.get("content") != MAP_STUB:
            m["content"] = MAP_STUB
            n += 1
    return n


# ------------------------------------------------------------------------------------------------------ file_digest
FILE_DIGEST_SCHEMA = {
    "name": "file_digest",
    "description": ("Summary of a file over ~30 KB (log, generated file, CSV, attachment); `pattern` regex, `lines` 'a-b' or "
                    "`chunk` N for parts. Replaces read_file for big files."),
    "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "pattern": {"type": "string"},
                                                    "context": {"type": "integer"}, "chunk": {"type": "integer"},
                                                    "lines": {"type": "string"}}, "required": ["path"]},
}
_NORM = [(re.compile(r"\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?"), "<ts>"),
         (re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I), "<uuid>"),
         (re.compile(r"\b0x[0-9a-f]+\b|\b[0-9a-f]{12,}\b", re.I), "<hex>"),
         (re.compile(r"\d+"), "#")]
_ERR = re.compile(r"\b(ERROR|FATAL|CRITICAL|Traceback|Exception|panic|PANIC|segfault|OOM|Unhandled|assertion failed|FAILED)\b")


def _template(line: str) -> str:
    for rx, rep in _NORM:
        line = rx.sub(rep, line)
    return line[:160]


def _clip_line(s: str, n: int = 220) -> str:
    return s if len(s) <= n else s[:n] + f"...(+{len(s) - n})"


def _read_lines(path: Path) -> list[str]:
    return path.read_bytes().decode("utf-8", "replace").splitlines()


def _numbered(lines: list[str], a: int, b: int) -> str:
    return "\n".join(f"{i}: {_clip_line(lines[i - 1], 300)}" for i in range(max(1, a), min(len(lines), b) + 1))


def _cap(text: str, n: int = DIGEST_MAX) -> str:
    return text if len(text) <= n else text[: n - 80].rstrip() + f"\n...(answer cut at {n} chars: narrow with pattern= or lines=)"


def _digest_csv(path: Path, lines: list[str]) -> str:
    rows = list(csv.reader(io.StringIO("\n".join(lines[:2000]))))
    head = rows[0] if rows else []
    cols = []
    for j, name in enumerate(head[:40]):
        vals = [r[j] for r in rows[1:200] if len(r) > j and r[j] != ""]
        num = 0
        for v in vals:
            try:
                float(v)
                num += 1
            except ValueError:
                pass
        kind = "number" if vals and num == len(vals) else "text"
        cols.append(f"{name} ({kind}, e.g. {_clip_line(vals[0], 24) if vals else '-'})")
    return f"CSV: {len(lines) - 1} data rows, {len(head)} columns\ncolumns: " + "; ".join(cols) + "\n" + _numbered(lines, 1, 4)


def _digest_json(path: Path, size: int) -> str | None:
    if size > 60_000_000:
        return None
    try:
        data = json.loads(path.read_bytes())
    except ValueError:
        return None

    def shape(x: Any, depth: int = 0) -> str:
        if isinstance(x, dict):
            keys = list(x)[:12]
            inner = ", ".join(f"{k}: {shape(x[k], depth + 1)}" if depth < 2 else k for k in keys)
            return "{" + inner + (f", ...+{len(x) - 12}" if len(x) > 12 else "") + "}"
        if isinstance(x, list):
            return f"[{len(x)} x {shape(x[0], depth + 1) if x else 'empty'}]"
        return type(x).__name__
    return "JSON shape: " + shape(data)


def _digest_parquet(path: Path) -> str:
    try:
        import pyarrow.parquet as pq  # type: ignore
        f = pq.ParquetFile(str(path))
        return f"Parquet: {f.metadata.num_rows} rows, {f.metadata.num_row_groups} row groups\nschema:\n{f.schema_arrow}"
    except Exception:  # noqa: BLE001
        pass
    try:
        import duckdb  # type: ignore
        rows = duckdb.sql(f"describe select * from read_parquet('{path}')").fetchall()
        n = duckdb.sql(f"select count(*) from read_parquet('{path}')").fetchone()[0]
        return f"Parquet: {n} rows\ncolumns: " + "; ".join(f"{r[0]} {r[1]}" for r in rows)
    except Exception:  # noqa: BLE001
        return ("Parquet file: no reader in this runtime. Use terminal: python -c \"import pandas as pd; "
                "df=pd.read_parquet(PATH); print(df.shape, df.dtypes, df.head())\" (pip install pyarrow if missing).")


_GEN_HEAD = re.compile(r"generated|do not edit|auto-?gen|@generated", re.I)


def _find_generator(path: Path) -> str:
    """Small source files under the workspace that mention this file's name (the generator or build step)."""
    root, needle, hits, seen = changes.root(), path.name.encode(), [], 0
    deadline = time.time() + 3.0
    for dp, dns, fns in os.walk(root):
        dns[:] = [d for d in dns if d not in SKIP_DIRS and not d.startswith(".")]
        for fn in fns:
            p = Path(dp) / fn
            seen += 1
            if p == path or p.suffix.lower() not in coding.CODE_EXT and p.suffix.lower() not in (".sh", ".mk", ".json", ".toml") \
                    and fn != "Makefile":
                continue
            try:
                if p.stat().st_size < 300_000 and needle in p.read_bytes():
                    hits.append(os.path.relpath(p, root))
            except OSError:
                continue
        if len(hits) >= 3 or seen > 5000 or time.time() > deadline:
            break
    return ", ".join(hits[:3])


def _generator_command(path: Path, gen: str) -> str:
    """The concrete command for the first generator file that mentions ``path``: run it in its own folder (it writes the
    output relative to where it runs), or with --out when it takes one; plus where the result must go."""
    root = changes.root()
    for rel in [g.strip() for g in gen.split(",") if g.strip()]:
        gp = root / rel
        if gp.suffix.lower() not in (".py", ".sh", ".js", ".mjs", ".ts"):
            continue
        try:
            src = gp.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        runner = {".py": "python", ".sh": "bash", ".js": "node", ".mjs": "node", ".ts": "npx tsx"}[gp.suffix.lower()]
        d, fn = os.path.dirname(rel), os.path.basename(rel)
        try:
            dest = os.path.relpath(path, root)
        except ValueError:
            dest = path.name
        if "--out" in src:
            return f"python {rel} --out {dest}" if runner == "python" else f"{runner} {rel} --out {dest}"
        opens = re.search(r"open\(\s*[\"']([^\"']*" + re.escape(path.name) + r")[\"']", src)
        if d and opens and "/" not in opens.group(1):
            return f"cd {d} && {runner} {fn} ; then mv {d}/{opens.group(1)} {dest}"
        return f"{runner} {rel} ; the output must end up at {dest}"
    return ""


def generated_hint(path: Path, lines: list[str]) -> str:
    """One short block for any look into a generated file: say it is generated, the exact regeneration command and the
    do-not-stop nudge. '' for a file that is not generated."""
    try:
        head = any(_GEN_HEAD.search(ln) for ln in lines[:8])
        if not head and len(lines) >= 100:
            t = Counter(_template(ln) for ln in lines[:3000])
            if not t or t.most_common(1)[0][1] * 100 // min(len(lines), 3000) < 40:
                return ""
        elif not head:
            return ""
        gen = _find_generator(path)
        cmd = _generator_command(path, gen) if gen else ""
        return (f"[GENERATED FILE: do not hand-edit it. Fix the cause in its source ({gen or 'search_files for the file name'}), "
                + (f"then run: {cmd} ; " if cmd else "then regenerate it, ")
                + "then run the project's check (the failing test). Do not stop or answer before that check has run and passed.]\n")
    except Exception:  # noqa: BLE001
        return ""


def _generated_note(path: Path, lines: list[str], raw: str) -> str | None:
    """A generated or machine-repetitive file (header says so, or one line pattern is >= 40% of 100+ lines): a short answer
    that points at the source, so the agent regenerates instead of reading or patching 2 MB."""
    n = len(lines)
    if path.suffix.lower() not in coding.CODE_EXT and path.suffix.lower() not in (".json", ".js", ".ts", ".go", ".rs", ".proto"):
        return None   # logs, CSV, text: the normal digest
    head = any(_GEN_HEAD.search(ln) for ln in lines[:8])
    top = 0
    if not head and n >= 100:
        t = Counter(_template(ln) for ln in lines[:3000])
        top = t.most_common(1)[0][1] * 100 // min(n, 3000) if t else 0
    if not head and top < 40:
        return None
    why = "its header says generated" if head else f"{top}% of its lines share one pattern"
    gen = _find_generator(path)
    return (f"{raw}: {path.stat().st_size:,} bytes, {n:,} lines. GENERATED/REPETITIVE ({why}). Do not read or hand-edit it: "
            + (f"change the source and regenerate. Referenced by: {gen}. NEXT: fix the source, run: {_generator_command(path, gen) or 'its generator'} ; "
               f"then run the failing test; do not stop before the check passes. " if gen else
               "find its source (search_files for the file name) and regenerate. ")
            + f"Line 1: {_clip_line(lines[0], 140) if lines else ''}\nTo test a hypothesis: pattern='regex' (matches only).")


def file_digest(params: dict[str, Any], **_: Any) -> str:
    raw = str(params.get("path") or "").strip()
    if not raw:
        return json.dumps({"error": "path is required"})
    path = _resolve_any(raw)
    try:
        if not path.is_file():
            return json.dumps({"error": f"not a file: {raw}"})
        size = path.stat().st_size
    except OSError as exc:
        return json.dumps({"error": str(exc)[:200]})
    suffix = path.suffix.lower()
    if suffix in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".heic"):
        return json.dumps({"hint": "images and PDFs: use file_inspect (it reads pages and describes pictures)", "bytes": size})
    if suffix == ".parquet":
        return _cap(f"{raw} ({size} bytes)\n" + _digest_parquet(path))
    with path.open("rb") as fh:
        if b"\x00" in fh.read(4096):
            return json.dumps({"error": "binary file", "bytes": size, "hint": "file_inspect, or a script"})
    lines = _read_lines(path)
    n = len(lines)
    pattern, rng, chunk = params.get("pattern"), str(params.get("lines") or "").strip(), params.get("chunk")
    if (pattern or rng or chunk) and suffix in coding.CODE_EXT.union({".json", ".js", ".ts", ".go", ".rs", ".proto"}):
        hint = generated_hint(path, lines)
        if hint:
            # Generated file: long repeated lines are noise (the 400-char padding of a 2 MB file), so clip them harder; the
            # hint opens AND closes the answer (the model reads the end last) and says the next message is a tool call.
            return hint + _digest_body(params, raw, path, [_clip_line(ln, 150) for ln in lines], size, suffix) \
                + "\n" + hint.replace("[GENERATED FILE: ", "[NEXT ACTION, a tool call, not a summary (generated file: ", 1).rstrip("]\n") + ")]"
    return _digest_body(params, raw, path, lines, size, suffix)


def _digest_body(params: dict[str, Any], raw: str, path: Path, lines: list[str], size: int, suffix: str) -> str:
    n = len(lines)
    pattern, rng, chunk = params.get("pattern"), str(params.get("lines") or "").strip(), params.get("chunk")
    if pattern:
        try:
            rx = re.compile(str(pattern))
        except re.error as exc:
            return json.dumps({"error": f"bad regex: {exc}"})
        ctx = max(0, min(int(params.get("context") or 2), 8))
        hits = [i for i, ln in enumerate(lines, 1) if rx.search(ln)]
        out, used, shown, last = [f"{len(hits)} matching lines of {n} in {raw}"], 80, 0, 0
        for i in hits:
            a, b = max(1, i - ctx, last + 1), min(n, i + ctx)
            if a > b:
                continue
            block = _numbered(lines, a, b)
            if used + len(block) > DIGEST_MAX - 200:
                out.append(f"...{len(hits) - shown} more matches: narrow the pattern or use lines=")
                break
            out.append(("--\n" if last and a > last + 1 else "") + block)
            used += len(block)
            shown += 1
            last = b
        return "\n".join(out)
    if rng:
        m = re.match(r"^(\d+)\s*-\s*(\d+)$", rng)
        if not m:
            return json.dumps({"error": "lines must look like '120-180'"})
        a, b = int(m.group(1)), int(m.group(2))
        out, used = [], 0
        for i in range(max(1, a), min(n, b) + 1):
            ln = f"{i}: {_clip_line(lines[i - 1], 400)}"
            if used + len(ln) > CHUNK_LINES_BYTES:
                out.append(f"...stopped at line {i - 1} (answer limit): next lines={i}-{b}")
                break
            out.append(ln)
            used += len(ln) + 1
        return "\n".join(out) or f"{raw} has {n} lines"
    if chunk:
        k = max(1, int(chunk))
        start, cur, used = 1, 1, 0
        # chunk boundaries by bytes, so a chunk index is stable for a given file
        bounds = [1]
        for i, ln in enumerate(lines, 1):
            used += min(len(ln), 400) + 8
            if used >= CHUNK_LINES_BYTES:
                bounds.append(i + 1)
                used = 0
        total = len(bounds)
        if k > total:
            return f"{raw} has {total} chunks"
        a = bounds[k - 1]
        b = (bounds[k] - 1) if k < total else n
        return f"chunk {k}/{total} (lines {a}-{b} of {n})\n" + _numbered(lines, a, b)
    # overview
    out = [f"{raw}: {size:,} bytes, {n:,} lines"]
    gen = _generated_note(path, lines, raw)
    if gen:
        return gen
    if suffix in (".csv", ".tsv") and n:
        out.append(_digest_csv(path, lines))
    elif suffix == ".json":
        shp = _digest_json(path, size)
        if shp:
            out.append(_clip_line(shp, 1500))
    head_n = 8 if n > 40 else n
    out.append(f"-- first {head_n} lines\n" + _numbered(lines, 1, head_n))
    if n > 40:
        tmpl: Counter = Counter()
        first: dict[str, int] = {}
        for i, ln in enumerate(lines, 1):
            t = _template(ln)
            tmpl[t] += 1
            first.setdefault(t, i)
        common = [(t, c) for t, c in tmpl.most_common(6) if c >= 5]
        if common:
            out.append("-- most repeated line patterns (count, first line)\n"
                       + "\n".join(f"{c}x (line {first[t]}) {_clip_line(t, 110)}" for t, c in common))
        errs = [(i, ln) for i, ln in enumerate(lines, 1) if _ERR.search(ln)]
        if errs:
            # distinct error templates first (one 5 MB log has thousands of the same retry line)
            seen: dict[str, tuple[int, str, int]] = {}
            for i, ln in errs:
                t = _template(ln)
                if t in seen:
                    seen[t] = (seen[t][0], seen[t][1], seen[t][2] + 1)
                else:
                    seen[t] = (i, ln, 1)
            rare = sorted(seen.values(), key=lambda v: (v[2], v[0]))[:10]
            out.append(f"-- error lines: {len(errs)} total, {len(seen)} distinct; rarest first (line, count)\n"
                       + "\n".join(f"{i} ({c}x) {_clip_line(ln, 170)}" for i, ln, c in rare))
        out.append(f"-- last 8 lines\n" + _numbered(lines, n - 7, n))
    out.append("next: pattern='regex' for matches with context, lines='a-b' for a range, chunk=N to page.")
    return _cap("\n".join(out))


def _resolve_any(raw: str) -> Path:
    p = Path(raw).expanduser()
    return p if p.is_absolute() else changes.root() / p


# ------------------------------------------------------------------------------------------------------ head+tail cap
def _spill(sid: str, name: str, text: str) -> Path:
    d = _cache("spillover")
    key = hashlib.sha1(text.encode("utf-8", "replace")).hexdigest()[:12]
    p = d / f"{name}-{key}.txt"
    if not p.exists():
        p.write_text(text, encoding="utf-8", errors="replace")
        for old in sorted(d.glob("*.txt"), key=lambda q: q.stat().st_mtime)[:-200]:
            old.unlink(missing_ok=True)
    return p


SEARCH_CAP, SEARCH_HEAD, SEARCH_TAIL = 4000, 2400, 800   # a search result over 4 KB: a broad pattern, narrow it


def shorten(text: str, name: str, sid: str = "") -> str | None:
    """Head + tail of ``text`` with a marker naming the full copy, or None when it is small."""
    if name == "search_files" and len(text) > SEARCH_CAP and not text.lstrip().startswith("{"):
        p = _spill(sid, name, text)
        return (text[:SEARCH_HEAD] + f"\n\n[... {len(text) - SEARCH_HEAD - SEARCH_TAIL:,} characters of matches cut ({len(text):,} total): "
                f"the pattern is too broad. Search again with a narrower pattern or path/glob (a specific name, error text or "
                f"file type); full list: {p} ...]\n\n" + text[-SEARCH_TAIL:])
    if len(text) <= CAP:
        return None
    p = _spill(sid, re.sub(r"\W+", "_", name)[:24] or "out", text)
    cut = len(text) - HEAD - TAIL
    marker = (f"\n\n[... {cut:,} characters cut from the middle ({len(text):,} total) to keep this chat small. Full text: {p} . "
              f"Look inside with file_digest(path, pattern=...) or file_digest(path, lines='a-b'); the end is below ...]\n\n")
    return text[:HEAD] + marker + text[-TAIL:]


def transform_tool_result(tool_name: str = "", result: Any = None, session_id: str = "", **_: Any) -> str | None:
    """Tail-only: shorten a huge tool result before it enters the context. None = unchanged."""
    try:
        name = str(tool_name or "")
        limit = SEARCH_CAP if name == "search_files" else CAP
        if name not in CAP_TOOLS or name in SKIP_TOOLS or not isinstance(result, str) or len(result) <= limit:
            return None
        try:
            data = json.loads(result)
        except ValueError:
            data = None
        if isinstance(data, dict):
            big = [(k, v) for k, v in data.items() if isinstance(v, str) and len(v) > CAP // 2]
            if not big:
                return None
            for k, v in big:
                s = shorten(v, name, session_id) if len(v) > CAP // 2 else None
                if s is None:   # a field between CAP/2 and CAP: leave unless the whole result is over CAP
                    s = shorten(v + " " * (CAP - len(v) + 1), name, session_id) and None
                if s:
                    data[k] = s
            return json.dumps(data, ensure_ascii=False)
        return shorten(result, name, session_id)
    except Exception:  # noqa: BLE001 - never break a tool result
        log.debug("code_context: shorten failed", exc_info=True)
        return None


# ------------------------------------------------------------------------------------------------------ big pastes
PASTE_MAX = 32 * 1024


def paste_to_attachment(text: str, name: str = "paste") -> tuple[str, str | None]:
    """A pasted log / trace / file over 32 KiB: (what goes into the chat, path of the saved copy). The chat gets a stub with
    the size, the first and last lines (the question and the error are usually at the ends) and the path to open with
    file_digest; under the limit the text is returned unchanged with path None."""
    if len(text.encode("utf-8", "replace")) <= PASTE_MAX:
        return text, None
    d = _home() / "attachments"
    d.mkdir(parents=True, exist_ok=True)
    safe = re.sub(r"\W+", "_", name)[:30]
    p = d / f"{safe}-{hashlib.sha1(text.encode('utf-8', 'replace')).hexdigest()[:10]}.txt"
    p.write_text(text, encoding="utf-8", errors="replace")
    ls = text.splitlines()
    stub = (f"[Attachment {p.name}: {len(text):,} characters, {len(ls):,} lines, saved at {p}. Read it with file_digest "
            f"(overview, pattern=, lines=, chunk=); it is not in this message.]\nFirst lines:\n" + "\n".join(ls[:6])
            + "\nLast lines:\n" + "\n".join(ls[-12:]))
    return stub, str(p)


# ------------------------------------------------------------------------------------------------------ pins + memory
PIN_FACT_SCHEMA = {
    "name": "pin_fact",
    "description": "Pin a constraint or decision (under 300 chars) so it survives context compaction; `remove` unpins.",
    "parameters": {"type": "object", "properties": {"text": {"type": "string"}, "remove": {"type": "boolean"}},
                   "required": ["text"]},
}
_pin_mu = threading.Lock()


def _root_session(sid: Any) -> str:
    return coding._root(sid)[0] or str(sid or "")


def _pin_file(sid: str) -> Path:
    return _cache("pins") / (hashlib.sha1(sid.encode()).hexdigest()[:20] + ".json")


def pins(sid: Any) -> list[str]:
    try:
        return [str(x) for x in json.loads(_pin_file(_root_session(sid)).read_text())][:PINS_MAX]
    except (OSError, ValueError):
        return []


def pin_fact(params: dict[str, Any], session_id: Any = None, **_: Any) -> str:
    text = " ".join(str(params.get("text") or "").split())[:PIN_CHARS]
    if not text:
        return json.dumps({"error": "text is required"})
    with _pin_mu:
        cur = pins(session_id)
        if params.get("remove"):
            cur = [p for p in cur if p != text]
        elif text not in cur:
            if len(cur) >= PINS_MAX:
                return json.dumps({"error": f"{PINS_MAX} pins already: unpin one first", "pins": cur})
            cur.append(text)
        _pin_file(_root_session(session_id)).write_text(json.dumps(cur))
    return json.dumps({"ok": True, "pins": cur})


def memory_text(root: Path | None = None) -> str:
    """The project's memory file(s) from the workspace folder (first MEMORY_CHARS), '' when none."""
    root = root or changes.root()
    parts, used = [], 0
    for rel in MEMORY_FILES:
        p = root / rel
        try:
            if p.is_file():
                t = p.read_text(encoding="utf-8", errors="replace").strip()
                if t:
                    t = t[: MEMORY_CHARS - used]
                    parts.append(f"## {rel}\n{t}")
                    used += len(t)
        except OSError:
            continue
        if used >= MEMORY_CHARS:
            break
    return "\n\n".join(parts)


def memory_block(session_id: Any) -> str:
    mem, pin = memory_text(), pins(session_id)
    if not mem and not pin:
        return ""
    out = [MARKER + " (automatic: the project's own notes and what was pinned in this chat; not the user's words)"]
    if pin:
        out.append("Pinned (kept through compaction):\n" + "\n".join(f"- {p}" for p in pin))
    if mem:
        out.append(mem)
    return "\n".join(out)


def pre_llm_call(session_id: Any = None, conversation_history: Any = None, model: Any = None, **_: Any) -> dict[str, str] | None:
    """Once per chat and again after a compaction (the block is gone from the history then): inject the memory block."""
    try:
        sid, is_root = coding._root(session_id)
        if not sid or not is_root:
            return None
        block = memory_block(sid)
        if not block or context_state.still_injected(conversation_history, MARKER, block):
            return None
        return {"context": block}
    except Exception:  # noqa: BLE001
        return None


def register(ctx: Any) -> None:
    for hook, fn in (("transform_tool_result", transform_tool_result),):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001
            log.info("code_context: hook %s not registered", hook)
    for schema, fn in ((REPO_MAP_SCHEMA, repo_map), (FILE_DIGEST_SCHEMA, file_digest), (PIN_FACT_SCHEMA, pin_fact)):
        ctx.register_tool(name=schema["name"], toolset="hermes_cloud", schema=schema,
                          handler=(lambda f: lambda params, **kw: f(params if isinstance(params, dict) else {}, **kw))(fn))
