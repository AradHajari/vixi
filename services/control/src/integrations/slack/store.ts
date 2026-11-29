// Installs (slack_installs + org_connections + the bot token in the system agent's vault) and the Slack user → org
// person map (by verified email via users:read.email).
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { memberships, orgConnections, orgs, slackInstalls, slackUsers, users } from "../../db/schema";
import { writeAudit } from "../../services/audit";
import { orgKilled } from "../../services/policy";
import { DEAD_TOKEN_ERRORS, SlackApi, SlackApiError } from "./api";
import type { SlackQueue } from "./queue";

export const PROVIDER = "slack_work";
export const VAULT_SERVICE = "slack_work";
/** Slack user mappings (including "no match") are re-checked after this. */
export const MAP_TTL_MS = 24 * 3600_000;

export interface SlackDeps { fetch: typeof fetch; queue: SlackQueue }
const registry = new WeakMap<object, SlackDeps>();
export function setSlackDeps(ctx: Ctx, d: SlackDeps) { registry.set(ctx, d); }
export function sdeps(ctx: Ctx): SlackDeps {
  const d = registry.get(ctx);
  if (!d) throw new Error("slack integration not initialised");
  return d;
}

export type InstallRow = typeof slackInstalls.$inferSelect;
export interface Install extends InstallRow { api: SlackApi; orgName: string; killed: boolean }

/** The active install for a team (null when unknown, disabled, or the connector is paused by the kill switch). */
export async function installForTeam(ctx: Ctx, teamId: string): Promise<Install | null> {
  const [r] = await ctx.db.select({ i: slackInstalls, c: orgConnections, o: orgs }).from(slackInstalls)
    .innerJoin(orgConnections, eq(orgConnections.id, slackInstalls.connectionId)).innerJoin(orgs, eq(orgs.id, slackInstalls.orgId))
    .where(and(eq(slackInstalls.teamId, teamId), eq(slackInstalls.status, "active")));
  if (!r || r.c.status !== "active" || !r.c.vaultItemId || r.o.deletedAt) return null;
  return withApi(ctx, r.i, r.c.vaultItemId, r.o);
}

export async function installForOrg(ctx: Ctx, orgId: string): Promise<Install | null> {
  const [r] = await ctx.db.select({ i: slackInstalls }).from(slackInstalls).where(and(eq(slackInstalls.orgId, orgId), eq(slackInstalls.status, "active")));
  return r ? installForTeam(ctx, r.i.teamId) : null;
}

async function withApi(ctx: Ctx, i: InstallRow, vaultItemId: string, o: typeof orgs.$inferSelect): Promise<Install | null> {
  const owner = await vaultOwner(ctx, vaultItemId, i.orgId);
  if (!owner) return null;
  const item = await ctx.vault.get(owner, vaultItemId, { kinds: ["system"] }).catch(() => null);
  const token = item?.values.bot_token;
  if (!token) return null;
  return { ...i, api: new SlackApi(token, sdeps(ctx).fetch), orgName: o.name, killed: orgKilled(o.settings) };
}

/** The vault item must belong to an agent user of the same org (the system agent), never to a person. */
async function vaultOwner(ctx: Ctx, itemId: string, orgId: string): Promise<string | null> {
  const rows = await ctx.db.execute<{ user_id: string }>(
    sql`select v.user_id from vault_items v join users u on u.id = v.user_id where v.id = ${itemId} and u.kind = 'agent' and u.org_id = ${orgId}`);
  return rows[0]?.user_id ?? null;
}

/** Disables an install (uninstall, token revoked, dead token). Idempotent; audited once. */
export async function disableInstall(ctx: Ctx, teamId: string, reason: string, actor = "slack") {
  const [i] = await ctx.db.update(slackInstalls).set({ status: "disabled", disabledReason: reason, disabledAt: new Date(ctx.clock.now()), updatedAt: new Date(ctx.clock.now()) })
    .where(and(eq(slackInstalls.teamId, teamId), eq(slackInstalls.status, "active"))).returning();
  if (!i) return false;
  const [c] = await ctx.db.update(orgConnections).set({ status: "disabled" }).where(eq(orgConnections.id, i.connectionId)).returning();
  if (c?.vaultItemId) {
    const owner = await vaultOwner(ctx, c.vaultItemId, i.orgId);
    if (owner) await ctx.vault.delete(owner, c.vaultItemId, ["system"]).catch(() => undefined);
    await ctx.db.update(orgConnections).set({ vaultItemId: null }).where(eq(orgConnections.id, c.id));
  }
  await writeAudit(ctx.db, { orgId: i.orgId, actor, action: "slack.disable", target: teamId, meta: { reason } });
  return true;
}

/** Runs a Slack call for an install; a dead-token error disables the install and rethrows. */
export async function guard<T>(ctx: Ctx, inst: Install, fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (err) {
    if (err instanceof SlackApiError && DEAD_TOKEN_ERRORS.has(err.code)) await disableInstall(ctx, inst.teamId, err.code);
    throw err;
  }
}

export interface MappedUser { userId: string | null; email: string | null; isBot: boolean }

/** Slack user → active org person (by the Slack profile's email). Cached for a day, including misses. */
export async function mapSlackUser(ctx: Ctx, inst: Install, slackUserId: string): Promise<MappedUser> {
  const [cached] = await ctx.db.select().from(slackUsers).where(and(eq(slackUsers.teamId, inst.teamId), eq(slackUsers.slackUserId, slackUserId)));
  const fresh = cached && ctx.clock.now() - cached.updatedAt.getTime() < MAP_TTL_MS && cached.orgId === inst.orgId;
  let email = cached?.email ?? null;
  let isBot = cached?.isBot ?? false;
  if (!fresh) {
    const u = await guard(ctx, inst, () => inst.api.userInfo(slackUserId)).catch(() => null);
    if (!u) return { userId: null, email: null, isBot: false };
    isBot = !!(u.is_bot || u.id === "USLACKBOT");
    // Strangers (Slack Connect) and deleted users never map.
    email = !isBot && !u.deleted && !u.is_stranger ? u.profile?.email?.toLowerCase() ?? null : null;
  }
  const userId = email ? await personByEmail(ctx, inst.orgId, email) : null;
  if (!fresh || cached?.userId !== userId) {
    const t = new Date(ctx.clock.now());
    await ctx.db.insert(slackUsers).values({ teamId: inst.teamId, slackUserId, orgId: inst.orgId, userId, email, isBot, updatedAt: t })
      .onConflictDoUpdate({ target: [slackUsers.teamId, slackUsers.slackUserId], set: { orgId: inst.orgId, userId, email, isBot, updatedAt: t } });
  }
  return { userId, email, isBot };
}

async function personByEmail(ctx: Ctx, orgId: string, email: string): Promise<string | null> {
  const [m] = await ctx.db.select({ id: users.id }).from(users).innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(users.email, email), eq(users.kind, "person"), eq(memberships.orgId, orgId), eq(memberships.status, "active")));
  return m?.id ?? null;
}

/** Org person → their Slack user id in the org's workspace (cache first, then users.lookupByEmail). */
export async function slackIdFor(ctx: Ctx, inst: Install, userId: string): Promise<string | null> {
  const [hit] = await ctx.db.select().from(slackUsers).where(and(eq(slackUsers.teamId, inst.teamId), eq(slackUsers.userId, userId)));
  if (hit) return hit.slackUserId;
  const [u] = await ctx.db.select({ email: users.email, kind: users.kind }).from(users).where(eq(users.id, userId));
  if (!u || u.kind !== "person") return null;
  const s = await guard(ctx, inst, () => inst.api.lookupByEmail(u.email)).catch(() => null);
  if (!s || s.is_bot || s.deleted) return null;
  const m = await mapSlackUser(ctx, inst, s.id);
  return m.userId === userId ? s.id : null;
}
