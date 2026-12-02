#!/usr/bin/env python3
"""Upstream hermes-agent operations the sidecar asks for, through upstream's own APIs (runs as the hermes user in
Hermes' venv with ``HERMES_HOME`` set, like tz_config.py). One JSON line on stdout; exit 0 on success.

    upstream_ops.py lock <leaf-dir-name>      # What Vixi knows → Lock    (= `hermes curator lock <skill>`)
    upstream_ops.py unlock <leaf-dir-name>    # What Vixi knows → Unlock  (= `hermes curator unlock <skill>`)
    upstream_ops.py forget <leaf-dir-name>    # a deleted leaf: drop its usage record, lock included
    upstream_ops.py refresh-prompts           # = `hermes sessions refresh-prompts` (every session)

* Locks: ``tools.skill_usage.set_locked`` writes ``locked: true`` beside ``pinned`` in ``$HERMES_HOME/skills/.usage.json``
  under upstream's file lock, keyed by the skill's directory name (the key its guards resolve to). Upstream then refuses
  the agent's write_file / patch / terminal writes into that leaf (tools/skill_lock.py), and the plugin's skill_edit
  refuses too (hermes_plugin/skills.py ``lock_refusal``). The name must resolve to a skill in this profile, so a typo
  never forges a record (upstream's own check in ``hermes curator lock``).
* Refresh: ``persistence.sessions.request_prompt_refresh()`` records a refresh epoch in ``state.db``; every continuing session
  rebuilds its system prompt once on its next turn (one prompt-cache miss each), history kept. Without a state.db there
  is no session to refresh and nothing is created.

The full ``hermes`` CLI would do the same at several times the start-up cost; these are the functions its verbs call.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

UPSTREAM = os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes")


def _out(code: int, **payload) -> int:
    print(json.dumps(payload, ensure_ascii=False))
    return code


def set_lock(name: str, locked: bool) -> int:
    from tools import skill_usage
    from tools.skill_manager_tool import _find_skill
    existing = _find_skill(name)
    if existing is None:
        return _out(2, ok=False, error="not_found", name=name)
    key = existing["path"].name
    if not skill_usage.set_locked(key, locked):
        return _out(1, ok=False, error="not_written", name=key)
    return _out(0, ok=True, name=key, locked=locked)


def forget(name: str) -> int:
    from tools import skill_usage
    skill_usage.forget(name)
    return _out(0, ok=True, name=name)


def refresh_prompts() -> int:
    home = Path(os.environ["HERMES_HOME"])
    if not (home / "state.db").is_file():
        return _out(0, ok=True, epoch=0, sessions=0)
    from persistence_assembly import open_persistence, profile_scope
    with open_persistence(profile_scope()) as persistence:   # what `hermes sessions refresh-prompts` does
        count = persistence.sessions.count_with_stored_prompt()
        epoch = persistence.sessions.request_prompt_refresh()
    return _out(0, ok=True, epoch=epoch, sessions=count)


def main(argv: list[str]) -> int:
    if not os.environ.get("HERMES_HOME"):
        return _out(64, ok=False, error="HERMES_HOME is not set")
    if UPSTREAM not in sys.path:
        sys.path.insert(0, UPSTREAM)
    verb, args = (argv[1] if len(argv) > 1 else ""), argv[2:]
    if verb in ("lock", "unlock") and len(args) == 1 and args[0]:
        return set_lock(args[0], verb == "lock")
    if verb == "forget" and len(args) == 1 and args[0]:
        return forget(args[0])
    if verb == "refresh-prompts" and not args:
        return refresh_prompts()
    return _out(64, ok=False, error="usage: upstream_ops.py lock|unlock|forget <name> | refresh-prompts")


if __name__ == "__main__":
    sys.exit(main(sys.argv))
