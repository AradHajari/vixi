import { json, parseBody } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { toolSchemas } from "@/lib/connectors/service";
import { schemasBody } from "@/lib/connectors/wire";

export const dynamic = "force-dynamic";

export const POST = connectorHandler(async (req: Request) => {
  const userId = await requireConnectorUser(req);
  const body = await parseBody(req, schemasBody);
  return json(await toolSchemas(userId, body.tools));
});
