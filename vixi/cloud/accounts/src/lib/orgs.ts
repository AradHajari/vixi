import { and, count, eq, inArray, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { orgSettings, orgSubscription, teamSkill } from "@/db/schema/app";
import { member, organization } from "@/db/schema/auth";
import { ENTITLED_STATUSES } from "./entitlement";
import { requestSync, requestTeamSkillsSync } from "./jobs";
import { EMPTY_POLICY, type Policy } from "./org-policy";

/**
 * Organizations (Better Auth's organization plugin) as Vixi uses them: an account belongs to at
 * most one organization, whose policy, team skills and Team plan apply to the account's cloud
 * agent. Members' agents stay private: admins manage membership, policy and team skills, and read
 * the audit trail, never what is inside a member's agent.
 */

export const ORG_ROLES = ["owner", "admin", "member"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export function isAdminRole(role: string): boolean {
  return role.split(",").some((r) => r.trim() === "owner" || r.trim() === "admin");
}

export interface Membership {
  orgId: string;
  orgName: string;
  orgSlug: string;
  role: string;
  memberId: string;
  joinedAt: Date;
}

export async function membershipOf(userId: string, db: Db = getDb()): Promise<Membership | null> {
  const rows = await db
    .select({
      orgId: organization.id,
      orgName: organization.name,
      orgSlug: organization.slug,
      role: member.role,
      memberId: member.id,
      joinedAt: member.createdAt,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .limit(1);
  return rows[0] ?? null;
}

export async function memberUserIds(orgId: string, db: Db = getDb()): Promise<string[]> {
  const rows = await db.select({ userId: member.userId }).from(member).where(eq(member.organizationId, orgId));
  return rows.map((r) => r.userId);
}

export async function memberCount(orgId: string, db: Db = getDb()): Promise<number> {
  const rows = await db.select({ n: count() }).from(member).where(eq(member.organizationId, orgId));
  return rows[0]?.n ?? 0;
}

export type OrgSettingsRow = typeof orgSettings.$inferSelect;

/** The organization's settings row, created with no policy on first use. */
export async function orgSettingsFor(orgId: string, db: Db = getDb()): Promise<OrgSettingsRow> {
  await db.insert(orgSettings).values({ orgId }).onConflictDoNothing();
  const rows = await db.select().from(orgSettings).where(eq(orgSettings.orgId, orgId)).limit(1);
  if (!rows[0]) throw new Error(`org settings missing for ${orgId}`);
  return rows[0];
}

export function policyOf(row: OrgSettingsRow | null | undefined): Policy {
  if (!row) return EMPTY_POLICY;
  return {
    allowedModels: row.allowedModels,
    approvalFloor: row.approvalFloor === "smart" || row.approvalFloor === "manual" ? row.approvalFloor : "",
    disabledToolsets: row.disabledToolsets,
  };
}

/** The live Team subscription of an organization, if any. */
export async function entitledOrgSubscription(orgId: string, db: Db = getDb()) {
  const rows = await db
    .select()
    .from(orgSubscription)
    .where(and(eq(orgSubscription.orgId, orgId), inArray(orgSubscription.status, [...ENTITLED_STATUSES])))
    .limit(1);
  return rows[0];
}

/** Whether the user's organization pays for the Team plan right now. */
export async function hasTeamPlan(userId: string, db: Db = getDb()): Promise<boolean> {
  const rows = await db
    .select({ id: orgSubscription.id })
    .from(member)
    .innerJoin(orgSubscription, eq(orgSubscription.orgId, member.organizationId))
    .where(and(eq(member.userId, userId), inArray(orgSubscription.status, [...ENTITLED_STATUSES])))
    .limit(1);
  return rows.length > 0;
}

/** Re-converge every member's agent (policy, plan or team skills mount changed). */
export async function syncOrgMembers(orgId: string, reason: string, db: Db = getDb()): Promise<void> {
  for (const userId of await memberUserIds(orgId, db)) await requestSync(userId, reason);
}

/** Bump the team skills revision and ask the provisioner to write the shared volume. */
export async function teamSkillsChanged(orgId: string, db: Db = getDb()): Promise<void> {
  await orgSettingsFor(orgId, db);
  await db
    .update(orgSettings)
    .set({ knowledgeRevision: sql`${orgSettings.knowledgeRevision} + 1` })
    .where(eq(orgSettings.orgId, orgId));
  await requestTeamSkillsSync(orgId);
}

export async function teamSkillsOf(orgId: string, db: Db = getDb()) {
  return db.select().from(teamSkill).where(eq(teamSkill.orgId, orgId)).orderBy(teamSkill.name);
}

