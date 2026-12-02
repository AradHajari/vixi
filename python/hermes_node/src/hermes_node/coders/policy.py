"""Local approval policy for coding-agent runs: most permission prompts are answered on this computer, in microseconds,
instead of a round trip to the cloud and the root chat's approval queue (seconds per tool call).

`decide()` returns ("allow", rule) or ("ask", rule). "ask" means: send an `approval.request` to the parent as before.
The danger list always asks, in every mode, `auto` and `policy.auto` included: auto is never "allow anything blindly".

    tool kind                     ask      plan     accept_edits   auto / policy.auto
    read-only tools, mcp__vixi__  allow    allow    allow          allow
    edit inside cwd               ask      ask      allow          allow
    edit outside cwd              ask      ask      ask            ask
    read-only shell               ask      allow    allow          allow
    other shell                   ask      ask      ask            allow (unless DANGER)
    DANGER shell / dotfile write  ask      ask      ask            ask
    other tools                   ask      ask      ask            allow (unless it pays or buys)
"""

from __future__ import annotations

import fnmatch
import os
import re
import shlex
from typing import Any

READ_TOOLS = {"read", "grep", "glob", "ls", "notebookread", "todowrite", "todoread", "websearch", "webfetch", "task", "agent",
              "exitplanmode", "listmcpresourcestool", "readmcpresourcetool", "bashoutput", "killshell", "skill",
              # codex / ACP / gemini names for the same read-only actions
              "read_file", "read_many_files", "list_directory", "glob_search", "search_file_content", "google_web_search",
              "web_fetch", "web_search", "view", "find", "search", "fetch", "think", "read", "write_todos", "save_memory"}
EDIT_TOOLS = {"edit", "write", "multiedit", "notebookedit", "apply_patch", "patch", "write_file", "replace", "file_change",
              "edit_file", "create_file", "delete", "move"}
SHELL_TOOLS = {"bash", "shell", "run_shell_command", "execute", "command", "terminal", "exec"}

# A segment whose first word is one of these (and that writes nowhere) reads only.
READ_CMDS = {"ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "ag", "find", "fd", "pwd", "echo", "printf", "which",
             "whereis", "type", "file", "stat", "tree", "du", "df", "less", "more", "sort", "uniq", "cut", "tr", "diff", "cmp", "basename",
             "dirname", "realpath", "readlink", "date", "whoami", "id", "uname", "hostname", "printenv", "true", "false", "test",
             "[", "jq", "nl", "od", "xxd", "hexdump", "md5", "md5sum", "shasum", "sha256sum", "column", "awk", "seq", "sleep", "cd",
             "node", "python", "python3"}       # interpreters only with --version (checked below)
GIT_READ = {"status", "diff", "log", "show", "branch", "rev-parse", "remote", "describe", "blame", "ls-files", "shortlog", "tag",
            "config", "grep", "reflog", "ls-tree", "cat-file", "merge-base", "whatchanged", "stash"}
VERSION_ONLY = {"node", "python", "python3"}
# Flags that make a "reader" write a file or run another program (prefix match: `--output=x`, `-ofile`).
WRITE_FLAGS = {"sort": ("-o", "--output"), "tree": ("-o",), "rg": ("--pre",), "fd": ("-x", "-X", "--exec"), "ag": ("--pager",),
               "xxd": ("-r",), "file": ("-C",), "git": ("--output", "-O", "--open-files-in-pager", "--ext-diff", "--textconv")}

# Always ask (rule name, regex over the whole command). Order matters only for the rule name reported.
DANGER: list[tuple[str, re.Pattern[str]]] = [(n, re.compile(p)) for n, p in [
    ("sudo", r"(^|[\s;&|(])sudo\b"),
    ("git push", r"\bgit\b(\s+-\S+(\s+\S+)?)*\s+push\b"),
    ("pipe to shell", r"\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b|(ba|z)?sh\s+(-c\s+)?[\"']?\$\(\s*(curl|wget)\b|(ba|z)?sh\s+<\(\s*(curl|wget)\b"),
    ("mkfs", r"(^|[\s;&|])mkfs(\.\w+)?\b"),
    ("dd", r"(^|[\s;&|])dd\s+\S*(if|of)="),
    ("shutdown", r"(^|[\s;&|])(shutdown|reboot|halt|poweroff)\b"),
    ("kill all", r"\bkill\s+-(9|KILL|s\s+KILL)\s+-1\b"),
    ("launchctl", r"(^|[\s;&|])launchctl\b"),
    ("defaults write", r"\bdefaults\s+(-\S+\s+)*(write|delete)\b"),
    ("osascript", r"(^|[\s;&|])osascript\b"),
    ("security", r"(^|[\s;&|])security\s+\S"),
    ("ssh", r"(^|[\s;&|])(ssh|scp|sftp)\b"),
    ("docker prune", r"\bdocker\s+(system\s+prune|volume\s+(rm|prune))\b"),
    ("publish", r"\b(npm|pnpm|yarn)\s+publish\b"),
    ("pip --user", r"\bpip3?\s+install\b.*\s--user\b"),
    ("brew uninstall", r"\bbrew\s+(uninstall|remove|rm)\b"),
    ("payment", r"(purchase|checkout|\bbuy\b|\bpay\b|payment|subscribe|charges?\s+create)(?!-?tests?\b)"),
]]
PAY_TOOL = re.compile(r"(purchase|checkout|buy|pay(ment)?|order|subscribe)", re.I)
SPLIT = re.compile(r"\|\||&&|;|\||\n")


def _norm(name: str) -> str:
    return (name or "").strip().lower()


def _home() -> str:
    return os.path.realpath(os.path.expanduser("~"))


def _abs(path: str, cwd: str) -> str:
    p = os.path.expanduser(path.replace("$HOME", "~").replace("${HOME}", "~"))
    return os.path.realpath(p if os.path.isabs(p) else os.path.join(cwd, p))


def inside(path: str, cwd: str) -> bool:
    if not path:
        return False
    a, root = _abs(path, cwd), os.path.realpath(cwd)
    return a == root or a.startswith(root + os.sep)


def home_dotfile(path: str, cwd: str) -> bool:
    """~/.zshrc, ~/.ssh/..., ~/.config/...: a write there changes the person's whole computer, not this project."""
    a, h = _abs(path, cwd), _home()
    if not a.startswith(h + os.sep):
        return False
    first = a[len(h) + 1:].split(os.sep, 1)[0]
    return first.startswith(".") and not inside(a, cwd)


def _words(seg: str) -> list[str]:
    try:
        w = shlex.split(seg, comments=False)
    except ValueError:
        w = seg.split()
    while w and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", w[0]):   # FOO=1 cmd
        w = w[1:]
    return w


def _redirect_targets(seg: str) -> list[str]:
    return [m.group(2) for m in re.finditer(r"(\d?>>?|&>)\s*([^\s;&|]+)", seg) if m.group(2) not in ("/dev/null", "&1", "&2")
            and not m.group(2).startswith("&")]


def _read_only_segment(seg: str) -> bool:
    w = _words(seg)
    if not w:
        return True
    if _redirect_targets(seg) or "$(" in seg or "`" in seg or "<(" in seg:
        return False
    c = os.path.basename(w[0])
    if any(x.startswith(f) for f in WRITE_FLAGS.get(c, ()) for x in w[1:]):
        return False
    if c in ("uniq", "xxd") and len([x for x in w[1:] if not x.startswith("-")]) > 1:    # `uniq in out` writes out
        return False
    if c == "git":
        rest = [x for x in w[1:] if not x.startswith("-")]
        sub = rest[0] if rest else ""
        if sub not in GIT_READ:
            return False
        if sub in ("branch", "tag", "remote", "config", "stash") and any(x in w for x in ("-d", "-D", "-m", "-M", "--delete", "add", "rm",
                                                                                         "set-url", "rename", "--unset", "drop", "pop", "push",
                                                                                         "clear", "apply", "--global")):
            return False
        if sub == "config" and len(rest) > 2:        # `git config key value` writes
            return False
        return sub != "stash" or rest[1:2] in ([], ["list"], ["show"])
    if c in VERSION_ONLY:
        return w[1:] in (["--version"], ["-V"], ["-v"])
    if c == "find":
        return not any(x in w for x in ("-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"))
    if c in ("sed",):
        return "-i" not in w and not any(x.startswith("-i") for x in w[1:])
    if c == "awk":
        return "system(" not in seg and ">" not in seg.split("awk", 1)[1]
    return c in READ_CMDS


def read_only_command(cmd: str) -> bool:
    segs = [s.strip() for s in SPLIT.split(cmd or "") if s.strip()]
    return bool(segs) and all(_read_only_segment(s) for s in segs)


def danger(cmd: str, cwd: str) -> str | None:
    """The danger-list rule a shell command hits, or None."""
    c = cmd or ""
    for name, rx in DANGER:
        if rx.search(c) and not (name == "payment" and read_only_command(c)):     # `grep payment src` only reads
            return name
    here = cwd
    for seg in (s.strip() for s in SPLIT.split(c) if s.strip()):
        w = _words(seg)
        if not w:
            continue
        cmd0 = os.path.basename(w[0])
        if cmd0 == "cd" and len(w) > 1:
            here = _abs(w[1], here)
            continue
        rm = next((i for i, x in enumerate(w) if os.path.basename(x) == "rm"), None)    # also `env rm`, `xargs rm`, `timeout 5 rm`
        if rm is not None and any(re.fullmatch(r"-[a-zA-Z]*[rR][a-zA-Z]*|--recursive", x) for x in w[rm + 1:]):
            for t in (x for x in w[rm + 1:] if not x.startswith("-")):
                raw = t.rstrip("/") or "/"
                if raw in ("/", "~", "$HOME", "${HOME}", "..", "*", "/*", "~/*") or raw.startswith("../") or \
                        ((os.path.isabs(raw) or raw.startswith(("~", "$HOME"))) and not inside(raw, cwd)):
                    return "rm -rf outside the project"
        if cmd0 == "git":
            target = here
            if "-C" in w and w.index("-C") + 1 < len(w):
                target = _abs(w[w.index("-C") + 1], here)
            rest = [x for x in w[1:] if not x.startswith("-")]
            if "reset" in rest and "--hard" in w and not inside(target, cwd):
                return "git reset --hard outside the project"
            if "clean" in rest:
                flags = "".join(x.lstrip("-") for x in w if x.startswith("-") and not x.startswith("--"))
                if "f" in flags and "d" in flags and "x" in flags.lower() and os.path.isdir(os.path.join(target, ".git")):
                    return "git clean -fdx at the repo root"
        for t in _redirect_targets(seg) + ([w[-1]] if cmd0 in ("cp", "mv", "ln", "tee", "install", "rsync") and len(w) > 2 else []) + \
                ([x for x in w[1:] if not x.startswith("-")] if cmd0 in ("tee", "chmod", "chown", "touch", "rm", "truncate") else []):
            if home_dotfile(t, here):
                return "write to a dotfile in your home folder"
    return None


def _allowed_by(policy: dict[str, Any] | None, tool: str, command: str) -> str | None:
    for pat in (policy or {}).get("allow") or []:
        if not isinstance(pat, str) or not pat.strip():
            continue
        p = pat.strip()
        m = re.fullmatch(r"(\w+)\((.*)\)", p)             # Claude-style "Bash(npm test*)"
        if m and command and _norm(m.group(1)) in SHELL_TOOLS and fnmatch.fnmatchcase(command, m.group(2).replace(":*", "*")):
            return p
        if fnmatch.fnmatchcase(_norm(tool), _norm(p)) or (command and fnmatch.fnmatchcase(command, p)):
            return p
    return None


def classify(tool: str, kind: str = "") -> str:
    """read | edit | shell | vixi | other, from the tool's name (and the driver's kind hint when the name is unknown)."""
    n = _norm(tool)
    if n.startswith("mcp__vixi__") or n.startswith("vixi__") or n in ("ask_parent", "tell_parent", "vixi_browser", "vixi_computer"):
        return "vixi"
    if n in READ_TOOLS:
        return "read"
    if n in EDIT_TOOLS:
        return "edit"
    if n in SHELL_TOOLS:
        return "shell"
    return {"read": "read", "search": "read", "edit": "edit", "file_change": "edit", "command": "shell", "think": "read",
            "fetch": "read", "web": "read"}.get(kind, "other")


def decide(tool: str, *, kind: str = "", command: str | None = None, paths: list[str] | None = None, cwd: str = ".",
           mode: str = "accept_edits", policy: dict[str, Any] | None = None) -> tuple[str, str]:
    """("allow" | "ask", rule). `command` for shell tools, `paths` for edits (unknown paths: ask)."""
    auto = mode == "auto" or bool((policy or {}).get("auto"))
    k = classify(tool, kind)
    cmd = (command or "").strip()
    if k == "vixi":
        return "allow", "vixi tool"
    if k == "read":
        return "allow", "read-only tool"
    if k == "edit":
        ps = [p for p in (paths or []) if p]
        if not ps:
            return "ask", "edit with unknown path"
        if any(home_dotfile(p, cwd) for p in ps):
            return "ask", "write to a dotfile in your home folder"
        if not all(inside(p, cwd) for p in ps):
            return "ask", "edit outside the project"
        if mode in ("accept_edits", "auto") or auto and mode != "plan":
            return "allow", "edit inside the project"
        return "ask", f"edit in {mode} mode"
    if k == "shell":
        if not cmd:
            return "ask", "empty command"
        if (d := danger(cmd, cwd)):
            return "ask", f"danger: {d}"
        if mode == "ask":
            return "ask", "ask mode"
        if read_only_command(cmd):
            return "allow", "read-only command"
        if (a := _allowed_by(policy, tool, cmd)):
            return "allow", f"allowed: {a}"
        if auto:
            return "allow", "auto mode"
        return "ask", "command"
    if PAY_TOOL.search(tool or ""):
        return "ask", "danger: payment"
    if (a := _allowed_by(policy, tool, cmd)):
        return "allow", f"allowed: {a}"
    if auto and mode != "ask":
        return "allow", "auto mode"
    return "ask", "tool"
