"use client";
// AI teammates gallery: every teammate with its stage, owner, budget and what it's waiting on.
import Link from "../../platform/router";
import type { AgentDto, AgentStage } from "@hermes/client";
import { kitGlyph, toneOf } from "./work-data";
import { Glyph } from "./glyphs";
import { Avatar, BtnLink, EmptyState, Head, LoadingCards, Loader, Meter, Page, Pill, Section, ago, money, useLoad } from "./kit";
import { useWork } from "./org";
import { useT } from "../i18n/provider";

// Stage labels live in app.work.teammates.stage.<stage>.
export function StagePill({ stage }: { stage: AgentStage }) {
  const t = useT("app.work.teammates");
  const tone = stage === "shadow" ? "accent" : stage === "supervised" ? "warn" : stage === "autonomous" ? "ok" : undefined;
  const icon = stage === "shadow" ? "eye" : stage === "supervised" ? "shieldCheck" : stage === "autonomous" ? "bolt" : stage === "paused" ? "pause" : "edit";
  return <Pill tone={tone} icon={icon} data-testid="stage-pill">{t(`stage.${stage}`)}</Pill>;
}

export function TeammatesPage() {
  const t = useT("app.work.teammates");
  const { client, can } = useWork();
  const agents = useLoad(() => client.work.agents(), [client]);
  const kits = useLoad(() => client.work.templates(), [client]);
  const canCreate = can("agents.create");
  return (
    <Page>
      <Head
        title={t("title")}
        lede={t("lede")}
        actions={canCreate ? <BtnLink href="/app/work/teammates/new" kind="primary" icon="plus">{t("newTeammate")}</BtnLink> : undefined}
      />
      <Loader state={agents} skeleton={<LoadingCards n={3} h={232} />}>
        {(list) => list.some((a) => a.stage !== "retired") ? (
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 vx-stagger">
            {list.filter((a) => a.stage !== "retired").map((a) => <li key={a.id}><TeammateCard a={a} /></li>)}
          </ul>
        ) : (
          <EmptyState icon="bot" title={t("emptyTitle")} action={canCreate ? <BtnLink href="/app/work/teammates/new" kind="primary" icon="plus">{t("createFromKit")}</BtnLink> : undefined}>
            {t("emptyBody")}
          </EmptyState>
        )}
      </Loader>
      {canCreate && kits.data && (
        <Section title={t("kits.title")} sub={t("kits.sub")} action={<Link href="/app/work/teammates/new" className="text-sm font-medium text-accent">{t("kits.seeAll")}</Link>}>
          <ul className="flex gap-2 overflow-x-auto pb-1" style={{ scrollbarWidth: "none" }}>
            {kits.data.map((k) => (
              <li key={k.id} className="shrink-0">
                <Link href={`/app/work/teammates/new?kit=${k.id}`} className="card wk-card-link flex items-center gap-2.5 py-2 ps-2.5 pe-4 text-sm">
                  <span className="tile"><Glyph name={kitGlyph(k.id)} /></span>
                  <span className="font-medium">{k.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </Page>
  );
}

/** What people read about a teammate: its summary, or (custom teammates without one) the first paragraph of its job. */
export const agentSummary = (a: Pick<AgentDto, "summary" | "job">): string => a.summary?.trim() || a.job.split(/\n\s*\n/)[0]!.trim();

function TeammateCard({ a }: { a: AgentDto }) {
  const t = useT("app.work.teammates");
  const { who } = useWork();
  const last = a.stats.lastTask;
  return (
    <Link href={`/app/work/teammates/${a.id}`} className="card p-4 wk-card-link flex h-full flex-col gap-3" data-testid="teammate-card">
      <div className="flex items-start gap-3">
        <Avatar name={a.name} agent tone={toneOf(a.id)} />
        <div className="min-w-0 flex-1">
          <p className="group-title">{a.name}</p>
          <p className="group-detail truncate">{t("ownerLine", { owner: who(a.ownerId) })}</p>
        </div>
        <StagePill stage={a.stage} />
      </div>
      <p className="text-fs-13 text-muted" style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", minHeight: "3em" }}>{agentSummary(a)}</p>
      <div>
        <div className="mb-1.5 flex justify-between text-xs text-muted"><span>{t("budgetMonth")}</span><span className="tabular-nums">{t("budgetOf", { spent: money(a.spentCentsMonth), budget: money(a.budgetCentsMonth) })}</span></div>
        <Meter value={a.spentCentsMonth} max={a.budgetCentsMonth} label={t("budgetUsed", { name: a.name })} />
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs text-muted">
        {a.stats.waiting > 0 ? <Pill tone="warn" icon="clock">{t("waitingForYou", { count: a.stats.waiting })}</Pill> : <Pill icon="check">{t("nothingWaiting")}</Pill>}
        {last && <span className="truncate min-w-0 flex-1" title={last.title}>{ago(last.at)} · {last.title}</span>}
      </div>
    </Link>
  );
}
