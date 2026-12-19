import { json } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { accountStatus } from "@/lib/connectors/service";

export const dynamic = "force-dynamic";

/** One account's state: what the agent polls while the user is at the app's consent screen. */
export const GET = connectorHandler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const userId = await requireConnectorUser(req);
  return json(await accountStatus(userId, (await ctx.params).id));
});
