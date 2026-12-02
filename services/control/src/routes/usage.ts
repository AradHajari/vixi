// Settings → Usage (docs/BILLING.md "Usage and cost"): GET /v1/usage[/items] for the signed-in person; in an organization,
// roles with `usage.read` get /v1/orgs/current/usage (every member + AI teammate) and can open one member. Instances report
// helper sessions so their model calls count as helpers (POST /internal/instance/usage/sessions). The plan's daily
// allowance and where the person stands: GET /v1/usage/plan (the app) and GET /internal/instance/usage (the instance
// stops runs and refuses turns at the limit, and tells the assistant the plan and the rules).
import { USAGE_RANGES, USAGE_READ, type OrgUsageSummary, type PlanUsage, type UsageRange } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { agents, memberships, orgBilling, users } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, orgAuth, instanceAuth } from "../lib/auth";
import { notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { entitlement } from "../services/plan";
import { planUsageFor, withDisplayMoney } from "../services/plan-usage";
import { memberLines, publicSummary, recordUsageSessions, usageItems, usageSummary, validTz } from "../services/usage";

const Query = z.object({
  range: z.enum(USAGE_RANGES).default("period"),
  tz: z.string().max(64).optional(),
  cursor: z.string().max(12).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  member: z.string().uuid().optional(),
});
const SessionsBody = z.object({
  sessions: z.array(z.object({
    id: z.string().min(1).max(200), kind: z.literal("helper"), parentId: z.string().max(200).nullish(),
    runId: z.string().max(200).nullish(), label: z.string().max(200).nullish(),
  })).max(200),
});

export function usageRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const rateLimit = { max: 60, timeWindow: "1 minute" };
  const me = { preHandler: hooks.requireUser, config: { rateLimit } };
  const org = { preHandler: hooks.requirePermission(USAGE_READ), config: { rateLimit } };

  /** The person's billing period start (their plan's), or null → calendar month. */
  const personalPeriod = async (userId: string) => (await entitlement(ctx.db, userId, ctx.clock.now())).subscription?.currentPeriodStart ?? null;
  const orgPeriod = async (orgId: string) => {
    const [b] = await ctx.db.select().from(orgBilling).where(eq(orgBilling.orgId, orgId));
    if (!b?.currentPeriodEnd) return null;
    const d = new Date(b.currentPeriodEnd);
    if (b.interval === "year") d.setUTCFullYear(d.getUTCFullYear() - 1); else d.setUTCMonth(d.getUTCMonth() - 1);
    return d;
  };
  /** Everyone whose usage the org view shows: active members and the org's AI teammates. A suspended (former) member's
   *  usage rows carry no org, so after they leave their personal use is theirs alone. */
  const people = async (orgId: string) => {
    const ms = await ctx.db.select({ userId: users.id, name: users.name, email: users.email, kind: users.kind, role: memberships.role })
      .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.orgId, orgId), eq(memberships.status, "active")));
    const ag = await ctx.db.select({ userId: agents.userId, name: agents.name }).from(agents).where(eq(agents.orgId, orgId));
    const teammates = new Map(ag.map((a) => [a.userId, a.name]));
    // People, then AI teammates; the org's system agent (an agent user that is no teammate) holds vault items, not usage.
    return [
      ...ms.filter((m) => m.kind === "person").map((m) => ({ userId: m.userId, name: m.name || m.email || "", email: m.email, kind: "person" as const, role: m.role })),
      ...[...teammates].map(([userId, name]) => ({ userId, name, email: null, kind: "teammate" as const, role: null })),
    ];
  };
  const input = (q: z.infer<typeof Query>, userIds: string[], periodStart: Date | null) =>
    ({ userIds, range: q.range as UsageRange, tz: validTz(q.tz), periodStart });

  app.get("/v1/usage", me, async (req, reply) => {
    const q = parse(Query, req.query);
    const uid = userAuth(req).user.id;
    reply.header("cache-control", "no-store");
    return publicSummary(await usageSummary(ctx, input(q, [uid], await personalPeriod(uid))));
  });
  app.get("/v1/usage/items", me, async (req, reply) => {
    const q = parse(Query, req.query);
    const uid = userAuth(req).user.id;
    reply.header("cache-control", "no-store");
    return usageItems(ctx, { ...input(q, [uid], await personalPeriod(uid)), cursor: q.cursor, limit: q.limit });
  });

  app.get("/v1/orgs/current/usage", org, async (req, reply): Promise<OrgUsageSummary> => {
    const q = parse(Query, req.query);
    const orgId = orgAuth(req).org.id;
    const all = await people(orgId);
    const s = await usageSummary(ctx, input(q, all.map((p) => p.userId), await orgPeriod(orgId)));
    reply.header("cache-control", "no-store");
    return { ...publicSummary(s), members: memberLines(s._rows, s._rate, all) };
  });
  /** One member's summary (the same shape as /v1/usage); 404 for anyone outside the org. */
  app.get<{ Params: { userId: string } }>("/v1/orgs/current/usage/members/:userId", org, async (req, reply) => {
    const q = parse(Query, req.query);
    const orgId = orgAuth(req).org.id;
    const who = (await people(orgId)).find((p) => p.userId === req.params.userId);
    if (!who) throw notFound("Member not found");
    reply.header("cache-control", "no-store");
    return { ...publicSummary(await usageSummary(ctx, input(q, [who.userId], await orgPeriod(orgId)))), member: who };
  });
  app.get("/v1/orgs/current/usage/items", org, async (req, reply) => {
    const q = parse(Query, req.query);
    const orgId = orgAuth(req).org.id;
    const all = (await people(orgId)).map((p) => p.userId);
    const ids = q.member ? all.filter((id) => id === q.member) : all;
    if (q.member && !ids.length) throw notFound("Member not found");
    reply.header("cache-control", "no-store");
    return usageItems(ctx, { ...input(q, ids, await orgPeriod(orgId)), cursor: q.cursor, limit: q.limit, withUser: true });
  });

  app.get("/v1/usage/plan", me, async (req, reply): Promise<PlanUsage> => {
    reply.header("cache-control", "no-store");
    return withDisplayMoney(ctx, await planUsageFor(ctx, userAuth(req).user.id));
  });
  app.get("/internal/instance/usage", { preHandler: hooks.requireInstance }, async (req, reply): Promise<PlanUsage> => {
    reply.header("cache-control", "no-store");
    return planUsageFor(ctx, instanceAuth(req).userId);
  });

  app.post("/internal/instance/usage/sessions", { preHandler: hooks.requireInstance }, async (req) => {
    const b = parse(SessionsBody, req.body);
    return recordUsageSessions(ctx, instanceAuth(req).userId, b.sessions);
  });
}
