// Disk guard (security audit 2026-11-11, Gateways #4: "user containers lack disk quotas"). The worker's Docker runs
// overlay2 on ext4 without project quotas, so neither `--storage-opt size=` nor per-volume limits exist there (both need
// xfs mounted with pquota for /var/lib/docker, i.e. a separate re-provisioned data disk). Until then this measures the
// volumes of awake instances and stops a runaway one: over USER_DISK_LIMIT_BYTES the instance is put to sleep (its
// writes stop; a later wake is allowed so the person can clean up, and the next pass puts it back to sleep if still
// over) and a critical alert names it. Low free space on the workers alerts too. One job per pass, awake volumes only.
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../context";
import { alerts, instances } from "../db/schema";
import { raiseAlert } from "./audit";
import { CHANNEL_PREFIX } from "../lib/events";

const GiB = (b: number) => `${(b / 2 ** 30).toFixed(1)} GiB`;
const DAY_MS = 24 * 3600_000;
/** With no instance awake the free-space check runs this often instead of every pass. */
const IDLE_CHECK_MS = 3600_000;

/** An open alert of `kind` for `userId` (or the worker, userId null) raised in the last day: don't repeat it. */
async function recentlyAlerted(ctx: Ctx, kind: string, userId: string | null, now: number) {
  const rows = await ctx.db.select({ id: alerts.id, userId: alerts.userId }).from(alerts)
    .where(and(eq(alerts.kind, kind), isNull(alerts.resolvedAt), gt(alerts.createdAt, new Date(now - DAY_MS))));
  return rows.some((r) => r.userId === userId);
}

export async function diskGuardOnce(ctx: Ctx): Promise<{ slept: string[]; measured: number } | null> {
  if (!ctx.driver.volumeUsage) return null;
  const e = ctx.env;
  const awake = await ctx.db.select({ id: instances.id, userId: instances.userId, volumeName: instances.volumeName }).from(instances)
    .where(inArray(instances.status, ["running", "waking"]));
  // Every pass is a one-shot swarm service created and removed (the code path where dockerd 28.5.0 panicked, item 40/101).
  // With nothing awake there is no volume to measure: only the worker free-space check, at most hourly.
  if (!awake.length) {
    const first = await ctx.redis.set(`${CHANNEL_PREFIX}:disk-guard:idle-check`, "1", "PX", IDLE_CHECK_MS, "NX").catch(() => "OK");
    if (first !== "OK") return { slept: [], measured: 0 };
  }
  const usage = await ctx.driver.volumeUsage(awake.map((r) => r.volumeName));
  if (!usage) return null;
  const now = ctx.clock.now();
  if (usage.fsFreeBytes < e.WORKER_DISK_MIN_FREE_BYTES && !(await recentlyAlerted(ctx, "worker.disk_low", null, now))) {
    await raiseAlert(ctx.db, { kind: "worker.disk_low", severity: "critical", message: `Worker disk low: ${GiB(usage.fsFreeBytes)} free of ${GiB(usage.fsTotalBytes)}. Prune images or grow the disk.`, meta: { freeBytes: usage.fsFreeBytes, totalBytes: usage.fsTotalBytes } });
  }
  const slept: string[] = [];
  for (const r of awake) {
    const used = usage.bytes[r.volumeName];
    if (used === undefined || used <= e.USER_DISK_LIMIT_BYTES) continue;
    ctx.log.warn({ instance: r.id, volume: r.volumeName, bytes: used }, "disk guard: volume over its limit, putting the instance to sleep");
    try {
      await ctx.orchestrator.sleep(r.userId, { force: true, actor: "system:disk-guard", reason: "disk_quota" });
      slept.push(r.id);
    } catch (err) { ctx.log.error({ err: String(err), instance: r.id }, "disk guard: sleep failed"); }
    if (!(await recentlyAlerted(ctx, "instance.disk_quota", r.userId, now))) {
      await raiseAlert(ctx.db, { kind: "instance.disk_quota", severity: "critical", userId: r.userId, message: `${r.volumeName} uses ${GiB(used)} (limit ${GiB(e.USER_DISK_LIMIT_BYTES)}): the instance was put to sleep.`, meta: { volume: r.volumeName, bytes: used, limit: e.USER_DISK_LIMIT_BYTES } });
    }
  }
  return { slept, measured: Object.keys(usage.bytes).length };
}
