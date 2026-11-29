"""Vixi's resume turn is not told to skip the work it resumes (context DESIGN, continuity: sleep -> wake -> RESUME).

A turn a restart, sleep or shutdown cut off is marked ``resume_pending``; the next message to that chat is wrapped by
``gateway/run.py``'s ``build_resume_recovery_note``. For a message with text it says "Address the user's NEW message
below FIRST ... Do NOT re-execute old tool calls - skip any unfinished work from the conversation history". When that
message is Vixi's own resume prompt (``hermes_cloud.resume.RESUME_PROMPT``, ``[VIXI RESUME] ... Continue it now from the
first step that has no recorded result``, sent by the sidecar's Resumer or the Continue button), the two contradict
each other and the model may drop the very task it was asked to continue (seen on the local stack: the resumed turn's
model call carried both). For that prompt the note uses upstream's own non-interactive wording instead (continue,
re-run nothing whose result is recorded); a real message of the person keeps upstream's guidance.
"""
from pathlib import Path

from install import edit, must_contain

RUN = "gateway/run.py"
OLD = ('    if message:\n'
       '        resume_guidance = (\n'
       '            "Address the user\'s NEW message below FIRST and focus on what the user is asking now.")\n')
NEW = ('    if message.startswith("[VIXI RESUME]"):  # Vixi p36: the resume prompt below is the task, not a new message\n'
       '        resume_guidance = "CONTINUE the interrupted task as the note below says."\n'
       '        tail_guidance = (\n'
       '            "Do NOT re-run tool calls whose results already "\n'
       '            "appear in the history — resume from the first step that has no recorded result.")\n'
       '    elif message:\n'
       '        resume_guidance = (\n'
       '            "Address the user\'s NEW message below FIRST and focus on what the user is asking now.")\n')


def apply(root: Path) -> list[Path]:
    return [edit(root / RUN, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / RUN, 'if message.startswith("[VIXI RESUME]"):  # Vixi p36')
