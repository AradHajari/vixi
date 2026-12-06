import { z } from "zod";
import { agentUrl, parseAgentsOrigin } from "@/lib/agent-url";
import { ApiError, handler, json, parseBody, requireAgent } from "@/lib/api";
import { BODY_MAX, TTL_MAX_S, TTL_MIN_S } from "@/lib/approval-policy";
import { createApproval, viewOf } from "@/lib/approvals";
import { isAllowedPushUrl } from "@/lib/push";

export const dynamic = "force-dynamic";

const Body = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  kind: z.enum(["approval", "question"]),
  title: z.string().trim().min(1).max(120),
  /** Longer text is accepted and cut to BODY_MAX; the request then counts as incomplete. */
  body: z.string().trim().min(1).max(BODY_MAX * 4),
  detail: z.string().trim().max(500).optional(),
  choices: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  risk: z.enum(["normal", "high"]).default("normal"),
  complete: z.boolean().default(true),
  ttlSeconds: z.number().int().min(TTL_MIN_S).max(TTL_MAX_S).optional(),
  url: z.string().trim().min(1).max(2048).optional(),
});

/** An agent asks its owner to approve a step or answer a question (CONTRACT.md "Phone approvals"). */
export const POST = handler(async (req: Request) => {
  const agent = await requireAgent(req);
  const body = await parseBody(req, Body);
  if (body.url) {
    const allowed =
      agent.kind === "cloud" && agent.slug
        ? isAllowedPushUrl(body.url, agentUrl(agent.slug, parseAgentsOrigin(process.env.VIXI_AGENTS_ORIGIN ?? "")))
        : body.url.startsWith("vixi://");
    if (!allowed) throw new ApiError(400, "invalid_request", "url must be this Vixi's URL, a path on it, or a vixi:// link.");
  }
  const { approval, push } = await createApproval(agent, body);
  return json(
    { ...viewOf(approval), devices: push?.devices ?? null, delivered: push?.delivered ?? null },
    { status: push ? 201 : 200 },
  );
});
