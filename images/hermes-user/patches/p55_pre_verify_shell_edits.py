"""p55: the ``pre_verify`` stop gate also runs when the turn edited code only through the shell.

Upstream calls the ``pre_verify`` hook only when ``agent._turn_file_mutation_paths`` is non-empty, and only the
``write_file`` / ``patch`` tools fill it. An agent that edits with ``sed -i``, a heredoc, ``tee`` or an inline
``python`` script (18% of SWE-bench Verified attempts by Vixi's coding agent, bench coding-r5) therefore never reaches
the hook, so Vixi's "you edited code and ran nothing since" nudge (hermes_plugin/coding.py) cannot fire for them.

The gate now calls the hook whenever one is registered; the hook decides from its own record of the turn. With an empty
``changed_paths`` a hook that has nothing to say returns None, which Vixi's does unless the opt-in flag
``hermes_cloud.shell_edit_nudge`` / ``VIXI_SHELL_EDIT_NUDGE`` is on (default ON since M2.6; VIXI_SHELL_EDIT_NUDGE=0 turns it off).
The per-turn nudge cap (``max_verify_nudges``) still applies.
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/turn_stop_gates.py"
OLD = '        if _edited and has_hook("pre_verify") and attempt < max_verify_nudges():'
NEW = ('        # Vixi p55: also with no file-tool edit; the hook sees the shell edits itself (hermes_plugin/coding.py)\n'
       '        if has_hook("pre_verify") and attempt < max_verify_nudges():')


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "Vixi p55", 'if has_hook("pre_verify") and attempt < max_verify_nudges():')
