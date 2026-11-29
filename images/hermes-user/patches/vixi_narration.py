"""Short narration beside tool calls never reaches the answer (S13-B5, patch p38).

The model often writes one short line before it calls a tool ("Refs may be stale; snapshot first.", "Clicking it as
asked.", "The file is downloaded; read its contents via web fetch."). Upstream streams that text as ``assistant.delta``
like any other text and only afterwards reports it as ``assistant.commentary`` (``already_streamed: true``), so every
client glued it onto the start of the final answer (the web and mobile chats keep the longer streamed text over the
shorter ``assistant.completed`` content), and a reload showed it again from the transcript row. Vixi's rule is outcomes,
not mechanics (SOUL.md), so:

- live (``NarrationHold``, wrapped around the session stream's event queue): the text of each model response is held
  until it is clearly an answer (longer than ``HOLD_CHARS`` or more than one paragraph) or the response ends. If the
  response ends with tool calls (its ``assistant.commentary`` or a ``tool.started``), the held text was narration: it is
  dropped from the text stream and goes out only as ``assistant.commentary`` (``already_streamed: false``). Otherwise it
  is released, in order, before the next terminal event (``assistant.completed``, ``run.*``, ``error``) or ``flush()``.
  The session stream puts its own terminal frames (``error`` after an agent exception, p19's ``run.backgrounded``,
  ``assistant.completed``) straight on the raw queue, so each of those sites runs ``await events.flush()`` first (p38
  adds it where upstream had none: the ``error`` branch).
- history (``display_rows``): the same rule on ``GET /api/sessions/{id}/messages``: an assistant row that calls tools
  and whose text is narration shows no text (``vixi_narration`` keeps it). The stored row and the model's context are
  untouched.

The first text a message shows has no leading blank lines (the final answer used to start with "\\n\\n").
"""
from __future__ import annotations

import logging
import threading
from typing import Any

log = logging.getLogger("gateway.vixi_narration")

#: Text up to this long, in one paragraph, waits to see whether a tool call follows it.
HOLD_CHARS = 240
#: Events that end a response's text for sure: whatever is held is the answer, released first.
_RELEASE = ("assistant.completed", "error", "done")


def is_narration(text: Any) -> bool:
    """Short, single-paragraph text: what the model says beside a tool call, not an answer."""
    if not isinstance(text, str):
        return False
    t = text.strip()
    return bool(t) and len(t) <= HOLD_CHARS and "\n\n" not in t


def _answer_like(text: str) -> bool:
    t = text.strip()
    return len(t) > HOLD_CHARS or "\n\n" in t


class NarrationHold:
    """Wraps upstream's ``_SessionEventQueue`` for one session-chat run (thread-safe: the agent's worker thread and tool
    threads enqueue). Attribute reads and writes go to the queue itself (p04's ``journal``, p19's ``terminal``)."""

    def __init__(self, inner: Any) -> None:
        object.__setattr__(self, "_inner", inner)
        object.__setattr__(self, "_lock", threading.Lock())
        object.__setattr__(self, "_held", [])         # [(payload, text)] of the current response
        object.__setattr__(self, "_passing", False)   # this response's text is an answer: stream it as it comes
        object.__setattr__(self, "_shown", False)     # any text of this message reached the client
        object.__setattr__(self, "dropped", [])        # narration kept out of the text (tests, logs)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    def __setattr__(self, name: str, value: Any) -> None:
        if name in self.__dict__:          # the hold's own state
            object.__setattr__(self, name, value)
        else:                              # p04's journal, p19's terminal, ...: the queue's
            setattr(self._inner, name, value)

    # ------------------------------------------------------------------ text
    def _held_text(self) -> str:
        return "".join(t for _, t in self._held)

    def _release(self) -> None:
        """Send what is held as one delta (called with the lock held)."""
        if not self._held:
            return
        first = self._held[0][0]
        text = self._held_text()
        self._held.clear()
        if not self._shown:
            text = text.lstrip()
        if text:
            self._shown = True
            self._inner.enqueue("assistant.delta", {**first, "delta": text})

    def _drop(self) -> str:
        text = self._held_text().strip()
        self._held.clear()
        if text:
            self.dropped.append(text)
            log.info("[vixi] narration kept out of the answer: %r", text[:120])
        return text

    def enqueue(self, name: str, payload: dict[str, Any]) -> None:
        with self._lock:
            if name == "assistant.delta":
                delta = payload.get("delta") if isinstance(payload, dict) else None
                if not isinstance(delta, str) or not delta:
                    return
                if self._passing:
                    if not self._shown:
                        delta = delta.lstrip()
                        if not delta:
                            return
                    self._shown = True
                    self._inner.enqueue(name, {**payload, "delta": delta})
                    return
                self._held.append((payload, delta))
                if _answer_like(self._held_text()):
                    self._passing = True
                    self._release()
                return
            if name == "assistant.commentary" and isinstance(payload, dict):
                # The response that wrote this text called tools: held text is narration, never part of the answer.
                if self._held and not self._passing:
                    self._drop()
                    payload = {**payload, "already_streamed": False}
                self._passing = False
                self._inner.enqueue(name, payload)
                return
            if name == "tool.started" and isinstance(payload, dict) and not payload.get("subagent_id"):
                if self._held and not self._passing:
                    text = self._drop()
                    if text:   # no commentary came for it: the clients still get it as commentary, not as answer text
                        self._inner.enqueue("assistant.commentary", {"message_id": payload.get("message_id"), "text": text,
                                                                     "already_streamed": False})
                self._passing = False
                self._inner.enqueue(name, payload)
                return
            if name in _RELEASE or name.startswith("run."):
                self._release()
                self._passing = False
            self._inner.enqueue(name, payload)

    async def flush(self) -> None:
        """Before the terminal frames: what is still held is the answer's end (or all of a short answer). Worker-thread
        events still in flight (a tool.completed handed to the loop) land first, so the released text keeps its place
        after them in the live queue, as it does in seq and journal order."""
        await self._inner.flush()
        with self._lock:
            self._release()
        await self._inner.flush()


def display_rows(rows: list[Any]) -> list[Any]:
    """``GET /api/sessions/{id}/messages``: an assistant row with tool calls whose text is narration shows none."""
    out = []
    for row in rows:
        if (isinstance(row, dict) and row.get("role") == "assistant" and row.get("tool_calls")
                and isinstance(row.get("content"), str) and is_narration(row["content"])):
            row = {**row, "content": "", "vixi_narration": row["content"].strip()}
        out.append(row)
    return out
