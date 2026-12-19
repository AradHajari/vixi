import type { Metadata } from "next";
import Link from "next/link";
import { requireAdminPage } from "@/lib/admin/auth";
import { listUsers } from "@/lib/admin/data";
import { listKeySpend, type KeySpend } from "@/lib/admin/spend";
import { logger } from "@/lib/logger";
import { AdminShell, PageTitle, StatusPill, Table, usd, when } from "../admin-shell";

export const metadata: Metadata = { title: "Admin · Users", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const admin = await requireAdminPage("/admin/users");
  const { q = "" } = await searchParams;
  const [users, spend] = await Promise.all([
    listUsers(q),
    listKeySpend().catch((err: unknown): KeySpend[] | null => {
      logger.warn({ err }, "admin: LiteLLM key list failed");
      return null;
    }),
  ]);
  const byUser = new Map((spend ?? []).map((s) => [s.userId, s]));
  return (
    <AdminShell active="/admin/users" admin={admin.email}>
      <PageTitle title="Users">Newest first, up to 200. Search by email, name, user id or agent slug.</PageTitle>
      <search>
        <form className="flex gap-2 mb-5 max-w-[520px]">
        <input className="input" name="q" defaultValue={q} placeholder="Search users" aria-label="Search users" />
        <button className="btn btn-secondary" type="submit">
          Search
        </button>
      </form>
      </search>
      <Table
        head={["Email", "Name", "Verified", "Plan", "Agent", "Spend today", "Joined"]}
        empty={q ? "No user matches." : "No users yet."}
        rows={users.map((u) => [
          <span key="e" className="font-medium">{u.email}</span>,
          u.name,
          u.emailVerified ? "yes" : "no",
          u.plan,
          u.instance ? (
            <Link key="i" className="link" href={`/admin/instances/${u.instance.slug}`}>
              {u.instance.slug} <StatusPill status={u.instance.status} />
            </Link>
          ) : (
            "—"
          ),
          spend ? usd(byUser.get(u.id)?.spendToday ?? 0) : "unavailable",
          when(u.createdAt),
        ])}
      />
    </AdminShell>
  );
}
