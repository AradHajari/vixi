import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin/auth";
import { instanceCounts, planCounts } from "@/lib/admin/data";
import { queueDepths, systemChecks, type QueueDepth } from "@/lib/admin/health";
import { AdminShell, PageTitle, StatusPill, Table } from "./admin-shell";

export const metadata: Metadata = { title: "Admin · Health", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminHealthPage() {
  const admin = await requireAdminPage("/admin");
  const [checks, queues, plans, instances] = await Promise.all([
    systemChecks(),
    queueDepths().catch((): QueueDepth[] | null => null),
    planCounts(),
    instanceCounts(),
  ]);
  const down = checks.filter((c) => !c.ok).length;
  return (
    <AdminShell active="/admin" admin={admin.email}>
      <PageTitle title="System health">
        {down === 0 ? "Every platform service answers." : `${down} service${down === 1 ? "" : "s"} not answering.`}
      </PageTitle>
      <Table
        head={["Service", "Status", "Detail", "Time"]}
        empty="No checks."
        rows={checks.map((c) => [c.name, <StatusPill key="s" status={c.ok ? "ok" : "failed"} />, c.detail, `${c.ms} ms`])}
      />
      <div className="grid gap-6 md:grid-cols-2 mt-8">
        <div>
          <h2 className="display text-[20px] mb-3">Accounts</h2>
          <Table
            head={["Plan", "Users"]}
            empty="No users."
            rows={Object.entries(plans).map(([p, n]) => [p, String(n)])}
          />
        </div>
        <div>
          <h2 className="display text-[20px] mb-3">Agents</h2>
          <Table
            head={["Status", "Instances"]}
            empty="No instances yet."
            rows={Object.entries(instances).map(([s, n]) => [<StatusPill key="s" status={s} />, String(n)])}
          />
        </div>
      </div>
      <h2 className="display text-[20px] mt-8 mb-3">Job queues</h2>
      {queues ? (
        <Table
          head={["Queue", "Ready", "Deferred", "Active", "Failed (retained)"]}
          empty="No queues."
          rows={queues.map((q) => [q.name, String(q.ready), String(q.deferred), String(q.active), String(q.failed)])}
        />
      ) : (
        <p className="muted">The job queue could not be read.</p>
      )}
    </AdminShell>
  );
}
