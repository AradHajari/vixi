// Orphan sweep: swarm services created by THIS environment whose instance row no longer exists.
//
// Prod and staging share one swarm and one worker but have separate databases, so "no row in my DB" proves nothing on its
// own. A service is swept only when it carries this environment's `hermes.env` label (written at create, and claimed on
// every wake of a pre-label service) AND neither its `hermes.instance` id nor its name has a row here. Services without
// the label (made before it existed, or by the other environment) are never touched.
//
// Volume sweep (QA MEM-H2): a service is gone long before its data volume, so volumes left by earlier deletions are found
// by listing the workers' per-user volumes instead. See sweepOrphanVolumes for what proves one is this environment's.
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { alerts, instances, users } from "../db/schema";
import { raiseAlert } from "./audit";
import { DELETED_DOMAIN, purgeMeta } from "./account-deletion";

/** A start that is still in flight may not have its row bound yet; leave fresh services alone. */
export const ORPHAN_GRACE_MS = 10 * 60_000;
const MAX_PER_PASS = 25;

export async function sweepOrphanServices(ctx: Ctx): Promise<string[]> {
  if (!ctx.driver.listOwned) return [];
  const owned = await ctx.driver.listOwned();
  if (!owned?.length) return [];
  const now = ctx.clock.now();
  const names = owned.map((s) => s.name);
  const ids = owned.map((s) => s.instanceId).filter((x): x is string => !!x && /^[0-9a-f-]{36}$/.test(x));
  const rows = await ctx.db.select({ id: instances.id, serviceName: instances.serviceName }).from(instances)
    .where(ids.length ? or(inArray(instances.serviceName, names), inArray(instances.id, ids)) : inArray(instances.serviceName, names));
  const keepName = new Set(rows.map((r) => r.serviceName));
  const keepId = new Set(rows.map((r) => r.id));
  const removed: string[] = [];
  for (const svc of owned) {
    if (removed.length >= MAX_PER_PASS) break;
    if (!/^hermes-u-[0-9a-f]{12}$/.test(svc.name)) continue;
    if (keepName.has(svc.name) || (svc.instanceId && keepId.has(svc.instanceId))) continue;
    if (now - svc.updatedAt < ORPHAN_GRACE_MS) continue;
    try { await ctx.driver.destroy(svc.name); } catch (err) { ctx.log.error({ err: String(err), service: svc.name }, "orphan service removal failed"); continue; }
    removed.push(svc.name);
    ctx.log.warn({ service: svc.name, instanceId: svc.instanceId, replicas: svc.replicas }, "removed orphan instance service (no instance row)");
    // Its data volume goes too, but only when the account is provably gone (no users row, or the deletion tombstone).
    if (ctx.driver.removeVolume && svc.volume && /^hermes-user-[0-9a-f]{12}$/.test(svc.volume) && svc.userId && /^[0-9a-f-]{36}$/.test(svc.userId)) {
      const [u] = await ctx.db.select({ email: users.email }).from(users).where(inArray(users.id, [svc.userId]));
      if (!u || u.email.endsWith(`@${DELETED_DOMAIN}`)) {
        await raiseAlert(ctx.db, { kind: "account_deletion.purge_volume", severity: "warning", userId: u ? svc.userId : null, message: "Orphan service of a deleted account removed: purge its data volume.", meta: purgeMeta(ctx, { volume: svc.volume, instanceId: svc.instanceId && /^[0-9a-f-]{36}$/.test(svc.instanceId) ? svc.instanceId : null }) });
      }
    }
  }
  return removed;
}

/**
 * Per-user data volumes on the workers that no longer belong to anyone: each gets an `account_deletion.purge_volume`
 * alert, which the janitor (sweepPurgeVolumes) turns into a removal. Returns the volumes queued.
 *
 * Conservative, because prod and staging keep their volumes on the same worker:
 *  - a volume with an instance row here is never queued (nor one the janitor would refuse: it rechecks the row);
 *  - a volume labelled for another environment is never listed by the driver;
 *  - the volume is named after its user's id, and it must be provably this environment's and ownerless: no live account
 *    here has that id, and either a deleted account's tombstone here does, or the volume carries this environment's
 *    `hermes.env` label. "No row in my database" alone is never enough.
 * A volume is queued once, plus one retry: a purge alert resolved over a day ago whose volume is still listed (older
 * workers could only wipe it, not remove it) is queued again with `meta.retry`, now that removeVolume reaches the Docker
 * socket. After that retry it is left alone: where a worker's socket is unreachable the purged volume stays behind as an
 * empty object, and must not be queued forever.
 */
/** A purged volume that is still listed this long after its alert was resolved gets one more removal attempt. */
export const ORPHAN_RETRY_AFTER_MS = 86_400_000;

export async function sweepOrphanVolumes(ctx: Ctx): Promise<string[]> {
  if (!ctx.driver.listOwnedVolumes || !ctx.driver.removeVolume) return [];
  const vols = (await ctx.driver.listOwnedVolumes())?.filter((v) => /^hermes-user-[0-9a-f]{12}$/.test(v.name));
  if (!vols?.length) return [];
  const names = vols.map((v) => v.name);
  const used = new Set((await ctx.db.select({ v: instances.volumeName }).from(instances).where(inArray(instances.volumeName, names))).map((r) => r.v));
  const retryBefore = ctx.clock.now() - ORPHAN_RETRY_AFTER_MS;
  const handled = new Set<string | undefined>();
  const stale = new Set<string>();   // only resolved, long ago, never retried: one more try
  const byVolume = new Map<string, Array<{ resolvedAt: Date | null; retry: boolean }>>();
  // Only the alerts about volumes listed now (not every purge alert ever raised).
  const volumeOf = sql<string>`${alerts.meta}->>'volume'`;
  for (const a of await ctx.db.select({ meta: alerts.meta, resolvedAt: alerts.resolvedAt }).from(alerts)
    .where(and(eq(alerts.kind, "account_deletion.purge_volume"), inArray(volumeOf, names)))) {
    const m = (a.meta ?? {}) as { volume?: string; retry?: boolean };
    if (!m.volume) continue;
    byVolume.set(m.volume, [...(byVolume.get(m.volume) ?? []), { resolvedAt: a.resolvedAt, retry: !!m.retry }]);
  }
  for (const [vol, list] of byVolume) {
    if (list.every((x) => x.resolvedAt && x.resolvedAt.getTime() < retryBefore && !x.retry)) stale.add(vol);
    else handled.add(vol);
  }
  const sid = sql<string>`left(replace(${users.id}::text, '-', ''), 12)`;
  const owners = await ctx.db.select({ sid, id: users.id, email: users.email }).from(users).where(inArray(sid, names.map((n) => n.slice("hermes-user-".length))));
  const queued: string[] = [];
  for (const v of vols) {
    if (queued.length >= MAX_PER_PASS) break;
    if (used.has(v.name) || handled.has(v.name)) continue;
    const mine = owners.filter((o) => `hermes-user-${o.sid}` === v.name);
    if (mine.some((o) => !o.email.endsWith(`@${DELETED_DOMAIN}`))) continue; // a live account: its instance row may just not exist yet
    if (!mine.length && !v.labelled) continue;
    if (stale.has(v.name)) {
      await raiseAlert(ctx.db, { kind: "account_deletion.purge_volume", severity: "warning", userId: mine[0]?.id ?? null, message: "Purged data volume of a deleted account is still on a worker: remove it.", meta: { ...purgeMeta(ctx, { volume: v.name }), retry: true } });
      queued.push(v.name);
      continue;
    }
    await raiseAlert(ctx.db, { kind: "account_deletion.purge_volume", severity: "warning", userId: mine[0]?.id ?? null, message: "Data volume of a deleted account found on a worker: purge it.", meta: purgeMeta(ctx, { volume: v.name }) });
    queued.push(v.name);
    ctx.log.warn({ volume: v.name, labelled: v.labelled }, "queued orphan data volume for purge (no instance row, account deleted)");
  }
  return queued;
}
