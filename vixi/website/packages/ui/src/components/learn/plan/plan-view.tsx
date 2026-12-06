"use client";
// Study plan (study overlay ?study=plan:<id>): a timeline of sessions up to the exam, check off as you go, add to calendar.
import { ChatLink as Link } from "../overlay/link";
import { studyHref } from "../overlay/target";
import { useState } from "react";
import type { PlanItem, StudyPlan } from "@hermes/protocol";
import { Skeleton, SkeletonRow, cx } from "../../ui";
import { useLocale, useT } from "../../i18n/provider";
import type { Translator } from "../../../lib/i18n/format";
import { useApp } from "../../app/app-root";
import { errorMessage } from "../../../lib/hermes";
import { ACTIVITY_TOOL, chatHref, daysUntil, eduHref, groupPlanByDay } from "../lib";
import { LearnGlyph, LearnHeader, LearnPage, LoadState, ProgressBar, TOOLS, ToolTile, useEdu, useExamLabel, useLoad, useToolLabel } from "../ui";

/** "Today · Monday, Oct 5" / "Tomorrow · …" / the date / "Any time" (unscheduled). */
export function useDayHeading(): (day: string | null) => string {
  const t = useT("app.learn.plan");
  const locale = useLocale();
  return (day) => {
    if (!day) return t("anyTime");
    const [y, m, d] = day.split("-").map(Number);
    const date = new Date(y!, m! - 1, d!);
    const diff = daysUntil(date.toISOString());
    const label = date.toLocaleDateString(locale, { weekday: "long", month: "short", day: "numeric" });
    return diff === 0 ? t("todayLabel", { date: label }) : diff === 1 ? t("tomorrowLabel", { date: label }) : label;
  };
}

/** `t`: a translator scoped to "app.learn.plan" (used for the prompts a session without a set opens chat with). */
export function itemHref(item: PlanItem, plan: StudyPlan, t: Translator): string {
  const own = eduHref(item.ref);
  if (own) return own;
  const set = plan.setId;
  switch (item.activity) {
    case "cards": return studyHref(set ? `set:${set}:review` : "review");
    case "quiz": return set ? studyHref(`set:${set}:quizzes`) : chatHref({ q: t("promptQuiz", { title: item.title }) });
    case "test": return set ? studyHref(`set:${set}:tests`) : chatHref({ q: t("promptTest", { title: item.title }) });
    case "notes": return set ? studyHref(`set:${set}:notes`) : chatHref({ q: t("promptNotes", { title: item.title }) });
    case "tutor": return chatHref({ q: item.title, set, mode: "explain" });
  }
}

export function PlanView({ id }: { id: string }) {
  const t = useT("app.learn.plan");
  const locale = useLocale();
  const dayHeading = useDayHeading();
  const examLabel = useExamLabel();
  const toolLabel = useToolLabel();
  const edu = useEdu();
  const { toast } = useApp();
  const plan = useLoad<StudyPlan>(`plan:${id}`, () => edu.plan(id));
  const [savingId, setSavingId] = useState<string | null>(null);
  const p = plan.data;

  const toggle = async (item: PlanItem) => {
    if (!p) return;
    const items = p.items.map((x) => (x.id === item.id ? { ...x, done: !x.done } : x));
    plan.setData({ ...p, items });
    setSavingId(item.id);
    try { plan.setData(await edu.updatePlan(id, { items })); }
    catch (e) { plan.setData(p); toast(errorMessage(e), "error"); } finally { setSavingId(null); }
  };
  const setExam = async (value: string) => {
    if (!p) return;
    try { plan.setData(await edu.updatePlan(id, { examAt: value ? new Date(`${value}T09:00`).toISOString() : null })); }
    catch (e) { toast(errorMessage(e), "error"); }
  };

  if (plan.error && !p) return <LearnPage width="wide"><LoadState error={plan.error} status={plan.status} onRetry={plan.reload} /></LearnPage>;
  if (!p) return <LearnPage width="wide"><PlanSkeleton /></LearnPage>;
  const done = p.items.filter((i) => i.done).length;
  const minutesLeft = p.items.filter((i) => !i.done).reduce((t, i) => t + i.minutes, 0);
  const groups = groupPlanByDay(p.items);
  const examDay = p.examAt ? new Date(p.examAt) : null;
  const examValue = examDay ? `${examDay.getFullYear()}-${String(examDay.getMonth() + 1).padStart(2, "0")}-${String(examDay.getDate()).padStart(2, "0")}` : "";
  const replanHref = chatHref({ q: t("replanPrompt", { title: p.title }), set: p.setId });

  return (
    <LearnPage width="wide" testid="plan-view">
      <LearnHeader back={p.setId ? { href: studyHref(`set:${p.setId}:plan`), label: t("studySet") } : undefined}
        tool="plan" title={p.title} subtitle={[examLabel(p.examAt), t("sessionsDone", { done, total: p.items.length }), minutesLeft ? t("minutesToGo", { minutes: minutesLeft }) : null].filter(Boolean).join(" · ")}
        actions={<Link href={studyHref(`plan:${id}:calendar`)} className="btn btn-primary max-sm:w-full" data-testid="add-to-calendar"><LearnGlyph name="calendar" className="size-4" />{t("addToCalendar")}</Link>} />
      <ProgressBar value={p.items.length ? done / p.items.length : 0} className="-mt-2 mb-8" label={t("progress")} />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
        {groups.length ? (
          <ol className="vx-stagger grid min-w-0 gap-6" data-testid="timeline">
            {groups.map((g) => (
              <li key={g.day ?? "any"}>
                <h2 className="section-title !mt-0">{dayHeading(g.day)}</h2>
                <ul className="group">
                  {g.items.map((item) => {
                    const tool = TOOLS[ACTIVITY_TOOL[item.activity]];
                    return (
                      <li key={item.id} data-testid="plan-item" data-done={!!item.done} className="group-row">
                        <button type="button" role="checkbox" aria-checked={!!item.done} aria-label={t(item.done ? "markNotDone" : "markDone", { title: item.title })} disabled={savingId === item.id}
                          onClick={() => void toggle(item)}
                          className={cx("relative grid size-6 shrink-0 place-items-center rounded-full border-2 transition-colors duration-[var(--t-2)] before:absolute before:-inset-2.5 before:content-['']", item.done ? "border-success bg-success text-white" : "border-border-strong hover:border-text")}>
                          {item.done && <LearnGlyph name="check" className="vx-pop size-3.5" />}
                        </button>
                        <ToolTile tool={tool} size="sm" className={cx("max-sm:hidden", item.done && "opacity-50")} />
                        <div className="min-w-0 flex-1">
                          <p className={cx("group-title truncate transition-colors duration-[var(--t-2)]", item.done && "!text-muted line-through decoration-[var(--border-strong)]")}>{item.title}</p>
                          <p className="group-detail truncate">{[tool.key === "tutor" ? t("withVixi") : toolLabel(tool.key), t("minutes", { count: item.minutes }), item.at ? new Date(item.at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }) : null].filter(Boolean).join(" · ")}</p>
                        </div>
                        {!item.done && <Link href={itemHref(item, p, t)} className="btn btn-secondary btn-sm">{t("start")}</Link>}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
        ) : (
          <div className="empty vx-fade card" data-testid="timeline">
            <ToolTile tool="plan" size="lg" />
            <p className="empty-text">{t("calendar.none")}</p>
            <div className="empty-action"><Link href={replanHref} className="btn btn-secondary">{t("replan")}</Link></div>
          </div>
        )}

        <aside className="grid content-start gap-3 lg:sticky lg:top-4 lg:self-start">
          <div className="card p-4">
            <p className="text-fs-13 text-muted">{t("examDate")}</p>
            <p className="mt-0.5 text-fs-15 font-semibold">{examDay ? examDay.toLocaleDateString(locale, { weekday: "short", month: "long", day: "numeric" }) : t("notSet")}</p>
            {p.examAt && <p className="text-fs-13 text-muted">{examLabel(p.examAt)}</p>}
            <label htmlFor="exam-date" className="label mt-4">{t("change")}</label>
            <input id="exam-date" type="date" className="input" defaultValue={examValue} onChange={(e) => void setExam(e.target.value)} />
          </div>
          {groups.length > 0 && (
            <div className="card p-4">
              <p className="text-sm font-medium">{t("behindTitle")}</p>
              <p className="mt-1 text-fs-13 text-muted">{t("behindBody")}</p>
              <Link href={replanHref} className="btn btn-secondary btn-sm mt-3">{t("replan")}</Link>
            </div>
          )}
        </aside>
      </div>
    </LearnPage>
  );
}

/** Loading: title, progress line and two days of rows where the real ones land. */
function PlanSkeleton() {
  const t = useT("app.learn.ui");
  return (
    <div aria-busy="true" aria-label={t("loading")}>
      <div className="mb-8 grid gap-2.5"><Skeleton className="h-7 w-2/5" /><Skeleton className="h-4 w-3/5" /></div>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="grid gap-6">
          {[3, 2].map((n, i) => (
            <div key={i}>
              <Skeleton className="mb-3 ms-1 h-3.5 w-36" />
              <div className="group">{Array.from({ length: n }, (_, j) => <SkeletonRow key={j} className="group-row" />)}</div>
            </div>
          ))}
        </div>
        <Skeleton className="h-40 rounded-2xl" />
      </div>
    </div>
  );
}
