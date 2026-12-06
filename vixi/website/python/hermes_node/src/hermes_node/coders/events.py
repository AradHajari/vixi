"""Structured coder events (schema: qa-archive/software-factory/ADAPTER-EVENTS.md). Pattern credit: T3 Code (MIT)."""

from __future__ import annotations

import time
from typing import Any

SCHEMA_VERSION = 1
MAX_TEXT = 8192


def clip(text: Any, limit: int = MAX_TEXT) -> tuple[str, bool]:
    s = text if isinstance(text, str) else ("" if text is None else str(text))
    if len(s) <= limit:
        return s, False
    h = limit // 2
    return s[:h] + "\n...\n" + s[-h:], True


def tool_kind(name: str) -> str:
    n = (name or "").lower()
    if n in ("bash", "shell", "command", "exec", "run_command", "execute", "terminal") or "shell" in n or "command" in n:
        return "command"
    if n in ("read", "view", "cat", "ls", "list", "readfile", "read_file") or n.startswith("read") or n in ("list_directory",):
        return "read"
    if n in ("edit", "write", "multiedit", "notebookedit", "apply_patch", "patch", "filechange", "file_change") or "edit" in n or "write" in n or "patch" in n:
        return "edit"
    if n in ("grep", "glob", "search", "find") or "search" in n or "grep" in n or "glob" in n:
        return "search"
    if "web" in n or "fetch" in n:
        return "web"
    if n.startswith("mcp") or "mcp" in n:
        return "mcp"
    if n in ("task", "agent", "subagent"):
        return "agent"
    return "other"


def make_usage(*, scope: str = "turn", input_tokens: int | None = None, output_tokens: int | None = None, cache_read_tokens: int | None = None,
               cache_write_tokens: int | None = None, reasoning_tokens: int | None = None, cost_usd: float | None = None,
               context_window: int | None = None, model: str | None = None) -> dict[str, Any]:
    vals = (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, cost_usd)
    return {"scope": scope, "input_tokens": input_tokens, "output_tokens": output_tokens, "cache_read_tokens": cache_read_tokens,
            "cache_write_tokens": cache_write_tokens, "reasoning_tokens": reasoning_tokens, "cost_usd": cost_usd,
            "context_window": context_window, "model": model, "reported": any(v is not None for v in vals)}


def classify_limit(text: str) -> bool:
    low = (text or "").lower()
    return any(k in low for k in ("usage limit", "rate limit", "limit reached", "quota", "hit your limit", "too many requests", "429"))


def unified_diff(path: str, old: str, new: str) -> tuple[str, int, int]:
    import difflib
    a, b = (old or "").splitlines(keepends=True), (new or "").splitlines(keepends=True)
    lines = list(difflib.unified_diff(a, b, f"a/{path}", f"b/{path}"))
    add = sum(1 for x in lines if x.startswith("+") and not x.startswith("+++"))
    dele = sum(1 for x in lines if x.startswith("-") and not x.startswith("---"))
    text, _ = clip("".join(l if l.endswith("\n") else l + "\n" for l in lines), 60_000)
    return text, add, dele


def now() -> float:
    return time.time()


def classify_auth(text: str, status: Any = None) -> bool:
    low = (text or "").lower()
    return status in (401, 403) or any(k in low for k in ("authentication failed", "not logged in", "unauthorized", "invalid api key", "api key is not valid", "please log in", "sign in"))


class DeltaCoalescer:
    """Merges runs of text deltas (message / reasoning / tool output) into one event before they leave the node, so a chatty agent
    sends a few frames a second instead of one per token (the outbox holds 512 frames, the edge closes a socket above 50/s).
    Order is kept: any other event flushes what is pending first; a pending delta also goes out after ``every`` seconds and
    on :meth:`close`. ``send`` is the real emitter (async)."""

    KINDS = ("message.delta", "reasoning.delta", "tool.output")

    def __init__(self, send: Any, every: float = 0.15) -> None:
        import asyncio
        self.send, self.every = send, every
        self.pending: dict[str, Any] | None = None
        self.lock = asyncio.Lock()
        self.timer: Any = None

    def _same(self, ev: dict[str, Any]) -> bool:
        p = self.pending
        return bool(p and p.get("type") == ev.get("type") and p.get("id") == ev.get("id") and p.get("run_id") == ev.get("run_id"))

    async def push(self, ev: dict[str, Any]) -> None:
        import asyncio
        async with self.lock:
            if ev.get("type") in self.KINDS and isinstance(ev.get("text"), str):
                if self._same(ev):
                    self.pending["text"] += ev["text"]      # type: ignore[index]
                else:
                    await self._flush()
                    self.pending = dict(ev)
                    self.timer = asyncio.get_running_loop().call_later(self.every, lambda: asyncio.ensure_future(self.flush()))
                return
            await self._flush()
            await self.send(ev)

    async def _flush(self) -> None:
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        p, self.pending = self.pending, None
        if p is not None:
            await self.send(p)

    async def flush(self) -> None:
        async with self.lock:
            await self._flush()

    close = flush
