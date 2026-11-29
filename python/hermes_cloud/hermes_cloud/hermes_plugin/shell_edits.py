"""Which source files does a terminal command write? (the opt-in "shell edits count as edits" verify nudge, coding.py)

``parse(command, is_code)`` returns the source files the command edits through the shell and whether the same command
runs something after its last edit. Edits through ``write_file`` / ``patch`` are already known to the runtime; an agent that
edits with ``sed -i``, a heredoc, ``tee``, ``perl -pi``, ``git apply`` or an inline ``python`` script is invisible to it.

Counted as edits (only when the target is a source file per ``is_code``, never under /tmp, /var/tmp, /dev, /proc):
  * output redirection ``> f`` / ``>> f`` (``cat > f <<'EOF'``, ``echo x >> f``); ``tee [-a] f``
  * ``sed -i`` / ``--in-place``, ``perl -i`` / ``-pi``, ``ed``-style ``dd of=f``, ``cp`` / ``mv`` / ``install`` onto f
  * ``git apply`` / ``patch`` (files named by the diff when it is in the command; else a sentinel), not ``--check`` / ``--stat`` /
    ``--dry-run`` / ``-R --check`` and friends
  * inline code: ``python -c`` / ``python - <<EOF`` / ``node -e`` that writes (``open(f, 'w')``, ``Path(f).write_text``,
    ``fs.writeFileSync``); with a variable path, the source-file literals in the code
  * ``bash -c`` / ``sh -c`` strings are parsed the same way
Not counted: reads (``cat f > /dev/null``, ``grep``, ``git diff``, ``sed -n``, ``python script.py``), writes to scratch or
log or output files (anything that is not a source file), ``2>&1`` style redirections.
Pure stdlib; never raises (a command it cannot parse counts as no edit).
"""
from __future__ import annotations

import io
import re
import shlex
from typing import Callable, NamedTuple

PATCH_SENTINEL = "(patch).py"   # a patch whose files are not in the command (``git apply fix.diff``): some source file changed
_SCRATCH = ("/tmp/", "/var/tmp/", "/dev/", "/proc/", "/sys/", "/private/tmp/", "/var/folders/")
_SEP = {";", "&&", "||", "|", "&", "|&", "\n", "(", ")", "{", "}"}
_WRAPPERS = {"sudo", "env", "time", "nice", "nohup", "command", "exec", "xargs", "builtin", "stdbuf", "timeout", "uv", "run"}
_SHELLS = {"bash", "sh", "zsh", "dash"}
_PY = re.compile(r"^python[0-9.]*$")
_HEREDOC = re.compile(r"<<-?\s*(?:'([^']+)'|\"([^\"]+)\"|\\?([A-Za-z_][A-Za-z0-9_]*))")
# a segment that runs something: counts as a check when it comes after the last edit in the same command
_RUNNERS = {"pytest", "py.test", "tox", "nox", "make", "cmake", "ninja", "cargo", "go", "npm", "npx", "pnpm", "yarn", "node", "deno",
            "bun", "ruby", "rspec", "rake", "bundle", "mvn", "gradle", "./gradlew", "dotnet", "swift", "tsc", "mypy", "ruff", "flake8",
            "pylint", "eslint", "jest", "vitest", "phpunit", "php", "java", "javac", "gcc", "g++", "cc", "clang", "bash", "sh",
            "python", "python3", "pip", "pip3", "coverage", "django-admin", "manage.py", "sphinx-build", "tail", "head"}
_RUNNERS_ARGLESS = {"tail", "head"}   # not a check on their own; kept out below
_RUNNERS = (_RUNNERS - _RUNNERS_ARGLESS)
_READONLY_GIT_APPLY = {"--check", "--stat", "--numstat", "--summary"}
_READONLY_PATCH = {"--dry-run", "-C", "--check"}


class ShellEdits(NamedTuple):
    paths: list[str]
    ran_after: bool


def _scratch(path: str) -> bool:
    p = path.strip().strip("'\"")
    return not p or p.startswith(_SCRATCH) or p in ("-", "&1", "&2") or p.startswith("&") or "$(" in p


def _lex(text: str) -> list[str]:
    lex = shlex.shlex(io.StringIO(text), posix=True, punctuation_chars=";&|<>(){}\n")
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    lex.commenters = ""
    return list(lex)


def _split_heredocs(cmd: str) -> tuple[str, list[str]]:
    """The command with heredoc bodies cut out (their `<<EOF` operator stays), and the bodies."""
    out, bodies, lines, i = [], [], cmd.split("\n"), 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        i += 1
        for m in _HEREDOC.finditer(line):
            if line[m.start() - 1: m.start()] == "<":   # here-string <<<
                continue
            delim = m.group(1) or m.group(2) or m.group(3)
            body = []
            while i < len(lines) and lines[i].strip() != delim:
                body.append(lines[i])
                i += 1
            i += 1   # the delimiter line
            bodies.append("\n".join(body))
    return "\n".join(out), bodies


def _segments(tokens: list[str]) -> list[list[str]]:
    segs, cur = [], []
    for t in tokens:
        if t in _SEP:
            if cur:
                segs.append(cur)
            cur = []
        else:
            cur.append(t)
    if cur:
        segs.append(cur)
    return segs


def _opts(args: list[str]) -> tuple[list[str], list[str]]:
    flags = [a for a in args if a.startswith("-") and a != "-"]
    return flags, [a for a in args if not (a.startswith("-") and a != "-")]


def _cmdname(seg: list[str]) -> tuple[str, list[str]]:
    i = 0
    while i < len(seg):
        t = seg[i]
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", t) or t in _WRAPPERS:
            i += 1
            continue
        break
    if i >= len(seg):
        return "", []
    return seg[i].rsplit("/", 1)[-1], seg[i + 1:]


# ------------------------------------------------------------------------------------------------- inline code
_PY_OPEN = re.compile(r"""open\(\s*(?P<q>['"])(?P<p>[^'"]+)(?P=q)\s*,\s*(?P<m>['"])(?P<mode>[^'"]*)(?P=m)""")
_PY_PATH_WRITE = re.compile(r"""Path\(\s*(?P<q>['"])(?P<p>[^'"]+)(?P=q)\s*\)\s*\.\s*write_(?:text|bytes)\(""")
_PY_WRITE_OP = re.compile(r"""\.write\(|\.writelines\(|\.write_text\(|\.write_bytes\(|open\([^)]*,\s*['"][^'"]*[wax+]|fileinput\.|shutil\.(?:copy|move)""")
_JS_WRITE = re.compile(r"""(?:writeFileSync|appendFileSync|writeFile|appendFile)\(\s*(?P<q>['"`])(?P<p>[^'"`]+)(?P=q)""")
_LITERAL = re.compile(r"""(?P<q>['"])(?P<p>[^'"\n]+\.[A-Za-z0-9]{1,5})(?P=q)""")


def _python_writes(code: str) -> list[str]:
    paths = [m.group("p") for m in _PY_OPEN.finditer(code) if re.search(r"[wax+]", m.group("mode"))]
    paths += [m.group("p") for m in _PY_PATH_WRITE.finditer(code)]
    if paths:
        return paths
    if _PY_WRITE_OP.search(code):   # a write to a path held in a variable: the file literals are the candidates
        return [m.group("p") for m in _LITERAL.finditer(code)]
    return []


def _js_writes(code: str) -> list[str]:
    return [m.group("p") for m in _JS_WRITE.finditer(code)]


# ------------------------------------------------------------------------------------------------- one segment
def _segment_edits(name: str, args: list[str], bodies: list[str], is_code: Callable[[str], bool]) -> list[str]:
    flags, pos = _opts(args)
    out: list[str] = []
    if name == "sed":
        inplace = any(f == "--in-place" or f.startswith("--in-place=") or (not f.startswith("--") and re.match(r"^-[A-Za-z]*i", f))
                      for f in flags)
        if inplace:
            has_script_flag = any(f in ("-e", "-f", "--expression", "--file") or re.match(r"^-[A-Za-z]*[ef]$", f) for f in flags)
            # with -e/-f the script is an option argument (already positional here), so drop one positional per -e/-f
            n_scripts = sum(1 for f in flags if f in ("-e", "-f") or re.match(r"^-[A-Za-z]*[ef]$", f))
            files = pos[n_scripts:] if has_script_flag else pos[1:]
            out += files
    elif name == "perl":
        if any(re.match(r"^-[A-Za-z0-9]*i", f) for f in flags):
            n_scripts = sum(1 for f in flags if re.match(r"^-[A-Za-z0-9]*e$", f))
            out += pos[n_scripts:] if n_scripts else pos[1:]
    elif name == "tee":
        out += pos
    elif name in ("cp", "mv", "install", "rsync"):
        if len(pos) >= 2:
            out.append(pos[-1])
    elif name == "dd":
        out += [a[3:] for a in args if a.startswith("of=")]
    elif name == "git" and pos and pos[0] in ("apply", "am"):
        if not (set(args) & _READONLY_GIT_APPLY):
            files = [m for b in bodies for m in re.findall(r"^\+\+\+ (?:b/)?(\S+)", b, re.M)]
            out += files or [PATCH_SENTINEL]
    elif name == "patch":
        if not (set(args) & _READONLY_PATCH):
            files = [m for b in bodies for m in re.findall(r"^\+\+\+ (?:b/)?(\S+)", b, re.M)]
            if not files and pos and not pos[0].startswith("<"):
                files = [pos[0]] if is_code(pos[0]) else []
            out += files or [PATCH_SENTINEL]
    elif _PY.match(name) or name in ("node", "nodejs", "deno", "bun"):
        code = ""
        for i, a in enumerate(args):
            if a in ("-c", "-e", "--eval", "-p") and i + 1 < len(args):
                code = args[i + 1]
        code = "\n".join([code, *bodies]) if (bodies and ("-" in args or not code)) else code
        out += _js_writes(code) if name != "python" and not _PY.match(name) else _python_writes(code)
    return out


def _parse(cmd: str, is_code: Callable[[str], bool], depth: int) -> tuple[list[str], bool]:
    stripped, bodies = _split_heredocs(cmd)
    try:
        toks = _lex(stripped)
    except ValueError:
        toks = []
    if not toks:
        return _fallback(cmd, is_code), False
    paths: list[str] = []
    last_edit = -1
    segs = _segments(toks)
    kinds: list[tuple[str, list[str]]] = []
    scratch_cwd = False   # after `cd /tmp/...` a relative path is scratch too
    for si, seg in enumerate(segs):
        found: list[str] = []
        # redirections anywhere in the segment
        for i, t in enumerate(seg[:-1]):
            if t in (">", ">>", ">|") and not (i > 0 and seg[i - 1] in ("<", ">", "&")):
                found.append(seg[i + 1])
        words = [t for i, t in enumerate(seg) if t not in ("<", "<<", "<<<", ">", ">>", ">|", ">&", "<&", "&>")
                 and not (i > 0 and seg[i - 1] in ("<", "<<", "<<<", ">", ">>", ">|", ">&", "<&", "&>"))]
        name, args = _cmdname(words)
        if name in _SHELLS and "-c" in args and args.index("-c") + 1 < len(args) and depth < 3:
            sub, sub_ran = _parse(args[args.index("-c") + 1], is_code, depth + 1)
            found += sub
        elif name:
            found += _segment_edits(name, args, bodies, is_code)
        if name == "cd" and args:
            scratch_cwd = _scratch(args[0] + "/") or (scratch_cwd and not args[0].startswith("/") and not args[0].startswith("~"))
        found = [f for f in found if f == PATCH_SENTINEL or (is_code(f) and not _scratch(f) and
                                                                 not (scratch_cwd and not f.startswith("/")))]
        kinds.append((name, found))
        if found:
            paths += [f for f in found if f not in paths]
            last_edit = si
    ran_after = False
    if last_edit >= 0:
        for name, found in kinds[last_edit + 1:]:
            if not found and name in _RUNNERS:
                ran_after = True
    return paths, ran_after


_FALLBACK = [re.compile(r"\bsed\s+(?:-[A-Za-z]*\s+)*-[A-Za-z]*i\S*\s+(?:-e\s+)?(?:'[^']*'|\"[^\"]*\")\s+(\S+)"),
             re.compile(r"\btee\s+(?:-a\s+)?(\S+)"),
             re.compile(r"(?<![<>&0-9])\d?>>?\s*([^\s&|;<>()]+)")]


def _fallback(cmd: str, is_code: Callable[[str], bool]) -> list[str]:
    """Unbalanced quotes etc.: a coarse scan for the commonest shapes."""
    out: list[str] = []
    for rx in _FALLBACK:
        out += [m.group(1).strip("'\"") for m in rx.finditer(cmd)]
    return [p for p in dict.fromkeys(out) if is_code(p) and not _scratch(p)]


def parse(command: str, is_code: Callable[[str], bool]) -> ShellEdits:
    """Source files the command edits through the shell, and whether it runs something after its last edit."""
    if not isinstance(command, str) or not command.strip():
        return ShellEdits([], False)
    try:
        paths, ran = _parse(command, is_code, 0)
    except Exception:  # noqa: BLE001
        return ShellEdits([], False)
    return ShellEdits(paths, ran)
