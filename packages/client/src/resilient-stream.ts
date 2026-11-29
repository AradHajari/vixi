// One reconnecting stream loop for every long-lived stream of the app (a chat's journal, the live screens, the live
// browser): a liveness watchdog fed by any bytes (events and the server's `: keepalive` comments, sent every 15 s),
// reconnect after ~35 s of silence, jittered exponential backoff, Last-Event-ID resume where the endpoint supports it, and
// an immediate retry when the network comes back or the page becomes visible again (a laptop waking from sleep).
// No DOM or React Native imports: the kick source is injectable (browsers get `browserKicks` by default).
import { readSse, type SseEvent } from "./sse";

/** No bytes for this long (two missed keepalives and some slack) and the connection counts as dead. */
export const STREAM_SILENCE_MS = 35_000;
/** How long one connection may take to answer at all (the edge holds a request while Vixi wakes). */
export const STREAM_CONNECT_MS = 60_000;

export type StreamState = "connecting" | "connected" | "reconnecting";
export type StreamKick = "online" | "visible";
/** Subscribes `kick` to "the network is back" / "the app is in front again"; returns the unsubscribe. */
export type KickSource = (kick: (why: StreamKick) => void) => () => void;

/** Browser `online` and `visibilitychange` (a no-op where neither exists: React Native, tests, SSR). */
export const browserKicks: KickSource = (kick) => {
  const g = globalThis as unknown as {
    addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void;
    document?: { visibilityState?: string; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
  };
  const online = () => kick("online");
  const vis = () => { if (g.document?.visibilityState === "visible") kick("visible"); };
  try { g.addEventListener?.("online", online); g.document?.addEventListener?.("visibilitychange", vis); } catch { /* no events here */ }
  return () => { try { g.removeEventListener?.("online", online); g.document?.removeEventListener?.("visibilitychange", vis); } catch { /* ignore */ } };
};

/** One connection of the loop, as `run` sees it. */
export interface StreamConn {
  /** Aborts when this connection must end (the caller's signal, the watchdog, a kick, `reconnect`, `stop`). */
  signal: AbortSignal;
  /** 0 for the first connection. */
  attempt: number;
  /** Id of the last event seen on any earlier connection (send it as `Last-Event-ID`); undefined = from the start. */
  readonly lastEventId: string | undefined;
  setLastEventId(id: string | undefined): void;
  /** Bytes arrived: the connection is alive. The first call also reports "connected". */
  beat(): void;
  /** A real event arrived: the connection was healthy, so the next reconnect is quick again. */
  got(): void;
  /** End this connection and open a new one (`now`: without the backoff wait; default true). */
  reconnect(now?: boolean): void;
  /** End the whole loop (it resolves). */
  stop(): void;
}

export interface ResilientStreamOptions {
  /** One connection: resolves when the server closed it, rejects when it failed. Must honour `conn.signal`. */
  run: (conn: StreamConn) => Promise<void>;
  /** Ends the loop (it resolves). */
  signal: AbortSignal;
  onState?: (s: StreamState) => void;
  /** True = do not retry this error: the loop rejects with it (not this account's stream, no such route). */
  fatal?: (e: unknown) => boolean;
  /** After every connection that ended while the loop goes on. "stop" ends the loop, "now" reconnects without waiting. */
  after?: (r: { got: boolean; error: unknown; stalled: boolean }) => "stop" | "now" | void;
  /** Resume point of the first connection. */
  lastEventId?: string;
  silenceMs?: number;
  connectMs?: number;
  /** Backoff: `minMs` after a healthy connection, doubling per failure up to `maxMs`, each wait jittered ±25 %. */
  minMs?: number;
  maxMs?: number;
  /** null = no kicks; default `browserKicks`. */
  kicks?: KickSource | null;
  /** Tests. `signal` aborts when the wait should end early (a kick, or the loop ending). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((r) => {
    if (signal.aborted) return r();
    const done = () => { clearTimeout(t); signal.removeEventListener("abort", done); r(); };
    const t = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/** The wait before reconnect number `failures` (0 = right after a healthy connection). */
export function streamBackoff(failures: number, minMs: number, maxMs: number, random: () => number = Math.random): number {
  return Math.min(maxMs, minMs * 2 ** Math.min(Math.max(0, failures), 16)) * (0.75 + random() * 0.5);
}

/** A Retry-After floor is honoured up to this long (an edge holding a queued instance says 15-60 s). */
export const STREAM_RETRY_AFTER_MAX_MS = 60_000;

/** Milliseconds a 429/503 asked us to wait (`retryAfterMs` on the client's API error), else undefined. */
function retryAfterOf(e: unknown): number | undefined {
  const x = e as { status?: unknown; retryAfterMs?: unknown } | null;
  if (!x || typeof x !== "object" || (x.status !== 429 && x.status !== 503)) return undefined;
  return typeof x.retryAfterMs === "number" && Number.isFinite(x.retryAfterMs) && x.retryAfterMs > 0 ? x.retryAfterMs : undefined;
}

/** Keeps `run` connected until `signal` aborts, `stop()` is called or a fatal error ends it. */
export async function resilientStream(o: ResilientStreamOptions): Promise<void> {
  const now = o.now ?? Date.now;
  const random = o.random ?? Math.random;
  const sleep = o.sleep ?? defaultSleep;
  const silenceMs = o.silenceMs ?? STREAM_SILENCE_MS;
  const connectMs = o.connectMs ?? STREAM_CONNECT_MS;
  const minMs = o.minMs ?? 500;
  const maxMs = o.maxMs ?? 8000;
  let lastId = o.lastEventId;
  let failures = 0;
  let attempt = 0;
  let skips = 0;
  let stopped = false;
  let cur: { ac: AbortController; lastBeat: number; skip: boolean } | null = null;
  let waiting: AbortController | null = null;
  const kick = (why: StreamKick) => {
    if (waiting) { waiting.abort(); return; }
    if (!cur) return;
    // A connection that has been quiet since before the network changed (or the laptop slept) is most likely dead:
    // open a new one now instead of waiting for the watchdog. A lively one is left alone.
    if (now() - cur.lastBeat >= Math.min(silenceMs, why === "online" ? 2_000 : 20_000)) { cur.skip = true; cur.ac.abort(); }
  };
  const offKicks = o.kicks === null ? () => undefined : (o.kicks ?? browserKicks)(kick);
  try {
    while (!o.signal.aborted && !stopped) {
      const ac = new AbortController();
      const c = { ac, lastBeat: now(), skip: false, connected: false, got: false, stalled: false };
      cur = c;
      const onAbort = () => ac.abort();
      o.signal.addEventListener("abort", onAbort, { once: true });
      const dog = setInterval(() => {
        if (now() - c.lastBeat >= (c.connected ? silenceMs : connectMs)) { c.stalled = true; ac.abort(); }
      }, Math.max(5, Math.min(silenceMs, connectMs) / 5));
      if (attempt === 0) o.onState?.("connecting");
      let error: unknown;
      try {
        await o.run({
          signal: ac.signal, attempt,
          get lastEventId() { return lastId; },
          setLastEventId: (id) => { lastId = id; },
          beat: () => { c.lastBeat = now(); if (!c.connected) { c.connected = true; o.onState?.("connected"); } },
          got: () => { c.got = true; },
          reconnect: (immediately = true) => { c.skip = immediately; ac.abort(); },
          stop: () => { stopped = true; ac.abort(); },
        });
      } catch (e) { error = e ?? new Error("stream failed"); } finally {
        clearInterval(dog);
        o.signal.removeEventListener("abort", onAbort);
        cur = null;
      }
      attempt++;
      if (o.signal.aborted || stopped) return;
      if (error !== undefined && !ac.signal.aborted && o.fatal?.(error)) throw error;
      const next = o.after?.({ got: c.got, error, stalled: c.stalled });
      if (o.signal.aborted || next === "stop") return;
      o.onState?.("reconnecting");
      failures = c.got ? 0 : failures + 1;
      if (next === "now") continue;
      // An immediate reconnect is honoured twice in a row at most without anything arriving in between (never a hot loop).
      skips = c.skip && !c.stalled ? (c.got ? 1 : skips + 1) : 0;
      if (c.skip && !c.stalled && skips <= 2) continue;
      const wake = new AbortController();
      const onEnd = () => wake.abort();
      o.signal.addEventListener("abort", onEnd, { once: true });
      waiting = wake;
      // A 429/503 with Retry-After (the account waiting in the capacity line) sets a floor: reconnecting sooner only
      // re-triggers a wake upstream and gets the same answer.
      const floor = Math.min(STREAM_RETRY_AFTER_MAX_MS, retryAfterOf(error) ?? 0);
      try { await sleep(Math.max(floor, streamBackoff(failures, minMs, maxMs, random)), wake.signal); } finally {
        waiting = null;
        o.signal.removeEventListener("abort", onEnd);
      }
    }
  } finally { offKicks(); }
}

export interface ResilientSseOptions extends Omit<ResilientStreamOptions, "run"> {
  /** Opens one connection (send `conn.lastEventId` as `Last-Event-ID` where the endpoint resumes). */
  open: (conn: StreamConn) => Promise<Response>;
  onEvent: (e: SseEvent, conn: StreamConn) => void;
  /** Track event ids as the resume point (default true; false when the caller keeps its own cursor). */
  trackIds?: boolean;
}

/** `resilientStream` over an SSE response: keepalive comments and events both feed the watchdog. */
export function resilientSse(o: ResilientSseOptions): Promise<void> {
  const { open, onEvent, trackIds, ...rest } = o;
  return resilientStream({
    ...rest,
    run: async (c) => {
      const res = await open(c);
      c.beat();
      await readSse(res, (e) => {
        if (c.signal.aborted) return;
        if (trackIds !== false && e.id !== undefined && e.id !== "") c.setLastEventId(e.id);
        c.got();
        onEvent(e, c);
      }, c.signal, c.beat);
    },
  });
}
