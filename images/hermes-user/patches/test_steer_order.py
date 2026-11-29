"""p62: a second steer drained one step after the first is inserted AFTER it (send order), not before."""
import textwrap

import p62_steer_order as p


def _insert(messages, text, tool_idx):
    # the patched statement, run on a copy of the seam's context
    src = textwrap.dedent(p.NEW.replace("steer_user_row(steer_text)", "row")).replace("_si", str(tool_idx))
    ns = {"messages": messages, "row": {"role": "user", "display_kind": "steer", "content": text}}
    exec(src, ns)  # noqa: S102 - test of generated code
    return messages


def test_two_steers_keep_their_order():
    msgs = [{"role": "assistant"}, {"role": "tool"}]
    _insert(msgs, "ONE", 1)
    _insert(msgs, "TWO", 1)
    assert [m.get("content") for m in msgs if m.get("display_kind") == "steer"] == ["ONE", "TWO"]


def test_a_steer_goes_right_after_the_tool_result_when_no_steer_is_there():
    msgs = [{"role": "tool"}, {"role": "assistant"}]
    _insert(msgs, "ONE", 0)
    assert msgs[1]["content"] == "ONE"
