"""A confirmed model lock settles on the resolved provider on the session-runner path too (``gateway/vixi_runtime_lock.py``).

Every locked ``/chat/stream`` turn (the Vixi model picker's "Best" = a confirmed lock on ``custom:hermes-cloud``) failed
after the model answered: the runner's ``_settle_api_runtime_lock`` called ``_turn_runtime_metadata`` with an agent that
never got main's ``_hermes_api_runtime``, so the lock's named provider was compared literally with ``agent.provider``
(``custom``) and the finished answer was replaced by a failure (QA-OTHER-1). This patch records the runtime
``prepare_api_runtime`` resolved and gives it to the agent before the check, as main's ``_create_agent`` does.

Upstream PR: "gateway: the session-runner path records the resolved runtime for confirmed model locks".
"""
from pathlib import Path

from install import edit, must_contain

TURN = "gateway/session_api_turn.py"
TURN_OLD = '''        confirmed_runtime_lock=bool(options.get('confirmed_runtime_lock')),
        gateway_session_key=None, session_id=None)
    return model, runtime_kwargs
'''
TURN_NEW = '''        confirmed_runtime_lock=bool(options.get('confirmed_runtime_lock')),
        gateway_session_key=None, session_id=None)
    from gateway.vixi_runtime_lock import record as _vixi_record_runtime  # Vixi p20: the resolved runtime
    _vixi_record_runtime(current, model, runtime_kwargs)
    return model, runtime_kwargs
'''
RUNNER = "gateway/run_turn_runner.py"
RUNNER_OLD = '''    settings = api['settings']
    try:
        captured['usage']['runtime'] = api['adapter']._turn_runtime_metadata(
'''
RUNNER_NEW = '''    settings = api['settings']
    from gateway.vixi_runtime_lock import adopt as _vixi_adopt_runtime  # Vixi p20: compare with the resolved provider
    _vixi_adopt_runtime(agent, api)
    try:
        captured['usage']['runtime'] = api['adapter']._turn_runtime_metadata(
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / TURN, (TURN_OLD, TURN_NEW)), edit(root / RUNNER, (RUNNER_OLD, RUNNER_NEW))]


def verify(root: Path) -> None:
    must_contain(root / TURN, "_vixi_record_runtime(current, model, runtime_kwargs)")
    must_contain(root / RUNNER, "_vixi_adopt_runtime(agent, api)")
