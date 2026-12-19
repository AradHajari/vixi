import { getDb } from "@/db";
import { auditEvent } from "@/db/schema/app";
import { ApiError, json } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { serviceToken } from "@/lib/connectors/service";

export const dynamic = "force-dynamic";

/**
 * A fresh access token for one of the owner's connected accounts, for the agent's own tools (the
 * planner's calendar, task and mail tools; the study plugin's Classroom reader). The agent's
 * instance token or the desktop's Bearer only: never a browser session. 404 = not connected,
 * 409 = reconnect needed, 403 = turned off in the user's connector rules (vixi/CONTRACT.md).
 */
export const GET = connectorHandler(async (req: Request, ctx: { params: Promise<{ service: string }> }) => {
  const auth = req.headers.get("authorization") ?? "";
  if (!/^Bearer\s+\S/i.test(auth)) throw new ApiError(401, "unauthorized", "Bearer authentication required.");
  const userId = await requireConnectorUser(req);
  const issued = await serviceToken(userId, (await ctx.params).service, new URL(req.url).searchParams.get("account"));
  // Never the token in the audit trail: which service, which account, and who asked.
  await getDb()
    .insert(auditEvent)
    .values({
      userId,
      action: "connector.token",
      data: { service: issued.service, connectionId: issued.connectionId, via: /^Bearer\s+vxi_/i.test(auth) ? "instance" : "desktop" },
    });
  return json(issued.body);
});
