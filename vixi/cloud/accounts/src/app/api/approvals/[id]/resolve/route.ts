import { z } from "zod";
import { ApiError, handler, json, parseBody, requireUser } from "@/lib/api";
import { REPLY_MAX } from "@/lib/approval-policy";
import { resolveApproval, type ResolveAuth } from "@/lib/approvals";

export const dynamic = "force-dynamic";

const Body = z.object({
  decision: z.enum(["approve", "deny", "reply"]),
  text: z.string().max(REPLY_MAX).optional(),
  /** From a notification action: that device's single-use token, instead of a bearer. */
  actionToken: z
    .string()
    .regex(/^vat_[A-Za-z0-9_-]{20,64}$/)
    .optional(),
  /** From the app: the person held the button and passed Face ID / fingerprint. */
  confirmed: z.boolean().optional(),
});

/**
 * Answer a request: Approve / Deny, or Reply to a question. The app sends the user's bearer; a
 * notification action (no app UI, maybe no session) sends the action token from its push.
 */
export const POST = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "No such request.");
  const body = await parseBody(req, Body);
  const auth: ResolveAuth = body.actionToken
    ? { kind: "token", token: body.actionToken }
    : { kind: "user", userId: (await requireUser(req)).id };
  const view = await resolveApproval({ id, decision: body.decision, text: body.text, confirmed: body.confirmed, auth });
  return json(view);
});
