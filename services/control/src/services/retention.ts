// Daily purge of short-lived auth/flow rows nobody can use any more (item 96). Expired magic codes hold email addresses
// (PII); connection flows and credential requests hold verifiers and request metadata. Kept for RETENTION_GRACE_MS after
// they expired so support can still see a recent failure. Refresh tokens that were rotated or revoked past the idle
// window (routes/auth.ts REFRESH_IDLE_MS; the reuse check only needs the recent ones) go too: the refresh route only
// purges them opportunistically. Approvals, mandates and capture sessions are history or referenced (payments,
// capture items) and are not touched here. Usage history (usage_events, usage_sessions) has its own daily job below.
import { and, isNotNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgTable } from "drizzle-orm/pg-core";
import type { Ctx } from "../context";
import { connectionFlows, credentialRequests, magicCodes, refreshTokens, usageEvents, usageSessions } from "../db/schema";

export const RETENTION_GRACE_MS = 7 * 86_400_000;
/** Same as routes/auth.ts REFRESH_IDLE_MS. */
const REFRESH_DEAD_AFTER_MS = 90 * 86_400_000;

export async function purgeExpiredRows(ctx: Ctx): Promise<Record<string, number>> {
  const now = ctx.clock.now();
  const before = new Date(now - RETENTION_GRACE_MS);
  const n = async (q: Promise<unknown[]>) => (await q).length;
  const out = {
    magicCodes: await n(ctx.db.delete(magicCodes).where(lt(magicCodes.expiresAt, before)).returning({ id: magicCodes.id })),
    connectionFlows: await n(ctx.db.delete(connectionFlows).where(lt(connectionFlows.expiresAt, before)).returning({ id: connectionFlows.id })),
    credentialRequests: await n(ctx.db.delete(credentialRequests).where(and(lt(credentialRequests.expiresAt, before), ne(credentialRequests.status, "pending"))).returning({ id: credentialRequests.id })),
    refreshTokens: await n(ctx.db.delete(refreshTokens).where(and(lt(refreshTokens.createdAt, new Date(now - REFRESH_DEAD_AFTER_MS)), or(isNotNull(refreshTokens.rotatedAt), isNotNull(refreshTokens.revokedAt)))).returning({ id: refreshTokens.id })),
  };
  if (Object.values(out).some((x) => x > 0)) ctx.log.info(out, "retention purge");
  return out;
}

// ---------------------------------------------------------------- usage history (relay.md §6 #7)

const DAY_MS = 86_400_000;
/**
 * Settings → Usage reads the longest span for an annual plan: `period` reaches back to the start of a yearly billing
 * period (≤ 366 days) and its `previous` comparison reads the same span again before that, so 2 × 366 days. Kept a little
 * longer than that; plan-usage reads only today and the admin margin view reads LiteLLM's own logs. A month of margin.
 */
export const USAGE_EVENTS_KEEP_DAYS = 800;
/** A helper session's row is written around its first model call: it outlives the calls it classifies by a margin. */
export const USAGE_SESSIONS_KEEP_DAYS = USAGE_EVENTS_KEEP_DAYS + 30;
/** Rows per DELETE: each batch is a short statement on its own, so a large backlog never holds long locks. */
export const HISTORY_BATCH = 5000;
/** At most this many batches per table per run; a larger backlog finishes on the next daily runs. */
const HISTORY_MAX_BATCHES = 200;

/**
 * Deletes rows of `table` matching `where` in batches of `batch` (ctid batches: Postgres has no DELETE … LIMIT), each its
 * own statement. Stops when a batch comes back short or after `maxBatches`. Returns the rows deleted.
 */
export async function deleteInBatches(ctx: Ctx, table: AnyPgTable, where: SQL, o: { batch?: number; maxBatches?: number } = {}): Promise<number> {
  const batch = o.batch ?? HISTORY_BATCH;
  let total = 0;
  for (let i = 0; i < (o.maxBatches ?? HISTORY_MAX_BATCHES); i++) {
    const res = await ctx.db.execute(sql`delete from ${table} where ctid = any(array(select ctid from ${table} where ${where} limit ${batch}))`);
    const n = Number((res as unknown as { count?: number }).count ?? 0);
    total += n;
    if (n < batch) break;
  }
  return total;
}

/** Daily: usage_events and usage_sessions past what any reader needs (see USAGE_EVENTS_KEEP_DAYS). */
export async function purgeUsageHistory(ctx: Ctx, o: { batch?: number; maxBatches?: number } = {}): Promise<{ usageEvents: number; usageSessions: number }> {
  const now = ctx.clock.now();
  const events = new Date(now - USAGE_EVENTS_KEEP_DAYS * DAY_MS).toISOString();
  const sessions = new Date(now - USAGE_SESSIONS_KEEP_DAYS * DAY_MS).toISOString();
  const out = {
    usageEvents: await deleteInBatches(ctx, usageEvents, sql`${usageEvents.occurredAt} < ${events}::timestamptz`, o),
    usageSessions: await deleteInBatches(ctx, usageSessions, sql`${usageSessions.createdAt} < ${sessions}::timestamptz`, o),
  };
  if (out.usageEvents || out.usageSessions) ctx.log.info(out, "usage history purge");
  return out;
}
