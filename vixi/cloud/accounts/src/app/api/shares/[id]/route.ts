import { z } from "zod";
import { ApiError, handler } from "@/lib/api";
import { requireShareOwner, revokeShare } from "@/lib/shares";

export const dynamic = "force-dynamic";

/** Stop sharing: the link stops working at once and the stored copy is deleted. Idempotent. */
export const DELETE = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const owner = await requireShareOwner(req);
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "No such link.");
  await revokeShare(owner.userId, id);
  return new Response(null, { status: 204 });
});
