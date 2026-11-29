"use client";
// "Add to calendar" for a study plan (study overlay ?study=plan:<id>:calendar): Google or Outlook through the user's
// connections (POST /edu/plans/:id/calendar), or an .ics download.
import { ChatLink as Link } from "../overlay/link";
import { studyHref } from "../overlay/target";
import { useState } from "react";
import type { StudyPlan } from "@hermes/protocol";
import { ErrorBox, Skeleton, SkeletonRow, Spinner } from "../../ui";
import { useLocale, useT } from "../../i18n/provider";
import { errorMessage } from "../../../lib/hermes";
import { ACTIVITY_TOOL, groupPlanByDay, planToIcs } from "../lib";
import { LearnGlyph, LearnHeader, LearnPage, LoadState, ToolTile, useEdu, useLoad } from "../ui";
import { useDayHeading } from "./plan-view";

export function PlanCalendar({ id }: { id: string }) {
  const t = useT("app.learn.plan.calendar");
  const locale = useLocale();
  const dayHeading = useDayHeading();
  const edu = useEdu();
  const plan = useLoad<StudyPlan>(`plan:${id}`, () => edu.plan(id));
  const [busy, setBusy] = useState<"google" | "outlook" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const p = plan.data;
  if (plan.error && !p) return <LearnPage><LoadState error={plan.error} status={plan.status} onRetry={plan.reload} /></LearnPage>;
  if (!p) return <LearnPage><CalendarSkeleton /></LearnPage>;
  const upcoming = p.items.filter((i) => i.at && !i.done);
  const add = async (provider: "google" | "outlook") => {
    setBusy(provider); setError(null);
    try {
      const r = await edu.planToCalendar(id, provider);
      setDone(r.message ?? t("added", { count: r.events }));
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  };
  const ics = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([planToIcs(p)], { type: "text/calendar" }));
    a.download = `${p.title.replace(/[^\w .-]+/g, "_")}.ics`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  };
  return (
    <LearnPage width="narrow" testid="plan-calendar">
      <LearnHeader back={{ href: studyHref(`plan:${id}`), label: p.title }} tool="plan" title={t("title")}
        subtitle={t("subtitle", { count: upcoming.length, title: p.title })} />
      {done ? (
        <div className="banner vx-rise" role="status" data-testid="calendar-done">
          <LearnGlyph name="check" className="text-success" />
          <p className="banner-text">{done}</p>
          <Link href={studyHref(`plan:${id}`)} className="btn btn-secondary btn-sm">{t("backToPlan")}</Link>
        </div>
      ) : (
        <div className="group">
          {(["google", "outlook"] as const).map((prov) => (
            <button key={prov} type="button" className="group-row disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => void add(prov)} disabled={!!busy || !upcoming.length} data-testid={`calendar-${prov}`}>
              <span className="tile" aria-hidden>{busy === prov ? <Spinner className="size-4" /> : <LearnGlyph name="calendar" />}</span>
              <span className="min-w-0 flex-1">
                <span className="group-title block">{t(prov === "google" ? "google" : "outlook")}</span>
                <span className="group-detail block">{t(prov === "google" ? "usesGoogle" : "usesMicrosoft")}</span>
              </span>
              <LearnGlyph name="plus" className="size-4 shrink-0 text-faint-text" />
            </button>
          ))}
        </div>
      )}
      {error && <div className="vx-rise mt-3"><ErrorBox>{error}{/connect/i.test(error) ? <> · <Link href="/app/connections" className="link">{t("connections")}</Link></> : null}</ErrorBox></div>}
      <button type="button" className="btn btn-ghost btn-sm mt-3" onClick={ics} disabled={!upcoming.length}><LearnGlyph name="download" className="size-4" />{t("downloadIcs")}</button>

      <h2 className="section-title">{t("sessions")}</h2>
      {upcoming.length ? (
        <div className="vx-stagger grid gap-4" data-testid="calendar-agenda">
          {groupPlanByDay(upcoming).map((g) => (
            <div key={g.day ?? "any"}>
              <p className="mb-2 px-1 text-xs text-faint-text">{dayHeading(g.day)}</p>
              <ul className="group">
                {g.items.map((it) => (
                  <li key={it.id} className="group-row">
                    <ToolTile tool={ACTIVITY_TOOL[it.activity]} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="group-title block truncate">{it.title}</span>
                      <span className="group-detail block tabular-nums">{new Date(it.at!).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}</span>
                    </span>
                    <span className="group-value !text-fs-13 tabular-nums">{t("minutes", { count: it.minutes })}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty vx-fade card !py-8">
          <ToolTile tool="plan" size="lg" />
          <p className="empty-text">{t("none")}</p>
        </div>
      )}
    </LearnPage>
  );
}

function CalendarSkeleton() {
  const t = useT("app.learn.ui");
  return (
    <div aria-busy="true" aria-label={t("loading")}>
      <div className="mb-8 grid gap-2.5"><Skeleton className="h-7 w-1/2" /><Skeleton className="h-4 w-4/5" /></div>
      <div className="group">{[0, 1].map((i) => <SkeletonRow key={i} className="group-row" />)}</div>
      <Skeleton className="mb-3 ms-1 mt-10 h-3.5 w-24" />
      <div className="group">{[0, 1, 2].map((i) => <SkeletonRow key={i} className="group-row" />)}</div>
    </div>
  );
}
