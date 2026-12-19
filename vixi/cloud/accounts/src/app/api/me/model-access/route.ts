import { handler, json, requireUser } from "@/lib/api";
import { getModelAccess } from "@/lib/model-access";

export const dynamic = "force-dynamic";

/** Bearer only (vixi-desktop access token). Idempotent: the same key until it is rotated. */
export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  return json(await getModelAccess(u));
});
