// Offline queue (pure): messages typed with no signal are kept and sent when the connection is back.
// Rules that keep it safe:
//  - an entry has a stable client id (also sent as the Idempotency-Key), and is removed only once the server took it;
//  - only one entry per chat is in flight, oldest first, so a conversation never reorders;
//  - a message that may have reached the server before the link dropped is checked against the chat's transcript
//    before it is sent again (`alreadyDelivered`), so it never double-sends;
//  - a message the server refused stays visible as "Not sent" with Retry / Delete, and blocks later ones in that chat.
import type { FileInfo } from "@hermes/client";
import { backoffMs } from "./network";

export type OutboxState = "queued" | "sending" | "failed";
export type OutboxFile = FileInfo & { local?: string };
export interface OutboxEntry {
  /** Stable client message id; doubles as the Idempotency-Key and the local turn id. */
  id: string;
  /** null = a new chat (the session is created when the first message goes out). */
  sessionId: string | null;
  text: string;
  files?: OutboxFile[];
  metadata?: Record<string, unknown>;
  createdAt: number;
  attempts: number;
  /** Earliest time (ms) the next automatic try may start. */
  nextAt: number;
  state: OutboxState;
  /** The last try may have reached the server (the link dropped before any reply): check the transcript first. */
  maybeDelivered?: boolean;
  lastError?: string;
}

export const MAX_QUEUED = 50;
/** Entries older than this are dropped on load (stale intent: a message from two weeks ago should not suddenly send). */
export const MAX_AGE_MS = 14 * 86_400_000;

export function newEntry(p: { id: string; sessionId: string | null; text: string; files?: OutboxFile[]; metadata?: Record<string, unknown>; now?: number; maybeDelivered?: boolean }): OutboxEntry {
  const now = p.now ?? Date.now();
  return {
    id: p.id, sessionId: p.sessionId, text: p.text, ...(p.files?.length ? { files: p.files } : {}),
    ...(p.metadata && Object.keys(p.metadata).length ? { metadata: p.metadata } : {}),
    createdAt: now, attempts: 0, nextAt: now, state: "queued", ...(p.maybeDelivered ? { maybeDelivered: true } : {}),
  };
}

/** Adds an entry. A second enqueue with the same id (double tap, retry of the same tap) changes nothing. */
export function enqueue(q: OutboxEntry[], e: OutboxEntry): OutboxEntry[] {
  if (q.some((x) => x.id === e.id)) return q;
  const next = [...q, e];
  return next.length > MAX_QUEUED ? next.slice(next.length - MAX_QUEUED) : next;
}

export const forSession = (q: OutboxEntry[], sessionId: string | null) => q.filter((e) => e.sessionId === sessionId).sort((a, b) => a.createdAt - b.createdAt);

/** The entry to send next in a chat, or null: the oldest one, only if it is waiting and its backoff has passed. */
export function nextDue(q: OutboxEntry[], sessionId: string | null, now: number): OutboxEntry | null {
  const first = forSession(q, sessionId)[0];
  return first && first.state === "queued" && first.nextAt <= now ? first : null;
}

/** The earlier "Not sent" message in this entry's chat that holds it back, or null. New sends queue behind it, in order. */
export function blockedBy(q: OutboxEntry[], id: string): OutboxEntry | null {
  const e = q.find((x) => x.id === id);
  if (!e) return null;
  const list = forSession(q, e.sessionId);
  const i = list.findIndex((x) => x.id === id);
  return list.slice(0, Math.max(0, i)).find((x) => x.state === "failed") ?? null;
}

/** When the next automatic try for a chat is due (ms), or null when nothing is waiting on a timer. */
export function nextDueAt(q: OutboxEntry[], sessionId: string | null): number | null {
  const first = forSession(q, sessionId)[0];
  return first && first.state === "queued" ? first.nextAt : null;
}

/** Marks an entry as in flight. Returns the same queue if it is not claimable (already sending, gone, or not first in its chat). */
export function claim(q: OutboxEntry[], id: string, now: number, opts: { force?: boolean } = {}): OutboxEntry[] {
  const e = q.find((x) => x.id === id);
  if (!e || e.state === "sending") return q;
  const first = forSession(q, e.sessionId)[0];
  if (first?.id !== id) return q;
  if (e.state === "queued" && e.nextAt > now && !opts.force) return q;
  return q.map((x) => (x.id === id ? { ...x, state: "sending" as const, attempts: x.attempts + 1 } : x));
}

/** A try finished without the server accepting it. Network trouble keeps it queued (with backoff); anything else marks it failed. */
export function release(q: OutboxEntry[], id: string, r: { network: boolean; error?: string; now: number; maybeDelivered?: boolean; jitter?: number }): OutboxEntry[] {
  return q.map((x) => {
    if (x.id !== id) return x;
    const maybe = r.maybeDelivered || x.maybeDelivered ? { maybeDelivered: true } : {};
    return r.network
      ? { ...x, ...maybe, state: "queued" as const, nextAt: r.now + backoffMs(x.attempts, r.jitter), lastError: r.error }
      : { ...x, ...maybe, state: "failed" as const, lastError: r.error };
  });
}

/** A new chat's session now exists: later tries must use it (never create a second session). */
export const rebind = (q: OutboxEntry[], id: string, sessionId: string) => q.map((x) => (x.id === id && x.sessionId !== sessionId ? { ...x, sessionId } : x));

/** The server took the message: remove it. */
export const complete = (q: OutboxEntry[], id: string) => q.filter((x) => x.id !== id);
/** The user deleted it. */
export const discard = complete;
/** The user tapped Retry on a failed entry (or "send now" on a waiting one). */
export const retryNow = (q: OutboxEntry[], id: string, now: number) => q.map((x) => (x.id === id && x.state !== "sending" ? { ...x, state: "queued" as const, nextAt: now, lastError: undefined } : x));
/** Back online: waiting entries may go right away (failed ones stay until the user acts). */
export const wake = (q: OutboxEntry[], now: number) => q.map((x) => (x.state === "queued" ? { ...x, nextAt: Math.min(x.nextAt, now) } : x));

/** After an app restart nothing is in flight: an entry left "sending" may or may not have reached the server. */
export function recover(q: OutboxEntry[], now: number): OutboxEntry[] {
  return q.filter((e) => now - e.createdAt <= MAX_AGE_MS).map((e) => (e.state === "sending" ? { ...e, state: "queued" as const, nextAt: now, maybeDelivered: true } : e));
}

/**
 * True when the chat transcript already holds this message: same text from the user at or after the time it was typed.
 * Used before re-sending an entry whose last try may have reached the server.
 */
export function alreadyDelivered(e: Pick<OutboxEntry, "text" | "createdAt">, messages: Array<{ role: string; text: string; at: number }>, slackMs = 5_000): boolean {
  const want = norm(e.text);
  // An attachment-only message has no text to compare: never treat it as delivered by text alone (the Idempotency-Key still protects it).
  if (!want) return false;
  return messages.some((m) => m.role === "user" && m.at >= e.createdAt - slackMs && norm(m.text) === want);
}
const norm = (s: string) => s.replace(/^\[voice\]\s*/i, "").replace(/\s+/g, " ").trim();

/** Reads a stored queue defensively (older/corrupt values yield an empty or shorter queue, never a crash). */
export function parseQueue(raw: unknown): OutboxEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: OutboxEntry[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.text !== "string" || typeof o.createdAt !== "number") continue;
    if (o.sessionId !== null && typeof o.sessionId !== "string") continue;
    out.push({
      id: o.id, sessionId: o.sessionId as string | null, text: o.text,
      ...(Array.isArray(o.files) ? { files: o.files as OutboxFile[] } : {}),
      ...(o.metadata && typeof o.metadata === "object" ? { metadata: o.metadata as Record<string, unknown> } : {}),
      createdAt: o.createdAt, attempts: typeof o.attempts === "number" ? o.attempts : 0, nextAt: typeof o.nextAt === "number" ? o.nextAt : o.createdAt,
      state: o.state === "failed" || o.state === "sending" ? o.state : "queued",
      ...(o.maybeDelivered ? { maybeDelivered: true } : {}), ...(typeof o.lastError === "string" ? { lastError: o.lastError } : {}),
    });
  }
  return out;
}

// ---------------- drafts: what you typed and did not send ----------------

/** A file already uploaded for a draft (the server's FileInfo, without the local preview URI). */
export type DraftFile = Pick<FileInfo, "id" | "name" | "mime" | "size" | "kind"> & Partial<Omit<FileInfo, "id" | "name" | "mime" | "size" | "kind">>;
export interface Draft { text: string; at: number; files?: DraftFile[] }
export type Drafts = Record<string, Draft>;
export const DRAFT_MAX_CHARS = 20_000;
export const DRAFT_MAX_AGE_MS = 14 * 86_400_000;
export const draftKey = (sessionId: string | null | undefined) => sessionId || "new";

const isDraftFile = (f: unknown): f is DraftFile => {
  const x = f as Partial<DraftFile> | null;
  return !!x && typeof x.id === "string" && !!x.id && typeof x.name === "string" && typeof x.mime === "string" && typeof x.size === "number" && typeof x.kind === "string";
};
const sameFiles = (a: DraftFile[] = [], b: DraftFile[] = []) => a.length === b.length && a.every((f, i) => f.id === b[i]!.id);

/**
 * Sets (or, when there is no text and no file, clears) one draft. `files` = the uploaded attachments; undefined keeps the
 * stored ones (a text-only save). Returns the same object when nothing changed.
 */
export function setDraft(d: Drafts, key: string, text: string, now: number, files?: DraftFile[]): Drafts {
  const keep = (files ?? d[key]?.files ?? []).filter(isDraftFile).map(({ local: _l, ...f }: DraftFile & { local?: string }) => f);
  if (!text.trim() && !keep.length) {
    if (!(key in d)) return d;
    const { [key]: _gone, ...rest } = d;
    return rest;
  }
  const t = text.slice(0, DRAFT_MAX_CHARS);
  if (d[key]?.text === t && sameFiles(d[key]?.files, keep)) return d;
  return { ...d, [key]: { text: t, at: now, ...(keep.length ? { files: keep } : {}) } };
}
export const getDraft = (d: Drafts, key: string, now: number): string => {
  const x = d[key];
  return x && now - x.at <= DRAFT_MAX_AGE_MS ? x.text : "";
};
/** The uploaded files kept with a draft (restored as done chips). */
export const getDraftFiles = (d: Drafts, key: string, now: number): DraftFile[] => {
  const x = d[key];
  return x && now - x.at <= DRAFT_MAX_AGE_MS ? x.files ?? [] : [];
};
export function parseDrafts(raw: unknown, now: number): Drafts {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Drafts = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const x = v as Partial<Draft> | null;
    if (!x || typeof x.text !== "string" || typeof x.at !== "number" || now - x.at > DRAFT_MAX_AGE_MS) continue;
    const files = Array.isArray(x.files) ? x.files.filter(isDraftFile) : [];
    if (x.text.trim() || files.length) out[k] = { text: x.text.slice(0, DRAFT_MAX_CHARS), at: x.at, ...(files.length ? { files } : {}) };
  }
  return out;
}
