import { and, asc, eq, gt } from "drizzle-orm";
import { getDb } from "@/db";
import { invitation, member, organization, user } from "@/db/schema/auth";
import { orgProviders } from "./org-auth";
import { entitledOrgSubscription, isAdminRole, membershipOf, orgSettingsFor, policyOf, teamSkillsOf, type Membership } from "./orgs";
import type { Policy } from "./org-policy";
import { billingEnabled } from "./stripe/client";

/** What the /org page shows. Admin-only parts are null for members. */
export interface OrgView {
  membership: Membership;
  isAdmin: boolean;
  isOwner: boolean;
  members: { memberId: string; userId: string; name: string; email: string; role: string; joinedAt: string }[];
  policy: Policy;
  skills: { id: string; name: string; description: string; body: string; updatedAt: string }[];
  invitations: { id: string; email: string; role: string; expiresAt: string }[] | null;
  providers: Awaited<ReturnType<typeof orgProviders>> | null;
  billing: { enabled: boolean; status: string | null; seats: number | null; renews: string | null; cancelAtPeriodEnd: boolean } | null;
}

export interface PendingInvite {
  id: string;
  orgName: string;
  role: string;
  expiresAt: string;
}

const hasRole = (role: string, r: string) => role.split(",").map((x) => x.trim()).includes(r);

/** Invitations waiting for this email address (shown to someone not yet in a team). */
export async function pendingInvitesFor(email: string): Promise<PendingInvite[]> {
  const rows = await getDb()
    .select({ id: invitation.id, orgName: organization.name, role: invitation.role, expiresAt: invitation.expiresAt })
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .where(and(eq(invitation.email, email.toLowerCase()), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date())));
  return rows.map((r) => ({ id: r.id, orgName: r.orgName, role: r.role ?? "member", expiresAt: r.expiresAt.toISOString() }));
}

export async function orgView(userId: string): Promise<OrgView | null> {
  const db = getDb();
  const membership = await membershipOf(userId, db);
  if (!membership) return null;
  const orgId = membership.orgId;
  const isAdmin = isAdminRole(membership.role);
  const [members, settings, skills] = await Promise.all([
    db
      .select({ memberId: member.id, userId: member.userId, name: user.name, email: user.email, role: member.role, joinedAt: member.createdAt })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, orgId))
      .orderBy(asc(member.createdAt)),
    orgSettingsFor(orgId, db),
    teamSkillsOf(orgId, db),
  ]);
  let invitations: OrgView["invitations"] = null;
  let providers: OrgView["providers"] = null;
  let billing: OrgView["billing"] = null;
  if (isAdmin) {
    const [inv, prov, sub] = await Promise.all([
      db
        .select({ id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt })
        .from(invitation)
        .where(and(eq(invitation.organizationId, orgId), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date())))
        .orderBy(asc(invitation.createdAt)),
      orgProviders(orgId),
      entitledOrgSubscription(orgId, db),
    ]);
    invitations = inv.map((i) => ({ id: i.id, email: i.email, role: i.role ?? "member", expiresAt: i.expiresAt.toISOString() }));
    providers = prov;
    billing = {
      enabled: billingEnabled(),
      status: sub?.status ?? null,
      seats: sub?.seats ?? null,
      renews: sub?.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
      cancelAtPeriodEnd: Boolean(sub?.cancelAtPeriodEnd),
    };
  }
  return {
    membership,
    isAdmin,
    isOwner: hasRole(membership.role, "owner"),
    members: members.map((m) => ({ memberId: m.memberId, userId: m.userId, name: m.name, email: m.email, role: m.role, joinedAt: m.joinedAt.toISOString() })),
    policy: policyOf(settings),
    skills: skills.map((s) => ({ id: s.id, name: s.name, description: s.description, body: s.body, updatedAt: s.updatedAt.toISOString() })),
    invitations,
    providers,
    billing,
  };
}
