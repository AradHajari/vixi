// Orchestrator shared constants, error classifiers, state mappers, latency tracking, and files tokens (BE-24).
import type { ActivitySnapshot, InstanceState, SubagentOpts } from "@hermes/protocol";
import { liveSubagents } from "@hermes/protocol";
import type { Ctx } from "../context";
import { instances } from "../db/schema";
import type { Env } from "../env";
import { hmac } from "../lib/crypto";
import { CHANNEL_PREFIX } from "../lib/events";

export type InstanceRow = typeof instances.$inferSelect;
/** The rest of an admitted wake (env with the LiteLLM key, the driver call), run after capLock is released. */
type StartWake = () => Promise<InstanceState>;
const settled = (s: InstanceState): StartWake => () => Promise.resolve(s);
type Base = Omit<Ctx, "orchestrator" | "processor" | "billing" | "edu">;
type QueueEntry = { id: string; userId: string; queuedAt: Date; paid: boolean };
/** The line in admission order plus when each running own instance becomes evictable (ms, ascending). */
type QueueSnapshot = { order: QueueEntry[]; evictable: number[] };

/**
 * Wakes nobody asked for right now: they must not refresh a place in line (`queue_seen_at` measures "is anyone still
 * waiting"). admitQueued retries the head every pass and a due cron retries every tick; refreshing on those kept a person
 * who left (or a deferred signup that never came back) first in line forever, and kept making room for them.
 */
const PASSIVE_WAKES = new Set(["system:queue", "system:scheduler", "system:runner-prewake"]);
/** Automation runs (services/automations/run.ts) wake with this ACTIVE actor: a due one-shot must not wait in the passive queue. */
export const AUTOMATION_WAKE_ACTOR = "system:automation";
/** Wake actor of a retry after a transient driver error (the reaper, or the person's next GET of their instance). */
export const RETRY_WAKE_ACTOR = "system:retry";

/**
 * A driver error worth retrying: the docker proxy restarting for a few seconds (a deploy) answers "fetch failed" /
 * ECONNREFUSED / a 5xx. Before, a signup or wake in that window left the row `error` until someone intervened.
 */
export function isTransientDriverError(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 500) return true;
  const cause = (err as { cause?: { code?: string; message?: string } } | null)?.cause;
  const text = `${err instanceof Error ? err.message : String(err)} ${cause?.code ?? ""} ${cause?.message ?? ""}`;
  return /fetch failed|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|other side closed|UND_ERR|: 5\d\d\b/i.test(text);
}

/** The same test on a stored row error ("wake: fetch failed"). */
export function isTransientErrorText(error: string | null | undefined): boolean {
  return !!error && /^(provision|wake): /.test(error) && isTransientDriverError(new Error(error.replace(/^(provision|wake): /, "")));
}

/** Backoff between attempts of one driver call (exported so tests can shorten it). */
export const TRANSIENT_RETRY_MS = [1000, 3000];

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (err) {
      if (i >= TRANSIENT_RETRY_MS.length || !isTransientDriverError(err)) throw err;
      await new Promise((r) => setTimeout(r, TRANSIENT_RETRY_MS[i]));
    }
  }
}

/**
 * A row `waking` this long with its service still at 0 replicas and no start in flight in this process lost its start
 * (control restarted between marking it and the driver call): the next wake, or the scheduler's recoverLostWakes, starts
 * it again. Longer than any start phase (env + driver with retries) and an overlapping rolling update.
 */
export const LOST_WAKE_AFTER_MS = 60_000;

/** A row left in `error` by a transient driver error is retried at most this often (reaper pass or the person's GET). */
export const TRANSIENT_RETRY_AFTER_MS = 30_000;

/**
 * A restored wake (hibernate tier) still `waking` this long after HIBERNATE_RESTORE_DEADLINE_MS, with its container
 * running and no watchdog for it in this process, lost that watchdog (control restarted): lostWake boots it again.
 */
export const RESTORE_WATCH_MARGIN_MS = 15_000;
/**
 * After a tunnel-down report the driver is asked again at these delays (ms) when it does not restart a crashed instance
 * (driver.stopAfterExit: the container driver). The edge sees the tunnel drop a few ms before Docker records the exit, so
 * the report's own check still says `running`; without a re-check the row said `running` for WAKING_TIMEOUT_MS (5 min,
 * the reaper) and the person's wakes did nothing. Mutable for tests.
 */
export const TUNNEL_DOWN_RECHECK_MS = [2_000, 15_000];
/** How long the Redis marker of a restore outlives its deadline (lostWake only acts on a marker of the same wake). */
const RESTORE_MARKER_TTL_MS = 10 * 60_000;
const restoreMarker = (instanceId: string) => `${CHANNEL_PREFIX}:restore-watch:${instanceId}`;
/** Where a person admitted from the line stood (queuedAt, queueSeenAt), kept for a lost wake that is refused when restarted. */
const ADMITTED_PLACE_TTL_MS = 10 * 60_000;
const placeKey = (userId: string) => `${CHANNEL_PREFIX}:queue-admitted:${userId}`;

/**
 * Sleeps that may hibernate (HIBERNATE_ENABLED + a driver that can, docs/runbooks/hibernate.md): idle, make-room and a
 * person's or operator's plain sleep. Never a restart (it must boot), a kill switch, a computer taking over (it needs the
 * stop's state upload), a disk-quota or stale-image sleep, or an account going away.
 */
export const HIBERNATE_REASONS = new Set(["stale", "make_room", "user", "admin"]);

/**
 * Whether a sleep for `reason` hibernates (gVisor checkpoint: every process, parked swarm helpers included, lives on in
 * the snapshot) instead of a plain stop (SIGTERM ends them; the next boot marks the helpers interrupted). Only the
 * container driver can checkpoint. The one rule for what beginSleep asks driver.stop and for whether parked helpers
 * may let the instance sleep (busyReasons, the reaper's and make-room's idleKnobs), so the two never disagree.
 */
export function sleepHibernates(e: Pick<Env, "HIBERNATE_ENABLED" | "INSTANCE_DRIVER">, reason: string | null | undefined): boolean {
  return e.HIBERNATE_ENABLED && e.INSTANCE_DRIVER === "container" && HIBERNATE_REASONS.has(reason ?? "");
}

/** p50/p95 of the last 200 wake-to-ready times per wake kind (restore / cold), for the admin capacity report. */
const readySamples: Record<string, number[]> = {};
export function readyLatency(): Record<string, { n: number; p50: number; p95: number }> {
  return Object.fromEntries(Object.entries(readySamples).map(([k, a]) => {
    const s = [...a].sort((x, y) => x - y);
    const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
    return [k, { n: s.length, p50: q(0.5), p95: q(0.95) }];
  }));
}

/** Sleep reasons that mean "stop what you were doing": the person (routes/account.ts) or their org's kill switch (kill.ts). */
const NO_RESUME_AFTER = new Set(["user", "org kill switch"]);
/** A computer that dropped its tunnel keeps the instance this long (reconnect, replaced tunnel) before the cloud takes over. */
export const RUNNER_GRACE_MS = 15_000;
/** A fresh claim holds the lease this long before its first heartbeat: the node imports the checkpoint (6-26 s), boots,
 *  spawns and only then starts heartbeating. With only RUNNER_GRACE_MS any wake in that window took the runner back. */
export const RUNNER_CLAIM_LEASE_MS = 90_000;
/** Heartbeats stop extending the lease once the tunnel has been down this long for this gen (warm-up or reconnect). */
export const RUNNER_OFFLINE_MAX_MS = 3 * 60_000;
/** admitQueued's boot stagger counts starts younger than this (a cold wake takes 30-60 s; a stuck one is not a boot). */
const STAGGER_BOOT_WINDOW_MS = 2 * 60_000;
/** A wake held during a drain for a computer's claim is served by the cloud after all if no computer claimed by then. */
export const RUNNER_CLAIM_FALLBACK_MS = 30_000;
/** After the cloud was put to sleep for a computer's claim, wakes from anyone else (a phone or browser polling "wake" every
 *  ~10 s) are held this long instead of starting the cloud again. Without it a second app woke the container, the claim put
 *  it back to sleep, and the pair looped (every app stuck on "Waking Vixi") until the claim happened to win a race. */
export const RUNNER_CLAIM_HOLD_MS = RUNNER_CLAIM_FALLBACK_MS + 15_000;
/** The edge echoes the tunnel's instance id back in its up/down reports; a computer's tunnel is told apart by this prefix. */
export const RUNNER_TUNNEL_PREFIX = "runner:";
export const shortUserId = (userId: string) => userId.replace(/-/g, "").slice(0, 12);

export function instanceState(row: InstanceRow | undefined | null): InstanceState {
  if (!row) return { status: "provisioning", lastActiveAt: null, wokeAt: null, image: null, node: null };
  return {
    // A computer running the agent (services/runner.ts) is the instance for every client while its tunnel is up.
    status: row.runnerKind === "device" && row.runnerOnline ? "running" : row.status,
    lastActiveAt: row.lastActiveAt?.toISOString() ?? null,
    wokeAt: row.wokeAt?.toISOString() ?? null,
    image: row.image,
    node: row.node,
    ...(row.runnerKind === "device" ? { runner: "device" as const } : {}),
  };
}

/**
 * Counts in the last snapshot that block a non-forced user sleep. Parked swarm helpers count unless `parkedMaySleep`
 * (the sleep hibernates, sleepHibernates): a plain stop ends their threads, a checkpoint keeps them.
 */
export function busyReasons(s: ActivitySnapshot | null, opts: SubagentOpts = {}): string[] {
  if (!s) return [];
  const r: string[] = [];
  if (s.activeRuns > 0) r.push("active_runs");
  if (liveSubagents(s, opts) > 0) r.push("active_subagents");
  if (s.backgroundProcesses > 0) r.push("background_processes");
  if (s.kanbanRunning > 0) r.push("kanban_running");
  if (s.browserBusy) r.push("browser_busy");
  if (s.voiceOpen) r.push("voice_open");
  return r;
}

class AccountGoneError extends Error { constructor() { super("account deleted during start"); } }

/** The instance's files-service credential (python/hermes_files server.authenticate): `v1.<instanceId>.<hmac>`, so a
 * tenant can only ever act as itself on the shared sidecar. The root is per environment; the sidecar accepts each. */
export const filesRoot = (e: Ctx["env"]) => e.FILES_TOKEN_SECRET ?? hmac(e.VAULT_MASTER_KEY, "vixi-files-service");
export const filesToken = (e: Ctx["env"], instanceId: string) => `v1.${instanceId}.${hmac(filesRoot(e), `files:${instanceId}`)}`;
/** A computer running the agent reaches the files service through control (routes/runner.ts `/v1/runner/files/v1/run`)
 *  with this: scoped to the files proxy and to one runner generation, so a takeover (gen bump) revokes it. */
export const runnerFilesToken = (e: Ctx["env"], instanceId: string, gen: number) => `rf1.${instanceId}.${gen}.${hmac(filesRoot(e), `runner-files:${instanceId}:${gen}`)}`;

export const PASSIVE_WAKES_SET = PASSIVE_WAKES;
export const NO_RESUME_AFTER_SET = NO_RESUME_AFTER;
export {
  ADMITTED_PLACE_TTL_MS,
  RESTORE_MARKER_TTL_MS,
  STAGGER_BOOT_WINDOW_MS,
  AccountGoneError,
  placeKey,
  readySamples,
  restoreMarker,
  settled,
  withRetry,
};
export type { Base, QueueEntry, QueueSnapshot, StartWake };
