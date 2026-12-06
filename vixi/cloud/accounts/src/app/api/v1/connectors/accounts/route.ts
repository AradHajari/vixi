import { json } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { listAccounts } from "@/lib/connectors/service";

export const dynamic = "force-dynamic";

export const GET = connectorHandler(async (req: Request) => json(await listAccounts(await requireConnectorUser(req))));
