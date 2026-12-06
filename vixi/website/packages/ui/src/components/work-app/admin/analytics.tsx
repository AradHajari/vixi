"use client";
// Admin › Analytics: adoption, answers, teammates, hours saved, spend, knowledge health, risk (last 30 days).
import type { ReactNode } from "react";
import { HBars, LineChart } from "../charts";
import { Glyph } from "../glyphs";
import { ErrorState, Stat, money, pct, useLoad } from "../kit";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

function Panel({ title, sub, children, className }: { title: string; sub?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card p-4 min-w-0 ${className ?? ""}`}>
      <h2 className="text-fs-15 font-semibold tracking-tight">{title}</h2>
      {sub && <p className="text-fs-13 text-muted mt-0.5">{sub}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function AnalyticsSection() {
  const t = useT("app.work.admin.analytics");
  const { client } = useWork();
  const state = useLoad(() => client.work.analytics(), [client]);
  const a = state.data;
  if (state.error && !a) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!a) return (
    <div className="space-y-4" aria-busy="true" aria-label={t("loading")}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <div key={i} className="skel h-[96px] rounded-2xl" />)}</div>
      <div className="skel h-[300px] rounded-2xl" />
    </div>
  );
  const days = a.series.length;
  const series = (k: "questions" | "answersCited" | "hoursSaved" | "activeUsers") => a.series.map((x) => ({ day: x.day, value: x[k] }));
  return (
    <div className="space-y-4" data-testid="analytics">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card p-4"><Stat value={`${a.adoption.peakDailyActive}/${a.adoption.members}`} label={t("peakDaily")} hint={t("activePersonDays", { n: a.adoption.activeUserDays })} /></div>
        <div className="card p-4"><Stat value={t("number", { n: a.questions.asked })} label={t("questionsAsked")} hint={t("answeredWithSources", { pct: pct(a.questions.citedRate) })} /></div>
        <div className="card p-4"><Stat value={t("hours", { n: a.hoursSaved })} label={t("hoursSaved")} hint={t("tasksDone", { n: a.tasks.done })} /></div>
        <div className="card p-4"><Stat value={money(a.spend.totalCents)} label={t("spent")} hint={t("lastDays", { n: days })} /></div>
      </div>

      <Panel title={t("questions")} sub={t("questionsSub", { answers: a.questions.answersWithCitations, searches: a.questions.searches })}>
        <LineChart label={t("questionsChart")} data={series("questions")}
          second={{ data: series("answersCited"), label: t("withSources"), firstLabel: t("asked") }} area={false} />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={t("activePerDay")} sub={t("peopleInOrg", { count: a.adoption.members })}>
          <LineChart label={t("activePerDay")} data={series("activeUsers")} height={160} />
        </Panel>
        <Panel title={t("tasksByTeammate")} sub={t("tasksSub", { done: a.tasks.done, accepted: a.tasks.proposalsAccepted, rejected: a.tasks.proposalsRejected })}>
          {a.tasksByAgent.length ? <HBars label={t("tasksDoneByTeammate")} rows={[...a.tasksByAgent].sort((x, y) => y.done - x.done).map((r) => ({ label: r.name, value: r.done, sub: t("hoursSavedSub", { n: r.hoursSaved }) }))} /> : <p className="text-fs-13 text-muted">{t("noTeammates")}</p>}
        </Panel>
        <Panel title={t("spendByTeam")}>
          {a.spend.byTeam.length ? <HBars label={t("spendByTeam")} format={(v) => money(v)} rows={[...a.spend.byTeam].sort((x, y) => y.cents - x.cents).map((r) => ({ label: r.name, value: r.cents }))} /> : <p className="text-fs-13 text-muted">{t("noSpend")}</p>}
        </Panel>
        <Panel title={t("spendByTeammate")} sub={t("spendByTeammateSub")}>
          {a.spend.byAgent.length ? <HBars label={t("spendByTeammate")} format={(v) => money(v)} rows={[...a.spend.byAgent].sort((x, y) => y.cents - x.cents).map((r) => ({ label: r.name, value: r.cents, sub: t("monthSub", { spent: money(r.monthCents), budget: money(r.budgetCents) }) }))} /> : <p className="text-fs-13 text-muted">{t("noTeammates")}</p>}
        </Panel>
      </div>

      <Panel title={t("hoursPerDay")}>
        <LineChart label={t("hoursPerDay")} data={series("hoursSaved")} unit={t("hourUnit")} height={160} />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={t("knowledgeHealth")}>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Stat value={a.knowledgeHealth.openGaps ?? "—"} label={t("openGaps")} />
            <Stat value={pct(a.knowledgeHealth.coverage)} label={t("questionsCovered")} />
            <Stat value={a.knowledgeHealth.staleness === null ? "—" : pct(a.knowledgeHealth.staleness)} label={t("staleContent")} />
          </div>
        </Panel>
        <Panel title={t("risk.title")}>
          <ul className="space-y-2.5 text-sm">
            {[
              ["shield", t("risk.blocked"), a.risk.blockedActions],
              ["inbox", t("risk.approvalsRequested"), a.risk.approvalsRequested],
              ["x", t("risk.approvalsDenied"), a.risk.approvalsDenied],
              ["clock", t("risk.approvalsExpired"), a.risk.approvalsExpired],
              ["alert", t("risk.tainted"), a.risk.taintedRuns],
              ["bell", t("risk.escalations"), a.risk.escalations],
              ["lock", t("risk.dlp"), a.risk.dlpHits],
              ["check", t("risk.exposureFixed"), a.risk.exposureFixes],
            ].map(([icon, label, v]) => (
              <li key={String(label)} className="flex items-center gap-3">
                <span className="tile"><Glyph name={String(icon)} /></span>
                <span className="flex-1">{label}</span>
                <span className="tabular-nums font-medium">{t("number", { n: Number(v) })}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
