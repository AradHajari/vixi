import { json } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { listConnectors } from "@/lib/connectors/service";

export const dynamic = "force-dynamic";

/** The agent's app list: every offered app, whether the rules allow it, and whether it is connected. */
export const GET = connectorHandler(async (req: Request) => {
  const userId = await requireConnectorUser(req);
  const url = new URL(req.url);
  return json(await listConnectors(userId, Number(url.searchParams.get("limit") ?? 50), url.searchParams.get("cursor")));
});
