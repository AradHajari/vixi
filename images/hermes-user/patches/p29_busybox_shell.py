"""The agent's file + terminal tools work with busybox-w32 as the shell (the desktop runner's Windows AppContainer).

Git Bash (msys) cannot start inside an AppContainer, so the Windows runtime pack ships busybox-w32 as ``bash.exe`` and
the node sets ``HERMES_SHELL_FLAVOR=busybox``. Upstream assumptions that break with it:

* the per-command wrapper changes directory with ``builtin cd``; busybox ash has no ``builtin``. ``command cd`` is
  the POSIX spelling with the same effect (skips a user-defined ``cd`` function) in bash too, so it is unconditional.
* Windows paths are rewritten to Git Bash's ``/c/Users/x``; busybox-w32 reads that as ``C:\\c\\Users\\x``. With the
  flavor set they become ``C:/Users/x``, which busybox-w32 (and Python) understand.
* the last pipeline's exit codes are captured into a bash array (``PIPESTATUS``): a syntax error in ash, so the
  capture is skipped under the flavor (the command's own exit code is unaffected).
* the atomic write runs ``mkdir -p "$d"`` even when the folder exists; busybox walks up from ``C:/``, which a box
  may not stat, and fails. ``[ -d "$d" ] ||`` first (same result in bash).

Without the flavor (the Linux image, upstream's own Windows install) behaviour is unchanged.
"""
from pathlib import Path

from install import edit, must_contain

WRAP_FILE = "terminal_backends/environment_session_env.py"  # was tools/environments/base_session_env.py
WRAP_EDITS = (
    ("""        f"builtin cd -- {quoted_cwd} 2>/dev/null || true\\n\"""",
     """        f"command cd -- {quoted_cwd} 2>/dev/null || true\\n"  # Vixi p29: POSIX (busybox has no builtin)"""),
    ("""        return f"builtin cd -- {quoted_cwd} || exit 126\"""",
     """        return f"command cd -- {quoted_cwd} || exit 126"  # Vixi p29: POSIX (busybox has no builtin)"""),
    # the cwd walk-up fallback (#62169): every cd in it, same reason
    ("""        f"builtin cd -- {quoted_cwd} 2>/dev/null || {{ __hermes_d={quoted_cwd}\\n"
        'while [ -n "$__hermes_d" ] && ! builtin cd -- "$__hermes_d" 2>/dev/null; do\\n'""",
     """        f"command cd -- {quoted_cwd} 2>/dev/null || {{ __hermes_d={quoted_cwd}\\n"  # Vixi p29
        'while [ -n "$__hermes_d" ] && ! command cd -- "$__hermes_d" 2>/dev/null; do\\n'"""),
    ("""        '[ -n "$__hermes_d" ] || builtin cd -- "$HOME" 2>/dev/null || builtin cd / || exit 126\\n'""",
     """        '[ -n "$__hermes_d" ] || command cd -- "$HOME" 2>/dev/null || command cd / || exit 126\\n'"""),
    ('''    return "<<" not in command and not command.endswith("\\\\")''',
     '''    if os.environ.get("HERMES_SHELL_FLAVOR") == "busybox":  # Vixi p29: no bash arrays in ash
        return False
    return "<<" not in command and not command.endswith("\\\\")'''),
    ("import re\nimport shlex\n", "import os  # Vixi p29\nimport re\nimport shlex\n"),
)

PATH_FILE = "terminal_backends/local.py"  # was tools/environments/local.py
PATH_OLD = '''    tail = (m.group(2) or "").replace('\\\\', '/').lstrip('/')
    return f"/{m.group(1).lower()}/{tail}"'''
PATH_NEW = '''    tail = (m.group(2) or "").replace('\\\\', '/').lstrip('/')
    if os.environ.get("HERMES_SHELL_FLAVOR") == "busybox":  # Vixi p29: busybox-w32 reads C:/x, not /c/x
        return f"{m.group(1).upper()}:/{tail}"
    return f"/{m.group(1).lower()}/{tail}"'''

WRITE_FILE = "tools/file_operations.py"
WRITE_OLD = """            'mkdir -p "$d"; '"""
WRITE_NEW = """            '[ -d "$d" ] || mkdir -p "$d"; '  # Vixi p29: busybox-w32 in a box cannot walk up to C:/"""


def apply(root: Path) -> list[Path]:
    return [edit(root / WRAP_FILE, *WRAP_EDITS), edit(root / PATH_FILE, (PATH_OLD, PATH_NEW)),
            edit(root / WRITE_FILE, (WRITE_OLD, WRITE_NEW))]


def verify(root: Path) -> None:
    must_contain(root / WRAP_FILE, "Vixi p29", "command cd -- {quoted_cwd} || exit 126", "no bash arrays in ash",
                 "import os  # Vixi p29")
    if "builtin cd" in (root / WRAP_FILE).read_text(encoding="utf-8"):
        from install import Drift
        raise Drift(f"{WRAP_FILE}: a builtin cd is left")
    must_contain(root / PATH_FILE, "Vixi p29", 'HERMES_SHELL_FLAVOR")')
    must_contain(root / WRITE_FILE, '[ -d "$d" ] || mkdir -p "$d"; ')
