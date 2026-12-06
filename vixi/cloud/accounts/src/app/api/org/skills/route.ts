import { handler, json, parseBody } from "@/lib/api";
import { createSkill, requireMember, requireOrgAdmin } from "@/lib/org-api";
import { teamSkillsOf } from "@/lib/orgs";
import { SkillInput } from "@/lib/team-skills";

export const dynamic = "force-dynamic";

export const GET = handler(async (req: Request) => {
  const { m } = await requireMember(req);
  const skills = await teamSkillsOf(m.orgId);
  return json({ skills: skills.map((s) => ({ id: s.id, name: s.name, description: s.description, body: s.body, updatedAt: s.updatedAt })) });
});

export const POST = handler(async (req: Request) => {
  const { user, m } = await requireOrgAdmin(req);
  const s = await createSkill(user, m.orgId, await parseBody(req, SkillInput));
  return json({ skill: { id: s.id, name: s.name } }, { status: 201 });
});
