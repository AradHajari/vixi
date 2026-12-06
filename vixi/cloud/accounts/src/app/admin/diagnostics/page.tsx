import type { Metadata } from "next";
import Link from "next/link";
import { requireAdminPage } from "@/lib/admin/auth";
import { listDiagnostics } from "@/lib/admin/data";
import { AdminShell, bytes, PageTitle, Table, when } from "../admin-shell";

export const metadata: Metadata = { title: "Admin · Diagnostics", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminDiagnosticsPage() {
  const admin = await requireAdminPage("/admin/diagnostics");
  const rows = await listDiagnostics();
  return (
    <AdminShell active="/admin/diagnostics" admin={admin.email}>
      <PageTitle title="Diagnostics reports">
        Bundles users sent with &ldquo;Send diagnostics&rdquo; or <code>vixi debug share</code>. Redacted on the user&apos;s
        machine; deleted 30 days after upload. Opening one is recorded in the audit log.
      </PageTitle>
      <Table
        head={["Received", "User", "From", "Size", "Deleted on", ""]}
        empty="No reports."
        rows={rows.map((d) => [
          when(d.uploadedAt ?? d.createdAt),
          d.email ?? d.userId,
          d.source,
          bytes(d.sizeBytes),
          when(d.expiresAt).slice(0, 10),
          <Link key="o" className="link" href={`/admin/diagnostics/${d.id}`}>
            Open
          </Link>,
        ])}
      />
    </AdminShell>
  );
}
