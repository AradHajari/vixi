// Admission rule for waking/provisioning an instance on worker(s) shared by every environment (production + staging).
//
// Memory is the real limit. The driver reports what every placed task reserves cluster-wide; instance ids are random
// UUIDs per environment database, so "ours" is exactly the holders whose id is a row in our `instances` table.
// - Production runs with CAPACITY_YIELD_BYTES=0 and no own budget: it may use the whole worker minus headroom.
// - Staging runs with CAPACITY_YIELD_BYTES=<prod reserve> and CAPACITY_ENV_MAX_BYTES=<staging budget>: it stops admitting
//   while free worker memory is at or below the reserve, so production always has that much above whatever staging holds.
// The decision is pure (admitDecision) so the rule is tested without Docker or Postgres (test/capacity.test.ts).
import { readFile } from "node:fs/promises";
import { inArray } from "drizzle-orm";
import type { Ctx } from "../context";
import type { Env } from "../env";
import { instances } from "../db/schema";

export interface ClusterView {
  /** Worker RAM (driver capacity()). */
  totalBytes: number;
  /** Every placed task, all environments. */
  reservedBytes: number;
  /** Holders whose instanceId is one of OUR instances rows. */
  ownReservedBytes: number;
  /** Admitted here (< 2 min, waking/provisioning) but not yet in the holder list. */
  unplacedOwn: number;
}

export type CapacityEnv = Pick<Env, "MAX_AWAKE_INSTANCES" | "PRIORITY_WAKE_RESERVE" | "WORKER_MEMORY_HEADROOM_BYTES" | "CAPACITY_ENV_MAX_BYTES" | "CAPACITY_YIELD_BYTES">;

export interface AdmitInput {
  /** null = the driver can't tell (count-only fallback). */
  view: ClusterView | null;
  /** This environment's rows running|waking|provisioning|draining, except the candidate. */
  ownAwake: number;
  /** INSTANCE_MEMORY_RESERVE_BYTES. */
  need: number;
  /** Paid plan. */
  priority: boolean;
  env: CapacityEnv;
  /** The box's live MemAvailable (bytes), null/undefined = unknown or the floor is off. */
  available?: number | null;
  /** ADMIT_MIN_AVAILABLE_BYTES: below this plus `need` nothing starts, whatever the plan (memory that is really in use). */
  minAvailable?: number;
}

export type AdmitReason = "worker_full" | "env_budget" | "awake_cap";
export type AdmitResult = { ok: true } | { ok: false; reason: AdmitReason };
/** Why a wake was not admitted: a capacity rule, or `queue` (memory is free but people ahead in line go first). */
export type RefuseReason = AdmitReason | "queue";

/** Swarm places a started task a moment later; until then the cluster listing misses it. */
export const UNPLACED_WINDOW_MS = 120_000;

export function admitDecision(i: AdmitInput): AdmitResult {
  const e = i.env;
  const spare = i.priority ? e.PRIORITY_WAKE_RESERVE : 0;
  if (i.ownAwake >= e.MAX_AWAKE_INSTANCES + spare) return { ok: false, reason: "awake_cap" };
  if (i.minAvailable && i.available != null && i.available < i.minAvailable + i.need) return { ok: false, reason: "worker_full" };
  if (!i.view) {
    // Blind: the own budget is still enforced from the DB count, so staging stays bounded.
    if (e.CAPACITY_ENV_MAX_BYTES !== undefined && (i.ownAwake + 1) * i.need > e.CAPACITY_ENV_MAX_BYTES) return { ok: false, reason: "env_budget" };
    return { ok: true };
  }
  const v = i.view;
  const reserved = v.reservedBytes + v.unplacedOwn * i.need;
  const ownReserved = v.ownReservedBytes + v.unplacedOwn * i.need;
  // A hard per-environment ceiling: paid priority does not lift it.
  if (e.CAPACITY_ENV_MAX_BYTES !== undefined && ownReserved + i.need > e.CAPACITY_ENV_MAX_BYTES) return { ok: false, reason: "env_budget" };
  // Paid plans may overdraw a few instances into the headroom, but never into memory kept for another environment.
  const overdraft = e.CAPACITY_YIELD_BYTES > 0 ? 0 : spare * i.need;
  if (reserved + i.need > v.totalBytes - e.WORKER_MEMORY_HEADROOM_BYTES - e.CAPACITY_YIELD_BYTES + overdraft) return { ok: false, reason: "worker_full" };
  return { ok: true };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The cluster as this environment sees it. `rows` are this environment's awake rows (running|waking|provisioning|draining,
 * minus the candidate) with their status-change time. null when the driver can't report capacity.
 */
export async function clusterView(ctx: Pick<Ctx, "driver" | "db" | "clock">, rows: { id: string; status: string; at: Date | null }[], need: number): Promise<ClusterView | null> {
  const cap = await Promise.resolve(ctx.driver.capacity?.()).catch(() => null);
  if (!cap) return null;
  const now = ctx.clock.now();
  if (!cap.holders) {
    // No per-task listing: count our own awake rows as what we hold.
    return { totalBytes: cap.totalBytes, reservedBytes: cap.reservedBytes, ownReservedBytes: rows.length * need, unplacedOwn: 0 };
  }
  const ids = [...new Set(cap.holders.map((h) => h.instanceId).filter((id) => UUID.test(id)))];
  const ours = ids.length ? new Set((await ctx.db.select({ id: instances.id }).from(instances).where(inArray(instances.id, ids))).map((r) => r.id)) : new Set<string>();
  const ownReservedBytes = cap.holders.reduce((a, h) => a + (ours.has(h.instanceId) ? h.bytes : 0), 0);
  const held = new Set(cap.holders.map((h) => h.instanceId));
  const unplacedOwn = rows.filter((r) => (r.status === "waking" || r.status === "provisioning") && !held.has(r.id) && now - (r.at?.getTime() ?? 0) < UNPLACED_WINDOW_MS).length;
  return { totalBytes: cap.totalBytes, reservedBytes: cap.reservedBytes, ownReservedBytes, unplacedOwn };
}

const reCache = new Map<string, RegExp>();
/** QA / eval throwaway accounts: they sleep sooner and are the first evicted when someone is waiting. */
export function isTestAccount(env: Pick<Env, "TEST_ACCOUNT_EMAIL_RE">, email: string | null | undefined): boolean {
  if (!email) return false;
  let re = reCache.get(env.TEST_ACCOUNT_EMAIL_RE);
  if (!re) { re = new RegExp(env.TEST_ACCOUNT_EMAIL_RE, "i"); reCache.set(env.TEST_ACCOUNT_EMAIL_RE, re); }
  return re.test(email);
}

export const GiB = (b: number) => `${(b / 2 ** 30).toFixed(1)} GiB`;

/** MemAvailable from a /proc/meminfo-format file in bytes, null when unreadable. */
export async function liveAvailable(path: string): Promise<number | null> {
  try {
    const m = /^MemAvailable:\s+(\d+)\s*kB/m.exec(await readFile(path, "utf8"));
    return m ? Number(m[1]) * 1024 : null;
  } catch {
    return null;
  }
}
