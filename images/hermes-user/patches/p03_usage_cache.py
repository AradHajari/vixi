"""Cache and reasoning token counts in the session-chat terminal usage (C19).

``_finish_turn_result`` exported only input/output/total although the agent accumulates cache reads/writes and
reasoning tokens per turn and the runs path already exports them (``_USAGE_FIELDS``). Parity, so the UI can show
"cached 21k / new 2k" and billing sees cache hits. Upstream PR: "session-chat usage parity with runs".
"""
from pathlib import Path

from install import edit, must_contain

OLD = '''        usage = {"input_tokens": getattr(agent, "session_prompt_tokens", 0) or 0,
                 "output_tokens": getattr(agent, "session_completion_tokens", 0) or 0,
                 "total_tokens": getattr(agent, "session_total_tokens", 0) or 0}
'''
NEW = '''        usage = {"input_tokens": getattr(agent, "session_prompt_tokens", 0) or 0,
                 "output_tokens": getattr(agent, "session_completion_tokens", 0) or 0,
                 "total_tokens": getattr(agent, "session_total_tokens", 0) or 0,
                 # Vixi (p03_usage_cache.py): same fields as api_server_runs._USAGE_FIELDS.
                 "cache_read_tokens": getattr(agent, "session_cache_read_tokens", 0) or 0,
                 "cache_write_tokens": getattr(agent, "session_cache_write_tokens", 0) or 0,
                 "reasoning_tokens": getattr(agent, "session_reasoning_tokens", 0) or 0}
'''



def apply(root: Path) -> list[Path]:
    return [edit(root / "gateway/platforms/api_server.py", (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / "gateway/platforms/api_server.py", '"cache_read_tokens": getattr(agent, "session_cache_read_tokens"')
