import { json, parseBody } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { search } from "@/lib/connectors/service";
import { searchBody } from "@/lib/connectors/wire";

export const dynamic = "force-dynamic";

export const POST = connectorHandler(async (req: Request) => {
  const userId = await requireConnectorUser(req);
  const body = await parseBody(req, searchBody);
  return json(await search(userId, body.queries));
});
