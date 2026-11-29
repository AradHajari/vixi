// Keeps the swarm small (perf 2026-11-15: 1,492 services, 1,460 of them sleeping user instances, most from QA/eval
// accounts; every service is in each swarm listing, so the manager paid for all of them all the time).
//
//  - sweepDormantServices: an instance asleep longer than DORMANT_SERVICE_AFTER_MS loses its 0-replica service. Nothing is
//    lost: the volume and the row stay, and the next wake re-creates the service (orchestrator.retireService).
//  - purgeTestAccounts: QA/eval accounts (TEST_ACCOUNT_EMAIL_RE, people only, never an agent or a real address) older than
//    TEST_ACCOUNT_PURGE_AFTER_MS whose instance has been idle as long are deleted exactly like DELETE /v1/me
//    (deleteAccount: service, volume, backups, model key, uploaded files, rows; a solo test org goes with its owner).
import { and, eq, lt, ne, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { instances, users } from "../db/schema";
import { DELETED_DOMAIN, deleteAccount } from "./account-deletion";
import { isTestAccount } from "./capacity";

/** Retired per pass; a pass runs hourly, so a backlog drains at this rate per hour. */
const RETIRE_PER_PASS = 200;

export async function sweepDormantServices(ctx: Ctx): Promise<string[]> {
  const after = ctx.env.DORMANT_SERVICE_AFTER_MS;
  if (!after || !ctx.driver.listOwned) return [];
  const owned = await ctx.driver.listOwned();
  if (!owned?.length) return [];
  const before = new Date(ctx.clock.now() - after);
  const names = new Set(owned.filter((s) => s.replicas === 0).map((s) => s.name));
  const rows = (await ctx.db.select({ userId: instances.userId, serviceName: instances.serviceName }).from(instances)
    .where(and(eq(instances.status, "asleep"), lt(instances.statusChangedAt, before)))).filter((r) => names.has(r.serviceName));
  const retired: string[] = [];
  for (const r of rows.slice(0, RETIRE_PER_PASS)) {
    try { if (await ctx.orchestrator.retireService(r.userId, before)) retired.push(r.serviceName); }
    catch (err) { ctx.log.warn({ err: String(err), service: r.serviceName }, "dormant service removal failed"); }
  }
  if (retired.length) ctx.log.info({ retired: retired.length, left: Math.max(0, rows.length - retired.length) }, "removed services of long-asleep instances");
  return retired;
}

/** Wall-clock budget of one purge pass (each deletion waits on worker jobs); the rest waits for the next pass. */
const PURGE_BUDGET_MS = 4 * 60_000;
const PURGE_PER_PASS = 40;
let purging = false;
/** Accounts whose deletion failed in this process (e.g. an org with other people): not retried until a restart. */
const skipped = new Set<string>();

export async function purgeTestAccounts(ctx: Ctx): Promise<string[]> {
  const after = ctx.env.TEST_ACCOUNT_PURGE_AFTER_MS;
  if (!after || purging) return [];
  purging = true;
  try {
    const cutoff = new Date(ctx.clock.now() - after);
    const lastSeen = sql<Date | null>`greatest(${instances.lastActiveAt}, ${instances.lastForegroundAt}, ${instances.wokeAt}, ${instances.statusChangedAt})`;
    const cands = await ctx.db.select({ u: users, status: instances.status, lastSeen }).from(users)
      .leftJoin(instances, eq(instances.userId, users.id))
      .where(and(eq(users.kind, "person"), lt(users.createdAt, cutoff), sql`${users.email} not like ${`%@${DELETED_DOMAIN}`}`, ne(users.role, "admin")))
      .orderBy(users.createdAt);
    const due = cands.filter((c) => !skipped.has(c.u.id) && isTestAccount(ctx.env, c.u.email)
      && (!c.status || c.status === "asleep" || c.status === "error")
      && (!c.lastSeen || new Date(c.lastSeen).getTime() < cutoff.getTime()));
    const began = Date.now();
    const done: string[] = [];
    for (const c of due.slice(0, PURGE_PER_PASS)) {
      if (Date.now() - began > PURGE_BUDGET_MS) break;
      try {
        await deleteAccount(ctx, c.u, "system:test-purge");
        done.push(c.u.id);
      } catch (err) {
        skipped.add(c.u.id);
        ctx.log.warn({ userId: c.u.id, err: String(err).slice(0, 200) }, "test account purge skipped");
      }
    }
    if (done.length || due.length) ctx.log.info({ purged: done.length, due: due.length }, "test account purge");
    return done;
  } finally { purging = false; }
}
