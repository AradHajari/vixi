// Vixi AI for Work invites (CONTRACT §2 "Org and members"): create, list, resend, accept by link or from the invitee's
// own list. The accept token is stored as sha256 (lookup) and sealed with a key derived from VAULT_MASTER_KEY
// (AAD `invite:<orgId>:<email>`), so admins with members.manage can copy the link again and Resend reuses it. Rows that
// predate sealing (or no longer open after a key rotation) get a fresh token on Resend.
import {
  InviteBody, roleAllowedFor, usesSeat, type InviteResult, type MyInvite, type OrgInvite, type Role,
} from "@hermes/protocol";
import { createHash } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { groupMembers, groups, invites, memberships, orgs, users } from "../db/schema";
import { open, randomToken, seal, sha256 } from "../lib/crypto";
import { conflict, forbidden, HttpError, invalid, notFound } from "../lib/errors";
import { activeMembership, ensurePersonalSpace, reserveSeats, roleWithin, syncOrgBudget, type OrgRow } from "../lib/org";
import { writeAudit } from "./audit";

export type InviteRow = typeof invites.$inferSelect;
type UserRow = typeof users.$inferSelect;

export const INVITE_TTL_MS = 7 * 86_400_000;
/** One resend per invite per minute (each one is an email to someone outside the org). */
export const RESEND_THROTTLE_MS = 60_000;
/** Expired, never-accepted invites stay listed (and resendable) for this long. */
const EXPIRED_LISTED_MS = 30 * 86_400_000;
const VERIFY_FIRST = "Confirm your email address first, then accept the invite.";

const inviteKey = (ctx: Ctx) => createHash("sha256").update(Buffer.from(ctx.env.VAULT_MASTER_KEY, "base64")).update("vixi:invites:v1").digest();
const aad = (orgId: string, email: string) => `invite:${orgId}:${email.toLowerCase()}`;
const sealToken = (ctx: Ctx, orgId: string, email: string, token: string) => seal(inviteKey(ctx), Buffer.from(token), aad(orgId, email));
function openToken(ctx: Ctx, r: Pick<InviteRow, "orgId" | "email" | "tokenSealed">): string | null {
  if (!r.tokenSealed) return null;
  try { return open(inviteKey(ctx), r.tokenSealed, aad(r.orgId, r.email)).toString(); } catch { return null; }
}

export const inviteUrl = (ctx: Ctx, token: string) => `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/work/join?token=${encodeURIComponent(token)}`;
/** A fresh accept token: the value to email and the two columns that store it. */
function newToken(ctx: Ctx, orgId: string, email: string) {
  const token = randomToken(32);
  return { token, tokenHash: sha256(token), tokenSealed: sealToken(ctx, orgId, email, token) };
}

/** Admin view of one invite (members.manage only: it carries the link). */
export function inviteView(ctx: Ctx, r: InviteRow, invitedByName: string | null = null): OrgInvite {
  const token = openToken(ctx, r);
  const t = ctx.clock.now();
  return {
    id: r.id, email: r.email, role: r.role as Role, groupIds: r.groupIds, expiresAt: r.expiresAt.toISOString(), acceptedAt: r.acceptedAt?.toISOString() ?? null,
    url: token ? inviteUrl(ctx, token) : null, createdAt: r.createdAt.toISOString(), invitedByName, ...(r.expiresAt.getTime() <= t ? { expired: true } : {}),
  };
}

async function sendEmail(ctx: Ctx, to: string, orgName: string, inviterName: string, url: string) {
  const sent = await ctx.email.sendInvite(to, { orgName, inviterName, url })
    .then(() => true, (err: unknown) => { ctx.log.warn({ err: String(err) }, "invite email failed"); return false; });
  // No email provider (LogTransport) counts as not emailed: the admin shares the link themselves.
  return sent && ctx.email.name !== "log";
}

/** Pending invites plus ones that expired in the last 30 days without being accepted, newest first. */
export async function listInvites(ctx: Ctx, orgId: string): Promise<OrgInvite[]> {
  const since = new Date(ctx.clock.now() - EXPIRED_LISTED_MS);
  const rows = await ctx.db.select({ i: invites, by: users.name }).from(invites).leftJoin(users, eq(users.id, invites.invitedBy))
    .where(and(eq(invites.orgId, orgId), isNull(invites.acceptedAt), gt(invites.expiresAt, since))).orderBy(desc(invites.createdAt));
  return rows.map((r) => inviteView(ctx, r.i, r.by));
}

export async function createInvites(ctx: Ctx, org: OrgRow, caller: { user: UserRow; role: Role; actor: string }, b: InviteBody): Promise<InviteResult> {
  const role = b.role as Role;
  if (!roleWithin(caller.role, role)) throw forbidden("You can't invite with this role");
  if (!roleAllowedFor(role, org.kind)) throw invalid(`The ${role} role is only for school organizations`);
  if (b.groupIds.length) {
    const found = await ctx.db.select({ id: groups.id }).from(groups).where(and(eq(groups.orgId, org.id), inArray(groups.id, [...new Set(b.groupIds)])));
    if (found.length !== new Set(b.groupIds).size) throw invalid("Unknown group");
  }
  const t = new Date(ctx.clock.now());
  const emails = [...new Set(b.emails)];
  const existing = await ctx.db.select({ email: users.email, kind: users.kind, status: memberships.status }).from(users)
    .leftJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.orgId, org.id))).where(inArray(users.email, emails));
  const pending = await ctx.db.select({ email: invites.email }).from(invites)
    .where(and(eq(invites.orgId, org.id), inArray(invites.email, emails), isNull(invites.acceptedAt), gt(invites.expiresAt, t)));
  const result: InviteResult = { invited: [], skipped: [] };
  const todo: string[] = [];
  for (const email of emails) {
    const ex = existing.find((e) => e.email === email);
    if (ex?.kind === "agent") result.skipped.push({ email, reason: "agent" });
    else if (ex?.status === "active") result.skipped.push({ email, reason: "already_member" });
    else if (pending.some((p) => p.email === email)) result.skipped.push({ email, reason: "pending" });
    else todo.push(email);
  }
  const tokens = new Map<string, string>();
  const rows = await ctx.db.transaction(async (tx) => {
    if (usesSeat(role)) await reserveSeats(tx, org.id, todo.length, t);
    if (!todo.length) return [];
    // A new invite replaces an expired one to the same address (one row per person in the list).
    await tx.delete(invites).where(and(eq(invites.orgId, org.id), inArray(invites.email, todo), isNull(invites.acceptedAt), lte(invites.expiresAt, t)));
    return tx.insert(invites).values(todo.map((email) => {
      const { token, tokenHash, tokenSealed } = newToken(ctx, org.id, email);
      tokens.set(email, token);
      return { orgId: org.id, email, role, groupIds: b.groupIds, tokenHash, tokenSealed, invitedBy: caller.user.id, expiresAt: new Date(t.getTime() + INVITE_TTL_MS), lastSentAt: t, createdAt: t };
    })).returning();
  });
  for (const r of rows) {
    const url = inviteUrl(ctx, tokens.get(r.email)!);
    const emailed = await sendEmail(ctx, r.email, org.name, caller.user.name, url);
    result.invited.push({ ...inviteView(ctx, r, caller.user.name), url, emailed });
  }
  await writeAudit(ctx.db, { userId: caller.user.id, orgId: org.id, actor: caller.actor, action: "org.invite", meta: { count: rows.length, role, skipped: result.skipped.length } });
  return result;
}

/**
 * Sends the invite again with the same link (a new one for legacy rows), and pushes the expiry 7 days out. Reviving an
 * expired seat-role invite takes a seat again (402 with the seat details when none is free).
 */
export async function resendInvite(ctx: Ctx, org: OrgRow, inviteId: string, caller: { user: UserRow; role: Role; actor: string }): Promise<OrgInvite> {
  const t = new Date(ctx.clock.now());
  const [cur] = await ctx.db.select().from(invites).where(and(eq(invites.id, inviteId), eq(invites.orgId, org.id), isNull(invites.acceptedAt)));
  if (!cur) throw notFound("Invite not found");
  if (!roleWithin(caller.role, cur.role as Role)) throw forbidden("You can't invite with this role");
  if (t.getTime() - (cur.lastSentAt ?? cur.createdAt).getTime() < RESEND_THROTTLE_MS) throw conflict("This invite was just sent. Try again in a minute.");
  const kept = openToken(ctx, cur);
  const fresh = kept ? null : newToken(ctx, org.id, cur.email);
  const row = await ctx.db.transaction(async (tx) => {
    if (cur.expiresAt <= t && usesSeat(cur.role as Role)) await reserveSeats(tx, org.id, 1, t);
    const [r] = await tx.update(invites).set({
      expiresAt: new Date(t.getTime() + INVITE_TTL_MS), lastSentAt: t, ...(fresh ? { tokenHash: fresh.tokenHash, tokenSealed: fresh.tokenSealed } : {}),
    }).where(and(eq(invites.id, cur.id), isNull(invites.acceptedAt))).returning();
    if (!r) throw notFound("Invite not found");
    return r;
  });
  const url = inviteUrl(ctx, kept ?? fresh!.token);
  const emailed = await sendEmail(ctx, row.email, org.name, caller.user.name, url);
  await writeAudit(ctx.db, { userId: caller.user.id, orgId: org.id, actor: caller.actor, action: "org.invite.resend", target: row.id, meta: { rotated: !kept, emailed } });
  const [by] = row.invitedBy ? await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, row.invitedBy)) : [];
  return { ...inviteView(ctx, row, by?.name ?? null), url, emailed };
}

const VERIFIED = (u: UserRow) => u.kind === "person" && !!u.emailVerifiedAt;

/** Joins the org an invite is for (by link or from "my invites"). Returns the new OrgCurrent via `current`. */
export async function acceptInvite(ctx: Ctx, user: UserRow, where: { tokenHash: string } | { id: string }, actor: string) {
  if (user.kind !== "person") throw forbidden("Agents can't accept invites");
  const t = new Date(ctx.clock.now());
  const [inv] = await ctx.db.select({ i: invites, o: orgs }).from(invites).innerJoin(orgs, eq(orgs.id, invites.orgId))
    .where("tokenHash" in where ? eq(invites.tokenHash, where.tokenHash) : eq(invites.id, where.id));
  if (!inv || inv.i.acceptedAt || inv.i.expiresAt <= t || inv.o.deletedAt) throw notFound("This invite has expired or was already used");
  // `details.email` lets the client offer "switch account" without parsing the sentence.
  if (inv.i.email !== user.email.toLowerCase()) throw new HttpError(403, "forbidden", `This invite is for ${inv.i.email}. Sign in with that email to accept it.`, { email: inv.i.email });
  // Clients answer not_verified with an in-app code (POST /v1/auth/email/verify/start + /v1/auth/email/verify), then retry.
  if (!VERIFIED(user)) throw new HttpError(403, "not_verified", VERIFY_FIRST, { email: user.email });
  const mine = await activeMembership(ctx.db, user.id);
  if (mine && mine.org.id !== inv.o.id) throw conflict("You're already in another organization");
  if (mine) throw conflict("You're already a member");
  await ctx.db.transaction(async (tx) => {
    // Two accepts at once (invites from two orgs, a double tap) or the org going away meanwhile: the person's row is
    // locked and everything checked again, so they end up in one org at most and never in a deleted one.
    await tx.execute(sql`select 1 from users where id = ${user.id} for update`);
    const [org] = await tx.execute<{ deleted_at: string | null }>(sql`select deleted_at from orgs where id = ${inv.o.id} for share`);
    if (!org || org.deleted_at) throw notFound("This invite has expired or was already used");
    const again = await activeMembership(tx, user.id);
    if (again) throw conflict(again.org.id !== inv.o.id ? "You're already in another organization" : "You're already a member");
    // The invite already holds its seat; mark it used first so the seat check doesn't count it twice.
    const [used] = await tx.update(invites).set({ acceptedAt: t }).where(and(eq(invites.id, inv.i.id), isNull(invites.acceptedAt), gt(invites.expiresAt, t))).returning();
    if (!used) throw notFound("This invite has expired or was already used");
    const role = inv.i.role as Role;
    if (usesSeat(role)) await reserveSeats(tx, inv.o.id, 1, t);
    await tx.insert(memberships).values({ orgId: inv.o.id, userId: user.id, role, status: "active", createdAt: t })
      .onConflictDoUpdate({ target: [memberships.orgId, memberships.userId], set: { role, status: "active" } });
    await tx.update(users).set({ orgId: inv.o.id }).where(eq(users.id, user.id));
    const gids = inv.i.groupIds.length
      ? (await tx.select({ id: groups.id }).from(groups).where(and(eq(groups.orgId, inv.o.id), inArray(groups.id, inv.i.groupIds)))).map((g) => g.id)
      : [];
    if (gids.length) await tx.insert(groupMembers).values(gids.map((groupId) => ({ groupId, userId: user.id }))).onConflictDoNothing();
    await ensurePersonalSpace(tx, inv.o.id, user, t);
  });
  await writeAudit(ctx.db, { userId: user.id, orgId: inv.o.id, actor, action: "org.invite.accept", target: inv.i.id, meta: { role: inv.i.role } });
  await syncOrgBudget(ctx, inv.o.id);
  const m = await activeMembership(ctx.db, user.id);
  return m!;
}

/** Pending, unexpired invites for the caller's verified email in live orgs (never the token or link). */
export async function myInvites(ctx: Ctx, user: UserRow): Promise<MyInvite[]> {
  if (!VERIFIED(user)) return [];
  const t = new Date(ctx.clock.now());
  const rows = await ctx.db.select({ i: invites, o: orgs, by: users.name }).from(invites).innerJoin(orgs, eq(orgs.id, invites.orgId))
    .leftJoin(users, eq(users.id, invites.invitedBy))
    .where(and(eq(invites.email, user.email.toLowerCase()), isNull(invites.acceptedAt), gt(invites.expiresAt, t), sql`${orgs.deletedAt} is null`))
    .orderBy(desc(invites.createdAt));
  return rows.map((r) => ({
    id: r.i.id, orgId: r.o.id, orgName: r.o.name, orgKind: r.o.kind, role: r.i.role as Role, inviterName: r.by ?? null, expiresAt: r.i.expiresAt.toISOString(),
  }));
}
