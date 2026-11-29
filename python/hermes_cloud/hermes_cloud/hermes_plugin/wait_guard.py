"""A helper never waits with a sleep or polling loop (docs/SWARM.md §4 "Coordination", §11).

The coordination text every helper gets already says "never terminal sleep or polling loops", and still a test-writing
helper waiting for its teammate's duration.py ran ``for i in $(seq 1 20); do test -f duration.py && break; sleep 5;
done`` (realmodel_local pair, 2 of 15 Haiku runs). Replaying that step 20 times gave the same loop 20 times, with or
without a sharper sentence in the coordination text: by then the helper has decided. Refusing the call works: with this
refusal as the tool result, 20 of 20 replays called ``wait_for_message(until={member_done: [<teammate>]})`` next.

Called from ``delegation_ext.pre_tool_call`` for helpers only (no hook of its own: every pre_tool_call hook costs a
thread per tool call). Only a shell loop (for/while/until ... do) that sleeps 2 s or more: a person's own
``sleep 100 && echo done``, a short retry and the main chat are left alone. Stdlib only.
"""
from __future__ import annotations

import re
from typing import Any

LOOP_RE = re.compile(r"(?<![\w-])(?:for|while|until)(?![\w-])[\s\S]*?(?<![\w-])do(?![\w-])")
SLEEP_RE = re.compile(r"(?<![\w.-])sleep\s+(\d+(?:\.\d+)?)")
MIN_SLEEP_S = 2.0
MESSAGE = ("Not run: this loop sleeps until something appears, and a helper never waits with sleep or polling loops. "
           "Waiting for a teammate's file or result: wait_for_message(from=\"<its id>\") for its message, or "
           "wait_for_message(until={\"member_done\": [\"<its id>\"]}) for it to finish, then run the command once. "
           "Your own slow command: run it in the foreground with a long enough timeout, or "
           "process_manage(action=\"wait\").")


def polling_loop(command: str) -> bool:
    """A shell loop that sleeps ``MIN_SLEEP_S`` or more per round."""
    if not LOOP_RE.search(command):
        return False
    return any(float(n) >= MIN_SLEEP_S for n in SLEEP_RE.findall(command))


def check(args: Any) -> dict[str, Any] | None:
    """The block directive for a helper's terminal call that is a polling loop, else None."""
    cmd = args.get("command") if isinstance(args, dict) else None
    if isinstance(cmd, str) and polling_loop(cmd):
        return {"action": "block", "message": MESSAGE}
    return None
