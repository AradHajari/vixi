// Vixi AI for Work helpers: membership lookup, seats, agent users, domain auto-join, org LiteLLM budget.
import { orgDlpSettings } from "../services/dlp";
import {
  DEFAULT_ORG_SETTINGS, orgHasFeature, ROLE_PERMISSIONS, orgUpgradeMessage, pooledCreditsCents, SEAT_FREE_ROLES, usesSeat, type Membership, type Org, type OrgFeature, type OrgPlanId, type Role, type SeatShortage,
} from "@hermes/protocol";
import { and, eq, gt, inArray, isNotNull, isNull, ne, notInArray, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import type { Db } from "../db";
import { devices, invites, memberships, orgDomains, orgs, planState, refreshTokens, spaceMembers, spaces, users } from "../db/schema";
import { refreshSpaceAcls, trimAgentSpaces } from "../services/agent-spaces";
import { writeAudit } from "../services/audit";
import { applyEntitlements } from "../services/entitlements";
import { handoffMemories } from "../services/knowledge/memories";
import { detachOrgKey, syncOrgTeam } from "../services/litellm";
import { orgGrantId, orgPaid } from "../services/plan";
import { conflict, HttpError } from "./errors";
import { AGENT_EMAIL_DOMAIN, selfHosted } from "./server-identity";

/** A caller may grant or manage a role only if it doesn't exceed their own permissions (no self-escalation). */
export const roleWithin = (caller: Role, target: Role) => ROLE_PERMISSIONS[target].every((p) => ROLE_PERMISSIONS[caller].includes(p));

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Q = Db | Tx;
export type OrgRow = typeof orgs.$inferSelect;
export type MembershipRow = typeof memberships.$inferSelect;

export { AGENT_EMAIL_DOMAIN };
/** Not a valid argon2 hash: password sign-in can never succeed. */
export const UNUSABLE_PASSWORD = "!agent";

export const orgDto = (o: OrgRow): Org => ({
  id: o.id, name: o.name, slug: o.slug, kind: o.kind, plan: o.plan, seats: o.seats, settings: o.settings ?? {}, createdAt: o.createdAt.toISOString(),
});
export const membershipDto = (m: MembershipRow): Membership => ({
  orgId: m.orgId, userId: m.userId, role: m.role as Role, status: m.status, createdAt: m.createdAt.toISOString(),
});

/** 403 upgrade_required unless the org's plan includes the feature (Business and up). */
export function requireOrgFeature(org: { plan: OrgPlanId }, f: OrgFeature) {
  if (!selfHosted && !orgHasFeature(org.plan, f)) throw new HttpError(403, "upgrade_required", orgUpgradeMessage(f));
}

/** The caller's active membership in a live org (v1: at most one). */
export async function activeMembership(db: Q, userId: string): Promise<{ org: OrgRow; membership: MembershipRow } | null> {
  const [r] = await db.select({ org: orgs, membership: memberships }).from(memberships).innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), isNull(orgs.deletedAt))).limit(1);
  return r ?? null;
}

export function slugify(s: string): string {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "org";
}

/** Paid seats in use: people (never agents) with a seat-using role, active or invited, plus pending invites. */
export async function seatsUsed(db: Q, orgId: string, now: Date): Promise<number> {
  const free = [...SEAT_FREE_ROLES];
  const [m] = await db.select({ n: sql<number>`count(*)::int` }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(users.kind, "person"), ne(memberships.status, "suspended"), notInArray(memberships.role, free)));
  const [i] = await db.select({ n: sql<number>`count(*)::int` }).from(invites)
    .where(and(eq(invites.orgId, orgId), isNull(invites.acceptedAt), gt(invites.expiresAt, now), notInArray(invites.role, free)));
  return (m?.n ?? 0) + (i?.n ?? 0);
}

/** Locks the org row (serializes seat checks) and throws 402 when `extra` more seats don't fit. */
export async function reserveSeats(tx: Tx, orgId: string, extra: number, now: Date) {
  if (extra <= 0 || selfHosted) return;
  const [o] = await tx.select().from(orgs).where(eq(orgs.id, orgId)).for("update");
  const used = await seatsUsed(tx, orgId, now);
  if (used + extra > o!.seats) {
    // Structured so the invite dialog can offer "Add a seat and invite" right there (SeatShortage).
    const details: SeatShortage = { reason: "seats", used, total: o!.seats, needed: used + extra - o!.seats, plan: o!.plan };
    throw new HttpError(402, "upgrade_required", `No free seats (${used} of ${o!.seats} in use).`, { ...details });
  }
}

/**
 * Creates an agent user (AI teammate principal): kind='agent', unusable password, email `<slug>.<orgslug>@<AGENT_EMAIL_DOMAIN>`,
 * and an active 'member' membership. No instance is provisioned here (lazy).
 */
export async function createAgentUser(db: Q, orgId: string, name: string, now = new Date()): Promise<typeof users.$inferSelect> {
  const [o] = await db.select({ slug: orgs.slug }).from(orgs).where(eq(orgs.id, orgId));
  if (!o) throw new Error("org not found");
  const base = slugify(name);
  for (let i = 0; i < 50; i++) {
    const email = `${i ? `${base}-${i + 1}` : base}.${o.slug}@${AGENT_EMAIL_DOMAIN}`;
    const [u] = await db.insert(users).values({ email, name, passwordHash: UNUSABLE_PASSWORD, kind: "agent", orgId, createdAt: now })
      .onConflictDoNothing().returning();
    if (!u) continue;
    await db.insert(memberships).values({ orgId, userId: u.id, role: "member", status: "active", createdAt: now });
    return u;
  }
  throw new Error("could not allocate an agent email");
}

/** A person's personal Space in the org (owner_id = them, not discoverable); idempotent. */
export async function ensurePersonalSpace(db: Q, orgId: string, user: { id: string; name: string }, now = new Date()) {
  const [have] = await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.orgId, orgId), eq(spaces.kind, "personal"), eq(spaces.ownerId, user.id)));
  if (have) return have.id;
  const [sp] = await db.insert(spaces).values({
    orgId, kind: "personal", name: `${user.name}'s space`, ownerId: user.id, classification: "confidential", discoverable: false, createdAt: now,
  }).returning();
  await db.insert(spaceMembers).values({ spaceId: sp!.id, principalType: "user", principalId: user.id, role: "owner" });
  return sp!.id;
}

/**
 * Sign-up/sign-in hook: a person without an org whose email domain is verified with auto-join joins that org as a
 * member (or a free viewer when no seat is left). Returns the org id joined, if any.
 */
export async function autoJoin(ctx: Ctx, user: typeof users.$inferSelect): Promise<string | null> {
  if (user.kind !== "person") return null;
  const domain = user.email.split("@")[1]?.toLowerCase();
  if (!domain) return null;
  const [d] = await ctx.db.select({ orgId: orgDomains.orgId }).from(orgDomains).innerJoin(orgs, eq(orgs.id, orgDomains.orgId))
    .where(and(eq(orgDomains.domain, domain), isNotNull(orgDomains.verifiedAt), eq(orgDomains.autoJoin, true), isNull(orgs.deletedAt)));
  if (!d) return null;
  // Already in an org (any status, incl. suspended by an admin): never re-join automatically.
  const [any] = await ctx.db.select({ orgId: memberships.orgId }).from(memberships).where(eq(memberships.userId, user.id)).limit(1);
  if (any) return null;
  // Invited (to this org or another one): the invite's role and groups win, so the person joins by accepting it
  // instead of landing here as a member (an invited admin, viewer or guest would lose their role, and the pending
  // invite would hold a second seat).
  const [invited] = await ctx.db.select({ id: invites.id }).from(invites)
    .where(and(eq(invites.email, user.email.toLowerCase()), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date(ctx.clock.now())))).limit(1);
  if (invited) return null;
  const now = new Date(ctx.clock.now());
  const role = await ctx.db.transaction(async (tx) => {
    const [o] = await tx.select().from(orgs).where(eq(orgs.id, d.orgId)).for("update");
    const role: Role = selfHosted || (await seatsUsed(tx, d.orgId, now)) < o!.seats ? "member" : "viewer";
    const [m] = await tx.insert(memberships).values({ orgId: d.orgId, userId: user.id, role, status: "active", createdAt: now }).onConflictDoNothing().returning();
    if (!m) return null;
    await tx.update(users).set({ orgId: d.orgId }).where(eq(users.id, user.id));
    await ensurePersonalSpace(tx, d.orgId, user, now);
    return role;
  });
  if (!role) return null;
  await writeAudit(ctx.db, { userId: user.id, orgId: d.orgId, actor: "system", action: "org.member.auto_join", target: user.id, meta: { domain, role } });
  await syncOrgBudget(ctx, d.orgId);
  return d.orgId;
}

/** Pooled credits for `seats` paid seats on `plan`, in USD (LiteLLM budgets are in dollars). */
export const pooledBudgetUsd = (plan: OrgPlanId, seats: number) => (seats * pooledCreditsCents(plan)) / 100;

/**
 * Applies the org's LiteLLM team budget (caps on → pooled credits; overage on → no cap), attaches active members, and
 * brings members' model entitlements in line with the org plan (paid seats and AI teammates: the plan's models; free
 * viewers: their personal plan's). Only members whose key isn't on the right grant yet are touched.
 */
export async function syncOrgBudget(ctx: Ctx, orgId: string): Promise<boolean> {
  const [o] = await ctx.db.select().from(orgs).where(eq(orgs.id, orgId));
  if (!o) return false;
  const caps = { ...DEFAULT_ORG_SETTINGS.caps, ...((o.settings?.caps as object | undefined) ?? {}) };
  const members = await ctx.db.select({ id: memberships.userId, role: memberships.role }).from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.status, "active")));
  // Until a seat subscription is live the org grants nothing: no pooled budget, members stay on their own plans.
  const isPaid = await orgPaid(ctx.db, o);
  // Running instances of the members re-read their org context and plan now (a hot Work tool refresh, no restart).
  const refresh = () => ctx.orchestrator.refreshInstance(members.map((m) => m.id));
  if (!isPaid) { await syncOrgModels(ctx, o.plan, members, false); await refresh(); return true; }
  const paid = Math.max(1, o.seats);
  const ok = await syncOrgTeam(ctx, orgId, {
    alias: o.slug, maxBudgetUsd: caps.enabled && !caps.overage && !selfHosted ? pooledBudgetUsd(o.plan, paid) : null, memberIds: members.map((m) => m.id),
    dlp: orgDlpSettings(o.settings),
  });
  await syncOrgModels(ctx, o.plan, members, true);
  await refresh();
  return ok;
}

/** Re-applies entitlements for members whose LiteLLM key isn't on the grant their seat implies (see modelGrant). */
async function syncOrgModels(ctx: Ctx, plan: OrgPlanId, members: Array<{ id: string; role: string }>, paid: boolean) {
  if (!members.length) return;
  const want = orgGrantId(plan);
  const rows = await ctx.db.select({ userId: planState.userId, keyPlan: planState.keyPlan }).from(planState)
    .where(inArray(planState.userId, members.map((m) => m.id)));
  const keyPlan = new Map(rows.map((r) => [r.userId, r.keyPlan]));
  for (const m of members) {
    const kp = keyPlan.get(m.id);
    const stale = paid && usesSeat(m.role as Role) ? kp !== want : kp === undefined || kp === null || kp.startsWith("org:");
    if (stale) await applyEntitlements(ctx, m.id, "system:org").catch((err) => ctx.log.warn({ err: String(err), userId: m.id }, "org model entitlements failed"));
  }
}

/** Call inside the transaction that changes an owner: it locks the org row, so two owners demoting or removing each
 *  other at once are serialized and the second one sees the first one's change. */
export async function activeOwners(db: Q, orgId: string) {
  await db.execute(sql`select 1 from orgs where id = ${orgId} for update`);
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.role, "owner"), eq(memberships.status, "active")));
  return r?.n ?? 0;
}

/**
 * Offboarding (CONTRACT §2): suspend, drop group memberships, clear users.org_id, revoke delegations (once 0012 exists),
 * detach the model key from the org budget, audit. Used by DELETE /orgs/current/members/:id and SCIM deactivate/delete.
 */
export async function offboardMember(
  ctx: Ctx, orgId: string, u: { id: string; kind: string }, m: { role: string; status: string },
  by: { userId: string | null; actor: string; via?: string },
): Promise<number> {
  const t = new Date(ctx.clock.now());
  const trimmed: string[] = [];
  const revoked = await ctx.db.transaction(async (tx) => {
    if (m.role === "owner" && m.status === "active" && (await activeOwners(tx, orgId)) <= 1) throw conflict("An organization needs at least one owner");
    await tx.update(memberships).set({ status: "suspended" }).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, u.id)));
    await tx.execute(sql`delete from group_members gm using groups g where gm.group_id = g.id and g.org_id = ${orgId} and gm.user_id = ${u.id}`);
    if (u.kind === "person") await tx.update(users).set({ orgId: null }).where(and(eq(users.id, u.id), eq(users.orgId, orgId)));
    // Their AI teammates are trimmed to Spaces the (now suspended) owner can still read, which is none: they read no Spaces until a manager assigns some (agents.spaces_none).
    if (u.kind === "person") trimmed.push(...await trimAgentSpaces(tx, orgId, { ownerId: u.id }));
    // delegations arrives with 0012 (E2.1); guard until then.
    const [reg] = await tx.execute<{ t: string | null }>(sql`select to_regclass('public.delegations')::text as t`);
    if (!reg?.t) return 0;
    const rows = await tx.execute(sql`update delegations set revoked_at = ${t.toISOString()}::timestamptz where org_id = ${orgId} and (grantor_id = ${u.id} or agent_id = ${u.id}) and revoked_at is null returning id`);
    return rows.length;
  });
  await detachOrgKey(ctx, u.id, orgId);
  await refreshSpaceAcls(ctx, trimmed);
  await ctx.orchestrator.refreshInstance(u.id); // the member's running Vixi drops the org's tools now
  // Removed by an admin or the identity provider (not a self-leave): sign them out everywhere (every device, its
  // refresh tokens and open sockets), so an open app or a copied session can't keep using work access. They can sign
  // in again to their own, personal account.
  let sessionsRevoked = 0;
  if (u.kind === "person" && by.via !== "leave") {
    const ds = await ctx.db.update(devices).set({ revokedAt: t, revokedReason: "Removed from the organization" })
      .where(and(eq(devices.userId, u.id), isNull(devices.revokedAt))).returning({ id: devices.id });
    if (ds.length) await ctx.db.update(refreshTokens).set({ revokedAt: t }).where(and(inArray(refreshTokens.deviceId, ds.map((d) => d.id)), isNull(refreshTokens.revokedAt)));
    for (const d of ds) await ctx.events.revokeDevice(d.id);
    sessionsRevoked = ds.length;
  }
  // Back to their personal plan's models (AI teammates: none beyond Free).
  await applyEntitlements(ctx, u.id, by.actor).catch((err) => ctx.log.warn({ err: String(err), userId: u.id }, "revert model entitlements failed"));
  // E1.6 handoff: team work memories stay with the team; personal memories and the personal Space's sources go.
  const memoryHandoff = await handoffMemories(ctx, orgId, u.id);
  await writeAudit(ctx.db, {
    userId: by.userId, orgId, actor: by.actor, action: "org.member.offboard", target: u.id,
    meta: { role: m.role, kind: u.kind, delegationsRevoked: revoked, sessionsRevoked, memoryHandoff, ...(by.via ? { via: by.via } : {}) },
  });
  return revoked;
}

/** The org's system agent user (the first agent, created with the org); owns org-level vault items. */
export async function systemAgentId(db: Q, orgId: string): Promise<string> {
  const [a] = await db.select({ id: users.id }).from(users).where(and(eq(users.orgId, orgId), eq(users.kind, "agent")))
    .orderBy(users.createdAt, users.id).limit(1);
  if (!a) throw new Error("org has no system agent");
  return a.id;
}
