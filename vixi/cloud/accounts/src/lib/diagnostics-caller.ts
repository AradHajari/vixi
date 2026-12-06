import { requireInstance, requireUser } from "./api";
import type { Caller } from "./diagnostics";

/** A cloud agent's instance token (`vxi_…`), or a signed-in person. */
export async function requireCaller(req: Request): Promise<Caller> {
  const auth = req.headers.get("authorization") ?? "";
  if (/^Bearer\s+vxi_/i.test(auth)) {
    const inst = await requireInstance(req);
    return { userId: inst.userId, source: "agent", instanceId: inst.id };
  }
  const u = await requireUser(req);
  return { userId: u.id, source: "app", instanceId: null };
}
