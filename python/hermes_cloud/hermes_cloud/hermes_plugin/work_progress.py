"""Externalized progress for long multi-document jobs (docs/handoffs/context/DESIGN.md, long-task lane).

In a long reading job the agent's own workspace output (the rows and notes it writes as it finishes each source) is the
compact, trustworthy record of the work. After a compaction the sources are only stubs and a summary in the chat, and a
small model either reads them all again or throws its own correct notes away as "written from text I never saw"
(measured: Haiku deleted correct rows and re-read the sources after every compaction). This module makes that output
the thing the agent continues from:

- Tracking (``transform_tool_result``, tail only): per chat, the sources read (read_file of a document, a terminal /
  execute_code that prints or opens one, a large search / grep over a folder of documents, web_extract pages) and the
  files the chat wrote or appended to (write_file / patch, shell redirects, heredocs, tee, python ``open(..., 'w'|'a')``).
  Persisted in $HERMES_HOME/cache/work-progress/ (a restart or a second copy of this module sees the same).
- The pin (``pinned_lines``; context_state.pinned_state -> ctx-core's ``with_live_state`` at compaction commit): computed
  from the real files at that moment (the agent may have deleted or rewritten rows): each file the chat wrote with its
  size, lines and last line (a JSON file: entries and last key), the sources done and the ones read since the last write,
  what is left in their folders, and one plain line: these files are your own results from full reads, continue from
  them rather than the sources. Only for a reading job (2+ sources read); nothing per turn, so the prompt cache holds.
- One nudge per chat (tail only): once a turn has read NUDGE_AFTER large sources with nothing written since, the result
  carries one line: record each finished item in your output before reading the next. Never blocks or shortens a read
  (a refused or shortened read is retried, which is worse; measured on lane/turn-context-ledger).

Absolute paths only from the chat's own tool calls; no file contents leave the files except the last line / last key of
a file the chat itself wrote.
"""
from __future__ import annotations

import glob
import hashlib
import json
import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

log = logging.getLogger("hermes_cloud.work_progress")

DOC_EXT = frozenset({".md", ".markdown", ".txt", ".text", ".pdf", ".docx", ".doc", ".odt", ".rtf", ".html", ".htm",
                     ".eml", ".pptx", ".xlsx", ".log", ".jsonl"})
LARGE = 6000              # chars: a read this big is a large source (the nudge)
EXTRACT_MIN = 4000        # chars: a search / grep over a folder of documents this big is an extraction
FULL_SHARE = 0.5          # a shell read whose output is at least this share of the files' size read them in full
NUDGE_AFTER = 3           # large sources read in one turn with nothing written since -> the nudge
MIN_SOURCES = 2           # sources read before the pin speaks (a reading job, not a lookup)
PIN_MAX = 1400            # chars of the pinned block, its closing line included (context_state.PIN_MAX 1450 bounds it)
FILES_SHOWN = 3
LAST_LINE_MAX = 150
SOURCES_MAX = 600         # sources tracked per chat
SESSIONS_MAX = 500
READ_TOOLS = frozenset({"read_file", "file_inspect", "node_read_file"})
SHELL_TOOLS = frozenset({"terminal", "execute_code"})
WRITE_TOOLS = frozenset({"write_file", "patch", "edit_file", "append_file", "file_edit"})
WEB_TOOLS = frozenset({"web_extract"})
SEARCH_TOOLS = frozenset({"search_files"})

HEADER = "[Your work so far, at this compaction (automatic, computed from your files just now)]"
TRUST = ("These files are your own results, written while each source's full text was in front of you; trust them, "
         "over the summary where the two differ. "
         "Continue from them: read them (not the sources) to see where you are, then go on with what is left. The "
         "sources listed as done were read whole: where they show above as shortened stubs, or the summary calls them "
         "cut, compressed or unverified, that is this compaction, not your reading. Re-open a source only for a detail "
         "you never recorded.")
FROM_SEARCH = "These files are your own results so far; continue from them: read them first, then go on with what is left."
SEARCHED = "The sources not read yet were only searched (a search is not a reading): read each in full before you record it."
NO_FILES = ("Nothing written yet: record what you take from each source in a file in the workspace as you finish it, "
            "so the next compaction cannot lose it.")
# Haiku at a forced 60K trigger ended its turn right after a compaction with a status ("13 of 30 done, next I'll read
# T-1096") or "Should I carry on?" (2 of 3 task2 runs): the compaction reads like a turn boundary. The request still stands.
GO_ON = "The user's request still stands: keep going until it is done, without stopping to report progress or ask."
NUDGE = ("[Vixi] Long reading job: record each finished item in your output or notes file before you read the next "
         "source. A compaction can drop source text from this chat at any time; what you wrote survives it and you "
         "continue from it instead of reading again.")

# A long source read page by page: Haiku read a 966-line thread as lines 1-700 then 701-966 with nothing written in
# between; at a 60K trigger the compaction kept only a stub of page 1 and it re-read the thread 4-7 times (long-task c5).
PAGE_NOTE = ("[Vixi] Lines {a}–{b} of {total}: note what these lines gave (amounts, dates, decisions) in your output or "
             "notes file before you read on. A compaction can drop this page; your notes stay.")
# Counts and totals computed by code from the chat's own results file: Haiku pasted the right figures but re-sorted the
# ranking by refund total instead of the ticket count the code had sorted by ("listed after Login only because Login's
# refunds total more"), 10 of ~27 task2 runs (long-task round 1). Said where the figures are, as they are read. Told
# only to copy them in order, it still retyped the table by refund and then noticed ("lists Login second in error",
# long-task-2 c3): the reply pastes what code printed instead.
COMPUTED = ("[Vixi] Computed from your own file. For the answer, have code print the finished table or list (Markdown is "
            "fine) in the order asked, and paste that output into your reply unchanged: retyping a ranked table by hand "
            "re-sorts it. Do not re-add or re-round its figures yourself.")
COMPUTED_MAX = 6000       # chars: a tally or a ranked table, not a dump of the file
# The figures again on the deliverable's share_file result, the model's last call before it writes the answer: a note on
# the tally itself sat 2-50 messages back, and Haiku still retyped the ranked table by refund (long-task-2 c3, c4).
RECAP = ("[Vixi] Your answer goes next. Your code printed these figures; take the table or ranking from this output, in "
         "this order, and do not retype, re-sort or re-add it:\n{out}")
RECAP_MAX = 1500
SHARE_TOOLS = frozenset({"share_file"})
COMPUTED_LINES = 3        # lines with a figure
_COMPUTES = re.compile(r"\b(?:python3?|node|awk|sort|uniq|wc|jq|sqlite3|duckdb|perl|ruby|Rscript|csvstat|datamash)\b|<<|>|\|")
_READBACK = re.compile(r"\s*(?:cd\s+\S+\s*&&\s*)?(?:cat|head|tail|less|more|nl|sed\s+-n)\b")

_SCAN_VERB = re.compile(r"\b(cat|less|more|bat|nl|strings|pdftotext|tac|grep|rg|egrep|awk|sed|head|tail|python3?|for)\b|"
                        r"open\(|read_text|readlines|\.read\(")
_PATH = re.compile(r"[\w./~*?\[\]{},-]+\.(?:" + "|".join(sorted(e[1:] for e in DOC_EXT)) + r")\b", re.I)
_REDIRECT = re.compile(r"(?<![0-9&<>])>{1,2}\s*([\w./~-]+\.[A-Za-z0-9]{1,8})\b")
_TEE = re.compile(r"\btee\s+(?:-a\s+|--append\s+)?([\w./~-]+\.[A-Za-z0-9]{1,8})\b")
_OPEN_W = re.compile(r"open\(\s*(?:r|f)?['\"]([^'\"]+\.[A-Za-z0-9]{1,8})['\"]\s*,\s*(?:mode\s*=\s*)?['\"][^'\"]*[wax]")
_WRITE_TEXT = re.compile(r"Path\(\s*(?:r|f)?['\"]([^'\"]+\.[A-Za-z0-9]{1,8})['\"]\s*\)\s*\.write_(?:text|bytes)\(")
_TO_FILE = re.compile(r"\.to_(?:csv|json|excel|markdown)\(\s*(?:r|f)?['\"]([^'\"]+\.[A-Za-z0-9]{1,8})['\"]")
_SED_I = re.compile(r"\bsed\s+-i(?:\s*''|\s+-e)?\s+(?:'[^']*'|\"[^\"]*\")\s+([\w./~-]+\.[A-Za-z0-9]{1,8})\b")
_HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n(.*?)\n\s*\2\b", re.S)
_QUOTED = re.compile(r"'[^']*'|\"(?:[^\"\\]|\\.)*\"")
_CD = re.compile(r"(?:^|&&|;|\n)\s*cd\s+([^\s;&|]+)")
_NUM = re.compile(r"^(.*?)(\d+)(\D*)$")
_URL = re.compile(r"https?://[^\s'\"<>]+")


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data")


def _roots() -> list[Path]:
    out: list[Path] = []
    for v in (os.environ.get("TERMINAL_CWD"), os.environ.get("MESSAGING_CWD"), str(_home() / "workspaces")):
        if v and Path(v).is_dir() and Path(v) not in out:
            out.append(Path(v))
    return out


def _abs(path: str, cwd: str = "") -> str:
    """An absolute, normalized path for a path a tool call named (relative: against the call's `cd`, then the
    workspace roots; the first root when the file is not there yet)."""
    p = str(path or "").strip().strip("'\"")
    if not p:
        return ""
    if p.startswith("~"):
        p = os.path.expanduser(p)
    if not os.path.isabs(p) and cwd:
        p = os.path.join(os.path.expanduser(cwd), p)
    if os.path.isabs(p):
        return os.path.normpath(p)
    roots = _roots()
    for root in roots:
        if (root / p).exists():
            return os.path.normpath(str(root / p))
    return os.path.normpath(str((roots[0] if roots else Path(os.getcwd())) / p))


def _show(path: str) -> str:
    """A path as the agent knows it: relative to the workspace when inside it."""
    for root in _roots():
        try:
            rel = os.path.relpath(path, root)
        except ValueError:
            continue
        if not rel.startswith(".."):
            return rel
    return path


def _is_doc(path: str) -> bool:
    low = path.lower()
    if not low or any(s in low for s in ("/skills/", "/.git/", "/node_modules/", "/cache/work-progress/", "/proc/",
                                         "/dev/")):
        return False
    return os.path.splitext(low)[1] in DOC_EXT


CODE_EXT = frozenset({".py", ".sh", ".js", ".mjs", ".ts", ".rb", ".pl", ".r", ".jq", ".awk", ".sql"})


def _is_code(path: str) -> bool:
    """A script the agent wrote to do the work is a tool, not a result: the pin leaves it out."""
    return os.path.splitext(path.lower())[1] in CODE_EXT


def _is_output(path: str) -> bool:
    low = path.lower()
    return bool(low) and not low.startswith(("/dev/", "/proc/", "/sys/")) and "/cache/work-progress/" not in low


# ----------------------------------------------------------------------------------------------- state
class _Ledger:
    __slots__ = ("reads", "writes", "extracts", "nudged", "turn", "turn_large", "dirty", "computed")

    def __init__(self) -> None:
        self.reads: dict[str, dict[str, Any]] = {}     # source -> {first, last, n, chars}
        self.writes: dict[str, dict[str, Any]] = {}    # file the chat wrote -> {first, last, n}
        self.extracts: list[list[Any]] = []            # [when, folder] large searches / greps over a folder of documents
        self.nudged = False
        self.turn = ""                                 # the turn the large-read count below belongs to
        self.turn_large: list[str] = []                # large sources read this turn since the last write
        self.dirty = False
        self.computed = ""                             # the last tally printed from the chat's own file, until shown again

    def to_json(self) -> dict[str, Any]:
        return {"reads": self.reads, "writes": self.writes, "extracts": self.extracts[-50:], "nudged": self.nudged,
                "computed": self.computed}

    @classmethod
    def from_json(cls, d: dict[str, Any]) -> "_Ledger":
        led = cls()
        led.reads = {str(k): dict(v) for k, v in (d.get("reads") or {}).items() if isinstance(v, dict)}
        led.writes = {str(k): dict(v) for k, v in (d.get("writes") or {}).items() if isinstance(v, dict)}
        led.extracts = [list(x) for x in (d.get("extracts") or []) if isinstance(x, list) and len(x) >= 2]
        led.nudged = bool(d.get("nudged"))
        led.computed = str(d.get("computed") or "")[:RECAP_MAX]
        return led

    def last_write(self) -> float:
        return max((float(w.get("last") or 0) for w in self.writes.values()), default=0.0)


_ledgers: dict[str, _Ledger] = {}
_lock = threading.Lock()


def _file(sid: str) -> Path:
    return _home() / "cache" / "work-progress" / (hashlib.sha256(sid.encode()).hexdigest()[:24] + ".json")


def _load(sid: str) -> _Ledger | None:
    try:
        return _Ledger.from_json(json.loads(_file(sid).read_text(encoding="utf-8")))
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def _get(sid: str, create: bool = True) -> _Ledger | None:
    led = _ledgers.get(sid)
    if led is None:
        led = _load(sid) or (_Ledger() if create else None)
        if led is None:
            return None
        _ledgers[sid] = led
        while len(_ledgers) > SESSIONS_MAX:
            _ledgers.pop(next(iter(_ledgers)))
    return led


def _save(sid: str, led: _Ledger) -> None:
    if not led.dirty or not led.reads:          # a chat that only wrote files is not a reading job
        return
    led.dirty = False
    try:
        f = _file(sid)
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(led.to_json()), encoding="utf-8")
        os.chmod(tmp, 0o600)
        os.replace(tmp, f)
    except OSError:
        log.debug("work progress: save failed", exc_info=True)


# ----------------------------------------------------------------------------------------------- what a call did
def _shell_text(args: dict[str, Any]) -> str:
    return "\n".join(str(args.get(k) or "") for k in ("command", "code", "_raw") if args.get(k))


def _written_heredocs(text: str) -> str:
    """``text`` without the bodies of heredocs a command writes to a file (``cat > f <<EOF``, ``tee f <<EOF``): their
    words are the agent's own output, not files it read. Heredocs fed to an interpreter stay (that body is code)."""
    def drop(m: re.Match) -> str:
        line_start = text.rfind("\n", 0, m.start()) + 1
        lead = text[line_start:m.start()]
        if re.search(r"\b(cat|tee)\b", lead) and (">" in lead or "tee" in lead):
            return "<<" + m.group(2) + "\n"
        return m.group(0)
    return _HEREDOC.sub(drop, text)


def _shell_parts(text: str) -> tuple[str, str]:
    """(the command without written heredoc bodies and quoted strings, the folder a `cd X` moved to or '')."""
    m = _CD.search(text)
    cwd = m.group(1).strip("'\"") if m else ""
    return _QUOTED.sub(" ", _written_heredocs(text)), cwd


def _expand(tok: str, cwd: str) -> list[str]:
    path = _abs(tok, cwd)
    if any(ch in tok for ch in "*?[{"):
        pats = [path]
        brace = re.search(r"\{([^{}]+)\}", path)
        if brace:
            pats = [path[:brace.start()] + alt + path[brace.end():] for alt in brace.group(1).split(",")]
        hits: list[str] = []
        for pat in pats:
            hits.extend(sorted(glob.glob(pat)))
        return hits[:200]
    return [path]


def _shell_docs(name: str, args: dict[str, Any]) -> list[str]:
    """Documents a terminal / execute_code call names (globs and brace lists expanded, `cd` honoured) when it reads or
    scans files: not heredoc text it writes, not quoted text, not the files it writes to."""
    raw = _shell_text(args)
    text, cwd = _shell_parts(raw)
    if not _SCAN_VERB.search(text):
        return []
    # python: open('x.md') / Path('x.md').read_text() / glob('d/*.md') name the path in quotes, so look at the code too
    quoted = re.findall(r"['\"]([^'\"]+)['\"]", _written_heredocs(raw)) if name == "execute_code" or "python" in text else []
    targets = set(_written(name, args))
    out: list[str] = []
    for tok in _PATH.findall(text) + [q for q in quoted if _PATH.fullmatch(q)]:
        for p in _expand(tok, cwd):
            if _is_doc(p) and p not in targets:
                out.append(p)
    return list(dict.fromkeys(out))[:200]


def _bytes(paths: list[str]) -> int:
    total = 0
    for p in paths:
        try:
            total += os.path.getsize(p)
        except OSError:
            continue
    return total


def _classify(name: str, args: dict[str, Any], result: str) -> tuple[list[str], str | None]:
    """(sources read in full, the folder of an extraction or None). A command whose output is a fair share of the files
    it names read them (cat, sed -n, a script printing them); one whose output is a small part of them (grep, a pattern
    script, head) extracted from them: that is not reading each file, and its output goes with the next compaction."""
    if name in READ_TOOLS:
        p = _abs(str(args.get("path") or args.get("file_path") or ""))
        return ([p] if _is_doc(p) else []), None
    if name in WEB_TOOLS:
        urls = args.get("urls") or args.get("url") or []
        urls = [urls] if isinstance(urls, str) else urls
        return [str(u)[:300] for u in urls if isinstance(u, str) and _URL.match(u)][:10], None
    if name in SEARCH_TOOLS:
        return [], (_doc_folder(_abs(str(args.get("path") or "."))) if len(result) >= EXTRACT_MIN else None)
    if name not in SHELL_TOOLS:
        return [], None
    docs = _shell_docs(name, args)
    if not docs:
        return [], None
    size = _bytes(docs)
    if size and len(result) >= FULL_SHARE * size:
        return docs, None
    if len(result) < EXTRACT_MIN:
        return [], None
    folders = [f for f in dict.fromkeys(_doc_folder(p) for p in docs) if f]
    return [], (folders[0] if folders else None)


def _doc_folder(path: str) -> str | None:
    """``path`` (or its folder) holds 3+ documents: that folder, absolute; else None."""
    if not path:
        return None
    base = Path(path)
    folder = base if base.is_dir() else base.parent
    try:
        n = sum(1 for x in os.listdir(folder) if os.path.splitext(x)[1].lower() in DOC_EXT)
    except OSError:
        return None
    return os.path.normpath(str(folder)) if n >= 3 else None


def _written(name: str, args: dict[str, Any]) -> list[str]:
    if name in WRITE_TOOLS:
        p = _abs(str(args.get("path") or args.get("file_path") or ""))
        return [p] if p and _is_output(p) else []
    if name in SHELL_TOOLS:
        raw = _shell_text(args)
        _, cwd = _shell_parts(raw)
        bare = _QUOTED.sub(" ", _written_heredocs(raw))
        found = _REDIRECT.findall(bare) + _TEE.findall(bare) + _SED_I.findall(raw)
        found += _OPEN_W.findall(raw) + _WRITE_TEXT.findall(raw) + _TO_FILE.findall(raw)
        out = [_abs(p, cwd) for p in found]
        return list(dict.fromkeys(p for p in out if _is_output(p)))[:10]
    return []


_LINE_NO = re.compile(r"^\s*(\d+)\|", re.M)


def _coverage(result: str) -> tuple[int, int, int] | None:
    """(first line, last line, total lines) a read_file result shows, from its numbered lines and total_lines."""
    try:
        data = json.loads(result)
    except ValueError:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("content"), str):
        return None
    try:
        total = int(data.get("total_lines") or 0)
    except (TypeError, ValueError):
        return None
    nums = _LINE_NO.findall(data["content"])
    if not total or not nums:
        return None
    return int(nums[0]), int(nums[-1]), total


def _merge(spans: list[list[int]], a: int, b: int) -> list[list[int]]:
    out: list[list[int]] = []
    for x, y in sorted([*spans, [a, b]]):
        if out and x <= out[-1][1] + 1:
            out[-1][1] = max(out[-1][1], y)
        else:
            out.append([x, y])
    return out[:50]


def is_whole(rec: dict[str, Any]) -> bool:
    """Every line of the source was shown at some point (read_file pages count together; other reads are whole)."""
    total = int(rec.get("total") or 0)
    spans = rec.get("spans")
    if not total or not spans:
        return True
    return any(x <= 1 and y >= total for x, y in spans)


def _shown(rec: dict[str, Any]) -> str:
    spans = rec.get("spans") or []
    return ", ".join(f"{x}–{y}" for x, y in spans[:3]) + f" of {rec.get('total')}"


def _failed(result: str) -> bool:
    head = result[:400].lstrip()
    if head.startswith(("Error", "[Vixi] Not read")):
        return True
    return ('"error"' in head[:200] and '"content"' not in head and '"output"' not in head) or '"dedup": true' in head


# ----------------------------------------------------------------------------------------------- the pin
def _ranges(names: list[str]) -> list[str]:
    """['a_01.md', 'a_02.md', 'a_03.md', 'b.md'] -> ['a_01–03.md', 'b.md']."""
    groups: dict[tuple[str, str, int], list[int]] = {}
    plain: list[str] = []
    for n in sorted(set(names)):
        stem, ext = os.path.splitext(n)
        m = _NUM.match(stem)
        if m:
            groups.setdefault((m.group(1), m.group(3) + ext, len(m.group(2))), []).append(int(m.group(2)))
        else:
            plain.append(n)
    out: list[str] = []
    for (pre, suf, width), nums in sorted(groups.items()):
        nums.sort()
        start = prev = nums[0]
        for x in nums[1:] + [None]:
            if x is not None and x == prev + 1:
                prev = x
                continue
            a = f"{pre}{start:0{width}d}"
            out.append(f"{a}{suf}" if start == prev else f"{a}–{prev:0{width}d}{suf}")
            if x is not None:
                start = prev = x
    return out + plain


def _clip_list(items: list[str], room: int) -> str:
    s, n = "", 0
    for it in items:
        add = (", " if s else "") + it
        if len(s) + len(add) > room:
            break
        s += add
        n += 1
    return s + (f" (+{len(items) - n} more)" if n < len(items) else "")


def _clip(text: str, n: int) -> str:
    s = " ".join(str(text or "").split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _size(n: int) -> str:
    return f"{n} B" if n < 1024 else f"{n / 1024:.1f} KB" if n < 1024 * 1024 else f"{n / 1048576:.1f} MB"


def describe_file(path: str) -> str | None:
    """'notes.csv: 9 lines (header + 8 rows), 2.3 KB, last line: …' from the file as it is now; None when gone."""
    try:
        st = os.stat(path)
        if not os.path.isfile(path):
            return None
        if st.st_size > 5_000_000:
            return f"{_show(path)}: {_size(st.st_size)}"
        raw = Path(path).read_bytes()
    except OSError:
        return None
    text = raw.decode("utf-8", errors="replace")
    ext = os.path.splitext(path)[1].lower()
    if ext == ".json":
        try:
            data = json.loads(text)
        except ValueError:
            data = None
        if isinstance(data, dict):
            last = next(reversed(data), "") if data else ""
            return f"{_show(path)}: {len(data)} keys, {_size(st.st_size)}" + (f", last key: {_clip(last, 80)}" if last else "")
        if isinstance(data, list):
            tail = json.dumps(data[-1], ensure_ascii=False) if data else ""
            return f"{_show(path)}: {len(data)} entries, {_size(st.st_size)}" + (f", last: {_clip(tail, LAST_LINE_MAX)}" if tail else "")
    lines = [ln for ln in text.splitlines() if ln.strip()]
    n = len(lines)
    rows = f" (header + {n - 1} rows)" if ext in (".csv", ".tsv") and n >= 1 else ""
    last = f", last line: {_clip(lines[-1], LAST_LINE_MAX)}" if lines else ", empty"
    return f"{_show(path)}: {n} lines{rows}, {_size(st.st_size)}{last}"


def _unread(folder: str, read: set[str], mine: set[str], exts: set[str]) -> list[str]:
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    return sorted(n for n in names if os.path.splitext(n)[1].lower() in exts and not n.startswith(".")
                  and os.path.join(folder, n) not in read and os.path.join(folder, n) not in mine)


def _recent_outputs(led: _Ledger, since: float) -> list[str]:
    """Files written since the job started that the hooks could not name (a script with a variable path): new or
    changed files next to the sources and in the workspace root. Never the sources themselves."""
    dirs = {os.path.dirname(p) for p in led.reads if p.startswith("/")} | {str(r) for r in _roots()[:1]}
    out = []
    for d in dirs:
        try:
            for e in os.scandir(d):
                if e.is_file() and not e.name.startswith(".") and e.path not in led.reads and e.path not in led.writes \
                        and e.stat().st_mtime > since + 1:
                    out.append(e.path)
        except OSError:
            continue
    return sorted(out)[:5]


def pinned_lines(session_id: Any, limit: int = PIN_MAX) -> str:
    """The work-so-far block for a compaction pin ('' when the chat is not a reading job). Computed from the files now."""
    sid = str(session_id or "")
    if not sid:
        return ""
    with _lock:
        led = _get(sid, create=False)
        if led is None:
            return ""
        reads = dict(led.reads)
        writes = dict(led.writes)
        extracts = list(led.extracts)
    if len(reads) < MIN_SOURCES and not (reads and extracts):
        return ""
    started = min((float(r.get("first") or 0) for r in reads.values()), default=time.time())
    tmp = _Ledger()
    tmp.reads, tmp.writes = reads, writes
    outputs = [p for p, _ in sorted(writes.items(), key=lambda kv: -float(kv[1].get("last") or 0))]
    outputs += [p for p in _recent_outputs(tmp, started) if p not in outputs]
    files = [d for d in (describe_file(p) for p in outputs if p not in reads and not _is_code(p)) if d][:FILES_SHOWN]
    last_write = tmp.last_write()
    for p in outputs:
        try:
            last_write = max(last_write, os.stat(p).st_mtime)
        except OSError:
            continue
    lines: list[str] = []
    for d in files:
        lines.append("- your file " + d)
    gone = [p for p in writes if p not in reads and not os.path.exists(p)]
    if gone and not files:
        lines.append(f"- files you wrote earlier are gone now: {_clip_list([_show(p) for p in gone], 160)}")
    # sources: done (read before the last write), read since the last write, not read yet (same folder, same kind)
    by_dir: dict[str, list[str]] = {}
    urls: list[str] = []
    for p in sorted(reads, key=lambda k: float(reads[k].get("first") or 0)):
        if p.startswith(("http://", "https://")):
            urls.append(p)
        else:
            by_dir.setdefault(os.path.dirname(p), []).append(p)
    any_done = any_left = False
    for folder, paths in list(by_dir.items())[:3]:
        part = [p for p in paths if not is_whole(reads[p])]
        done = [os.path.basename(p) for p in paths
                if files and p not in part and float(reads[p].get("last") or 0) <= last_write]
        since = [os.path.basename(p) for p in paths if os.path.basename(p) not in done and p not in part]
        exts = {os.path.splitext(p)[1].lower() for p in paths}
        left = _unread(folder, set(paths), set(writes), exts)
        where = _show(folder) or folder
        total = len(paths) + len(left)
        if done:
            any_done = True
            lines.append(f"- sources done (read, then your file written): {_clip_list(_ranges(done), 220)} "
                         f"({len(done)} of {total} in {where}/)")
        if since:
            label = "read since your last write (record them next)" if files else "read so far"
            lines.append(f"- {label}: {_clip_list(_ranges(since), 200)}" + ("" if done else f" ({len(since)} of {total} in {where}/)"))
        if part:
            lines.append("- partly read (lines shown so far): " + _clip_list(
                [f"{os.path.basename(p)} ({_shown(reads[p])})" for p in part], 220))
        if left:
            any_left = True
            lines.append(f"- not read yet: {_clip_list(_ranges(left), 200)}")
    if urls:
        lines.append(f"- pages read: {len(urls)} ({_clip_list([_clip(u, 60) for u in urls[-3:]], 200)})")
    if extracts:
        where = _clip_list(sorted({(_show(str(x[1])) or str(x[1])) + "/" for x in extracts}), 100)
        lines.append(f"- searches / extractions over {where}: {len(extracts)} (their output is gone now; a search is not "
                     "a reading of each source)")
    searched = SEARCHED if extracts and any_left else ""
    if not files:
        lines.append(NO_FILES + (" " + searched if searched else "") + " " + GO_ON)
    elif any_done:
        lines.append(TRUST + (" " + searched if searched else "") + " " + GO_ON)
    else:   # results so far came from searches only: never call them full reads
        lines.append(FROM_SEARCH + (" " + searched if searched else "") + " " + GO_ON)
    final, room = lines[-1], limit - len(lines[-1]) - 1
    out = [HEADER]
    for ln in lines[:-1]:
        if sum(len(x) + 1 for x in out) + len(ln) <= room:
            out.append(ln)
    return "\n".join([*out, final])


# ----------------------------------------------------------------------------------------------- read_file's description
READ_NOTE = (" Several documents to read yourself for the user: one or two per call, and record each one's result in your "
             "output or notes file before reading the next.")


def schema_note() -> bool:
    """One sentence on read_file's description (static per image, so the cached prefix stays one variant): where the
    model decides how many documents to read per call. Measured: Haiku read 8 transcripts in one call, a 64 KB one came
    back as a persisted preview, and nothing was recorded before the compaction. Idempotent; False when upstream moved."""
    schema = None
    try:
        from tools import file_tools
        schema = getattr(file_tools, "READ_FILE_SCHEMA", None)
    except Exception:  # noqa: BLE001 - outside the gateway
        schema = None
    if not isinstance(schema, dict) or schema.get("name") != "read_file":
        try:
            from tools.registry import registry
            schema = getattr(registry.get_entry("read_file"), "schema", None)
        except Exception:  # noqa: BLE001
            return False
    desc = schema.get("description") if isinstance(schema, dict) else None
    if not isinstance(desc, str):
        return False
    if READ_NOTE.strip() not in desc:
        schema["description"] = desc.rstrip() + READ_NOTE
    return True


# ----------------------------------------------------------------------------------------------- hook
def _attach(result: str, note: str) -> str:
    try:
        obj = json.loads(result)
    except ValueError:
        obj = None
    if isinstance(obj, dict) and "vixi_progress" not in obj:
        obj["vixi_progress"] = note
        return json.dumps(obj, ensure_ascii=False)
    return f"{result}\n\n{note}"


def _computed(sid: str, name: str, args: dict[str, Any], result: str) -> bool:
    """A shell / code call that printed figures (a tally, a ranked table) from a file this chat wrote during a reading
    job: what the answer's counts, totals and rankings must be copied from."""
    if name not in SHELL_TOOLS or len(result) > COMPUTED_MAX:
        return False
    out = result
    try:
        obj = json.loads(result)
    except ValueError:
        obj = None
    if isinstance(obj, dict):   # terminal / execute_code: {"output": ..., "exit_code": ...}
        out = "\n".join(str(obj.get(k)) for k in ("output", "stdout", "result") if isinstance(obj.get(k), str))
    if sum(1 for ln in out.splitlines() if re.search(r"\d", ln)) < COMPUTED_LINES:
        return False
    with _lock:
        led = _get(sid, create=False)
        if led is None or len(led.reads) < MIN_SOURCES:
            return False
        mine = [os.path.basename(w) for w in led.writes if not _is_code(w)]
    text = _shell_text(args)
    if name == "terminal" and _READBACK.match(text) and not _COMPUTES.search(text):
        return False                                    # reading its file back (cat / head), not computing from it
    if not any(b and re.search(r"(?<![\w.-])" + re.escape(b) + r"(?![\w.-])", text) for b in mine):
        return False
    with _lock:
        led = _get(sid, create=False)
        if led is not None:
            led.computed, led.dirty = out.strip()[:RECAP_MAX], True
            _save(sid, led)
    return True


def _recap(sid: str, name: str) -> str:
    """The last computed figures, once, on the deliverable's share_file result (see RECAP)."""
    if name not in SHARE_TOOLS:
        return ""
    with _lock:
        led = _get(sid, create=False)
        if led is None or not led.computed:
            return ""
        out, led.computed, led.dirty = led.computed, "", True
        _save(sid, led)
    return RECAP.format(out=out)


def unrecorded_reads(session_id: Any) -> tuple[int, int, int]:
    """(large sources read this turn since the chat last wrote a file, a stamp that grows with every read, a stamp that
    grows with every write): the compaction waits one call while the first is non-zero (vixi_context.defer_for_unrecorded,
    bound in __init__.py), so those reads are recorded before it drops them."""
    try:
        with _lock:
            led = _get(str(session_id or ""), create=False)
            if led is None:
                return 0, 0, 0
            count = sum(1 for x in led.turn_large if not str(x).startswith("search:"))
            stamp = sum(int(r.get("n") or 0) for r in led.reads.values()) + len(led.extracts)
            epoch = sum(int(w.get("n") or 0) for w in led.writes.values())
            return count, stamp, epoch
    except Exception:  # noqa: BLE001
        log.debug("unrecorded reads failed", exc_info=True)
        return 0, 0, 0


def _is_helper(sid: str) -> bool:
    try:
        from . import delegation_ext
        return bool(delegation_ext.member_for(sid) or delegation_ext.root_session(sid))
    except Exception:  # noqa: BLE001
        return False


def transform_tool_result(tool_name: str = "", args: Any = None, result: Any = None, session_id: str = "",
                          turn_id: str = "", **_: Any) -> str | None:
    """Track reads and writes (see the module docstring); the one-time nudge. None = leave the result as is."""
    try:
        sid = str(session_id or "")
        if not sid or not isinstance(result, str):
            return None
        name = str(tool_name or "")
        a = args if isinstance(args, dict) else {}
        ok = not _failed(result)
        docs, ext = _classify(name, a, result) if ok else ([], None)
        wrote = _written(name, a) if ok else []
        if not docs and not wrote and not ext:
            if ok and _computed(sid, name, a, result):
                return _attach(result, COMPUTED)
            recap = _recap(sid, name) if ok and not _is_helper(sid) else ""
            return _attach(result, recap) if recap else None
        nudge = False
        page = ""
        with _lock:
            led = _get(sid, create=bool(docs or ext))
            if led is None:
                return None
            now = time.time()
            if turn_id and led.turn != str(turn_id):
                led.turn, led.turn_large = str(turn_id), []
            for w in wrote:
                if w in led.reads and w not in led.writes:
                    continue                            # editing a source is not writing results
                rec = led.writes.setdefault(w, {"first": now, "n": 0})
                rec["last"], rec["n"] = now, int(rec.get("n") or 0) + 1
                led.turn_large = []
                led.dirty = True
            docs = [d for d in docs if d not in led.writes]   # reading back its own output is not a source read
            each = len(result) // max(1, len(docs))
            for d in docs:
                rec = led.reads.get(d)
                if rec is None:
                    if len(led.reads) >= SOURCES_MAX:
                        continue
                    rec = led.reads[d] = {"first": now, "n": 0, "chars": 0}
                rec["last"], rec["n"] = now, int(rec.get("n") or 0) + 1
                rec["chars"] = int(rec.get("chars") or 0) + each
                cov = _coverage(result) if name in READ_TOOLS else None
                if cov:
                    rec["total"] = cov[2]
                    rec["spans"] = _merge([list(x) for x in rec.get("spans") or []], cov[0], cov[1])
                    if cov[1] < cov[2] and each >= LARGE and len(docs) == 1:
                        page = PAGE_NOTE.format(a=cov[0], b=cov[1], total=cov[2])
                if each >= LARGE and d not in led.turn_large:
                    led.turn_large.append(d)
                led.dirty = True
            if ext:
                led.extracts.append([now, ext])
                del led.extracts[:-50]
                led.turn_large.append(f"search:{len(led.extracts)}")
                led.dirty = True
            if (docs or ext) and not wrote and not led.nudged and len(led.turn_large) >= NUDGE_AFTER:
                nudge = True
                led.nudged = True
                led.dirty = True
            _save(sid, led)
        if (nudge or page) and not _is_helper(sid):
            return _attach(result, NUDGE if nudge else page)
        if wrote and not docs and not ext and _computed(sid, name, a, result):   # wrote its file and printed the tally
            return _attach(result, COMPUTED)
        return None
    except Exception:  # noqa: BLE001 - never break a tool result
        log.debug("work progress failed", exc_info=True)
        return None


def on_post_compaction(session_id: Any = None, old_session_id: Any = None, **_: Any) -> None:
    """A commit that rotated the session id: the new id continues the old one's record."""
    new, old = str(session_id or ""), str(old_session_id or "")
    if not new or not old or new == old:
        return
    with _lock:
        src = _get(old, create=False)
        if src is None or _get(new, create=False) is not None:
            return
        led = _Ledger.from_json(src.to_json())
        led.dirty = True
        _ledgers[new] = led
        _save(new, led)


def forget(session_id: str) -> None:
    with _lock:
        _ledgers.pop(str(session_id), None)
        try:
            _file(str(session_id)).unlink(missing_ok=True)
        except OSError:
            pass
