// W3.8 admin API (role=admin).
import { CHANNEL_PREFIX } from "../lib/events";
import { emptyState as emptyHelperState, RedisHelperStore, stats as helperStats } from "../services/cloud-helpers";
import { currencyExponent, type ActivitySnapshot } from "@hermes/protocol";
import { count, desc, eq, gte, ilike, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { alerts, devices, instances, ledger, users } from "../db/schema";
import { type AuthHooks, userDto, userAuth } from "../lib/auth";
import { notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { deleteTestAccount } from "../services/account-deletion";
import { writeAudit } from "../services/audit";
import { busyReasons, instanceState, readyLatency } from "../services/orchestrator";
import { adminDeleteOrg } from "../services/org-admin";
import { adminUsage } from "../services/usage-admin";

export function adminRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const admin = { preHandler: hooks.requireAdmin };
  const actor = (id: string) => `admin:${id}`;

  // Newest first. `limit` (default 1000, max 5000) / `offset` page through everyone; `q` searches email and name server-side,
  // so users beyond the first page are reachable.
  app.get<{ Querystring: { limit?: string; offset?: string; q?: string } }>("/v1/admin/users", admin, async (req) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(5000).default(1000), offset: z.coerce.number().int().min(0).default(0), q: z.string().trim().max(120).optional() }), req.query);
    const like = q.q ? `%${q.q.replace(/[%_\\]/g, "\\$&")}%` : null;
    const rows = await ctx.db.select({ u: users, i: instances }).from(users).leftJoin(instances, eq(instances.userId, users.id))
      .where(like ? or(ilike(users.email, like), ilike(users.name, like)) : undefined).orderBy(desc(users.createdAt)).limit(q.limit).offset(q.offset);
    const devs = await ctx.db.select({ userId: devices.userId, n: count() }).from(devices).where(isNull(devices.revokedAt)).groupBy(devices.userId);
    const dn = new Map(devs.map((d) => [d.userId, d.n]));
    return rows.map(({ u, i }) => ({ ...userDto(u), instance: i ? instanceState(i) : null, devices: dn.get(u.id) ?? 0 }));
  });

  app.get("/v1/admin/instances", admin, async () => {
    const rows = await ctx.db.select({ i: instances, email: users.email }).from(instances).innerJoin(users, eq(users.id, instances.userId)).orderBy(desc(instances.createdAt));
    return rows.map(({ i, email }) => ({
      id: i.id, userId: i.userId, email, serviceName: i.serviceName, ...instanceState(i), error: i.error,
      // What the instance is doing now (QA scripts refuse to roll an image under a running turn: scripts/port-*.py).
      busy: busyReasons(i.lastSnapshot as ActivitySnapshot | null),
      lastSnapshotAt: i.lastSnapshotAt?.toISOString() ?? null, nextCronFireAt: i.nextCronFireAt?.toISOString() ?? null,
      statusChangedAt: i.statusChangedAt.toISOString(), createdAt: i.createdAt.toISOString(),
    }));
  });

  // `?force=0` on sleep respects a busy instance (409) instead of draining it anyway; the default stays force.
  app.post<{ Params: { userId: string; action: string }; Querystring: { force?: string } }>("/v1/admin/instances/:userId/:action", admin, async (req) => {
    const userId = parse(z.string().uuid(), req.params.userId);
    const action = parse(z.enum(["wake", "sleep", "restart"]), req.params.action);
    if (!(await ctx.orchestrator.get(userId))) throw notFound("No instance for that user");
    const who = actor(userAuth(req).user.id);
    await writeAudit(ctx.db, { userId, actor: who, action: `admin.instance.${action}` });
    if (action === "wake") return ctx.orchestrator.wake(userId, who);
    if (action === "sleep") return ctx.orchestrator.sleep(userId, { force: req.query.force !== "0", actor: who, reason: "admin" });
    return ctx.orchestrator.restart(userId, who);
  });

  // Soft-deletes an organization (staging cleanup of eval orgs). `confirm` must be the org's slug.
  app.delete<{ Params: { orgId: string }; Querystring: { confirm?: string } }>("/v1/admin/orgs/:orgId", admin, async (req) =>
    adminDeleteOrg(ctx, parse(z.string().uuid(), req.params.orgId), String(req.query.confirm ?? ""), { userId: userAuth(req).user.id, actor: actor(userAuth(req).user.id) }));

  // Deletes a QA/eval throwaway account (crashed e2e runs clean up with it): `:account` is the user id or the email; only
  // @example.com, never an admin or the caller. Same teardown as DELETE /v1/me. Idempotent: gone already -> alreadyGone.
  app.delete<{ Params: { account: string } }>("/v1/admin/test-accounts/:account", admin, async (req) =>
    deleteTestAccount(ctx, parse(z.string().trim().min(1).max(254), req.params.account), { userId: userAuth(req).user.id, actor: actor(userAuth(req).user.id) }));

  app.get<{ Params: { userId: string } }>("/v1/admin/instances/:userId/env", admin, async (req) =>
    ({ env: await ctx.orchestrator.envShape(parse(z.string().uuid(), req.params.userId)) }));

  app.get<{ Params: { userId: string }; Querystring: { tail?: string } }>("/v1/admin/instances/:userId/logs", admin, async (req) => {
    const userId = parse(z.string().uuid(), req.params.userId);
    const tail = parse(z.coerce.number().int().min(1).max(5000).default(200), req.query.tail);
    return { lines: await ctx.orchestrator.logs(userId, tail) };
  });

  /** Worker RAM and who holds it: holders whose instance id is not in this environment's table belong to the other environment. */
  async function capacityReport() {
    const cap = await ctx.driver.capacity?.().catch(() => null);
    if (!cap) return null;
    const rows = await ctx.db.select({ id: instances.id, status: instances.status }).from(instances);
    const byId = new Map(rows.map((r) => [r.id, r.status]));
    const tally: Record<string, { count: number; bytes: number }> = {};
    for (const h of cap.holders ?? []) {
      const k = `${byId.get(h.instanceId) ?? "other-environment"}/${h.state}`;
      (tally[k] ??= { count: 0, bytes: 0 }).count++; tally[k]!.bytes += h.bytes;
    }
    const hibernate = await ctx.driver.hibernateStats?.().catch(() => null);
    return { totalBytes: cap.totalBytes, reservedBytes: cap.reservedBytes, holders: tally, ...(hibernate ? { hibernate: { ...hibernate, readyMs: readyLatency() } } : {}) };
  }

  /** Worker memory plus fair cloud helper leases (services/cloud-helpers.ts): this environment's and the other known ones in
   *  the same Redis (by REDIS_CHANNEL_PREFIX). */
  app.get("/v1/admin/capacity", admin, async (_req, reply) => {
    reply.header("cache-control", "no-store");
    const now = ctx.clock.now();
    const store = new RedisHelperStore(ctx.redis, CHANNEL_PREFIX);
    const by_env: Record<string, { used: number; waiting: number }> = {};
    for (const prefix of new Set([CHANNEL_PREFIX, "hermes", "hermes-staging"])) {
      by_env[prefix] = helperStats(await store.read(prefix).catch(() => emptyHelperState()), now);
    }
    const mine = by_env[CHANNEL_PREFIX]!;
    return { capacity: await capacityReport(), helpers: { global_used: mine.used, global_max: ctx.env.CLOUD_HELPERS_MAX, waiting: mine.waiting, by_env } };
  });

  app.get("/v1/admin/stats", admin, async () => {
    const [u] = await ctx.db.select({ n: count() }).from(users);
    const byStatus = await ctx.db.select({ status: instances.status, n: count() }).from(instances).groupBy(instances.status);
    const [d] = await ctx.db.select({ n: count() }).from(devices).where(isNull(devices.revokedAt));
    const monthStart = new Date(ctx.clock.now());
    monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
    const spendMinor = await ctx.db.select({ currency: ledger.currency, totalMinor: sql<number>`coalesce(sum(${ledger.amountMinor}),0)::float8` })
      .from(ledger).where(gte(ledger.createdAt, monthStart)).groupBy(ledger.currency);
    const spend = spendMinor.map((r) => ({ currency: r.currency, total: r.totalMinor / 10 ** currencyExponent(r.currency), totalMinor: r.totalMinor }));
    const [openAlerts] = await ctx.db.select({ n: count() }).from(alerts).where(isNull(alerts.resolvedAt));
    const instancesByStatus = Object.fromEntries(byStatus.map((r) => [r.status, r.n]));
    const awake = (instancesByStatus.running ?? 0) + (instancesByStatus.waking ?? 0) + (instancesByStatus.draining ?? 0);
    return {
      users: u!.n, devices: d!.n, instances: instancesByStatus, awake, openAlerts: openAlerts!.n,
      costs: {
        hourlyPerInstance: ctx.env.INSTANCE_HOURLY_COST, awakeHourly: +(awake * ctx.env.INSTANCE_HOURLY_COST).toFixed(4),
        monthlyIfAwake: +(awake * ctx.env.INSTANCE_HOURLY_COST * 730).toFixed(2)
      },
      paymentsThisMonth: spend,
      // Worker memory across all environments (swarm reservations), so an operator can see why wakes are being refused.
      capacity: await capacityReport(),
    };
  });

  /** Per-user tokens, cost (ours, from exact tokens), plan revenue → margin (docs/BILLING.md). Admin only. */
  app.get<{ Querystring: { days?: string } }>("/v1/admin/usage", admin, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const q = parse(z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }), req.query);
    return adminUsage(ctx, q.days);
  });

  app.get<{ Querystring: { limit?: string; offset?: string } }>("/v1/admin/alerts", admin, async (req) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(2000).default(200), offset: z.coerce.number().int().min(0).default(0) }), req.query);
    const rows = await ctx.db.select().from(alerts).orderBy(desc(alerts.createdAt)).limit(q.limit).offset(q.offset);
    return rows.map((a) => ({ ...a, createdAt: a.createdAt.toISOString(), resolvedAt: a.resolvedAt?.toISOString() ?? null }));
  });
}
