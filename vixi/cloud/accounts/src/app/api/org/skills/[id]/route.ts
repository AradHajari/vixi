import { z } from "zod";
import { ApiError, handler, json, parseBody } from "@/lib/api";
import { deleteSkill, requireOrgAdmin, updateSkill } from "@/lib/org-api";
import { SkillInput } from "@/lib/team-skills";

export const dynamic = "force-dynamic";

async function skillId(ctx: { params: Promise<{ id: string }> }): Promise<string> {
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "That team skill no longer exists.");
  return id;
}

export const PUT = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, m } = await requireOrgAdmin(req);
  const id = await skillId(ctx);
  const s = await updateSkill(user, m.orgId, id, await parseBody(req, SkillInput));
  return json({ skill: { id: s.id, name: s.name } });
});

export const DELETE = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, m } = await requireOrgAdmin(req);
  await deleteSkill(user, m.orgId, await skillId(ctx));
  return new Response(null, { status: 204 });
});
