import { inArray } from "drizzle-orm";
import type { Metadata } from "next";
import { getDb } from "@/db";
import { user } from "@/db/schema/auth";
import { requireAdminPage } from "@/lib/admin/auth";
import { listKeySpend, type KeySpend } from "@/lib/admin/spend";
import { AdminShell, PageTitle, Table, usd, when } from "../admin-shell";

export const metadata: Metadata = { title: "Admin · Model spend", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminSpendPage() {
  const admin = await requireAdminPage("/admin/spend");
  let keys: KeySpend[] | null = null;
  let error = "";
  try {
    keys = await listKeySpend();
  } catch (err) {
    error = err instanceof Error ? err.message : "failed";
  }
  const ids = (keys ?? []).map((k) => k.userId);
  const emails = new Map(
    (ids.length ? await getDb().select({ id: user.id, email: user.email }).from(user).where(inArray(user.id, ids)) : []).map((u) => [u.id, u.email]),
  );
  const sorted = [...(keys ?? [])].sort((a, b) => b.spendToday - a.spendToday || b.spendTotal - a.spendTotal);
  const today = sorted.reduce((n, k) => n + k.spendToday, 0);
  const total = sorted.reduce((n, k) => n + k.spendTotal, 0);
  return (
    <AdminShell active="/admin/spend" admin={admin.email}>
      <PageTitle title="Model spend">
        From LiteLLM, per user key. &ldquo;Today&rdquo; is since the key&apos;s daily budget reset (00:00 UTC). In USD.
      </PageTitle>
      {keys ? (
        <>
          <p className="mb-4 text-[15px]">
            All users: <span className="font-medium">{usd(today)}</span> today, <span className="font-medium">{usd(total)}</span> in total.
          </p>
          <Table
            head={["User", "Today", "Daily budget", "Used", "Total", "Models", "Last active", "Resets"]}
            empty="No model keys yet."
            rows={sorted.map((k) => [
              emails.get(k.userId) ?? <span className="muted">{k.userId} (no account)</span>,
              usd(k.spendToday),
              k.budget === null ? "none" : `$${k.budget.toFixed(2)}`,
              k.budget ? `${Math.round((k.spendToday / k.budget) * 100)}%` : "—",
              usd(k.spendTotal),
              k.models.join(", "),
              when(k.lastActive),
              when(k.resetsAt),
            ])}
          />
        </>
      ) : (
        <p className="text-danger">LiteLLM could not be read: {error}</p>
      )}
    </AdminShell>
  );
}
