"""Shape upstream's system prompt for Vixi (applied once at plugin load, inside the gateway).

Upstream (hermes-agent v0.22.x, agent/system_prompt.py) adds blocks Vixi does not want; config.yaml switches off
what has a switch (config_init.py: task-completion / parallel-call guidance, environment probe, the API-server
platform hint). The rest is replaced here, each guarded: if upstream moved a name, that one change is skipped and
logged, and the prompt stays upstream's.
- "You run on Hermes Agent (by Nous Research)..." help text -> removed (Vixi is the product; SOUL.md says who it is).
- The ``## Skills`` block (every installed skill, ~100 lines, "you MUST load...") -> the capability-tree index:
  one line per top branch plus its leaf paths (skills.render_index), live so branches the agent creates show up.
- The skill-manage nudge -> one line about skill_edit (the [SKILL_PRUNED] safety rule stays verbatim).
- "Hermes delivers their message" in the steering note -> "the app delivers"; the profile line -> removed.
- A leaf the harness opened for the turn comes under the user's message from skill_preopen.py (pre_llm_call), not
  the prompt; TREE_INTRO says it counts as opened.
- ``_skills_prompt``'s gate (skill_view/skills_list/skill_manage present) -> skill_find present.
- web_extract's description (tools/web_tools.py) gets :data:`WEB_EXTRACT_MAIN_CHAT`: several pages go to helpers
  (the main chat's tools only; helpers keep upstream's text).
"""
from __future__ import annotations

import logging

from . import ablation, skills

log = logging.getLogger("hermes_cloud.prompt_shape")

TREE_HEADING = "## Capability tree"
# CALL_BY_NAME is said the same way in SOUL.md and skills/self/tools (R3-C1; tests/test_prompt.py checks all three).
CALL_BY_NAME = ("Call any tool by its name (even if deferred: a wrong arg returns its schema); use tool_search "
                "only when no leaf or listed tool fits.")
MAKE_TOOLS_NO_LEAF = ("Creation tools (quiz, flashcards, notes, study plan, convert, reminder, grading) need no leaf "
                      "or search: call them directly.")
TREE_INTRO = ("Open a needed leaf once by path (skill_find(path=\"branch/leaf\"); pre-opened leaves count; query=... "
              "only if none fits). " + MAKE_TOOLS_NO_LEAF + " " + CALL_BY_NAME)


# web_extract takes up to 5 URLs per call, and that is where the model decides how to read: with the "one helper per
# page" rule only in SOUL and delegate_task, Haiku started helpers for the realmodel_local "long" prompt (six docs pages)
# in 13 of 40 Pro replays and read the pages in the main chat otherwise (its prompt grew 28k -> 70k tokens); with this
# sentence 40 of 40, while a one- or two-page question is still read here (0 of 20 delegated). 2026-11-19, lane free-long.
WEB_EXTRACT_MAIN_CHAT = (" Main chat: many long pages that each need reading and work (docs, articles, sources) go to "
                         "helpers in one delegate_task call so their text never fills the chat; read one or two here. A helper reads its own pages here.")


def shape_web_extract(done: list[str]) -> None:
    """Append :data:`WEB_EXTRACT_MAIN_CHAT` to upstream's web_extract description (the registry serves that dict)."""
    try:
        import importlib
        mod = importlib.import_module("tools.web_tools")
        schema = getattr(mod, "WEB_EXTRACT_SCHEMA")
        text = str(schema["description"])
    except Exception as exc:  # noqa: BLE001 - outside the gateway, or upstream moved it: upstream's text stays
        log.warning("prompt_shape: web_extract description not found (%s); left as upstream", exc)
        return
    if WEB_EXTRACT_MAIN_CHAT not in text:
        schema["description"] = text + WEB_EXTRACT_MAIN_CHAT
    done.append("tools.web_tools.WEB_EXTRACT_SCHEMA.description")
    try:
        import toolsets
        if not getattr(toolsets.agent_tool_surface, "_vixi_main_chat_only", False):
            toolsets.agent_tool_surface = _main_chat_only(toolsets.agent_tool_surface)
    except Exception as exc:  # noqa: BLE001 - helpers then see the sentence too
        log.warning("prompt_shape: helpers' web_extract left with the main-chat sentence (%s)", exc)


def _main_chat_only(surface):
    """Helpers (agents built with platform="subagent") get web_extract without :data:`WEB_EXTRACT_MAIN_CHAT`. Seen by
    helpers, it made Sonnet research helpers read more pages and return longer results (mean largest result 4.4 KB vs
    3.6 KB, 6 of 9 runs over the 4 KB compact check vs 1 of 7 without), and one started a helper of its own for a page."""
    def agent_tool_surface(agent, tools):
        out = surface(agent, tools)
        # Helpers, and a session without delegate_task (a -t pick): the sentence would send work to a missing tool.
        names = {(t.get("function") or {}).get("name") for t in out if isinstance(t, dict)}
        names |= set(getattr(agent, "valid_tool_names", None) or ())
        if getattr(agent, "platform", None) != "subagent" and "delegate_task" in names:
            return out
        return [_without_main_chat(t) for t in out]
    agent_tool_surface._vixi_main_chat_only = True
    return agent_tool_surface


def _without_main_chat(tool):
    fn = tool.get("function") if isinstance(tool, dict) else None
    desc = fn.get("description") if isinstance(fn, dict) else None
    if not isinstance(desc, str) or fn.get("name") != "web_extract" or WEB_EXTRACT_MAIN_CHAT not in desc:
        return tool
    return {**tool, "function": {**fn, "description": desc.replace(WEB_EXTRACT_MAIN_CHAT, "")}}   # copies: the cache keeps its dicts


def skills_block(*_args, **_kwargs) -> str:
    if ablation.is_on(ablation.NO_SKILLS):   # benchmark ablation: no capability tree in the prompt
        return ""
    try:
        index = skills.render_index()
    except Exception as exc:  # noqa: BLE001 - never break the prompt over the tree
        log.warning("capability tree unreadable: %s", exc)
        return ""
    return f"{TREE_HEADING}\n{TREE_INTRO}\n{index}" if index else ""


def _set(mod, name: str, value, done: list[str]) -> None:
    if hasattr(mod, name):
        setattr(mod, name, value)
        done.append(f"{mod.__name__}.{name}")
    else:
        log.warning("prompt_shape: %s.%s not found; left as upstream", mod.__name__, name)


def apply() -> list[str]:
    """Install the replacements; returns what was changed (for the boot log and tests)."""
    done: list[str] = []
    try:
        from agent import prompt_builder as pb
        from agent import system_prompt as sp
    except Exception as exc:  # noqa: BLE001 - outside the gateway (tests, build scripts)
        log.info("prompt_shape: upstream not importable (%s); nothing to do", exc)
        return done
    for mod in (pb, sp):
        for name in ("HERMES_AGENT_HELP_GUIDANCE", "HERMES_AGENT_HELP_GUIDANCE_NO_SKILLS"):
            if hasattr(mod, name):
                _set(mod, name, "", done)
        if hasattr(mod, "STEER_CHANNEL_NOTE"):
            _set(mod, "STEER_CHANNEL_NOTE", str(getattr(mod, "STEER_CHANNEL_NOTE")).replace(
                "Hermes delivers their message", "the app delivers their message"), done)
        if hasattr(mod, "SKILLS_GUIDANCE"):
            text = str(getattr(mod, "SKILLS_GUIDANCE"))
            heading = getattr(pb, "SKILL_SAFETY_HEADING", "## Skill Safety Rule")
            rule = text[text.find(heading):] if heading in text else ""
            _set(mod, "SKILLS_GUIDANCE", ("When you work out a procedure worth reusing, save it as a leaf with "
                                          "skill_edit (the self/skills leaf explains how).\n\n" + rule).strip(), done)
    _set(pb, "build_skills_system_prompt", skills_block, done)
    # Upstream renders the skills block only when skill_view/skills_list/skill_manage are in the request; Vixi defers
    # them (skill_find replaces them), so the tree index is rendered for every agent that has skill_find.
    _set(sp, "_skills_prompt", lambda agent: skills_block() if "skill_find" in (getattr(agent, "valid_tool_names", None)
                                                                               or ()) else "", done)
    _set(sp, "_active_profile_line", lambda *_a, **_k: "", done)
    shape_web_extract(done)
    log.info("prompt_shape applied: %s", ", ".join(done))
    return done
