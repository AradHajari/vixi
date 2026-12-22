// oxlint-disable effecttsgo/global-timers -- standalone module with no Effect runtime, like the package's CLI and core
import type { CliEmbedder } from "../cli/embedder.ts";
import { consolidateDaily } from "../cli/upkeep.ts";
import type { MemoryStore } from "../core/store.ts";
import { claimLease, readLease, releaseLease, type DaemonLease } from "./lease.ts";
import { watchOnce } from "./watcher.ts";

export const POLL_MS = 30_000;
/** Three missed polls. A sleeping laptop also gets here, so each poll re-checks its lease. */
export const staleAfter = (pollMs: number) => Math.max(90_000, pollMs * 3);

export interface DaemonOptions {
  readonly store: MemoryStore;
  readonly home: string;
  readonly signal: AbortSignal;
  readonly embedder?: CliEmbedder | undefined;
  readonly pollMs?: number | undefined;
  readonly quietMs?: number | undefined;
  readonly log: (message: string) => void;
  /** Called after each poll. */
  readonly onPoll?: (() => void) | undefined;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/** Polls until aborted. Resolves `false` at once when another daemon already runs. */
export const runDaemon = async (options: DaemonOptions): Promise<boolean> => {
  const { store, signal, log } = options;
  const pollMs = options.pollMs ?? POLL_MS;
  const startedAt = store.now();
  const lease = (): DaemonLease => ({ pid: process.pid, startedAt, heartbeat: store.now() });
  const claim = () => claimLease(store.db, lease(), staleAfter(pollMs));
  if (!claim()) {
    log(`already running (pid ${readLease(store.db)?.pid ?? "unknown"})`);
    return false;
  }
  try {
    while (!signal.aborted) {
      try {
        if (!claim()) {
          log("another daemon took over; stopping");
          return true;
        }
        const { files, added } = await watchOnce({ ...options, onError: log });
        if (added > 0) log(`${added} new for review from ${files} chat${files === 1 ? "" : "s"}`);
        if (consolidateDaily(store) !== null) log("consolidated");
        await options.embedder?.backfill(store);
      } catch (error) {
        // A locked database or a vanished file must not end the daemon; the next poll retries.
        log(error instanceof Error ? error.message : String(error));
      }
      options.onPoll?.();
      await pause(pollMs, signal);
    }
    return true;
  } finally {
    releaseLease(store.db, lease());
  }
};
