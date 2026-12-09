"""Apply the policy to a provider request (the ``llm_request`` middleware payload).

The payload is whatever the agent's transport sends: Chat Completions (``messages`` with string or
part-list ``content`` and ``tool_calls[].function.arguments``), Anthropic Messages (``system`` plus
``messages`` of ``text`` / ``tool_use.input`` / ``tool_result.content`` blocks) or Responses
(``instructions`` plus ``input`` items with ``text``, ``arguments`` and ``output``). Rather than
model each shape, every text leaf under those top-level keys is scanned, except fields that are
identifiers, media or provider-signed (changing a signed thinking block makes the provider refuse
the request; the model wrote those itself).
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from .policy import Policy, scan

#: Top-level request keys that carry conversation text. Tool schemas, model names and sampling
#: settings are never touched.
TEXT_ROOTS: tuple[str, ...] = ("messages", "system", "instructions", "input")

#: Keys whose string values are structure, media or signed content, not text the user or a tool wrote.
SKIP_KEYS: frozenset[str] = frozenset({
    "role", "type", "id", "tool_call_id", "tool_use_id", "call_id", "name", "model", "status",
    "cache_control", "media_type", "data", "image_url", "file_data", "file_id", "source",
    "signature", "encrypted_content", "thinking", "redacted_thinking", "reasoning_content", "reasoning",
    "summary", "partial_json",
})


class RequestScan:
    def __init__(self) -> None:
        self.hits: Counter = Counter()
        self.fingerprints: set = set()


def redact_request(request: dict, policy: Policy, *, scanner=scan) -> tuple[dict, RequestScan]:
    """A copy of ``request`` with every hidden match replaced, and what was found."""
    found = RequestScan()

    def walk(node: Any, key: str = "") -> Any:
        if isinstance(node, str):
            if key in SKIP_KEYS or node.startswith("data:"):
                return node
            result = scanner(node, policy)
            found.hits.update(result.hits)
            found.fingerprints |= result.fingerprints
            return result.text
        if isinstance(node, dict):
            return {k: (v if k in SKIP_KEYS and not isinstance(v, (dict, list)) else walk(v, k))
                    for k, v in node.items()}
        if isinstance(node, list):
            return [walk(item, key) for item in node]
        return node

    out = dict(request)
    for root in TEXT_ROOTS:
        if root in out:
            out[root] = walk(out[root], root)
    return out, found


def withhold_request(request: dict) -> dict:
    """Fail closed: every text leaf replaced (used only when the scan itself failed)."""
    notice = "[withheld: the data-loss check failed on this text]"

    def walk(node: Any, key: str = "") -> Any:
        if isinstance(node, str):
            return node if key in SKIP_KEYS else notice
        if isinstance(node, dict):
            return {k: walk(v, k) for k, v in node.items()}
        if isinstance(node, list):
            return [walk(item, key) for item in node]
        return node

    out = dict(request)
    for root in TEXT_ROOTS:
        if root in out:
            out[root] = walk(out[root], root)
    return out
