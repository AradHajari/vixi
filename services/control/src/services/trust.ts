// Trust settings for Vixi AI for Work (E2.6/E2.7): org browser domain allow/deny lists (enforced by the python plugin
// before browser navigation), legal hold, and the audit retention job.
//
// Audit retention instead of monthly partitions: `audit` is a bigserial table with the payments append-only trigger
// and the export cursor keyed on `id`; turning it into a partitioned table means a new primary key (id, at), a full
// copy and re-creating the trigger on a live table, which is too risky in place. Instead a daily job deletes an org's
// audit rows older than `settings.retentionDays` (min 30) in batches with `hermes.allow_purge` set, never while the
// org is on legal hold and never rows an active export hasn't shipped yet. Evidence blobs those rows reference go too.
// Partitioning is planned for a new `audit_v2` table at E5.4 (pg_partman), with this job as the retention mechanism.
// Rows outside any org (personal accounts) go after PERSONAL_AUDIT_KEEP_DAYS (purgePersonalAudit, its own daily job).
import { z } from "zod";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { agents, audit, auditExports, memberships, orgs } from "../db/schema";
import { syncOrgBudget } from "../lib/org";
import { writeAudit } from "./audit";
import { wdeps } from "./workflows/deps";

const Domain = z.string().trim().toLowerCase().min(1).max(253).regex(/^(\*\.)?[a-z0-9.-]+$/, "a domain like example.com or *.example.com");
export const BrowserPolicyBody = z.object({ allow: z.array(Domain).max(500).default([]), deny: z.array(Domain).max(500).default([]) }).strict();
export type BrowserPolicy = z.infer<typeof BrowserPolicyBody>;

export function orgBrowserPolicy(settings: Record<string, unknown> | null | undefined): BrowserPolicy {
  const r = BrowserPolicyBody.safeParse((settings as { browserDomains?: unknown } | null)?.browserDomains ?? {});
  return r.success ? r.data : { allow: [], deny: [] };
}

const covered = (d: string, by: string[]) => by.some((x) => { const b = x.replace(/^\*\./, ""); const h = d.replace(/^\*\./, ""); return h === b || h.endsWith(`.${b}`); });

/**
 * Effective navigation policy for a user: deny = org ∪ teammate; allow = the org list, narrowed to the teammate's
 * entries inside it (a teammate can only tighten). Empty allow = any domain not denied.
 */
export async function browserDomainsFor(ctx: Ctx, userId: string, orgSettings: Record<string, unknown> | null | undefined) {
  const org = orgBrowserPolicy(orgSettings);
  const [a] = await ctx.db.select({ d: agents.browserDomains }).from(agents).where(eq(agents.userId, userId));
  if (!a) return { allow: org.allow, deny: org.deny };
  const deny = [...new Set([...org.deny, ...(a.d?.deny ?? [])])];
  const mine = a.d?.allow ?? [];
  const allow = !org.allow.length ? mine : !mine.length ? org.allow : mine.filter((d) => covered(d, org.allow));
  return { allow: org.allow.length && mine.length && !allow.length ? ["invalid.invalid"] : allow, deny };
}

async function patchSettings(ctx: Ctx, orgId: string, key: string, value: unknown) {
  const [o] = await ctx.db.select().from(orgs).where(eq(orgs.id, orgId));
  const settings = { ...(o!.settings ?? {}), [key]: value };
  await ctx.db.update(orgs).set({ settings }).where(eq(orgs.id, orgId));
  return { before: (o!.settings as Record<string, unknown>)[key] ?? null, settings };
}

export async function setOrgSetting(ctx: Ctx, by: { userId: string; deviceId: string; orgId: string }, key: "browserDomains" | "dlp", value: unknown) {
  const r = await patchSettings(ctx, by.orgId, key, value);
  await writeAudit(ctx.db, { userId: by.userId, orgId: by.orgId, actor: `device:${by.deviceId}`, action: `trust.${key}.update`, target: by.orgId, meta: { before: r.before, after: value } });
  if (key === "dlp") await syncOrgBudget(ctx, by.orgId).catch((err) => ctx.log.warn({ err: String(err) }, "model proxy DLP sync failed"));
  return value;
}

export async function setLegalHold(ctx: Ctx, by: { userId: string; deviceId: string; orgId: string }, on: boolean, reason?: string) {
  await ctx.db.update(orgs).set({ legalHold: on }).where(eq(orgs.id, by.orgId));
  await writeAudit(ctx.db, { userId: by.userId, orgId: by.orgId, actor: `device:${by.deviceId}`, action: on ? "legal_hold.on" : "legal_hold.off", target: by.orgId, meta: { reason: reason ?? null } });
  return { legalHold: on };
}

export const MIN_RETENTION_DAYS = 30;
const BATCH = 5000;

/** Daily: purges org audit rows past retention (see the header). Returns rows deleted per org. */
export async function purgeAuditRetention(ctx: Ctx): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const rows = await ctx.db.select().from(orgs).where(isNull(orgs.deletedAt));
  for (const o of rows) {
    if (o.legalHold) continue;
    const days = Number((o.settings as { retentionDays?: unknown }).retentionDays);
    if (!Number.isFinite(days) || days <= 0) continue;
    const cutoff = new Date(ctx.clock.now() - Math.max(MIN_RETENTION_DAYS, days) * 86_400_000);
    const ex = await ctx.db.select({ c: auditExports.cursor }).from(auditExports).where(and(eq(auditExports.orgId, o.id), inArray(auditExports.status, ["active", "failing"])));
    const maxId = ex.length ? Math.min(...ex.map((e) => e.c)) : Number.MAX_SAFE_INTEGER;
    let total = 0;
    for (;;) {
      const batch = await ctx.db.select({ id: audit.id, ref: audit.evidenceRef }).from(audit)
        .where(and(eq(audit.orgId, o.id), lt(audit.at, cutoff), sql`${audit.id} <= ${maxId}`)).limit(BATCH);
      if (!batch.length) break;
      await ctx.db.transaction(async (tx) => {
        await tx.execute(sql`set local hermes.allow_purge = 'on'`);
        await tx.delete(audit).where(inArray(audit.id, batch.map((b) => b.id)));
      });
      for (const b of batch) if (b.ref) await wdeps(ctx).blobs.deleteBlob(b.ref).catch(() => undefined);
      total += batch.length;
      if (batch.length < BATCH) break;
    }
    if (total) {
      out[o.id] = total;
      await writeAudit(ctx.db, { orgId: o.id, actor: "system:retention", action: "audit.retention.purge", target: o.id, meta: { deleted: total, before: cutoff.toISOString(), retentionDays: Math.max(MIN_RETENTION_DAYS, days) } });
    }
  }
  return out;
}

/**
 * Audit rows outside any organization (org_id null: personal accounts, and an org member's own sign-ins and settings)
 * were never purged. Kept 400 days: a year of the person's Activity page (/v1/audit shows the latest 200, the data export
 * the latest 10,000) plus a month, the same as the longest org retention we sell (Business: 1 year).
 */
export const PERSONAL_AUDIT_KEEP_DAYS = 400;
/**
 * Never purged here (few rows, and needed later): money (payment.*, payment_method.*, payment_key.*, billing.*: disputes
 * and accounting), account deletion and operator actions (accountability), and Google sign-ins (reauth.ts offers "Confirm
 * with Google" to an account that has ever signed in with Google).
 */
const personalPurgeable = sql`${audit.action} not like 'payment%' and ${audit.action} not like 'billing.%' and ${audit.action} not like 'admin.%'
  and ${audit.action} not in ('account.delete', 'user.promote_admin') and not (${audit.action} = 'auth.login' and coalesce(${audit.meta}->>'method', '') = 'google')`;

/** Daily: personal audit rows past PERSONAL_AUDIT_KEEP_DAYS, in batches, never for a member of an org on legal hold. */
export async function purgePersonalAudit(ctx: Ctx, o: { batch?: number } = {}): Promise<number> {
  const size = o.batch ?? BATCH;
  const cutoff = new Date(ctx.clock.now() - PERSONAL_AUDIT_KEEP_DAYS * 86_400_000);
  const held = sql`exists (select 1 from ${memberships} m join ${orgs} h on h.id = m.org_id where m.user_id = ${audit.userId} and h.legal_hold)`;
  let total = 0;
  for (;;) {
    // audit_org_idx (org_id, at) serves `org_id is null and at < cutoff`.
    const batch = await ctx.db.select({ id: audit.id, ref: audit.evidenceRef }).from(audit)
      .where(and(isNull(audit.orgId), lt(audit.at, cutoff), personalPurgeable, sql`not ${held}`)).limit(size);
    if (!batch.length) break;
    await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`set local hermes.allow_purge = 'on'`);
      await tx.delete(audit).where(inArray(audit.id, batch.map((b) => b.id)));
    });
    for (const b of batch) if (b.ref) await wdeps(ctx).blobs.deleteBlob(b.ref).catch(() => undefined);
    total += batch.length;
    if (batch.length < size) break;
  }
  if (total) ctx.log.info({ deleted: total, before: cutoff.toISOString() }, "personal audit retention purge");
  return total;
}
