import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin/auth";
import { planCounts } from "@/lib/admin/data";
import { effectivePlan, formatCad, PLAN_IDS } from "@/lib/plans";
import { AdminShell, PageTitle, Table } from "../admin-shell";

export const metadata: Metadata = { title: "Admin · Plans", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminPlansPage() {
  const admin = await requireAdminPage("/admin/plans");
  const counts = await planCounts();
  const overrides = { dailyUsd: process.env.VIXI_PLAN_DAILY_USD, models: process.env.VIXI_PLAN_MODELS };
  return (
    <AdminShell active="/admin/plans" admin={admin.email}>
      <PageTitle title="Plans">
        As in effect on this deployment (src/lib/plans.ts with VIXI_PLAN_DAILY_USD and VIXI_PLAN_MODELS applied). Users are
        counted by their live Stripe subscription.
      </PageTitle>
      <Table
        head={["Plan", "Users", "Monthly", "Yearly", "Daily allowance", "Default model", "Models", "Keep awake", "Trial"]}
        empty="No plans."
        rows={PLAN_IDS.map((id) => {
          const p = effectivePlan(id, overrides);
          return [
            <span key="n" className="font-medium">{p.name}</span>,
            String(counts[id]),
            formatCad(p.priceCents.month),
            formatCad(p.priceCents.year),
            `$${p.dailyUsd.toFixed(2)} USD`,
            p.defaultModel,
            p.models.join(", "),
            p.keepAwake ? "yes" : "no",
            p.trialDays ? `${p.trialDays} days` : "—",
          ];
        })}
      />
    </AdminShell>
  );
}
