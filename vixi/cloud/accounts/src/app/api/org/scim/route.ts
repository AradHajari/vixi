import { z } from "zod";
import { handler, json, parseBody } from "@/lib/api";
import { requireOrgAdmin } from "@/lib/org-api";
import { connectScim, disconnectScim, revokeScimToken, rotateScimToken, scimStatus } from "@/lib/scim-admin";

export const dynamic = "force-dynamic";

/** Directory sync (SCIM) for the caller's organization; owners and admins only. */
export const GET = handler(async (req: Request) => {
  const { m } = await requireOrgAdmin(req);
  return json(await scimStatus(m.orgId));
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("connect") }),
  z.object({ action: z.literal("rotate") }),
  z.object({ action: z.literal("revoke"), credentialId: z.string().min(1).max(255) }),
  z.object({ action: z.literal("disconnect") }),
]);

export const POST = handler(async (req: Request) => {
  const { user, m } = await requireOrgAdmin(req);
  const body = await parseBody(req, Action);
  switch (body.action) {
    case "connect":
      return json(await connectScim(user, m.orgId));
    case "rotate":
      return json(await rotateScimToken(user, m.orgId));
    case "revoke":
      return json({ status: await revokeScimToken(user, m.orgId, body.credentialId) });
    case "disconnect":
      return json({ status: await disconnectScim(user, m.orgId) });
  }
});
