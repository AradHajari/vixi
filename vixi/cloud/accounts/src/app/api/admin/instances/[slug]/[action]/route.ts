import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { instance } from "@/db/schema/app";
import { sablierBlocking } from "@/lib/agent-service";
import { ApiError, handler, json } from "@/lib/api";
import { assertSameOrigin, auditAdmin, requireAdminApi } from "@/lib/admin/auth";
import { instanceBySlug } from "@/lib/admin/data";
import { opsClient } from "@/lib/admin/ops";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; action: string }> };

const ACTIONS = new Set(["wake", "sleep", "restart"]);

/** Admin: wake (through Sablier, as a visit would), sleep (stop) or restart one agent. Audited. */
export const POST = handler(async (req: Request, { params }: Params) => {
  const admin = await requireAdminApi(req);
  assertSameOrigin(req);
  const { slug, action } = await params;
  if (!ACTIONS.has(action)) throw new ApiError(404, "not_found", "Not found.");
  const row = await instanceBySlug(slug);
  if (!row || row.status === "deleting") throw new ApiError(404, "not_found", "No such agent.");
  if (row.status === "provisioning") throw new ApiError(409, "provisioning", "This agent is still being set up.");

  let ready: boolean | undefined;
  if (action === "wake") {
    ready = (await sablierBlocking(row.containerName, AbortSignal.timeout(25_000)).catch(() => "not-ready" as const)) === "ready";
    if (ready && row.status !== "running") await getDb().update(instance).set({ status: "running" }).where(eq(instance.id, row.id));
  } else {
    const done = await (action === "sleep" ? opsClient.stop(row.containerName) : opsClient.restart(row.containerName));
    if (!done) throw new ApiError(404, "no_container", "This agent has no container right now.");
    await getDb()
      .update(instance)
      .set({ status: action === "sleep" ? "sleeping" : "running" })
      .where(eq(instance.id, row.id));
  }
  await auditAdmin(admin, `admin.instance.${action}`, row.userId, { slug: row.slug, ...(ready === undefined ? {} : { ready }) });
  return json({ ok: true, ...(ready === undefined ? {} : { ready }) });
});
