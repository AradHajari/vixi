import { z } from "zod";
import { agentUrl, parseAgentsOrigin } from "@/lib/agent-url";
import { ApiError, handler, json, parseBody, requireInstance } from "@/lib/api";
import { isAllowedPushUrl, sendToOwner } from "@/lib/push";

export const dynamic = "force-dynamic";

const Body = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(500),
  url: z.string().trim().min(1).max(2048).optional(),
  category: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_.-]{0,39}$/)
    .optional(),
});

/** Instance-token auth: the agent notifies its owner's devices. */
export const POST = handler(async (req: Request) => {
  const inst = await requireInstance(req);
  const body = await parseBody(req, Body);
  if (body.url && !isAllowedPushUrl(body.url, agentUrl(inst.slug, parseAgentsOrigin(process.env.VIXI_AGENTS_ORIGIN ?? "")))) {
    throw new ApiError(400, "invalid_request", "url must be this Vixi's URL, a path on it, or a vixi:// link.");
  }
  const result = await sendToOwner(inst.userId, body);
  return json(result, { status: 202 });
});
