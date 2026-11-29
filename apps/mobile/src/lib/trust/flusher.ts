// App-level offline-queue flusher (pure; the wiring lives in flusherService.ts).
// The per-chat hook (useChat) sends queued messages for the chat that is open. This sends the rest: any chat that has
// no screen mounted, in order, one at a time per chat, idempotently (the entry id is the Idempotency-Key and a message
// that may already have reached the server is looked for in the transcript first).
import { HermesApiError } from "@hermes/client";
import { runActiveId } from "../liveSessions";
import { isNetworkError } from "./network";
import { alreadyDelivered, nextDue, type OutboxEntry } from "./outbox";

/** Server answers worth trying again later (also used by the per-chat hook). */
/** The instance is waking or this account is in line for capacity (429/503 instance_unavailable, instance_asleep): the message must be kept, never shown as a failure (QA-028). */
export const isWaking = (e: unknown) => e instanceof HermesApiError && (e.code === "instance_unavailable" || e.code === "instance_asleep");
export const transient = (e: unknown) => isNetworkError(e) || (e instanceof HermesApiError && (e.status >= 500 || e.status === 429 || e.status === 408));

export interface TranscriptMsg { role: string; text: string; at: number }
export interface FlushDeps {
  now: () => number;
  online: () => boolean;
  signedIn: () => boolean;
  queue: () => OutboxEntry[];
  /** A chat screen for this session (null = new-chat screen) is mounted: it owns the sends. */
  mounted: (sessionId: string | null) => boolean;
  claim: (id: string) => OutboxEntry | null;
  complete: (id: string) => void;
  release: (id: string, r: { network: boolean; error?: string; now: number; maybeDelivered?: boolean; jitter?: number }) => void;
  rebind: (id: string, sessionId: string) => void;
  createSession: (title: string) => Promise<string>;
  userMessages: (sessionId: string) => Promise<TranscriptMsg[]>;
  /** Sends and waits for the answer to finish. `onEvent` is called once the server starts replying. */
  chat: (sessionId: string, e: OutboxEntry, onEvent: () => void) => Promise<void>;
  markOffline: () => void;
  markOnline: () => void;
  onSent?: () => void;
  title: (text: string) => string;
}

let running = false;
/** Sends everything due that no open chat owns. Returns how many messages were delivered. Safe to call often. */
export async function flushOutbox(d: FlushDeps): Promise<number> {
  if (running) return 0;
  running = true;
  let sent = 0;
  try {
    // Re-evaluate after each send: one message per chat per pass, but chats are independent.
    for (let guard = 0; guard < 200; guard++) {
      if (!d.online() || !d.signedIn()) break;
      const q = d.queue();
      const ids = [...new Set(q.map((e) => e.sessionId))].filter((s) => !d.mounted(s));
      const due = ids.map((s) => nextDue(q, s, d.now())).filter((e): e is OutboxEntry => !!e).sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!due) break;
      const mine = d.claim(due.id);
      if (!mine) break;
      if (await sendOne(d, mine)) sent++;
    }
  } finally { running = false; }
  return sent;
}

async function sendOne(d: FlushDeps, e: OutboxEntry): Promise<boolean> {
  let sid = e.sessionId;
  let gotEvent = false;
  try {
    if (e.maybeDelivered && sid) {
      try {
        if (alreadyDelivered(e, await d.userMessages(sid))) { d.complete(e.id); d.onSent?.(); return true; }
      } catch (err) {
        if (transient(err)) throw err;
      }
    }
    if (!sid) {
      sid = await d.createSession(d.title(e.text || e.files?.[0]?.name || ""));
      d.rebind(e.id, sid);
    }
    await d.chat(sid, e, () => { gotEvent = true; });
    d.markOnline();
    d.complete(e.id);
    d.onSent?.();
    return true;
  } catch (err) {
    const duplicate = err instanceof HermesApiError && err.status === 409 && err.code === "duplicate_message";
    if (duplicate || gotEvent) { d.complete(e.id); d.onSent?.(); return true; }
    // Another device's run is live on this chat (409 run_active): nothing was refused, it goes out when that run ends.
    if (runActiveId(err) !== undefined) { d.release(e.id, { network: true, error: "Waiting for the current run to finish", now: d.now(), jitter: Math.random() }); return false; }
    if (transient(err)) {
      if (isNetworkError(err)) d.markOffline();
      d.release(e.id, { network: true, error: msg(err), now: d.now(), maybeDelivered: true, jitter: Math.random() });
    } else d.release(e.id, { network: false, error: msg(err), now: d.now() });
    return false;
  }
}
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
