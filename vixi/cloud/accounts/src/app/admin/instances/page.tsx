import type { Metadata } from "next";
import Link from "next/link";
import { requireAdminPage } from "@/lib/admin/auth";
import { listInstances } from "@/lib/admin/data";
import { AdminShell, PageTitle, StatusPill, Table, when } from "../admin-shell";

export const metadata: Metadata = { title: "Admin · Instances", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminInstancesPage() {
  const admin = await requireAdminPage("/admin/instances");
  const rows = await listInstances();
  return (
    <AdminShell active="/admin/instances" admin={admin.email}>
      <PageTitle title="Instances">One agent per account. Open one for its resource use, logs and controls.</PageTitle>
      <Table
        head={["Agent", "Owner", "Status", "Plan", "Keep awake", "Last error", "Updated"]}
        empty="No instances yet."
        rows={rows.map((i) => [
          <Link key="l" className="link font-medium" href={`/admin/instances/${i.slug}`}>
            {i.slug}
          </Link>,
          i.email ?? <span className="muted">deleted account</span>,
          <StatusPill key="s" status={i.status} />,
          i.plan,
          i.keepAwake ? "yes" : "no",
          i.lastError ? <span className="text-[13px]">{i.lastError.slice(0, 120)}</span> : "—",
          when(i.updatedAt),
        ])}
      />
    </AdminShell>
  );
}
