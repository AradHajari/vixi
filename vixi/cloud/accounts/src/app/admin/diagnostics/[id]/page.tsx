import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { auditAdmin, requireAdminPage } from "@/lib/admin/auth";
import { parseBundle, type Bundle } from "@/lib/admin/bundle";
import { diagnosticById } from "@/lib/admin/data";
import { logger } from "@/lib/logger";
import { diagnosticsStore } from "@/lib/object-store";
import { AdminShell, bytes, PageTitle, Table, when } from "../../admin-shell";

export const metadata: Metadata = { title: "Admin · Diagnostics report", robots: { index: false } };
export const dynamic = "force-dynamic";

async function load(objectKey: string): Promise<{ bundle: Bundle } | { error: string }> {
  const store = diagnosticsStore();
  if (!store) return { error: "Object storage is not configured on this deployment (R2_DIAGNOSTICS_BUCKET)." };
  try {
    const gz = await store.get(objectKey);
    if (!gz) return { error: "The bundle is no longer in storage." };
    return { bundle: parseBundle(gz) };
  } catch (err) {
    logger.error({ err, objectKey }, "admin: diagnostics bundle unreadable");
    return { error: err instanceof Error ? err.message : "The bundle could not be read." };
  }
}

export default async function AdminDiagnosticPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const admin = await requireAdminPage(`/admin/diagnostics/${id}`);
  const row = await diagnosticById(id);
  if (!row || row.status !== "uploaded") notFound();
  const loaded = await load(row.objectKey);
  await auditAdmin(admin, "admin.diagnostics.viewed", row.userId, { reportId: row.id });
  return (
    <AdminShell active="/admin/diagnostics" admin={admin.email}>
      <PageTitle title="Diagnostics report">
        <Link className="link" href="/admin/diagnostics">
          All reports
        </Link>
      </PageTitle>
      <Table
        head={["", ""]}
        empty=""
        rows={[
          ["User", row.email ?? row.userId],
          ["From", row.source === "agent" ? "Cloud agent" : "App or CLI (signed in)"],
          ["Received", when(row.uploadedAt)],
          ["Size", bytes(row.sizeBytes)],
          ["Deleted on", when(row.expiresAt)],
          ["Report id", row.id],
          ...("bundle" in loaded
            ? [
                ["Format", loaded.bundle.format],
                ["Redacted before upload", loaded.bundle.redacted ? "yes" : "NO (sent with --no-redact)"],
                ["Collected", when(loaded.bundle.created)],
              ]
            : []),
        ]}
      />
      <div className="mt-4">
        <a className="btn btn-secondary" href={`/api/admin/diagnostics/${row.id}/download`} download>
          Download bundle (.json.gz)
        </a>
      </div>
      {"bundle" in loaded ? (
        <div className="mt-8 grid gap-3">
          {loaded.bundle.files.map((f, i) => (
            <details key={f.label} className="card p-0" open={i === 0}>
              <summary className="cursor-pointer px-4 py-3 font-medium">
                {f.label} <span className="muted text-[13px] font-normal">({bytes(Buffer.byteLength(f.text))})</span>
              </summary>
              <pre className="px-4 pb-4 text-[12px] leading-relaxed overflow-auto max-h-[640px] whitespace-pre-wrap break-all font-mono">
                {f.text}
              </pre>
            </details>
          ))}
        </div>
      ) : (
        <p className="text-danger mt-6">{loaded.error}</p>
      )}
    </AdminShell>
  );
}
