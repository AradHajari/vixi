import { and, desc, eq, lt } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { auditEvent } from "@/db/schema/app";
import { user } from "@/db/schema/auth";

/**
 * The audit trail. Organization admins read the rows that carry their `orgId`: sign-ins of their
 * members, member and invitation changes, SSO, policy and team skill changes, and agent admin
 * actions (a policy applied to a member's agent). Nothing about what a member does inside their
 * own agent is recorded here.
 */

export type AuditAction =
  | "auth.sign_in"
  | "org.created"
  | "org.updated"
  | "org.deleted"
  | "member.invited"
  | "member.invitation_cancelled"
  | "member.invitation_rejected"
  | "member.joined"
  | "member.removed"
  | "member.left"
  | "member.role_changed"
  | "sso.provider_registered"
  | "sso.provider_updated"
  | "sso.provider_deleted"
  | "sso.domain_verified"
  | "scim.connected"
  | "scim.token_rotated"
  | "scim.token_revoked"
  | "scim.disconnected"
  | "policy.updated"
  | "team_skill.created"
  | "team_skill.updated"
  | "team_skill.deleted"
  | "billing.team_checkout"
  | "billing.team_subscription"
  | "billing.seats"
  | "agent.policy_applied";

export interface AuditInput {
  /** Who acted; null for the system (provisioner, Stripe). */
  userId: string | null;
  orgId: string | null;
  action: AuditAction;
  data?: Record<string, unknown>;
}

export async function recordAudit(input: AuditInput, db: Db = getDb()): Promise<void> {
  const data = { ...input.data };
  // An event about another member keeps their email: the log must still read after they are gone.
  if (typeof data.member === "string" && data.memberEmail === undefined) {
    const row = (await db.select({ email: user.email }).from(user).where(eq(user.id, data.member)).limit(1))[0];
    if (row) data.memberEmail = row.email;
  }
  await db.insert(auditEvent).values({ userId: input.userId, orgId: input.orgId, action: input.action, data });
}

export interface AuditRow {
  id: string;
  action: string;
  actor: { id: string; email: string | null; name: string | null } | null;
  data: Record<string, unknown>;
  createdAt: string;
}

/** Newest first; `before` (an ISO time) pages back. */
export async function listOrgAudit(
  orgId: string,
  opts: { before?: Date | undefined; limit?: number } = {},
  db: Db = getDb(),
): Promise<AuditRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = await db
    .select({
      id: auditEvent.id,
      action: auditEvent.action,
      data: auditEvent.data,
      createdAt: auditEvent.createdAt,
      actorId: auditEvent.userId,
      actorEmail: user.email,
      actorName: user.name,
    })
    .from(auditEvent)
    .leftJoin(user, eq(user.id, auditEvent.userId))
    .where(and(eq(auditEvent.orgId, orgId), opts.before ? lt(auditEvent.createdAt, opts.before) : undefined))
    .orderBy(desc(auditEvent.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    actor: r.actorId ? { id: r.actorId, email: r.actorEmail, name: r.actorName } : null,
    data: r.data,
    createdAt: r.createdAt.toISOString(),
  }));
}
