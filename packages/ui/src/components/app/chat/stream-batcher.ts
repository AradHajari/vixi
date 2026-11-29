"use client";
// Streaming event batcher for chat turns (FE-006).
// Coalesces high-frequency assistant.delta / assistant.thinking tokens into a single requestAnimationFrame commit per frame
// (instead of cloning the full messages array on every single SSE token), while flushing immediately before terminal or
// structural events (tool.*, approval.*, run.*, error, done) so ordering and card state transitions stay exact.
import type { SeqChatEvent } from "@hermes/client";
import type { UiMessage } from "../../../lib/chat";
import { applyChatEvent } from "../../../lib/chat";

const STREAM_DELTA_TYPES = new Set(["assistant.delta", "assistant.thinking"]);

export interface StreamEventBatcher {
  /** Queue a chat event for `msgId`. Text/thinking deltas are coalesced per animation frame; structural events flush immediately. */
  push(msgId: string, event: SeqChatEvent): void;
  /** Synchronously flush any buffered events (call before settling a turn or unmounting). */
  flush(): void;
  /** Cancel any scheduled frame and drop queued events. */
  cancel(): void;
}

/**
 * Pure helper: apply a batch of queued events to the target message in a single array pass
 * (returns the same array reference if nothing changed).
 */
export function applyMessageBatch(
  messages: UiMessage[],
  msgId: string,
  events: readonly SeqChatEvent[],
): UiMessage[] {
  if (events.length === 0) return messages;
  let idx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.id === msgId) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return messages;
  let next = messages[idx]!;
  for (let i = 0; i < events.length; i++) {
    next = applyChatEvent(next, events[i]!);
  }
  if (next === messages[idx]) return messages;
  const copy = messages.slice();
  copy[idx] = next;
  return copy;
}

export function createStreamEventBatcher(
  commit: (msgId: string, events: readonly SeqChatEvent[]) => void,
): StreamEventBatcher {
  let pendingId: string | null = null;
  let queue: SeqChatEvent[] = [];
  let rafId: number | null = null;

  const schedule = (fn: () => void): number => {
    if (typeof requestAnimationFrame === "function") {
      return requestAnimationFrame(fn);
    }
    return setTimeout(fn, 16) as unknown as number;
  };

  const unschedule = (id: number) => {
    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(id);
    } else {
      clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
    }
  };

  const flush = () => {
    if (rafId !== null) {
      unschedule(rafId);
      rafId = null;
    }
    if (!pendingId || queue.length === 0) {
      pendingId = null;
      queue = [];
      return;
    }
    const id = pendingId;
    const batch = queue;
    pendingId = null;
    queue = [];
    commit(id, batch);
  };

  const push = (msgId: string, event: SeqChatEvent) => {
    if (pendingId && pendingId !== msgId) flush();
    if (STREAM_DELTA_TYPES.has(event.type)) {
      pendingId = msgId;
      queue.push(event);
      if (rafId === null) {
        rafId = schedule(() => {
          rafId = null;
          flush();
        });
      }
      return;
    }
    // Structural or terminal event: include in the current queue and commit synchronously in order.
    pendingId = msgId;
    queue.push(event);
    flush();
  };

  const cancel = () => {
    if (rafId !== null) {
      unschedule(rafId);
      rafId = null;
    }
    pendingId = null;
    queue = [];
  };

  return { push, flush, cancel };
}
