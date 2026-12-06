"""The eval's model client: any OpenAI-compatible endpoint (Vixi's LiteLLM proxy), with a hard spend cap.

Configured from the environment so no key ever sits on a command line or in a file here:
``VIXI_EVAL_BASE_URL`` (e.g. ``http://litellm:4000/v1``), ``VIXI_EVAL_API_KEY``, ``VIXI_EVAL_MODEL``
(default ``claude-haiku-5-5``). The cap is checked before every call against a worst case (the prompt's
size plus ``max_tokens`` at the given prices), so a run stops before it can cross it; the proxy's own
spend log stays the authority. ``fake=True`` answers locally ($0) for plumbing checks and cost dry runs.
"""

from __future__ import annotations

import json
import os
from types import SimpleNamespace
from typing import Any, Optional


class BudgetExceeded(RuntimeError):
    pass


class Model:
    def __init__(self, *, max_usd: float, price_in: float, price_out: float, max_calls: int = 5000,
                 fake: bool = False) -> None:
        self.max_usd, self.price_in, self.price_out, self.max_calls = max_usd, price_in, price_out, max_calls
        self.fake = fake
        self.calls = self.tin = self.tout = 0
        self.est_in = 0  # chars/4 of every prompt, for dry runs
        self.by_purpose: dict[str, dict[str, int]] = {}
        self.name = os.environ.get("VIXI_EVAL_MODEL", "claude-haiku-5-5")
        self._client = None
        if not fake:
            from openai import OpenAI

            base = os.environ.get("VIXI_EVAL_BASE_URL")
            key = os.environ.get("VIXI_EVAL_API_KEY")
            if not base or not key:
                raise SystemExit("set VIXI_EVAL_BASE_URL and VIXI_EVAL_API_KEY (or use --fake)")
            self._client = OpenAI(base_url=base, api_key=key, timeout=120, max_retries=2)

    @property
    def spent(self) -> float:
        return (self.tin * self.price_in + self.tout * self.price_out) / 1_000_000

    def chat(self, messages: list[dict[str, Any]], *, purpose: str, tools: Optional[list[dict[str, Any]]] = None,
             max_tokens: int = 400) -> Any:
        """One completion; returns the assistant message (``.content``, ``.tool_calls``)."""
        prompt_chars = sum(len(json.dumps(m, default=str)) for m in messages) + len(json.dumps(tools or []))
        est_in = prompt_chars // 3  # pessimistic: real tokenizers average nearer 4 chars
        worst = (est_in * self.price_in + max_tokens * self.price_out) / 1_000_000
        if self.calls >= self.max_calls or self.spent + worst > self.max_usd:
            raise BudgetExceeded(f"spend cap: ${self.spent:.3f} spent, next call up to ${worst:.3f}, cap ${self.max_usd}")
        self.calls += 1
        self.est_in += prompt_chars // 4
        tally = self.by_purpose.setdefault(purpose, {"calls": 0, "in": 0, "out": 0})
        tally["calls"] += 1
        if self.fake:
            tally["in"] += prompt_chars // 4
            return SimpleNamespace(content=_fake_reply(purpose), tool_calls=None)
        kwargs: dict[str, Any] = {"model": self.name, "messages": messages, "max_tokens": max_tokens, "temperature": 0}
        if tools:
            kwargs["tools"] = [{"type": "function", "function": t} for t in tools]
        response = self._client.chat.completions.create(**kwargs)
        usage = response.usage
        tin, tout = int(getattr(usage, "prompt_tokens", 0) or 0), int(getattr(usage, "completion_tokens", 0) or 0)
        self.tin += tin
        self.tout += tout
        tally["in"] += tin
        tally["out"] += tout
        return response.choices[0].message

    def text(self, system: str, user: str, *, purpose: str, max_tokens: int = 400) -> str:
        msg = self.chat([{"role": "system", "content": system}, {"role": "user", "content": user}],
                        purpose=purpose, max_tokens=max_tokens)
        return msg.content or ""

    def report(self) -> dict[str, Any]:
        return {"model": "fake" if self.fake else self.name, "calls": self.calls, "input_tokens": self.tin,
                "output_tokens": self.tout, "estimated_usd": round(self.spent, 4),
                "prompt_tokens_estimate": self.est_in, "prices_per_mtok": [self.price_in, self.price_out],
                "by_purpose": self.by_purpose}


def _fake_reply(purpose: str) -> str:
    if purpose == "extract":
        return json.dumps({"notes": [], "facts": []})
    if purpose == "judge":
        return "no"
    return "(fake answer)"


def assistant_dict(msg: Any) -> dict[str, Any]:
    """An assistant message to send back (with its tool calls) on the next round."""
    out: dict[str, Any] = {"role": "assistant", "content": msg.content or ""}
    if getattr(msg, "tool_calls", None):
        out["tool_calls"] = [{"id": c.id, "type": "function",
                              "function": {"name": c.function.name, "arguments": c.function.arguments or "{}"}}
                             for c in msg.tool_calls]
    return out
