// How the chat page tells the context ring and helper tray what happened, without them reading the stream themselves:
// a meter pushed on the chat stream (`context.usage`), a compaction starting or ending, and "something changed, read it
// again" (a turn ended, the history was reloaded after a rewind / edit / fork).
import type { ContextMeter } from "@hermes/protocol";
import { asMeter, mergeMeter } from "./context-meter";

export type ContextSignal =
  | { kind: "meter"; sessionId: string; meter: ContextMeter }
  | { kind: "compacting"; sessionId: string; on: boolean }
  | { kind: "refresh"; sessionId: string };

const listeners = new Set<(s: ContextSignal) => void>();
const meters = new Map<string, ContextMeter>();
const send = (s: ContextSignal) => { for (const l of [...listeners]) { try { l(s); } catch { /* a listener never breaks the stream */ } } };

function remember(sessionId: string, meter: ContextMeter): ContextMeter {
  const merged = mergeMeter(meters.get(sessionId) ?? null, meter, sessionId) ?? meter;
  meters.set(sessionId, merged);
  if (meters.size > 32) {
    const first = meters.keys().next().value;
    if (first && first !== sessionId) meters.delete(first);
  }
  return merged;
}

export const contextBus = {
  subscribe(fn: (s: ContextSignal) => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
  /** Latest meter recorded for a session (pushed from stream or fetched by ContextRing). */
  latest(sessionId: string | null): ContextMeter | null { return sessionId ? meters.get(sessionId) ?? null : null; },
  /** Store a fetched meter and notify subscribers (keeps RootMeta and ContextRing in sync). */
  set(sessionId: string, meter: ContextMeter): void {
    const merged = remember(sessionId, meter);
    send({ kind: "meter", sessionId, meter: merged });
  },
  /** A `context.usage` event's payload; anything that is not a meter is ignored. */
  push(sessionId: string, raw: unknown): void {
    const meter = asMeter(raw);
    if (!meter) return;
    const merged = remember(sessionId, meter);
    send({ kind: "meter", sessionId, meter: merged });
  },
  compacting(sessionId: string, on: boolean): void { send({ kind: "compacting", sessionId, on }); },
  refresh(sessionId: string): void { send({ kind: "refresh", sessionId }); },
};
