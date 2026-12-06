"use client";
// Workflows list: what runs, when, who owns it and how the last run went.
import Link from "../../platform/router";
import type { WorkflowDto as Workflow } from "@hermes/client";
import { triggerText } from "./work-data";
export { RUN_LABEL, RUN_TONE } from "./work-data";
import { Glyph } from "./glyphs";
import { BtnLink, EmptyState, Head, LoadingRows, Loader, Page, Pill, ago, useLoad } from "./kit";
import { useWork } from "./org";
import { useT } from "../i18n/provider";

export const TRIGGER_ICON: Record<string, string> = { schedule: "calendar", webhook: "link", email: "mail", slack: "hash", manual: "play", event: "bolt", file: "upload" };
export const triggerKind = (w: Pick<Workflow, "trigger">) => String(w.trigger?.kind ?? "manual");
export function WorkflowStatus({ status }: { status: Workflow["status"] }) {
  const t = useT("app.work.workflows");
  return status === "active" ? <Pill tone="ok"><span className="dot" />{t("status.on")}</Pill> : status === "paused" ? <Pill icon="pause">{t("status.paused")}</Pill> : <Pill icon="edit">{t("status.draft")}</Pill>;
}

export function WorkflowsPage() {
  const t = useT("app.work.workflows");
  const { client, can, who } = useWork();
  const list = useLoad(() => client.work.workflows(), [client]);
  const canCreate = can("workflows.create");
  return (
    <Page>
      <Head title={t("title")} lede={t("lede")}
        actions={canCreate ? <BtnLink href="/app/work/workflows/new" kind="primary" icon="plus">{t("newWorkflow")}</BtnLink> : undefined} />
      <Loader state={list} skeleton={<LoadingRows n={4} />}>
        {(ws) => ws.length ? (
          <ul className="group vx-stagger">
            {ws.map((w) => (
              <li key={w.id}>
                <Link href={`/app/work/workflows/${w.id}`} className="group-row flex-wrap transition-colors hover:bg-[var(--hover)]" data-testid="workflow-row">
                  <span className="tile"><Glyph name={TRIGGER_ICON[triggerKind(w)] ?? "flow"} /></span>
                  <div className="min-w-0 flex-1 basis-[220px]">
                    <p className="group-title">{w.name}</p>
                    <p className="group-detail truncate">{w.agentId ? t("rowAgent", { trigger: triggerText(w.trigger), agent: who(w.agentId, t("aTeammate")), owner: who(w.ownerId) }) : t("rowOwner", { trigger: triggerText(w.trigger), owner: who(w.ownerId) })}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    <span>{t("versionChanged", { version: w.version, ago: ago(w.updatedAt) })}</span>
                    {w.source && <Pill icon="sparkle">{t("starterKit")}</Pill>}
                    <WorkflowStatus status={w.status} />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon="flow" title={t("emptyTitle")} action={canCreate ? <BtnLink href="/app/work/workflows/new" kind="primary" icon="plus">{t("describeFirst")}</BtnLink> : undefined}>
            {t("emptyBody")}
          </EmptyState>
        )}
      </Loader>
    </Page>
  );
}
