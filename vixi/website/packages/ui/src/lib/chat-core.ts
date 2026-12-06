// Pure helpers for the chat core (chat.tsx / sidebar.tsx), kept out of the components so they are unit tested.
import { HermesApiError } from "@hermes/client";

/** Longest chat title the server accepts. */
export const MAX_TITLE = 100;

/**
 * A send that failed because the instance is not ready: 429 `instance_unavailable` (waiting in line for capacity) or
 * 503 `instance_unavailable` / `instance_asleep` (still waking). Never an error card: the message is kept and sent
 * once the instance answers (QA-028). Null for every other error.
 */
export function wakeState(e: unknown): "queued" | "waking" | null {
  if (!(e instanceof HermesApiError)) return null;
  if (e.code === "instance_unavailable") return e.status === 429 ? "queued" : "waking";
  if (e.code === "instance_asleep") return "waking";
  return null;
}

/** Delay before the next automatic send of a parked message: 3 s, 5 s, then every 8 s. */
export function wakeRetryMs(attempt: number): number { return attempt <= 0 ? 3000 : attempt === 1 ? 5000 : 8000; }

/** How long a read of the chat waits for Vixi to wake (a Mac runner reconnects within ~20 s, a cloud wake ~45 s) before the calm error. */
export const WAKE_PATIENCE_MS = 120_000;

/** Wait before try number `attempt` of a read that met "not up yet": the server's Retry-After (capped at 15 s), never faster than `wakeRetryMs`. */
export function wakeReadDelayMs(attempt: number, e?: unknown): number {
  const ra = e instanceof HermesApiError && typeof e.retryAfterMs === "number" ? Math.min(15_000, e.retryAfterMs) : 0;
  return Math.max(ra, Math.min(wakeRetryMs(attempt), 5000));
}

/**
 * Runs a read of the instance; while it answers "not up yet" (503/429 `instance_unavailable`, `instance_asleep`: Vixi is
 * waking, its runner is reconnecting, or it is in line) the read is tried again with backoff for up to `patienceMs`.
 * `onWaiting` fires once, at the first such answer (the view shows "Waking Vixi…"). Any other error, `stop()` true, or
 * running out of patience throws the last error (the calm "Try again" error).
 */
export async function retryWhileWaking<T>(read: () => Promise<T>, o: { stop?: () => boolean; onWaiting?: () => void; patienceMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}): Promise<T> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const t0 = now();
  for (let i = 0; ; i++) {
    try { return await read(); } catch (e) {
      if (!wakeState(e) || o.stop?.() || now() - t0 >= (o.patienceMs ?? WAKE_PATIENCE_MS)) throw e;
      if (i === 0) o.onWaiting?.();
      await sleep(wakeReadDelayMs(i, e));
      if (o.stop?.()) throw e;
    }
  }
}

/** Why a rename failed, in the user's terms: never the server's text (it names internal session ids). */
export function renameFailure(e: unknown): "taken" | "tooLong" | "failed" {
  const m = e instanceof Error ? e.message : "";
  if (/already in use|already exists|duplicate/i.test(m)) return "taken";
  if (/too long|max \d+/i.test(m)) return "tooLong";
  return "failed";
}

/** One page of history in front of the latest page. Rows already present (the live list moved on) are dropped. */
export function prependRows<T extends { id?: number | string }>(older: T[], current: T[]): T[] {
  const have = new Set(current.map((r) => r.id).filter((x) => x !== undefined));
  return [...older.filter((r) => r.id === undefined || !have.has(r.id)), ...current];
}

/** Stored rows a chat opens with, and per older page (the newest first; a turn with many steps is many rows). */
export const PAGE_ROWS = 200;
/** Turns drawn when a chat opens (a turn = your message and its reply). */
export const TURNS = 30;
/** Turns added each time the top comes near (small steps: each draws in one short frame). */
export const TURNS_MORE = 10;
/** Index of the first message to draw so the newest `turns` turns show (team notes are not turns). */
export function turnStart(ms: readonly { role: string; teamNote?: boolean }[], turns: number): number {
  let n = 0;
  for (let i = ms.length - 1; i >= 0; i--) if (ms[i].role === "user" && !ms[i].teamNote && ++n >= turns) return i;
  return 0;
}
/**
 * The newest page read again over the rows loaded so far: rows in front of the page's first row stay (older pages read
 * before), the page replaces the rest (a turn ended, a rewind cut the tail). null when they do not meet (the chat moved
 * on by more than a page, or a rewind went past it): the caller starts over from the page.
 */
export function overLatest<T extends { id?: number | string }>(loaded: readonly T[], page: readonly T[], more: boolean): T[] | null {
  if (!loaded.length || !page.length || !more) return [...page];
  const first = page[0].id;
  const at = first === undefined ? -1 : loaded.findIndex((r) => r.id === first);
  return at < 0 ? null : [...loaded.slice(0, at), ...page];
}
/** What another device added: the stored newest page holds more of your messages than the same stretch on screen. */
export function storedAhead<T extends { id: string; role: string }>(stored: readonly T[], shown: readonly T[]): boolean {
  const users = stored.filter((m) => m.role === "user");
  const at = users.length ? shown.findIndex((m) => m.id === users[0].id) : -1;
  return users.length > (at < 0 ? shown : shown.slice(at)).filter((m) => m.role === "user").length;
}

/** Bubbles drawn at once. Older ones are one click away; a thread of 500 messages is ~9k DOM nodes (QA-037). */
export const WINDOW = 120;
/** Index of the first message to draw when the newest `shown` of `total` are drawn. */
export function windowStart(total: number, shown: number): number { return Math.max(0, total - Math.max(WINDOW, shown)); }

/**
 * Stop a run the instance may not have active yet: retry (409 -> false) up to `tries` times, one `gap` ms apart, but ONLY
 * for the run id it was issued for, and only while no other turn has started in this chat (`otherTurn()`): a follow-up
 * turn (Send now) must never be hit by a late retry of the old run's stop.
 */
export async function stopWithRetry(stop: (runId: string) => Promise<boolean>, runId: string, otherTurn: () => boolean, tries = 6, gap = 1000, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<number> {
  let calls = 0;
  for (let i = 0; i < tries; i++) {
    if (otherTurn()) return calls;
    calls++;
    try { if (await stop(runId)) return calls; } catch { return calls; }
    await wait(gap);
  }
  return calls;
}

export { waitRunsEnded } from "@hermes/client";
