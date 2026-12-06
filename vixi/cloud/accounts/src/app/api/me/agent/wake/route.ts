import { wakeAgent } from "@/lib/agent-service";
import { handler, json, requireUser } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** 200 with the agent once it is ready; 202 with Retry-After while it is still starting. */
export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  const result = await wakeAgent(u);
  if (result.ready) return json(result.info);
  return json(result.info, { status: 202, headers: { "Retry-After": String(result.retryAfterSeconds) } });
});
