import { json, parseBody } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { removeAccount, renameAccount } from "@/lib/connectors/service";
import { renameBody } from "@/lib/connectors/wire";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Name an account (`alias`), so the agent and the user can tell two accounts of one app apart. */
export const PATCH = connectorHandler(async (req: Request, ctx: Ctx) => {
  const userId = await requireConnectorUser(req);
  const { alias } = await parseBody(req, renameBody);
  return json(await renameAccount(userId, (await ctx.params).id, alias));
});

/** Disconnect: revoke the grant at the app where it allows that, and delete the stored tokens. */
export const DELETE = connectorHandler(async (req: Request, ctx: Ctx) => {
  const userId = await requireConnectorUser(req);
  return json(await removeAccount(userId, (await ctx.params).id));
});
