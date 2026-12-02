"""Mixed prompt-cache TTL: 1h on the stable prefix (tools + system), 5m on the rolling conversation breakpoints.

Round 2b cost-and-capacity: cache writes were ~72 % of Sonnet chat spend, every one at the 1h price (2x input) because
``prompt_caching.cache_ttl: auto`` gives app chats 1h on all four breakpoints. 97 % of the gaps between calls in a chat
are under 5 minutes, so the rolling breakpoints (rewritten on every call as the chat grows) only need the 5m tier
(1.25x). The 1h tier stays where it pays: the ~27K-token tools/system prefix a person's return after a long pause reads.
Anthropic accepts mixed TTLs when the longer ones come first, which tools -> system -> messages guarantees.

``VIXI_CACHE_ROLLING_TTL=1h`` restores one TTL for every breakpoint (rollback without an image rebuild). A 5m session
(cron, helpers, one-shots) is unchanged.

Since v0.23.x upstream counts the ``api_server`` platform as machine-paced (``auto`` -> 5m), but every Vixi app chat is
an api_server session a person types into: ``auto_cache_ttl_for_source`` resolves api_server to 1h again (upstream's
adaptive start, 5m until the first expiry, still applies). ``MACHINE_PACED_SOURCES`` itself is untouched, so upstream's
idle keep-alive warmer (real model calls) stays off for app chats. Helpers (``subagent``) and cron stay 5m.
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/prompt_caching.py"
HELPER_OLD = '''def _build_marker(ttl: str) -> dict[str, str]:
    """Build a cache_control marker dict for the given TTL ('5m' or '1h')."""
    return {"type": "ephemeral", "ttl": "1h"} if ttl == "1h" else {"type": "ephemeral"}
'''
HELPER_NEW = HELPER_OLD + '''

def _vixi_rolling_marker(ttl: str, marker: dict[str, str]) -> dict[str, str]:
    """Vixi p30: the conversation's rolling breakpoints take the 5m tier under a 1h session (the prefix keeps 1h)."""
    import os
    if ttl == "1h" and os.environ.get("VIXI_CACHE_ROLLING_TTL", "5m") != "1h":
        return _build_marker("5m")
    return marker
'''
PLAN_OLD = "        _apply_cache_marker(messages[endpoint], marker, native_anthropic=True)\n"
PLAN_NEW = "        _apply_cache_marker(messages[endpoint], _vixi_rolling_marker(cache_ttl, marker), native_anthropic=True)  # Vixi p30\n"
APPLY_OLD = ("        _apply_cache_marker(messages[idx], marker, native_anthropic=native_anthropic, "
             "tool_part_markers=tool_part_markers)\n")
APPLY_NEW = ("        _apply_cache_marker(messages[idx], _vixi_rolling_marker(cache_ttl, marker), native_anthropic=native_anthropic,"
             "\n                            tool_part_markers=tool_part_markers)  # Vixi p30\n")
PACED_OLD = '    return "5m" if (source or "").strip().lower() in MACHINE_PACED_SOURCES else "1h"\n'
PACED_NEW = ('    src = (source or "").strip().lower()\n'
             '    return "5m" if src in MACHINE_PACED_SOURCES and src != "api_server" else "1h"  # Vixi p30: app chats are person-paced\n')


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (HELPER_OLD, HELPER_NEW), (PLAN_OLD, PLAN_NEW), (APPLY_OLD, APPLY_NEW), (PACED_OLD, PACED_NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "def _vixi_rolling_marker(", "_vixi_rolling_marker(cache_ttl, marker), native_anthropic=True)",
                 "_vixi_rolling_marker(cache_ttl, marker), native_anthropic=native_anthropic,", PACED_NEW)
