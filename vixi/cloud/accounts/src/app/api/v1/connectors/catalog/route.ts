import { json } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { catalogWire } from "@/lib/connectors/service";

export const dynamic = "force-dynamic";

export const GET = connectorHandler(async (req: Request) => {
  await requireConnectorUser(req);
  return json(catalogWire());
});
