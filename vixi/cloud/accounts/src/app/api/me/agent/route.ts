import { getOrCreateAgent } from "@/lib/agent-service";
import { handler, json, requireUser } from "@/lib/api";

export const dynamic = "force-dynamic";

/** `{ url, status, plan }`; creates the instance on the first call. */
export const GET = handler(async (req: Request) => {
  const u = await requireUser(req);
  return json(await getOrCreateAgent(u));
});
