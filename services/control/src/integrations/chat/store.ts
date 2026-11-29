// Teams / Google Chat installs (chat_installs + org_connections) and the chat user → org person map (chat_users).
// Teams installs are keyed by the Microsoft 365 tenant, Google Chat installs by each verified org domain. People map by
// the email the platform vouches for (Teams roster / Chat event), only to active members of the install's org; guests,
// people from another tenant / Workspace and bots never map.
import { and, eq, inArray } from "drizzle-orm";
import type { Ctx } from "../../context";
import { chatInstalls, chatUsers, memberships, orgConnections, orgs, users } from "../../db/schema";
import { writeAudit } from "../../services/audit";
import { orgKilled } from "../../services/policy";

export type ChatPlatform = "teams" | "gchat";
export const CHAT_PROVIDER: Record<ChatPlatform, string> = { teams: "teams_work", gchat: "gchat_work" };
export const PLATFORM_LABEL: Record<ChatPlatform, string> = { teams: "Microsoft Teams", gchat: "Google Chat" };
/** Mappings (including misses) are re-checked after this. */
export const MAP_TTL_MS = 24 * 3600_000;

export type InstallRow = typeof chatInstalls.$inferSelect;
export interface ChatInstall extends InstallRow { orgName: string; killed: boolean }

async function withOrg(ctx: Ctx, rows: Array<{ i: InstallRow; c: typeof orgConnections.$inferSelect; o: typeof orgs.$inferSelect }>): Promise<ChatInstall[]> {
  return rows.filter((r) => r.c.status === "active" && !r.o.deletedAt).map((r) => ({ ...r.i, orgName: r.o.name, killed: orgKilled(r.o.settings) }));
}

/** The active install for a tenant / domain (null when unknown, disabled, or its connector is paused by the kill switch). */
export async function installFor(ctx: Ctx, platform: ChatPlatform, externalId: string): Promise<ChatInstall | null> {
  const rows = await ctx.db.select({ i: chatInstalls, c: orgConnections, o: orgs }).from(chatInstalls)
    .innerJoin(orgConnections, eq(orgConnections.id, chatInstalls.connectionId)).innerJoin(orgs, eq(orgs.id, chatInstalls.orgId))
    .where(and(eq(chatInstalls.platform, platform), eq(chatInstalls.externalId, externalId.toLowerCase()), eq(chatInstalls.status, "active")));
  return (await withOrg(ctx, rows))[0] ?? null;
}

export async function installsForOrg(ctx: Ctx, platform: ChatPlatform, orgId: string): Promise<ChatInstall[]> {
  const rows = await ctx.db.select({ i: chatInstalls, c: orgConnections, o: orgs }).from(chatInstalls)
    .innerJoin(orgConnections, eq(orgConnections.id, chatInstalls.connectionId)).innerJoin(orgs, eq(orgs.id, chatInstalls.orgId))
    .where(and(eq(chatInstalls.platform, platform), eq(chatInstalls.orgId, orgId), eq(chatInstalls.status, "active")));
  return withOrg(ctx, rows);
}

/** Activates installs for an org (one per external id). A tenant / domain can only belong to one org. */
export async function activateInstalls(ctx: Ctx, o: { platform: ChatPlatform; orgId: string; userId: string; items: Array<{ externalId: string; name: string | null }>; scopes?: string[] }) {
  const t = new Date(ctx.clock.now());
  const ids = o.items.map((x) => x.externalId.toLowerCase());
  const taken = ids.length ? await ctx.db.select().from(chatInstalls).where(and(eq(chatInstalls.platform, o.platform), inArray(chatInstalls.externalId, ids), eq(chatInstalls.status, "active"))) : [];
  if (taken.some((x) => x.orgId !== o.orgId)) return { ok: false as const, reason: "taken" };
  let [conn] = await ctx.db.select().from(orgConnections).where(and(eq(orgConnections.orgId, o.orgId), eq(orgConnections.provider, CHAT_PROVIDER[o.platform]), eq(orgConnections.status, "active")));
  if (!conn) [conn] = await ctx.db.insert(orgConnections).values({ orgId: o.orgId, provider: CHAT_PROVIDER[o.platform], installedBy: o.userId, scopes: o.scopes ?? [], status: "active", createdAt: t }).returning();
  // Teams: one tenant per org; a different tenant replaces the old one.
  if (o.platform === "teams") {
    const old = await ctx.db.select().from(chatInstalls).where(and(eq(chatInstalls.platform, "teams"), eq(chatInstalls.orgId, o.orgId), eq(chatInstalls.status, "active")));
    for (const r of old) if (!ids.includes(r.externalId)) await disableInstall(ctx, "teams", r.externalId, "replaced", `user:${o.userId}`, { keepConnection: true });
  }
  for (const it of o.items) {
    await ctx.db.insert(chatInstalls).values({
      platform: o.platform, externalId: it.externalId.toLowerCase(), orgId: o.orgId, connectionId: conn!.id, name: it.name, status: "active", installedBy: o.userId, createdAt: t, updatedAt: t,
    }).onConflictDoUpdate({ target: [chatInstalls.platform, chatInstalls.externalId], set: {
      orgId: o.orgId, connectionId: conn!.id, name: it.name, status: "active", installedBy: o.userId, disabledReason: null, disabledAt: null, updatedAt: t,
    } });
  }
  await writeAudit(ctx.db, { userId: o.userId, orgId: o.orgId, actor: `user:${o.userId}`, action: `${o.platform}.install`, target: ids.join(",").slice(0, 200), meta: { connectionId: conn!.id } });
  return { ok: true as const, connectionId: conn!.id };
}

/** Disables one install (uninstall, removed from the tenant / Workspace). Idempotent; audited once. */
export async function disableInstall(ctx: Ctx, platform: ChatPlatform, externalId: string, reason: string, actor: string = platform, o: { keepConnection?: boolean } = {}) {
  const now = new Date(ctx.clock.now());
  const [i] = await ctx.db.update(chatInstalls).set({ status: "disabled", disabledReason: reason, disabledAt: now, updatedAt: now })
    .where(and(eq(chatInstalls.platform, platform), eq(chatInstalls.externalId, externalId.toLowerCase()), eq(chatInstalls.status, "active"))).returning();
  if (!i) return false;
  const left = await ctx.db.select({ id: chatInstalls.externalId }).from(chatInstalls).where(and(eq(chatInstalls.connectionId, i.connectionId), eq(chatInstalls.status, "active")));
  if (!left.length && !o.keepConnection) await ctx.db.update(orgConnections).set({ status: "disabled" }).where(eq(orgConnections.id, i.connectionId));
  await writeAudit(ctx.db, { orgId: i.orgId, actor, action: `${platform}.disable`, target: i.externalId, meta: { reason } });
  return true;
}

export interface ChatPerson {
  chatUserId: string;
  /** The email the platform vouches for right now (null/undefined = use the cached one). */
  email?: string | null;
  platformUserId?: string | null;
  isBot?: boolean;
  /** A guest / another tenant or Workspace: never maps. */
  external?: boolean;
  dmRef?: Record<string, string> | null;
}
export interface MappedChatUser { userId: string | null; email: string | null; isBot: boolean; external: boolean; platformUserId: string | null }

async function personByEmail(ctx: Ctx, orgId: string, email: string): Promise<string | null> {
  const [m] = await ctx.db.select({ id: users.id }).from(users).innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(users.email, email), eq(users.kind, "person"), eq(memberships.orgId, orgId), eq(memberships.status, "active")));
  return m?.id ?? null;
}

/**
 * Chat user → active org person. `allowedDomains` (Google Chat) restricts matches to the install's verified domains.
 * Cached for a day (misses too); a fresh email from the platform always wins.
 */
export async function mapChatUser(ctx: Ctx, platform: ChatPlatform, orgId: string, p: ChatPerson, o: { allowedDomains?: string[] } = {}): Promise<MappedChatUser> {
  const [cached] = await ctx.db.select().from(chatUsers).where(and(eq(chatUsers.platform, platform), eq(chatUsers.orgId, orgId), eq(chatUsers.chatUserId, p.chatUserId)));
  const fresh = !!cached && ctx.clock.now() - cached.updatedAt.getTime() < MAP_TTL_MS;
  const isBot = p.isBot ?? cached?.isBot ?? false;
  const external = p.external ?? cached?.external ?? false;
  let email = p.email !== undefined && p.email !== null ? p.email.toLowerCase() : fresh ? cached!.email : null;
  if (email && o.allowedDomains && !o.allowedDomains.includes(email.split("@")[1] ?? "")) email = null;
  const userId = email && !isBot && !external ? await personByEmail(ctx, orgId, email) : null;
  const platformUserId = p.platformUserId ?? cached?.platformUserId ?? null;
  const dmRef = p.dmRef ?? cached?.dmRef ?? null;
  const changed = !cached || !fresh || cached.userId !== userId || cached.email !== email || cached.platformUserId !== platformUserId
    || JSON.stringify(cached.dmRef ?? null) !== JSON.stringify(dmRef) || cached.isBot !== isBot || cached.external !== external;
  if (changed && (p.email !== undefined || p.platformUserId || p.dmRef || !cached)) {
    const t = new Date(ctx.clock.now());
    await ctx.db.insert(chatUsers).values({ platform, orgId, chatUserId: p.chatUserId, platformUserId, userId, email, isBot, external, dmRef, updatedAt: t })
      .onConflictDoUpdate({ target: [chatUsers.platform, chatUsers.orgId, chatUsers.chatUserId], set: { platformUserId, userId, email, isBot, external, dmRef, updatedAt: t } });
  }
  return { userId, email, isBot, external, platformUserId };
}

/** An org person's chat identity (for proactive messages), or null when they never used the app. */
export async function chatUserFor(ctx: Ctx, platform: ChatPlatform, orgId: string, userId: string) {
  const [r] = await ctx.db.select().from(chatUsers).where(and(eq(chatUsers.platform, platform), eq(chatUsers.orgId, orgId), eq(chatUsers.userId, userId)));
  return r ?? null;
}

export async function orgOfUser(ctx: Ctx, userId: string) {
  const [u] = await ctx.db.select({ orgId: users.orgId }).from(users).where(eq(users.id, userId));
  return u?.orgId ?? null;
}

/** GET /integrations/teams | /integrations/gchat: the org's install (active first, else the latest). */
export async function integrationView(ctx: Ctx, platform: ChatPlatform, orgId: string, configured: boolean) {
  const rows = await ctx.db.select().from(chatInstalls).where(and(eq(chatInstalls.platform, platform), eq(chatInstalls.orgId, orgId)));
  const active = rows.filter((r) => r.status === "active");
  const cur = active[0] ?? rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  if (!cur) return { configured, install: null };
  const group = active.length ? active : [cur];
  return { configured, install: {
    externalId: cur.externalId, name: cur.name, domains: platform === "gchat" ? group.map((r) => r.externalId).sort() : [],
    status: cur.status, disabledReason: cur.disabledReason, installedAt: cur.createdAt.toISOString(),
  } };
}

/** Active install rows of an org, even when the connector is paused (uninstall must still work). */
export function activeRows(ctx: Ctx, platform: ChatPlatform, orgId: string) {
  return ctx.db.select().from(chatInstalls).where(and(eq(chatInstalls.platform, platform), eq(chatInstalls.orgId, orgId), eq(chatInstalls.status, "active")));
}
