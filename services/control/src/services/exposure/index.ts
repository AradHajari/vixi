// Exposure report (E1.7, CONTRACT §1.4 exposure_findings, §2 "Exposure"): scan a source for overshared content, keep
// one row per risk (fingerprint), and run one-click fixes through the source's connector.
//   - Re-scans update rows in place; a fixed risk that comes back is reopened; ignored stays ignored; open rows the scan
//     no longer sees are closed as fixed in the source (fix.action = "resolved_in_source").
//   - Fixes are idempotent: the row is locked, a fixed finding is returned as is, and nothing runs twice. Every fix and
//     ignore is audited (exposure.fix / exposure.ignore), including failed fix attempts (exposure.fix_failed).
//   - Works for a brand-new org with one Drive connection: POST /exposure/scan {connectionRef} creates a hidden,
//     never-indexed source over the whole Drive (sources.exposure_only) in the company Space.
import { and, desc, eq, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { audit, chunks, documents, exposureFindings, memberships, orgDomains, sources, users } from "../../db/schema";
import { conflict, HttpError, notFound } from "../../lib/errors";
import { writeAudit } from "../audit";
import { connectorEnv, connectorFor } from "../knowledge/connectors";
import type { SourceItem } from "../knowledge/connectors/types";
import { SEVERITY_RANK, type Severity } from "./detectors";
import { type DraftFinding, fixDrive, fixSlack, type FixPlan, notifySlackUser, type ScanEnv, SCANNERS } from "./scanners";

type Row = typeof exposureFindings.$inferSelect;
type SourceRow = typeof sources.$inferSelect;
export const SCANNABLE = Object.keys(SCANNERS);
const FREEMAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "gmx.com"]);

export interface ExposureFindingDto {
  id: string; sourceId: string; provider: string; documentId: string | null; kind: Row["kind"]; severity: Severity;
  detail: { resource: string; location: string; description: string; fix: string; owner?: string; url?: string | null; categories?: string[] };
  status: Row["status"]; foundAt: string; lastSeenAt: string | null; fixedAt: string | null; ignoredAt: string | null;
  /** What the fix did: removed_share | already_removed | deleted_message | notified_poster | notified_owner | resolved_in_source. */
  fixResult: string | null;
}

export function findingDto(r: Row): ExposureFindingDto {
  const d = (r.detail ?? {}) as Record<string, unknown>;
  const { ownerEmail: _o, ...detail } = d;
  return {
    id: r.id, sourceId: r.sourceId ?? "", provider: r.provider ?? "drive", documentId: r.documentId, kind: r.kind, severity: r.severity,
    detail: { resource: "", location: "", description: "", fix: "", ...detail } as ExposureFindingDto["detail"],
    status: r.status, foundAt: r.foundAt.toISOString(), lastSeenAt: r.lastSeenAt?.toISOString() ?? null, fixedAt: r.fixedAt?.toISOString() ?? null,
    ignoredAt: r.ignoredAt?.toISOString() ?? null, fixResult: typeof r.fix?.action === "string" ? r.fix.action : null,
  };
}

/** Verified domains, else the members' work email domains (a brand-new org may not have verified one yet). */
async function internalDomains(ctx: Ctx, orgId: string) {
  const v = await ctx.db.select({ d: orgDomains.domain }).from(orgDomains).where(and(eq(orgDomains.orgId, orgId), isNotNull(orgDomains.verifiedAt)));
  if (v.length) return v.map((x) => x.d.toLowerCase());
  const ms = await ctx.db.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(users.kind, "person")));
  return [...new Set(ms.map((m) => m.email.toLowerCase().split("@")[1] ?? "").filter((d) => d && !FREEMAIL.has(d)))];
}

async function memberNames(ctx: Ctx, orgId: string) {
  const ms = await ctx.db.select({ email: users.email, name: users.name }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, orgId));
  return new Map(ms.map((m) => [m.email.toLowerCase(), m.name]));
}

export interface ScanResult { sourceId: string; scanned: true; found: number; open: number; reopened: number; resolved: number }

/** Runs the provider's scanner for one source and reconciles exposure_findings. The `exposure-scan` job body. */
export async function runExposureScan(ctx: Ctx, sourceId: string, requestedBy: string | null): Promise<ScanResult> {
  const [src] = await ctx.db.select().from(sources).where(eq(sources.id, sourceId));
  if (!src) throw notFound("Source not found");
  const scanner = SCANNERS[src.provider];
  if (!scanner) throw new HttpError(400, "invalid", `The Exposure report doesn't cover ${src.provider} sources yet`);
  const env = await connectorEnv(ctx, src);
  const connector = await connectorFor(ctx, src).catch(() => null);
  const now = new Date(ctx.clock.now());
  const s: ScanEnv = {
    env, connector, now: now.getTime(), internalDomains: await internalDomains(ctx, src.orgId), names: await memberNames(ctx, src.orgId),
    async textOf(item: SourceItem) {
      const rows = await ctx.db.select({ text: chunks.text }).from(chunks).innerJoin(documents, eq(documents.id, chunks.documentId))
        .where(and(eq(documents.sourceId, src.id), eq(documents.externalId, item.externalId), isNull(documents.deletedAt))).orderBy(chunks.ord);
      if (rows.length) return rows.map((r) => r.text).join("\n");
      if (!connector) return "";
      return (await connector.fetch(item).catch(() => ({ text: "" }))).text ?? "";
    },
  };
  let drafts: DraftFinding[];
  try { drafts = await scanner(s); } catch (err) {
    await writeAudit(ctx.db, { userId: requestedBy, orgId: src.orgId, actor: requestedBy ? `user:${requestedBy}` : "system:exposure", action: "exposure.scan_failed", target: src.id, meta: { provider: src.provider, error: String((err as Error).message ?? err).slice(0, 300) } });
    throw err;
  }
  // Link findings to indexed documents where the source has them.
  const ext = [...new Set(drafts.map((d) => d.externalId).filter((x): x is string => !!x))];
  const docs = ext.length ? await ctx.db.select({ id: documents.id, externalId: documents.externalId }).from(documents)
    .where(and(eq(documents.sourceId, src.id), inArray(documents.externalId, ext), isNull(documents.deletedAt))) : [];
  const docOf = new Map(docs.map((d) => [d.externalId, d.id]));
  let reopened = 0;
  const seen = new Set<string>();
  for (const d of drafts) {
    if (seen.has(d.fingerprint)) continue;
    seen.add(d.fingerprint);
    const values = {
      orgId: src.orgId, sourceId: src.id, provider: src.provider, documentId: d.externalId ? docOf.get(d.externalId) ?? null : null, kind: d.kind, severity: d.severity,
      detail: d.detail as Record<string, unknown>, fingerprint: d.fingerprint, lastSeenAt: now, fix: { plan: d.plan },
    };
    const [prev] = await ctx.db.select().from(exposureFindings).where(and(eq(exposureFindings.orgId, src.orgId), eq(exposureFindings.sourceId, src.id), eq(exposureFindings.fingerprint, d.fingerprint)));
    if (!prev) { await ctx.db.insert(exposureFindings).values({ ...values, status: "open", foundAt: now }).onConflictDoNothing(); continue; }
    const back = prev.status === "fixed";
    if (back) reopened++;
    await ctx.db.update(exposureFindings).set({ ...values, ...(back ? { status: "open", fixedAt: null, fixedBy: null, foundAt: now } : {}) }).where(eq(exposureFindings.id, prev.id));
  }
  // Open findings the scan no longer sees were fixed in the source.
  const gone = await ctx.db.update(exposureFindings).set({ status: "fixed", fixedAt: now, fix: sql`coalesce(${exposureFindings.fix}, '{}'::jsonb) || '{"action":"resolved_in_source"}'::jsonb` })
    .where(and(eq(exposureFindings.sourceId, src.id), eq(exposureFindings.status, "open"), ...(seen.size ? [or(isNull(exposureFindings.fingerprint), notInArray(exposureFindings.fingerprint, [...seen]))!] : [])))
    .returning({ id: exposureFindings.id });
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(exposureFindings).where(and(eq(exposureFindings.sourceId, src.id), eq(exposureFindings.status, "open"))) as [{ n: number }];
  const result: ScanResult = { sourceId: src.id, scanned: true, found: seen.size, open: n, reopened, resolved: gone.length };
  await writeAudit(ctx.db, { userId: requestedBy, orgId: src.orgId, actor: requestedBy ? `user:${requestedBy}` : "system:exposure", action: "exposure.scan", target: src.id,
    meta: { provider: src.provider, found: result.found, open: result.open, reopened, resolved: result.resolved, at: now.toISOString() } });
  return result;
}

/** Finds or creates the hidden whole-Drive (or whole-workspace) source for a connection, for the free report. */
export async function exposureSourceFor(ctx: Ctx, orgId: string, spaceId: string, connectionRef: string, provider: string, createdBy: string): Promise<SourceRow> {
  const [have] = await ctx.db.select().from(sources).where(and(eq(sources.orgId, orgId), eq(sources.connectionRef, connectionRef), eq(sources.provider, provider), eq(sources.exposureOnly, true)));
  if (have) return have;
  const config = provider === "drive" ? { allDrive: true } : provider === "slack" ? { allChannels: true } : {};
  const [src] = await ctx.db.insert(sources).values({ orgId, spaceId, provider, connectionRef, config, createdBy, exposureOnly: true, createdAt: new Date(ctx.clock.now()) }).returning();
  return src!;
}

export interface FindingFilters { status?: Row["status"]; severity?: Severity; provider?: string; kind?: Row["kind"]; sourceId?: string; limit?: number }

export async function listFindings(ctx: Ctx, orgId: string, f: FindingFilters = {}) {
  const rows = await ctx.db.select().from(exposureFindings).where(and(eq(exposureFindings.orgId, orgId),
    ...(f.status ? [eq(exposureFindings.status, f.status)] : []), ...(f.severity ? [eq(exposureFindings.severity, f.severity)] : []),
    ...(f.provider ? [eq(exposureFindings.provider, f.provider)] : []), ...(f.kind ? [eq(exposureFindings.kind, f.kind)] : []),
    ...(f.sourceId ? [eq(exposureFindings.sourceId, f.sourceId)] : [])))
    .orderBy(sql`case ${exposureFindings.status} when 'open' then 0 when 'ignored' then 1 else 2 end`,
      sql`case ${exposureFindings.severity} when 'critical' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`, desc(exposureFindings.foundAt))
    .limit(Math.min(f.limit ?? 500, 1000));
  return rows.map(findingDto);
}

export interface ExposureSummary {
  open: number; fixed: number; ignored: number;
  bySeverity: Record<Severity, number>;
  byProvider: Record<string, number>;
  byKind: Record<string, number>;
  /** The 10 worst open risks: severity, then most recent. */
  top: ExposureFindingDto[];
  lastScanAt: string | null;
  headline: string;
}

export async function exposureSummary(ctx: Ctx, orgId: string): Promise<ExposureSummary> {
  const all = await ctx.db.select().from(exposureFindings).where(eq(exposureFindings.orgId, orgId));
  const open = all.filter((r) => r.status === "open");
  const bySeverity: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  const byProvider: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  for (const r of open) { bySeverity[r.severity]++; byProvider[r.provider ?? "drive"] = (byProvider[r.provider ?? "drive"] ?? 0) + 1; byKind[r.kind] = (byKind[r.kind] ?? 0) + 1; }
  const top = [...open].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.foundAt.getTime() - a.foundAt.getTime()).slice(0, 10).map(findingDto);
  const [last] = await ctx.db.select({ at: sql<Date | string | null>`max(${audit.at})` }).from(audit).where(and(eq(audit.orgId, orgId), eq(audit.action, "exposure.scan")));
  const urgent = bySeverity.critical + bySeverity.high;
  const headline = !open.length ? "Nothing overshared in the sources we checked."
    : `${open.length} overshared item${open.length === 1 ? "" : "s"} found${urgent ? `, ${urgent} need${urgent === 1 ? "s" : ""} fixing first` : ""}.`;
  return {
    open: open.length, fixed: all.filter((r) => r.status === "fixed").length, ignored: all.filter((r) => r.status === "ignored").length,
    bySeverity, byProvider, byKind, top, lastScanAt: last?.at ? new Date(last.at).toISOString() : null, headline,
  };
}

async function notifyOwner(ctx: Ctx, src: SourceRow, plan: Extract<FixPlan, { type: "notify_owner" }>, fixer: { id: string; email: string }) {
  let slack = false;
  if (src.provider === "slack" && plan.slackUser) {
    const env = await connectorEnv(ctx, src);
    slack = await notifySlackUser(env, plan.slackUser, plan.text).then(() => true, () => false);
  }
  const to = plan.email ?? (slack ? null : fixer.email);
  if (to) await ctx.email.sendNotice?.(to, { kind: "exposure", subject: plan.subject, text: plan.text, url: `${ctx.env.HERMES_WEB_URL}/app/work/admin/exposure` });
  return { action: "notified_owner", via: [...(slack ? ["slack"] : []), ...(to ? ["email"] : [])], to: to === fixer.email && !plan.email ? "you" : to ? "owner" : null };
}

/** One-click fix. Idempotent: a fixed finding comes back unchanged; concurrent clicks run the plan once (row lock). */
export async function fixFinding(ctx: Ctx, orgId: string, id: string, actor: { userId: string; email: string; label: string }): Promise<ExposureFindingDto> {
  return ctx.db.transaction(async (tx) => {
    const [r] = await tx.select().from(exposureFindings).where(and(eq(exposureFindings.id, id), eq(exposureFindings.orgId, orgId))).for("update");
    if (!r) throw notFound("Finding not found");
    if (r.status === "fixed") return findingDto(r);
    const [src] = r.sourceId ? await tx.select().from(sources).where(eq(sources.id, r.sourceId)) : [];
    const plan = (r.fix as { plan?: FixPlan } | null)?.plan;
    if (!src || !plan) throw conflict("This finding can't be fixed automatically; fix it in the source and scan again");
    let result: Record<string, unknown>;
    try {
      if (plan.type === "drive.remove_permissions") result = await fixDrive(await connectorEnv(ctx, src), plan);
      else if (plan.type === "slack.delete_message") result = await fixSlack(await connectorEnv(ctx, src), plan);
      else result = await notifyOwner(ctx, src, plan, { id: actor.userId, email: actor.email });
    } catch (err) {
      await writeAudit(ctx.db, { userId: actor.userId, orgId, actor: actor.label, action: "exposure.fix_failed", target: r.id,
        meta: { provider: r.provider, kind: r.kind, plan: plan.type, error: String((err as Error).message ?? err).slice(0, 300) } });
      throw new HttpError(502, "upstream_error", `${(r.provider ?? "The source").replace(/^./, (c) => c.toUpperCase())} didn't accept the fix: ${String((err as Error).message ?? err).slice(0, 200)}`);
    }
    const at = new Date(ctx.clock.now());
    const [u] = await tx.update(exposureFindings).set({ status: "fixed", fixedAt: at, fixedBy: actor.userId, ignoredAt: null, ignoredBy: null, fix: { plan, ...result, at: at.toISOString() } })
      .where(eq(exposureFindings.id, r.id)).returning();
    const d = r.detail as { resource?: string; fix?: string };
    await writeAudit(tx as unknown as Ctx["db"], { userId: actor.userId, orgId, actor: actor.label, action: "exposure.fix", target: r.id,
      meta: { provider: r.provider, kind: r.kind, severity: r.severity, resource: d.resource, fix: d.fix, action: result.action, sourceId: r.sourceId, documentId: r.documentId } });
    return findingDto(u!);
  });
}

export async function ignoreFinding(ctx: Ctx, orgId: string, id: string, actor: { userId: string; label: string }, reason?: string): Promise<ExposureFindingDto> {
  const [r] = await ctx.db.select().from(exposureFindings).where(and(eq(exposureFindings.id, id), eq(exposureFindings.orgId, orgId)));
  if (!r) throw notFound("Finding not found");
  if (r.status === "fixed") throw conflict("This finding is already fixed");
  if (r.status === "ignored") return findingDto(r);
  const at = new Date(ctx.clock.now());
  const [u] = await ctx.db.update(exposureFindings).set({ status: "ignored", ignoredAt: at, ignoredBy: actor.userId })
    .where(and(eq(exposureFindings.id, r.id), eq(exposureFindings.status, "open"))).returning();
  if (!u) return findingDto((await ctx.db.select().from(exposureFindings).where(eq(exposureFindings.id, r.id)))[0]!);
  await writeAudit(ctx.db, { userId: actor.userId, orgId, actor: actor.label, action: "exposure.ignore", target: r.id,
    meta: { provider: r.provider, kind: r.kind, severity: r.severity, resource: (r.detail as { resource?: string }).resource, reason: reason?.slice(0, 500) ?? null } });
  return findingDto(u);
}
