import { ApiError, handler } from "@/lib/api";
import { auditAdmin, requireAdminApi } from "@/lib/admin/auth";
import { diagnosticById } from "@/lib/admin/data";
import { diagnosticsStore } from "@/lib/object-store";

export const dynamic = "force-dynamic";

/** Admin: the raw bundle as uploaded (gzip). Audited. */
export const GET = handler(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const admin = await requireAdminApi(req);
  const { id } = await params;
  const row = await diagnosticById(id);
  if (!row || row.status !== "uploaded") throw new ApiError(404, "not_found", "Not found.");
  const store = diagnosticsStore();
  if (!store) throw new ApiError(503, "storage_unconfigured", "Object storage is not configured.");
  const body = await store.get(row.objectKey);
  if (!body) throw new ApiError(404, "gone", "The bundle is no longer in storage.");
  await auditAdmin(admin, "admin.diagnostics.downloaded", row.userId, { reportId: row.id });
  return new Response(body as Uint8Array<ArrayBuffer>, {
    headers: {
      "content-type": "application/gzip",
      "content-disposition": `attachment; filename="vixi-diagnostics-${row.id}.json.gz"`,
      "cache-control": "no-store",
    },
  });
});
