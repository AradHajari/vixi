import { json, parseBody } from "@/lib/api";
import { connectorHandler, requireConnectorUser } from "@/lib/connectors/http-api";
import { once } from "@/lib/connectors/idempotency";
import { execute } from "@/lib/connectors/service";
import { ConnectorError } from "@/lib/connectors/types";
import { executeBody } from "@/lib/connectors/wire";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Run one tool call. A failed call answers its code's status with a flat `{code, message, family}` body. */
export const POST = connectorHandler(async (req: Request) => {
  const userId = await requireConnectorUser(req);
  const body = await parseBody(req, executeBody);
  // The agent retries a 5xx once with the same key: the retry gets the first answer, never a second send.
  return once(userId, req.headers.get("x-idempotency-key"), async () => {
    try {
      return json(await execute(userId, body.call, { returnTo: body.returnTo, op: body.op, initiator: "execute_link" }));
    } catch (err) {
      if (err instanceof ConnectorError) return json(err.body(), { status: err.status });
      throw err;
    }
  });
});
