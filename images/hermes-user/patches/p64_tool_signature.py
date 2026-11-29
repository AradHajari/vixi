"""p64: keep Gemini's thought signature on tool calls through the Anthropic-format proxy path (prompt cache, 2026-11-29).

Vixi talks to Gemini through the LiteLLM proxy's Anthropic ``/messages`` route. Each ``tool_use`` block the proxy
returns carries the real Gemini thought signature in ``provider_specific_fields.signature``; Hermes kept only
id/name/input, so every replayed tool call went back unsigned and LiteLLM filled in its placeholder signature. Inside
a turn that is stable, but once a new user message starts the next turn (or a ``/steer`` lands mid-turn) Gemini treats
earlier placeholder-signed calls differently and the implicit prompt cache breaks at the first tool call: every turn
start re-read the whole history uncached.

Fix (hardened):
1. ``agent/transports/anthropic.py``: capture ``provider_specific_fields`` on each ``tool_use`` into
   ``ToolCall.provider_data["extra_content"]`` (persisted with the message's ``tool_calls``).
2. ``agent/anthropic_message_convert.py``:
   - ``_replay_tool_use`` keeps ``provider_specific_fields`` on ``ordered_blocks`` replay (signed thinking + tool_use),
   - ``_convert_assistant_message`` replays ``provider_specific_fields`` from ``tc["extra_content"]`` on normal replay,
   - ``_strip_native_tool_provider_fields`` strips ``provider_specific_fields`` before hitting native Anthropic (which
     rejects unknown fields on ``tool_use`` with HTTP 400), while keeping it on third-party proxy routes (LiteLLM).
"""
from pathlib import Path

from install import edit, must_contain

TRANSPORT = "agent/transports/anthropic.py"
T_OLD = '''                tool_calls.append(ToolCall(id=block.id, name=name, arguments=json.dumps(block.input)))
'''
T_NEW = '''                # Vixi p64: keep the proxy's Gemini thought signature for replay (prompt-cache stable).
                _psf = block_dict.get("provider_specific_fields") if isinstance(block_dict, dict) else None
                tool_calls.append(ToolCall(id=block.id, name=name, arguments=json.dumps(block.input),
                                           provider_data={"extra_content": {"provider_specific_fields": _psf}}
                                           if isinstance(_psf, dict) and _psf else None))
'''

CONVERT = "agent/anthropic_message_convert.py"
R_OLD = '''def _replay_tool_use(b: dict[str, Any]) -> dict[str, Any]:
    return _carry_cache_control(_tool_use_block(b.get("id", ""), b.get("name", ""), b.get("input", {})), b)
'''
R_NEW = '''def _replay_tool_use(b: dict[str, Any]) -> dict[str, Any]:
    out = _carry_cache_control(_tool_use_block(b.get("id", ""), b.get("name", ""), b.get("input", {})), b)
    _psf = b.get("provider_specific_fields")  # Vixi p64: keep proxy thought signature on ordered-block replay
    if isinstance(_psf, dict) and _psf:
        out["provider_specific_fields"] = _psf
    return out
'''

C_OLD = '''        blocks.append(_tool_use_block(tc.get("id", ""), fn.get("name", ""), _parse_tool_args(fn.get("arguments", "{}"))))
'''
C_NEW = '''        _tu = _tool_use_block(tc.get("id", ""), fn.get("name", ""), _parse_tool_args(fn.get("arguments", "{}")))
        # Vixi p64: replay the Gemini thought signature the proxy returned (prompt-cache stable).
        _psf = (tc.get("extra_content") or {}).get("provider_specific_fields") if isinstance(tc.get("extra_content"), dict) else None
        if isinstance(_psf, dict) and _psf:
            _tu["provider_specific_fields"] = _psf
        blocks.append(_tu)
'''

M_OLD = '''    _manage_thinking_signatures(result, base_url, model)
'''
M_NEW = '''    _manage_thinking_signatures(result, base_url, model)
    # Vixi p64: native Anthropic rejects unknown fields on tool_use (400); only proxy/third-party routes consume them.
    if anthropic_thinking_route(base_url, model) == "native":
        for _msg in result:
            if _msg.get("role") == "assistant" and isinstance(_msg.get("content"), list):
                for _blk in _msg["content"]:
                    if isinstance(_blk, dict) and _blk.get("type") == "tool_use":
                        _blk.pop("provider_specific_fields", None)
'''


def apply(root: Path) -> list[Path]:
    return [
        edit(root / TRANSPORT, (T_OLD, T_NEW)),
        edit(root / CONVERT, (R_OLD, R_NEW), (C_OLD, C_NEW), (M_OLD, M_NEW)),
    ]


def verify(root: Path) -> None:
    must_contain(root / TRANSPORT, "Vixi p64")
    must_contain(root / CONVERT, "Vixi p64", "provider_specific_fields")
