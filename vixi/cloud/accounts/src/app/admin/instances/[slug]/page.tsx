import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { agentUrl, parseAgentsOrigin } from "@/lib/agent-url";
import { requireAdminPage } from "@/lib/admin/auth";
import { instanceBySlug } from "@/lib/admin/data";
import { opsClient } from "@/lib/admin/ops";
import { listKeySpend } from "@/lib/admin/spend";
import { AdminShell, bytes, PageTitle, StatusPill, Table, usd, when } from "../../admin-shell";
import { InstanceActions } from "./actions";

export const metadata: Metadata = { title: "Admin · Instance", robots: { index: false } };
export const dynamic = "force-dynamic";

const TAILS = [100, 200, 500, 1000] as const;

function message(err: unknown): string {
  return err instanceof Error ? err.message : "failed";
}

type ContainerStats = NonNullable<Awaited<ReturnType<typeof opsClient.stats>>>;

/** The container's live resource use, one table row per figure. */
function containerRows(s: ContainerStats) {
  return [
    ["State", <StatusPill key="s" status={s.state} />],
    ["Health", s.health ?? "—"],
    ["Started", when(s.startedAt)],
    ["Restarts", String(s.restartCount)],
    ["CPU", s.cpuPercent === null ? "—" : `${s.cpuPercent}% of a core`],
    ["Memory", s.memoryBytes === null ? `limit ${bytes(s.memoryLimitBytes)}` : `${bytes(s.memoryBytes)} of ${bytes(s.memoryLimitBytes)}`],
    ["Network", s.netRxBytes === null ? "—" : `${bytes(s.netRxBytes)} in, ${bytes(s.netTxBytes)} out`],
    ["Processes", s.pids === null ? "—" : String(s.pids)],
  ];
}

export default async function AdminInstancePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ tail?: string }>;
}) {
  const { slug } = await params;
  const admin = await requireAdminPage(`/admin/instances/${slug}`);
  const row = await instanceBySlug(slug);
  if (!row) notFound();
  const tailParam = Number((await searchParams).tail);
  const tail = (TAILS as readonly number[]).includes(tailParam) ? tailParam : 200;

  const [stats, logs, spend] = await Promise.all([
    opsClient.stats(row.containerName).then(
      (s) => ({ ok: true as const, s }),
      (err: unknown) => ({ ok: false as const, error: message(err) }),
    ),
    opsClient.logs(row.containerName, tail).then(
      (text) => ({ ok: true as const, text }),
      (err: unknown) => ({ ok: false as const, error: message(err) }),
    ),
    listKeySpend()
      .then((all) => all.find((k) => k.userId === row.userId) ?? null)
      .catch(() => undefined),
  ]);
  const url = agentUrl(row.slug, parseAgentsOrigin(process.env.VIXI_AGENTS_ORIGIN ?? ""));
  const s = stats.ok ? stats.s : null;

  return (
    <AdminShell active="/admin/instances" admin={admin.email}>
      <PageTitle title={row.slug}>
        {row.email ?? "deleted account"} · <StatusPill status={row.status} /> · {url}
      </PageTitle>
      <InstanceActions slug={row.slug} />
      <div className="grid gap-6 md:grid-cols-2 mt-6">
        <div>
          <h2 className="display text-[20px] mb-3">Container</h2>
          {stats.ok ? (
            s ? (
              <Table
                head={["", ""]}
                empty=""
                rows={containerRows(s)}
              />
            ) : (
              <p className="muted">No container exists for this instance (not provisioned yet, or removed).</p>
            )
          ) : (
            <p className="text-danger text-[14px]">Resource use unavailable: {stats.error}</p>
          )}
        </div>
        <div>
          <h2 className="display text-[20px] mb-3">Instance</h2>
          <Table
            head={["", ""]}
            empty=""
            rows={[
              ["Container", row.containerName],
              ["Volume", row.volumeName],
              ["Plan", row.plan],
              ["Keep awake", row.keepAwake ? "yes" : "no"],
              ["Image", row.image ?? "—"],
              ["Last backup", when(row.lastBackupAt)],
              ["Last error", row.lastError ?? "—"],
              ["Model spend today", spend === undefined ? "unavailable" : usd(spend?.spendToday ?? 0)],
              ["Model spend total", spend === undefined ? "unavailable" : usd(spend?.spendTotal ?? 0)],
              ["Created", when(row.createdAt)],
            ]}
          />
        </div>
      </div>
      <div className="flex items-baseline gap-3 mt-8 mb-3">
        <h2 className="display text-[20px]">Logs</h2>
        <span className="muted text-[13px]">last</span>
        {TAILS.map((n) => (
          <Link key={n} className={`text-[13px] ${n === tail ? "font-medium" : "link"}`} href={`/admin/instances/${row.slug}?tail=${n}`}>
            {n}
          </Link>
        ))}
        <span className="muted text-[13px]">lines</span>
      </div>
      {logs.ok ? (
        <pre data-testid="agent-logs" className="card p-4 text-[12px] leading-relaxed overflow-auto max-h-[560px] whitespace-pre-wrap break-all font-mono">
          {logs.text === null ? "No container." : logs.text || "(no output)"}
        </pre>
      ) : (
        <p className="text-danger text-[14px]">Logs unavailable: {logs.error}</p>
      )}
    </AdminShell>
  );
}
