// Shopify Store Ops, operator view (docs/SHOPIFY.md). Admin only. Never returns tokens, vault ids or token hashes.
import { AGENT_CONNECTED_WINDOW_MS } from "@hermes/protocol";
import { and, count, desc, eq, gt, gte, inArray, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { shopifyAgentConnections, shopifyApprovals, shopifyChanges, shopifyCodingTasks, shopifyStores, users } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { notFound } from "../lib/errors";
import { parse } from "../lib/validate";

const DAY_MS = 86_400_000;
const AGENT_KINDS = ["claude_code", "codex"] as const;
const CLIENT_KINDS = ["hermes", "claude_code", "codex", "user"] as const;

export function adminShopifyRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const admin = { preHandler: hooks.requireAdmin };

  app.get("/v1/admin/shopify", admin, async () => {
    const now = ctx.clock.now();
    const since = new Date(now - DAY_MS);
    const live = new Date(now - AGENT_CONNECTED_WINDOW_MS);

    const byState = await ctx.db.select({ state: shopifyStores.state, n: count() }).from(shopifyStores).groupBy(shopifyStores.state);
    const st = Object.fromEntries(byState.map((r) => [r.state, r.n])) as Record<string, number>;
    const stores = { connected: st.connected ?? 0, needsAttention: st.needs_attention ?? 0, disconnected: st.disconnected ?? 0, total: byState.reduce((a, r) => a + r.n, 0) };

    const agentRows = await ctx.db.select({
      kind: shopifyAgentConnections.kind,
      total: count(),
      connected: sql<number>`count(*) filter (where ${shopifyAgentConnections.lastSeenAt} >= ${live.toISOString()}::timestamptz)::int`,
    }).from(shopifyAgentConnections).where(sql`${shopifyAgentConnections.revokedAt} is null`).groupBy(shopifyAgentConnections.kind);
    const agents = Object.fromEntries(AGENT_KINDS.map((k) => {
      const r = agentRows.find((x) => x.kind === k);
      return [k, { connected: r?.connected ?? 0, total: r?.total ?? 0 }];
    }));

    const [open] = await ctx.db.select({ n: count() }).from(shopifyApprovals)
      .where(and(eq(shopifyApprovals.status, "pending"), gt(shopifyApprovals.expiresAt, new Date(now))));

    const byClient = await ctx.db.select({ kind: shopifyChanges.clientKind, n: count() }).from(shopifyChanges)
      .where(gte(shopifyChanges.createdAt, since)).groupBy(shopifyChanges.clientKind);
    const changes24h = Object.fromEntries(CLIENT_KINDS.map((k) => [k, byClient.find((r) => r.kind === k)?.n ?? 0]));
    const [hi] = await ctx.db.select({ n: count() }).from(shopifyChanges).where(and(gte(shopifyChanges.createdAt, since), eq(shopifyChanges.risk, "high")));

    const failing = await ctx.db.select({ s: shopifyStores, email: users.email }).from(shopifyStores)
      .innerJoin(users, eq(users.id, shopifyStores.userId))
      .where(or(ne(shopifyStores.state, "connected"), eq(shopifyStores.lastCheckOk, false)))
      .orderBy(desc(shopifyStores.updatedAt)).limit(100);
    const failedDisconnected = failing.map(({ s, email }) => ({
      storeId: s.id, userId: s.userId, email, shop: s.shop, state: s.state,
      lastCheckAt: s.lastCheckAt?.toISOString() ?? null, lastCheckError: s.lastCheckError,
    }));

    return { stores, agents, openApprovals: open!.n, changes24h, highRisk24h: hi!.n, failedDisconnected };
  });

  app.get<{ Params: { userId: string } }>("/v1/admin/shopify/users/:userId", admin, async (req) => {
    const userId = parse(z.string().uuid(), req.params.userId);
    const [u] = await ctx.db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.id, userId));
    if (!u) throw notFound("No such user");
    const now = ctx.clock.now();

    const storeRows = await ctx.db.select().from(shopifyStores).where(eq(shopifyStores.userId, userId)).orderBy(desc(shopifyStores.createdAt));
    const stores = storeRows.map((s) => ({
      id: s.id, shop: s.shop, name: s.name, state: s.state, installKind: s.installKind, isDefault: s.isDefault,
      scopes: s.scopes, plan: s.plan, currency: s.currency, approvalMode: s.approvalMode, confirmHighRisk: s.confirmHighRisk,
      lastCheckAt: s.lastCheckAt?.toISOString() ?? null, lastCheckOk: s.lastCheckOk, lastCheckError: s.lastCheckError,
      createdAt: s.createdAt.toISOString(),
    }));

    const agentRows = await ctx.db.select().from(shopifyAgentConnections).where(eq(shopifyAgentConnections.userId, userId)).orderBy(desc(shopifyAgentConnections.createdAt));
    const shopOf = new Map(storeRows.map((s) => [s.id, s.shop]));
    const agents = agentRows.map((a) => ({
      id: a.id, storeId: a.storeId, shop: shopOf.get(a.storeId) ?? null, kind: a.kind, label: a.label,
      tokenPrefix: a.tokenPrefix, // prefix only; the hash never leaves the database
      createdAt: a.createdAt.toISOString(), lastSeenAt: a.lastSeenAt?.toISOString() ?? null, lastToolName: a.lastToolName,
      revokedAt: a.revokedAt?.toISOString() ?? null,
      connected: !a.revokedAt && !!a.lastSeenAt && now - a.lastSeenAt.getTime() <= AGENT_CONNECTED_WINDOW_MS,
    }));

    const changeRows = await ctx.db.select({
      id: shopifyChanges.id, storeId: shopifyChanges.storeId, shop: shopifyChanges.shop, seq: shopifyChanges.seq,
      clientKind: shopifyChanges.clientKind, clientLabel: shopifyChanges.clientLabel, title: shopifyChanges.title,
      risk: shopifyChanges.risk, status: shopifyChanges.status, approval: shopifyChanges.approval, createdAt: shopifyChanges.createdAt,
    }).from(shopifyChanges).where(eq(shopifyChanges.userId, userId)).orderBy(desc(shopifyChanges.createdAt), desc(shopifyChanges.seq)).limit(50);
    const changes = changeRows.map((c) => ({
      id: c.id, storeId: c.storeId, shop: c.shop, seq: c.seq, client: { kind: c.clientKind, label: c.clientLabel },
      title: c.title, risk: c.risk, status: c.status, approval: c.approval, createdAt: c.createdAt.toISOString(),
    }));

    const taskRows = await ctx.db.select().from(shopifyCodingTasks).where(eq(shopifyCodingTasks.userId, userId)).orderBy(desc(shopifyCodingTasks.createdAt)).limit(50);
    const claimers = taskRows.map((t) => t.claimedBy).filter((x): x is string => !!x);
    const claimerRows = claimers.length ? await ctx.db.select({ id: shopifyAgentConnections.id, kind: shopifyAgentConnections.kind, label: shopifyAgentConnections.label }).from(shopifyAgentConnections).where(inArray(shopifyAgentConnections.id, claimers)) : [];
    const codingTasks = taskRows.map((t) => ({
      id: t.id, storeId: t.storeId, shop: shopOf.get(t.storeId) ?? null, title: t.title, preferredKind: t.preferredKind, status: t.status,
      claimedBy: claimerRows.find((c) => c.id === t.claimedBy) ?? null, error: t.error,
      createdAt: t.createdAt.toISOString(), finishedAt: t.finishedAt?.toISOString() ?? null,
    }));

    return { user: u, stores, agents, changes, codingTasks };
  });
}
