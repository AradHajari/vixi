import { z } from "zod";
import { ApiError, handler, json, parseBody, requireAgent } from "@/lib/api";
import { SETTLE_OUTCOMES, settleApproval } from "@/lib/approvals";

export const dynamic = "force-dynamic";

const Body = z.object({ outcome: z.enum(SETTLE_OUTCOMES) });

/** The agent reports how a request ended on its side; a request still pending closes on the phones. */
export const POST = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = await requireAgent(req);
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "No such request.");
  const { outcome } = await parseBody(req, Body);
  return json(await settleApproval(agent, id, outcome));
});
