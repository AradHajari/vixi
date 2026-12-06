import { handler, json, requireUser } from "@/lib/api";
import { rotateModelAccess } from "@/lib/model-access";

export const dynamic = "force-dynamic";

/** Bearer only. Revokes the current key and returns a new one. */
export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  return json(await rotateModelAccess(u));
});
