import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { user } from "@/db/schema/auth";
import { ApiError, errorResponse, json, requireInstance, requireUser } from "@/lib/api";
import { ConnectorError } from "./types";

/**
 * Who a connector request is for. A cloud agent sends its instance token (`Bearer vxi_…`) and acts
 * for its owner; a desktop agent sends the user's access token from the `vixi-desktop` sign-in; a
 * browser has its session cookie. Every route then only touches that user's rows.
 */
export async function requireConnectorUser(req: Request): Promise<string> {
  const auth = req.headers.get("authorization") ?? "";
  if (/^Bearer\s+vxi_/i.test(auth)) {
    const inst = await requireInstance(req);
    const owner = await getDb().select({ id: user.id }).from(user).where(eq(user.id, inst.userId)).limit(1);
    if (!owner[0]) throw new ApiError(401, "unauthorized", "The account no longer exists.");
    return inst.userId;
  }
  return (await requireUser(req)).id;
}

/** Route wrapper: ConnectorErrors become the agent's flat failure body; ApiErrors the usual envelope. */
export function connectorHandler<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof ConnectorError) return json(err.body(), { status: err.status });
      return errorResponse(err);
    }
  };
}
