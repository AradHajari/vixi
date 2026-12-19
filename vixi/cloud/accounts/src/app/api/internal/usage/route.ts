import { ApiError, handler, json, requireInstance } from "@/lib/api";
import { planForUser } from "@/lib/instances";
import { logger } from "@/lib/logger";
import { usageFor } from "@/lib/usage";

export const dynamic = "force-dynamic";

/** Instance-token auth: the owner's plan allowance and today's spend. */
export const GET = handler(async (req: Request) => {
  const inst = await requireInstance(req);
  const plan = await planForUser(inst.userId);
  try {
    return json(await usageFor(inst.userId, plan));
  } catch (err) {
    logger.error({ err, instance: inst.id }, "usage: LiteLLM lookup failed");
    throw new ApiError(502, "usage_unavailable", "Usage is unavailable right now.");
  }
});
