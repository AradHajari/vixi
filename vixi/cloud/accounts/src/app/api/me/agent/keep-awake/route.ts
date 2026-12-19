import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { auditEvent, instance } from "@/db/schema/app";
import { ApiError, handler, json, parseBody, requireUser } from "@/lib/api";
import { getInstanceForUser, planForUser } from "@/lib/instances";
import { requestSync } from "@/lib/jobs";
import { PLANS } from "@/lib/plans";

export const dynamic = "force-dynamic";

const Body = z.object({ enabled: z.boolean() });

/** Pro only: keep the agent awake instead of letting it sleep when idle. */
export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  const { enabled } = await parseBody(req, Body);
  const plan = await planForUser(u.id);
  if (enabled && !PLANS[plan].keepAwake) {
    throw new ApiError(403, "upgrade_required", "Keeping Vixi awake is part of Pro.");
  }
  const row = await getInstanceForUser(u.id);
  if (!row || row.status === "deleting") throw new ApiError(404, "no_agent", "You don't have a Vixi yet.");
  const db = getDb();
  await db.update(instance).set({ keepAwake: enabled }).where(eq(instance.id, row.id));
  await db.insert(auditEvent).values({ userId: u.id, action: "agent.keep_awake", data: { enabled } });
  await requestSync(u.id, "keep-awake");
  return json({ keepAwake: enabled });
});
