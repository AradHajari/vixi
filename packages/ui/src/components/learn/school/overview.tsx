"use client";
// School overview: headline counts and this week's learning as plain numbers, a daily-active bar chart (single series:
// no legend, ink bars, the accent only on the day being looked at, hairline grid, tooltip, hidden table) and activity
// by tool (labelled neutral bars).
import { useState } from "react";
import type { SchoolOverview } from "@hermes/protocol";
import { cx } from "../../ui";
import { useLocale, useT } from "../../i18n/provider";
import { ToolTile, TOOLS } from "../ui";
import { StatTile } from "../teach/kit";
import { LinkPanel } from "./bits";
import { ClassPolicyChips } from "./lock";
import { TOOL_OF_EVENT, tutorModeLabel, fmtHours, fmtMinutes, niceTicks, weekday } from "./logic";

export function Overview({ o, onTab }: { o: SchoolOverview; onTab: (t: string) => void }) {
  const t = useT("app.learn.school.overview");
  const ts = useT("app.learn.school");
  const tc = useT("app.common");
  const u = o.usage;
  const pct = o.counts.students ? Math.round((u.weeklyActive / Math.max(1, o.counts.students + o.counts.teachers)) * 100) : 0;
  return (
    <div className="space-y-8" data-testid="school-overview">
      <div className="space-y-3">
        <div className="vx-stagger grid grid-cols-2 gap-3 md:grid-cols-3">
          <StatTile label={t("classes")} value={<span data-testid="count-classes">{o.counts.classes}</span>} />
          <StatTile label={t("teachers")} value={<span data-testid="count-teachers">{o.counts.teachers}</span>} hint={o.counts.admins ? t("plusAdmins", { count: o.counts.admins }) : undefined} />
          <div className="max-md:col-span-2"><StatTile label={t("students")} value={<span data-testid="count-students">{o.counts.students}</span>} hint={o.counts.under13 ? t("under13", { count: o.counts.under13 }) : undefined} /></div>
        </div>
        <div className="vx-stagger grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatTile label={t("activeWeek")} value={<span data-testid="weekly-active">{u.weeklyActive}</span>} hint={t("percentOfPeople", { pct })} />
          <StatTile label={t("studyTime")} value={fmtMinutes(u.studyMinutes, ts)} />
          <StatTile label={t("gradingTurnaround")} value={fmtHours(u.gradingTurnaroundHours, ts)} hint={t("medianHint")} />
          <StatTile label={t("submissions")} value={u.submissions7d} />
        </div>
      </div>
      <div className="grid gap-x-6 gap-y-8 [&>*]:min-w-0 lg:grid-cols-[3fr_2fr]">
        <LinkPanel title={t("dailyTitle")} description={t("dailyDescription")}>
          <div className="card p-4"><DailyChart daily={u.daily} /></div>
        </LinkPanel>
        <LinkPanel title={t("usageTitle")} description={t("usageDescription")}>
          <div className="card p-4"><ToolBars rows={u.byTool} /></div>
        </LinkPanel>
      </div>
      <div className="grid gap-x-6 gap-y-8 [&>*]:min-w-0 lg:grid-cols-2">
        <LinkPanel title={t("policyTitle")} href={{ label: tc("edit"), onClick: () => onTab("policies") }}>
          <div className="card p-4">
            <ClassPolicyChips policy={{ ...o.policy.defaults, aiGradingRequiresApproval: true }} locks={o.policy.locks} />
            <p className="mt-3 text-sm text-muted">{t.rich(o.policy.locks.tutorMode ? "policyDefaultLocked" : "policyDefaultOpen", { mode: tutorModeLabel(ts, o.policy.defaults.tutorMode), b: (c) => <span className="font-medium text-text">{c}</span> })}</p>
          </div>
        </LinkPanel>
        <LinkPanel title={t("connections")} href={{ label: t("manage"), onClick: () => onTab("lms") }}>
          <ul className="group">
            <li className="group-row"><span className="group-title min-w-0 truncate">{o.lms.classroom.domain ? t("classroomDomain", { domain: o.lms.classroom.domain }) : t("classroom")}</span><span className="group-value">{t("linked", { count: o.lms.classroom.linkedClasses })}</span></li>
            <li className="group-row"><span className="group-title min-w-0 truncate">{o.lms.canvas.host ? t("canvasHost", { host: o.lms.canvas.host }) : t("canvas")}</span><span className="group-value">{o.lms.canvas.keyConfigured ? t("linked", { count: o.lms.canvas.linkedClasses }) : t("notSetUp")}</span></li>
          </ul>
        </LinkPanel>
      </div>
    </div>
  );
}

function DailyChart({ daily }: { daily: SchoolOverview["usage"]["daily"] }) {
  const t = useT("app.learn.school.overview");
  const locale = useLocale();
  const [hover, setHover] = useState<number | null>(null);
  const ticks = niceTicks(Math.max(0, ...daily.map((d) => d.active)));
  const top = ticks[ticks.length - 1] || 1;
  const H = 184;
  // The day being looked at takes the accent; with no pointer on the chart that is the latest day.
  const lit = hover ?? daily.length - 1;
  return (
    <div data-testid="daily-chart">
      <div className="relative grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        <div className="relative text-end text-xs tabular-nums text-faint-text" style={{ height: H }} aria-hidden>
          {ticks.map((k) => <span key={k} className="absolute end-0 -translate-y-1/2 leading-none" style={{ top: H - (k / top) * H }}>{k}</span>)}
        </div>
        <div className="relative" style={{ height: H }} onMouseLeave={() => setHover(null)}>
          {ticks.map((k) => <div key={k} aria-hidden className="absolute inset-x-0 h-px bg-border" style={{ top: H - (k / top) * H }} />)}
          <div className="absolute inset-0 flex items-end gap-2 sm:gap-3" role="img" aria-label={t("dailyAria", { list: daily.map((d) => t("dailyPair", { day: weekday(d.day, locale), count: d.active })).join(", ") })}>
            {daily.map((d, i) => (
              <div key={d.day} className="relative flex h-full flex-1 items-end justify-center rounded-md outline-none focus-visible:shadow-[var(--focus-ring)]" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={t("dayActive", { day: weekday(d.day, locale), count: d.active })}>
                <div className={cx("w-full max-w-7 rounded-t-md transition-colors duration-[var(--t-2)]", lit === i ? "bg-accent" : "bg-fill")} style={{ height: `${(d.active / top) * 100}%`, minHeight: d.active ? 2 : 0 }} />
                {hover === i && (
                  <div role="tooltip" className="vx-fade pointer-events-none absolute z-10 mb-1.5 whitespace-nowrap rounded-lg bg-[var(--float)] px-2.5 py-1.5 text-xs shadow-[var(--e-2)]" style={{ bottom: `${(d.active / top) * 100}%` }}>
                    <div className="font-medium text-text">{new Date(`${d.day}T12:00:00Z`).toLocaleDateString(locale, { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" })}</div>
                    <div className="tabular-nums text-muted">{t("activeCount", { count: d.active })}</div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
        <span />
        <div className="mt-2 flex gap-2 text-center text-xs text-faint-text sm:gap-3" aria-hidden>{daily.map((d) => <span key={d.day} className={cx("flex-1 transition-colors duration-[var(--t-2)]", lit === daily.indexOf(d) && "text-text")}>{weekday(d.day, locale)}</span>)}</div>
      </div>
      <table className="sr-only"><caption>{t("dailyTitle")}</caption><tbody>{daily.map((d) => <tr key={d.day}><th scope="row">{d.day}</th><td>{d.active}</td></tr>)}</tbody></table>
    </div>
  );
}

function ToolBars({ rows }: { rows: SchoolOverview["usage"]["byTool"] }) {
  const t = useT("app.learn.school");
  if (!rows.length) return <p className="text-sm text-muted">{t("overview.noActivity")}</p>;
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <ul className="space-y-4" data-testid="tool-usage">
      {rows.map((r) => {
        const ev = TOOL_OF_EVENT[r.tool];
        const style = TOOLS[ev?.tool ?? "tutor"];
        return (
          <li key={r.tool} className="flex items-center gap-3">
            <ToolTile tool={style} size="sm" />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2 text-sm"><span className="truncate">{ev ? t(`toolEvent.${r.tool}`) : r.tool}</span><span className="tabular-nums text-muted">{r.count}</span></div>
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[var(--hover)]" aria-hidden><div className="h-full rounded-full bg-fill" style={{ width: `${(r.count / max) * 100}%` }} /></div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

