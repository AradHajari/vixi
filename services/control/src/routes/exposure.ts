// Exposure report API (E1.7, CONTRACT §2 "Exposure"). Admins with policy.manage (owner, admin, security_admin).
//   POST /v1/exposure/scan {sourceId} | {connectionRef: "org:<id>"}  → BullMQ `exposure-scan` job (inline in tests/dev)
//   GET  /v1/exposure/findings?status=&severity=&provider=&kind=&sourceId=  → {findings, summary}
//   GET  /v1/exposure/summary  → counts by severity, top 10 risks, headline
//   POST /v1/exposure/findings/:id/fix     → the finding (idempotent; audited)
//   POST /v1/exposure/findings/:id/ignore {reason?} → the finding (audited)
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { exposureFindings, orgConnections, sources, spaces } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, orgAuth } from "../lib/auth";
import { conflict, HttpError, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { exposureSourceFor, exposureSummary, fixFinding, ignoreFinding, listFindings, runExposureScan, SCANNABLE } from "../services/exposure";
import { isUuid } from "../services/knowledge/acl";
import { ConnectorError } from "../services/knowledge/connectors/types";
import { kdeps } from "../services/knowledge/deps";
import { InlineQueue } from "../services/knowledge/queue";

const ScanBody = z.union([
  z.object({ sourceId: z.string().uuid() }).strict(),
  z.object({ connectionRef: z.string().regex(/^org:[0-9a-f-]{36}$/i) }).strict(),
]);
const IgnoreBody = z.object({ reason: z.string().trim().max(500).optional() });
const Filters = z.object({
  status: z.enum(["open", "fixed", "ignored"]).optional(),
  severity: z.enum(["low", "medium", "high", "critical"]).optional(),
  provider: z.string().regex(/^[a-z]{2,20}$/).optional(),
  kind: z.enum(["link_public", "anyone_in_org", "external_guest", "secret_in_channel", "everyone_group", "stale_share"]).optional(),
  sourceId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});
/** Org connection provider → the source provider the report scans. */
const CONNECTION_SCAN: Record<string, string> = { google: "drive", slack: "slack", notion: "notion", github: "github" };

export function exposureRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const admin = { preHandler: hooks.requirePermission("policy.manage") };
  const actor = (req: FastifyRequest) => ({ userId: userAuth(req).user.id, email: userAuth(req).user.email, label: `device:${userAuth(req).deviceId}` });
  const orgId = (req: FastifyRequest) => orgAuth(req).org.id;
  const sourceError = (err: unknown): never => {
    if (err instanceof HttpError) throw err;
    if (err instanceof ConnectorError) throw new HttpError(502, "upstream_error", `The source couldn't be scanned: ${err.message}`);
    throw err;
  };

  app.post("/v1/exposure/scan", { ...admin, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = parse(ScanBody, req.body);
    const org = orgId(req);
    let src: typeof sources.$inferSelect | undefined;
    if ("sourceId" in b) {
      [src] = await ctx.db.select().from(sources).where(and(eq(sources.id, b.sourceId), eq(sources.orgId, org)));
      if (!src) throw notFound("Source not found");
    } else {
      // The free report: one connected workspace app is enough (no Space or source setup needed).
      const [c] = await ctx.db.select().from(orgConnections).where(and(eq(orgConnections.id, b.connectionRef.slice(4)), eq(orgConnections.orgId, org), eq(orgConnections.status, "active")));
      const provider = c ? CONNECTION_SCAN[c.provider] : undefined;
      if (!c) throw notFound("Connection not found");
      if (!provider) throw invalid(`The Exposure report doesn't cover ${c.provider} yet`);
      const [company] = await ctx.db.select().from(spaces).where(and(eq(spaces.orgId, org), eq(spaces.kind, "company"))).orderBy(spaces.createdAt).limit(1);
      if (!company) throw conflict("Create the company Space first");
      src = await exposureSourceFor(ctx, org, company.id, b.connectionRef, provider, userAuth(req).user.id);
    }
    if (!SCANNABLE.includes(src.provider)) throw invalid(`The Exposure report doesn't cover ${src.provider} sources yet (it covers ${SCANNABLE.join(", ")})`);
    const queue = kdeps(ctx).queue;
    if (queue instanceof InlineQueue) {
      // No worker (tests, single-box dev): run it now so errors reach the caller.
      await runExposureScan(ctx, src.id, userAuth(req).user.id).catch(sourceError);
    } else {
      await queue.add({ name: "exposure-scan", sourceId: src.id, requestedBy: userAuth(req).user.id });
    }
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(exposureFindings)
      .where(and(eq(exposureFindings.sourceId, src.id), eq(exposureFindings.status, "open"))) as [{ n: number }];
    const done = queue instanceof InlineQueue;
    return reply.status(done ? 200 : 202).send({ sourceId: src.id, provider: src.provider, status: done ? "done" : "queued", findings: n, summary: await exposureSummary(ctx, org) });
  });

  app.get("/v1/exposure/findings", admin, async (req) => {
    const f = parse(Filters, req.query ?? {});
    return { findings: await listFindings(ctx, orgId(req), f), summary: await exposureSummary(ctx, orgId(req)) };
  });

  app.get("/v1/exposure/summary", admin, async (req) => exposureSummary(ctx, orgId(req)));

  app.post<{ Params: { id: string } }>("/v1/exposure/findings/:id/fix", { ...admin, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    if (!isUuid(req.params.id)) throw notFound("Finding not found");
    return fixFinding(ctx, orgId(req), req.params.id, actor(req)).catch(sourceError);
  });

  app.post<{ Params: { id: string } }>("/v1/exposure/findings/:id/ignore", admin, async (req) => {
    if (!isUuid(req.params.id)) throw notFound("Finding not found");
    const b = parse(IgnoreBody, req.body ?? {});
    return ignoreFinding(ctx, orgId(req), req.params.id, actor(req), b.reason);
  });
}
