// Vixi AI for Work E0 (CONTRACT §2 "Org and members", "Org billing"): orgs, members, invites, groups, domains, billing.
import { promises as dns } from "node:dns";
import {
  CreateOrgBody, DEFAULT_ORG_SETTINGS, DomainBody, GroupBody, GroupMembersBody, InviteBody, OrgCheckoutBody, OrgCheckoutConfirmBody, PatchGroupBody,
  PatchMemberBody, PatchOrgBody, ROLE_PERMISSIONS, roleAllowedFor, SEAT_FREE_ROLES, usesSeat, domainTxtRecord, txtProvesDomain, DNS_TXT_MISSING,
  type InviteResult, type OrgCurrent, type OrgDomain, type OrgGroup, type OrgInvite, type OrgMember, type Role,
} from "@hermes/protocol";
import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Ctx } from "../context";
import {
  groupMembers, groups, invites, memberships, orgDomains, orgs, spaceMembers, spaces, users,
} from "../db/schema";
import type { AuthHooks, OrgInfo } from "../lib/auth";
import { userAuth, orgAuth } from "../lib/auth";
import { randomToken, sha256 } from "../lib/crypto";
import { conflict, forbidden, HttpError, invalid, notFound, schoolsOnly } from "../lib/errors";
import {
  activeMembership, activeOwners, roleWithin, createAgentUser, ensurePersonalSpace, membershipDto, offboardMember, orgDto, reserveSeats, seatsUsed, slugify,
  syncOrgBudget, type OrgRow, type Tx,
} from "../lib/org";
import { parse } from "../lib/validate";
import { writeAudit } from "../services/audit";
import { canSelfServeSchool } from "../services/edu/school";
import { orgBillingView, orgCheckout, orgCheckoutConfirm } from "@closed";
import { acceptInvite, createInvites, listInvites, myInvites, resendInvite } from "../services/invites";
import { applicablePolicies, groupIdsOf, mergeRules } from "../services/policy";

/** Consumer mail domains can't be claimed by an org. */
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.com"]);

export type TxtResolver = (domain: string) => Promise<string[][]>;
let txtResolver: TxtResolver = (d) => dns.resolveTxt(d);
/** Tests inject a fake DNS resolver. */
export function setTxtResolver(r: TxtResolver | null) { txtResolver = r ?? ((d) => dns.resolveTxt(d)); }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Path ids that aren't uuids are simply not found (instead of a Postgres cast error). */
const id = (s: string, what: string) => { if (!UUID.test(s)) throw notFound(`${what} not found`); return s; };
const oi = (req: FastifyRequest): OrgInfo => orgAuth(req);
const actor = (req: FastifyRequest) => `device:${userAuth(req).deviceId}`;
const now = (ctx: Ctx) => new Date(ctx.clock.now());

async function usage(ctx: Ctx, orgId: string) {
  const free = [...SEAT_FREE_ROLES];
  const rows = await ctx.db.select({ kind: users.kind, role: memberships.role }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), ne(memberships.status, "suspended")));
  const [p] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(invites).where(and(eq(invites.orgId, orgId), isNull(invites.acceptedAt), gt(invites.expiresAt, now(ctx))));
  return {
    members: rows.filter((r) => r.kind === "person" && !free.includes(r.role as Role)).length,
    viewers: rows.filter((r) => r.kind === "person" && free.includes(r.role as Role)).length,
    agents: rows.filter((r) => r.kind === "agent").length,
    pendingInvites: p?.n ?? 0,
  };
}

/** The strictest mode among the policies that apply to this person (org, their role, their groups). */
async function approvalCeiling(ctx: Ctx, orgId: string, userId: string, role: string): Promise<OrgCurrent["approvalCeiling"]> {
  const rows = await applicablePolicies(ctx, orgId, { userId, role, groupIds: await groupIdsOf(ctx, orgId, userId) });
  return mergeRules(rows.map((r) => r.rules as Parameters<typeof mergeRules>[0][number])).mode ?? null;
}

async function current(ctx: Ctx, org: OrgRow, m: OrgInfo["membership"]): Promise<OrgCurrent> {
  const used = await seatsUsed(ctx.db, org.id, now(ctx));
  return {
    org: orgDto(org), membership: membershipDto(m), permissions: [...ROLE_PERMISSIONS[m.role as Role]],
    seats: { total: org.seats, used, available: Math.max(0, org.seats - used) }, usage: await usage(ctx, org.id),
    approvalCeiling: await approvalCeiling(ctx, org.id, m.userId, m.role),
  };
}

async function uniqueSlug(tx: Tx, name: string) {
  const base = slugify(name);
  for (let i = 0; i < 20; i++) {
    const slug = i ? `${base}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}` : base;
    const [hit] = await tx.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug));
    if (!hit) return slug;
  }
  throw conflict("Couldn't pick a unique name; try another");
}

const domainDto = (d: typeof orgDomains.$inferSelect): OrgDomain => ({
  domain: d.domain, verifiedAt: d.verifiedAt?.toISOString() ?? null, autoJoin: d.autoJoin, txtRecord: domainTxtRecord(d.verifyToken),
});

async function groupsOf(ctx: Ctx, orgId: string, ids?: string[]) {
  const rows = await ctx.db.select().from(groups).where(ids ? and(eq(groups.orgId, orgId), inArray(groups.id, ids)) : eq(groups.orgId, orgId));
  return rows;
}

async function memberOf(ctx: Ctx, orgId: string, userId: string) {
  const [r] = await ctx.db.select({ m: memberships, u: users }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
  if (!r) throw notFound("Member not found");
  return r;
}

export function orgRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const perm = (p: string) => ({ preHandler: hooks.requirePermission(p) });

  // ---- org
  app.post("/v1/orgs", { preHandler: hooks.requireUser }, async (req, reply) => {
    const b = parse(CreateOrgBody, req.body);
    const user = userAuth(req).user;
    if (user.kind !== "person") throw forbidden("Agents can't create organizations");
    // Schools are sales-provisioned (Vixi AI for Education v1 is personal): only platform admins create them while
    // EDU_CLASSES_ENABLED is off (plus EDU_SCHOOL_SELF_SERVE_EMAILS accounts on staging, for QA).
    if (b.kind === "school" && !canSelfServeSchool({ envOn: ctx.env.EDU_CLASSES_ENABLED, isAdmin: user.role === "admin", email: user.email, selfServe: ctx.env.EDU_SCHOOL_SELF_SERVE_EMAILS })) throw schoolsOnly();
    if (await activeMembership(ctx.db, user.id)) throw conflict("You're already in an organization");
    if (b.domain && FREE_MAIL.has(b.domain)) throw invalid("Use your organization's own domain");
    const t = now(ctx);
    const org = await ctx.db.transaction(async (tx) => {
      const [o] = await tx.insert(orgs).values({
        name: b.name, slug: await uniqueSlug(tx, b.name), kind: b.kind ?? "company", plan: "team", seats: 1,
        settings: { ...DEFAULT_ORG_SETTINGS, caps: { ...DEFAULT_ORG_SETTINGS.caps } }, createdAt: t,
      }).returning();
      await tx.insert(memberships).values({ orgId: o!.id, userId: user.id, role: "owner", status: "active", createdAt: t })
        .onConflictDoUpdate({ target: [memberships.orgId, memberships.userId], set: { role: "owner", status: "active" } });
      await tx.update(users).set({ orgId: o!.id }).where(eq(users.id, user.id));
      await createAgentUser(tx, o!.id, `${b.name} system`, t);
      const [company] = await tx.insert(spaces).values({
        orgId: o!.id, kind: "company", name: b.name, description: "Shared with everyone in the organization.", ownerId: user.id, classification: "internal", createdAt: t,
      }).returning();
      await tx.insert(spaceMembers).values([
        { spaceId: company!.id, principalType: "org", principalId: o!.id, role: "reader" },
        { spaceId: company!.id, principalType: "user", principalId: user.id, role: "owner" },
      ]);
      await ensurePersonalSpace(tx, o!.id, user, t);
      if (b.domain) await tx.insert(orgDomains).values({ orgId: o!.id, domain: b.domain, verifyToken: randomToken(16), createdAt: t });
      return o!;
    });
    await writeAudit(ctx.db, { userId: user.id, orgId: org.id, actor: actor(req), action: "org.create", target: org.id, meta: { kind: org.kind, domain: b.domain ?? null } });
    await syncOrgBudget(ctx, org.id);
    const m = await activeMembership(ctx.db, user.id);
    return reply.status(201).send(await current(ctx, m!.org, m!.membership));
  });

  /** Same as /orgs/current but answers 200 `{ org: null }` for people without an organization (no 403 in the browser console). */
  app.get("/v1/orgs/mine", { preHandler: hooks.requireUser }, async (req) => {
    const m = await activeMembership(ctx.db, userAuth(req).user.id);
    return m ? current(ctx, m.org, m.membership) : { org: null };
  });
  app.get("/v1/orgs/current", { preHandler: hooks.requireOrg }, async (req) => current(ctx, oi(req).org, oi(req).membership));

  app.patch("/v1/orgs/current", perm("org.manage"), async (req) => {
    const b = parse(PatchOrgBody, req.body);
    const { org, membership } = oi(req);
    if (b.settings && "retentionDays" in b.settings && membership.role !== "owner") throw forbidden("Only an owner can change audit retention");
    const settings = b.settings ? { ...(org.settings ?? {}), ...b.settings } : undefined;
    const [o] = await ctx.db.update(orgs).set({ ...(b.name ? { name: b.name } : {}), ...(settings ? { settings } : {}) }).where(eq(orgs.id, org.id)).returning();
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId: org.id, actor: actor(req), action: "org.update", meta: { name: b.name ?? null, settings: b.settings ? Object.keys(b.settings) : [] } });
    if (b.settings && "caps" in b.settings) await syncOrgBudget(ctx, org.id);
    return current(ctx, o!, oi(req).membership);
  });

  // ---- members
  app.get("/v1/orgs/current/members", perm("members.read"), async (req) => {
    const orgId = oi(req).org.id;
    const rows = await ctx.db.select({ m: memberships, u: users }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, orgId)).orderBy(memberships.createdAt);
    const gm = await ctx.db.select({ groupId: groupMembers.groupId, userId: groupMembers.userId }).from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId)).where(eq(groups.orgId, orgId));
    const members: OrgMember[] = rows.map(({ m, u }) => ({
      userId: u.id, email: u.email, name: u.name, kind: u.kind, role: m.role as Role, status: m.status,
      groupIds: gm.filter((g) => g.userId === u.id).map((g) => g.groupId), createdAt: m.createdAt.toISOString(),
    }));
    return { members };
  });

  app.patch<{ Params: { userId: string } }>("/v1/orgs/current/members/:userId", perm("members.manage"), async (req) => {
    const b = parse(PatchMemberBody, req.body);
    const { org, role: callerRole } = oi(req);
    const { m, u } = await memberOf(ctx, org.id, id(req.params.userId, "Member"));
    const cur = m.role as Role;
    const role = b.role ?? cur;
    const status = b.status ?? (m.status === "invited" ? "invited" : m.status);
    if (!roleWithin(callerRole, cur) || !roleWithin(callerRole, role)) throw forbidden("You can't manage this role");
    if (!roleAllowedFor(role, org.kind)) throw invalid(`The ${role} role is only for school organizations`);
    if (u.kind === "agent" && role === "owner") throw invalid("Agents can't be owners");
    // A person joins by accepting an invite; an admin can't pull them (back) in, least of all from another organization.
    if (u.kind === "person" && status === "active" && m.status !== "active") {
      if (m.status === "invited") throw forbidden("They join when they accept the invite");
      const [other] = await ctx.db.select({ orgId: memberships.orgId }).from(memberships)
        .where(and(eq(memberships.userId, u.id), eq(memberships.status, "active"), ne(memberships.orgId, org.id))).limit(1);
      if (other) throw conflict("They belong to another organization now");
    }
    // Suspending is offboarding: group memberships, delegations, the org model key and every session go too (the same as
    // DELETE), instead of only flipping a flag and leaving their access running.
    if (status === "suspended" && m.status !== "suspended") {
      await offboardMember(ctx, org.id, u, m, { userId: userAuth(req).user.id, actor: actor(req), via: "suspend" });
      await syncOrgBudget(ctx, org.id);
      const [after] = await ctx.db.select().from(memberships).where(and(eq(memberships.orgId, org.id), eq(memberships.userId, u.id)));
      return membershipDto(after!);
    }
    const t = now(ctx);
    const [updated] = await ctx.db.transaction(async (tx) => {
      if (cur === "owner" && (role !== "owner" || status !== "active") && m.status === "active" && (await activeOwners(tx, org.id)) <= 1) {
        throw conflict("An organization needs at least one owner");
      }
      const tookSeat = u.kind === "person" && (m.status === "suspended" || !usesSeat(cur)) && usesSeat(role) && status !== "suspended";
      if (tookSeat) await reserveSeats(tx, org.id, 1, t);
      return tx.update(memberships).set({ role, status }).where(and(eq(memberships.orgId, org.id), eq(memberships.userId, u.id))).returning();
    });
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId: org.id, actor: actor(req), action: "org.member.update", target: u.id, meta: { from: { role: cur, status: m.status }, to: { role, status } } });
    if (status !== m.status || role !== cur) await syncOrgBudget(ctx, org.id); // seats, budget and model entitlements
    return membershipDto(updated!);
  });

  // Offboarding: suspend, drop group memberships, revoke delegations, detach the model key from the org budget, audit.
  app.delete<{ Params: { userId: string } }>("/v1/orgs/current/members/:userId", perm("members.manage"), async (req) => {
    const { org, role: callerRole } = oi(req);
    const { m, u } = await memberOf(ctx, org.id, id(req.params.userId, "Member"));
    if (!roleWithin(callerRole, m.role as Role)) throw forbidden("You can't manage this role");
    const revoked = await offboardMember(ctx, org.id, u, m, { userId: userAuth(req).user.id, actor: actor(req) });
    return { userId: u.id, status: "suspended" as const, delegationsRevoked: revoked };
  });

  // Self-removal: any active member can leave (SSO enforcement doesn't block it); the last active owner can't.
  app.post("/v1/orgs/current/leave", { preHandler: hooks.requireOrg }, async (req) => {
    const { org } = oi(req);
    const { m, u } = await memberOf(ctx, org.id, userAuth(req).user.id);
    const revoked = await offboardMember(ctx, org.id, u, m, { userId: u.id, actor: actor(req), via: "leave" });
    await syncOrgBudget(ctx, org.id);
    return { userId: u.id, status: "suspended" as const, delegationsRevoked: revoked };
  });

  // ---- invites (services/invites.ts)
  const inviter = (req: FastifyRequest) => ({ user: userAuth(req).user, role: oi(req).role as Role, actor: actor(req) });
  app.get("/v1/orgs/current/invites", perm("members.manage"), async (req) => ({ invites: await listInvites(ctx, oi(req).org.id) }));

  app.post("/v1/orgs/current/invites", { ...perm("members.manage"), config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const result = await createInvites(ctx, oi(req).org, inviter(req), parse(InviteBody, req.body));
    return reply.status(201).send(result);
  });

  app.post<{ Params: { id: string } }>("/v1/orgs/current/invites/:id/resend", { ...perm("members.manage"), config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) =>
    resendInvite(ctx, oi(req).org, id(req.params.id, "Invite"), inviter(req)));

  app.delete<{ Params: { id: string } }>("/v1/orgs/current/invites/:id", perm("members.manage"), async (req, reply) => {
    const rows = await ctx.db.delete(invites).where(and(eq(invites.id, id(req.params.id, "Invite")), eq(invites.orgId, oi(req).org.id), isNull(invites.acceptedAt))).returning();
    if (!rows.length) throw notFound("Invite not found");
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId: oi(req).org.id, actor: actor(req), action: "org.invite.revoke", target: req.params.id });
    return reply.status(204).send();
  });

  const ACCEPT = { preHandler: hooks.requireUser, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
  app.post<{ Params: { token: string } }>("/v1/invites/:token/accept", ACCEPT, async (req) => {
    const m = await acceptInvite(ctx, userAuth(req).user, { tokenHash: sha256(req.params.token) }, actor(req));
    return current(ctx, m.org, m.membership);
  });

  /** Invites addressed to the signed-in person's verified email: the "you're invited" banner in /app/work and the apps. */
  app.get("/v1/invites/mine", { preHandler: hooks.requireUser }, async (req) => ({ invites: await myInvites(ctx, userAuth(req).user) }));

  app.post<{ Params: { id: string } }>("/v1/invites/mine/:id/accept", ACCEPT, async (req) => {
    const m = await acceptInvite(ctx, userAuth(req).user, { id: id(req.params.id, "Invite") }, actor(req));
    return current(ctx, m.org, m.membership);
  });

  // ---- groups (nested)
  const groupDto = (g: typeof groups.$inferSelect, members: Array<{ groupId: string; userId: string }>): OrgGroup => ({
    id: g.id, name: g.name, parentId: g.parentId, externalId: g.externalId, memberIds: members.filter((m) => m.groupId === g.id).map((m) => m.userId), createdAt: g.createdAt.toISOString(),
  });
  const groupMembersOf = (ids: string[]) => ids.length
    ? ctx.db.select({ groupId: groupMembers.groupId, userId: groupMembers.userId }).from(groupMembers).where(inArray(groupMembers.groupId, ids))
    : Promise.resolve([]);
  const uniqueName = (e: unknown) => {
    if ((e as { code?: string }).code === "23505" || (e as { cause?: { code?: string } }).cause?.code === "23505") throw conflict("A group with this name already exists here");
    throw e;
  };
  /** parentId must be a group of this org and not the group itself or one of its descendants. */
  async function checkParent(orgId: string, groupId: string | null, parentId: string | null | undefined) {
    if (!parentId) return;
    const all = await groupsOf(ctx, orgId);
    if (!all.some((g) => g.id === parentId)) throw invalid("Unknown parent group");
    for (let cur: string | null = parentId, n = 0; cur && n < 100; n++) {
      if (cur === groupId) throw invalid("A group can't be inside itself");
      cur = all.find((g) => g.id === cur)?.parentId ?? null;
    }
  }

  app.get("/v1/orgs/current/groups", perm("members.read"), async (req) => {
    const rows = await groupsOf(ctx, oi(req).org.id);
    const gm = await groupMembersOf(rows.map((r) => r.id));
    return { groups: rows.map((g) => groupDto(g, gm)) };
  });
  app.post("/v1/orgs/current/groups", perm("members.manage"), async (req, reply) => {
    const b = parse(GroupBody, req.body);
    const orgId = oi(req).org.id;
    await checkParent(orgId, null, b.parentId);
    const [g] = await ctx.db.insert(groups).values({ orgId, name: b.name, parentId: b.parentId ?? null, createdAt: now(ctx) }).returning().catch(uniqueName);
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId, actor: actor(req), action: "org.group.create", target: g!.id, meta: { name: b.name } });
    return reply.status(201).send(groupDto(g!, []));
  });
  app.patch<{ Params: { id: string } }>("/v1/orgs/current/groups/:id", perm("members.manage"), async (req) => {
    const b = parse(PatchGroupBody, req.body);
    const orgId = oi(req).org.id;
    const [g0] = await groupsOf(ctx, orgId, [id(req.params.id, "Group")]);
    if (!g0) throw notFound("Group not found");
    await checkParent(orgId, g0.id, b.parentId);
    const [g] = await ctx.db.update(groups).set({ ...(b.name ? { name: b.name } : {}), ...(b.parentId !== undefined ? { parentId: b.parentId } : {}) })
      .where(eq(groups.id, g0.id)).returning().catch(uniqueName);
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId, actor: actor(req), action: "org.group.update", target: g0.id, meta: { name: b.name ?? null, parentId: b.parentId } });
    return groupDto(g!, await groupMembersOf([g0.id]));
  });
  app.delete<{ Params: { id: string } }>("/v1/orgs/current/groups/:id", perm("members.manage"), async (req, reply) => {
    const orgId = oi(req).org.id;
    const rows = await ctx.db.delete(groups).where(and(eq(groups.id, id(req.params.id, "Group")), eq(groups.orgId, orgId))).returning();
    if (!rows.length) throw notFound("Group not found");
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId, actor: actor(req), action: "org.group.delete", target: req.params.id });
    return reply.status(204).send();
  });
  app.put<{ Params: { id: string } }>("/v1/orgs/current/groups/:id/members", perm("members.manage"), async (req) => {
    const b = parse(GroupMembersBody, req.body);
    const orgId = oi(req).org.id;
    const [g] = await groupsOf(ctx, orgId, [id(req.params.id, "Group")]);
    if (!g) throw notFound("Group not found");
    const ids = [...new Set(b.userIds)];
    if (ids.length) {
      const ok = await ctx.db.select({ id: memberships.userId }).from(memberships)
        .where(and(eq(memberships.orgId, orgId), inArray(memberships.userId, ids), ne(memberships.status, "suspended")));
      if (ok.length !== ids.length) throw invalid("Every group member must be a member of the organization");
    }
    await ctx.db.transaction(async (tx) => {
      await tx.delete(groupMembers).where(eq(groupMembers.groupId, g.id));
      if (ids.length) await tx.insert(groupMembers).values(ids.map((userId) => ({ groupId: g.id, userId })));
    });
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId, actor: actor(req), action: "org.group.members", target: g.id, meta: { count: ids.length } });
    return groupDto(g, await groupMembersOf([g.id]));
  });

  // ---- domains (DNS TXT vixi-verify=<token>; tavix-verify=<token> still accepted)
  app.get("/v1/orgs/current/domains", perm("org.manage"), async (req) => {
    const rows = await ctx.db.select().from(orgDomains).where(eq(orgDomains.orgId, oi(req).org.id));
    return { domains: rows.map(domainDto) };
  });
  app.post("/v1/orgs/current/domains", perm("org.manage"), async (req, reply) => {
    const b = parse(DomainBody, req.body);
    const orgId = oi(req).org.id;
    if (FREE_MAIL.has(b.domain)) throw invalid("Use your organization's own domain");
    const [d] = await ctx.db.insert(orgDomains).values({ orgId, domain: b.domain, verifyToken: randomToken(16), autoJoin: b.autoJoin, createdAt: now(ctx) })
      .onConflictDoUpdate({ target: [orgDomains.orgId, orgDomains.domain], set: { autoJoin: b.autoJoin } }).returning();
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId, actor: actor(req), action: "org.domain.add", target: b.domain });
    return reply.status(201).send(domainDto(d!));
  });
  app.post<{ Params: { d: string } }>("/v1/orgs/current/domains/:d/verify", { ...perm("org.manage"), config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const orgId = oi(req).org.id;
    const domain = req.params.d.toLowerCase();
    const [d] = await ctx.db.select().from(orgDomains).where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain)));
    if (!d) throw notFound("Domain not found");
    if (d.verifiedAt) return domainDto(d);
    const records = await txtResolver(domain).catch(() => [] as string[][]);
    if (!txtProvesDomain(records, d.verifyToken)) {
      throw new HttpError(400, "not_verified", `We couldn't find the TXT record on ${domain} yet. DNS changes can take a few minutes, sometimes up to an hour.`, { reason: DNS_TXT_MISSING, domain });
    }
    const [v] = await ctx.db.update(orgDomains).set({ verifiedAt: now(ctx) }).where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain))).returning()
      .catch((e: unknown) => {
        if ((e as { code?: string }).code === "23505" || (e as { cause?: { code?: string } }).cause?.code === "23505") throw conflict("Another organization has already verified this domain");
        throw e;
      });
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId, actor: actor(req), action: "org.domain.verify", target: domain });
    return domainDto(v!);
  });

  // ---- billing
  app.post("/v1/orgs/current/billing/checkout", { ...perm("billing.manage"), config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) =>
    orgCheckout(ctx, oi(req).org, parse(OrgCheckoutBody, req.body), actor(req)));
  app.post("/v1/orgs/current/billing/confirm", { ...perm("billing.manage"), config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) =>
    orgCheckoutConfirm(ctx, oi(req).org.id, parse(OrgCheckoutConfirmBody, req.body ?? {}), actor(req)));
  app.get("/v1/orgs/current/billing", perm("billing.manage"), async (req) => orgBillingView(ctx, oi(req).org.id));
}
