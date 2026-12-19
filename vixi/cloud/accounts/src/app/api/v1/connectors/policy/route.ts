import { json, parseBody } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { effectiveWire, policyWire, policyWriteSchema, readPolicy, writePolicy } from "@/lib/connectors/policy";

export const dynamic = "force-dynamic";

/** The user's connector rules: which apps, and which of their tools, the agent may use. */
export const GET = connectorHandler(async (req: Request) => json(policyWire(await readPolicy(await requireConnectorUser(req)))));

export const PUT = connectorHandler(async (req: Request) => {
  const userId = await requireConnectorUser(req);
  const saved = await writePolicy(userId, await parseBody(req, policyWriteSchema));
  return json({ revision: saved.revision, effective: effectiveWire(saved) });
});
