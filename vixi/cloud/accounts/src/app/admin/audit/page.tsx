import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin/auth";
import { listAudit } from "@/lib/admin/data";
import { AdminShell, PageTitle, Table, when } from "../admin-shell";

export const metadata: Metadata = { title: "Admin · Audit", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminAuditPage({ searchParams }: { searchParams: Promise<{ user?: string; action?: string }> }) {
  const admin = await requireAdminPage("/admin/audit");
  const { user = "", action = "" } = await searchParams;
  const rows = await listAudit({ user, action });
  return (
    <AdminShell active="/admin/audit" admin={admin.email}>
      <PageTitle title="Audit events">Newest first, up to 200. Admin actions are recorded against the account they touched.</PageTitle>
      <search>
        <form className="flex flex-wrap gap-2 mb-5">
        <input className="input max-w-[300px]" name="user" defaultValue={user} placeholder="User email or id" aria-label="User" />
        <input className="input max-w-[260px]" name="action" defaultValue={action} placeholder="Action prefix, e.g. admin." aria-label="Action" />
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>
      </search>
      <Table
        head={["When", "Action", "User", "Details"]}
        empty="No events match."
        rows={rows.map((e) => [
          when(e.createdAt),
          <code key="a" className="text-[13px]">{e.action}</code>,
          e.email ?? e.userId ?? "—",
          <code key="d" className="text-[12px] break-all">{JSON.stringify(e.data)}</code>,
        ])}
      />
    </AdminShell>
  );
}
