"use client";
// Settings → Calendar and todos (docs/TIME.md §7.5): CalendarSettings from GET /v1/calendar/status, saved with PATCH
// /v1/calendar/settings; the default calendar and default todo list are flags on the calendar / list itself.
import { useEffect, useMemo, useState } from "react";
import type { CalendarSettings } from "@hermes/client";
import Link from "../../platform/router";
import { useLocale, useT } from "../i18n/provider";
import { Toggle } from "../ui";
import { useApp } from "../app/app-root";
import { Icon } from "../app/icons";
import { errorMessage } from "../../lib/hermes";
import { fmtWeekday } from "./dates";
import { useTime } from "./use-time";
import { Seg } from "./calendar-parts";
import "./calendar.css";

const DURATIONS = [15, 30, 45, 60, 90, 120];

function zones(): string[] {
  try { return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? []; } catch { return []; }
}

export function CalendarSettingsSection() {
  const t = useT("app.time.settings");
  const locale = useLocale();
  const { client, toast } = useApp();
  const { store, state } = useTime();
  const s = state.settings;
  useEffect(() => { void store.loadStatus().catch(() => undefined); void store.loadTodos().catch(() => undefined); }, [store]);
  const set = (patch: Partial<CalendarSettings>) => { void store.setSettings(patch).catch(() => undefined); };
  const writable = state.calendars.filter((c) => c.access === "owner" || c.access === "writer");
  const defaultCal = state.calendars.find((c) => c.isDefault) ?? writable[0];
  const defaultList = state.lists.find((l) => l.isDefault) ?? state.lists[0];
  const tzs = useMemo(zones, []);
  const [briefTime, setBriefTime] = useState(s.morningBriefAt ?? "07:30");
  useEffect(() => { if (s.morningBriefAt) setBriefTime(s.morningBriefAt); }, [s.morningBriefAt]);
  // Weekday buttons Monday first (cron/JS day numbers).
  const days = [1, 2, 3, 4, 5, 6, 0];
  const setDefaultList = async (id: string) => {
    const prev = state.lists;
    store.dispatch({ t: "lists", lists: prev.map((l) => ({ ...l, isDefault: l.id === id })) });
    try { await client.time.updateTodoList(id, { isDefault: true }); }
    catch (e) { store.dispatch({ t: "lists", lists: prev }); toast(errorMessage(e), "error"); }
  };

  const row = (title: string, hint: string | null, control: React.ReactNode, htmlFor?: string) => (
    <div className="group-row cal-set-row">
      <div className="cal-set-text">
        {htmlFor ? <label htmlFor={htmlFor} className="group-title block">{title}</label> : <p className="group-title">{title}</p>}
        {hint && <p className="group-detail">{hint}</p>}
      </div>
      <div className="cal-set-ctl">{control}</div>
    </div>
  );
  const link = (href: string, icon: string, title: string, hint: string, testid: string) => (
    <Link href={href} className="group-row" data-testid={testid}>
      <span className="tile" aria-hidden><Icon name={icon} className="size-[18px]" /></span>
      <span className="min-w-0 flex-1">
        <span className="group-title block">{title}</span>
        <span className="group-detail block">{hint}</span>
      </span>
      <Icon name="chevron-right" className="size-4 shrink-0 text-faint-text rtl:-scale-x-100" />
    </Link>
  );

  // A switch row keeps its switch at the end of the line at every width.
  const toggle = (title: string, hint: string, checked: boolean, onChange: (v: boolean) => void, disabled = false) => (
    <div className="group-row">
      <div className="min-w-0 flex-1">
        <p className="group-title">{title}</p>
        <p className="group-detail">{hint}</p>
      </div>
      <Toggle label={title} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );

  return (
    <>
      <section id="calendar" aria-labelledby="calendar-h" className="scroll-mt-8">
        <h2 id="calendar-h" className="section-title !mt-2">{t("calendarTitle")}</h2>
        <div className="group">
          {row(t("defaultCalendar"), t("defaultCalendarHint"), (
            <select id="cs-cal" className="select" value={defaultCal?.id ?? ""} disabled={!writable.length}
              onChange={(e) => { const c = state.calendars.find((x) => x.id === e.target.value); if (c) void store.setCalendar(c, { isDefault: true }); }}>
              {writable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          ), "cs-cal")}
          {row(t("weekStart"), null, (
            <Seg<"0" | "1" | "6"> label={t("weekStart")} value={String(s.weekStart) as "0" | "1" | "6"} onChange={(v) => set({ weekStart: Number(v) as 0 | 1 | 6 })}
              options={(["0", "1", "6"] as const).map((v) => ({ value: v, label: fmtWeekday(new Date(2026, 10, 1 + Number(v)), locale, "long") }))} />
          ))}
          {row(t("workingHours"), t("workingHoursHint"), (
            <>
              <input type="time" className="input" aria-label={t("workStart")} value={s.workStart} onChange={(e) => e.target.value && e.target.value < s.workEnd && set({ workStart: e.target.value })} />
              <span aria-hidden>–</span>
              <input type="time" className="input" aria-label={t("workEnd")} value={s.workEnd} onChange={(e) => e.target.value && e.target.value > s.workStart && set({ workEnd: e.target.value })} />
            </>
          ))}
          {row(t("workDays"), null, (
            <div className="cal-set-days" role="group" aria-label={t("workDays")}>
              {days.map((d) => {
                const on = s.workDays.includes(d);
                return (
                  <button key={d} type="button" className="chip chip-filter" aria-pressed={on} aria-label={fmtWeekday(new Date(2026, 10, 1 + d), locale, "long")}
                    onClick={() => set({ workDays: on ? s.workDays.filter((x) => x !== d) : [...s.workDays, d].sort() })}>
                    {fmtWeekday(new Date(2026, 10, 1 + d), locale, "narrow")}
                  </button>
                );
              })}
            </div>
          ))}
          {row(t("defaultDuration"), null, (
            <select id="cs-dur" className="select" value={s.defaultDurationMin} onChange={(e) => set({ defaultDurationMin: Number(e.target.value) })}>
              {(DURATIONS.includes(s.defaultDurationMin) ? DURATIONS : [...DURATIONS, s.defaultDurationMin].sort((a, b) => a - b)).map((m) => <option key={m} value={m}>{t("minutes", { count: m })}</option>)}
            </select>
          ), "cs-dur")}
          {row(t("secondaryTz"), t("secondaryTzHint"), (
            <select id="cs-tz" className="select" value={s.secondaryTz ?? ""} onChange={(e) => set({ secondaryTz: e.target.value || null })}>
              <option value="">{t("none")}</option>
              {s.secondaryTz && !tzs.includes(s.secondaryTz) && <option value={s.secondaryTz}>{s.secondaryTz}</option>}
              {tzs.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
          ), "cs-tz")}
          {toggle(t("showDeclined"), t("showDeclinedHint"), s.showDeclined, (v) => set({ showDeclined: v }))}
          {toggle(t("showAi"), t("showAiHint"), s.showAiLayer, (v) => { set({ showAiLayer: v }); void store.refreshView(); })}
          {toggle(t("mirrorAi"), t("mirrorAiHint"), s.mirrorAiToProvider, (v) => set({ mirrorAiToProvider: v }), !state.accounts.some((a) => a.provider === "google" && a.canWrite))}
        </div>
      </section>

      <section id="todos" aria-labelledby="todos-h" className="scroll-mt-8">
        <h2 id="todos-h" className="section-title">{t("todosTitle")}</h2>
        <div className="group">
          {row(t("defaultList"), t("defaultListHint"), (
            <select id="cs-list" className="select" value={defaultList?.id ?? ""} disabled={!state.lists.length} onChange={(e) => void setDefaultList(e.target.value)}>
              {state.lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          ), "cs-list")}
          {row(t("rollover"), t("rolloverHint"), (
            <Seg<CalendarSettings["todoRollover"]> label={t("rollover")} value={s.todoRollover} onChange={(v) => set({ todoRollover: v })}
              options={(["auto", "ask", "never"] as const).map((v) => ({ value: v, label: t(`rolloverOpt.${v}`) }))} />
          ))}
          {row(t("morningBrief"), t("morningBriefHint"), (
            <>
              {s.morningBriefAt !== null && (
                <input type="time" className="input vx-fade" aria-label={t("morningBriefTime")} value={briefTime} onChange={(e) => { if (e.target.value) { setBriefTime(e.target.value); set({ morningBriefAt: e.target.value }); } }} />
              )}
              <Toggle label={t("morningBrief")} checked={s.morningBriefAt !== null} onChange={(v) => set({ morningBriefAt: v ? briefTime : null })} />
            </>
          ))}
        </div>
      </section>

      <section id="time-notifications" aria-labelledby="time-notifications-h" className="scroll-mt-8">
        <h2 id="time-notifications-h" className="section-title">{t("notificationsTitle")}</h2>
        <div className="group">
          {toggle(t("eventReminders"), t("eventRemindersHint"), s.eventReminderPush, (v) => set({ eventReminderPush: v }))}
          {link("/app/automations", "bolt", t("automations"), t("automationsHint"), "settings-automations-link")}
          {link("/app/calendar", "calendar", t("openCalendar"), t("openCalendarHint"), "settings-calendar-link")}
        </div>
      </section>
    </>
  );
}
