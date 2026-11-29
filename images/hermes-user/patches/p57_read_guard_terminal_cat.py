"""write_file's stale-write guard counts a full terminal ``cat <path>`` as a read, and its refusal names read_file.

Upstream only records a full-content baseline for read_file (or the task's own write), so the common inspection
``cat solution.py`` followed by write_file was refused ("exists but this task has not seen its full current content")
and the model needed a recovery read_file and a second write_file (benchmarks/coding round 2-3: 5 model calls instead of
3 on HumanEval/151, about 10 s). ``tools/vixi_cat_read.py`` records the same baseline read_file would, only when the
model-facing output equals the whole file (see its docstring); the hook sits in ``finalize_foreground_result`` after
truncation, ANSI strip and redaction, so it compares exactly what the model saw. The refusal text now says to call
read_file (it said "Read the file", which models answered with another terminal cat).
"""
from pathlib import Path

from install import edit, must_contain

RESULT = "tools/terminal_tool_result.py"
HOOK_OLD = '    result_dict = {"output": output, "exit_code": returncode, "error": None}\n'
HOOK_NEW = ('    if returncode == 0 and not result.get("full_output_path"):  # Vixi p57: a full `cat <path>` is a read\n'
            '        with _quiet("vixi cat read"):\n'
            '            from tools.vixi_cat_read import note_full_cat\n'
            '            note_full_cat(command, returncode, output, task_id, workdir or command_cwd)\n'
            + HOOK_OLD)

GUARDS = "tools/file_tools_write_guards.py"
MSG_OLD = ('        "(never read, patched without a prior full read, or only a redacted/partial view). Read the "\n'
           '        "file — every page of it, if it needs offset/limit — or use patch for a "\n')
MSG_NEW = ('        "(never read, patched without a prior full read, or only a redacted/partial view). Call "\n'
           '        "read_file on it first — every page, if it needs offset/limit — or use patch for a "\n')


def apply(root: Path) -> list[Path]:
    return [edit(root / RESULT, (HOOK_OLD, HOOK_NEW)), edit(root / GUARDS, (MSG_OLD, MSG_NEW))]


def verify(root: Path) -> None:
    must_contain(root / RESULT, "# Vixi p57: a full `cat <path>` is a read", "from tools.vixi_cat_read import note_full_cat")
    must_contain(root / GUARDS, '"read_file on it first — every page')
