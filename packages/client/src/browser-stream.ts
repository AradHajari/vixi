// Keeps one live-browser SSE stream open and reconnects (docs/BROWSER-VIEW.md). The caller owns the abort signal;
// `watch()` is read on every (re)connect so frames are only requested for the tabs on screen.
import type { BrowserFrame, BrowserView } from "@hermes/protocol";
import { resilientStream, type KickSource } from "./resilient-stream";

export interface BrowserStreamClient {
  /** `onActivity`: any bytes arrived (events and keepalive comments), for the liveness watchdog. */
  browserStream(opts: { tabs?: string[]; signal?: AbortSignal; onView?: (v: BrowserView) => void; onFrame?: (f: BrowserFrame) => void; onActivity?: () => void }): Promise<void>;
}

export const RECONNECT_MIN_MS = 500;
export const RECONNECT_MAX_MS = 8000;

/**
 * Reconnects through the shared resilient stream (35 s liveness watchdog, jittered backoff, kicks on `online` / visible).
 * A stream that delivered something was healthy: it retries quickly. One that failed straight away backs off.
 */
export async function runBrowserStream(
  client: BrowserStreamClient,
  o: {
    watch: () => string[]; signal: AbortSignal; onView: (v: BrowserView) => void; onFrame: (f: BrowserFrame) => void;
    onState?: (s: "connected" | "reconnecting") => void; sleep?: (ms: number) => Promise<void>;
    kicks?: KickSource | null; silenceMs?: number; random?: () => number;
  },
): Promise<void> {
  const sleep = o.sleep;
  await resilientStream({
    signal: o.signal, minMs: RECONNECT_MIN_MS, maxMs: RECONNECT_MAX_MS,
    ...(o.kicks !== undefined ? { kicks: o.kicks } : {}), ...(o.silenceMs ? { silenceMs: o.silenceMs } : {}), ...(o.random ? { random: o.random } : {}),
    ...(sleep ? { sleep: (ms: number) => sleep(ms) } : {}),
    onState: (s) => { if (s !== "connecting") o.onState?.(s); },
    run: (c) => client.browserStream({
      tabs: o.watch(), signal: c.signal, onActivity: c.beat,
      onView: (v) => { c.beat(); c.got(); o.onView(v); }, onFrame: (f) => { c.beat(); c.got(); o.onFrame(f); },
    }),
  });
}
