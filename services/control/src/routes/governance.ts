// Policy, approvals, kill switch, audit and analytics API (CONTRACT §2 "Policy, approvals, audit, analytics").
import { AuditExportBody, AuditQuery, DecideBody, KillBody, POLICY_SCOPES, PutPolicyBody, ROLES, type AuditEventDto, type PolicyDto } from "@hermes/protocol";
import { withApprove } from "../lib/decision";
import { and, desc, eq, gte, like, lt, lte, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { agents, audit, auditExports, groups, orgs, policies, workflows } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, orgAuth } from "../lib/auth";
import { invalid, notFound } from "../lib/errors";
import { requireOrgFeature } from "../lib/org";
import { parse } from "../lib/validate";
import { overview, rollupDay } from "../services/analytics";
import { CHANNEL_PREFIX } from "../lib/events";
import { kdeps } from "../services/knowledge";
import { approvalPasskeyOptions, decideApproval, listApprovals } from "../services/approvals";
import { createExport, exportDto } from "@closed";
import { writeAudit } from "../services/audit";
import { kill } from "../services/kill";
import { BrowserPolicyBody, orgBrowserPolicy, setLegalHold, setOrgSetting } from "../services/trust";
import { orgDlpSettings } from "../services/dlp";
import { DlpSettings } from "@hermes/protocol";
import { callerOf, pathId } from "./agents";

const policyDto = (p: typeof policies.$inferSelect): PolicyDto => ({
  id: p.id, scope: p.scope, scopeId: p.scopeId, rules: p.rules as PolicyDto["rules"], updatedBy: p.updatedBy, updatedAt: p.updatedAt.toISOString(),
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function governanceRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const member = { preHandler: hooks.requireOrg };
  const perm = (p: string) => ({ preHandler: hooks.requirePermission(p) });

  // ---- policies
  app.get<{ Querystring: { scope?: string; scopeId?: string } }>("/v1/policies", perm("policy.manage"), async (req) => {
    const q = parse(z.object({ scope: z.enum(POLICY_SCOPES).optional(), scopeId: z.string().max(80).optional() }), req.query);
    const conds: SQL[] = [eq(policies.orgId, orgAuth(req).org.id)];
    if (q.scope) conds.push(eq(policies.scope, q.scope));
    if (q.scopeId) conds.push(eq(policies.scopeId, q.scopeId));
    return { policies: (await ctx.db.select().from(policies).where(and(...conds)).orderBy(policies.scope)).map(policyDto) };
  });
  app.put("/v1/policies", perm("policy.manage"), async (req) => {
    const b = parse(PutPolicyBody, req.body);
    const orgId = orgAuth(req).org.id;
    const scopeId = b.scope === "org" ? null : b.scopeId ?? null;
    if (b.scope !== "org" && !scopeId) throw invalid("scopeId is required for this scope");
    if (b.scope === "role" && !(ROLES as readonly string[]).includes(scopeId!)) throw invalid("Unknown role");
    if (["group", "agent", "workflow"].includes(b.scope)) {
      if (!UUID.test(scopeId!)) throw invalid("scopeId must be an id");
      const table = b.scope === "group" ? groups : b.scope === "agent" ? agents : workflows;
      const idCol = b.scope === "agent" ? agents.userId : b.scope === "group" ? groups.id : workflows.id;
      const [hit] = await ctx.db.select({ id: idCol }).from(table).where(and(eq(idCol, scopeId!), eq(table.orgId, orgId)));
      if (!hit) throw invalid(`Unknown ${b.scope}`);
    }
    const t = new Date(ctx.clock.now());
    const [before] = await ctx.db.select().from(policies).where(and(eq(policies.orgId, orgId), eq(policies.scope, b.scope), scopeId ? eq(policies.scopeId, scopeId) : eq(policies.scope, "org")));
    const [row] = before
      ? await ctx.db.update(policies).set({ rules: b.rules, updatedBy: userAuth(req).user.id, updatedAt: t }).where(eq(policies.id, before.id)).returning()
      : await ctx.db.insert(policies).values({ orgId, scope: b.scope, scopeId, rules: b.rules, updatedBy: userAuth(req).user.id, updatedAt: t }).returning();
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId, actor: `device:${userAuth(req).deviceId}`, action: "policy.update", target: row!.id, meta: { scope: b.scope, scopeId, before: before?.rules ?? null, after: b.rules } });
    return policyDto(row!);
  });

  // ---- approvals
  app.get<{ Querystring: Record<string, string> }>("/v1/approvals", member, async (req) => {
    const q = parse(z.object({ status: z.enum(["pending", "approved", "denied", "expired"]).optional(), all: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(500).optional() }), req.query);
    return { approvals: await listApprovals(ctx, callerOf(req), { status: q.status, all: q.all === "true", limit: q.limit }) };
  });
  app.post<{ Params: { id: string } }>("/v1/approvals/:id/passkey-options", member, async (req) => approvalPasskeyOptions(ctx, callerOf(req), pathId(req.params.id, "Approval")));
  app.post<{ Params: { id: string } }>("/v1/approvals/:id/decide", { preHandler: hooks.requireOrg, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) =>
    decideApproval(ctx, callerOf(req), pathId(req.params.id, "Approval"), parse(DecideBody, withApprove(req.body))));

  // ---- kill switch
  app.post("/v1/orgs/current/kill", perm("policy.manage"), async (req) => {
    const b = parse(KillBody, req.body);
    return kill(ctx, callerOf(req), b);
  });

  // ---- audit (GET /v1/audit stays the caller's own log; the org log lives here)
  app.get<{ Querystring: Record<string, string> }>("/v1/orgs/current/audit", perm("audit.read"), async (req, reply) => {
    reply.header("cache-control", "no-store");
    const q = parse(AuditQuery, req.query);
    const conds: SQL[] = [eq(audit.orgId, orgAuth(req).org.id)];
    if (q.actor) conds.push(eq(audit.actor, q.actor));
    if (q.userId) conds.push(eq(audit.userId, q.userId));
    if (q.action) conds.push(q.action.endsWith("*") ? like(audit.action, `${q.action.slice(0, -1).replace(/[%_\\]/g, "\\$&")}%`) : eq(audit.action, q.action));
    if (q.from) conds.push(gte(audit.at, new Date(q.from)));
    if (q.to) conds.push(lte(audit.at, new Date(q.to)));
    if (q.cursor) conds.push(lt(audit.id, q.cursor));
    const rows = await ctx.db.select().from(audit).where(and(...conds)).orderBy(desc(audit.id)).limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const events: AuditEventDto[] = page.map((r) => ({
      id: r.id, at: r.at.toISOString(), actor: r.actor, action: r.action, userId: r.userId, target: r.target, onBehalfOf: r.onBehalfOf,
      evidenceRef: r.evidenceRef, meta: (r.meta as Record<string, unknown> | null) ?? null,
    }));
    return { events, nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null };
  });

  // Evidence objects behind an audit event's `evidenceRef` (workflow step evidence, screenshots), streamed from the
  // knowledge blob store. Keys are `<orgId>/…`, so a ref from another org (or anything malformed) is a 404.
  app.get<{ Params: { ref: string } }>("/v1/orgs/current/audit/evidence/:ref", perm("audit.read"), async (req, reply) => {
    const ref = req.params.ref;
    const orgId = orgAuth(req).org.id;
    if (!ref.startsWith(`${orgId}/`) || ref.includes("..") || ref.length > 400) throw notFound("Evidence not found (it may be past retention)");
    const blob = await kdeps(ctx).blobs.getBlob(ref).catch(() => null);
    if (!blob) throw notFound("Evidence not found (it may be past retention)");
    return reply.header("content-type", blob.mime || "application/octet-stream").header("cache-control", "private, no-store")
      .header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox")
      .send(Buffer.from(blob.bytes));
  });

  app.get("/v1/audit/exports", perm("audit.read"), async (req) =>
    ({ exports: (await ctx.db.select().from(auditExports).where(eq(auditExports.orgId, orgAuth(req).org.id)).orderBy(auditExports.createdAt)).map(exportDto) }));
  app.post("/v1/audit/exports", perm("policy.manage"), async (req, reply) => {
    requireOrgFeature(orgAuth(req).org, "auditExport");
    const b = parse(AuditExportBody, req.body);
    const r = await createExport(ctx, orgAuth(req).org.id, userAuth(req).user.id, b);
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId: orgAuth(req).org.id, actor: `device:${userAuth(req).deviceId}`, action: "audit.export.create", target: r.id, meta: { kind: r.kind, config: r.config.public } });
    return reply.status(201).send(exportDto(r));
  });
  app.delete<{ Params: { id: string } }>("/v1/audit/exports/:id", perm("policy.manage"), async (req, reply) => {
    const id = pathId(req.params.id, "Export");
    const [r] = await ctx.db.delete(auditExports).where(and(eq(auditExports.id, id), eq(auditExports.orgId, orgAuth(req).org.id))).returning();
    if (!r) throw notFound("Export not found");
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId: orgAuth(req).org.id, actor: `device:${userAuth(req).deviceId}`, action: "audit.export.delete", target: id, meta: { kind: r.kind } });
    return reply.status(204).send();
  });

  // ---- trust: DLP, browser domains, legal hold (E2.6/E2.7)
  app.get("/v1/orgs/current/trust", perm("audit.read"), async (req) => {
    const o = orgAuth(req).org;
    const [row] = await ctx.db.select({ legalHold: orgs.legalHold, settings: orgs.settings }).from(orgs).where(eq(orgs.id, o.id));
    return { dlp: orgDlpSettings(row!.settings), browserDomains: orgBrowserPolicy(row!.settings), legalHold: row!.legalHold, retentionDays: (row!.settings as { retentionDays?: number }).retentionDays ?? null };
  });
  app.put("/v1/orgs/current/dlp", perm("policy.manage"), async (req) => { requireOrgFeature(orgAuth(req).org, "dlp"); return setOrgSetting(ctx, callerOf(req), "dlp", parse(DlpSettings, req.body)); });
  app.put("/v1/orgs/current/browser-policy", perm("policy.manage"), async (req) => setOrgSetting(ctx, callerOf(req), "browserDomains", parse(BrowserPolicyBody, req.body)));
  app.put("/v1/orgs/current/legal-hold", perm("policy.manage"), async (req) => {
    const b = parse(z.object({ on: z.boolean(), reason: z.string().max(500).optional() }), req.body);
    return setLegalHold(ctx, callerOf(req), b.on, b.reason);
  });

  // ---- analytics
  app.get<{ Querystring: Record<string, string> }>("/v1/analytics/overview", perm("audit.read"), async (req) => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const q = parse(z.object({ from: day.optional(), to: day.optional() }), req.query);
    const to = q.to ?? new Date(ctx.clock.now()).toISOString().slice(0, 10);
    const from = q.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
    if (from > to) throw invalid("from must be on or before to");
    // Today's numbers are rolled up on read (at most once a minute per org), so a new workspace doesn't show zeros
    // until the hourly job runs.
    const today = new Date(ctx.clock.now()).toISOString().slice(0, 10);
    if (to >= today && (await ctx.redis.set(`${CHANNEL_PREFIX}:analytics:fresh:${orgAuth(req).org.id}`, "1", "EX", 60, "NX").catch(() => null)) === "OK") {
      await rollupDay(ctx, orgAuth(req).org.id, today).catch((err) => ctx.log.warn({ err: String(err) }, "analytics rollup on read failed"));
    }
    return overview(ctx, orgAuth(req).org.id, from, to);
  });
}
