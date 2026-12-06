import { z } from "zod";
import { ApiError, handler, json, requireUser } from "@/lib/api";
import { getForUser } from "@/lib/approvals";

export const dynamic = "force-dynamic";

/** One request, in any state (the app's review screen). */
export const GET = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const u = await requireUser(req);
  const { id } = await ctx.params;
  const view = z.uuid().safeParse(id).success ? await getForUser(u.id, id) : null;
  if (!view) throw new ApiError(404, "not_found", "No such request.");
  return json(view);
});
