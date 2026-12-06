import { ApiError, handler, json } from "@/lib/api";
import { listOrgAudit } from "@/lib/audit";
import { requireOrgAdmin } from "@/lib/org-api";

export const dynamic = "force-dynamic";

/** The organization's audit log, newest first; `?before=<ISO time>` pages back. */
export const GET = handler(async (req: Request) => {
  const { m } = await requireOrgAdmin(req);
  const url = new URL(req.url);
  const raw = url.searchParams.get("before");
  const before = raw ? new Date(raw) : undefined;
  if (before && Number.isNaN(before.getTime())) throw new ApiError(400, "invalid_request", "before: not a date");
  const limit = Number(url.searchParams.get("limit") ?? 50) || 50;
  return json({ events: await listOrgAudit(m.orgId, { before, limit }) });
});
