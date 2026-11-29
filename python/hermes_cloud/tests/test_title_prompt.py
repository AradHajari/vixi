"""QA-111: auto chat titles must name the user's intent in their voice, never echo the title prompt or its schema."""
from __future__ import annotations

import sys
import types

import pytest

from hermes_cloud.hermes_plugin import title_prompt

TEMPLATE = ("You name chat sessions.\n\nRules:\n- 3 to 7 words.\n- Never answer the message. Name it.\n"
            "__LANGUAGE_RULE__\nGood: {\"title\": \"x\"}\n\nReply with JSON only: {\"title\": \"...\"}")


@pytest.fixture
def tg(monkeypatch):
    mod = types.ModuleType("agent.title_generator")
    mod._TITLE_PROMPT_TEMPLATE = TEMPLATE
    mod._clean_title = lambda text: (text or "").strip() or None
    pkg = types.ModuleType("agent")
    pkg.__path__ = []
    monkeypatch.setitem(sys.modules, "agent", pkg)
    monkeypatch.setitem(sys.modules, "agent.title_generator", mod)
    return mod


def test_prompt_gets_the_voice_rule_once_before_the_language_rule(tg):
    assert title_prompt.install() is True
    assert title_prompt.install() is True
    t = tg._TITLE_PROMPT_TEMPLATE
    assert t.count(title_prompt.MARK) == 1 and t.index(title_prompt.MARK) < t.index("__LANGUAGE_RULE__")
    assert "themselves" in t and "schema" in t.lower() and t.endswith('{"title": "..."}')


def test_leaked_prompt_wording_is_rejected_real_titles_pass(tg):
    title_prompt.install()
    for leak in ("Reply with title schema", "Reply with exact JSON schema", "Title schema", "Explore assistant capabilities for new user",
                 "Respond with JSON only"):
        assert tg._clean_title(leak) is None, leak
    for ok in ("Reply with one", "Plan a weekend trip to Montreal", "Fix login button on mobile", "What I can ask for", "Fix JSON schema validation error"):
        assert tg._clean_title(ok) == ok, ok


def test_fails_soft_without_upstream_module(monkeypatch):
    monkeypatch.setitem(sys.modules, "agent.title_generator", None)
    assert title_prompt.install() is False


# Upstream's shape (agent/title_generator.py): the prefix tuple is a module global read at call time, and a later turn
# re-titles a chat whose title is still the instant ``derived`` one from that turn's user message.
UPSTREAM_SHAPE = '''
_MACHINE_PREFIXES = ("[CONTEXT COMPACTION", "[SYSTEM]")
titles = {}

def is_titleable_user_message(user_message):
    return isinstance(user_message, str) and bool(user_message.strip()) and not user_message.lstrip().startswith(_MACHINE_PREFIXES)

def _is_real_user_turn(message):
    return isinstance(message, dict) and message.get("role") == "user" and is_titleable_user_message(message.get("content"))

def maybe_auto_title(session_id, user_message, conversation_history=None):
    count = sum(1 for m in (conversation_history or []) if _is_real_user_turn(m))
    held = titles.get(session_id)
    if count > 1 and held and held[1] != "derived":
        return None
    if not is_titleable_user_message(user_message):
        return None
    if held is None:
        titles[session_id] = (user_message.split(chr(10))[0][:40], "derived")
    # the model upgrade (here: an echo, like the local mock model) replaces a derived title
    titles[session_id] = ("Echo: " + user_message[:40], "llm-pending")
    return titles[session_id][0]
'''


@pytest.fixture
def upstream(monkeypatch):
    mod = types.ModuleType("agent.title_generator")
    mod._TITLE_PROMPT_TEMPLATE = TEMPLATE
    mod._clean_title = lambda text: (text or "").strip() or None
    exec(UPSTREAM_SHAPE, mod.__dict__)  # noqa: S102 - fixed test source
    pkg = types.ModuleType("agent")
    pkg.__path__ = []
    monkeypatch.setitem(sys.modules, "agent", pkg)
    monkeypatch.setitem(sys.modules, "agent.title_generator", mod)
    return mod


def test_background_continuation_never_renames_the_chat(upstream):
    """Live e2e (slot 9): after background helpers finished, every such chat was renamed "Echo: The background subagents
    you started have finished…" (the merge turn's machine prompt titled it), which read as a new chat per batch."""
    from hermes_cloud.delegation import BANNER, PROMPT

    assert title_prompt.install() is True
    sid = "api_1"
    opener = "Get the release ready with helpers"
    upstream.titles[sid] = ("Get the release ready with helpers", "derived")   # the model title had not landed (yet)
    history = [{"role": "user", "content": opener}, {"role": "assistant", "content": "Started 2 helpers."},
               {"role": "user", "content": f"{BANNER} — deleg_1]\nA background fan-out unit you dispatched earlier…"}]
    assert upstream.maybe_auto_title(sid, PROMPT, history) is None
    assert upstream.titles[sid] == ("Get the release ready with helpers", "derived")
    # the machine rows are not the person's turns: a real second message still counts as the second one
    assert sum(upstream._is_real_user_turn(m) for m in history + [{"role": "user", "content": PROMPT}]) == 1


def test_vixi_turns_and_delegation_banners_are_machine_openers(upstream):
    from hermes_cloud.activity import SYSTEM_TURN_PREFIXES
    from hermes_cloud.delegation import BANNER, PROMPT
    from hermes_cloud.resume import RESUME_PROMPT

    assert title_prompt.install() is True and title_prompt.install() is True
    machine = upstream._MACHINE_PREFIXES
    assert machine[:2] == ("[CONTEXT COMPACTION", "[SYSTEM]") and len(machine) == len(set(machine))   # upstream's kept, once
    for text in (PROMPT, BANNER + " — deleg_ab12]\nA background fan-out…", "[ASYNC DELEGATION TASK FAILED — deleg_ab12, task 1/2]",
                 RESUME_PROMPT, *(p + " note" for p in SYSTEM_TURN_PREFIXES), "  [VIXI WAKE] reminder — it is 9:00"):
        assert upstream.is_titleable_user_message(text) is False, text[:60]
    for text in ("Get the release ready with helpers", "The background check on my tenant", "[draft] plan a trip"):
        assert upstream.is_titleable_user_message(text) is True, text
