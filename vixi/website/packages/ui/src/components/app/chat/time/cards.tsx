"use client";
// Chat cards for the agent's Calendar / Todos / Automations tools (docs/TIME.md §7.4). They read the call's result and
// stay live through the shared time store (components/calendar/use-time.ts): an event moved on the calendar, a todo
// checked on the phone or an automation paused elsewhere shows here too. They are thread cards (.vc, chat.css): tile +
// title + state badge, body, footer with at most one ink button; time-cards.css adds the few parts the kit lacks (tm-*).
import { memo, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { AutomationDto, CalendarDto, EventDto, EventInput, FindTimeSlot, PlanDayProposal, TodoDto, ToolCall } from "@hermes/client";
import { describeTrigger, isTimeTrigger, nextTriggerRuns } from "@hermes/client";
import Link from "../../../../platform/router";
import { errorMessage } from "../../../../lib/hermes";
import { useLocale, useT } from "../../../i18n/provider";
import { Spinner, Toggle, cx } from "../../../ui";
import { useApp } from "../../app-root";
import { Icon } from "../../icons";
import { useTime, tmpId, type TimeStore } from "../../../calendar/use-time";
import { dayKey, fmtShortDay, fmtTime, fmtTimeRange, relativeFromNow } from "../../../calendar/dates";
import { arg, undoOpen } from "./parse";
import { TodoOwner } from "./todo-owner";

const ACCENT = "var(--accent)";
const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
const ext = { target: "_blank", rel: "noopener noreferrer" } as const;

/** A full EventDto for the optimistic copy of a new event (the server's answer replaces it). */
export function draftEvent(input: EventInput, cal: CalendarDto | undefined): EventDto {
  const now = new Date().toISOString();
  const start = input.start ?? now;
  const end = input.end ?? new Date(Date.parse(start) + (input.durationMin ?? 30) * 60_000).toISOString();
  return {
    id: tmpId("evt"), calendarId: cal?.id ?? input.calendarId ?? "", provider: cal?.provider ?? "vixi", providerEventId: null, htmlLink: null,
    title: input.title, notes: input.notes ?? null, location: input.location ?? null, conferenceUrl: null, start, end, allDay: !!input.allDay,
    startDate: input.startDate, endDate: input.endDate, tz: input.tz ?? null, recurrence: input.recurrence ?? null, recurringEventId: null, originalStart: null,
    status: "confirmed", attendees: (input.attendees ?? []).map((a) => ({ email: a.email, name: a.name ?? null, response: "needsAction" as const })),
    organizer: null, myResponse: null, reminders: input.reminders ?? null, color: input.color ?? null, source: "agent", syncState: "pending", editable: true,
    updatedAt: now, todoId: input.todoId ?? null,
  };
}
const defaultCalendar = (cals: CalendarDto[]) => cals.find((c) => c.isDefault) ?? cals.find((c) => c.isPrimary && c.access !== "reader") ?? cals.find((c) => c.access === "owner");

/** Loads calendar status once (calendar names and colours) when a card needs it. */
function useCalendars(store: TimeStore, loaded: boolean) {
  useEffect(() => { if (!loaded) void store.loadStatus().catch(() => undefined); }, [store, loaded]);
}

function whenText(e: Pick<EventDto, "start" | "end" | "allDay">, locale: string, allDay: string): string {
  const s = new Date(e.start);
  if (e.allDay) return `${fmtShortDay(s, locale)} · ${allDay}`;
  return `${fmtShortDay(s, locale)} · ${fmtTimeRange(s, new Date(e.end), locale)}`;
}

// ---------- Undo ----------

/** "Undo" for a change the agent made (POST /v1/changes/:id/undo), offered for 24 h; "Undone" after. */
export function UndoChip({ changeId, call, onUndone, undone }: { changeId: string | null; call: ToolCall; onUndone: () => void; undone: boolean }) {
  const t = useT("app.time.cards");
  const { client, toast } = useApp();
  const { store } = useTime();
  const [busy, setBusy] = useState(false);
  if (undone) return <span className="vc-foot-note" role="status">{t("undone")}</span>;
  if (!changeId || !undoOpen(call)) return null;
  const undo = async () => {
    setBusy(true);
    try {
      await client.time.undo(changeId);
      onUndone();
      void store.refreshView();
      void store.loadTodos(true).catch(() => undefined);
      void store.loadAutomations().catch(() => undefined);
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(false); }
  };
  return (
    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void undo()} data-testid="time-undo">{t("undo")}</button>
  );
}

export function Shell({ color, children, undone, testid, label }: { color?: string | null; children: ReactNode; undone?: boolean; testid: string; label: string; className?: string }) {
  return (
    <section className="card vc vx-rise" data-testid={testid} aria-label={label} data-undone={undone || undefined} style={{ ["--tm-color" as string]: color ?? ACCENT } as CSSProperties}>
      {children}
    </section>
  );
}
/** The head every time card shares: tile + title + one muted line + what sits at the end (badge, switch). */
export function Head({ icon, title, sub, end, struck }: { icon: string; title: ReactNode; sub?: ReactNode; end?: ReactNode; struck?: boolean }) {
  return (
    <div className="vc-head">
      <span className="tile" aria-hidden><Icon name={icon} /></span>
      <div className="vc-head-text">
        <h3 className={cx("vc-title", struck && "tm-struck")}>{title}</h3>
        {sub && <p className="vc-sub">{sub}</p>}
      </div>
      {end}
    </div>
  );
}

// ---------- Event ----------

export const EventCard = memo(function EventCard({ ev, call, changeId, deleted = false, verb }: { ev: EventDto; call: ToolCall; changeId: string | null; deleted?: boolean; verb?: "created" | "updated" | "replied" }) {
  const t = useT("app.time.cards");
  const locale = useLocale();
  const { store, state } = useTime();
  useCalendars(store, state.statusLoaded);
  const [undone, setUndone] = useState(false);
  const live = (!deleted && state.events[ev.id]) || ev;
  const cal = state.calendars.find((c) => c.id === live.calendarId);
  const color = live.color ?? cal?.color ?? null;
  const guests = live.attendees.filter((a) => !a.self);
  const going = guests.filter((a) => a.response === "accepted").length;
  const start = Date.parse(live.start), end = Date.parse(live.end);
  const now = Date.now();
  const joinSoon = !!live.conferenceUrl && now >= start - 5 * 60_000 && now < end;
  const provider = live.provider === "google" ? "Google Calendar" : live.provider === "microsoft" ? "Outlook" : null;
  const pending = live.syncState === "pending";
  const kicker = deleted ? t("eventDeleted") : verb === "updated" ? t("eventUpdated") : verb === "replied" ? t("eventReplied") : t("eventAdded");
  const undo = <UndoChip changeId={changeId} call={call} undone={undone} onUndone={() => setUndone(true)} />;
  return (
    <Shell color={color} undone={undone || deleted} testid="time-event-card" label={live.title}>
      <Head icon="calendar" title={live.title || t("untitled")} struck={deleted} sub={whenText(live, locale, t("allDay"))}
        end={<span className="badge">{pending && <span className="dot tm-sync" title={t("saving")} aria-label={t("saving")} />}{kicker}</span>} />
      {(cal || live.location || guests.length > 0) && (
        <div className="vc-body">
          <div className="tm-facts">
            {cal && <span className="tm-fact"><span className="tm-dot" aria-hidden /><span>{cal.name}</span></span>}
            {live.location && <span className="tm-fact"><Icon name="globe" /><span>{live.location}</span></span>}
            {guests.length > 0 && (
              <span className="tm-fact" title={guests.map((g) => g.name || g.email).join(", ")}>
                <Icon name="people" />
                <span>{guests.slice(0, 3).map((g) => g.name || g.email).join(", ")}{guests.length > 3 ? ` +${guests.length - 3}` : ""}{going ? ` · ${t("guestsGoing", { count: guests.length, going })}` : ""}</span>
              </span>
            )}
          </div>
        </div>
      )}
      <div className="vc-foot empty:hidden">
        {undo}
        {!deleted && live.htmlLink && provider && <a href={live.htmlLink} {...ext} className="btn btn-ghost">{t("openIn", { app: provider })}</a>}
        {!deleted && !live.id.startsWith("tmp_") && <Link href={`/app/calendar?event=${encodeURIComponent(live.id)}&date=${dayKey(new Date(live.start))}`} className="btn btn-secondary" data-testid="time-event-edit">{t("edit")}</Link>}
        {!deleted && live.conferenceUrl && <a href={live.conferenceUrl} {...ext} className={cx("btn", joinSoon ? "btn-primary" : "btn-secondary")}>{t("join")}</a>}
      </div>
    </Shell>
  );
});

/** calendar_events: what is on, compact (up to 6 rows). */
export function EventsListCard({ events, more = 0 }: { events: EventDto[]; more?: number }) {
  const t = useT("app.time.cards");
  const locale = useLocale();
  const { store, state } = useTime();
  useCalendars(store, state.statusLoaded);
  const rows = [...events].sort((a, b) => a.start.localeCompare(b.start));
  const shown = rows.slice(0, 6);
  const first = shown[0];
  return (
    <Shell testid="time-events-card" label={t("onCalendar")}>
      <Head icon="calendar" title={t("onCalendar")} end={<span className="badge tabular-nums">{rows.length + more}</span>} />
      <div className="vc-body">
        {rows.length === 0 ? <p className="text-muted">{t("nothingOn")}</p> : (
          <ul className="vc-rows">
            {shown.map((e) => {
              const cal = state.calendars.find((c) => c.id === e.calendarId);
              return (
                <li key={e.id} className="vc-row" style={{ ["--tm-color" as string]: e.color ?? cal?.color ?? ACCENT } as CSSProperties}>
                  <span className="tm-dot !mx-0" aria-hidden />
                  <span className="tm-time">{e.allDay ? t("allDay") : fmtTime(new Date(e.start), locale)}</span>
                  <span className="vc-row-text">{e.title}</span>
                  <span className="vc-row-meta tm-day">{fmtShortDay(new Date(e.start), locale)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="vc-foot">
        <Link href={first ? `/app/calendar?date=${dayKey(new Date(first.start))}` : "/app/calendar"} className="btn btn-secondary">{rows.length + more > shown.length ? t("seeAll", { count: rows.length + more }) : t("openCalendar")}</Link>
      </div>
    </Shell>
  );
}

// ---------- Find time ----------

export function FindTimeCard({ call, slots }: { call: ToolCall; slots: FindTimeSlot[] }) {
  const t = useT("app.time.cards");
  const locale = useLocale();
  const { store, state } = useTime();
  useCalendars(store, state.statusLoaded);
  const rawTitle = arg(call, "title");
  const title = (typeof rawTitle === "string" && rawTitle.trim()) || t("newEvent");
  const rawAtt = arg(call, "attendees");
  // Emails, or {email} objects.
  const attendees = Array.isArray(rawAtt) ? (rawAtt as unknown[]).map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? (x as { email?: unknown }).email : null)).filter((x): x is string => typeof x === "string" && x.includes("@")) : [];
  const [chosen, setChosen] = useState<{ i: number; ev: EventDto | null; busy: boolean } | null>(null);
  const pick = async (s: FindTimeSlot, i: number) => {
    const cal = defaultCalendar(state.calendars);
    const input: EventInput = { title, start: s.start, end: s.end, ...(cal ? { calendarId: cal.id } : {}), ...(attendees.length ? { attendees: attendees.map((email) => ({ email })) } : {}) };
    setChosen({ i, ev: null, busy: true });
    const ev = await store.createEvent(input, draftEvent(input, cal), { label: title });
    setChosen(ev ? { i, ev, busy: false } : null);
  };
  return (
    <Shell testid="time-findtime-card" label={t("pickTime")}>
      <Head icon="clock" title={title} sub={t("pickTime")} />
      <div className="vc-body">
        {slots.length === 0 ? <p className="text-muted">{t("noSlots")}</p> : (
          <div className="vc-rows" role="group" aria-label={t("pickTime")}>
            {slots.map((s, i) => {
              const on = chosen?.i === i;
              return (
                <button key={`${s.start}-${i}`} type="button" className="vc-row" data-on={on || undefined} disabled={!!chosen && !on} aria-pressed={on}
                  onClick={() => { if (!chosen) void pick(s, i); }} data-testid="time-slot">
                  <span className="min-w-0 flex-1">
                    <span className="tm-slot-day">{fmtShortDay(new Date(s.start), locale)}</span>{" "}
                    <span className="tabular-nums text-muted">{fmtTimeRange(new Date(s.start), new Date(s.end), locale)}</span>
                    {s.reason && <span className="tm-why">{s.reason}</span>}
                  </span>
                  {on && (chosen?.busy ? <Spinner className="size-4" /> : <Icon name="check" className="vx-pop size-4 shrink-0 text-success" strokeWidth={2.2} />)}
                </button>
              );
            })}
          </div>
        )}
        {chosen?.ev && (
          <p className="vc-result vx-fade" data-tone="ok" role="status">
            <Icon name="check" strokeWidth={2} /><span>{t("added")}</span>
            <Link href={`/app/calendar?event=${encodeURIComponent(chosen.ev.id)}&date=${dayKey(new Date(chosen.ev.start))}`} className="link ms-auto">{t("openCalendar")}</Link>
          </p>
        )}
      </div>
    </Shell>
  );
}

// ---------- Todos ----------

function Check({ done, onToggle, label }: { done: boolean; onToggle: () => void; label: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={done} aria-label={label} className="tm-check" data-done={done || undefined} onClick={onToggle}>
      <Icon name="check" className="size-3" strokeWidth={3} />
    </button>
  );
}

export function TodoCard({ todos, call, changeId, verb, more = 0 }: { todos: TodoDto[]; call: ToolCall; changeId: string | null; verb: "added" | "updated" | "completed" | "list"; more?: number }) {
  const t = useT("app.time.cards");
  const locale = useLocale();
  const { store, state } = useTime();
  const [undone, setUndone] = useState(false);
  const live = todos.map((x) => state.todos[x.id] ?? x);
  const today = dayKey(new Date());
  const shown = live.slice(0, 8);
  const kicker = verb === "added" ? t("todoAdded", { count: todos.length }) : verb === "completed" ? t("todoDone") : verb === "updated" ? t("todoUpdated") : t("todos");
  return (
    <Shell testid="time-todo-card" label={kicker} undone={undone}>
      <Head icon="check-circle" title={kicker} end={verb === "list" ? <span className="badge tabular-nums">{live.filter((x) => !x.doneAt).length + more}</span> : undefined} />
      <div className="vc-body">
        {live.length === 0 ? <p className="text-muted">{t("noTodos")}</p> : (
          <ul className="vc-rows">
            {shown.map((x) => {
              const due = x.dueAt ? new Date(x.dueAt) : x.dueDate ? new Date(`${x.dueDate}T12:00:00`) : null;
              const overdue = !x.doneAt && (x.dueDate ?? "") !== "" && (x.dueDate ?? "") < today;
              return (
                <li key={x.id} className="vc-row tm-todo" data-done={!!x.doneAt || undefined}>
                  <Check done={!!x.doneAt} label={x.title} onToggle={() => void store.updateTodo(x, { done: !x.doneAt })} />
                  <span className="vc-row-text">{x.title}</span>
                  {x.assignee === "vixi" && <TodoOwner todo={x} today={today} />}
                  {x.priority >= 2 && <span className="badge badge-warn" aria-label={t("priority")}>!</span>}
                  {due && <span className={cx("vc-row-meta", overdue && "tm-late")}>{x.dueAt ? `${fmtShortDay(due, locale)} ${fmtTime(due, locale)}` : x.dueDate === today ? t("today") : fmtShortDay(due, locale)}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="vc-foot">
        <UndoChip changeId={changeId} call={call} undone={undone} onUndone={() => setUndone(true)} />
        <Link href="/app/calendar" className="btn btn-secondary">{live.length + more > shown.length ? t("seeAll", { count: live.length + more }) : t("openToday")}</Link>
      </div>
    </Shell>
  );
}

// ---------- Automation ----------

function useNextRuns(a: AutomationDto, n = 3): { runs: Date[]; matches: Array<{ at: string; text: string }> } {
  const { client } = useApp();
  const local = useMemo(() => (isTimeTrigger(a.trigger.type) ? nextTriggerRuns(a.trigger, new Date(), n) : []), [a.trigger, n]);
  const [remote, setRemote] = useState<{ runs: Date[]; matches: Array<{ at: string; text: string }> } | null>(null);
  const needRemote = !local.length && a.state === "active" && !a.id.startsWith("tmp_");
  useEffect(() => {
    if (!needRemote) return;
    let live = true;
    client.time.testAutomation(a.id).then((r) => { if (live) setRemote({ runs: (r.nextRuns ?? []).slice(0, n).map((x) => new Date(x)), matches: (r.matches ?? []).slice(0, n) }); }, () => undefined);
    return () => { live = false; };
  }, [client, a.id, needRemote, n]);
  if (local.length) return { runs: local, matches: [] };
  if (remote) return remote;
  return { runs: a.nextRunAt ? [new Date(a.nextRunAt)] : [], matches: [] };
}

export type AutomationVerb = "created" | "updated" | "paused" | "resumed" | "ran" | "stopped";
export const AutomationCard = memo(function AutomationCard({ a, call, changeId, verb }: { a: AutomationDto; call: ToolCall; changeId: string | null; verb: AutomationVerb }) {
  const t = useT("app.time.cards");
  const locale = useLocale();
  const { store, state } = useTime();
  const [undone, setUndone] = useState(false);
  const live = state.automations[a.id] ?? a;
  const { runs, matches } = useNextRuns(live);
  const active = live.state === "active";
  const sentence = live.triggerText || describeTrigger(live.trigger);
  const what = live.kind === "reminder" ? live.action.text : live.action.prompt ?? live.action.runSpec?.goal;
  const kicker = { created: t("autoCreated"), updated: t("autoUpdated"), paused: t("autoPaused"), resumed: t("autoResumed"), ran: t("autoRan"), stopped: t("autoStopped") }[verb];
  const patch = (p: Parameters<TimeStore["patchAutomation"]>[1]) => { void store.patchAutomation(live, p).catch((e: unknown) => { console.warn("[time] automation update failed:", e); }); };
  return (
    <Shell testid="time-automation-card" label={live.name} undone={undone} color={live.color}>
      <Head icon={live.icon && /^[a-z-]+$/.test(live.icon) ? live.icon : "clock"} title={live.name} sub={<>{kicker} · {sentence}</>}
        end={<Toggle checked={active} label={active ? t("pause") : t("resume")} disabled={live.state === "done" || live.state === "error"} onChange={(on) => patch({ state: on ? "active" : "paused" })} />} />
      <div className="vc-body">
        {what && <p className="text-muted [overflow-wrap:anywhere]">{what}</p>}
        {active && (runs.length > 0 || matches.length > 0) && (
          <ol className="vc-rows" aria-label={runs.length ? t("nextRuns") : t("wouldMatch")}>
            {runs.map((r, i) => (
              <li key={`${+r}-${i}`} className="vc-row"><span className="vc-row-text">{relativeFromNow(r, Date.now(), locale)}</span><span className="vc-row-meta">{fmtShortDay(r, locale)} · {fmtTime(r, locale)}</span></li>
            ))}
            {!runs.length && matches.map((m) => <li key={m.at + m.text} className="vc-row"><span className="tm-time">{fmtShortDay(new Date(m.at), locale)}</span><span className="vc-row-text">{m.text}</span></li>)}
          </ol>
        )}
        {!active && <p className="text-muted">{live.state === "paused" ? t("isPaused") : live.state === "done" ? t("isDone") : live.error ?? t("isError")}</p>}
      </div>
      <div className="vc-foot">
        <UndoChip changeId={changeId} call={call} undone={undone} onUndone={() => setUndone(true)} />
        <button type="button" className="btn btn-ghost" aria-pressed={live.showOnCalendar} onClick={() => patch({ showOnCalendar: !live.showOnCalendar })} data-testid="time-auto-eye">
          <Icon name="eye" className={cx("size-4", !live.showOnCalendar && "opacity-50")} />{live.showOnCalendar ? t("onCalendarShown") : t("showOnCalendar")}
        </button>
        {!live.id.startsWith("tmp_") && <Link href={`/app/automations/${encodeURIComponent(live.id)}`} className="btn btn-secondary">{t("edit")}</Link>}
      </div>
    </Shell>
  );
});

export function AutomationsListCard({ list, more = 0 }: { list: AutomationDto[]; more?: number }) {
  const t = useT("app.time.cards");
  const { state } = useTime();
  const rows = list.map((a) => state.automations[a.id] ?? a);
  return (
    <Shell testid="time-automations-card" label={t("automations")}>
      <Head icon="sparkle" title={t("automations")} end={<span className="badge tabular-nums">{rows.length + more}</span>} />
      <div className="vc-body">
        <ul className="vc-rows">
          {rows.slice(0, 6).map((a) => (
            <li key={a.id} className="contents">
              <Link href={`/app/automations/${encodeURIComponent(a.id)}`} className="vc-row" data-off={a.state !== "active" || undefined}>
                <Icon name={a.icon && /^[a-z-]+$/.test(a.icon) ? a.icon : "clock"} className="size-[18px] shrink-0 text-muted" />
                <span className="vc-row-text">{a.name}</span>
                <span className="vc-row-meta tm-day max-w-[45%] truncate">{a.state === "active" ? a.triggerText || describeTrigger(a.trigger) : t("paused")}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <div className="vc-foot"><Link href="/app/automations" className="btn btn-secondary">{rows.length + more > 6 ? t("seeAll", { count: rows.length + more }) : t("openAutomations")}</Link></div>
    </Shell>
  );
}

// ---------- Plan my day ----------

export function PlanDayCard({ proposal }: { proposal: PlanDayProposal }) {
  const t = useT("app.time.cards");
  const locale = useLocale();
  const { store, state } = useTime();
  useCalendars(store, state.statusLoaded);
  const [phase, setPhase] = useState<"idle" | "busy" | "done">("idle");
  const blocks = [...proposal.blocks].sort((a, b) => a.start.localeCompare(b.start));
  // Mini timeline: the blocks' span, padded to whole hours (at least 8 am – 6 pm).
  const day = proposal.date ? new Date(`${proposal.date}T00:00:00`) : blocks[0] ? new Date(blocks[0].start) : new Date();
  const base = new Date(day); base.setHours(0, 0, 0, 0);
  const minOf = (iso: string) => (Date.parse(iso) - +base) / 60_000;
  const lo = Math.min(8 * 60, ...blocks.map((b) => Math.floor(minOf(b.start) / 60) * 60));
  const hi = Math.max(18 * 60, ...blocks.map((b) => Math.ceil(minOf(b.end) / 60) * 60));
  const accept = async () => {
    setPhase("busy");
    const cal = defaultCalendar(state.calendars);
    const made = await Promise.all(blocks.map((b) => {
      const input: EventInput = { title: b.title, start: b.start, end: b.end, todoId: b.todoId, ...(cal ? { calendarId: cal.id } : {}) };
      return store.createEvent(input, draftEvent(input, cal), { label: b.title });
    }));
    setPhase(made.every(Boolean) ? "done" : "idle");
    void store.loadTodos(true).catch(() => undefined);
  };
  return (
    <Shell testid="time-planday-card" label={t("planTitle")}>
      <Head icon="sparkle" title={t("planTitle")} end={<span className="badge">{fmtShortDay(day, locale)}</span>} />
      <div className="vc-body">
        {blocks.length === 0 ? <p className="text-muted">{t("planEmpty")}</p> : (
          <>
            <div className="tm-track" aria-hidden>
              {blocks.map((b, i) => (
                <span key={`${b.todoId}${b.start}-${i}`} data-done={phase === "done" || undefined}
                  style={{ insetInlineStart: `${((minOf(b.start) - lo) / (hi - lo)) * 100}%`, width: `${Math.max(1.5, ((minOf(b.end) - minOf(b.start)) / (hi - lo)) * 100)}%` }} />
              ))}
            </div>
            <ol className="vc-rows">
              {blocks.map((b, i) => (
                <li key={`${b.todoId}${b.start}-${i}`} className="vc-row">
                  <span className="tm-time tm-time-wide">{fmtTimeRange(new Date(b.start), new Date(b.end), locale)}</span>
                  <span className="vc-row-text">{b.title}</span>
                </li>
              ))}
            </ol>
          </>
        )}
        {proposal.unplaced.length > 0 && <p className="text-fs-13 text-muted">{t("planUnplaced", { count: proposal.unplaced.length })}</p>}
      </div>
      <div className="vc-foot ct-stack">
        <div className={cx("flex flex-wrap items-center justify-end gap-2", phase === "done" && "is-gone")}>
          <Link href={`/app/calendar?plan=${encodeURIComponent(proposal.date || dayKey(day))}`} className="btn btn-ghost" tabIndex={phase === "done" ? -1 : undefined}>{t("adjust")}</Link>
          {blocks.length > 0 && <button type="button" className="btn btn-primary" disabled={phase !== "idle"} onClick={() => void accept()} data-testid="time-plan-accept">{phase === "busy" && <Spinner className="size-4" />}{t("acceptAll")}</button>}
        </div>
        <div className={cx("flex items-center", phase !== "done" && "is-off")}>
          {phase === "done" && <p className="vc-result" data-tone="ok" role="status"><Icon name="check" strokeWidth={2} />{t("planAccepted", { count: blocks.length })}</p>}
        </div>
      </div>
    </Shell>
  );
}

/** A change with nothing else to show (an automation deleted): one line with Undo. */
export function DoneLine({ text, call, changeId }: { text: string; call: ToolCall; changeId: string | null }) {
  const [undone, setUndone] = useState(false);
  return (
    <div className="card vc vx-rise" data-undone={undone || undefined} data-testid="time-done-line">
      <div className="vc-head !py-3">
        <span className="tile tile-sm" aria-hidden><Icon name="check" strokeWidth={2} /></span>
        <p className="vc-head-text truncate text-fs-14">{text}</p>
        <UndoChip changeId={changeId} call={call} undone={undone} onUndone={() => setUndone(true)} />
      </div>
    </div>
  );
}
