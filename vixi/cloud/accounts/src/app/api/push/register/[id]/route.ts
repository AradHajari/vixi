import { z } from "zod";
import { ApiError, handler, requireUser } from "@/lib/api";
import { unregisterDevice } from "@/lib/push";

export const dynamic = "force-dynamic";

export const DELETE = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const u = await requireUser(req);
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "No such device.");
  if (!(await unregisterDevice(u.id, id))) throw new ApiError(404, "not_found", "No such device.");
  return new Response(null, { status: 204 });
});
