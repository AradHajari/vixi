"""Which Auto-mode keys a tool call needs (docs/AUTO-MODE.md): one Vixi risk classifier for commands and code.

``auto_keys(tool, args)`` returns ``{auto_key: plain reason}`` for what the call would do that the user may not have
allowed in Auto (``destructive``, ``install``, ``uploads``); ``{}`` means nothing risky. The reason is shown on the
approval card ("Delete ~/qa/victim and everything in it", "Install cowsay (pip)").

Inputs: ``terminal`` / ``node_run`` read ``args["command"]``, ``execute_code`` reads ``args["code"]`` (Python delete APIs,
plus the shell strings it runs), ``node_write_file`` reads ``args["path"]`` (system and sign-in files). Editing files
(``write_file``, ``patch``) is routine work and never classified.

Two layers, unioned:
1. upstream's own dangerous-command detection (``tools.approval_detection.detect_dangerous_command``) when it is importable
   (inside the gateway): its descriptions map to ``install`` / ``uploads`` / ``destructive``, so upstream's list of what is
   irreversible is reused rather than copied;
2. Vixi's rules (always on, so tests and upstream drift are covered): deletes outside scratch locations, package installs
   and removals, remote-script runs, and the destructive rules ``approvals.sensitivity`` shares with @hermes/protocol.

Only an allow-list of upstream descriptions counts (deletes, git history, SQL, disks, services, system files, permissions,
remote scripts, uninstalls); ``python -c``, ``bash -lc``, heredocs and the like never make Auto ask by themselves. What they
run is judged instead: ``sh -c`` / ``eval`` strings and ``$(…)`` / backticks as command lines, inline programs
(``python3 -c``, ``node -e``, ``perl -e``, ``ruby -e``, ``osascript -e``, ``python3 - <<EOF``) like execute_code.

Commands are tokenised quote-aware (``shlex``), so quoted prose (``git commit -m "rm -rf docs"``) is data, never a command;
shell reserved words (``{``, ``do``, ``then``, ``!``…) are stripped like ``sudo``, so a delete inside a group, loop or
conditional is judged. Upstream's detection reads raw text, so it gets the command with prose quotes and non-shell heredoc
bodies blanked (:func:`mask_prose`); its delete flags are left to Vixi's own analysis only when every simple command
upstream would flag as a delete was judged by Vixi. Scratch locations (``/tmp``, ``$TMPDIR``, ``node_modules``, ``.cache``, and ``dist`` / ``build`` /
``target`` inside the project) never count as destructive; paths are normalised first, so ``..`` can't escape them.
Restoring a project's own dependencies (``npm ci``, ``pip install -r requirements.txt``, ``uv sync``) is not an install.
:func:`destructive_reason` (Smart's floor) is only the irreversible deletes (Vixi's rules, or an upstream delete flag Vixi's
parsing could not judge). Python / JS / Perl / Ruby delete calls on a literal scratch path never count either.
Stdlib only; never raises.
"""
from __future__ import annotations

import os
import posixpath
import re
import shlex
from typing import Any, Callable, Iterable

# Contract order of the Auto keys (permissions.AUTO_ACTIONS / @hermes/protocol AUTO_ACTIONS; tests check the parity).
AUTO_ORDER = ("quit_close", "submit_forms", "install", "destructive", "send_as_you", "uploads", "payments", "passwords",
              "protected_apps")

# ------------------------------------------------------------------------------------------------ uploads
# Upstream's own danger patterns don't know curl/scp uploads (only secret-file uploads), so these are Vixi's.
UPLOAD_RES = tuple(re.compile(p, re.I) for p in (
    r"(?:^|[\s;&|(])curl\b(?=.*(?:\s-[A-Za-z]*[FTd]\b|\s--(?:form|upload-file|data[a-z-]*|json)\b|\s-X\s*(?:POST|PUT|PATCH)\b))",
    r"(?:^|[\s;&|(])wget\b.*--(?:post|body)-(?:file|data)",
    r"(?:^|[\s;&|(])(?:scp|sftp|rclone)\s",
    r"(?:^|[\s;&|(])rsync\b.*\s\S+:\S",
    r"(?:^|[\s;&|(])(?:nc|ncat|socat)\s",
))


def is_upload(command: str) -> bool:
    return isinstance(command, str) and any(r.search(command) for r in UPLOAD_RES)


def _upload_reason(command: str) -> str:
    host = re.search(r"https?://([^/\s'\"?:]+)", command)
    if not host:
        host = re.search(r"(?:^|\s)(?:[\w.-]+@)?([A-Za-z0-9][\w.-]*\.[A-Za-z]{2,}|[A-Za-z0-9][\w-]*):\S", command)
    f = re.search(r"(?:(?<=[=\s])@|(?:\s-T|\s--upload-file|--post-file)[\s=]+)['\"]?([^\s'\";|&]+)", command)
    if not f:  # scp/rsync: the first plain local operand
        m = re.search(r"\b(?:scp|rsync|sftp|rclone)\b((?:\s+-\S+)*)\s+([^\s:'\"-][^\s:'\"]*)\s", command)
        f = m and re.match(r"(.*)", m.group(2))
    name = os.path.basename(f.group(1).rstrip("/")) if f else ""
    where = f" to {host.group(1)}" if host else " to another computer"
    return (f"Upload {_short(name, 60)}" if name and name not in (".", "-") else "Upload files or data") + where


# ------------------------------------------------------------------------------------------------ shell parsing
_SEPARATORS = {";", "&&", "||", "|", "&", "(", ")", "|&", ";;", "&;"}
_WRAPPERS = {"sudo", "doas", "env", "exec", "nohup", "setsid", "time", "command", "builtin", "nice", "ionice", "timeout",
             "stdbuf", "caffeinate", "arch"}
_WRAPPER_ARG_OPTS = {"-u", "--user", "-g", "--group", "-n", "-c", "--close-from", "-h", "--host", "-p", "--prompt",
                     "-C", "-s", "-k", "--signal", "-t"}
# Shell reserved words that start a simple command inside a group, loop or conditional (`{ rm -rf ~/x; }`,
# `for d in a; do rm -rf ~/$d; done`, `if …; then rm …; fi`): stripped like wrappers, so the command after them is judged.
_RESERVED = {"{", "}", "!", "do", "done", "then", "else", "elif", "fi", "if", "while", "until", "esac", "coproc"}
_SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "powershell.exe", "cmd", "cmd.exe"}
_SCRIPT_RUNNERS = _SHELLS | {"python", "python3", "perl", "ruby", "node", "iex", "invoke-expression"}
_FETCHERS = {"curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "fetch"}


class _Seg:
    """One simple command: its argv (wrappers stripped), whether it reads a pipe, and the command piping into it."""
    __slots__ = ("argv", "piped_from", "redirects", "via_xargs", "has_inner")

    def __init__(self, argv: list[str], piped_from: list[str] | None, redirects: list[str], via_xargs: bool):
        self.argv, self.piped_from, self.redirects, self.via_xargs = argv, piped_from, redirects, via_xargs
        self.has_inner = False  # its own command line(s) were parsed as segments too (sh -c, eval, $(…) / `…` in a word)


def _unquoted_backticks(text: str) -> str:
    """`` `cmd` `` outside quotes runs ``cmd``: make each backtick a command separator. Inside double quotes the word keeps
    it (``_segments`` parses ``$(…)`` / backticks inside words), inside single quotes it is data."""
    if "`" not in text:
        return text
    out, q = [], ""
    for c in text:
        if q:
            q = "" if c == q else q
        elif c in "'\"":
            q = c
        elif c == "`":
            out.append(" ; ")
            continue
        out.append(c)
    return "".join(out)


_OPS_ONLY = re.compile(r"[();<>|&]+")
_OPS = re.compile(r"&>>|&>|>>|<<<|<<-|<<|>&|<&|>\||&&|\|\||;;|\|&|[;|&()<>]")
_SUBST = re.compile(r"\$\(([^()]*(?:\([^()]*\)[^()]*)*)\)|`([^`]*)`")


def strip_comments(command: str) -> str:
    """``command`` without its shell comments: an unquoted, unescaped ``#`` at the start of a word (start of text, after
    whitespace or after ``; & | (``) runs to the end of the line. ``a#b``, ``$#``, ``${#x}``, ``\\#`` and a ``#`` inside
    quotes are not comments. A comment's words are never operands (``rm -rf build # clean up`` deletes ``build``), and
    ``echo hi # rm -rf ~/x`` runs nothing but echo. An unterminated quote simply stops stripping (fail-safe)."""
    if "#" not in command:
        return command
    out: list[str] = []
    q = ""
    prev = "\n"
    i, n = 0, len(command)
    while i < n:
        c = command[i]
        if q:
            if c == "\\" and q in ('"', "$'") and i + 1 < n:  # `$'..'` is ANSI-C quoting: backslash escapes
                out.append(c)
                i += 1
                c = command[i]
            elif c == q[-1]:
                q = ""
        elif c == "\\" and i + 1 < n:
            out.append(c)
            i += 1
            c = command[i]
            out.append(c)
            prev = "\\"  # an escaped `$` is literal, so a following quote is not ANSI-C
            i += 1
            continue
        elif c in "'\"":
            q = "$'" if c == "'" and prev == "$" else c
        elif c == "#" and (prev.isspace() or prev in ";&|("):
            while i < n and command[i] != "\n":
                i += 1
            continue
        out.append(c)
        prev = c
        i += 1
    return "".join(out)


def _tokens(command: str) -> list[str]:
    # Newlines separate commands; inside quotes they stay part of one quoted token (data).
    text = _unquoted_backticks(strip_comments(command).replace("\r", "").replace("\n", " ; "))
    if re.search(r"(?:^|[\s\"'])[A-Za-z]:\\|\\\\[\w.$-]", text):  # Windows paths: a backslash is a separator, not an escape
        text = text.replace("\\", "/")
    try:
        lex = shlex.shlex(text, posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        lex.commenters = ""
        out: list[str] = []
        for t in lex:  # shlex glues runs of operators (`f()`, `)&&`, `;{`): split them back into single operators
            out.extend(_OPS.findall(t) if len(t) > 1 and _OPS_ONLY.fullmatch(t) else [t])
        return out
    except ValueError:  # unbalanced quotes: a rough split, still separator-aware
        return [t for t in re.split(r"\s+|(?=[;&|()])|(?<=[;&|()])", text) if t]


def _strip_wrappers(argv: list[str]) -> tuple[list[str], bool]:
    via_xargs = False
    i = 0
    while i < len(argv):
        w = argv[i]
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", w):
            i += 1
            continue
        if w in _RESERVED:
            i += 1
            continue
        name = os.path.basename(w).lower()
        if name in _WRAPPERS or name == "xargs":
            via_xargs = via_xargs or name == "xargs"
            i += 1
            while i < len(argv) and argv[i].startswith("-"):
                opt = argv[i]
                i += 1
                if opt in _WRAPPER_ARG_OPTS and i < len(argv) and name != "env":
                    i += 1
            if name == "timeout" and i < len(argv) and re.fullmatch(r"[\d.]+[smhd]?", argv[i]):
                i += 1
            continue
        break
    return argv[i:], via_xargs


def _lead(text: str) -> str:
    """The command word of the last simple command in ``text`` (wrappers and VAR=x stripped), lower-cased basename."""
    words = re.split(r"[;&|(\n`]|\$\(", text)[-1].split()
    i = 0
    while i < len(words):
        w = words[i]
        name = os.path.basename(w).lower()
        if w in _RESERVED:
            i += 1
            continue
        if re.fullmatch(r"[A-Za-z_]\w*=\S*", w) or name in _WRAPPERS:
            i += 1
            while i < len(words) and words[i].startswith("-"):
                i += 1
            continue
        return name
    return ""


_HEREDOC = re.compile(r"(?<!<)<<-?\s*(['\"]?)([A-Za-z_][\w.-]*)\1")


def _heredocs(command: str) -> str:
    """Heredoc bodies are data unless something runs them: ``bash <<EOF`` keeps its lines as commands, an SQL client gets
    its body as one quoted argument (so the SQL rules see it), an interpreter (``python3 - <<EOF``, ``node <<EOF``) gets it
    as its inline program (``-c`` / ``-e``), anything else (``git commit -F - <<EOF``, ``cat > f <<EOF``) drops the body."""
    if "<<" not in command:
        return command
    lines, out, i = command.split("\n"), [], 0
    while i < len(lines):
        line = lines[i]
        i += 1
        m = _HEREDOC.search(line)
        if not m:
            out.append(line)
            continue
        body = []
        while i < len(lines) and lines[i].strip() != m.group(2):
            body.append(lines[i])
            i += 1
        i += 1
        name, head, tail = _lead(line[:m.start()]), line[:m.start()], line[m.end():]
        if name in _SHELLS or name == "ssh":
            out.extend([head + tail, *body])
        elif name in _SQL_CLIENTS:
            out.append(f"{head} {shlex.quote(' '.join(body))}{tail}")
        elif _PY_NAMES.fullmatch(name) or name in _LANGS:  # python3 - <<EOF: the body is the program
            flag = "-c" if _PY_NAMES.fullmatch(name) else "-e"
            out.append(f"{head.rstrip()} {flag} {shlex.quote(chr(10).join(body))}{tail}")
        else:
            out.append(head + tail)
    return "\n".join(out)


# Commands whose quoted arguments are prose or data, never run: `git commit -m "rm -rf old docs"`, `echo "drop table x"`.
_PROSE = frozenset({"echo", "printf", "git", "gh", "glab", "hub", "grep", "egrep", "fgrep", "rg", "ag", "ack", "jq", "yq",
                    "logger", "say", "notify-send", "curl", "wget", "http", "https", "xh", "test", "[", "[[", "read",
                    "export", "declare", "local", "set", "sort", "uniq", "tr", "cut", "head", "tail", "wc", "column",
                    "touch", "mkdir", "cd", "ls", "cat", "less", "diff", "sed", "tee", "npm", "pnpm", "yarn", "pytest"})
_QUOTED = re.compile(r'"(?:\\.|[^"\\])*"|\'[^\']*\'')


def mask_prose(command: str) -> str:
    """``command`` with heredoc bodies that aren't commands dropped, and the multi-word quoted arguments of prose commands
    (``_PROSE``) blanked, for upstream's detection, which reads the raw text (v0.22.4 does not mask quotes)."""
    text = _heredocs(command)
    out: list[str] = []
    pos = 0
    for m in _QUOTED.finditer(text):
        out.append(text[pos:m.start()])
        pos = m.end()
        q = m.group(0)
        runs = q[0] == '"' and re.search(r"`|\$\(", q)  # "…$(cmd)…" runs cmd even in prose
        out.append('"_"' if re.search(r"\s", q[1:-1]) and _lead("".join(out)) in _PROSE and not runs else q)
    out.append(text[pos:])
    return "".join(out)


def _segments(command: str, depth: int = 0) -> list[_Seg]:
    out: list[_Seg] = []
    cur: list[str] = []
    redirects: list[str] = []
    prev: list[str] | None = None
    piped = False
    toks = _tokens(_heredocs(command))
    i = 0

    def close(sep: str | None) -> None:
        nonlocal cur, redirects, prev, piped
        argv, via_xargs = _strip_wrappers(cur)
        if argv or redirects:
            name = os.path.basename(argv[0]).lower() if argv else ""
            # sh -c "…", bash -lc '…', eval "…": the string is a command line of its own.
            inner = None
            if depth < 3 and name in _SHELLS | {"eval"}:
                if name == "eval":
                    inner = " ".join(argv[1:])
                else:
                    for j, a in enumerate(argv[1:], 1):
                        if re.fullmatch(r"-[a-z]*c|/c|-command|-c", a, re.I) and j + 1 < len(argv):
                            inner = argv[j + 1]
                            break
            seg = _Seg(argv, prev if piped else None, redirects, via_xargs)
            out.append(seg)
            if inner:
                seg.has_inner = True
                out.extend(_segments(inner, depth + 1))
            # "$(rm -rf ~/x)" / "`rm -rf ~/x`" inside a (double-quoted) word still runs.
            for w in argv if depth < 3 else ():
                for m in _SUBST.finditer(w):
                    seg.has_inner = True
                    out.extend(_segments(m.group(1) if m.group(1) is not None else m.group(2), depth + 1))
            prev = argv
        piped = sep in ("|", "|&")
        if sep and sep not in ("|", "|&"):
            prev = None
        cur, redirects = [], []

    while i < len(toks):
        t = toks[i]
        if t in _SEPARATORS:
            close(t)
        elif re.fullmatch(r"\d*[<>]+&?|&>>?", t):
            if i + 1 < len(toks) and toks[i + 1] not in _SEPARATORS:
                if not t.startswith("<<"):
                    redirects.append(toks[i + 1])
                i += 1
        elif t == "$" and i + 1 < len(toks) and toks[i + 1] == "(":
            cur.append("$(…)")
            close(None)
            i += 1
        else:
            cur.append(t)
        i += 1
    close(None)
    return out


# ------------------------------------------------------------------------------------------------ deletes
SCRATCH_PREFIXES = ("/tmp/", "/var/tmp/", "/private/tmp/", "/private/var/tmp/", "/private/var/folders/", "/var/folders/",
                    "$tmpdir/", "${tmpdir}/", "%temp%/", "%tmp%/", "$env:temp/")
# Build output and caches: scratch wherever they are (`rm -rf ~/app/node_modules`).
SCRATCH_SEGMENTS = frozenset({"node_modules", ".cache", "__pycache__", ".next", ".pytest_cache"})
# Project build output: scratch only inside the project (a relative path, `rm -rf dist`, `rm -rf app/build`). A folder the
# user named `build` or `dist` in their home (`rm -rf ~/work/build`) is not.
PROJECT_OUTPUT_SEGMENTS = frozenset({"dist", "build", "target"})
_RM_NAMES = {"rm", "unlink", "shred", "trash", "srm", "trash-put", "gio-trash"}
_PS_DELETE = {"remove-item", "ri", "rmdir", "rd", "del", "erase"}  # PowerShell aliases of Remove-Item; cmd del/rmdir /s


def _is_scratch(path: str) -> bool:
    """A delete target that never counts as destructive. The path is normalised first, so `..` can't walk out of a scratch
    location (`/tmp/../opt/x`, `node_modules/../src`)."""
    p = path.strip("'\"").replace("\\", "/")
    if not p:
        return False
    p = re.sub(r"^(?:\$HOME|\$\{HOME\})(?=/|$)", "~", p)
    if p == "~" or p.startswith("~/"):
        p = os.path.expanduser("~") + p[1:]
    norm = posixpath.normpath(p).lower()
    parts = [s for s in norm.split("/") if s]
    if ".." in parts:  # leaves the folder it names: never scratch
        return False
    if (norm + "/").startswith(SCRATCH_PREFIXES) and norm.rstrip("/") + "/" not in SCRATCH_PREFIXES:
        return True
    tmpdir = posixpath.normpath(os.environ.get("TMPDIR", "") or "/").lower()
    if len(tmpdir) > 4 and norm.startswith(tmpdir + "/"):
        return True
    relative = not norm.startswith(("/", "~", "$", "%")) and not re.match(r"[a-z]:", norm)
    return any(s in SCRATCH_SEGMENTS or (relative and s in PROJECT_OUTPUT_SEGMENTS) for s in parts)


def _verification_cleanup(command: str) -> bool:
    try:
        from tools.approval_detection import _is_verification_artifact_cleanup  # type: ignore[import-not-found]
        return bool(_is_verification_artifact_cleanup(command))
    except Exception:  # noqa: BLE001 - not in the gateway / upstream drift
        return False


def _home_short(path: str) -> str:
    home = os.path.expanduser("~")
    p = path
    if home and home != "/" and (p == home or p.startswith(home + "/")):
        p = "~" + p[len(home):]
    p = re.sub(r"^/(?:Users|home)/[^/]+(?=/|$)", "~", p)
    return p


def _short(s: str, n: int) -> str:
    return s if len(s) <= n else s[: n - 1] + "…"


def _delete_reason(seg: _Seg) -> str | None:
    if not seg.argv:
        return None
    name = os.path.basename(seg.argv[0]).lower()
    args = seg.argv[1:]
    if name in _RM_NAMES:
        ops, flags, end = [], [], False
        for a in args:
            if not end and a == "--":
                end = True
            elif not end and a.startswith("-") and len(a) > 1:
                flags.append(a)
            else:
                ops.append(a)
        if not ops:
            return "Delete files (rm from a list)" if seg.via_xargs else None
        risky = [o for o in ops if not _is_scratch(o)]
        if not risky:
            return None
        recursive = name == "rm" and any(f == "--recursive" or (not f.startswith("--") and "r" in f.lower()) for f in flags)
        what = _short(_home_short(risky[0]), 60)
        more = f" and {len(risky) - 1} more" if len(risky) > 1 else ""
        return f"Delete {what}{more}" + (" and everything in it" if recursive and not more else "")
    if name in _PS_DELETE:
        low = [a.lower() for a in args]
        ps = name in ("remove-item", "ri")
        if not ps and not any(a in ("/s", "-recurse", "-r") for a in low) and name not in ("del", "erase"):
            return None
        if name in ("del", "erase") and not any(a in ("/s", "/q", "-recurse", "-force") for a in low):
            return None
        ops = [a for a in args if not a.startswith(("-", "/")) or re.match(r"^/[^sSqQfF]", a) or "\\" in a or a.startswith("/")]
        ops = [a for a in ops if a.lower() not in ("/s", "/q", "/f")]
        risky = [o for o in ops if not _is_scratch(o)]
        if ops and not risky:
            return None
        return f"Delete {_short(_home_short(risky[0]), 60)} and everything in it" if risky else "Delete files and folders"
    if name == "find" and ("-delete" in args or any(a in ("-exec", "-execdir", "-ok") and i + 1 < len(args)
                                                     and os.path.basename(args[i + 1]) in ("rm", "unlink", "shred")
                                                     for i, a in enumerate(args))):
        roots = [a for a in args[:1] if not a.startswith("-")] or ["."]
        return None if all(_is_scratch(r) for r in roots) else f"Delete files found under {_short(_home_short(roots[0]), 60)}"
    if name == "diskutil" and args and args[0].lower().startswith(("erase", "zerodisk", "secureerase", "reformat")):
        return "Erase a disk (diskutil)"
    return None


# Destructive commands beyond deletes. Each runs on one simple command (argv joined), so quoted prose never matches.
_GIT_RULES: tuple[tuple[str, str], ...] = (
    (r"^git (?:-\S+ \S+ )*reset (?:.* )?--h(?:a(?:r(?:d)?)?)?\b", "Discard uncommitted changes (git reset --hard)"),
    (r"^git (?:-\S+ \S+ )*clean (?:.* )?-[a-z]*f", "Delete untracked files (git clean)"),
    (r"^git (?:-\S+ \S+ )*push\b.*(?:--force\b|--force-with-lease\b|(?<= )-f\b|(?<= )\+\S)", "Overwrite the remote history (git push --force)"),
    (r"^git (?:-\S+ \S+ )*branch\b.*(?: -D\b| --delete .*--force| --force .*--delete| -d .*-f\b| -f .*-d\b)", "Delete a git branch"),
    (r"^git (?:-\S+ \S+ )*checkout (?:.* )?(?:-- \.|\.\s*$|-f\b|--force\b)", "Discard uncommitted changes (git checkout)"),
    (r"^git (?:-\S+ \S+ )*restore (?:.* )?(?:\.|:/)$", "Discard uncommitted changes (git restore)"),
    (r"^git (?:-\S+ \S+ )*stash (?:drop|clear)\b", "Delete saved git stashes"),
)
_SQL_CLIENTS = {"psql", "mysql", "mariadb", "sqlite3", "duckdb", "sqlcmd", "mongosh", "mongo", "clickhouse-client", "cqlsh",
                "redis-cli", "supabase", "prisma"}
_SQL_RES = (
    (re.compile(r"\bdrop\s+(?:table|database|schema|collection|index|view)\b", re.I), "Delete database data (DROP)"),
    (re.compile(r"\btruncate\s+(?:table\s+)?\w", re.I), "Empty a database table (TRUNCATE)"),
    (re.compile(r"\bdelete\s+from\s+\S+\s*(?:;|$|\"|')", re.I), "Delete every row of a table (DELETE without WHERE)"),
    (re.compile(r"\b(?:flushall|flushdb|dropdatabase|\.drop\(\))", re.I), "Delete database data"),
    (re.compile(r"\bmigrate\s+reset\b|\bdb\s+reset\b", re.I), "Reset a database"),
)


def _other_destructive(seg: _Seg) -> str | None:
    if not seg.argv:
        for r in seg.redirects:
            if re.match(r"/dev/(?:sd|nvme|disk|hd|mmcblk)", r):
                return "Overwrite a disk"
        return None
    name = os.path.basename(seg.argv[0]).lower()
    line = " ".join([name] + seg.argv[1:])
    for r in seg.redirects:
        if re.match(r"/dev/(?:sd|nvme|disk|hd|mmcblk)", r):
            return "Overwrite a disk"
    if name == "git":
        for pat, reason in _GIT_RULES:
            if re.search(pat, line):
                return reason
        return None
    if name in _SQL_CLIENTS:
        sql = line + (" " + " ".join(seg.piped_from[1:]) if seg.piped_from else "")  # echo "DROP TABLE x" | psql
        for rx, reason in _SQL_RES:
            if rx.search(sql):
                return reason
        return None
    if name.startswith("mkfs") or name in ("wipefs", "diskpart", "format", "format.com", "format-volume", "clear-disk"):
        return "Erase a disk or drive"
    if name == "dd" and any(a.startswith("of=") for a in seg.argv[1:]):
        return "Overwrite a disk or file (dd)"
    if name in ("docker", "podman") and re.search(r"\b(?:system|volume|image|container) prune\b|\bvolume rm\b|\brmi\b", line):
        return "Delete containers, images or volumes"
    if name == "kubectl" and re.search(r"\bdelete\b", line):
        return "Delete cloud resources (kubectl delete)"
    if name == "terraform" and re.search(r"\bdestroy\b", line):
        return "Destroy cloud resources (terraform destroy)"
    return None


def _permission_reason(seg: _Seg) -> str | None:
    """Destructive in Auto, but not an irreversible delete (Smart's floor leaves it to the guardian)."""
    if seg.argv and os.path.basename(seg.argv[0]).lower() == "chmod" and re.search(
            r"(?:^| )-(?:R|-recursive)\b.*\b777\b", " ".join(seg.argv[1:])):
        return "Open up every file to everyone (chmod -R 777)"
    return None


# ------------------------------------------------------------------------------------------------ evasion / obfuscation
_DECODER_NAMES = frozenset({"base64", "base32", "xxd", "openssl", "gzip", "gunzip", "zcat", "gzcat", "bzip2", "bunzip2", "xz", "unxz", "uudecode"})
_EXEC_TARGETS = _SCRIPT_RUNNERS | {"eval", "source", "."}
_ENCODED_SHELL_RES = (
    # Decode-to-interpreter pipelines, process substitution, or eval $(... | base64 -d)
    re.compile(r"\b(?:base64|base32)\b[^|;&\n]*(?:-[A-Za-z]*[dD]\b|--decode\b)[^;&\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b", re.I),
    re.compile(r"\b(?:base64|base32)\b[^|;&\n]*(?:-[A-Za-z]*[dD]\b|--decode\b)[^;&\n]*\|\s*(?:python\d*(?:\.\d+)?|perl|ruby|node|nodejs|bun|deno)\b", re.I),
    re.compile(r"\b(?:xxd\s+[^|;&\n]*-r\b|openssl\s+enc\b[^|;&\n]*-d\b|(?:gzip|bzip2|xz)\s+[^|;&\n]*-d\b|(?:gunzip|zcat|gzcat)\b)[^;&\n]*\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k)?sh|python\d*(?:\.\d+)?|perl|ruby|node)\b", re.I),
    re.compile(r"""\b(?:eval|source)\b[^;&\n]*(?:\$\(|`)[^)`\n]*\b(?:base64|base32|xxd|openssl|gunzip|zcat|printf\s+['"]?\\x)""", re.I),
    re.compile(r"\b(?:ba|z|da|k)?sh\b[^;&\n]*<\([^)\n]*\b(?:base64|base32|xxd|openssl|gunzip|zcat)\b", re.I),
    re.compile(r"\b(?:pwsh|powershell(?:\.exe)?)\b[^;&\n]*\s-(?:e|ec|enc|encodedcommand)\b", re.I),
    # $IFS / ${IFS} used as command-word separator for destructive/evasive invocations (e.g. rm$IFS-rf$IFS/etc)
    re.compile(r"(?:^|[\s;&|(])(?:rm|shred|unlink|dd|mkfs|chmod|chown|eval|sh|bash|zsh|curl|wget)\$(?:IFS|\{IFS\})", re.I),
    re.compile(r"\bIFS\s*=[^\s;&|]+\s*[;&|\s]+.*\b(?:rm|eval|sh|bash|zsh|curl|wget|python\d*)\b", re.I),
)


def _is_decoder_cmd(argv: list[str]) -> bool:
    if not argv:
        return False
    name = os.path.basename(argv[0]).lower()
    if name not in _DECODER_NAMES:
        return False
    rest = argv[1:]
    if name in ("gunzip", "zcat", "gzcat", "bunzip2", "unxz", "uudecode"):
        return True
    if name in ("base64", "base32"):
        return any(a in ("-d", "-D", "--decode") or (a.startswith("-") and not a.startswith("--") and ("d" in a or "D" in a)) for a in rest)
    if name == "xxd":
        return any(a in ("-r", "--revert") or (a.startswith("-") and not a.startswith("--") and "r" in a) for a in rest)
    if name == "openssl":
        return "enc" in rest and any(a in ("-d", "-base64", "-a") for a in rest)
    if name in ("gzip", "bzip2", "xz"):
        return any(a in ("-d", "--decompress", "--uncompress") or (a.startswith("-") and not a.startswith("--") and "d" in a) for a in rest)
    return False


def _evasion_reason(seg: _Seg) -> str | None:
    """Detect obfuscated/decoded pipe-to-interpreter execution (e.g. base64 -d | sh, xxd -r | bash)."""
    if not seg.argv:
        return None
    name = os.path.basename(seg.argv[0]).lower()
    if name in _EXEC_TARGETS and seg.piped_from and _is_decoder_cmd(seg.piped_from):
        return "Run a hidden (encoded) command"
    return None


# ------------------------------------------------------------------------------------------------ installs
_PIP_VALUE_OPTS = {"-r", "--requirement", "-c", "--constraint", "-e", "--editable", "-i", "--index-url", "--extra-index-url",
                   "-t", "--target", "--prefix", "--root", "-f", "--find-links", "--python-version", "--platform",
                   "--implementation", "--abi", "--src", "--upgrade-strategy", "--progress-bar", "--python", "-p",
                   "--cache-dir", "--log", "--trusted-host", "--proxy", "--timeout", "--retries", "--report", "--group",
                   "--only-binary", "--no-binary", "--config-settings", "-C", "--global-option", "--install-option"}
_JS_VALUE_OPTS = {"--prefix", "--registry", "--cwd", "--cache", "--userconfig", "-w", "--workspace", "--filter", "-F",
                  "--dir", "-C", "--tag", "--save-prefix", "--modules-folder", "--network-timeout", "--loglevel"}
_LOCAL = re.compile(r"^(?:\.{1,2}(?:[/\\]|$)|[/~\\]|[A-Za-z]:\\|file:)|\.(?:whl|tar\.gz|zip|tgz)$")


def _operands(args: Iterable[str], value_opts: set[str]) -> tuple[list[str], list[str]]:
    ops, flags = [], []
    it = iter(args)
    for a in it:
        if a.startswith("-") and len(a) > 1:
            flags.append(a)
            if a in value_opts:
                v = next(it, "")
                if a in ("-e", "--editable") and v and not _LOCAL.search(v):
                    ops.append(v)  # an editable install from a VCS URL is an install
        else:
            ops.append(a)
    return ops, flags


def _pkg(ops: list[str]) -> list[str]:
    return [o for o in ops if o and not _LOCAL.search(o) and not o.startswith("$")]


def _first(ops: list[str]) -> str:
    return _short(re.split(r"[=<>~!\[;@ ]", ops[0], maxsplit=1)[0] or ops[0], 40) if ops else ""


def _install_reason(seg: _Seg) -> str | None:  # noqa: C901 - one table of package managers
    a = seg.argv
    if not a:
        return None
    name = os.path.basename(a[0]).lower()
    name = {"pip3": "pip", "python3": "python", "pnpm": "npm", "yarn": "npm", "bun": "npm", "mamba": "conda",
            "micromamba": "conda", "apt-get": "apt", "yum": "dnf", "choco": "winget", "scoop": "winget"}.get(name, name)
    rest = a[1:]
    sub = rest[0].lower() if rest else ""
    if name == "python" and rest[:2] == ["-m", "pip"]:
        name, rest = "pip", rest[2:]
        sub = rest[0].lower() if rest else ""
    if name == "uv" and sub == "pip":
        name, rest = "pip", rest[1:]
        sub = rest[0].lower() if rest else ""
    tool = "pip" if name == "pip" and os.path.basename(a[0]).lower().startswith("python") else os.path.basename(a[0]).lower()

    def said(verb: str, ops: list[str]) -> str:
        return f"{verb} {_first(ops)} ({tool})" if ops else f"{verb} software ({tool})"

    if name in ("pip", "pipx"):
        ops, _ = _operands(rest[1:], _PIP_VALUE_OPTS)
        if sub == "install":
            pk = _pkg(ops)
            return said("Install", pk) if pk else None
        if sub in ("uninstall", "remove"):
            return said("Uninstall", _pkg(ops))
        return None
    if name == "uv":
        ops, _ = _operands(rest[1:], _PIP_VALUE_OPTS)
        if sub == "tool" and len(rest) > 1 and rest[1] in ("install", "uninstall"):
            return said("Install" if rest[1] == "install" else "Uninstall", _pkg(rest[2:]))
        if sub == "add" and _pkg(ops):
            return said("Install", _pkg(ops))
        if sub == "remove" and ops:
            return said("Uninstall", ops)
        return None
    if name == "poetry" and sub in ("add", "remove"):
        ops, _ = _operands(rest[1:], _PIP_VALUE_OPTS)
        return said("Install" if sub == "add" else "Uninstall", _pkg(ops)) if _pkg(ops) else None
    if name == "npm":
        if sub == "global" and len(rest) > 1:  # yarn global add|remove
            sub, rest = rest[1].lower(), rest[1:] + ["-g"]
        ops, flags = _operands(rest[1:], _JS_VALUE_OPTS)
        global_ = any(f in ("-g", "--global", "--location=global") for f in flags)
        if sub in ("i", "install", "add", "isntall", "in"):
            pk = _pkg(ops)
            return said("Install", pk) if pk or global_ else None
        if sub in ("uninstall", "remove", "rm", "r", "un", "unlink"):
            return said("Uninstall", ops)
        if sub in ("update", "upgrade", "up") and global_:
            return said("Update", ops)
        return None
    if name == "brew":
        if sub in ("install", "reinstall", "upgrade", "tap"):
            return said("Install" if sub != "upgrade" else "Update", [o for o in rest[1:] if not o.startswith("-")])
        if sub in ("uninstall", "remove", "rm", "untap"):
            return said("Uninstall", [o for o in rest[1:] if not o.startswith("-")])
        return None
    if name in ("apt", "dnf", "zypper", "apk", "snap", "flatpak", "port", "winget", "cargo", "gem", "conda", "pkg"):
        ops = [o for o in rest[1:] if not o.startswith("-")]
        if sub in ("install", "in", "add", "reinstall", "upgrade", "full-upgrade", "dist-upgrade"):
            if name in ("cargo",) and not _pkg(ops) and "--git" not in rest:
                return None  # `cargo install --path .` builds the user's own crate
            return said("Install" if "upgrade" not in sub else "Update", _pkg(ops) or ops)
        if sub in ("remove", "rm", "purge", "erase", "del", "uninstall", "autoremove"):
            return said("Uninstall", ops)
        return None
    if name == "go" and sub == "install":
        pk = _pkg([o for o in rest[1:] if not o.startswith("-")])
        return said("Install", pk) if pk else None
    if name == "pacman" and sub.startswith(("-s", "-r", "-u")) and rest[0][:2] in ("-S", "-R", "-U"):
        if rest[0].startswith("-S") and re.search(r"[sicgpl]", rest[0][2:]):
            return None  # -Ss / -Si / -Sc: search, info, cache
        return said("Uninstall" if rest[0].startswith("-R") else "Install", [o for o in rest[1:] if not o.startswith("-")])
    if name == "dpkg" and sub in ("-i", "--install", "-r", "--remove", "-p", "--purge"):
        return said("Install" if sub in ("-i", "--install") else "Uninstall", rest[1:])
    if name == "softwareupdate" and any(x in ("-i", "--install", "-ia") for x in rest):
        return "Install system updates (softwareupdate)"
    if name == "installer" and "-pkg" in rest:
        i = rest.index("-pkg")
        return f"Install {_short(os.path.basename(rest[i + 1]), 40)} (installer)" if i + 1 < len(rest) else "Install a package (installer)"
    if name in ("install-module", "install-package", "install-script", "uninstall-module", "uninstall-package"):
        verb = "Uninstall" if name.startswith("uninstall") else "Install"
        return said(verb, [o for o in rest if not o.startswith("-")])
    if name in ("msiexec",) and any(x.lower() in ("/i", "/x", "/package", "/uninstall") for x in rest):
        return "Install or uninstall a package (msiexec)"
    # A script from the internet run straight away (curl … | sh, iwr … | iex).
    if name in _SCRIPT_RUNNERS and seg.piped_from:
        src = os.path.basename(seg.piped_from[0]).lower()
        if src in _FETCHERS and not [o for o in rest if not o.startswith("-") and o not in ("-", "-s")]:
            return "Run a script from the internet" + (f" ({_host(seg.piped_from)})" if _host(seg.piped_from) else "")
    return None


def _host(argv: list[str]) -> str:
    for a in argv:
        m = re.match(r"https?://([^/\s'\"?:]+)", a)
        if m:
            return m.group(1)
    return ""


_REMOTE_RES = (
    re.compile(r"\b(?:ba|z|da|k)?sh\s+<\(\s*(?:curl|wget)\b", re.I),
    re.compile(r"\b(?:ba|z|da|k)?sh\s+-c\s+[\"']?\$\(\s*(?:curl|wget)\b", re.I),
    re.compile(r"\b(?:iex|invoke-expression)\b.*\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|webclient)\b", re.I),
    re.compile(r"\b(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|]*\|\s*(?:iex|invoke-expression)\b", re.I),
)


# ------------------------------------------------------------------------------------------------ upstream mapping
# An allow-list over upstream's descriptions (tools/approval_detection.py v0.22.4): only these make an Auto chat ask. The
# rest (``script execution via -e/-c flag``, ``shell command via -c/-lc flag``, heredocs, ``sudo -S``, docker daemon
# redirects, parser limits…) neither delete nor install anything, so they stay with Manual / Smart and never ask in Auto.
_INSTALL_DESCRIPTIONS = ("package manager uninstall", "pipe remote content to", "execute remote content via",
                         "execute remote script via")
_UPLOAD_DESCRIPTIONS = ("upload a secret or credential file via curl/wget", "pipe a credential file into a curl/wget upload",
                        "cloud metadata endpoint access")
# Deletes upstream flags that Vixi judges itself (quote-aware, and scratch locations never count).
_DELETE_DESCRIPTIONS = ("delete in root path", "recursive delete", "xargs with rm", "find -exec", "find -delete",
                        "windows cmd destructive delete", "windows powershell destructive delete",
                        "powershell destructive delete", "windows destructive delete")
_DESTRUCTIVE_DESCRIPTIONS = _DELETE_DESCRIPTIONS + (
    "git ", "sql ", "format filesystem", "format drive", "dd to raw", "redirect to raw", "disk copy", "write to block device",
    "wipe ", "disk partitioning", "delete volume shadow", "delete backups", "modify boot configuration", "registry",
    "fork bomb", "kill all processes", "system shutdown", "init 0/6", "systemctl poweroff", "telinit", "force kill",
    "kill processes by regex", "kill process via", "kill hermes", "stop/restart", "hermes update", "force stop service",
    "stop/delete service", "docker compose restart", "docker restart", "overwrite ", "copy/move file into",
    "in-place edit of", "world/other-writable", "recursive world", "recursive chown", "grant everyone", "reset acls",
    "pipe decoded content", "pipe xxd-decoded", "pipe tr-transformed", "powershell encoded command")
# Plain card copy per upstream description family (first prefix wins). Never shows upstream's own product name.
_PLAIN: tuple[tuple[str, str], ...] = (
    ("git reset --hard", "Discard uncommitted changes (git reset --hard)"),
    ("git force push", "Overwrite the remote history (git push --force)"),
    ("git clean with force", "Delete untracked files (git clean)"),
    ("git branch force delete", "Delete a git branch"),
    ("sql drop", "Delete database data (DROP)"),
    ("sql truncate", "Empty a database table (TRUNCATE)"),
    ("sql delete without where", "Delete every row of a table (DELETE without WHERE)"),
    ("recursive delete", "Delete files and folders"),
    ("delete in root path", "Delete files"),
    ("xargs with rm", "Delete files"),
    ("find -", "Delete files"),
    ("windows", "Delete files and folders"),
    ("powershell destructive delete", "Delete files and folders"),
    ("format", "Erase a disk or drive"),
    ("wipe", "Erase a disk or drive"),
    ("disk partitioning", "Change disk partitions"),
    ("disk copy", "Overwrite a disk or file (dd)"),
    ("dd to raw", "Overwrite a disk"),
    ("redirect to raw", "Overwrite a disk"),
    ("write to block device", "Overwrite a disk"),
    ("delete volume shadow", "Delete system backups"),
    ("delete backups", "Delete system backups"),
    ("modify boot configuration", "Change how the computer starts"),
    ("fork bomb", "Overload the computer (fork bomb)"),
    ("system shutdown", "Shut down or restart the computer"),
    ("init 0/6", "Shut down or restart the computer"),
    ("systemctl poweroff", "Shut down or restart the computer"),
    ("telinit", "Shut down or restart the computer"),
    ("stop/restart hermes", "Restart Vixi's workspace (stops running tasks)"),
    ("hermes update", "Update and restart Vixi's workspace (stops running tasks)"),
    ("kill hermes", "Stop Vixi's workspace"),
    ("in-place edit of hermes", "Change Vixi's own settings"),
    ("stop/restart system service", "Stop or restart a system service"),
    ("force stop service", "Stop or remove a system service"),
    ("stop/delete service", "Stop or remove a system service"),
    ("docker", "Stop or restart containers"),
    ("force kill", "Force-quit running programs"),
    ("kill processes by regex", "Force-quit running programs"),
    ("kill process via", "Stop running programs"),
    ("kill all processes", "Stop every running program"),
    ("overwrite system", "Change a system file"),
    ("copy/move file into system config path", "Change a system file"),
    ("copy/move file into sensitive", "Change a system or sign-in file"),
    ("in-place edit of", "Change a system or sign-in file"),
    ("overwrite project env/config", "Overwrite a settings or secrets file"),
    ("registry", "Delete Windows registry entries"),
    ("world/other-writable", "Open up files to everyone (chmod)"),
    ("recursive world", "Open up files to everyone (chmod)"),
    ("recursive chown", "Change who owns files (chown -R root)"),
    ("grant everyone", "Change who can open files"),
    ("reset acls", "Change who can open files"),
    ("pipe decoded", "Run a hidden (encoded) command"),
    ("pipe xxd", "Run a hidden (encoded) command"),
    ("pipe tr", "Run a hidden (encoded) command"),
    ("powershell encoded", "Run a hidden (encoded) command"),
    ("pipe remote content", "Run a script from the internet"),
    ("execute remote", "Run a script from the internet"),
    ("package manager uninstall", "Uninstall software"),
)

_detect: Any = None  # tools.approval_detection.detect_dangerous_command, False when unavailable (reset in tests)


def _upstream_detect() -> Callable[[str], tuple] | None:
    global _detect
    if _detect is None:
        try:
            from tools.approval_detection import detect_dangerous_command  # type: ignore[import-not-found]
            _detect = detect_dangerous_command
        except Exception:  # noqa: BLE001 - outside the gateway
            _detect = False
    return _detect or None


def upstream_flags(command: str) -> tuple[bool, str]:
    """(flagged, description) from upstream's dangerous-command detection on the raw text; (False, "") when unavailable."""
    fn = _upstream_detect()
    if not fn or not command:
        return False, ""
    try:
        r = fn(command)
        return bool(r and r[0]), str((r[2] if len(r) > 2 else "") or "")
    except Exception:  # noqa: BLE001
        return False, ""


def _plain(description: str) -> str:
    d = description.lower()
    for k, v in _PLAIN:
        if d.startswith(k):
            return v
    text = re.sub(r"\bhermes\b", "Vixi", description, flags=re.I)
    return text[:1].upper() + text[1:]


def _map_upstream(description: str) -> str | None:
    d = description.lower()
    if d.startswith(_INSTALL_DESCRIPTIONS):
        return "install"
    if d.startswith(_UPLOAD_DESCRIPTIONS):
        return "uploads"
    if d.startswith(_DESTRUCTIVE_DESCRIPTIONS):
        return "destructive"
    return None


# ------------------------------------------------------------------------------------------------ inline scripts
# `python3 -c '…'`, `node -e '…'`, `perl -e '…'`, `ruby -e '…'`, `osascript -e 'do shell script "…"'`: the script is judged
# like execute_code (its delete APIs, and the shell commands it runs), so `shutil.rmtree` is the same card from either tool.
_PY_NAMES = re.compile(r"(?:python|pypy)(?:\d+(?:\.\d+)?)?|py")
_LANGS = {"node": "js", "nodejs": "js", "bun": "js", "deno": "js", "perl": "perl", "ruby": "ruby", "osascript": "applescript"}
_SCRIPT_FLAGS = {
    "py": re.compile(r"-[A-Za-z]*c"),
    "js": re.compile(r"-e|--eval|-p|--print"),
    "perl": re.compile(r"-[A-Za-z]*[eE]"),
    "ruby": re.compile(r"-[A-Za-z]*e"),
    "applescript": re.compile(r"-e"),
}
_PY_VALUE_FLAGS = {"-W", "-X", "--check-hash-based-pycs"}


def _inline_scripts(seg: _Seg) -> tuple[str, list[str]]:
    """(language, the inline scripts a command runs) for an interpreter given its program on the command line."""
    if not seg.argv:
        return "", []
    name = os.path.basename(seg.argv[0]).lower()
    lang = "py" if _PY_NAMES.fullmatch(name) else _LANGS.get(name, "")
    if not lang:
        return "", []
    flag, args, out = _SCRIPT_FLAGS[lang], seg.argv[1:], []
    if lang == "js" and args[:1] == ["eval"] and len(args) > 1:  # deno eval '…'
        return lang, [args[1]]
    i = 0
    while i < len(args):
        a = args[i]
        if flag.fullmatch(a) and i + 1 < len(args):
            out.append(args[i + 1])
            if lang == "py":
                break  # python: everything after -c is the script's own argv
            i += 2
            continue
        if lang == "py" and a == "-m":
            break  # python -m module: not inline (python -m pip install is judged as an install)
        if a == "-" or (a.startswith("-") and len(a) > 1):
            i += 2 if lang == "py" and a in _PY_VALUE_FLAGS else 1
            continue
        break  # a script file: its contents are unknown here
    return lang, out


_DELETE_APIS = {
    "py": re.compile(r"\b(?:shutil\.rmtree|os\.(?:remove|unlink|rmdir|removedirs)|send2trash(?:\.send2trash)?)\s*\(|"
                     r"\.(?:unlink|rmdir|rmtree)\("),
    "js": re.compile(r"\b(?:rmSync|rmdirSync|unlinkSync|removeSync|emptyDirSync|rimrafSync|rimraf)\s*\(|"
                     r"\.(?:rm|rmdir|unlink)\s*\(|\b(?:fs|fse|fsp|fs\.promises|Deno)\.(?:remove|emptyDir)\s*\("),
    "perl": re.compile(r"\b(?:unlink|rmtree|remove_tree|rmdir)\b\s*\(?"),
    "ruby": re.compile(r"\b(?:FileUtils\.(?:rm_rf|rm_r|rm_f|rm|remove_dir|remove_entry_secure|remove_entry|remove|rmtree|rmdir)|"
                       r"File\.(?:delete|unlink)|Dir\.(?:delete|rmdir|unlink))\b\s*\(?|\.rmtree\b"),
}
_SHELL_CALLS = {
    "py": re.compile(r"\b(?:subprocess\.(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|"
                     r"os\.(?:system|popen|exec[lv]p?e?)|sh\.\w+|pexpect\.spawn)\s*\("),
    "js": re.compile(r"\b(?:execSync|execFileSync|spawnSync|exec|execFile|spawn|Bun\.spawnSync|Bun\.spawn)\s*\("),
    "perl": re.compile(r"\b(?:system|exec|qx)\b\s*"),
    "ruby": re.compile(r"\b(?:system|exec|spawn|Open3\.\w+|IO\.popen|%x)\b\s*"),
    "applescript": re.compile(r"\bdo shell script\b\s*", re.I),
}
_STR = re.compile(r"(?:[rRbBuUfF]{0,2})(\"\"\"|'''|\"|'|`)((?:\\.|(?!\1).)*)\1", re.S)
_LEAD_STR = re.compile(r"\s*(?:[rRbBuUfF]{0,2})(\"|'|`)((?:\\.|(?!\1).)*)\1", re.S)
_PATH_CTOR = re.compile(r"\b(?:Path|PosixPath|pathlib\.Path|Pathname(?:\.new)?)\(\s*(?:[rRbBuUfF]{0,2})(\"|')((?:\\.|(?!\1).)*)\1\s*\)$")
# Dynamic import / native FFI / dynamic eval/exec evasion inside inline scripts (python -c, node -e, perl -e, ruby -e).
_SCRIPT_EVASION = {
    "py": re.compile(
        r"\b__import__\s*\(|"
        r"\bimportlib(?:\.import_module|\.[A-Za-z_]*loader)\b|"
        r"\b(?:import|from)\s+importlib\b|"
        r"\b(?:import|from)\s+ctypes\b|\bctypes\.[A-Za-z_]+|"
        r"\b(?:eval|exec|compile)\s*\("
    ),
    "js": re.compile(
        r"\b(?:eval|Function)\s*\(|"
        r"\bchild_process\b.*(?:Buffer\.from|atob)|"
        r"\b(?:Buffer\.from|atob)\b.*\b(?:eval|Function|execSync|exec|spawnSync|spawn)\b"
    ),
    "perl": re.compile(r"""\beval\s*[("'`{]|\bMIME::Base64\b.*\b(?:system|exec|eval)\b"""),
    "ruby": re.compile(r"""\b(?:eval|instance_eval|class_eval|module_eval)\s*[("'`]"""),
}


def _call_body(code: str, start: int) -> str:
    """The argument text of a call whose ``(`` ends at ``start``; for paren-less calls (Perl/Ruby ``system "…"``,
    AppleScript ``do shell script "…"``) the rest of the statement."""
    if start == 0 or code[start - 1] != "(":
        m = re.match(r"[^;\n]*", code[start:])
        return m.group(0) if m else ""
    depth, i = 1, start
    while i < len(code) and depth:
        c = code[i]
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        i += 1
    return code[start:i - 1]


def _delete_target(code: str, m: re.Match[str]) -> str | None:
    """The literal path a delete call removes, when the code says it (``os.remove("/tmp/x.png")``,
    ``Path("/tmp/x").unlink()``, ``fs.rmSync('/tmp/x')``); None when it is a variable or an expression."""
    if m.group(0).startswith("."):
        ctor = _PATH_CTOR.search(code[:m.start()])
        return ctor.group(2) if ctor else None
    lead = _LEAD_STR.match(_call_body(code, m.end()))
    return lead.group(2) if lead else None


def _script(code: str, lang: str = "py", depth: int = 0) -> tuple[dict[str, str], str | None]:
    """(``{auto_key: reason}``, irreversible-delete reason or None) for a script: its delete APIs (a literal target in a
    scratch location never counts, like ``rm /tmp/x``), plus the shell commands it runs."""
    need: dict[str, str] = {}
    floor: str | None = None
    if not isinstance(code, str) or not code.strip() or depth > 2:
        return need, None
    deletes = _DELETE_APIS.get(lang)
    for m in deletes.finditer(code) if deletes else ():
        target = _delete_target(code, m)
        if target is not None and _is_scratch(target):
            continue
        api = re.sub(r"[\s(]+$", "", m.group(0)).lstrip(".")
        what = f"Delete {_short(_home_short(target), 60)}" if target else "Delete files"
        floor = need["destructive"] = f"{what} from code ({api})"
        break
    cmds: list[str] = []
    for call in _SHELL_CALLS[lang].finditer(code):
        body = _call_body(code, call.end())
        strs = [s.group(2) for s in _STR.finditer(body)]
        if strs:
            cmds += [" ".join(strs)] if body.lstrip().startswith(("[", "(")) else strs[:1]
    if lang in ("perl", "ruby"):  # `cmd` runs cmd
        cmds += [m.group(1) for m in re.finditer(r"`([^`]*)`", code)]
    for c in cmds:
        got, f = _shell(c, depth + 1)
        floor = floor or f
        for k, v in got.items():
            need.setdefault(k, v)
    ev_rx = _SCRIPT_EVASION.get(lang)
    if ev_rx and "destructive" not in need and ev_rx.search(code):
        need["destructive"] = "Run obfuscated or dynamic code"
    return {k: need[k] for k in AUTO_ORDER if k in need}, floor


# ------------------------------------------------------------------------------------------------ public API
def _judges_delete(seg: _Seg) -> bool:
    """Vixi's own delete analysis covers this simple command (it decided: a reason, or scratch only)."""
    return bool(seg.argv and os.path.basename(seg.argv[0]).lower() in _RM_NAMES | _PS_DELETE | {"find"})


def _seg_text(seg: _Seg) -> str:
    """One simple command back as shell text for upstream's detection; words that run something (``$(…)``, backticks)
    stay in double quotes so :func:`mask_prose` keeps them."""
    return " ".join('"' + w.replace('"', '\\"') + '"' if re.search(r"`|\$\(", w) else shlex.quote(w) for w in seg.argv)


def _unjudged_delete(segs: list[_Seg]) -> str | None:
    """Upstream's delete description for a simple command Vixi's delete analysis did not judge (a delete Vixi could not
    parse), or None."""
    for seg in segs:
        if seg.has_inner or _judges_delete(seg) or not seg.argv:
            continue
        flagged, desc = upstream_flags(mask_prose(_seg_text(seg)))
        if flagged and desc.lower().startswith(_DELETE_DESCRIPTIONS):
            return desc
    return None


def _shell(command: str, depth: int = 0) -> tuple[dict[str, str], str | None]:
    """(``{auto_key: reason}``, the irreversible-delete reason or None) for one shell command line. The second value
    (Smart's floor) comes from Vixi's own quote-aware rules, plus an upstream-flagged delete Vixi's parsing did not judge."""
    need: dict[str, str] = {}
    floor: str | None = None
    if not isinstance(command, str) or not command.strip() or depth > 3:
        return need, None
    command = strip_comments(command)  # comments are never run: they feed neither Vixi's parsing nor upstream's detection
    try:
        segs = _segments(command)
    except Exception:  # noqa: BLE001
        segs = []
    for seg in segs:
        r = _delete_reason(seg) or _other_destructive(seg)
        if r:
            need.setdefault("destructive", r)
            floor = floor or r
        r = _permission_reason(seg) or _evasion_reason(seg)
        if r:
            need.setdefault("destructive", r)
        r = _install_reason(seg)
        if r:
            need.setdefault("install", r)
        lang, scripts = _inline_scripts(seg)
        seg.has_inner = seg.has_inner or bool(scripts)  # judged as a script, like execute_code
        for src in scripts:
            got, f = _script(src, lang, depth)
            floor = floor or f
            for k, v in got.items():
                need.setdefault(k, v)
    if "install" not in need and any(rx.search(command) for rx in _REMOTE_RES):
        need["install"] = "Run a script from the internet"
    masked = mask_prose(command)
    if "destructive" not in need and any(rx.search(masked) for rx in _ENCODED_SHELL_RES):
        need["destructive"] = "Run a hidden (encoded) command"
    if is_upload(command):
        need.setdefault("uploads", _upload_reason(command))
    flagged, desc = upstream_flags(mask_prose(command))
    if flagged and desc:
        key = _map_upstream(desc)
        if key == "destructive" and desc.lower().startswith(_DELETE_DESCRIPTIONS):
            # Vixi's delete analysis decides (scratch locations never count), but only for deletes it judged: a delete in a
            # simple command Vixi did not judge still counts (and is Smart's floor too).
            hidden = _unjudged_delete(segs)
            if hidden:
                floor = floor or _plain(hidden)
            elif _verification_cleanup(command) or any(_judges_delete(s) or s.has_inner for s in segs):
                key = None
            else:
                floor = floor or _plain(desc)
        if key and key not in need:
            need[key] = _plain(desc)
    return {k: need[k] for k in AUTO_ORDER if k in need}, floor


def shell_keys(command: str) -> dict[str, str]:
    """``{auto_key: reason}`` for one shell command line."""
    return _shell(command)[0]


def _code(code: str) -> tuple[dict[str, str], str | None]:
    """(``{auto_key: reason}``, irreversible-delete reason or None) for a Python script (execute_code)."""
    return _script(code, "py")


def code_keys(code: str) -> dict[str, str]:
    """``{auto_key: reason}`` for a Python script (execute_code)."""
    return _code(code)[0]


_SYSTEM_WRITE = re.compile(
    r"(?:^|/)\.ssh/|(?:^|/)\.(?:zshrc|bashrc|profile|bash_profile|zprofile|zshenv|bash_login|bash_logout)$|"
    r"/library/launch(?:agents|daemons)/|^/library/|^/etc/|^/private/etc/|^/system/|^/usr/(?!local/)|^/boot/|"
    r"^[a-z]:/windows/|start menu/programs/startup/|^[a-z]:/program files", re.I)


def path_keys(path: str) -> dict[str, str]:
    """``{auto_key: reason}`` for writing a file on the user's computer (node_write_file)."""
    if not isinstance(path, str) or not path.strip():
        return {}
    p = path.strip().replace("\\", "/")
    p = re.sub(r"^(?:\$home|\$\{home\}|%userprofile%)", "~", p, flags=re.I)
    if _SYSTEM_WRITE.search(p):
        return {"destructive": "Change a system or sign-in file"}
    return {}


def _classify(tool_name: str, args: Any) -> tuple[dict[str, str], str | None]:
    try:
        a = args if isinstance(args, dict) else {}
        if tool_name in ("terminal", "node_run"):
            return _shell(str(a.get("command") or ""))
        if tool_name == "execute_code":
            return _code(str(a.get("code") or ""))
        if tool_name == "node_write_file":
            return path_keys(str(a.get("path") or "")), None
    except Exception:  # noqa: BLE001 - never break a tool call over the classifier
        pass
    return {}, None


def auto_keys(tool_name: str, args: Any) -> dict[str, str]:
    """{auto_key: plain reason} the call needs in an Auto chat; {} = nothing risky. Keys ⊂ permissions.AUTO_ACTIONS."""
    return _classify(tool_name, args)[0]


def destructive_reason(tool_name: str, args: Any) -> str | None:
    """Smart's floor: the plain reason when the call irreversibly deletes or destroys something outside scratch locations
    (rm/find/Remove-Item deletes, git history and uncommitted work, SQL DROP/TRUNCATE/DELETE, disk erase), from Vixi's own
    quote-aware rules only. Other destructive flags (services, permissions, upstream-mapped descriptions) give None, so the
    Smart guardian keeps deciding those."""
    return _classify(tool_name, args)[1]
