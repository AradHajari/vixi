import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { orgSettings, teamSkill } from "@/db/schema/app";
import { ApiError, requireUser, type ApiUser } from "./api";
import { recordAudit } from "./audit";
import { PolicyInput, type Policy } from "./org-policy";
import { isAdminRole, membershipOf, orgSettingsFor, policyOf, syncOrgMembers, teamSkillsChanged, type Membership } from "./orgs";
import { MAX_SKILLS, type SkillInput } from "./team-skills";

/** The Vixi API for organization admins (`/api/org/*`); membership itself is Better Auth's. */

export async function requireMember(req: Request): Promise<{ user: ApiUser; m: Membership }> {
  const user = await requireUser(req);
  const m = await membershipOf(user.id);
  if (!m) throw new ApiError(404, "no_organization", "You're not in an organization.");
  return { user, m };
}

export async function requireOrgAdmin(req: Request): Promise<{ user: ApiUser; m: Membership }> {
  const r = await requireMember(req);
  if (!isAdminRole(r.m.role)) throw new ApiError(403, "forbidden", "Only owners and admins can do that.");
  return r;
}

export async function getPolicy(orgId: string): Promise<Policy> {
  return policyOf(await orgSettingsFor(orgId));
}

/** Save the policy and push it to every member's agent (through the provisioner). */
export async function setPolicy(actor: ApiUser, orgId: string, input: unknown): Promise<Policy> {
  const parsed = PolicyInput.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ApiError(400, "invalid_request", first ? `${first.path.join(".")}: ${first.message}` : "Invalid policy.");
  }
  const before = await getPolicy(orgId);
  const next = parsed.data;
  await getDb().update(orgSettings).set(next).where(eq(orgSettings.orgId, orgId));
  await recordAudit({ userId: actor.id, orgId, action: "policy.updated", data: { before, after: next } });
  await syncOrgMembers(orgId, "policy-changed");
  return next;
}

export async function createSkill(actor: ApiUser, orgId: string, s: SkillInput) {
  const db = getDb();
  const existing = await db.select({ id: teamSkill.id, name: teamSkill.name }).from(teamSkill).where(eq(teamSkill.orgId, orgId));
  if (existing.length >= MAX_SKILLS) throw new ApiError(409, "too_many", `An organization can share up to ${MAX_SKILLS} skills.`);
  if (existing.some((e) => e.name === s.name)) throw new ApiError(409, "name_taken", "There's already a team skill with that name.");
  const row = (await db.insert(teamSkill).values({ orgId, ...s, updatedBy: actor.id }).returning())[0];
  if (!row) throw new Error("team skill insert failed");
  await recordAudit({ userId: actor.id, orgId, action: "team_skill.created", data: { skill: s.name } });
  await teamSkillsChanged(orgId);
  return row;
}

export async function updateSkill(actor: ApiUser, orgId: string, id: string, s: SkillInput) {
  const db = getDb();
  const clash = await db.select({ id: teamSkill.id }).from(teamSkill).where(and(eq(teamSkill.orgId, orgId), eq(teamSkill.name, s.name)));
  if (clash.some((c) => c.id !== id)) throw new ApiError(409, "name_taken", "There's already a team skill with that name.");
  const row = (await db.update(teamSkill).set({ ...s, updatedBy: actor.id }).where(and(eq(teamSkill.orgId, orgId), eq(teamSkill.id, id))).returning())[0];
  if (!row) throw new ApiError(404, "not_found", "That team skill no longer exists.");
  await recordAudit({ userId: actor.id, orgId, action: "team_skill.updated", data: { skill: s.name } });
  await teamSkillsChanged(orgId);
  return row;
}

export async function deleteSkill(actor: ApiUser, orgId: string, id: string): Promise<void> {
  const row = (await getDb().delete(teamSkill).where(and(eq(teamSkill.orgId, orgId), eq(teamSkill.id, id))).returning())[0];
  if (!row) throw new ApiError(404, "not_found", "That team skill no longer exists.");
  await recordAudit({ userId: actor.id, orgId, action: "team_skill.deleted", data: { skill: row.name } });
  await teamSkillsChanged(orgId);
}
