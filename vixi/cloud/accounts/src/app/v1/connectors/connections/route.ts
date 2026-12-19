import { json, parseBody } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { connect } from "@/lib/connectors/service";
import { connectionsBody } from "@/lib/connectors/wire";

export const dynamic = "force-dynamic";

/** Start (or repair) connections: a browser link per app, or `active` when it is connected already. */
export const POST = connectorHandler(async (req: Request) => {
  const userId = await requireConnectorUser(req);
  return json(await connect(userId, await parseBody(req, connectionsBody)));
});
