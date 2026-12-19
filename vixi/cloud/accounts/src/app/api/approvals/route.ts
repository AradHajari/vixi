import { handler, json, requireUser } from "@/lib/api";
import { listPending } from "@/lib/approvals";

export const dynamic = "force-dynamic";

/** The requests waiting for the signed-in user, oldest first, and the "needs you" count. */
export const GET = handler(async (req: Request) => {
  const u = await requireUser(req);
  const approvals = await listPending(u.id);
  return json({ approvals, needsYou: approvals.length });
});
