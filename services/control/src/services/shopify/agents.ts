// Agent tokens (docs/SHOPIFY.md "Agent tokens and coding tasks"): mint / verify / list / revoke the per-store bearer tokens
// Claude Code and Codex use against POST /mcp/shopify. The plaintext token exists once, in the create response.
import {
  AGENT_CONNECTED_WINDOW_MS, AGENT_SEEN_THROTTLE_MS, AGENT_TOKEN_PREFIX_LEN, AGENT_TOKEN_RE, MAX_ACTIVE_AGENTS,
  agentCommands, type AgentCommands, type AgentConnection, type AgentKind,
} from "@hermes/protocol";
import { and, asc, count, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { shopifyAgentConnections, shopifyStores } from "../../db/schema";
import { randomToken, safeEqual, sha256 } from "../../lib/crypto";
import { HttpError, notFound } from "../../lib/errors";
import { writeAudit } from "../audit";
import { emitShopifyEvent, releaseTasksForAgents } from "./coding";

export type AgentRow = typeof shopifyAgentConnections.$inferSelect;
export type StoreRow = typeof shopifyStores.$inferSelect;

export const AGENT_TOKEN_PREFIX = "tvx_sa_";

export function mintAgentToken(): { token: string; hash: string; prefix: string } {
  const token = `${AGENT_TOKEN_PREFIX}${randomToken(32)}`;
  return { token, hash: sha256(token), prefix: token.slice(0, AGENT_TOKEN_PREFIX_LEN) };
}

export const isConnected = (row: Pick<AgentRow, "lastSeenAt" | "revokedAt">, now: number) =>
  !row.revokedAt && !!row.lastSeenAt && now - row.lastSeenAt.getTime() <= AGENT_CONNECTED_WINDOW_MS;

export function agentDto(row: AgentRow, shop: string, now: number): AgentConnection {
  return {
    id: row.id, storeId: row.storeId, shop, kind: row.kind, label: row.label, tokenPrefix: row.tokenPrefix,
    createdAt: row.createdAt.toISOString(), lastSeenAt: row.lastSeenAt?.toISOString() ?? null, lastToolName: row.lastToolName,
    revokedAt: row.revokedAt?.toISOString() ?? null, connected: isConnected(row, now),
  };
}

async function ownedStore(ctx: Ctx, userId: string, storeId: string): Promise<StoreRow> {
  const [s] = await ctx.db.select().from(shopifyStores).where(and(eq(shopifyStores.id, storeId), eq(shopifyStores.userId, userId)));
  if (!s || s.state === "disconnected") throw notFound("Unknown store");
  return s;
}

export async function listAgents(ctx: Ctx, userId: string, storeId: string): Promise<AgentConnection[]> {
  const s = await ownedStore(ctx, userId, storeId);
  const rows = await ctx.db.select().from(shopifyAgentConnections)
    .where(and(eq(shopifyAgentConnections.storeId, storeId), eq(shopifyAgentConnections.userId, userId), isNull(shopifyAgentConnections.revokedAt)))
    .orderBy(asc(shopifyAgentConnections.createdAt));
  const now = ctx.clock.now();
  return rows.map((r) => agentDto(r, s.shop, now));
}

export async function createAgent(ctx: Ctx, userId: string, storeId: string, input: { kind: AgentKind; label: string }): Promise<{ agent: AgentConnection; token: string; commands: AgentCommands }> {
  const s = await ownedStore(ctx, userId, storeId);
  const m = mintAgentToken();
  const now = ctx.clock.now();
  const row = await ctx.db.transaction(async (tx) => {
    // Serialise per user so two parallel creates can't both slip under the cap.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"shopify-agents:" + userId}))`);
    const [{ n }] = await tx.select({ n: count() }).from(shopifyAgentConnections)
      .where(and(eq(shopifyAgentConnections.userId, userId), isNull(shopifyAgentConnections.revokedAt)));
    if (Number(n) >= MAX_ACTIVE_AGENTS) throw new HttpError(409, "agent_limit" as never, `You can connect up to ${MAX_ACTIVE_AGENTS} coding agents. Revoke one first.`);
    const [r] = await tx.insert(shopifyAgentConnections).values({
      userId, storeId, kind: input.kind, label: input.label, tokenHash: m.hash, tokenPrefix: m.prefix, createdAt: new Date(now),
    }).returning();
    return r!;
  });
  await writeAudit(ctx.db, { userId, actor: "user", action: "shopify.agent.create", target: row.id, meta: { storeId, shop: s.shop, kind: row.kind, label: row.label, tokenPrefix: row.tokenPrefix } });
  const agent = agentDto(row, s.shop, now);
  await emitShopifyEvent(ctx, userId, "shopify_agent", agent);
  return { agent, token: m.token, commands: agentCommands(ctx.env.HERMES_API_URL, m.token) };
}

export interface VerifiedAgent { conn: AgentRow; store: StoreRow }

/** Bearer token → connection + store, or null. Hash → indexed lookup → constant-time compare; revoked or disconnected = null. */
export async function verifyAgentToken(ctx: Ctx, token: string | null | undefined): Promise<VerifiedAgent | null> {
  if (!token || !AGENT_TOKEN_RE.test(token)) return null;
  const hash = sha256(token);
  const [row] = await ctx.db.select({ c: shopifyAgentConnections, s: shopifyStores }).from(shopifyAgentConnections)
    .innerJoin(shopifyStores, eq(shopifyStores.id, shopifyAgentConnections.storeId))
    .where(eq(shopifyAgentConnections.tokenHash, hash));
  if (!row) return null;
  if (!safeEqual(row.c.tokenHash, hash)) return null;
  if (row.c.revokedAt || row.s.state === "disconnected") return null;
  return { conn: row.c, store: row.s };
}

const seen = new Map<string, number>();

/** lastSeenAt / lastToolName, at most one write per AGENT_SEEN_THROTTLE_MS per connection (in-memory, then a conditional UPDATE). */
export async function touchAgent(ctx: Ctx, connId: string, tool: string | null): Promise<boolean> {
  const now = ctx.clock.now();
  const prev = seen.get(connId);
  if (prev !== undefined && now - prev < AGENT_SEEN_THROTTLE_MS && now >= prev) return false;
  if (seen.size > 5000) seen.clear();
  seen.set(connId, now);
  const cutoff = new Date(now - AGENT_SEEN_THROTTLE_MS);
  const res = await ctx.db.update(shopifyAgentConnections)
    .set({ lastSeenAt: new Date(now), ...(tool ? { lastToolName: tool } : {}) })
    .where(and(eq(shopifyAgentConnections.id, connId), isNull(shopifyAgentConnections.revokedAt),
      or(isNull(shopifyAgentConnections.lastSeenAt), lt(shopifyAgentConnections.lastSeenAt, cutoff))))
    .returning({ id: shopifyAgentConnections.id });
  return res.length > 0;
}

/** Test hook: forget the in-memory throttle. */
export const resetAgentSeenThrottle = () => seen.clear();

async function revokeRows(ctx: Ctx, rows: AgentRow[], actor: string, reason: string, shopOf: (r: AgentRow) => string) {
  const now = new Date(ctx.clock.now());
  for (const r of rows) {
    await ctx.db.update(shopifyAgentConnections).set({ revokedAt: now }).where(and(eq(shopifyAgentConnections.id, r.id), isNull(shopifyAgentConnections.revokedAt)));
    seen.delete(r.id);
    await writeAudit(ctx.db, { userId: r.userId, actor, action: "shopify.agent.revoke", target: r.id, meta: { storeId: r.storeId, kind: r.kind, label: r.label, reason } });
    await emitShopifyEvent(ctx, r.userId, "shopify_agent", agentDto({ ...r, revokedAt: now }, shopOf(r), now.getTime()));
  }
  if (rows.length) await releaseTasksForAgents(ctx, rows.map((r) => ({ id: r.id, userId: r.userId, storeId: r.storeId, kind: r.kind })), "agent_revoked");
}

/** DELETE /v1/shopify/agents/:id */
export async function revokeAgent(ctx: Ctx, userId: string, agentId: string): Promise<void> {
  const [row] = await ctx.db.select({ c: shopifyAgentConnections, shop: shopifyStores.shop }).from(shopifyAgentConnections)
    .innerJoin(shopifyStores, eq(shopifyStores.id, shopifyAgentConnections.storeId))
    .where(and(eq(shopifyAgentConnections.id, agentId), eq(shopifyAgentConnections.userId, userId)));
  if (!row) throw notFound("Unknown agent");
  if (row.c.revokedAt) return;
  await revokeRows(ctx, [row.c], "user", "revoked", () => row.shop);
}

/** Disconnecting a store: revoke every token it has and fail/cancel its coding tasks. Called by stores.ts `disconnectStore`. */
export async function revokeStoreAgents(ctx: Ctx, userId: string, storeId: string): Promise<number> {
  const [s] = await ctx.db.select({ shop: shopifyStores.shop }).from(shopifyStores).where(eq(shopifyStores.id, storeId));
  const rows = await ctx.db.select().from(shopifyAgentConnections)
    .where(and(eq(shopifyAgentConnections.storeId, storeId), eq(shopifyAgentConnections.userId, userId), isNull(shopifyAgentConnections.revokedAt)));
  await revokeRows(ctx, rows, "system", "store_disconnected", () => s?.shop ?? "");
  return rows.length;
}
